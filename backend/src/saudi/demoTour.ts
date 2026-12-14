import { Router, type Response } from 'express';
import { authMiddleware, type AuthRequest } from '../middleware/auth.middleware';

// Saudi demo guided tour (owner, 14 Dec 2026): an Arabic, click-by-click spotlight tour of the sales demo for the two demo accounts
// of SA-RIYADH-DEMO only. Feature switch saDemoTour = LMS_SA_DEMO_TOUR ("true"; deploy/lms-test.flags.json, lms-test only). The tour
// is front-end only; this route only says whether the signed-in account gets it. Reads nothing from the database, writes nothing.
export const SA_DEMO_TOUR_FLAG = 'LMS_SA_DEMO_TOUR';
export const SA_DEMO_TOUR_EMAILS = ['admin@riyadh.school.enara.app', 'student01@riyadh.school.enara.app'] as const;

export function saDemoTourOn(email: string | null | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (String(env[SA_DEMO_TOUR_FLAG] ?? '').trim().toLowerCase() !== 'true') return false;
  const e = String(email ?? '').trim().toLowerCase();
  return (SA_DEMO_TOUR_EMAILS as readonly string[]).includes(e);
}

export const saDemoTourRoutes = Router();
saDemoTourRoutes.get('/', authMiddleware, (req: AuthRequest, res: Response) => {
  res.set('Cache-Control', 'no-store');
  res.json({ on: saDemoTourOn(req.user?.email) });
});
