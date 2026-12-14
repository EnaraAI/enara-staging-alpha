import type { Response } from 'express';
import type { AuthRequest } from '../middleware/auth.middleware';
import { asyncHandler } from '../middleware/errorHandler';
import { recordBatch } from './events';

// POST /api/me/exam-integrity/events (students; me.routes.ts): one small batch of the exam page's events for one of the student's
// own attempts. 200 {enabled, recorded, duplicates, dropped}; {enabled: false} when the school's switch is off (the page stops).
export const recordIntegrityEvents = asyncHandler(async (req: AuthRequest, res: Response) => {
  const out = await recordBatch(req.user!.studentId!, req.body, { ua: req.get('user-agent') });
  res.setHeader('Cache-Control', 'no-store');
  res.json(out);
});
