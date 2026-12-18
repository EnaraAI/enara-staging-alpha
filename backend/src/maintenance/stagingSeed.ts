import { Router, type NextFunction, type Request, type Response } from 'express';
import mongoose from 'mongoose';
import { getConfig } from '../config/env';
import { isStagingMode, stagingProblems } from '../config/stagingGuard';
import { logger } from '../utils/logging';
import { maintenanceAllowed, maintenanceAuthorised, maintenanceTokens } from './guards';
import { productionMarker } from './testSession';
import { seedLmsTest } from './lmsTestSeed';
import { REGISTRY, SeedRefused, ensureGuideSeed, ensureSaudiSeed, ensureWaadSeed, fullSeedStatus, runFamilySeed, runFullSeed, runSaudiSeed, runSchoolAppSeed, runWaadSeed, saudiBatches, seedPassword, waadBatches } from './fullSeed/run';
import { runEnvCheck } from './envCheck';
import { SyncRefused, syncSeedPasswords } from './seedPasswordSync';
import { BUDGET_ERROR_CODES } from '../services/aiBudget';
import { TASHKEEL_EVAL_QUESTIONS, TashkeelEvalRefused, tashkeelEvalOne } from './tashkeelEval';
import { mockLmsRouter } from './mockLms';
import { TUTOR_OPS_PATHS, tutorOpsRouter } from './tutorOps';
import { stagingAiBudget } from './stagingAiBudget';
import { runHealthCheck, setupHealthCheck } from './healthCheck';
import { DemoStudentRefused, createDemoStudent, deleteDemoStudent, demoStudentStatus } from './demoStudent';
import { CourseInstance } from '../models/CourseInstance';
import { Curriculum } from '../models/Curriculum';
import { Institution } from '../models/Institution';
import { LearningEvent } from '../models/LearningEvent';
import { User } from '../models/User';

