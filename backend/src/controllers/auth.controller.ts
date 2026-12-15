import bcrypt from 'bcryptjs';
import { recordSignIn } from '../services/signInHistory';
import { Request, Response } from 'express';
import { User, UserRole } from '../models/User';
import { Student } from '../models/Student';
import { Institution } from '../models/Institution';
import { validZone } from '../schoolApp/schoolTime';
import { asyncHandler, AppError } from '../middleware/errorHandler';
import { generateStudentId, initialsFromName } from '../utils/idGenerator';
import { getConfig } from '../config/env';
import { signAccessToken } from '../auth/jwt';
import {
  PUBLIC_REGISTRATION_ROLE,
  isPrivilegedRole,
  isUserRole,
  UserRole as Role,
} from '../auth/roles';
import { AuthRequest } from '../middleware/auth.middleware';
import { isLmsStudentAccount } from '../integrations/lms/core/lmsStudent';
import { currentUser, resolveWriteInstitutionId } from '../auth/authorization';
import {
  ensurePlainObject,
  getOptionalId,
  getOptionalString,
  normalizeEmail,
  rejectMongoOperators,
  validatePassword,
} from '../utils/validation';
import { DEMO_INSTITUTION_ID, DEMO_USER_EMAILS, isDemoRole } from '../config/demo';
import { confirmPasswordReset, requestPasswordReset } from '../services/accountTokens';
import { recordAudit } from '../services/auditTrail';

export function signToken(user: {
  _id: { toString(): string };
  email: string;
  role: UserRole;
  studentId?: string;
  institutionId?: string;
  tokenVersion?: number;
}, opts: { preview?: boolean } = {}) {
  return signAccessToken({
    id: user._id.toString(),
    email: user.email,
    role: user.role,
    studentId: user.studentId,
    institutionId: user.institutionId,
    tokenVersion: user.tokenVersion,
    ...(opts.preview ? { preview: true } : {}),
  });
}

// Server-side logout (S-1): revokes every token of this account, on every
// device, by bumping its token version. Idempotent.
export const logout = asyncHandler(async (req: AuthRequest, res: Response) => {
  await User.updateOne({ _id: req.user!.id }, { $inc: { tokenVersion: 1 } });
  res.status(204).end();
});

async function ensureStudentLink(user: InstanceType<typeof User>) {
  if (user.role !== 'student') return user;

  if (user.studentId) {
    const existing = await Student.findOne({ id: user.studentId });
    if (existing) return user;
  }

  let student = await Student.findOne({ email: user.email.toLowerCase() });
  if (!student) {
    student = await Student.create({
      id: generateStudentId(),
      name: user.name || user.email.split('@')[0],
      email: user.email.toLowerCase(),
      grade: 'Grade 10',
      avatar: initialsFromName(user.name || user.email),
      institutionId: user.institutionId,
    });
  } else if (user.institutionId && !student.institutionId) {
    student.institutionId = user.institutionId;
    await student.save();
  }

  user.studentId = student.id;
  await user.save();
  return user;
}

// Product tour: shown once to accounts created from the tour's release on,
// until they finish or skip it. Older accounts are not interrupted.
export const TOUR_FOR_ACCOUNTS_CREATED_SINCE = new Date('2026-10-31T23:30:00Z'); // release of the tour (1 Nov 2026, 1:30 AM Cairo)
export function tourPending(user: { tourCompletedAt?: Date | null; createdAt?: Date | null }): boolean {
  return !user.tourCompletedAt && !!user.createdAt && new Date(user.createdAt) >= TOUR_FOR_ACCOUNTS_CREATED_SINCE;
}

// POST /api/auth/tour/complete: the signed-in account finished or skipped the tour.
export const completeTour = asyncHandler(async (req: AuthRequest, res: Response) => {
  await User.updateOne({ _id: req.user!.id, tourCompletedAt: { $exists: false } }, { $set: { tourCompletedAt: new Date() } });
  res.json({ ok: true });
});

// What the app needs to know about the signed-in account. uiMode is 'kids' only
// for a student whose Student record the school set to the Enara Kids interface.
export async function uiModeFor(user: { role: string; studentId?: string }): Promise<'standard' | 'kids'> {
  if (user.role !== 'student' || !user.studentId) return 'standard';
  const student = await Student.findOne({ id: user.studentId }).select('uiMode').lean();
  return student?.uiMode === 'kids' ? 'kids' : 'standard';
}

/** A staff member's school clock (Institution.timeZone, e.g. Asia/Riyadh): staff screens show dates on it (frontend services/uiFormat.ts). */
async function schoolTimeZoneFor(user: { role: string; institutionId?: string | null }): Promise<string | undefined> {
  if (!user.institutionId || user.role === 'student' || user.role === 'parent') return undefined;
  const tz = (await Institution.findOne({ id: user.institutionId }).select('timeZone').lean())?.timeZone;
  return validZone(tz) ? tz : undefined;
}

