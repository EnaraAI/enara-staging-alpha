import { Router, Response } from 'express';
import { recordAudit } from '../services/auditTrail';
import { authMiddleware, AuthRequest } from '../middleware/auth.middleware';
import { AppError, asyncHandler } from '../middleware/errorHandler';
import { requirePermission, GRANTABLE_PERMISSIONS, isPermission, permissionsFor } from '../auth/permissions';
import { isGlobalAdmin, requireInstitutionId } from '../auth/authorization';
import { Institution } from '../models/Institution';
import { Invitation } from '../models/AccountToken';
import { User } from '../models/User';
import { ADMIN_CREATABLE_ROLES, generateTemporaryPassword, hashPassword, MAX_IMPORT_ROWS, staffRoleFrom } from '../services/staffAccounts';
import { acceptInvitation, createInvitation, INVITABLE_ROLES } from '../services/accountTokens';
import { ensurePlainObject, getOptionalString, normalizeEmail, rejectMongoOperators, validatePassword } from '../utils/validation';
import { getConfig } from '../config/env';
import { logger } from '../utils/logging';

// Workspace administration within one school (4Level1 plan, P1): users,
// their permission grants, and invitations. workspace:users is held by school
// admins (Workspace Admin) and ENARA admins; never by teachers or academic
// managers. Every lookup is scoped to the caller's institution.
const router = Router();

// Public: accepting an invitation creates the account (the token is the proof).
router.post('/invitations/accept', asyncHandler(async (req, res: Response) => {
  const body = ensurePlainObject(req.body);
  rejectMongoOperators(body);
  const token = typeof body.token === 'string' ? body.token : '';
  if (!token || token.length > 200) throw new AppError('This invitation is invalid, used or expired', 400, 'INVITATION_INVALID');
  const password = validatePassword(body.password);
  const user = await acceptInvitation({ token, password, name: getOptionalString(body, 'name', { max: 120 }) });
  res.status(201).json({ user: { email: user.email, role: user.role, name: user.name, institutionId: user.institutionId } });
}));

router.use(authMiddleware, requirePermission('workspace:users'));

// The school a request acts on: the caller's own, or ?institutionId for ENARA admins.
async function workspaceOf(req: AuthRequest): Promise<string> {
  if (isGlobalAdmin(req)) {
    const id = typeof req.query.institutionId === 'string' ? req.query.institutionId : typeof req.body?.institutionId === 'string' ? req.body.institutionId : '';
    if (!id || !(await Institution.exists({ id }))) throw new AppError('institutionId is required', 400, 'VALIDATION_ERROR');
    return id;
  }
  return requireInstitutionId(req);
}

// Document retention (P2), customer workspace setting (workspace:billing):
// documents are deleted retentionDays after pilotEndsAt (default 180 days).
router.get('/document-retention', requirePermission('workspace:billing'), asyncHandler(async (req: AuthRequest, res: Response) => {
  const institutionId = await workspaceOf(req);
  const school = await Institution.findOne({ id: institutionId }).select('documentRetention').lean();
  res.json({ institutionId, pilotEndsAt: school?.documentRetention?.pilotEndsAt ?? null, retentionDays: school?.documentRetention?.retentionDays ?? 180 });
}));

router.put('/document-retention', requirePermission('workspace:billing'), asyncHandler(async (req: AuthRequest, res: Response) => {
  const institutionId = await workspaceOf(req);
  const body = ensurePlainObject(req.body);
  rejectMongoOperators(body);
  const ends = body.pilotEndsAt === null ? null : typeof body.pilotEndsAt === 'string' ? new Date(body.pilotEndsAt) : undefined;
  if (ends === undefined || (ends && Number.isNaN(ends.getTime()))) throw new AppError('pilotEndsAt must be an ISO date or null', 400, 'VALIDATION_ERROR');
  const days = body.retentionDays === undefined ? 180 : body.retentionDays;
  if (!(typeof days === 'number' && Number.isInteger(days) && days >= 1 && days <= 3650)) throw new AppError('retentionDays must be 1-3650', 400, 'VALIDATION_ERROR');
  await Institution.updateOne({ id: institutionId }, { $set: { documentRetention: { pilotEndsAt: ends ?? undefined, retentionDays: days } } });
  res.json({ institutionId, pilotEndsAt: ends, retentionDays: days });
}));

