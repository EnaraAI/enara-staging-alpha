// In-platform lock (anti-cheating, owner request 14 Dec 2026; docs/lms/PLATFORM_LOCK.md).
//
// An assignment's exam mode is Normal, In-platform lock or Locked exam (Safe Exam Browser). With the in-platform lock:
//   - the student confirms a warning before any question is sent (start: platformLockAccepted);
//   - the page asks for full screen where the browser allows it, and blocks copy, paste and the right-click menu;
//   - leaving the exam page closes and submits the attempt: the page says so at once (page_hidden: another tab or app, the
//     page hidden or closed; fullscreen_exit), and the server closes it by itself when the page's heartbeat (every
//     PLATFORM_LOCK_BEAT_MS) has been silent for PLATFORM_LOCK_LOST_MS (heartbeat_lost). A blur alone never closes it.
//   - the close is a real submit of the answers so far (by system:platform-lock); the school's exam integrity records it and
//     raises a high flag (when the school has exam integrity on);
//   - the class's teacher or the director reopens it with one click: the same attempt goes back to in progress with its
//     answers and its remaining time; its grade, learning evidence and LMS grade are undone (controllers/platformLock.controller.ts).
import { randomUUID } from 'crypto';
import type { IAssignment } from '../models/Assignment';
import type { IAttemptAnswer } from '../models/AssessmentAttempt';
import { logger } from '../utils/logging';

/** Switch LMS_EXAM_PLATFORM_LOCK_ENABLED: off = the option is not offered and nothing is enforced. */
export const PLATFORM_LOCK_FLAG = 'LMS_EXAM_PLATFORM_LOCK_ENABLED';
export function platformLockOn(source: NodeJS.ProcessEnv = process.env): boolean {
  return String(source[PLATFORM_LOCK_FLAG] ?? '').trim().toLowerCase() === 'true';
}

/** The page's heartbeat interval, and how long the server waits without one before it closes the attempt (approved design). */
export const PLATFORM_LOCK_BEAT_MS = 5_000;
export const PLATFORM_LOCK_LOST_MS = 30_000;
/** No time limit: a reopen after the due date gives this long (an extension for the student). */
export const REOPEN_MIN_MS = 30 * 60_000;

export const LOCK_WHYS = ['page_hidden', 'fullscreen_exit', 'heartbeat_lost'] as const;
export type LockWhy = (typeof LOCK_WHYS)[number];
export const LOCK_SOURCE = 'platform_lock';
export const LOCK_FLAG_TYPE = 'auto_closed';
export const LOCK_VERSION = 'platform-lock-v1';
export const LOCK_ACTOR = 'system:platform-lock';

export type ExamMode = 'normal' | 'platform_lock' | 'locked_exam';
export const EXAM_MODES: readonly ExamMode[] = ['normal', 'platform_lock', 'locked_exam'];

/**
 * The director's exam settings for a school: the default mode for new assignments, and whether Safe Exam Browser is installed on
 * the school's devices (off unless the director turned it on; then "Locked exam (Safe Exam Browser)" is not offered to teachers).
 */
export async function schoolExamSettings(institutionId: string | null | undefined): Promise<{ defaultMode: ExamMode; sebInstalled: boolean }> {
  if (!institutionId) return { defaultMode: 'normal', sebInstalled: false };
  const { Institution } = await import('../models/Institution');
  const school = await Institution.findOne({ id: institutionId }).select('examSettings').lean();
  const mode = school?.examSettings?.defaultMode;
  return { defaultMode: mode && (EXAM_MODES as readonly string[]).includes(mode) ? mode : 'normal', sebInstalled: school?.examSettings?.sebInstalled === true };
}

/** Is the lock enforced for this assignment? (Set on it, and the switch on.) */
export function isPlatformLocked(a: Pick<IAssignment, 'platformLock'> | null | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  return a?.platformLock?.enabled === true && platformLockOn(env);
}

/** The flag's reason (fusha Arabic and English, agreed with track A). */
export function lockReason(why: LockWhy): { ar: string; en: string } {
  const lost = why === 'heartbeat_lost';
  return {
    ar: `أُغلق الاختبار تلقائيًا بسبب مغادرة الصفحة${lost ? ' (انقطع اتصال صفحة الاختبار)' : ''}.`,
    en: `The test closed automatically because the student left the page.${lost ? ' (the test page lost its connection)' : ''}`,
  };
}