export async function sessionUser(user: InstanceType<typeof User>) {
  const schoolTimeZone = await schoolTimeZoneFor(user);
  return {
    email: user.email,
    role: user.role,
    name: user.name,
    studentId: user.studentId,
    institutionId: user.institutionId,
    tourPending: tourPending(user),
    // A school admin set this account's password: the app asks for a new one first.
    ...(user.mustChangePassword ? { mustChangePassword: true } : {}),
    uiMode: await uiModeFor(user),
    ...(schoolTimeZone ? { schoolTimeZone } : {}),
    // P0 item 6: a student account that came from an LMS (the app hides the older "Assessments" tab).
    ...((await isLmsStudentAccount({ id: user._id.toString(), role: user.role, institutionId: user.institutionId })) ? { lmsAccount: true } : {}),
  };
}

// GET /api/auth/session: the signed-in account as sign-in returns it, so the app
// picks up changes (such as a student moved to Enara Kids) without signing in again.
export const session = asyncHandler(async (req: AuthRequest, res: Response) => {
  const user = await User.findById(req.user!.id);
  if (!user || user.status !== 'active') throw new AppError('Not signed in', 401);
  res.json({ user: await sessionUser(user) });
});

export const login = asyncHandler(async (req: Request, res: Response) => {
  const body = ensurePlainObject(req.body);
  rejectMongoOperators(body);
  let email: string | undefined;
  try {
    email = normalizeEmail(body.email);
  } catch (error) {
    await recordSignIn(req, 'invalid_request');
    throw error;
  }
  const password = typeof body.password === 'string' ? body.password : undefined;

  if (!email || !password) {
    await recordSignIn(req, 'invalid_request', { email: email || undefined });
    throw new AppError('Email and password are required');
  }

  let user = await User.findOne({ email }).select('+password');

  // The reply never says which check failed; the sign-in history does.
  if (!user || user.status !== 'active') {
    await recordSignIn(req, user ? 'account_disabled' : 'unknown_account', { email, ...(user ? { userId: user._id.toString(), role: user.role, institutionId: user.institutionId } : {}) });
    throw new AppError('Invalid credentials', 401);
  }

  const valid = await bcrypt.compare(password, user.password);
  if (!valid) {
    await recordSignIn(req, 'wrong_password', { email, userId: user._id.toString(), role: user.role, institutionId: user.institutionId });
    throw new AppError('Invalid credentials', 401);
  }

  user = await ensureStudentLink(user);
  const token = signToken(user);
  await recordSignIn(req, 'success', { email, userId: user._id.toString(), role: user.role, institutionId: user.institutionId });

  res.json({
    token,
    user: await sessionUser(user),
  });
});

export const register = asyncHandler(async (req: Request, res: Response) => {
  const body = ensurePlainObject(req.body);
  rejectMongoOperators(body);
  // Invite-only (P1): accounts are created from invitations, not self-registration.
  if (getConfig().registrationInviteOnly) {
    throw new AppError('Registration is by invitation only', 403, 'INVITE_ONLY');
  }
  const email = normalizeEmail(body.email);
  const password = validatePassword(body.password);
  const requestedRole = body.role;
  const name = getOptionalString(body, 'name', { max: 120 }) || email.split('@')[0];

  if (requestedRole !== undefined) {
    if (!isUserRole(requestedRole)) {
      throw new AppError('Invalid role', 400, 'INVALID_ROLE');
    }
    if (requestedRole !== PUBLIC_REGISTRATION_ROLE) {
      throw new AppError(
        'Public registration is limited to student accounts',
        403,
        'PUBLIC_ROLE_NOT_ALLOWED'
      );
    }
  }

  if (getOptionalId(body, 'institutionId') || getOptionalId(body, 'schoolId')) {
    throw new AppError(
      'Public registration cannot assign institution scope',
      403,
      'PUBLIC_INSTITUTION_SCOPE_NOT_ALLOWED'
    );
  }

  const existing = await User.findOne({ email });
  if (existing) {
    throw new AppError('User already exists', 409);
  }

  const hashed = await bcrypt.hash(password, getConfig().bcryptRounds);
  let user = await User.create({
    email,
    password: hashed,
    role: PUBLIC_REGISTRATION_ROLE,
    name,
  });

  user = await ensureStudentLink(user);
  const token = signToken(user);

  res.status(201).json({
    token,
    user: await sessionUser(user),
  });
});

