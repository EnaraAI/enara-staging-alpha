import { forLearner } from '../assessment/questionBridge';
import { NextFunction, Response } from 'express';
import { AuthRequest } from '../middleware/auth.middleware';
import { asyncHandler, AppError } from '../middleware/errorHandler';
import { randomUUID } from 'crypto';
import { AssessmentAttempt, type IAppeal, type IAttemptAnswer } from '../models/AssessmentAttempt';
import { Assignment, type IAssignment } from '../models/Assignment';
import type { IQuestion } from '../models/Assessment';
import { getEnrolledInstances } from '../services/studentCourseService';
import { getVersion, questionPoints } from '../services/assessmentVersions';
import { dueFor, lastSubmissionFor, studentStatus, submissionWindow } from '../services/assignments';
import { gradeAnswers, totals } from '../services/grading';
import { kickGrading, needsAiEvaluation, startGrading } from '../services/autoGrading';
import { isFeatureEnabled } from '../services/featureFlags';
import { recordLearningEvent } from '../services/learningEvents';
import { generateAttemptId } from '../utils/idGenerator';
import { CONVERSATION_QUESTION_TYPES, MAX_REPLY_CHARS, answerFor, decideFollowUp, nextTurns } from '../services/conversationExam';
import { ensurePlainObject, getOptionalString, getRequiredString, rejectMongoOperators } from '../utils/validation';
import { evidenceFor, publicSettings } from '../services/speakingExam';
import { foldForStudent } from '../services/multiClass';
import { lmsResultChanged } from '../integrations/lms/core/gradeEvents';
import { recordGradeChange } from '../services/gradeLedger';
import { mishkat7bWarmDue, prewarmMishkat7b } from '../assessment/grading-engine/mishkat7b/warm';
import { isLocked, lockedExamStatus, sebVerified } from '../services/lockedExam';
import { integrityFor } from '../examIntegrity/events';
import { scheduleDeviceChecks } from '../examIntegrity/runDeviceChecks';
import { orderForAttempt, shuffleOn } from '../services/examShuffle';
import { studentHas } from '../services/accessibility';
import { LOCK_ACTOR, LOCK_WHYS, PLATFORM_LOCK_BEAT_MS, PLATFORM_LOCK_LOST_MS, heartbeatLost, isPlatformLocked, recordAutoClose, type LockWhy } from '../services/platformLock';
import { Institution } from '../models/Institution';
import { Student } from '../models/Student';
import { validZone } from '../schoolApp/schoolTime';
import { freezePredictionSafely } from '../services/prediction/predictionService';

/** The learner's school clock (Institution.timeZone, e.g. Asia/Riyadh), so the page shows dates in the school's time even when an
 * assignment was saved with UTC; null when the school has none. */
async function schoolTimeZoneOf(req: AuthRequest): Promise<string | null> {
  const institutionId = req.user!.institutionId ?? (await Student.findOne({ id: req.user!.studentId }).select('institutionId').lean())?.institutionId;
  if (!institutionId) return null;
  const tz = (await Institution.findOne({ id: institutionId }).select('timeZone').lean())?.timeZone;
  return validZone(tz) ? tz : null;
}

// Network and clock tolerance around deadlines and time limits.
export const GRACE_MS = 2 * 60 * 1000;

// In-platform lock (services/platformLock.ts): written exams only.
const lockedHere = (a: IAssignment) => isPlatformLocked(a) && (a.format ?? 'written') === 'written';
/** Attempts on this assignment can be under the lock: an in-platform lock assignment, or a Safe Exam Browser exam (its fallback). */
const lockCapable = (a: IAssignment) => isLocked(a) || lockedHere(a);
export type AttemptMode = 'seb' | 'platform_lock' | 'normal';
/**
 * The exam mode of this request, decided by the server: on a Safe Exam Browser exam, 'seb' when SEB with this exam's settings is
 * verified, otherwise the in-platform lock (never a refusal, never the plain flow); on an in-platform lock assignment, the lock.
 */
function modeFor(req: AuthRequest, a: IAssignment, studentId: string): AttemptMode {
  if (isLocked(a)) return sebVerified(req, a, studentId) ? 'seb' : 'platform_lock';
  return lockedHere(a) ? 'platform_lock' : 'normal';
}
const lockTimes = { beatEveryMs: PLATFORM_LOCK_BEAT_MS, lostAfterMs: PLATFORM_LOCK_LOST_MS };
type LockRecord = { closes?: number; reopens?: unknown[]; closedAt?: Date | null; why?: string | null } | null | undefined;
/** Closed by the lock and not reopened since. */
const closedByLock = (lock: LockRecord) => !!lock && (lock.closes ?? 0) > (lock.reopens?.length ?? 0);
const withDetails = (e: AppError, details: Record<string, unknown>) => Object.assign(e, { details });
const lockClosedError = (lock: LockRecord) =>
  withDetails(new AppError('This test was closed because you left the page. Your teacher can reopen it.', 409, 'PLATFORM_LOCK_CLOSED'), { platformLock: true, why: lock?.why ?? null, closedAt: lock?.closedAt ?? null });
const lockConfirmError = () => withDetails(new AppError('Read the rules of this test and confirm them to start', 409, 'PLATFORM_LOCK_CONFIRM'), { platformLock: true });

async function visibleAssignmentsFolded(studentId: string) {
  const classes = await getEnrolledInstances(studentId);
  const items = await Assignment.find({ classId: { $in: classes.map((c) => c.id) }, state: { $in: ['published', 'closed'] } })
    .sort({ dueAt: 1 })
    .limit(200);
  // Multi-class step 6 (Q6): the same assessment set in two of a multi-class
  // student's classes is shown once (no change for anyone else).
  return foldForStudent(studentId, items.filter((a) => !a.studentIds?.length || a.studentIds.includes(studentId)));
}

