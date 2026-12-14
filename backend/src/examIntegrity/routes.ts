import { Router, type Response } from 'express';
import { isValidObjectId } from 'mongoose';
import { authMiddleware, type AuthRequest } from '../middleware/auth.middleware';
import { AppError, asyncHandler } from '../middleware/errorHandler';
import { Assessment } from '../models/Assessment';
import { AssessmentAttempt } from '../models/AssessmentAttempt';
import { Student } from '../models/Student';
import { User } from '../models/User';
import { listFlags, parseFilters } from './flagList';
import { reviewFlag } from './flagStore';
import { ExamIntegrityEvent, ExamIntegrityFlag, type FlagStatus } from './models';
import { attemptInScope, classOfAttempt, scopeOf } from './scope';
import { summarizeEvents } from './summary';
import { examIntegrityOnAnywhere } from './switch';

// Exam integrity, staff side (/api/exam-integrity; docs/lms/ANTI_CHEAT.md). The teacher (their classes) and the director (the school
// admin, the whole school) only; everyone else 403; a school with the switch off 404. Students send events through
// /api/me/exam-integrity/events (me.routes.ts).
export const examIntegrityRoutes = Router();
const h = (fn: (req: AuthRequest, res: Response) => Promise<unknown>) => asyncHandler(fn as never);
const actor = (req: AuthRequest) => ({ id: req.user!.id, role: req.user!.role, institutionId: req.user!.institutionId });

examIntegrityRoutes.use((_req, _res, next) => next(examIntegrityOnAnywhere() ? undefined : new AppError('Route not found', 404, 'NOT_FOUND')), authMiddleware);
examIntegrityRoutes.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

// What the caller may see: the whole school (director) or their classes (teacher).
examIntegrityRoutes.get('/status', h(async (req, res) => {
  const scope = await scopeOf(actor(req));
  res.json({ enabled: true, scope: scope.whole ? 'school' : 'classes', classes: scope.classIds.length });
}));

// One attempt's events and their summary (the evidence behind a flag).
examIntegrityRoutes.get('/attempts/:attemptId', h(async (req, res) => {
  const scope = await scopeOf(actor(req));
  const attempt = await AssessmentAttempt.findOne({ id: String(req.params.attemptId), institutionId: scope.institutionId })
    .select('id studentId institutionId assessmentId assessmentTitle assignmentId subject status startedAt submittedAt score').lean();
  if (!attempt || !(await attemptInScope(scope, attempt, req.user!.id))) throw new AppError('Not found', 404, 'NOT_FOUND');
  const [events, student, classId, found, test] = await Promise.all([
    ExamIntegrityEvent.find({ attemptId: attempt.id }).sort({ at: 1, seq: 1 }).limit(3000)
      .select('-_id type at seq pageId questionId awayMs textLength answerLength deviceHash ua framed').lean(),
    Student.findOne({ id: attempt.studentId }).select('name').lean(),
    classOfAttempt(attempt),
    // Flags routed to staff and signals (context, shown with a flag; models.ts FLAG_ROUTES); confirmation triggers stay out.
    ExamIntegrityFlag.find({ attemptId: attempt.id, route: { $in: ['flag_teacher', 'signal_only'] } }).sort({ createdAt: 1 })
      .select('-_id id type source strength route score reason evidence status reviewedByName reviewedAt reviewNote confirmation detectorVersion createdAt updatedAt').lean(),
    // The test's question ids in order, so the page says "Question 3" rather than an id.
    Assessment.findOne({ id: attempt.assessmentId, institutionId: scope.institutionId }).select('-_id questions.id').lean(),
  ]);
  res.json({
    attempt: {
      id: attempt.id, studentId: attempt.studentId, studentName: student?.name ?? null, assessmentId: attempt.assessmentId, assessmentTitle: attempt.assessmentTitle ?? null,
      assignmentId: attempt.assignmentId ?? null, classId, subject: attempt.subject ?? null, status: attempt.status, startedAt: attempt.startedAt ?? null, submittedAt: attempt.submittedAt ?? null,
    },
    questionIds: (test?.questions ?? []).map((q) => q.id),
    summary: summarizeEvents(events as never, { endAt: attempt.submittedAt ?? null }),
    events,
    flags: found.filter((f) => f.route === 'flag_teacher'),
    /** Signals (route signal_only): never a flag on their own; the page shows them as context on this attempt's flags. */
    context: found.filter((f) => f.route === 'signal_only').map(({ status: _s, reviewedByName: _r, reviewedAt: _a, reviewNote: _n, ...rest }) => rest),
  });
}));

// Step 3, the "Exam integrity" page: the flags the caller may see, with filters (class, test, strength, status, type).
examIntegrityRoutes.get('/flags', h(async (req, res) => {
  const scope = await scopeOf(actor(req));
  res.json({ scope: scope.whole ? 'school' : 'classes', ...(await listFlags(scope, req.user!.id, parseFilters(req.query as Record<string, unknown>))) });
}));

// "Normal" or "Needs follow-up" on one flag, by the teacher (their classes) or the director. A flag the caller may not see is 404.
examIntegrityRoutes.post('/flags/:flagId/review', h(async (req, res) => {
  const scope = await scopeOf(actor(req));
  const flag = await ExamIntegrityFlag.findOne({ id: String(req.params.flagId), institutionId: scope.institutionId, route: 'flag_teacher' })
    .select('id studentId institutionId assessmentId assignmentId classId').lean();
  const visible = !!flag && (scope.whole || (flag.classId ? scope.classIds.includes(flag.classId)
    : !flag.assignmentId && (await attemptInScope(scope, { institutionId: flag.institutionId, assignmentId: null, assessmentId: flag.assessmentId, studentId: flag.studentId }, req.user!.id))));
  if (!flag || !visible) throw new AppError('Not found', 404, 'NOT_FOUND');
  const status = (req.body ?? {}).status as FlagStatus;
  if (status !== 'normal' && status !== 'needs_followup') throw new AppError('status must be normal or needs_followup', 400, 'VALIDATION_ERROR');
  const note = (req.body ?? {}).note;
  if (note !== undefined && note !== null && typeof note !== 'string') throw new AppError('note must be text', 400, 'VALIDATION_ERROR');
  const me = isValidObjectId(req.user!.id) ? await User.findById(req.user!.id).select('name').lean() : null;
  const done = await reviewFlag(flag.id, status, { id: req.user!.id, name: me?.name ?? null }, note ?? null);
  res.json({ flag: { id: done.id, status: done.status, reviewedByName: done.reviewedByName ?? null, reviewedAt: done.reviewedAt ?? null, reviewNote: done.reviewNote ?? null } });
}));