// The server's own start: a restart (a deploy) heard no heartbeat while it was down, so that time never counts as leaving.
// An object so a test can move it back.
export const lockServerStart = { at: Date.now() };

type LockState = { acceptedAt?: Date | null; lastBeatAt?: Date | null; closedAt?: Date | null } | null | undefined;

/**
 * Has the page been silent too long? Only for an open attempt whose student confirmed the warning (a reopened attempt waits for
 * the student without a clock). Counted from the later of the last heartbeat and the server's own start.
 */
export function heartbeatLost(attempt: { status: string; platformLock?: LockState }, now = new Date(), bootedAt = lockServerStart.at): boolean {
  const lock = attempt.platformLock;
  if (attempt.status !== 'in-progress' || !lock?.acceptedAt) return false;
  const last = Math.max(new Date(lock.lastBeatAt ?? lock.acceptedAt).getTime(), bootedAt);
  return now.getTime() - last > PLATFORM_LOCK_LOST_MS;
}

/** The answers of a submitted attempt as draft answers again (what the student had written or chosen). Pure. */
export function draftFromAnswers(answers: Pick<IAttemptAnswer, 'questionId' | 'studentAnswer'>[]): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const a of answers ?? []) {
    if (!a?.questionId) continue;
    const v = a.studentAnswer;
    if (typeof v === 'number' ? Number.isFinite(v) : typeof v === 'string' && v.trim() !== '') out[a.questionId] = v as string | number;
  }
  return out;
}

/**
 * The time a reopened attempt gets back. With a time limit: what was left when it closed (expiresAt − closedAt), from now.
 * If the student's last moment to submit comes before that (or has passed), an extension to then: the time left, or
 * REOPEN_MIN_MS without a time limit. Pure.
 */
export function timeAfterReopen(input: { expiresAt?: Date | null; closedAt?: Date | null; lastSubmission: Date; now: Date }): { expiresAt: Date | null; extensionDueAt: Date | null } {
  const now = input.now.getTime();
  const left = input.expiresAt && input.closedAt ? Math.max(0, new Date(input.expiresAt).getTime() - new Date(input.closedAt).getTime()) : null;
  const wanted = now + (left ?? REOPEN_MIN_MS);
  const last = input.lastSubmission.getTime();
  // Without a time limit and with the due date still ahead, nothing to extend.
  const extensionDueAt = left === null ? (last < now + 5 * 60_000 ? new Date(wanted) : null) : last < wanted ? new Date(wanted) : null;
  return { expiresAt: left === null ? null : new Date(wanted), extensionDueAt };
}

/** Fields a reopen clears on the attempt: the grade and the grader's bookkeeping (the history keeps every step). */
export const REOPEN_UNSET = {
  submittedAt: 1, isLate: 1, gradingStatus: 1, totalPoints: 1, maxPoints: 1, score: 1, timeSpentSec: 1, overallFeedback: 1,
  finalizedAt: 1, finalizedBy: 1, releasedAt: 1, gradingRuns: 1, gradingLeaseUntil: 1, nextGradingAt: 1, gradingError: 1,
  exceptionReason: 1, intelligenceStatus: 1, intelligenceAttempts: 1, intelligenceUpdatedAt: 1,
} as const;

type AttemptForFlag = { id: string; studentId: string; institutionId?: string | null; assessmentId: string; assignmentId?: string | null; subject?: string; assessmentTitle?: string };

/**
 * The school's exam integrity record of an automatic close: the server's own event (page "server") and a high flag for the
 * teacher. Only when the school has exam integrity on; never throws (the close itself has happened).
 */