export async function loadMine(studentId: string, id: string) {
  const { items, alias } = await visibleAssignmentsFolded(studentId);
  // A folded duplicate opens the one kept, so its attempts never double up (Q6).
  const want = alias.get(id) ?? id;
  const a = items.find((x) => x.id === want);
  if (!a) throw new AppError('Assignment not found', 404, 'ASSIGNMENT_NOT_FOUND');
  return a;
}

function normalizeAnswers(raw: unknown): Record<string, string | number> {
  const answers = ensurePlainObject(raw || {}, 'answers');
  rejectMongoOperators(answers, 'answers');
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(answers)) {
    if (k.length > 80 || (typeof v !== 'string' && typeof v !== 'number') || String(v).length > 20000) {
      throw new AppError(`answers.${k} is invalid`, 400, 'VALIDATION_ERROR');
    }
    out[k] = v;
  }
  return out;
}

// Questions as students see them: no keys, explanations or private material.
function questionsForStudent(questions: IQuestion[]) {
  return questions.map((q) => {
    const plain = (typeof (q as any).toObject === 'function' ? (q as any).toObject() : { ...q }) as IQuestion & Record<string, unknown>;
    const { correctAnswer, explanation, modelAnswer, distractors, source, ...rest } = plain;
    return forLearner({ ...rest, points: questionPoints(q) } as never);
  });
}

// When the student may see correct answers on their released result.
function mayRevealKey(a: IAssignment, studentId: string, submittedCount: number, now = new Date()) {
  if (a.answerReveal === 'never') return false;
  const closed = a.state === 'closed' || now > lastSubmissionFor(a, studentId);
  if (a.answerReveal === 'after-close') return closed;
  return closed || submittedCount >= a.maxAttempts;
}

type AttemptLike = { id: string; status: string; gradingStatus?: string; submittedAt?: Date | null; isLate?: boolean; answers: IAttemptAnswer[]; totalPoints?: number; maxPoints?: number; score?: number; overallFeedback?: string; releasedAt?: Date; appeals?: IAppeal[] };

// Where a submission is, in words a student can act on. Exceptions read as
// "delayed": never a score that didn't pass validation.
export function processingState(gradingStatus?: string) {
  if (gradingStatus === 'grading_exception') return 'delayed';
  if (gradingStatus === 'needs_review' || gradingStatus === 'graded_draft' || gradingStatus === 'grading_pending' || gradingStatus === 'finalized') return 'with_teacher';
  return 'grading';
}

// A result as the student may see it: nothing before release; evaluation
// records, model answers, rubric descriptions and the history never.
function resultView(t: AttemptLike, revealKey: boolean) {
  if (t.gradingStatus !== 'released') {
    return { attemptId: t.id, submittedAt: t.submittedAt, late: !!t.isLate, released: false, processing: processingState(t.gradingStatus) };
  }
  return {
    attemptId: t.id,
    submittedAt: t.submittedAt,
    late: !!t.isLate,
    released: true,
    releasedAt: t.releasedAt,
    totalPoints: t.totalPoints,
    maxPoints: t.maxPoints,
    score: t.score,
    overallFeedback: t.overallFeedback ?? null,
    answers: t.answers.map((a) => ({
      questionId: a.questionId,
      questionText: a.questionText,
      studentAnswer: a.studentAnswer,
      points: a.points,
      maxPoints: a.maxPoints,
      feedback: a.feedback ?? null,
      scoreExplanation: a.scoreExplanation ?? null,
      strengths: a.strengths ?? [],
      improvements: a.improvements ?? [],
      // Only the score per criterion: never who scored it, its reason or any grader's name (owner, 15 Dec 2026).
      criterionScores: a.criterionScores?.map((c) => ({ criterionId: c.criterionId, levelId: c.levelId, points: c.points })),
      ...(revealKey ? { correctAnswer: a.correctAnswer, explanation: a.explanation, isCorrect: a.isCorrect } : {}),
    })),
    answerKeyShown: revealKey,
    appeals: (t.appeals ?? []).map((p) => ({ id: p.id, questionId: p.questionId, message: p.message, status: p.status, response: p.response ?? null, createdAt: p.createdAt })),
  };
}

// GET /api/me/assignments
export const listMyAssignments = asyncHandler(async (req: AuthRequest, res: Response) => {
  const studentId = req.user!.studentId!;
  const [{ items, also }, schoolTimeZone] = await Promise.all([visibleAssignmentsFolded(studentId), schoolTimeZoneOf(req)]);
  const attempts = await AssessmentAttempt.find({ studentId, assignmentId: { $in: items.map((a) => a.id) } })
    .select('assignmentId status gradingStatus submittedAt')
    .lean();
  res.json({
    schoolTimeZone,
    assignments: items.map((a) => {
      const mine = attempts.filter((t) => t.assignmentId === a.id);
      const w = submissionWindow(a, studentId);
      return {
        id: a.id,
        title: a.title,
        classId: a.classId,
        // Multi-class (Q6): the other classes that set the same assessment; one result counts for all.
        ...(also.has(a.id) ? { alsoInClassIds: also.get(a.id) } : {}),
        opensAt: a.opensAt,
        dueAt: dueFor(a, studentId),
        originalDueAt: a.dueAt,
        timeZone: a.timeZone,
        latePolicy: a.latePolicy,
        timeLimitMinutes: a.timeLimitMinutes ?? null,
        maxAttempts: a.maxAttempts,
        attemptsUsed: mine.filter((t) => t.status === 'submitted').length,
        ...studentStatus(a, studentId, mine as never),
        canSubmit: w.open,
        lateIfSubmittedNow: w.open && w.late,
        ...(isLocked(a) ? { lockedExam: true } : {}),
        ...(lockedHere(a) ? { platformLock: true } : {}),
      };
    }),
  });
});