router.get('/users', asyncHandler(async (req: AuthRequest, res: Response) => {
  const institutionId = await workspaceOf(req);
  const users = await User.find({ institutionId, role: { $ne: 'enara-admin' } }).select('email name role status permissions origin createdAt').sort({ createdAt: 1 }).limit(1000).lean();
  res.json({
    users: users.map((u) => ({ id: u._id.toString(), email: u.email, name: u.name, role: u.role, status: u.status, origin: u.origin ?? 'live', permissions: [...permissionsFor({ role: u.role, permissions: u.permissions })], grants: u.permissions ?? [] })),
  });
}));

// Creates a teacher or academic manager account with a password (no email
// needed). The password is generated unless the admin types one, is returned
// in this reply only, and must be changed at the first sign-in. A school admin
// cannot create another school admin (that stays with ENARA).
router.post('/users', asyncHandler(async (req: AuthRequest, res: Response) => {
  const institutionId = await workspaceOf(req);
  const body = ensurePlainObject(req.body);
  rejectMongoOperators(body);
  const role = body.role;
  if (!(ADMIN_CREATABLE_ROLES as readonly unknown[]).includes(role)) {
    throw new AppError(`role must be one of: ${ADMIN_CREATABLE_ROLES.join(', ')}`, 400, 'INVALID_ROLE');
  }
  const email = normalizeEmail(body.email);
  const name = getOptionalString(body, 'name', { max: 120 }) || email.split('@')[0];
  const typed = body.password === undefined || body.password === '' ? undefined : validatePassword(body.password);
  const password = typed ?? generateTemporaryPassword();
  if (await User.exists({ email })) throw new AppError('A user with this email already exists', 409, 'USER_EXISTS');
  const user = await User.create({ email, password: await hashPassword(password), role, name, institutionId, mustChangePassword: true });
  // An open invitation for the same person is no longer needed.
  await Invitation.updateMany({ institutionId, email, status: 'pending' }, { $set: { status: 'revoked' } });
  logger.info('staff_account_created', { userId: user._id.toString(), institutionId, role, createdBy: req.user!.id });
  await recordAudit('user_created', req.user, { institutionId, type: 'user', id: user._id.toString() }, { role, email, passwordSet: typed ? 'typed' : 'generated' });
  res.status(201).json({
    user: { id: user._id.toString(), email: user.email, name: user.name, role: user.role, status: user.status, origin: user.origin ?? 'live', permissions: [...permissionsFor(user)], grants: [] },
    // Shown once to the admin; only the hash is stored.
    password,
  });
}));

// Creates many teacher and academic manager accounts at once, from the rows of
// a CSV file the browser has read (name, email, role). With dryRun nothing is
// created: each row comes back as ready or with the reason it can't be. A real
// run creates the ready rows only and returns each temporary password once
// (the admin downloads them as a file); everyone must choose their own
// password at the first sign-in.
router.post('/users/import', asyncHandler(async (req: AuthRequest, res: Response) => {
  const institutionId = await workspaceOf(req);
  const body = ensurePlainObject(req.body);
  rejectMongoOperators(body);
  if (!Array.isArray(body.rows) || !body.rows.length) throw new AppError('The file has no rows', 400, 'VALIDATION_ERROR');
  if (body.rows.length > MAX_IMPORT_ROWS) throw new AppError(`Up to ${MAX_IMPORT_ROWS} people per file. Split the file and upload the rest after.`, 400, 'TOO_MANY_ROWS');
  const dryRun = body.dryRun === true;
  type Row = { line: number; name: string; email: string; role?: string; status: 'ready' | 'created' | 'skipped'; reason?: string; password?: string };
  const seen = new Set<string>();
  const rows: Row[] = body.rows.map((raw: unknown, i: number) => {
    const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const line = typeof r.line === 'number' && Number.isInteger(r.line) && r.line > 0 ? r.line : i + 2;
    const name = typeof r.name === 'string' ? r.name.trim().slice(0, 120) : '';
    const rawEmail = typeof r.email === 'string' ? r.email.trim().toLowerCase() : '';
    const out: Row = { line, name, email: rawEmail.slice(0, 254), status: 'ready' };
    let email: string;
    try { email = normalizeEmail(rawEmail); } catch { return { ...out, status: 'skipped', reason: rawEmail ? 'Email is not valid' : 'Email is missing' }; }
    const role = staffRoleFrom(r.role);
    if (!role) return { ...out, status: 'skipped', reason: 'Role must be Teacher or Academic Manager' };
    if (seen.has(email)) return { ...out, role, status: 'skipped', reason: 'This email is on an earlier row' };
    seen.add(email);
    return { ...out, email, role, name: name || email.split('@')[0] };
  });
  const ready = rows.filter((r) => r.status === 'ready');
  const taken = new Set((await User.find({ email: { $in: ready.map((r) => r.email) } }).select('email').lean()).map((u) => u.email));
  for (const r of ready) if (taken.has(r.email)) Object.assign(r, { status: 'skipped', reason: 'An account with this email already exists' });
  if (!dryRun) {
    for (const r of rows.filter((x) => x.status === 'ready')) {
      const password = generateTemporaryPassword();
      try {
        const user = await User.create({ email: r.email, password: await hashPassword(password), role: r.role, name: r.name, institutionId, mustChangePassword: true });
        await Invitation.updateMany({ institutionId, email: r.email, status: 'pending' }, { $set: { status: 'revoked' } });
        Object.assign(r, { status: 'created', password, id: user._id.toString() });
      } catch (error) {
        // Someone made the same account a moment ago (unique email).
        const duplicate = (error as { code?: number }).code === 11000;
        Object.assign(r, { status: 'skipped', reason: duplicate ? 'An account with this email already exists' : 'Could not be created; try this row again' });
      }
    }
    const created = rows.filter((r) => r.status === 'created');
    logger.info('staff_accounts_imported', { institutionId, created: created.length, skipped: rows.length - created.length, importedBy: req.user!.id });
    if (created.length) {
      await recordAudit('users_imported', req.user, { institutionId, type: 'user', id: 'import' }, {
        created: created.length, skipped: rows.length - created.length, teachers: created.filter((r) => r.role === 'teacher').length,
        academicManagers: created.filter((r) => r.role === 'academic_manager').length,
      });
    }
  }
  res.status(dryRun ? 200 : 201).json({
    dryRun,
    rows,
    ready: rows.filter((r) => r.status === 'ready').length,
    created: rows.filter((r) => r.status === 'created').length,
    skipped: rows.filter((r) => r.status === 'skipped').length,
  });
}));

