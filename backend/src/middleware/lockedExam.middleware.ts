import type { Response, NextFunction } from 'express';
import type { AuthRequest } from './auth.middleware';
import { asyncHandler } from './errorHandler';
import { loadMine } from '../controllers/meAssignments.controller';
import { assertSebAccess, lockedExamOn } from '../services/lockedExam';

// Locked exam gate (services/lockedExam.ts) on the routes that start, save, submit or answer an assignment attempt.
// Reading the assignment and its released results is never gated. Switch off: nothing is read or checked.
export const lockedExamGate = asyncHandler(async (req: AuthRequest, _res: Response, next: NextFunction) => {
  if (!lockedExamOn()) return next();
  const studentId = req.user!.studentId!;
  const a = await loadMine(studentId, String(req.params.id));
  assertSebAccess(req, a, studentId);
  next();
});