// GET /api/me/assignments/:id
export const getMyAssignment = asyncHandler(async (req: AuthRequest, res: Response) => {
  const studentId = req.user!.studentId!;
  const a = await loadMine(studentId, String(req.params.id));
  const version = await getVersion(a.assessmentId, a.assessmentVersion);
  const mode = modeFor(req, a, studentId);
  const locked = mode === 'platform_lock';
  if (lockCapable(a)) {
    // A page that went silent too long is closed before anything is shown (server-authoritative).
    const open = await AssessmentAttempt.findOne({ studentId, assignmentId: a.id, status: 'in-progress' });
    if (open) await closeIfSilent(a, open);
  }
  const attempts = await AssessmentAttempt.find({ studentId, assignmentId: a.id }).sort({ createdAt: 1 }).lean();
  const submitted = attempts.filter((t) => t.status === 'submitted');
  const latestAttempt = attempts[attempts.length - 1];
  const lockClosed = lockCapable(a) && latestAttempt?.status === 'submitted' && closedByLock(latestAttempt.platformLock) ? latestAttempt.platformLock : null;
  kickGrading(submitted.filter((t) => t.gradingStatus !== 'released').map((t) => t.id));
  const reveal = mayRevealKey(a, studentId, submitted.length);
  const w = submissionWindow(a, studentId);
  // Mishkat7B scales to zero: opening work it grades warms it up (fire-and-forget, throttled; switch mishkat7b).
  if (w.open) prewarmMishkat7b(version.questions as unknown[]);
  const schoolTimeZone = await schoolTimeZoneOf(req);
  res.json({
    schoolTimeZone,
    assignment: {
      id: a.id,
      title: a.title,
      instructions: a.instructions ?? version.instructions ?? null,
      opensAt: a.opensAt,
      dueAt: dueFor(a, studentId),
      originalDueAt: a.dueAt,
      timeZone: a.timeZone,
      latePolicy: a.latePolicy,
      closesAt: a.latePolicy === 'accept_late' ? a.closesAt ?? null : null,
      timeLimitMinutes: a.timeLimitMinutes ?? null,
      maxAttempts: a.maxAttempts,
      tutorPolicy: a.tutorPolicy,
      format: a.format ?? 'written',
      questionCount: version.questions.length,
      totalPoints: version.totalPoints,
    },
    // Locked exam: whether this request comes from Safe Exam Browser with this exam's settings, and the links if not.
    lockedExam: lockedExamStatus(req, a, studentId),
    ...studentStatus(a, studentId, attempts as never),
    canStart: w.open && submitted.length < a.maxAttempts && !lockClosed,
    window: w,
    // In-platform lock: the warning comes before Start; a test it closed says so (and waits for the teacher to reopen it).
    // On a Safe Exam Browser exam without SEB, this is its fallback (lockedExam.fallback).
    ...(locked || lockClosed ? { platformLock: { enabled: locked, ...lockTimes, closed: lockClosed ? { why: lockClosed.why ?? null, at: lockClosed.closedAt ?? null } : null } } : {}),
    openAttemptId: attempts.find((t) => t.status === 'in-progress')?.id ?? null,
    attempts: submitted.map((t) => resultView(t as never, reveal)),
  });
});

type AttemptDoc = InstanceType<typeof AssessmentAttempt>;

// Submits an attempt with the given answers and starts automatic grading
// (autoGrading.ts): answer-key questions are scored now, anything else is
// evaluated by the grader, and the result is released as soon as it passes
// validation. Schools that turned AI grading off grade open answers by hand
// (needs_review). Idempotent: a repeated submit returns the first submission.
export async function submitAttempt(a: IAssignment, attempt: AttemptDoc, answers: Record<string, string | number>, by: string, note?: string) {
  const version = await getVersion(a.assessmentId, attempt.assessmentVersion ?? a.assessmentVersion);
  const questions = version.questions as IQuestion[];
  // A speaking exam is graded only on what the student said to the examiner
  // (never typed or saved text), and only with enough spoken evidence.
  const speaking = a.format === 'english_conversation';
  const evidence = speaking ? (attempt.speaking ? evidenceFor(questions, attempt.conversation ?? []) : 'insufficient') : undefined;
  if (speaking) {
    answers = {};
    for (const q of questions) {
      const said = answerFor((attempt.conversation ?? []).filter((t) => t.source === 'speech' || t.source === 'typed_accommodation'), q.id);
      if (said) answers[q.id] = said;
    }
  }
  const graded = gradeAnswers(questions, answers);
  const t = totals(graded);
  const now = new Date();
  const late = now > dueFor(a, attempt.studentId);
  const byId = new Map(questions.map((q) => [q.id, q]));
  const needsAi = graded.some((x) => needsAiEvaluation(byId.get(x.questionId), x));
  const handGraded = needsAi && !(await isFeatureEnabled(attempt.institutionId, 'ai_grading_enabled'));
  // By hand: open answers wait for a teacher; short answers keep the key's verdict.
  // Not enough of the student's own speech: no score is invented; the attempt
  // is marked for the teacher as insufficient evidence.
  const status = evidence === 'insufficient' ? 'grading_exception' : handGraded ? 'needs_review' : 'grading_queued';
  let claimed = await AssessmentAttempt.findOneAndUpdate(
    { id: attempt.id, status: 'in-progress' },
    {
      $set: {
        status: 'submitted',
        submittedAt: now,
        answers: graded,
        isLate: late,
        gradingStatus: status,
        totalPoints: t.totalPoints,
        maxPoints: t.maxPoints,
        score: t.complete ? t.percent : undefined,
        timeSpentSec: Math.round((now.getTime() - new Date(attempt.startedAt).getTime()) / 1000),
        // Never started speaking (no consent or mode): recorded as no evidence.
        ...(speaking ? (attempt.speaking ? { 'speaking.evidence': evidence } : { speaking: { evidence, started: false } }) : {}),
        ...(evidence === 'insufficient' ? { exceptionReason: 'insufficient_evidence' } : {}),
      },
      $unset: { draftAnswers: 1 },
      $push: { history: { at: now, by, action: 'submitted', reason: note } },
    },
    { new: true },
  );
  if (!claimed) {
    // Already submitted (a retry): return what was submitted.
    const current = await AssessmentAttempt.findOne({ id: attempt.id });
    if (current?.status === 'submitted') return current;
    throw new AppError('Attempt can no longer be submitted', 409, 'ATTEMPT_CLOSED');
  }
  // prediction (switch; nothing while off): freeze the prediction before grading can release the answers as evidence.
  await freezePredictionSafely({ attemptId: claimed.id, studentId: claimed.studentId, institutionId: claimed.institutionId, assessmentId: a.assessmentId, assessmentVersion: claimed.assessmentVersion ?? a.assessmentVersion, assignmentId: a.id, classId: a.classId, questions, startedAt: claimed.startedAt });
  await recordLearningEvent({
    studentId: claimed.studentId,
    institutionId: claimed.institutionId,
    type: 'assessment_started',
    source: 'assessment',
    verified: true,
    refs: { assessmentId: claimed.assessmentId, attemptId: claimed.id, assignmentId: a.id },
    idempotencyKey: `attempt:${claimed.id}:started`,
    at: claimed.startedAt,
  });
  // Grade ledger (inert unless switched on): the attempt's own record starts here (newer_attempt from the 2nd).
  await recordGradeChange(claimed.id, 'submitted', by.startsWith('system') ? 'system' : 'student');
  if (status === 'grading_queued') claimed = await startGrading(claimed);
  // LMS grade passback (inert unless switched on): a hand-graded or held
  // submission shows as pending in the LMS; automatic grading reports itself.
  else await lmsResultChanged(claimed.id, 'submitted');
  // Device flags (docs/lms/EXAM_DEVICE_FLAGS.md): in the background, never touching the result. Nothing while a switch is off.
  scheduleDeviceChecks(claimed.id, claimed.institutionId);
  return claimed;
}

