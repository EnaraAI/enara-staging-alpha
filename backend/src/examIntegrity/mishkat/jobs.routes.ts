import { Router, type Request, type Response, type NextFunction } from 'express';
import { timingSafeEqual } from 'crypto';
import { getConfig } from '../../config/env';
import { maintenanceAllowed, maintenanceAuthorised } from '../../maintenance/guards';
import { logger, serializeError } from '../../utils/logging';
import { ExamIntegrityFlag } from '../models';
import { MISHKAT_SOURCE, sweepMcqCopying } from './runMcq';

// Exam integrity, track B's daily job (POST /api/exam-integrity-jobs/mishkat): mcq_copying over every class with a recent test, in
// schools with exam integrity on (runMcq.ts). Called once a day by .github/workflows/lms-test-daily.yml with
// "Authorization: Bearer <CRON_SECRET>", like /api/cron/daily; on a test deployment (E2E) also with the maintenance token, under the
// maintenance guards. Idempotent: one flag per (attempt, type, source), updated in place; a review is never reset.
const router = Router();

function cronAuthorised(header: unknown, secret: string | undefined): boolean {
  if (!secret) return false;
  const given = Buffer.from(typeof header === 'string' ? header : '');
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

router.post('/mishkat', async (req: Request, res: Response, next: NextFunction) => {
  const cfg = getConfig();
  const ok = cronAuthorised(req.headers.authorization, cfg.cronSecret)
    || (maintenanceAllowed(process.env, cfg.mongoUri) && maintenanceAuthorised(req.headers.authorization));
  if (!ok) { res.status(401).json({ error: 'Unauthorized' }); return; }
  try {
    const startedAt = Date.now();
    const mcq = await sweepMcqCopying({ budgetMs: 45_000 });
    logger.info('exam_integrity_mishkat_daily', { ...mcq, ms: Date.now() - startedAt });
    res.status(mcq.failed ? 207 : 200).json({ mcq_copying: mcq, ms: Date.now() - startedAt });
  } catch (error) {
    logger.error('exam_integrity_mishkat_daily_failed', { error: serializeError(error) });
    next(error);
  }
});

// Test deployments only (maintenance guards and token): the flags this job raised in one class, for the E2E check. The teachers'
// own view of flags is track A's page.
router.get('/mishkat/flags', async (req: Request, res: Response, next: NextFunction) => {
  if (!maintenanceAllowed(process.env, getConfig().mongoUri)) { res.status(404).json({ error: 'Not found' }); return; }
  if (!maintenanceAuthorised(req.headers.authorization)) { res.status(401).json({ error: 'Unauthorized' }); return; }
  try {
    const flags = await ExamIntegrityFlag.find({ classId: String(req.query.classId ?? ''), source: MISHKAT_SOURCE })
      .select('-_id studentId attemptId assignmentId type source strength score reason evidence detectorVersion status').lean();
    res.json({ flags });
  } catch (error) { next(error); }
});

export default router;
