import { Router, type Response } from 'express';
import { authMiddleware, type AuthRequest } from '../middleware/auth.middleware';

// Guide accounts with a guided tour (owner GO, 16 Dec 2026; docs/lms/GUIDE_TOUR.md): three accounts of the full-seed school
// (Nile Valley International School, SCH-NVIS), a student, a teacher and an admin, each with an on-screen tour of every page and
// button that role sees, in Egyptian Arabic or English. Feature switch LMS_GUIDE_TOUR ("true"; deploy/lms-test.flags.json, lms-test
// only). The tour is front-end only; this route only says whether the signed-in account gets it. Reads nothing from the database,
// writes nothing.
export const GUIDE_TOUR_FLAG = 'LMS_GUIDE_TOUR';
export const GUIDE_EMAIL_DOMAIN = 'school.enara.app';
export const GUIDE_TOUR_EMAILS = {
  student: `guide.student@${GUIDE_EMAIL_DOMAIN}`,
  teacher: `guide.teacher@${GUIDE_EMAIL_DOMAIN}`,
  admin: `guide.admin@${GUIDE_EMAIL_DOMAIN}`,
} as const;

export function guideTourOn(email: string | null | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (String(env[GUIDE_TOUR_FLAG] ?? '').trim().toLowerCase() !== 'true') return false;
  const e = String(email ?? '').trim().toLowerCase();
  return (Object.values(GUIDE_TOUR_EMAILS) as string[]).includes(e);
}

export const guideTourRoutes = Router();
guideTourRoutes.get('/', authMiddleware, (req: AuthRequest, res: Response) => {
  res.set('Cache-Control', 'no-store');
  res.json({ on: guideTourOn(req.user?.email) });
});