// The seed data on an ISOLATED STAGING server whose database is not on the enara-lms-test.* cluster (the KSA lms-test server),
// where the shared maintenance guard (guards.ts) answers 404. Owner (5 Dec 2026): the full seed on the KSA lms-test, the same as the
// old lms-test. Only these routes, and only when ALL of these hold, or the request falls through to the shared maintenance router
// unchanged (on the test cluster that router serves them as before; anywhere else it answers 404):
//   1. the shared guard does NOT pass (on the test cluster nothing here runs: the old routes answer as they always did);
//   2. MAINTENANCE_ENDPOINTS_ENABLED=true and a maintenance token configured (as guards.ts);
//   3. ENARA_STAGING=true and stagingProblems() empty (database enara_staging_alpha, staging-only secrets, staging buckets, no
//      production origin; config/stagingGuard.ts);
//   4. no production marker (NODE_ENV=production without ENARA_STAGING, or a production/frozen site in FRONTEND_URL or CORS);
// then 401 without the maintenance Bearer token.
// Seed passwords: only the server's own SEED_USER_PASSWORD, read on the server. A password in the body is refused (never used, never
// logged). The one exception is /seed-password-sync (owner-approved, 7 Dec 2026), which only re-hashes existing seed accounts with the
// password in its body. Removing seed data, the family seed with its own password and every other maintenance route are NOT served here.
//   POST /seed-lms-test            the E2E and health-check accounts (LT-SCHOOL-A/B, @lms-test.example)
//   POST /full-seed {action}       run | run-school-app | run-family | run-saudi | ensure-saudi | run-waad | status | family-status | saudi-status | waad-status
//                                  | guide-status (ensure-saudi also ensures the Waad Academy demo school, owner 6 Dec 2026, and the three
//                                  guide accounts in the full-seed school, owner 16 Dec 2026, docs/lms/GUIDE_TOUR.md)
//   GET  /seed-counts              users per role, schools, courses and the weeks of history (counts only, no names or emails)
//   POST /env-check                read-only check of every environment variable (names and states only)
//   POST /seed-password-sync {password, dryRun?}   every seed account (seed_registry users and @lms-test.example) gets this password's
//                                  bcrypt hash; real users are never touched; counts only, the password is never returned or logged
//                                  (seedPasswordSync.ts; run by .github/workflows/lms-seed-password-sync.yml with the GitHub secret)
//   POST /tashkeel-eval {index}    one question of the fushaTashkeel eval through our served tutor model (maintenance/tashkeelEval.ts;
//                                  never Anthropic; budgeted as the Saudi demo school's call; one at a time). No keys or settings in the reply.
//   POST /ai-budget {action}       status | raise: the Saudi demo schools' AI caps up to the staging floor (stagingAiBudget.ts;
//                                  owner, 7 Dec 2026; amounts only, no names; never lowers a cap, never touches another school)
//   POST /health-check/setup       the deploy health check's fake school and mock LMS (healthCheck.ts), as on the test cluster
//   POST /health-check/run         login -> launch -> exchange -> submit -> grade against that mock LMS (fake data only)
//   POST /demo-student {action}    create | delete | status: ONE temporary demo learner (demo@lms-test.enara.app) copied from the
//                                  seed learner nadine.nasser's school and enrollments (owner, 8 Dec 2026; demoStudent.ts). create
//                                  returns a fresh generated password once (never logged); delete refuses anyone but that account
//   POST /attempt-evidence-backfill {institutionId: 'SA-RIYADH-DEMO', dryRun?}   evidence from the Saudi demo school's released
//                                  results (attemptEvidence.ts: question_answered events with the live idempotency keys, the evidence
//                                  job, mastery-v1, KT); that school only; dryRun (the default) counts only; idempotent; no AI; counts only
//   POST /tester-check-cleanup {action, assessmentIds?}   candidates | plan | apply | rebuild: the anti-cheating live checks' data on
//                                  the one trial learner tester01@ (STU-SA-T01), only for the check assessments named by id; plan (the
//                                  dry run) writes nothing; apply is one transaction; rebuild then redoes her mastery and KT (testerCheckCleanup.ts)
//   /mock-lms/*                    the mock LMS the health check talks to (its protocol endpoints have their own checks; mockLms.ts)

export const STAGING_SEED_ACTIONS = ['run', 'run-school-app', 'run-family', 'run-saudi', 'ensure-saudi', 'run-waad', 'status', 'family-status', 'saudi-status', 'waad-status', 'guide-status'] as const;

/** The routes here exist: not the test cluster, switched on, a token configured, an isolated staging server, no production marker. */
export function stagingSeedAllowed(env: NodeJS.ProcessEnv, mongoUri: string): boolean {
  if (maintenanceAllowed(env, mongoUri)) return false; // the test cluster keeps the shared routes, unchanged
  if (env.MAINTENANCE_ENDPOINTS_ENABLED !== 'true') return false;
  if (!maintenanceTokens(env).length) return false;
  if (productionMarker(env)) return false;
  return isStagingMode(env) && stagingProblems(env).length === 0;
}

const hasBodyPassword = (req: Request): boolean => (req.body as { password?: unknown } | undefined)?.password !== undefined;

