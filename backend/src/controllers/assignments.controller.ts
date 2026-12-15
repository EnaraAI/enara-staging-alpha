import { recordAudit } from '../services/auditTrail';
import { randomUUID } from 'crypto';
import { Response } from 'express';
import { AuthRequest } from '../middleware/auth.middleware';
import { asyncHandler, AppError } from '../middleware/errorHandler';
import { requireInstitutionId } from '../auth/authorization';
import { ASSESSMENT_KINDS, Assessment } from '../models/Assessment';
import { anonymisedRowsAllowed, anonymisedStudents, DELETED_STUDENT_LABEL } from '../services/anonymisedResults';
import { AssessmentAttempt } from '../models/AssessmentAttempt';
import { Assignment, type IAssignment } from '../models/Assignment';
import { CourseInstance } from '../models/CourseInstance';
import { Student } from '../models/Student';
import { classStudentIds, loadClassForStaff } from '../services/learningAccess';
import { getVersion } from '../services/assessmentVersions';
import { assignmentStatus, dueFor, studentStatus } from '../services/assignments';
import { notifyAssignmentPublished } from '../services/teachingNotifications';
import { ensurePlainObject, getOptionalNumber, getOptionalString, getOptionalStringArray, getRequiredId, getRequiredString, rejectMongoOperators } from '../utils/validation';
import { logger } from '../utils/logging';
import { CONVERSATION_QUESTION_TYPES } from '../services/conversationExam';
import { isFeatureEnabled } from '../services/featureFlags';
import { checkSpeakingQuestions, parseSpeakingSettings } from '../services/speakingExam';
import { sharedAttempts } from '../services/multiClass';
import { scheduleTargetedFlush } from '../integrations/lms/core/drain';
import { lmsFlags } from '../integrations/lms/core/flags';
import { waitsForTeacher } from '../integrations/lms/core/scoring';
import { shuffleOn } from '../services/examShuffle';
import { heartbeatLost, isPlatformLocked, platformLockOn, schoolExamSettings } from '../services/platformLock';
import { closeIfSilent } from './meAssignments.controller';
import { examIntegrityOn } from '../examIntegrity/switch';
import { enaraConfigKeys, lockedExamLinks, lockedExamOn, parseLockedExam, requestOrigin, sebConfigKey, sebSettings } from '../services/lockedExam';

// LMS Phase 3 follow-up: the LMS activity (or activities) an assignment
// belongs to, for the teacher's views. Nothing (and no query) while LTI is off.
async function lmsActivities(institutionId: string | undefined, ids: string[]) {
  if (!lmsFlags().lti || !ids.length) return new Map<string, unknown[]>();
  const { linkedActivities } = await import('../integrations/lms/core/activityHealth');
  return linkedActivities(institutionId, ids);
}
import { gradeLedgerOn, lmsDiffersFor } from '../services/gradeLedger';

// Speaking exams (P4) need the school's speaking_exams_enabled flag; the
// avatar-only and student-choice policies also need the avatar option, which
// is not available yet.
async function speakingFor(institutionId: string, raw: unknown, members: string[]) {
  if (!(await isFeatureEnabled(institutionId, 'speaking_exams_enabled'))) throw new AppError('Speaking exams are not enabled for this school', 403, 'FEATURE_DISABLED');
  const settings = parseSpeakingSettings(raw, members);
  if (settings.deliveryPolicy !== 'voice_only') {
    const { avatarExamAvailable } = await import('../services/speakingExam');
    const avatar = await avatarExamAvailable(institutionId);
    if (!avatar.available) throw new AppError(`${avatar.reason} Use voice only.`, 409, 'AVATAR_EXAMS_UNAVAILABLE');
  }
  return settings;
}

const LATE = ['not_accepted', 'accept_late'] as const;
const RELEASE = ['auto', 'manual'] as const;
const REVEAL = ['after-submit', 'after-close', 'never'] as const;
const TUTOR = ['allowed', 'hints_only', 'blocked'] as const;
const FORMAT = ['written', 'conversation', 'english_conversation'] as const;

// A conversation exam can only ask questions that are answered in words.
async function checkFormat(format: (typeof FORMAT)[number], assessmentId: string, version: number) {
  if (format === 'english_conversation') return checkSpeakingQuestions((await getVersion(assessmentId, version)).questions as never);
  if (format !== 'conversation') return;
  const v = await getVersion(assessmentId, version);
  const bad = (v.questions as { type: string }[]).filter((q) => !CONVERSATION_QUESTION_TYPES.includes(q.type));
  if (bad.length) throw new AppError('A conversation exam can only have open-response and short-answer questions', 400, 'VALIDATION_ERROR');
}

function oneOf<T extends readonly string[]>(value: unknown, allowed: T, field: string): T[number] | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !allowed.includes(value)) throw new AppError(`${field} is invalid`, 400, 'VALIDATION_ERROR');
  return value as T[number];
}

