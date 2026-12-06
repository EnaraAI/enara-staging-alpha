import { Router, type Response } from 'express';
import { authMiddleware, type AuthRequest } from '../middleware/auth.middleware';
import { asyncHandler } from '../middleware/errorHandler';
import { Institution } from '../models/Institution';
import { ParentLearnerLink } from '../models/ParentLearnerLink';

// The school's own logo in the app header for every role (owner, 6 Dec 2026: the Waad Academy demo). The logo is the one the school
// admin sets in the Saudi settings (saPack.logoDataUrl). Staff and learners: their own school; a parent: the school of their first
// active child. No school, or no logo: { logoDataUrl: null } (the header shows ENARA only).
export const brandRoutes = Router();
brandRoutes.get('/', authMiddleware, asyncHandler((async (req: AuthRequest, res: Response) => {
  const u = req.user!;
  let id = u.institutionId ?? null;
  if (!id && u.role === 'parent') {
    const link = await ParentLearnerLink.findOne({ parentUserId: u.id, status: 'active' }).sort({ createdAt: 1 }).select('institutionId').lean();
    id = (link as { institutionId?: string } | null)?.institutionId ?? null;
  }
  const inst = id ? await Institution.findOne({ id }).select('id name saPack.logoDataUrl').lean() as { id: string; name: string; saPack?: { logoDataUrl?: string } } | null : null;
  res.set('Cache-Control', 'private, max-age=300');
  res.json({ school: inst ? { id: inst.id, name: inst.name } : null, logoDataUrl: inst?.saPack?.logoDataUrl ?? null });
}) as never));
