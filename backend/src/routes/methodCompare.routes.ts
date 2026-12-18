import { Router, type Response } from 'express';
import { authMiddleware, requireRole, type AuthRequest } from '../middleware/auth.middleware';
import { AppError, asyncHandler } from '../middleware/errorHandler';
import { methodBanditOn } from '../services/methodBanditShadow';
import { clampDays, compareStats, COMPARE_MAX_DAYS } from '../services/methodBanditCompare';

// "Method picker (shadow) vs rules" (owner approved 18 Dec 2026; docs/tutor/METHOD_BANDIT_PLAN.md). ENARA admins only, read-only:
// what the teaching-method picker would have chosen next to what the rules chose (and the student got), and the settled rewards.
// 404 for everyone while the methodBandit engine switch (ENARA_ENGINE_V2) is off. Nothing here writes or changes a tutor turn.
//   GET /api/method-compare/status                      -> { on: true } (the menu's cheap check)
//   GET /api/method-compare/report?days=1..90&institutionId=
const router = Router();
router.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  return methodBanditOn() ? next() : next(new AppError('Route not found', 404, 'NOT_FOUND'));
});
router.use(authMiddleware, requireRole('enara-admin'));

const SCHOOL_ID = /^[A-Za-z0-9_.:@-]{1,128}$/;

router.get('/status', (_req: AuthRequest, res: Response) => { res.json({ on: true, maxDays: COMPARE_MAX_DAYS }); });

router.get('/report', asyncHandler(async (req: AuthRequest, res: Response) => {
  const q = req.query.institutionId;
  if (q !== undefined && q !== '' && (typeof q !== 'string' || !SCHOOL_ID.test(q))) {
    throw new AppError('institutionId: letters, digits and _.:@- only', 400, 'VALIDATION_ERROR');
  }
  const institutionId = typeof q === 'string' && q ? q : undefined;
  res.json(await compareStats({ institutionId, days: clampDays(req.query.days) }));
}));

export default router;