function parseDate(value: unknown, field: string, required = false): Date | undefined {
  if (value === undefined || value === null || value === '') {
    if (required) throw new AppError(`${field} is required`, 400, 'VALIDATION_ERROR');
    return undefined;
  }
  const d = new Date(String(value));
  if (Number.isNaN(d.getTime())) throw new AppError(`${field} must be a date and time`, 400, 'VALIDATION_ERROR');
  return d;
}

function validTimeZone(tz: string) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return tz;
  } catch {
    throw new AppError('timeZone is not a valid IANA time zone', 400, 'VALIDATION_ERROR');
  }
}

function checkDates(a: Pick<IAssignment, 'opensAt' | 'dueAt' | 'closesAt'>) {
  if (a.dueAt <= a.opensAt) throw new AppError('The due date must be after the opening date', 400, 'VALIDATION_ERROR');
  if (a.closesAt && a.closesAt < a.dueAt) throw new AppError('Late work can only be accepted after the due date', 400, 'VALIDATION_ERROR');
}

// The assignment if the caller may manage it: teachers for classes they
// instruct, admins for their school, Enara admins any.
async function loadAssignmentForStaff(req: AuthRequest, id: string) {
  const user = req.user!;
  const a = await Assignment.findOne(user.role === 'enara-admin' ? { id } : { id, institutionId: user.institutionId });
  if (!a) throw new AppError('Assignment not found', 404, 'ASSIGNMENT_NOT_FOUND');
  if (user.role === 'teacher') await loadClassForStaff(req, a.classId);
  return a;
}

function view(a: IAssignment) {
  const plain = typeof (a as any).toObject === 'function' ? (a as any).toObject() : a;
  delete plain._id;
  return { ...plain, status: assignmentStatus(a) };
}

// "A different order for each student" (anti-cheating step 6): written exams only (a conversation or speaking exam follows
// the questions as written); refused in plain words while the switch is off. undefined = not given.
function shuffleOrderFor(raw: unknown, format: string | undefined): boolean | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'boolean') throw new AppError('shuffleOrder must be true or false', 400, 'VALIDATION_ERROR');
  if (!raw) return false;
  if (!shuffleOn()) throw new AppError('A different order for each student is not available on this site yet', 409, 'SHUFFLE_UNAVAILABLE');
  if ((format ?? 'written') !== 'written') throw new AppError('A different order for each student is for written answers only', 400, 'SHUFFLE_WRITTEN_ONLY');
  return true;
}

// "In-platform lock" (services/platformLock.ts): written exams only; refused in plain words while the switch is off. undefined = not given.
function platformLockFor(raw: unknown, format: string | undefined): { enabled: boolean } | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw) || typeof (raw as { enabled?: unknown }).enabled !== 'boolean') {
    throw new AppError('platformLock must be { enabled: true | false }', 400, 'VALIDATION_ERROR');
  }
  const enabled = (raw as { enabled: boolean }).enabled;
  if (!enabled) return { enabled: false };
  if (!platformLockOn()) throw new AppError('The in-platform lock is not available on this site yet', 409, 'PLATFORM_LOCK_UNAVAILABLE');
  if ((format ?? 'written') !== 'written') throw new AppError('The in-platform lock is for written answers only', 400, 'PLATFORM_LOCK_WRITTEN_ONLY');
  return { enabled: true };
}

// One exam mode at a time: Normal, In-platform lock or Locked exam (Safe Exam Browser).
function checkOneMode(a: { platformLock?: { enabled?: boolean }; lockedExam?: { enabled?: boolean } }) {
  if (a.platformLock?.enabled && a.lockedExam?.enabled) throw new AppError('Choose one exam mode: in-platform lock or locked exam (Safe Exam Browser)', 400, 'EXAM_MODE_CONFLICT');
}

// "Alert me when two written answers are nearly identical" (anti-cheating step 6, examIntegrity/mishkat/runSimilarity.ts).
// On by default; only true or false is accepted. undefined = not given.
function similarityAlertsFor(raw: unknown): boolean | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'boolean') throw new AppError('similarityAlerts must be true or false', 400, 'VALIDATION_ERROR');
  return raw;
}

// The teacher's "Locked exam" settings, refused in plain words while the switch is off (nothing would enforce them).
function lockedExamFor(raw: unknown, members: string[], current?: IAssignment['lockedExam']) {
  const parsed = parseLockedExam(raw, members, current ?? null);
  if (parsed.enabled && !lockedExamOn()) throw new AppError('Locked exams (Safe Exam Browser) are not available on this site yet', 409, 'LOCKED_EXAM_UNAVAILABLE');
  return parsed;
}