export async function recordAutoClose(a: Pick<IAssignment, 'id' | 'classId'>, attempt: AttemptForFlag, info: { why: LockWhy; closedAt: Date; closes: number }): Promise<void> {
  try {
    const { examIntegrityOn } = await import('../examIntegrity/switch');
    if (!attempt.institutionId || !examIntegrityOn(attempt.institutionId)) return;
    const { ExamIntegrityEvent } = await import('../examIntegrity/models');
    const { raiseFlag } = await import('../examIntegrity/flagStore');
    await ExamIntegrityEvent.create({
      id: `eie_${randomUUID().replace(/-/g, '')}`,
      institutionId: attempt.institutionId,
      studentId: attempt.studentId,
      attemptId: attempt.id,
      kind: 'assignment',
      assessmentId: attempt.assessmentId,
      assignmentId: a.id,
      type: 'attempt_auto_closed',
      questionId: null,
      at: info.closedAt,
      clientAt: info.closedAt,
      receivedAt: info.closedAt,
      deviceHash: 'server',
      pageId: 'server',
      seq: info.closes,
      ua: null,
    }).catch((error: { code?: number }) => { if (error?.code !== 11000) throw error; });
    await raiseFlag({
      institutionId: attempt.institutionId,
      studentId: attempt.studentId,
      attemptId: attempt.id,
      assessmentId: attempt.assessmentId,
      assignmentId: a.id,
      classId: a.classId,
      subject: attempt.subject ?? null,
      assessmentTitle: attempt.assessmentTitle ?? null,
      type: LOCK_FLAG_TYPE,
      source: LOCK_SOURCE,
      strength: 'high',
      route: 'flag_teacher',
      reason: lockReason(info.why),
      evidence: { assignmentId: a.id, attemptId: attempt.id, reopenable: true, closedAt: info.closedAt.toISOString(), why: info.why, closes: info.closes },
      detectorVersion: LOCK_VERSION,
    });
  } catch (error) {
    logger.warn('platform_lock_integrity_record_failed', { attemptId: attempt.id, error: String((error as Error)?.message ?? error) });
  }
}

/** A reopen on the flag (same request as the reopen): no longer reopenable, who and when, and a history line. Null without one. */
export async function markFlagReopened(attemptId: string, by: { id: string; name?: string | null }, at: Date) {
  const { ExamIntegrityFlag } = await import('../examIntegrity/models');
  return ExamIntegrityFlag.findOneAndUpdate(
    { attemptId, type: LOCK_FLAG_TYPE, source: LOCK_SOURCE },
    {
      $set: {
        'evidence.reopenable': false,
        'evidence.reopenedAt': at.toISOString(),
        'evidence.reopenedBy': by.id,
        'evidence.reopenedByName': by.name ?? null,
        'evidence.reopened': { by: by.id, byName: by.name ?? null, at: at.toISOString() },
      },
      $push: { history: { at, by: by.id, action: 'reopened' } },
    },
    { new: true, lean: true },
  );
}

/**
 * The learning evidence an attempt's grade gave, undone at a reopen: its graded events are marked superseded (kept) and the
 * evidence made from them is invalidated (kept, with who and why), so mastery is computed again without them. The new grade
 * gives new events (grading.ts: keys carry the reopen count). Returns how many evidence records were invalidated.
 */
export async function undoAttemptEvidence(attempt: { id: string; studentId: string }, by: string, reopenNo: number): Promise<number> {
  const attemptId = attempt.id;
  const { LearningEvent } = await import('../models/LearningEvent');
  const { LearningEvidence } = await import('../models/LearningEvidence');
  const { invalidateEvidence } = await import('./evidenceProcessor');
  const events = await LearningEvent.find({
    studentId: attempt.studentId, // the index (studentId, at)
    'refs.attemptId': attemptId,
    type: { $in: ['question_answered', 'assessment_submitted'] },
    supersededBy: { $exists: false },
  }).select('id').lean();
  if (!events.length) return 0;
  const ids = events.map((e) => e.id);
  await LearningEvent.updateMany({ id: { $in: ids }, supersededBy: { $exists: false } }, { $set: { supersededBy: `reopen:${attemptId}:${reopenNo}` } });
  const evidence = await LearningEvidence.find({ sourceEventId: { $in: ids }, invalidatedAt: { $exists: false } }).select('id').lean();
  let n = 0;
  for (const e of evidence) if (await invalidateEvidence(e.id, by, 'attempt reopened after the in-platform lock closed it')) n += 1;
  return n;
}