/** Users per role, schools, courses and the history span. Counts only. */
export async function seedCounts(now = new Date()) {
  const db = mongoose.connection.db!;
  const byRole = async (match: Record<string, unknown>) =>
    Object.fromEntries(
      (await User.collection.aggregate<{ _id: string; n: number }>([{ $match: match }, { $group: { _id: '$role', n: { $sum: 1 } } }, { $sort: { _id: 1 } }]).toArray()).map((r) => [r._id ?? 'none', r.n]),
    );
  const seededIds = (await db.collection(REGISTRY).find({ collection: User.collection.collectionName }, { projection: { ref: 1 } }).toArray()).map((r) => r.ref);
  const oldest = await LearningEvent.collection.find({}, { projection: { at: 1 } }).sort({ at: 1 }).limit(1).next();
  const weeks = oldest?.at instanceof Date ? Math.round(((now.getTime() - oldest.at.getTime()) / (7 * 86_400_000)) * 10) / 10 : 0;
  return {
    users: await byRole({}),
    seedUsers: await byRole({ $or: [{ _id: { $in: seededIds } }, { email: /@lms-test\.example$/ }] }),
    usersByStatus: Object.fromEntries((await User.collection.aggregate<{ _id: string; n: number }>([{ $group: { _id: '$status', n: { $sum: 1 } } }]).toArray()).map((r) => [r._id ?? 'none', r.n])),
    schools: await Institution.collection.countDocuments(),
    courses: await CourseInstance.collection.countDocuments(),
    curricula: await Curriculum.collection.countDocuments(),
    learningEvents: await LearningEvent.collection.countDocuments(),
    historyWeeks: weeks,
    registryRows: await db.collection(REGISTRY).countDocuments(),
  };
}

const router = Router();

router.use((_req: Request, _res: Response, next: NextFunction) => {
  if (!stagingSeedAllowed(process.env, getConfig().mongoUri)) return next('router');
  next();
});

// The mock LMS for the deploy health check, as on the test cluster: its protocol endpoints have their own checks instead of the
// maintenance token; its sign-in needs the token (mockLms.ts).
router.use('/mock-lms', mockLmsRouter);

router.use((req: Request, res: Response, next: NextFunction) => {
  if (!['/seed-lms-test', '/full-seed', '/seed-counts', '/env-check', '/tashkeel-eval', '/health-check/setup', '/health-check/run', '/seed-password-sync', '/ai-budget', '/demo-student', '/attempt-evidence-backfill', '/tester-check-cleanup', ...TUTOR_OPS_PATHS].includes(req.path)) return next('router');
  if (!maintenanceAuthorised(req.headers.authorization)) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  next();
});

// The tutor's operations (tutorOps.ts: method picker settle/report, outcome map run/report/Q-matrix), behind the guard and token above.
router.use(tutorOpsRouter);

router.post('/seed-lms-test', async (req, res, next) => {
  try {
    if (hasBodyPassword(req)) { res.status(400).json({ error: "this server seeds with its own SEED_USER_PASSWORD; don't send a password" }); return; }
    const password = seedPassword();
    if (password.length < 12) { res.status(409).json({ error: 'SEED_USER_PASSWORD is shorter than the 12 characters this seed needs; nothing was created' }); return; }
    const result = await seedLmsTest(password);
    logger.info('maintenance_seed', { ...(result as unknown as Record<string, unknown>), server: 'staging' });
    res.json({ seeded: result });
  } catch (e) {
    if (e instanceof SeedRefused) { res.status(409).json({ error: e.message }); return; }
    next(e);
  }
});