// An open attempt past its time limit is submitted with what was saved.
async function closeExpired(a: IAssignment, attempt: AttemptDoc) {
  if (attempt.status !== 'in-progress' || !attempt.expiresAt) return attempt;
  if (Date.now() <= new Date(attempt.expiresAt).getTime() + GRACE_MS) return attempt;
  return submitAttempt(a, attempt, (attempt.draftAnswers as Record<string, string | number>) || {}, 'system:time-limit', 'time limit reached; saved answers submitted');
}

/**
 * The in-platform lock closes an open attempt: a real submit of the answers so far (the saved draft, plus what the leaving page
 * sent), recorded on the attempt (why, when, how many closes) and for the school's exam integrity. Only once: a second close, or a
 * student's own submit that got there first, changes nothing.
 */
export async function closeForLeaving(a: IAssignment, attempt: AttemptDoc, why: LockWhy, lastAnswers?: Record<string, string | number>) {
  if (attempt.status !== 'in-progress') return attempt;
  const now = new Date();
  const claimed = await AssessmentAttempt.findOneAndUpdate(
    { id: attempt.id, status: 'in-progress', 'platformLock.acceptedAt': { $ne: null } },
    { $set: { 'platformLock.closedAt': now, 'platformLock.why': why, 'platformLock.acceptedAt': null }, $inc: { 'platformLock.closes': 1 } },
    { new: true },
  );
  if (!claimed) return (await AssessmentAttempt.findOne({ id: attempt.id })) ?? attempt;
  // A conversation or speaking exam (a Safe Exam Browser exam's fallback) submits exactly what was said, as its own submit does.
  const typed = (a.format ?? 'written') === 'written' ? lastAnswers ?? {} : {};
  const answers = { ...((claimed.draftAnswers as Record<string, string | number>) || {}), ...typed };
  const notes: Record<LockWhy, string> = {
    page_hidden: 'in-platform lock: the student left the page; answers so far submitted',
    fullscreen_exit: 'in-platform lock: the student left full screen; answers so far submitted',
    heartbeat_lost: 'in-platform lock: the test page went silent; saved answers submitted',
  };
  // Not a close after all (the student's own submit landed first, or the submit failed): the claim is given back.
  const giveBack = (open: boolean) =>
    AssessmentAttempt.updateOne(
      { id: attempt.id },
      { $set: { 'platformLock.closedAt': null, 'platformLock.why': null, ...(open ? { 'platformLock.acceptedAt': attempt.platformLock?.acceptedAt ?? now } : {}) }, $inc: { 'platformLock.closes': -1 } },
    );
  let result: AttemptDoc;
  try {
    result = await submitAttempt(a, claimed, answers, LOCK_ACTOR, notes[why]);
  } catch (error) {
    // Still open (nothing was submitted): it stays open and confirmed, so the student's page carries on; the next silence closes it.
    const still = await AssessmentAttempt.findOne({ id: attempt.id }).select('status').lean();
    if (still?.status === 'in-progress') await giveBack(true);
    throw error;
  }
  const submittedBy = [...(result.history ?? [])].reverse().find((h) => h.action === 'submitted')?.by;
  if (submittedBy !== LOCK_ACTOR) {
    await giveBack(false);
    return (await AssessmentAttempt.findOne({ id: attempt.id })) ?? result;
  }
  await recordAutoClose(a, result, { why, closedAt: now, closes: claimed.platformLock?.closes ?? 1 });
  return result;
}

