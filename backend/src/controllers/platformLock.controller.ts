import { Response } from 'express';
import { AuthRequest } from '../middleware/auth.middleware';
import { asyncHandler, AppError } from '../middleware/errorHandler';
import { AssessmentAttempt } from '../models/AssessmentAttempt';
import { Assignment } from '../models/Assignment';
import { Institution } from '../models/Institution';
import { User } from '../models/User';
import { recordAudit } from '../services/auditTrail';
import { lastSubmissionFor } from '../services/assignments';
import { recordGradeChange } from '../services/gradeLedger';
import { lmsResultChanged } from '../integrations/lms/core/gradeEvents';
import { lockedExamOn } from '../services/lockedExam';
import { examIntegrityOn } from '../examIntegrity/switch';
import { EXAM_MODES, REOPEN_UNSET, draftFromAnswers, markFlagReopened, platformLockOn, schoolExamSettings, timeAfterReopen, undoAttemptEvidence, type ExamMode } from '../services/platformLock';
import { ensurePlainObject } from '../utils/validation';
import { logger } from '../utils/logging';
import { loadAssignmentForStaff } from './assignments.controller';

// In-platform lock, staff side (services/platformLock.ts, docs/lms/PLATFORM_LOCK.md).

/**
 * POST /api/assignments/:id/attempts/:attemptId/reopen — the class's teacher or the director reopens an attempt the in-platform
 * lock closed. The same attempt goes back to in progress with the student's answers and the time they had left (an extension when
 * the due date has passed); its grade is undone everywhere it went: the grade fields, the learning evidence (invalidated, kept),
 * the grade ledger (reopened) and the LMS gradebook (cleared until it is submitted again). The exam integrity flag is updated in
 * the same request. 409 when it was not closed by the lock, was reopened already, or cannot be reopened now.
 */
