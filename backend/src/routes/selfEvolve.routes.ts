// Self-evolving loop 3 (docs/tutor/SELF_EVOLVING_PLAN.md §3, switch explainCards): teachers see the explanation cards for the
// objectives their school teaches. A published card (AI review passed, worked for enough learners) reaches this school's tutor with
// no approval (with explainReuse on); a teacher can stop any card in their school at any time, and start it again (which also turns
// on a card that is only suggested). Teachers (with the teaching workflow) and admins, within their school. approve/remove are the
// older names of start/stop.
import { Router, type Response } from 'express';
import { authMiddleware, requireRole, type AuthRequest } from '../middleware/auth.middleware';
import { requireFeature } from '../services/featureFlags';
import { asyncHandler, AppError } from '../middleware/errorHandler';
import { explainCardsOn } from '../services/selfEvolve/keys';

const router = Router();
const teacherFlag = requireFeature('teaching_workflow_enabled');
router.use(authMiddleware, requireRole('teacher', 'admin'), (req, res, next) =>
  (req as AuthRequest).user?.role === 'teacher' ? teacherFlag(req as AuthRequest, res, next) : next(),
);
router.use((_req, _res, next) => (explainCardsOn() ? next() : next(new AppError('Not switched on', 404, 'NOT_FOUND'))));

const school = (req: AuthRequest): string => {
  const s = req.user!.institutionId;
  if (!s) throw new AppError('No school', 403, 'FORBIDDEN');
  return s;
};

router.get('/cards', asyncHandler(async (req: AuthRequest, res: Response) => {
  const { cardsForSchool } = await import('../services/selfEvolve/explainCards');
  res.json({ cards: await cardsForSchool(school(req)) });
}));

for (const [path, on] of [['start', true], ['stop', false], ['approve', true], ['remove', false]] as const) {
  router.post(`/cards/:id/${path}`, asyncHandler(async (req: AuthRequest, res: Response) => {
    const id = String(req.params.id);
    if (!/^ec_[0-9a-f-]{36}$/.test(id)) throw new AppError('Card not found', 404, 'NOT_FOUND');
    const { cardsForSchool, setCardInSchool } = await import('../services/selfEvolve/explainCards');
    const mine = (await cardsForSchool(school(req))).some((c) => c.id === id);
    if (!mine) throw new AppError('Card not found', 404, 'NOT_FOUND');
    await setCardInSchool({ cardId: id, institutionId: school(req), by: req.user!.id, on });
    res.json({ id, live: on, stopped: !on, approved: on });
  }));
}

export default router;