/** The daily sweep: locked attempts whose page went silent too long and that no request has closed yet. */
export async function sweepSilentLocks(opts: { limit?: number } = {}) {
  const cutoff = new Date(Date.now() - PLATFORM_LOCK_LOST_MS);
  const due = await AssessmentAttempt.find({ status: 'in-progress', 'platformLock.acceptedAt': { $ne: null }, 'platformLock.lastBeatAt': { $lt: cutoff } }).limit(opts.limit ?? 500);
  let closed = 0;
  for (const attempt of due) {
    const a = attempt.assignmentId ? await Assignment.findOne({ id: attempt.assignmentId }) : null;
    if (!a || !lockCapable(a) || !heartbeatLost(attempt)) continue;
    const r = await closeIfSilent(a, attempt);
    if (r.status === 'submitted') closed += 1;
  }
  return { checked: due.length, closed };
}

/**
 * A locked attempt whose page went silent too long is closed now (server-authoritative; checked on every request). One already
 * past its time limit is closed by the time limit instead (saved answers, and nothing for the teacher to reopen).
 */
export async function closeIfSilent(a: IAssignment, attempt: AttemptDoc) {
  if (!lockCapable(a)) return attempt;
  const current = await closeExpired(a, attempt);
  if (!heartbeatLost(current)) return current;
  return closeForLeaving(a, current, 'heartbeat_lost');
}

// POST /api/me/assignments/:id/attempts — starts, or returns the open attempt.
export const startAssignmentAttempt = asyncHandler(async (req: AuthRequest, res: Response) => {
  const studentId = req.user!.studentId!;
  const a = await loadMine(studentId, String(req.params.id));
  let open = await AssessmentAttempt.findOne({ studentId, assignmentId: a.id, status: 'in-progress' });
  if (open) open = await closeExpired(a, open);
  const mode = modeFor(req, a, studentId);
  // On an in-platform lock assignment, an attempt that started before the lock was switched on stays as it started (like the
  // order of questions). On a Safe Exam Browser exam without SEB the lock always applies (its fallback), also to an attempt that
  // started in SEB.
  const locked = mode === 'platform_lock' && (isLocked(a) || !(open && open.status === 'in-progress' && !open.platformLock));
  if (lockCapable(a)) {
    if (open && open.status === 'in-progress') open = await closeIfSilent(a, open);
    // Closed by the lock and not reopened: no new attempt either (the teacher reopens this one), in any mode.
    const latest = open?.status === 'in-progress' ? open : await AssessmentAttempt.findOne({ studentId, assignmentId: a.id }).sort({ createdAt: -1 });
    if (latest && latest.status === 'submitted' && closedByLock(latest.platformLock)) throw lockClosedError(latest.platformLock);
  }
  if (locked) {
    // The warning comes first: no question is sent before the student confirms it.
    if ((req.body as { platformLockAccepted?: unknown } | undefined)?.platformLockAccepted !== true) throw lockConfirmError();
    if (open && open.status === 'in-progress') {
      const now = new Date();
      const lockSet = open.platformLock
        ? { 'platformLock.acceptedAt': now, 'platformLock.lastBeatAt': now }
        : { platformLock: { acceptedAt: now, lastBeatAt: now, closedAt: null, why: null, closes: 0, reopens: [] } };
      open = (await AssessmentAttempt.findOneAndUpdate(
        { id: open.id, status: 'in-progress' },
        { $set: lockSet, $addToSet: { examModes: mode }, $push: { history: { at: now, by: req.user!.id, action: 'platform_lock_accepted' } } },
        { new: true },
      )) ?? open;
    }
  } else if (open && open.status === 'in-progress') {
    // Resumed in Safe Exam Browser (or without a lock): the lock's clock stops, since SEB keeps the student on the exam; leaving
    // SEB later asks for the rules again. The mode is recorded either way.
    const pause = mode === 'seb' && open.platformLock?.acceptedAt ? { $set: { 'platformLock.acceptedAt': null } } : {};
    open = (await AssessmentAttempt.findOneAndUpdate({ id: open.id, status: 'in-progress' }, { ...pause, $addToSet: { examModes: mode } }, { new: true })) ?? open;
  }
  const version = await getVersion(a.assessmentId, a.assessmentVersion);
  if (!open || open.status !== 'in-progress') {
    const w = submissionWindow(a, studentId);
    if (!w.open) {
      const messages = { not_open_yet: 'This assignment is not open yet', past_due: 'The due date has passed', closed: 'This assignment is closed', draft: 'Not available', archived: 'Not available' };
      throw new AppError(messages[w.reason], 403, `ASSIGNMENT_${w.reason.toUpperCase()}`);
    }
    const used = await AssessmentAttempt.countDocuments({ studentId, assignmentId: a.id, status: 'submitted' });
    if (used >= a.maxAttempts) throw new AppError('You have used all your attempts', 403, 'ATTEMPT_LIMIT_REACHED');
    const now = new Date();
    const limitEnd = a.timeLimitMinutes ? new Date(now.getTime() + a.timeLimitMinutes * 60_000) : undefined;
    const lastSubmission = lastSubmissionFor(a, studentId);
    open = await AssessmentAttempt.create({
      id: generateAttemptId(),
      assessmentId: a.assessmentId,
      assessmentTitle: a.title,
      subject: version.subject,
      studentId,
      institutionId: a.institutionId,
      status: 'in-progress',
      answers: [],
      assignmentId: a.id,
      assessmentVersion: a.assessmentVersion,
      startedAt: now,
      // A different order for each student (step 6): decided now and kept for this attempt (reload, resume, another device).
      ...(a.shuffleOrder === true && shuffleOn() && (a.format ?? 'written') === 'written' ? { shuffled: true } : {}),
      expiresAt: limitEnd && limitEnd < lastSubmission ? limitEnd : limitEnd ? lastSubmission : undefined,
      ...(locked ? { platformLock: { acceptedAt: now, lastBeatAt: now, closedAt: null, why: null, closes: 0, reopens: [] } } : {}),
      examModes: [mode],
      history: [{ at: now, by: req.user!.id, action: 'started' }, ...(locked ? [{ at: now, by: req.user!.id, action: 'platform_lock_accepted' }] : [])],
    }).catch(async (error) => {
      if ((error as { code?: number }).code !== 11000) throw error;
      // A parallel start on this assignment: use it. Otherwise the student has
      // another open attempt on the same assessment.
      const same = await AssessmentAttempt.findOne({ studentId, assignmentId: a.id, status: 'in-progress' });
      if (same) return same;
      throw new AppError('Finish your open attempt on this assessment first', 409, 'OTHER_ATTEMPT_OPEN');
    });
  }
  res.status(201).json({
    attempt: {
      id: open.id,
      startedAt: open.startedAt,
      expiresAt: open.expiresAt ?? null,
      draftAnswers: open.draftAnswers ?? {},
      draftSavedAt: open.draftSavedAt ?? null,
      conversation: open.conversation ?? [],
      conversationState: open.conversationState ?? null,
    },
    format: a.format ?? 'written',
    ...(a.format === 'english_conversation' && a.speaking ? { speaking: publicSettings(a.speaking, studentId, await studentHas(studentId, a.institutionId, 'typeInsteadOfSpeaking')), speakingAttempt: open.speaking ? { mode: open.speaking.mode, fallback: open.speaking.fallback ?? null, studentTurns: open.speaking.studentTurns } : null } : {}),
    // In this attempt's own order when it is shuffled (seeded by its id: the same order on every start, reload or device).
    // Grading never depends on it: answers are kept by question id and by the choice's own text (or option id).
    questions: open.shuffled ? orderForAttempt(questionsForStudent(version.questions as IQuestion[]), open.id) : questionsForStudent(version.questions as IQuestion[]),
    dueAt: dueFor(a, studentId),
    // Exam integrity (docs/lms/ANTI_CHEAT.md): whether the page records its events for this school.
    integrity: integrityFor(open.institutionId),
    // In-platform lock: the page sends a heartbeat this often; the server closes the test when it hears none for lostAfterMs.
    ...(locked ? { platformLock: { enabled: true, ...lockTimes } } : {}),
  });
  prewarmMishkat7b(version.questions as unknown[]);
});