export const reopenAutoClosedAttempt = asyncHandler(async (req: AuthRequest, res: Response) => {
  const user = req.user!;
  // The class's teacher (their own classes) or the director (the whole school); nobody else, ENARA staff included.
  if (user.role !== 'teacher' && user.role !== 'admin') throw new AppError('Only the class teacher or the director can reopen a test', 403, 'FORBIDDEN');
  const a = await loadAssignmentForStaff(req, String(req.params.id));
  const attempt = await AssessmentAttempt.findOne({ id: String(req.params.attemptId), assignmentId: a.id, institutionId: a.institutionId });
  if (!attempt) throw new AppError('Attempt not found', 404, 'NOT_FOUND');
  const lock = attempt.platformLock;
  const closes = lock?.closes ?? 0;
  if (attempt.status !== 'submitted' || !lock || closes <= (lock.reopens?.length ?? 0) || !lock.closedAt) {
    throw new AppError('This test was not closed automatically, or it was reopened already', 409, 'NOT_AUTO_CLOSED');
  }
  if (a.state === 'closed' || a.state === 'archived') throw new AppError('Open the assignment again first: it is closed', 409, 'ASSIGNMENT_CLOSED');
  const newer = await AssessmentAttempt.exists({ assignmentId: a.id, studentId: attempt.studentId, id: { $ne: attempt.id }, createdAt: { $gt: attempt.get('createdAt') } });
  if (newer) throw new AppError('The student has a newer attempt on this assignment', 409, 'NEWER_ATTEMPT');
  const now = new Date();
  if (attempt.gradingStatus === 'grading_in_progress' && attempt.gradingLeaseUntil && new Date(attempt.gradingLeaseUntil) > now) {
    throw new AppError('The grader is working on this test now. Try again in a minute.', 409, 'GRADING_RUNNING');
  }
  // The time left counts from when the student left: for a silent page, its last heartbeat (the close may come much later).
  const leftAt = lock.why === 'heartbeat_lost' && lock.lastBeatAt && lock.lastBeatAt < lock.closedAt ? lock.lastBeatAt : lock.closedAt;
  const time = timeAfterReopen({ expiresAt: attempt.expiresAt, closedAt: leftAt, lastSubmission: lastSubmissionFor(a, attempt.studentId), now });
  const name = ((await User.findById(user.id).select('name').lean()) as { name?: string } | null)?.name ?? null;
  const reopenNo = (attempt.reopenCount ?? 0) + 1;
  let updated;
  try {
    updated = await AssessmentAttempt.findOneAndUpdate(
      // Only from the state checked above (a second click, or a grader that just started, changes nothing).
      { id: attempt.id, status: 'submitted', 'platformLock.closes': closes, gradingStatus: attempt.gradingStatus ?? { $exists: false } },
      {
        $set: {
          status: 'in-progress',
          answers: [],
          draftAnswers: draftFromAnswers(attempt.answers),
          draftSavedAt: now,
          reopenCount: reopenNo,
          // The student confirms the warning again when they continue; no clock runs until then.
          'platformLock.acceptedAt': null,
          'platformLock.lastBeatAt': null,
          ...(time.expiresAt ? { expiresAt: time.expiresAt } : {}),
        },
        $unset: { ...REOPEN_UNSET },
        $push: {
          'platformLock.reopens': { at: now, by: user.id, byName: name, expiresAt: time.expiresAt },
          history: { at: now, by: user.id, action: 'reopened', reason: `closed automatically (${lock.why ?? 'left the page'}); reopened by ${user.role === 'admin' ? 'the director' : 'the teacher'}` },
        },
      },
      { new: true },
    );
  } catch (error) {
    // One open attempt per student and assessment: they have another open attempt on the same test.
    if ((error as { code?: number }).code === 11000) throw new AppError('The student has another open attempt on this test', 409, 'OTHER_ATTEMPT_OPEN');
    throw error;
  }
  if (!updated) throw new AppError('This test changed meanwhile. Reload the page.', 409, 'NOT_AUTO_CLOSED');
  if (time.extensionDueAt) {
    await Assignment.updateOne(
      { id: a.id },
      {
        $push: {
          extensions: { studentId: attempt.studentId, dueAt: time.extensionDueAt, by: user.id, at: now, reason: 'Reopened after the in-platform lock closed the test' },
          history: { at: now, by: user.id, action: 'extension', detail: { studentId: attempt.studentId, dueAt: time.extensionDueAt, reason: 'platform_lock_reopen' } },
        },
      },
    );
  }
  // Undo the grade everywhere it went (each step logs and carries on: the reopen itself has happened).
  let evidenceInvalidated = 0;
  try {
    evidenceInvalidated = await undoAttemptEvidence(attempt, user.id, reopenNo);
  } catch (error) {
    logger.warn('platform_lock_reopen_evidence_failed', { attemptId: attempt.id, error: String((error as Error)?.message ?? error) });
  }
  await recordGradeChange(attempt.id, 'reopened', user.id, { note: `in-platform lock: closed (${lock.why ?? 'left'}) and reopened` });
  await lmsResultChanged(attempt.id, 'reopened');
  const flag = attempt.institutionId && examIntegrityOn(attempt.institutionId) ? await markFlagReopened(attempt.id, { id: user.id, name }, now) : null;
  await recordAudit('assignment_attempt_reopened', user, { institutionId: a.institutionId, type: 'assessment_attempt', id: attempt.id }, { assignmentId: a.id, studentId: attempt.studentId, why: lock.why, evidenceInvalidated, extensionDueAt: time.extensionDueAt });
  res.json({ attempt: { id: updated.id, status: updated.status, expiresAt: updated.expiresAt ?? null }, flag: flag ?? null });
});

// The director's exam settings: the default exam mode for new assignments (Normal until changed), and "Safe Exam Browser is
// installed on our school's devices" (off until changed; only then are teachers offered "Locked exam"). Teachers read them.
const modesOffered = (sebInstalled: boolean): ExamMode[] =>
  EXAM_MODES.filter((m) => m === 'normal' || (m === 'platform_lock' ? platformLockOn() : lockedExamOn() && sebInstalled));