// One-click, no-password login used only by the public demo (enara.app "Try
// Demo" -> enara-platform /demo). Gated behind DEMO_MODE_ENABLED so it can
// never be reachable in a real production deploy without an explicit,
// separate opt-in (see config/env.ts). Deliberately does NOT accept email or
// password, and never creates a user on the fly -- it can only issue a token
// for one of a fixed set of pre-seeded demo accounts (see scripts/seedDemo.ts
// and config/demo.ts). This mirrors the lesson from a prior incident where
// login used to auto-create an admin account for any unrecognized credentials.
export const demoLogin = asyncHandler(async (req: Request, res: Response) => {
  if (!getConfig().demoModeEnabled) {
    throw new AppError('Demo login is not enabled', 404, 'NOT_FOUND');
  }

  const body = ensurePlainObject(req.body);
  rejectMongoOperators(body);
  const role = body.role;

  if (!isDemoRole(role)) {
    throw new AppError(
      'role must be one of: student, teacher, admin',
      400,
      'INVALID_ROLE'
    );
  }

  const email = DEMO_USER_EMAILS[role];
  const user = await User.findOne({
    email,
    institutionId: DEMO_INSTITUTION_ID,
  }).select('+password');

  if (!user || user.status !== 'active') {
    throw new AppError(
      'Demo account is not provisioned. Run scripts/seedDemo.ts.',
      503,
      'DEMO_NOT_SEEDED'
    );
  }

  const token = signToken(user);

  res.json({
    token,
    user: await sessionUser(user),
  });
});

export const createUser = asyncHandler(async (req: AuthRequest, res: Response) => {
  const actor = currentUser(req);
  const body = ensurePlainObject(req.body);
  rejectMongoOperators(body);

  const email = normalizeEmail(body.email);
  const password = validatePassword(body.password);
  const name = getOptionalString(body, 'name', { max: 120 }) || email.split('@')[0];
  const requestedRole = body.role;
  if (!isUserRole(requestedRole)) {
    throw new AppError('Invalid role', 400, 'INVALID_ROLE');
  }

  if (actor.role !== 'enara-admin' && isPrivilegedRole(requestedRole as Role)) {
    throw new AppError('Only Enara admins can create privileged accounts', 403, 'FORBIDDEN');
  }

  const requestedInstitutionId = getOptionalId(body, 'institutionId') || getOptionalId(body, 'schoolId');
  const institutionId =
    requestedRole === 'enara-admin'
      ? requestedInstitutionId
      : resolveWriteInstitutionId(req, requestedInstitutionId);

  const existing = await User.findOne({ email });
  if (existing) {
    throw new AppError('User already exists', 409, 'CONFLICT');
  }

  const hashed = await bcrypt.hash(password, getConfig().bcryptRounds);
  let user = await User.create({
    email,
    password: hashed,
    role: requestedRole,
    name,
    institutionId,
  });

  if (requestedRole === 'student') {
    user = await ensureStudentLink(user);
  }

  res.status(201).json({
    user: {
      email: user.email,
      role: user.role,
      name: user.name,
      studentId: user.studentId,
      institutionId: user.institutionId,
      status: user.status,
    },
  });
});

// POST /api/auth/password-reset/request { email } (P1). Always 202, so the
// answer does not reveal whether an account exists.
export const requestPasswordResetHandler = asyncHandler(async (req: Request, res: Response) => {
  const body = ensurePlainObject(req.body);
  rejectMongoOperators(body);
  let email: string | undefined;
  try {
    email = normalizeEmail(body.email);
  } catch {
    email = undefined;
  }
  if (email) await requestPasswordReset(email);
  res.status(202).json({ ok: true });
});

// POST /api/auth/password-reset/confirm { token, password } (P1): single use.
export const confirmPasswordResetHandler = asyncHandler(async (req: Request, res: Response) => {
  const body = ensurePlainObject(req.body);
  rejectMongoOperators(body);
  const token = typeof body.token === 'string' && body.token.length <= 200 ? body.token : '';
  if (!token) throw new AppError('This reset link is invalid, used or expired', 400, 'RESET_TOKEN_INVALID');
  await confirmPasswordReset(token, validatePassword(body.password));
  res.json({ ok: true });
});

// POST /api/auth/password/change { currentPassword, newPassword }: the signed-in
// account chooses a new password. Required after a school admin set the
// password (mustChangePassword); open to everyone otherwise. Other sessions of
// the account stop, and this one gets a fresh token.
export const changePassword = asyncHandler(async (req: AuthRequest, res: Response) => {
  const body = ensurePlainObject(req.body);
  rejectMongoOperators(body);
  const current = typeof body.currentPassword === 'string' ? body.currentPassword : '';
  const next = validatePassword(body.newPassword);
  const user = await User.findById(req.user!.id).select('+password');
  if (!user || user.status !== 'active') throw new AppError('Not signed in', 401);
  if (!current || current.length > 1024 || !(await bcrypt.compare(current, user.password))) {
    throw new AppError('Your current password is not right', 400, 'WRONG_PASSWORD');
  }
  if (next === current) throw new AppError('Choose a password different from the current one', 400, 'SAME_PASSWORD');
  user.password = await bcrypt.hash(next, getConfig().bcryptRounds);
  user.mustChangePassword = undefined;
  user.tokenVersion = (user.tokenVersion ?? 0) + 1;
  await user.save();
  await recordAudit('password_changed', req.user, { institutionId: user.institutionId, type: 'user', id: user._id.toString() });
  res.json({ token: signToken(user), user: await sessionUser(user) });
});
