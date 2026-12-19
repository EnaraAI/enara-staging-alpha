import { Response } from 'express';
import { AuthRequest } from '../middleware/auth.middleware';
import { asyncHandler, AppError } from '../middleware/errorHandler';
import { Student } from '../models/Student';
import { classStudentIds, loadClassForStaff } from '../services/learningAccess';
import { parseOriginView, studentsInView } from '../services/originScope';
import { classPrediction, predictionOn } from '../services/prediction/predictionService';

// Prediction (ENARA_ENGINE_V2 prediction; docs/tutor/PREDICTION_PLAN.md). Read-only; 409 while the switch is off.
// GET /api/learning/classes/:classId/predictions[?assignmentId=&target=&origin=]
//   teachers: their own classes; admins: their school's; Enara admins: any (the class-insights guard, loadClassForStaff).
//   Per learner: level per skill (and per outcome once the outcome map has links), the next released assessment's predicted score
//   with its 80% range, and the early-warning flag against the target (90 by default). Nothing is sent to anyone.
const MAX_STUDENTS = 500;

export const getClassPredictions = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!predictionOn()) throw new AppError('Prediction is switched off', 409, 'PREDICTION_OFF');
  // Class scope first, then the demo/live view (?origin, default live), as for class insights.
  const cls = await loadClassForStaff(req, String(req.params.classId));
  const view = parseOriginView(req.query.origin);
  const studentIds = (await studentsInView(await classStudentIds(cls), view)).slice(0, MAX_STUDENTS);
  const students = await Student.find({ id: { $in: studentIds } }).select('id name').sort({ name: 1 }).lean();
  const assignmentId = typeof req.query.assignmentId === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(req.query.assignmentId) ? req.query.assignmentId : undefined;
  const t = Number(req.query.target);
  const target = Number.isFinite(t) && t >= 1 && t <= 100 ? t : undefined;
  res.json(await classPrediction(cls as never, students.map((s) => ({ id: s.id, name: s.name })), { assignmentId, target }));
});