// Gives a teacher or academic manager a new temporary password, for someone
// who forgot theirs (or has no real email to reset it by). Their open sessions
// stop at once, and they must choose their own password at the next sign-in.
router.post('/users/:id/password', asyncHandler(async (req: AuthRequest, res: Response) => {
  const institutionId = await workspaceOf(req);
  const body = ensurePlainObject(req.body ?? {});
  rejectMongoOperators(body);
  const target = await User.findOne({ _id: /^[a-f0-9]{24}$/.test(String(req.params.id)) ? req.params.id : null, institutionId });
  if (!target || target.role === 'enara-admin') throw new AppError('User not found', 404, 'NOT_FOUND');
  if (target._id.toString() === req.user!.id) throw new AppError('Change your own password from your account', 400, 'SELF_PASSWORD_RESET');
  const allowed = (ADMIN_CREATABLE_ROLES as readonly string[]).includes(target.role) || (target.role === 'admin' && isGlobalAdmin(req));
  if (!allowed) throw new AppError('You can set a new password for teachers and academic managers only', 403, 'FORBIDDEN');
  const typed = body.password === undefined || body.password === '' ? undefined : validatePassword(body.password);
  const password = typed ?? generateTemporaryPassword();
  await User.updateOne({ _id: target._id }, { $set: { password: await hashPassword(password), mustChangePassword: true }, $inc: { tokenVersion: 1 } });
  logger.info('staff_password_reset', { userId: target._id.toString(), institutionId, resetBy: req.user!.id });
  await recordAudit('user_password_reset', req.user, { institutionId, type: 'user', id: target._id.toString() }, { passwordSet: typed ? 'typed' : 'generated' });
  res.json({ id: target._id.toString(), email: target.email, password });
}));

// Replaces a user's explicit grants (on top of their role's defaults).
router.put('/users/:id/permissions', asyncHandler(async (req: AuthRequest, res: Response) => {
  const institutionId = await workspaceOf(req);
  const body = ensurePlainObject(req.body);
  rejectMongoOperators(body);
  const grants = body.permissions;
  if (!Array.isArray(grants) || !grants.every((p) => isPermission(p) && GRANTABLE_PERMISSIONS.includes(p))) {
    throw new AppError(`permissions must be a list of: ${GRANTABLE_PERMISSIONS.join(', ')}`, 400, 'PERMISSION_NOT_GRANTABLE');
  }
  const target = await User.findOne({ _id: /^[a-f0-9]{24}$/.test(String(req.params.id)) ? req.params.id : null, institutionId });
  if (!target) throw new AppError('User not found', 404, 'NOT_FOUND');
  if (target.role === 'student' || target.role === 'enara-admin') throw new AppError('This user cannot hold staff permissions', 400, 'PERMISSION_NOT_GRANTABLE');
  const before = target.permissions ?? [];
  target.permissions = [...new Set(grants as string[])];
  await target.save();
  await recordAudit('user_permissions_changed', req.user, { institutionId, type: 'user', id: target._id.toString() }, { from: before, to: target.permissions });
  res.json({ id: target._id.toString(), grants: target.permissions, permissions: [...permissionsFor(target)] });
}));