// "Locked exam (Safe Exam Browser)" is offered only when the director says SEB is installed on the school's devices. Existing
// locked exams keep working when it is off: a student without SEB takes them under the in-platform lock.
async function assertSebInstalled(institutionId: string | null | undefined) {
  if (!(await schoolExamSettings(institutionId)).sebInstalled) {
    throw new AppError('Safe Exam Browser is not installed on this school\'s devices (the director\'s exam settings): choose Normal or In-platform lock', 409, 'SEB_NOT_INSTALLED');
  }
}

// For the teacher: the links to give students and the Config Key of ENARA's .seb file on this site (to check SEB setups).
function lockedExamInfo(req: AuthRequest, a: IAssignment) {
  if (!a.lockedExam?.enabled || !lockedExamOn()) return undefined;
  const origin = requestOrigin(req);
  return { ...lockedExamLinks(origin, a.id), configKey: sebConfigKey(sebSettings(origin, a.id, { microphone: a.format === 'english_conversation' })), configKeysAllSites: enaraConfigKeys(a) };
}

// POST /api/assignments
export const createAssignment = asyncHandler(async (req: AuthRequest, res: Response) => {
  const body = ensurePlainObject(req.body);
  rejectMongoOperators(body);
  const cls = await loadClassForStaff(req, getRequiredId(body, 'classId'));
  const institutionId = cls.institutionId!;
  const assessment = await Assessment.findOne({ id: getRequiredId(body, 'assessmentId'), institutionId });
  if (!assessment) throw new AppError('Assessment not found', 404);
  if (assessment.lifecycle !== 'published' || assessment.publishedVersion < 1) {
    throw new AppError('Publish the assessment before assigning it', 409, 'ASSESSMENT_NOT_PUBLISHED');
  }
  const members = await classStudentIds(cls);
  const studentIds = body.studentIds === undefined ? undefined : [...new Set(getOptionalStringArray(body, 'studentIds', { maxItems: 500, maxLength: 128 }) || [])];
  if (studentIds && (!studentIds.length || studentIds.some((s) => !members.includes(s)))) {
    throw new AppError('Every student must be in the class', 400, 'VALIDATION_ERROR');
  }
  const opensAt = parseDate(body.opensAt, 'opensAt') ?? new Date();
  const dueAt = parseDate(body.dueAt, 'dueAt', true)!;
  const latePolicy = oneOf(body.latePolicy, LATE, 'latePolicy') ?? 'not_accepted';
  const closesAt = latePolicy === 'accept_late' ? parseDate(body.closesAt, 'closesAt') : undefined;
  const draft = body.draft === true;
  const doc = {
    id: `asg-${randomUUID()}`,
    institutionId,
    assessmentId: assessment.id,
    assessmentVersion: assessment.publishedVersion,
    title: getOptionalString(body, 'title', { max: 160 }) || assessment.title,
    instructions: getOptionalString(body, 'instructions', { max: 4000 }),
    classId: cls.id,
    studentIds,
    state: draft ? ('draft' as const) : ('published' as const),
    opensAt,
    dueAt,
    closesAt,
    timeZone: validTimeZone(getOptionalString(body, 'timeZone', { max: 60 }) || 'UTC'),
    latePolicy,
    maxAttempts: Math.floor(getOptionalNumber(body, 'maxAttempts', { min: 1, max: 10 }) ?? 1),
    timeLimitMinutes: getOptionalNumber(body, 'timeLimitMinutes', { min: 1, max: 600 }),
    // Kept for older records; results are released as soon as grading passes validation.
    releasePolicy: oneOf(body.releasePolicy, RELEASE, 'releasePolicy') ?? 'auto',
    answerReveal: oneOf(body.answerReveal, REVEAL, 'answerReveal') ?? 'after-close',
    tutorPolicy: oneOf(body.tutorPolicy, TUTOR, 'tutorPolicy') ?? 'hints_only',
    // Optional (P21): overrides the assessment's kind for this assignment.
    assessmentKind: oneOf(body.assessmentKind, ASSESSMENT_KINDS, 'assessmentKind'),
    format: oneOf(body.format, FORMAT, 'format') ?? 'written',
    speaking: undefined as ReturnType<typeof parseSpeakingSettings> | undefined,
    lockedExam: body.lockedExam === undefined ? undefined : lockedExamFor(body.lockedExam, members),
    platformLock: undefined as { enabled: boolean } | undefined,
    shuffleOrder: false,
    similarityAlerts: similarityAlertsFor(body.similarityAlerts) ?? true,
    extensions: [],
    createdBy: req.user!.id,
    history: [{ at: new Date(), by: req.user!.id, action: draft ? 'created_draft' : 'published' }],
  };
  if (doc.format === 'english_conversation') {
    doc.speaking = await speakingFor(institutionId, body.speaking, members);
    // The server's exam clock: preparation plus speaking time.
    doc.timeLimitMinutes = Math.ceil(doc.speaking.durationMinutes + doc.speaking.prepSeconds / 60);
  }
  // A locked exam always keeps the AI tutor closed until it ends (help outside Safe Exam Browser would undo the lock).
  if (doc.lockedExam?.enabled) doc.tutorPolicy = 'blocked';
  doc.platformLock = platformLockFor(body.platformLock, doc.format);
  checkOneMode(doc);
  if (doc.lockedExam?.enabled) await assertSebInstalled(cls.institutionId);
  // In-platform lock: the AI tutor stays closed too (opening it would leave the exam page).
  if (doc.platformLock?.enabled) doc.tutorPolicy = 'blocked';
  doc.shuffleOrder = shuffleOrderFor(body.shuffleOrder, doc.format) ?? false;
  checkDates(doc as never);
  await checkFormat(doc.format, doc.assessmentId, doc.assessmentVersion);
  const created = await Assignment.create(doc);
  logger.info('assignment_created', { assignmentId: created.id, classId: cls.id, assessmentId: assessment.id, version: created.assessmentVersion, by: req.user!.id });
  if (!draft) await notifyAssignmentPublished(created).catch(() => undefined);
  await recordAudit('assignment_created', req.user, { institutionId: created.institutionId, type: 'assignment', id: created.id }, { releasePolicy: created.releasePolicy, ...(created.lockedExam?.enabled ? { lockedExam: true } : {}), ...(created.platformLock?.enabled ? { platformLock: true } : {}) });
  res.status(201).json({ ...view(created), ...(lockedExamInfo(req, created) ? { lockedExamInfo: lockedExamInfo(req, created) } : {}) });
});