// PUT /api/me/assignments/:id/attempts/:attemptId/draft { answers } — save progress.
export const saveAssignmentDraft = asyncHandler(async (req: AuthRequest, res: Response) => {
  const studentId = req.user!.studentId!;
  const a = await loadMine(studentId, String(req.params.id));
  if (a.format === 'english_conversation') throw new AppError('Speaking exams save what you say to the examiner', 409, 'SPEAKING_EXAM');
  const answers = normalizeAnswers(ensurePlainObject(req.body).answers);
  const now = new Date();
  const lockOn = modeFor(req, a, studentId) === 'platform_lock' && !!(await lockCheck(a, studentId, String(req.params.attemptId), isLocked(a)));
  const saved = await AssessmentAttempt.findOneAndUpdate(
    {
      id: String(req.params.attemptId),
      studentId,
      assignmentId: a.id,
      status: 'in-progress',
      $or: [{ expiresAt: { $exists: false } }, { expiresAt: null }, { expiresAt: { $gte: new Date(now.getTime() - GRACE_MS) } }],
    },
    { $set: { draftAnswers: answers, draftSavedAt: now, ...(lockOn ? { 'platformLock.lastBeatAt': now } : {}) } },
    { new: true },
  );
  if (!saved) throw new AppError('This attempt is no longer open', 409, 'ATTEMPT_CLOSED');
  res.json({ savedAt: now });
  // Mishkat7B pre-warm on draft save too (owner, 15 Dec 2026): keeps the model up while the learner writes. At most one call a minute;
  // the questions are read only when a call is due. Never delays or fails the save.
  if (mishkat7bWarmDue()) void getVersion(saved.assessmentId, saved.assessmentVersion ?? a.assessmentVersion).then((v) => prewarmMishkat7b(v.questions as unknown[])).catch(() => undefined);
});

// POST /api/me/assignments/:id/attempts/:attemptId/submit { answers }
export const submitAssignmentAttempt = asyncHandler(async (req: AuthRequest, res: Response) => {
  const studentId = req.user!.studentId!;
  const a = await loadMine(studentId, String(req.params.id));
  const attempt = await AssessmentAttempt.findOne({ id: String(req.params.attemptId), studentId, assignmentId: a.id });
  if (!attempt) throw new AppError('Attempt not found', 404);
  let result = attempt;
  if (attempt.status === 'in-progress' && modeFor(req, a, studentId) === 'platform_lock' && (attempt.platformLock || isLocked(a))) {
    // Without Safe Exam Browser on its exam, an attempt that started in SEB confirms the in-platform lock first.
    if (!attempt.platformLock) throw lockConfirmError();
    // Server-authoritative: a page that went silent too long is closed with what was saved, not with what it sends now.
    const checked = await closeIfSilent(a, attempt);
    if (checked.status !== 'in-progress') throw lockClosedError(checked.platformLock);
    if (!attempt.platformLock?.acceptedAt) throw lockConfirmError();
  }
  if (attempt.status === 'in-progress') {
    const body = ensurePlainObject(req.body);
    const now = Date.now();
    const pastLimit = attempt.expiresAt && now > new Date(attempt.expiresAt).getTime() + GRACE_MS;
    const pastDeadline = now > lastSubmissionFor(a, studentId).getTime() + GRACE_MS || a.state === 'closed' || a.state === 'archived';
    if (pastLimit) {
      // Over the time limit: only what was saved in time counts.
      result = await submitAttempt(a, attempt, (attempt.draftAnswers as Record<string, string | number>) || {}, 'system:time-limit', 'time limit reached; saved answers submitted');
    } else if (pastDeadline) {
      throw new AppError('The deadline has passed', 403, 'ASSIGNMENT_PAST_DUE');
    } else {
      // A conversation exam submits exactly what was said to the examiner.
      const typed = a.format === 'conversation' || a.format === 'english_conversation' ? {} : normalizeAnswers(body.answers);
      const answers = { ...((attempt.draftAnswers as Record<string, string | number>) || {}), ...typed };
      result = await submitAttempt(a, attempt, answers, req.user!.id);
    }
  }
  const submitted = await AssessmentAttempt.countDocuments({ studentId, assignmentId: a.id, status: 'submitted' });
  res.json({ receipt: { attemptId: result.id, submittedAt: result.submittedAt, late: !!result.isLate }, result: resultView(result as never, mayRevealKey(a, studentId, submitted)) });
});