router.post('/full-seed', async (req, res, next) => {
  try {
    const action = (req.body as { action?: unknown } | undefined)?.action;
    if (!STAGING_SEED_ACTIONS.includes(action as (typeof STAGING_SEED_ACTIONS)[number])) {
      res.status(400).json({ error: `on this server action must be one of: ${STAGING_SEED_ACTIONS.join(', ')}` });
      return;
    }
    if (hasBodyPassword(req)) { res.status(400).json({ error: "this server seeds with its own SEED_USER_PASSWORD; don't send a password" }); return; }
    if (action === 'status') { res.json(await fullSeedStatus()); return; }
    if (action === 'family-status') { const { FAMILY_BATCH } = await import('./fullSeed/familyPlan'); res.json(await fullSeedStatus(FAMILY_BATCH)); return; }
    if (action === 'saudi-status') { const all = await Promise.all((await saudiBatches()).map((b) => fullSeedStatus(b))); res.json({ batches: all, total: all.reduce((n, b) => n + b.total, 0) }); return; }
    if (action === 'guide-status') { const { GUIDE_BATCH } = await import('./fullSeed/guidePlan'); res.json(await fullSeedStatus(GUIDE_BATCH)); return; }
    if (action === 'waad-status') { const all = await Promise.all((await waadBatches()).map((b) => fullSeedStatus(b))); res.json({ batches: all, total: all.reduce((n, b) => n + b.total, 0) }); return; }
    let out: { total?: number; counts?: Record<string, number> };
    if (action === 'run') out = await runFullSeed();
    else if (action === 'run-school-app') out = await runSchoolAppSeed();
    else if (action === 'run-family') out = await runFamilySeed(seedPassword());
    else if (action === 'run-saudi') out = await runSaudiSeed();
    else if (action === 'run-waad') { const { users: _u, ...rest } = await runWaadSeed(); out = rest; }
    else {
      // The Saudi school, then the Waad school (its own batch). A Waad refusal never fails the Saudi step: it is reported.
      const saudi = await ensureSaudiSeed();
      const skipped = (e: unknown) => { if (e instanceof SeedRefused) return { ran: false, skipped: e.message }; throw e; };
      const waad = await ensureWaadSeed().catch(skipped);
      // The guide accounts (docs/lms/GUIDE_TOUR.md): written once into the full-seed school; refused (reported) when it is not there.
      const guide = await ensureGuideSeed().catch(skipped);
      out = { ...saudi, waad, guide } as typeof out;
    }
    logger.info('maintenance_full_seed_staging', { action, total: out.total ?? null });
    res.json(out);
  } catch (e) {
    if (e instanceof SeedRefused) { res.status(409).json({ error: e.message }); return; }
    next(e);
  }
});

router.post('/seed-password-sync', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as { password?: unknown; dryRun?: unknown };
    const out = await syncSeedPasswords(body.password, { dryRun: body.dryRun === true });
    logger.info('maintenance_seed_password_sync', { server: 'staging', dryRun: out.dryRun, seedUsers: out.seedUsers, updated: out.updated });
    res.set('Cache-Control', 'no-store');
    res.json(out);
  } catch (e) {
    if (e instanceof SyncRefused) { res.status(400).json({ error: e.message }); return; }
    next(e);
  }
});

router.get('/seed-counts', async (_req, res, next) => {
  try {
    res.json(await seedCounts());
  } catch (e) {
    next(e);
  }
});

// Deploy health check (healthCheck.ts), the same handlers as the shared maintenance router on the test cluster.
router.post('/health-check/setup', async (_req, res, next) => {
  try {
    const out = await setupHealthCheck();
    logger.info('maintenance_health_setup', { ok: out.ok, code: out.code, server: 'staging' });
    res.status(out.ok ? 200 : 409).json(out);
  } catch (e) {
    next(e);
  }
});

router.post('/health-check/run', async (req, res, next) => {
  try {
    const out = await runHealthCheck({ authorization: String(req.headers.authorization) });
    logger.info('maintenance_health_run', { ok: out.ok, failed: out.steps.filter((s) => !s.ok).map((s) => s.name).join(','), server: 'staging' });
    res.json(out); // 200 either way: the body's ok and steps say what failed
  } catch (e) {
    next(e);
  }
});

router.post('/env-check', async (_req, res, next) => {
  try {
    const out = await runEnvCheck();
    logger.info('maintenance_env_check', { ok: out.ok, server: 'staging', notOk: out.checks.filter((c) => c.state !== 'ok').map((c) => `${c.name}:${c.state}`).join(',') });
    res.json(out);
  } catch (e) {
    next(e);
  }
});

router.post('/ai-budget', async (req, res, next) => {
  const action = (req.body as { action?: unknown } | undefined)?.action;
  if (action !== 'status' && action !== 'raise') { res.status(400).json({ error: 'action: status | raise' }); return; }
  try {
    const out = await stagingAiBudget(action);
    logger.info('maintenance_staging_ai_budget', { action, changed: out.schools.filter((x) => Object.keys(x.changed).length).map((x) => x.institutionId) });
    res.set('Cache-Control', 'no-store');
    res.json(out);
  } catch (e) {
    next(e);
  }
});