// GET /api/assignments?classId=&status=
export const listAssignments = asyncHandler(async (req: AuthRequest, res: Response) => {
  const user = req.user!;
  const filter: Record<string, unknown> = user.role === 'enara-admin'
    ? (typeof req.query.institutionId === 'string' ? { institutionId: req.query.institutionId } : {})
    : { institutionId: requireInstitutionId(req) };
  if (user.role === 'teacher') {
    const classes = await CourseInstance.find({ institutionId: user.institutionId, instructorIds: user.id }).select('id').lean();
    filter.classId = { $in: classes.map((c) => c.id) };
  }
  if (typeof req.query.classId === 'string') {
    if (user.role === 'teacher' && !(filter.classId as { $in: string[] }).$in.includes(req.query.classId)) {
      throw new AppError('Class not found', 404, 'CLASS_NOT_FOUND');
    }
    filter.classId = req.query.classId;
    // LMS grade outbox (plan §5 d): a teacher opening a class flushes its pending grades. Inert unless switched on.
    if (typeof filter.institutionId === 'string') scheduleTargetedFlush({ enaraClassId: req.query.classId, institutionId: filter.institutionId });
  }
  if (req.query.includeArchived !== 'true') filter.state = { $ne: 'archived' };
  const items = await Assignment.find(filter).sort({ dueAt: -1 }).limit(200);
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const views = items.map(view).filter((a) => !status || a.status === status);
  const lms = await lmsActivities(typeof filter.institutionId === 'string' ? filter.institutionId : undefined, views.map((a) => a.id));
  res.json({ assignments: lms.size ? views.map((a) => (lms.has(a.id) ? { ...a, lmsActivities: lms.get(a.id) } : a)) : views });
});