/**
 * The open locked attempt a lock request is about: closed now if silent too long (409), or not confirmed yet (409). Null for an
 * attempt that started before the lock was switched on (no lock for it), unless the lock is required (a Safe Exam Browser exam
 * without SEB: an attempt that started in SEB confirms the lock first).
 */
export async function lockCheck(a: IAssignment, studentId: string, attemptId: string, required = false) {
  const attempt = await AssessmentAttempt.findOne({ id: attemptId, studentId, assignmentId: a.id });
  if (!attempt) throw new AppError('Attempt not found', 404);
  if (!attempt.platformLock) {
    if (required && attempt.status === 'in-progress') throw lockConfirmError();
    return null;
  }
  if (attempt.status !== 'in-progress') {
    if (closedByLock(attempt.platformLock)) throw lockClosedError(attempt.platformLock);
    throw new AppError('This attempt is no longer open', 409, 'ATTEMPT_CLOSED');
  }
  const checked = await closeIfSilent(a, attempt);
  if (checked.status !== 'in-progress') throw lockClosedError(checked.platformLock);
  if (!attempt.platformLock?.acceptedAt) throw lockConfirmError();
  return attempt;
}

/**
 * The routes that answer inside an attempt besides save and submit (conversation and speaking turns): under the lock, the same
 * check as a save (closed if silent too long, confirmed first). Safe Exam Browser never refuses a request any more: without it, the
 * in-platform lock applies (services/lockedExam.ts).
 */
export const attemptLockGate = asyncHandler(async (req: AuthRequest, _res: Response, next: NextFunction) => {
  const studentId = req.user!.studentId!;
  const a = await loadMine(studentId, String(req.params.id));
  if (modeFor(req, a, studentId) === 'platform_lock') await lockCheck(a, studentId, String(req.params.attemptId), isLocked(a));
  next();
});

// POST /api/me/assignments/:id/attempts/:attemptId/heartbeat — the locked exam page is still open and in front (every few seconds).
export const lockHeartbeat = asyncHandler(async (req: AuthRequest, res: Response) => {
  const studentId = req.user!.studentId!;
  const a = await loadMine(studentId, String(req.params.id));
  if (modeFor(req, a, studentId) !== 'platform_lock') throw new AppError('This test has no in-platform lock', 409, 'NOT_PLATFORM_LOCKED');
  const attempt = await lockCheck(a, studentId, String(req.params.attemptId), isLocked(a));
  if (!attempt) throw new AppError('This attempt has no in-platform lock', 409, 'NOT_PLATFORM_LOCKED');
  const now = new Date();
  await AssessmentAttempt.updateOne({ id: attempt.id, status: 'in-progress' }, { $set: { 'platformLock.lastBeatAt': now } });
  res.json({ ok: true, at: now, ...lockTimes });
});

// POST /api/me/assignments/:id/attempts/:attemptId/leave { why, answers? } — the page was hidden or left full screen: the test closes
// now and the answers so far are submitted (the page sends what it has, unsaved changes too).
export const lockLeave = asyncHandler(async (req: AuthRequest, res: Response) => {
  const studentId = req.user!.studentId!;
  const a = await loadMine(studentId, String(req.params.id));
  if (modeFor(req, a, studentId) !== 'platform_lock') throw new AppError('This test has no in-platform lock', 409, 'NOT_PLATFORM_LOCKED');
  const body = ensurePlainObject(req.body ?? {});
  const why = typeof body.why === 'string' && (LOCK_WHYS as readonly string[]).includes(body.why) && body.why !== 'heartbeat_lost' ? (body.why as LockWhy) : null;
  if (!why) throw new AppError('why must be page_hidden or fullscreen_exit', 400, 'VALIDATION_ERROR');
  const answers = body.answers === undefined ? undefined : normalizeAnswers(body.answers);
  const found = await AssessmentAttempt.findOne({ id: String(req.params.attemptId), studentId, assignmentId: a.id });
  if (!found) throw new AppError('Attempt not found', 404);
  // Over the time limit already: the time limit closes it (saved answers only), not the lock.
  const attempt = found.status === 'in-progress' ? await closeExpired(a, found) : found;
  if (attempt.status !== 'in-progress' || !attempt.platformLock?.acceptedAt) {
    // Already closed or submitted, never confirmed, or started before the lock: nothing to close.
    res.json({ closed: closedByLock(attempt.platformLock), why: attempt.platformLock?.why ?? null });
    return;
  }
  // Silent too long before this signal: that is the cause (the saved answers count, not what the page sends now).
  const result = heartbeatLost(attempt) ? await closeForLeaving(a, attempt, 'heartbeat_lost') : await closeForLeaving(a, attempt, why, answers);
  res.json({ closed: closedByLock(result.platformLock), why: result.platformLock?.why ?? null });
});

// GET /api/me/assignments/:id/attempts/:attemptId/result — only once released.
export const getMyAssignmentResult = asyncHandler(async (req: AuthRequest, res: Response) => {
  const studentId = req.user!.studentId!;
  const a = await loadMine(studentId, String(req.params.id));
  const attempt = await AssessmentAttempt.findOne({ id: String(req.params.attemptId), studentId, assignmentId: a.id, status: 'submitted' }).lean();
  if (!attempt) throw new AppError('Result not found', 404);
  // Reading a result also nudges a grading run that is due (retry or stale lease).
  if (attempt.gradingStatus !== 'released') kickGrading([attempt.id]);
  const submitted = await AssessmentAttempt.countDocuments({ studentId, assignmentId: a.id, status: 'submitted' });
  res.json(resultView(attempt as never, mayRevealKey(a, studentId, submitted)));
});

