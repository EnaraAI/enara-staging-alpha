import { randomUUID } from 'crypto';
import { AppError } from '../middleware/errorHandler';
import { ExamIntegrityFlag, FLAG_ROUTES, FLAG_STATUSES, FLAG_STRENGTHS, type FlagRoute, type FlagStatus, type FlagStrength, type IExamIntegrityFlag } from './models';

// The flags store's two writes (docs/lms/ANTI_CHEAT.md), shared by every detector:
//   raiseFlag   a detector raises (or updates) its flag on one attempt. A flag already reviewed keeps its review; a raise never
//               punishes, changes a grade or tells the student anything.
//   reviewFlag  a teacher or the director marks a flag "normal" or "needs follow-up" (the page checks who may).

/** Evidence larger than this is refused (it is JSON for the review page, not a log). */
export const MAX_EVIDENCE_BYTES = 20_000;

export interface RaiseInput {
  institutionId: string;
  studentId: string;
  attemptId: string;
  assessmentId: string;
  assignmentId?: string | null;
  classId?: string | null;
  subject?: string | null;
  assessmentTitle?: string | null;
  type: string;
  source: string;
  strength: FlagStrength;
  /** Where it goes (models.ts FLAG_ROUTES); flag_teacher when not given. */
  route?: FlagRoute;
  score?: number | null;
  reason: { ar: string; en: string };
  evidence: Record<string, unknown>;
  detectorVersion: string;
}

function checkRaise(i: RaiseInput) {
  if (!/^[a-z][a-z0-9_]{1,39}$/.test(i.type)) throw new Error(`flag type "${i.type}" must be snake_case`);
  if (!/^[a-z][a-z0-9_]{1,29}$/.test(i.source)) throw new Error(`flag source "${i.source}" must be snake_case`);
  if (!(FLAG_STRENGTHS as readonly string[]).includes(i.strength)) throw new Error(`flag strength "${i.strength}" is not low, medium or high`);
  if (i.route !== undefined && !(FLAG_ROUTES as readonly string[]).includes(i.route)) throw new Error(`flag route "${i.route}" is not one of ${FLAG_ROUTES.join(', ')}`);
  if (!i.reason?.ar?.trim() || !i.reason?.en?.trim()) throw new Error('a flag needs its reason in Arabic and English');
  if (!i.institutionId || !i.studentId || !i.attemptId || !i.assessmentId) throw new Error('a flag needs its school, student, attempt and assessment');
  if (Buffer.byteLength(JSON.stringify(i.evidence ?? {})) > MAX_EVIDENCE_BYTES) throw new Error('flag evidence is too large');
}

/**
 * Raises a flag, or updates the same flag (attempt, type, source) when it already exists: strength, score, reason and evidence are
 * replaced and the change is added to its history; status and review stay as the reviewer left them.
 */
export async function raiseFlag(input: RaiseInput): Promise<IExamIntegrityFlag> {
  checkRaise(input);
  const now = new Date();
  const key = { attemptId: input.attemptId, type: input.type, source: input.source };
  const set = {
    institutionId: input.institutionId,
    studentId: input.studentId,
    assessmentId: input.assessmentId,
    assignmentId: input.assignmentId ?? null,
    classId: input.classId ?? null,
    subject: input.subject ?? null,
    assessmentTitle: input.assessmentTitle ?? null,
    strength: input.strength,
    route: input.route ?? 'flag_teacher',
    score: typeof input.score === 'number' ? Math.max(0, Math.min(1, input.score)) : null,
    reason: { ar: input.reason.ar.trim(), en: input.reason.en.trim() },
    evidence: input.evidence ?? {},
    detectorVersion: input.detectorVersion,
  };
  const previous = await ExamIntegrityFlag.findOne(key).select('strength route').lean();
  const by = `system:${input.source}`;
  const entries = previous
    ? [
      ...(previous.strength !== input.strength ? [{ at: now, by, action: 'strength_changed', from: previous.strength, to: input.strength }] : []),
      ...((previous.route ?? 'flag_teacher') !== set.route ? [{ at: now, by, action: 'route_changed', from: previous.route ?? 'flag_teacher', to: set.route }] : []),
    ]
    : [{ at: now, by, action: 'raised', to: input.strength }];
  try {
    const doc = await ExamIntegrityFlag.findOneAndUpdate(
      key,
      {
        $set: set,
        $setOnInsert: { id: `eif_${randomUUID().replace(/-/g, '')}`, status: 'new' },
        ...(entries.length ? { $push: { history: { $each: entries } } } : {}),
      },
      { upsert: true, new: true, lean: true },
    );
    return doc as IExamIntegrityFlag;
  } catch (error) {
    // Two raises at once: the other one created it; update it instead.
    if ((error as { code?: number }).code !== 11000) throw error;
    return (await ExamIntegrityFlag.findOneAndUpdate(key, { $set: set }, { new: true, lean: true })) as IExamIntegrityFlag;
  }
}

/** Marks a flag reviewed. The caller has already checked the reviewer may see this flag. */
export async function reviewFlag(id: string, status: FlagStatus, reviewer: { id: string; name?: string | null }, note?: string | null): Promise<IExamIntegrityFlag> {
  if (!(FLAG_STATUSES as readonly string[]).includes(status) || status === 'new') throw new AppError('status must be normal or needs_followup', 400, 'VALIDATION_ERROR');
  const current = await ExamIntegrityFlag.findOne({ id }).select('status').lean();
  if (!current) throw new AppError('Flag not found', 404, 'NOT_FOUND');
  const now = new Date();
  const trimmed = typeof note === 'string' && note.trim() ? note.trim().slice(0, 500) : null;
  const doc = await ExamIntegrityFlag.findOneAndUpdate(
    { id },
    {
      $set: { status, reviewedBy: reviewer.id, reviewedByName: reviewer.name ?? null, reviewedAt: now, ...(trimmed !== null ? { reviewNote: trimmed } : {}) },
      $push: { history: { at: now, by: reviewer.id, action: 'reviewed', from: current.status, to: status, note: trimmed } },
    },
    { new: true, lean: true },
  );
  return doc as IExamIntegrityFlag;
}