// GET /api/assignments/:id — with each student's real status.
export const getAssignment = asyncHandler(async (req: AuthRequest, res: Response) => {
  const a = await loadAssignmentForStaff(req, String(req.params.id));
  const cls = await CourseInstance.findOne({ id: a.classId }).lean();
  const memberIds = a.studentIds?.length ? a.studentIds : cls ? await classStudentIds(cls) : [];
  // In-platform lock: a test whose page went silent too long is closed before the teacher sees it (server-authoritative).
  if (isPlatformLocked(a) || (a.lockedExam?.enabled && lockedExamOn())) {
    for (const open of await AssessmentAttempt.find({ assignmentId: a.id, status: 'in-progress', 'platformLock.acceptedAt': { $ne: null } }).limit(500)) {
      if (heartbeatLost(open)) await closeIfSilent(a, open).catch((error) => logger.warn('platform_lock_close_failed', { attemptId: open.id, error: String(error?.message ?? error) }));
    }
  }
  const [students, attempts] = await Promise.all([
    Student.find({ id: { $in: memberIds } }).select('id name').sort({ name: 1 }).lean(),
    AssessmentAttempt.find({ assignmentId: a.id }).select('id studentId status gradingStatus submittedAt score totalPoints maxPoints isLate anonymised createdAt platformLock reopenCount examModes').lean(),
  ]);
  const byStudent = new Map<string, typeof attempts>();
  for (const t of attempts) byStudent.set(t.studentId, [...(byStudent.get(t.studentId) ?? []), t]);
  // Multi-class step 6 (Q6): a multi-class student's result on the same
  // assessment in another of their classes counts here too (switch off: none).
  const shared = await sharedAttempts<(typeof attempts)[number]>([a as never], 'id status gradingStatus submittedAt score totalPoints maxPoints isLate');
  for (const [k, list] of shared) {
    const sid = k.slice(k.indexOf('|') + 1);
    byStudent.set(sid, [...(byStudent.get(sid) ?? []), ...list]);
  }
  // Grade ledger (switch off: null, the answer is unchanged): cells changed in the LMS.
  const lmsDiffers = gradeLedgerOn() ? await lmsDiffersFor(a.institutionId, a.id) : null;
  const roster = students.map((s) => {
    const mine = byStudent.get(s.id) ?? [];
    const submitted = mine.filter((t) => t.status === 'submitted').sort((x, y) => new Date(y.submittedAt!).getTime() - new Date(x.submittedAt!).getTime());
    const latest = submitted[0];
    // Owner decision G2: the latest attempt waits for the teacher while an earlier
    // one is released (the LMS gradebook keeps that released result meanwhile).
    const lastReleased = latest && waitsForTeacher(latest.gradingStatus) ? submitted.find((t) => t.gradingStatus === 'released') : undefined;
    return {
      studentId: s.id,
      name: s.name,
      ...studentStatus(a, s.id, mine as never),
      dueAt: dueFor(a, s.id),
      attemptsUsed: mine.filter((t) => t.status === 'submitted').length,
      latestAttemptId: latest?.id ?? null,
      // Scores are shown to staff once finalized; drafts are marked as such.
      score: latest?.gradingStatus === 'finalized' || latest?.gradingStatus === 'released' ? latest.score ?? null : null,
      gradingStatus: latest?.gradingStatus ?? null,
      newerAttemptWaiting: !!lastReleased,
      lastReleasedScore: lastReleased ? lastReleased.score ?? null : null,
      // In-platform lock: the student's latest attempt was closed by it (why and when), and whether it can be reopened here.
      ...lockRow(mine as never),
      ...(lmsDiffers ? { lmsValueDiffers: lmsDiffers.has(s.id) } : {}),
    };
  });
  const count = (st: string) => roster.filter((r) => r.status === st).length;
  const lms = (await lmsActivities(a.institutionId, [a.id])).get(a.id);
  const locked = lockedExamInfo(req, a);
  // "Alert me when two written answers are nearly identical": offered where the school has exam integrity, on written answers.
  const writtenAnswers = examIntegrityOn(a.institutionId) && (a.format ?? 'written') === 'written'
    ? await getVersion(a.assessmentId, a.assessmentVersion).then((v) => (v.questions as { type?: string }[]).some((q) => q.type === 'short-answer' || q.type === 'open-response')).catch(() => false)
    : undefined;
  res.json({
    assignment: { ...view(a), ...(lms ? { lmsActivities: lms } : {}), ...(locked ? { lockedExamInfo: locked } : {}), ...(writtenAnswers !== undefined ? { writtenAnswers } : {}) },
    summary: {
      students: roster.length,
      notStarted: count('not_started'),
      inProgress: count('in_progress'),
      grading: count('grading'),
      gradingDelayed: count('grading_delayed'),
      awaitingReview: count('awaiting_review'),
      graded: count('graded'),
      released: count('released'),
      missing: count('missing'),
      late: roster.filter((r) => r.late).length,
    },
    roster,
    ...anonymisedResultsBlock(attempts, roster.length),
    ...(lmsDiffers ? { gradeLedger: true } : {}),
  });
});

type LockedAttemptRow = { id: string; status: string; createdAt?: Date; examModes?: string[]; platformLock?: { closes?: number; reopens?: { at: Date; byName?: string | null }[]; closedAt?: Date | null; why?: string | null } };
/** The roster's in-platform lock line for one student: their latest attempt's automatic close, or its last reopen. */
function lockRow(mine: LockedAttemptRow[]) {
  const latest = [...mine].sort((x, y) => new Date(y.createdAt ?? 0).getTime() - new Date(x.createdAt ?? 0).getTime())[0];
  // The mode(s) the latest attempt was actually taken in, set by the server (Safe Exam Browser, the in-platform lock, or normal).
  const modes = latest?.examModes?.length ? { examModes: latest.examModes } : {};
  const lock = latest?.platformLock;
  if (!latest || !lock || !(lock.closes ?? 0)) return modes;
  const reopens = lock.reopens ?? [];
  const closed = latest.status === 'submitted' && (lock.closes ?? 0) > reopens.length;
  const last = reopens[reopens.length - 1];
  return {
    ...modes,
    autoClosed: closed ? { attemptId: latest.id, why: lock.why ?? null, at: lock.closedAt ?? null, reopenable: true } : null,
    ...(!closed && last ? { reopened: { attemptId: latest.id, at: last.at, byName: last.byName ?? null } } : {}),
  };
}