// SA demo (14 Dec 2026): the attempt-evidence backfill (attemptEvidence.ts) for the Saudi demo school only. Counts only.
export const ATTEMPT_EVIDENCE_SCHOOLS = ['SA-RIYADH-DEMO'] as const;
router.post('/attempt-evidence-backfill', async (req, res, next) => {
  const b = (req.body ?? {}) as { institutionId?: unknown; dryRun?: unknown };
  if (!ATTEMPT_EVIDENCE_SCHOOLS.includes(b.institutionId as never)) { res.status(400).json({ error: `institutionId: ${ATTEMPT_EVIDENCE_SCHOOLS.join(' | ')}` }); return; }
  res.set('Cache-Control', 'no-store');
  try {
    const { attemptEvidenceBackfill } = await import('./attemptEvidence');
    const out = await attemptEvidenceBackfill({ institutionId: b.institutionId as string, dryRun: b.dryRun !== false });
    logger.info('maintenance_attempt_evidence_backfill', { institutionId: out.institutionId, dryRun: out.dryRun, eventsAdded: out.eventsAdded, pending: out.pending });
    res.json(out);
  } catch (e) {
    next(e);
  }
});

// Anti-cheating checks' data on the trial learner (testerCheckCleanup.ts: its own guard too, this learner and named check tests only).
router.post('/tester-check-cleanup', async (req, res, next) => (await import('./testerCheckCleanup')).testerCheckCleanupRoute(req, res, next));

router.post('/demo-student', async (req, res, next) => {
  const action = (req.body as { action?: unknown } | undefined)?.action;
  if (action !== 'create' && action !== 'delete' && action !== 'status') { res.status(400).json({ error: 'action: create | delete | status' }); return; }
  if (hasBodyPassword(req)) { res.status(400).json({ error: "the demo password is generated on the server; don't send one" }); return; }
  res.set('Cache-Control', 'no-store');
  try {
    if (action === 'status') { res.json(await demoStudentStatus()); return; }
    if (action === 'delete') {
      const out = await deleteDemoStudent();
      logger.info('maintenance_demo_student', { action, deleted: out.deleted });
      res.json(out);
      return;
    }
    const out = await createDemoStudent();
    logger.info('maintenance_demo_student', { action, created: out.created, passwordReset: out.passwordReset }); // never the password
    res.json(out);
  } catch (e) {
    if (e instanceof DemoStudentRefused) { res.status(409).json({ error: e.message }); return; }
    next(e);
  }
});

let evalBusy = false;
router.post('/tashkeel-eval', async (req, res, next) => {
  const index = (req.body as { index?: unknown } | undefined)?.index;
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= TASHKEEL_EVAL_QUESTIONS.length) {
    res.status(400).json({ error: `index: a whole number 0-${TASHKEEL_EVAL_QUESTIONS.length - 1}` });
    return;
  }
  if (evalBusy) { res.status(429).json({ error: 'one eval question at a time' }); return; }
  evalBusy = true;
  try {
    const row = await tashkeelEvalOne(index);
    logger.info('maintenance_tashkeel_eval', { index, ms: row.ms, sentence: Boolean(row.sentence), mainModel: row.mainModel, coverage: row.coverage });
    res.json({ of: TASHKEEL_EVAL_QUESTIONS.length, row });
  } catch (e) {
    if (e instanceof TashkeelEvalRefused) { res.status(409).json({ error: e.message }); return; }
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string' && BUDGET_ERROR_CODES.has(code)) { res.status(409).json({ error: code }); return; }
    // The provider's own status only (its message could carry the endpoint).
    const status = (e as { status?: unknown }).status;
    if (typeof status === 'number') { res.status(502).json({ error: `tutor model HTTP ${status}` }); return; }
    if ((e as { name?: string }).name === 'AbortError') { res.status(504).json({ error: 'tutor model did not answer in time' }); return; }
    next(e);
  } finally {
    evalBusy = false;
  }
});

export default router;
