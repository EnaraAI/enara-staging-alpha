import { Response } from 'express';
import { AuthRequest } from '../middleware/auth.middleware';
import { asyncHandler, AppError } from '../middleware/errorHandler';
import { resolveStudentForRead } from '../services/learningAccess';
import { KtMasteryState } from '../models/KtLedger';
import { ktMode } from '../services/kt/ktService';
import { evidenceReport, stateReport } from '../services/kt/session';

// Knowledge tracing, read-only (docs/specs/knowledge-tracing-phase1-plan.md §3 "Reporting in Phase 1").
// GET /api/kt/state?learner=<id|me>&subject=<id>[&at=<ISO>]  each skill: mastered / learning / due / not started, trend, evidence link,
//                                                             and the session plan. Without subject: the learner's subjects.
//                                                             at (staff only): the same view at a later time (forgetting preview).
// GET /api/kt/evidence?learner=<id|me>&skill=<id>            the ledger rows behind one skill, oldest first.
// Who: the learner ('me'), their teachers (own classes), school admins, ENARA admins. Parent and teacher screens keep mastery-v1
// until the Phase 1 gate passes (plan §3). 404 while the school's KT_ENGINE is off.
const ID = /^[A-Za-z0-9_.:@-]{1,128}$/;
const notFound = () => new AppError('Not found', 404, 'NOT_FOUND');

async function learnerFor(req: AuthRequest) {
  const learner = String(req.query.learner ?? 'me');
  if (learner !== 'me' && !ID.test(learner)) throw new AppError('learner: an id or me', 400, 'VALIDATION_ERROR');
  const student = await resolveStudentForRead(req, learner);
  if (ktMode(student.institutionId) === 'off') throw notFound();
  return student;
}

export const getKtState = asyncHandler(async (req: AuthRequest, res: Response) => {
  const student = await learnerFor(req);
  const subject = req.query.subject === undefined ? undefined : String(req.query.subject);
  if (subject !== undefined && !ID.test(subject)) throw new AppError('subject: an id', 400, 'VALIDATION_ERROR');
  if (!subject) {
    const subjects = await KtMasteryState.distinct('subject_id', { learner_id: student.id });
    res.json({ learnerId: student.id, subjects: subjects.sort() });
    return;
  }
  let now: Date | undefined;
  if (req.query.at !== undefined) {
    if (req.user!.role === 'student') throw new AppError('at: staff only', 403, 'FORBIDDEN');
    now = new Date(String(req.query.at));
    if (Number.isNaN(now.getTime())) throw new AppError('at: an ISO time', 400, 'VALIDATION_ERROR');
  }
  res.json(await stateReport({ learnerId: student.id, institutionId: student.institutionId, subjectId: subject, now }));
});

export const getKtEvidence = asyncHandler(async (req: AuthRequest, res: Response) => {
  const student = await learnerFor(req);
  const skill = String(req.query.skill ?? '');
  if (!ID.test(skill)) throw new AppError('skill: an id', 400, 'VALIDATION_ERROR');
  res.json({ learnerId: student.id, skillId: skill, rows: await evidenceReport(student.id, skill) });
});