// PDPL P1: kept results of permanently deleted students (absent unless one was
// deleted). Counted as aggregates; listed one by one, without name, only when
// the class (live + anonymised students) has MIN_GROUP_SIZE_FOR_ROWS or more.
function anonymisedResultsBlock(attempts: { id: string; studentId: string; status: string; gradingStatus?: string; submittedAt?: Date; score?: number; isLate?: boolean; anonymised?: boolean }[], liveStudents: number) {
  const anon = anonymisedStudents(attempts.filter((t) => t.status === 'submitted'));
  if (!anon.latest.length) return {};
  const scored = anon.latest.filter((t) => typeof t.score === 'number');
  const rowsShown = anonymisedRowsAllowed(liveStudents, anon.latest.length);
  return {
    anonymisedResults: {
      students: anon.latest.length,
      graded: scored.length,
      averageScore: scored.length ? Math.round(scored.reduce((n, t) => n + (t.score as number), 0) / scored.length) : null,
      rowsShown,
      rows: rowsShown
        ? anon.latest.map((t) => ({ studentId: t.studentId, name: DELETED_STUDENT_LABEL, attemptId: t.id, score: t.score ?? null, gradingStatus: t.gradingStatus ?? null, submittedAt: t.submittedAt ?? null, late: !!t.isLate }))
        : [],
    },
  };
}