// Disables or re-enables an account in the school (P22). A disabled account
// cannot sign in, and its open sessions stop working at once (the token
// version moves on). A school admin manages teachers, academic managers and
// students; another school admin only ENARA. Nobody disables themselves.
router.put('/users/:id/status', asyncHandler(async (req: AuthRequest, res: Response) => {
  const institutionId = await workspaceOf(req);
  const body = ensurePlainObject(req.body);
  rejectMongoOperators(body);
  const status = body.status;
  if (status !== 'active' && status !== 'disabled') throw new AppError('status must be active or disabled', 400, 'VALIDATION_ERROR');
  const target = await User.findOne({ _id: /^[a-f0-9]{24}$/.test(String(req.params.id)) ? req.params.id : null, institutionId });
  if (!target || target.role === 'enara-admin') throw new AppError('User not found', 404, 'NOT_FOUND');
  if (target._id.toString() === req.user!.id) throw new AppError('You cannot change your own account status', 400, 'SELF_STATUS_CHANGE');
  if (target.role === 'admin' && !isGlobalAdmin(req)) throw new AppError('Only ENARA can disable a school administrator', 403, 'FORBIDDEN');
  if (target.status !== status) {
    await User.updateOne({ _id: target._id }, status === 'disabled' ? { $set: { status }, $inc: { tokenVersion: 1 } } : { $set: { status } });
    logger.info('user_status_changed', { userId: target._id.toString(), institutionId, status, changedBy: req.user!.id });
    await recordAudit('user_status_changed', req.user, { institutionId, type: 'user', id: target._id.toString() }, { from: target.status, to: status });
  }
  res.json({ id: target._id.toString(), status });
}));

router.get('/invitations', asyncHandler(async (req: AuthRequest, res: Response) => {
  const institutionId = await workspaceOf(req);
  const invitations = await Invitation.find({ institutionId }).select('id email role permissions status expiresAt createdAt acceptedAt').sort({ createdAt: -1 }).limit(500).lean();
  res.json({ invitations: invitations.map(({ _id, ...i }) => ({ ...i, expired: i.status === 'pending' && i.expiresAt < new Date() })) });
}));

router.post('/invitations', asyncHandler(async (req: AuthRequest, res: Response) => {
  const institutionId = await workspaceOf(req);
  const body = ensurePlainObject(req.body);
  rejectMongoOperators(body);
  const email = normalizeEmail(body.email);
  const role = body.role;
  if (!(INVITABLE_ROLES as readonly unknown[]).includes(role)) throw new AppError(`role must be one of: ${INVITABLE_ROLES.join(', ')}`, 400, 'INVALID_ROLE');
  // A school admin invites teachers, academic managers and students; another
  // school admin only by ENARA.
  if (role === 'admin' && !isGlobalAdmin(req)) throw new AppError('Only ENARA can invite a school administrator', 403, 'FORBIDDEN');
  const permissions = Array.isArray(body.permissions) ? (body.permissions as unknown[]).map(String) : [];
  const { invitation, token } = await createInvitation({ institutionId, email, role: role as never, permissions, invitedBy: req.user!.id });
  const base = ((getConfig() as { appUrl?: string }).appUrl || '').replace(/\/$/, '');
  // The link is shown once, to the inviter; only its hash is stored.
  res.status(201).json({ invitation: { id: invitation.id, email, role, permissions: invitation.permissions, expiresAt: invitation.expiresAt }, inviteLink: `${base}/accept-invitation?token=${encodeURIComponent(token)}` });
}));

router.delete('/invitations/:id', asyncHandler(async (req: AuthRequest, res: Response) => {
  const institutionId = await workspaceOf(req);
  const r = await Invitation.updateOne({ id: String(req.params.id), institutionId, status: 'pending' }, { $set: { status: 'revoked' } });
  if (!r.matchedCount) throw new AppError('Invitation not found', 404, 'NOT_FOUND');
  res.status(204).end();
}));

export default router;
