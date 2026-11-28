import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.middleware';
import { getKtEvidence, getKtState } from '../controllers/kt.controller';

// Knowledge tracing, read-only (kt.controller.ts). The general per-user API limit applies (app.ts).
const router = Router();
router.use(authMiddleware);
router.get('/state', getKtState);
router.get('/evidence', getKtEvidence);
export default router;
