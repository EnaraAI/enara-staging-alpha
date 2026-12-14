import { Router, type Response } from 'express';
import { authMiddleware, type AuthRequest } from '../middleware/auth.middleware';
import { AppError, asyncHandler } from '../middleware/errorHandler';
import { AssessmentAttempt } from '../models/AssessmentAttempt';
import { Student } from '../models/Student';
import { ExamIntegrityEvent, ExamIntegrityFlag } from './models';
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
  const [events, student, classId, flags] = await Promise.all([
    ExamIntegrityEvent.find({ attemptId: attempt.id }).sort({ at: 1, seq: 1 }).limit(3000)
      .select('-_id type at seq pageId questionId awayMs textLength answerLength deviceHash ua framed').lean(),
    Student.findOne({ id: attempt.studentId }).select('name').lean(),
    classOfAttempt(attempt),
    // Only flags routed to staff (models.ts FLAG_ROUTES): signals and confirmation triggers stay out of this view.
    ExamIntegrityFlag.find({ attemptId: attempt.id, route: { $nin: ['trigger_confirmation', 'signal_only'] } }).sort({ createdAt: 1 })
      .select('-_id id type source strength route score reason evidence status reviewedByName reviewedAt reviewNote confirmation detectorVersion createdAt updatedAt').lean(),
  ]);
  res.json({
    attempt: {
      id: attempt.id, studentId: attempt.studentId, studentName: student?.name ?? null, assessmentId: attempt.assessmentId, assessmentTitle: attempt.assessmentTitle ?? null,
      assignmentId: attempt.assignmentId ?? null, classId, subject: attempt.subject ?? null, status: attempt.status, startedAt: attempt.startedAt ?? null, submittedAt: attempt.submittedAt ?? null,
    },
    summary: summarizeEvents(events as never, { endAt: attempt.submittedAt ?? null }),
    events,
    flags,
  });
}));
