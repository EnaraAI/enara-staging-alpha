import { Router, type Request, type Response } from 'express';
import { asyncHandler, AppError } from '../middleware/errorHandler';
import { Assignment } from '../models/Assignment';
import { isLocked, requestOrigin, sebSettings, toPlistXml } from '../services/lockedExam';

// Locked exam (services/lockedExam.ts): the exam's Safe Exam Browser settings file. No sign-in: SEB downloads it itself
// (sebs://<site>/api/seb/config/<assignment>.seb) before the student signs in inside SEB. It holds no secret and no
// student data: the start page, the quit page and SEB's settings. Only for a published, locked assignment (else 404).
const router = Router();

router.get('/config/:file', asyncHandler(async (req: Request, res: Response) => {
  const m = /^(asg-[0-9a-f-]{36})\.seb$/i.exec(String(req.params.file));
  if (!m) throw new AppError('Not found', 404);
  const a = await Assignment.findOne({ id: m[1], state: { $in: ['published', 'closed'] } }).select('id format lockedExam state').lean();
  if (!a || !isLocked(a)) throw new AppError('Not found', 404);
  const origin = requestOrigin(req);
  if (!origin) throw new AppError('Not found', 404);
  res.set({
    'Content-Type': 'application/seb',
    'Content-Disposition': 'attachment; filename="enara-exam.seb"',
    'Cache-Control': 'private, no-store, no-transform',
    Pragma: 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  res.send(toPlistXml(sebSettings(origin, a.id, { microphone: a.format === 'english_conversation' })));
}));

export default router;