const MAX_OPEN_APPEALS = 3;

// POST /api/me/assignments/:id/attempts/:attemptId/appeals { questionId?, message }
// Asks the teacher to look again at a released result. It changes nothing
// by itself: only a teacher's correction changes a grade.
export const appealMyResult = asyncHandler(async (req: AuthRequest, res: Response) => {
  const studentId = req.user!.studentId!;
  const body = ensurePlainObject(req.body);
  rejectMongoOperators(body);
  const a = await loadMine(studentId, String(req.params.id));
  const attempt = await AssessmentAttempt.findOne({ id: String(req.params.attemptId), studentId, assignmentId: a.id, status: 'submitted' }).lean();
  if (!attempt) throw new AppError('Result not found', 404);
  if (attempt.gradingStatus !== 'released') throw new AppError('You can ask for a review once your result is released', 409, 'NOT_RELEASED');
  const message = getRequiredString(body, 'message', { max: 1000 });
  const questionId = getOptionalString(body, 'questionId', { max: 80 });
  if (questionId && !attempt.answers.some((x) => x.questionId === questionId)) throw new AppError('Question not found', 404);
  const open = (attempt.appeals ?? []).filter((p) => p.status === 'open');
  if (open.some((p) => (p.questionId ?? null) === (questionId ?? null))) throw new AppError('You already asked about this; your teacher will reply', 409, 'APPEAL_OPEN');
  if (open.length >= MAX_OPEN_APPEALS) throw new AppError('Wait for your teacher to answer your other requests', 409, 'TOO_MANY_APPEALS');
  const appeal: IAppeal = { id: `ap-${randomUUID()}`, questionId, message, createdAt: new Date(), status: 'open' };
  await AssessmentAttempt.updateOne(
    { id: attempt.id },
    { $push: { appeals: appeal, history: { at: appeal.createdAt, by: req.user!.id, action: 'appeal_opened', questionId, reason: message.slice(0, 500) } } },
  );
  res.status(201).json({ id: appeal.id, status: appeal.status, questionId: appeal.questionId ?? null, createdAt: appeal.createdAt });
});

// POST /api/me/assignments/:id/attempts/:attemptId/conversation { message? }
// Conversation exams: without a message (first call) the examiner opens and asks
// question 1; each reply is recorded as (part of) that question's answer and the
// examiner either asks one neutral follow-up or moves on. Returns the new turns.
export const converseAssignmentAttempt = asyncHandler(async (req: AuthRequest, res: Response) => {
  const studentId = req.user!.studentId!;
  const a = await loadMine(studentId, String(req.params.id));
  if (a.format !== 'conversation') throw new AppError(a.format === 'english_conversation' ? 'Speaking exams are answered by speaking' : 'This assignment is not a conversation exam', 409, a.format === 'english_conversation' ? 'SPEAKING_EXAM' : 'NOT_CONVERSATION_EXAM');
  const now = new Date();
  const attempt = await AssessmentAttempt.findOne({
    id: String(req.params.attemptId),
    studentId,
    assignmentId: a.id,
    status: 'in-progress',
    $or: [{ expiresAt: { $exists: false } }, { expiresAt: null }, { expiresAt: { $gte: new Date(now.getTime() - GRACE_MS) } }],
  });
  if (!attempt) throw new AppError('This attempt is no longer open', 409, 'ATTEMPT_CLOSED');
  const version = await getVersion(a.assessmentId, a.assessmentVersion);
  const questions = (version.questions as IQuestion[]).filter((q) => CONVERSATION_QUESTION_TYPES.includes(q.type));
  if (!questions.length) throw new AppError('This exam has no questions to discuss', 409, 'NO_QUESTIONS');
  const state = attempt.conversationState ?? null;
  const history = attempt.conversation ?? [];
  if (state?.done) throw new AppError('The exam conversation is finished; submit your answers', 409, 'CONVERSATION_DONE');
  let reply: string | undefined;
  let followUp: string | null = null;
  if (state) {
    reply = getRequiredString(ensurePlainObject(req.body), 'message', { max: MAX_REPLY_CHARS }).trim();
    if (!reply) throw new AppError('Say something to answer the question', 400, 'VALIDATION_ERROR');
    const q = questions[state.index];
    if (!state.probed) {
      const answerSoFar = [answerFor(history, q.id), reply].filter(Boolean).join('\n');
      followUp = await decideFollowUp({ question: q, answer: answerSoFar, institutionId: a.institutionId });
    }
  } else if (history.length) {
    throw new AppError('The conversation could not be resumed', 409, 'CONVERSATION_CONFLICT');
  }
  const step = nextTurns({ questions, state, reply, followUp, now });
  const all = [...history, ...step.turns];
  const draftAnswers = { ...((attempt.draftAnswers as Record<string, string | number>) || {}) };
  for (const q of questions) {
    const text = answerFor(all, q.id);
    if (text) draftAnswers[q.id] = text;
  }
  // Only if nobody else changed the conversation meanwhile (double send, two tabs).
  const saved = await AssessmentAttempt.findOneAndUpdate(
    { id: attempt.id, status: 'in-progress', $expr: { $eq: [{ $size: { $ifNull: ['$conversation', []] } }, history.length] } },
    { $push: { conversation: { $each: step.turns } }, $set: { conversationState: step.state, draftAnswers, draftSavedAt: now } },
    { new: true },
  );
  if (!saved) throw new AppError('The conversation changed; reload to continue', 409, 'CONVERSATION_CONFLICT');
  res.json({ turns: step.turns, state: step.state, questionCount: questions.length });
});