export async function schoolExamDefault(institutionId: string | null | undefined): Promise<ExamMode> {
  const settings = await schoolExamSettings(institutionId);
  return modesOffered(settings.sebInstalled).includes(settings.defaultMode) ? settings.defaultMode : 'normal';
}

async function settingsView(institutionId: string | null | undefined, canChange: boolean) {
  const settings = await schoolExamSettings(institutionId);
  const modes = modesOffered(settings.sebInstalled);
  return {
    defaultMode: modes.includes(settings.defaultMode) ? settings.defaultMode : 'normal',
    modes,
    sebInstalled: settings.sebInstalled,
    // Whether the site offers locked exams at all (switch LMS_LOCKED_EXAM_ENABLED): the director's setting is shown only then.
    sebAvailable: lockedExamOn(),
    canChange,
  };
}

// GET /api/assignments/exam-settings
export const getExamSettings = asyncHandler(async (req: AuthRequest, res: Response) => {
  res.json(await settingsView(req.user!.institutionId, req.user!.role === 'admin'));
});

// PUT /api/assignments/exam-settings { defaultMode?, sebInstalled? } — the director only.
export const setExamSettings = asyncHandler(async (req: AuthRequest, res: Response) => {
  const user = req.user!;
  if (user.role !== 'admin' || !user.institutionId) throw new AppError('Only the director can change the school\'s exam settings', 403, 'FORBIDDEN');
  const body = ensurePlainObject(req.body);
  if (body.defaultMode === undefined && body.sebInstalled === undefined) throw new AppError('Send defaultMode or sebInstalled', 400, 'VALIDATION_ERROR');
  if (body.sebInstalled !== undefined && typeof body.sebInstalled !== 'boolean') throw new AppError('sebInstalled must be true or false', 400, 'VALIDATION_ERROR');
  const before = await schoolExamSettings(user.institutionId);
  const sebInstalled = typeof body.sebInstalled === 'boolean' ? body.sebInstalled : before.sebInstalled;
  let mode = before.defaultMode;
  if (body.defaultMode !== undefined) {
    if (typeof body.defaultMode !== 'string' || !(EXAM_MODES as readonly string[]).includes(body.defaultMode)) throw new AppError('defaultMode must be normal, platform_lock or locked_exam', 400, 'VALIDATION_ERROR');
    if (!modesOffered(sebInstalled).includes(body.defaultMode as ExamMode)) {
      throw new AppError(body.defaultMode === 'locked_exam' && lockedExamOn() ? 'Turn on "Safe Exam Browser is installed on our school\'s devices" first' : 'This exam mode is not available on this site yet', 409, 'EXAM_MODE_UNAVAILABLE');
    }
    mode = body.defaultMode as ExamMode;
  }
  // Safe Exam Browser no longer installed: a "Locked exam" default goes back to Normal (existing locked exams keep working: a student
  // without SEB takes them under the in-platform lock).
  if (mode === 'locked_exam' && !sebInstalled) mode = 'normal';
  await Institution.updateOne({ id: user.institutionId }, { $set: { 'examSettings.defaultMode': mode, 'examSettings.sebInstalled': sebInstalled, 'examSettings.updatedAt': new Date(), 'examSettings.updatedBy': user.id } });
  if (mode !== before.defaultMode) await recordAudit('school_exam_default_changed', user, { institutionId: user.institutionId, type: 'institution', id: user.institutionId }, { defaultMode: mode });
  if (sebInstalled !== before.sebInstalled) await recordAudit('school_seb_installed_changed', user, { institutionId: user.institutionId, type: 'institution', id: user.institutionId }, { sebInstalled });
  res.json(await settingsView(user.institutionId, true));
});