// PATCH /api/assignments/:id — dates and rules. The assessment version can
// only change before anyone has started.
export const updateAssignment = asyncHandler(async (req: AuthRequest, res: Response) => {
  const body = ensurePlainObject(req.body);
  rejectMongoOperators(body);
  const a = await loadAssignmentForStaff(req, String(req.params.id));
  if (a.state === 'archived') throw new AppError('Restore the assignment before editing it', 409, 'ASSIGNMENT_ARCHIVED');
  const before = { opensAt: a.opensAt, dueAt: a.dueAt, closesAt: a.closesAt, maxAttempts: a.maxAttempts };
  if (body.title !== undefined) a.title = getRequiredString(body, 'title', { max: 160 });
  if (body.instructions !== undefined) a.instructions = getOptionalString(body, 'instructions', { max: 4000 });
  if (body.opensAt !== undefined) a.opensAt = parseDate(body.opensAt, 'opensAt', true)!;
  if (body.dueAt !== undefined) a.dueAt = parseDate(body.dueAt, 'dueAt', true)!;
  if (body.latePolicy !== undefined) a.latePolicy = oneOf(body.latePolicy, LATE, 'latePolicy')!;
  if (body.closesAt !== undefined) a.closesAt = parseDate(body.closesAt, 'closesAt');
  if (a.latePolicy !== 'accept_late') a.closesAt = undefined;
  if (body.timeZone !== undefined) a.timeZone = validTimeZone(getRequiredString(body, 'timeZone', { max: 60 }));
  if (body.maxAttempts !== undefined) a.maxAttempts = Math.floor(getOptionalNumber(body, 'maxAttempts', { min: 1, max: 10 }) ?? a.maxAttempts);
  if (body.timeLimitMinutes !== undefined) a.timeLimitMinutes = getOptionalNumber(body, 'timeLimitMinutes', { min: 1, max: 600 });
  if (body.releasePolicy !== undefined) {
    const next = oneOf(body.releasePolicy, RELEASE, 'releasePolicy')!;
    if (next !== a.releasePolicy) await recordAudit('assignment_release_policy_changed', req.user, { institutionId: a.institutionId, type: 'assignment', id: a.id }, { from: a.releasePolicy, to: next });
    a.releasePolicy = next;
  }
  if (body.answerReveal !== undefined) a.answerReveal = oneOf(body.answerReveal, REVEAL, 'answerReveal')!;
  if (body.tutorPolicy !== undefined) a.tutorPolicy = oneOf(body.tutorPolicy, TUTOR, 'tutorPolicy')!;
  if (body.lockedExam !== undefined) {
    // Turning it on or off, keys and the students let in without SEB: allowed at any time, also after students
    // started (a teacher must always be able to unlock an exam for a student who cannot use Safe Exam Browser).
    const cls = await CourseInstance.findOne({ id: a.classId }).lean();
    const members = a.studentIds?.length ? a.studentIds : cls ? await classStudentIds(cls) : [];
    const before = a.lockedExam?.enabled === true;
    a.lockedExam = lockedExamFor(body.lockedExam, members, a.lockedExam);
    // Turning it on needs Safe Exam Browser on the school's devices; changing or unlocking an existing one never does.
    if (!before && a.lockedExam?.enabled) await assertSebInstalled(a.institutionId);
    a.markModified('lockedExam');
    if (before !== (a.lockedExam?.enabled === true)) await recordAudit('assignment_locked_exam_changed', req.user, { institutionId: a.institutionId, type: 'assignment', id: a.id }, { enabled: a.lockedExam?.enabled === true });
  }
  if (a.lockedExam?.enabled && lockedExamOn()) a.tutorPolicy = 'blocked';
  if (body.platformLock !== undefined) {
    // Allowed at any time: it applies to attempts that start afterwards (an attempt already started keeps how it started).
    const next = platformLockFor(body.platformLock, a.format)!;
    const before = a.platformLock?.enabled === true;
    a.platformLock = next;
    a.markModified('platformLock');
    if (before !== next.enabled) await recordAudit('assignment_platform_lock_changed', req.user, { institutionId: a.institutionId, type: 'assignment', id: a.id }, { enabled: next.enabled });
  }
  checkOneMode(a);
  if (a.platformLock?.enabled && platformLockOn()) a.tutorPolicy = 'blocked';
  if (body.shuffleOrder !== undefined) {
    // Allowed at any time: it applies to attempts that start afterwards; an attempt already started keeps its order.
    const next = shuffleOrderFor(body.shuffleOrder, a.format)!;
    if (next !== (a.shuffleOrder === true)) await recordAudit('assignment_shuffle_changed', req.user, { institutionId: a.institutionId, type: 'assignment', id: a.id }, { shuffleOrder: next });
    a.shuffleOrder = next;
  }
  if (body.similarityAlerts !== undefined) {
    // Allowed at any time: the next check (every few minutes) follows it; flags already raised stay.
    const next = similarityAlertsFor(body.similarityAlerts)!;
    if (next !== (a.similarityAlerts !== false)) await recordAudit('assignment_similarity_alerts_changed', req.user, { institutionId: a.institutionId, type: 'assignment', id: a.id }, { similarityAlerts: next });
    a.similarityAlerts = next;
  }
  if (body.assessmentKind !== undefined) a.assessmentKind = body.assessmentKind === null ? undefined : oneOf(body.assessmentKind, ASSESSMENT_KINDS, 'assessmentKind');
  if (body.speaking !== undefined || (body.format === 'english_conversation' && a.format !== 'english_conversation')) {
    // Speaking settings are frozen once the exam is published or started.
    if (a.state !== 'draft' || (await AssessmentAttempt.exists({ assignmentId: a.id }))) throw new AppError('Published exam settings are frozen; create a new assignment to change them', 409, 'SPEAKING_SETTINGS_FROZEN');
    const cls = await loadClassForStaff(req, a.classId);
    a.speaking = await speakingFor(a.institutionId, body.speaking ?? a.speaking, await classStudentIds(cls));
    a.timeLimitMinutes = Math.ceil(a.speaking.durationMinutes + a.speaking.prepSeconds / 60);
    a.markModified('speaking');
  }
  if (a.format === 'english_conversation' && body.timeLimitMinutes !== undefined && a.speaking) a.timeLimitMinutes = Math.ceil(a.speaking.durationMinutes + a.speaking.prepSeconds / 60);
  if (body.format !== undefined && body.format !== (a.format ?? 'written')) {
    if (await AssessmentAttempt.exists({ assignmentId: a.id })) throw new AppError('Students have started; the format can no longer change', 409, 'ASSIGNMENT_STARTED');
    a.format = oneOf(body.format, FORMAT, 'format')!;
  }
  if (body.assessmentVersion !== undefined) {
    if (await AssessmentAttempt.exists({ assignmentId: a.id })) throw new AppError('Students have started; the version can no longer change', 409, 'ASSIGNMENT_STARTED');
    const version = Math.floor(getOptionalNumber(body, 'assessmentVersion', { min: 1, max: 100000 })!);
    await getVersion(a.assessmentId, version);
    a.assessmentVersion = version;
  }
  if (body.format !== undefined || body.assessmentVersion !== undefined) await checkFormat(a.format ?? 'written', a.assessmentId, a.assessmentVersion);
  if ((a.format ?? 'written') !== 'written') a.shuffleOrder = false; // conversation and speaking exams follow the questions as written
  if ((a.format ?? 'written') !== 'written' && a.platformLock?.enabled) a.platformLock = { enabled: false };
  checkDates(a);
  a.history.push({ at: new Date(), by: req.user!.id, action: 'updated', detail: { before, changed: Object.keys(body) } });
  await a.save();
  const locked = lockedExamInfo(req, a);
  res.json({ ...view(a), ...(locked ? { lockedExamInfo: locked } : {}) });
});

async function transition(req: AuthRequest, from: IAssignment['state'][], to: IAssignment['state'], action: string) {
  const a = await loadAssignmentForStaff(req, String(req.params.id));
  if (a.state === to) return a;
  if (!from.includes(a.state)) throw new AppError(`An assignment that is ${a.state} can't be ${action}`, 409, 'INVALID_ASSIGNMENT_STATE');
  a.state = to;
  a.history.push({ at: new Date(), by: req.user!.id, action });
  await a.save();
  return a;
}

export const publishAssignment = asyncHandler(async (req: AuthRequest, res: Response) => {
  const a = await transition(req, ['draft'], 'published', 'published');
  await notifyAssignmentPublished(a).catch(() => undefined);
  res.json(view(a));
});
export const closeAssignment = asyncHandler(async (req: AuthRequest, res: Response) => {
  res.json(view(await transition(req, ['published'], 'closed', 'closed')));
});
export const reopenAssignment = asyncHandler(async (req: AuthRequest, res: Response) => {
  res.json(view(await transition(req, ['closed'], 'published', 'reopened')));
});
export const archiveAssignment = asyncHandler(async (req: AuthRequest, res: Response) => {
  res.json(view(await transition(req, ['draft', 'published', 'closed'], 'archived', 'archived')));
});

// POST /api/assignments/:id/extensions { studentId, dueAt, reason } — the
// original due date stays; the extension is added with who and why.
export const grantExtension = asyncHandler(async (req: AuthRequest, res: Response) => {
  const body = ensurePlainObject(req.body);
  rejectMongoOperators(body);
  const a = await loadAssignmentForStaff(req, String(req.params.id));
  const studentId = getRequiredId(body, 'studentId');
  const cls = await CourseInstance.findOne({ id: a.classId }).lean();
  const members = a.studentIds?.length ? a.studentIds : cls ? await classStudentIds(cls) : [];
  if (!members.includes(studentId)) throw new AppError('Student is not in this assignment', 404, 'STUDENT_NOT_FOUND');
  const dueAt = parseDate(body.dueAt, 'dueAt', true)!;
  if (dueAt <= a.dueAt) throw new AppError('An extension must be later than the original due date', 400, 'VALIDATION_ERROR');
  const reason = getRequiredString(body, 'reason', { max: 500 });
  const at = new Date();
  await Assignment.updateOne(
    { id: a.id },
    {
      $push: {
        extensions: { studentId, dueAt, by: req.user!.id, at, reason },
        history: { at, by: req.user!.id, action: 'extension', detail: { studentId, dueAt } },
      },
    },
  );
  logger.info('assignment_extension', { assignmentId: a.id, studentId, by: req.user!.id });
  res.status(201).json(view((await Assignment.findOne({ id: a.id }))!));
});

export { loadAssignmentForStaff };

// GET /api/assignments/classes — classes the caller may assign to, with their
// curriculum (teachers: classes they instruct; admins: the school's).
export const listTeachingClasses = asyncHandler(async (req: AuthRequest, res: Response) => {
  const user = req.user!;
  const filter: Record<string, unknown> =
    user.role === 'enara-admin'
      ? typeof req.query.institutionId === 'string' ? { institutionId: req.query.institutionId } : {}
      : { institutionId: requireInstitutionId(req), ...(user.role === 'teacher' ? { instructorIds: user.id } : {}) };
  const classes = await CourseInstance.find(filter).sort({ courseName: 1 }).limit(500).lean();
  const { Curriculum } = await import('../models/Curriculum');
  const curricula = new Map(
    (await Curriculum.find({ id: { $in: classes.map((c) => c.curriculumId).filter(Boolean) } }).select('id name chapters.id chapters.title').lean()).map((c) => [c.id, c]),
  );
  res.json({
    // Whether the "Locked exam" and "A different order for each student" options can be offered (switches
    // LMS_LOCKED_EXAM_ENABLED, LMS_EXAM_SHUFFLE_ENABLED; "Locked exam" also needs the director's "Safe Exam Browser is installed").
    // lockedExamPanel: an existing locked exam's panel (unlock, links) is shown whenever the switch is on.
    features: { lockedExam: lockedExamOn() && (await schoolExamSettings(user.institutionId)).sebInstalled, lockedExamPanel: lockedExamOn(), shuffleOrder: shuffleOn(), platformLock: platformLockOn(), similarityAlerts: examIntegrityOn(user.institutionId ?? (typeof req.query.institutionId === 'string' ? req.query.institutionId : null)) },
    classes: classes.map((c) => {
      const cur = c.curriculumId ? curricula.get(c.curriculumId) : undefined;
      return { id: c.id, courseName: c.courseName, curriculumId: c.curriculumId ?? null, curriculumName: cur?.name ?? null, lessons: (cur?.chapters || []).map((l) => ({ id: l.id, title: l.title })) };
    }),
  });
});
