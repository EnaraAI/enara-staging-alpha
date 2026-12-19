import { Router, type Response } from 'express';

// The tutor's maintenance operations, mounted behind each maintenance router's own guard and token check: the shared one on the test
// cluster (routes.ts) and the isolated staging one on the KSA lms-test server (stagingSeed.ts), where the shared router answers 404.
// Nothing here is reachable without a maintenance token. lms-test only; test.enara.app never has the switch or the tokens.
export const tutorOpsRouter = Router();
const router = tutorOpsRouter;

/** The paths this router serves (stagingSeed.ts lets exactly these through to it). */
export const TUTOR_OPS_PATHS = ['/method-bandit/settle', '/method-bandit/report', '/outcome-map/run', '/outcome-map/report', '/outcome-map/qmatrix', '/outcome-map/objectives', '/self-evolve/run', '/self-evolve/report', '/self-evolve/practice-sets', '/self-evolve/explain-cards', '/prediction/report'] as const;

// methodBandit (owner approved 18 Dec 2026, shadow only; docs/tutor/METHOD_BANDIT_PLAN.md steps 2-3). settle: fill rewards on one school's
// open shadow rows from stored turn markers (writes only the bandit's own collections; no AI, $0). report: shadow stats for one school or
// all (counts and rates only, no learner ids). Students see no change either way.
router.post('/method-bandit/settle', async (req, res, next) => {
  try {
    const b = (req.body ?? {}) as { institutionId?: unknown; limit?: unknown };
    const institutionId = typeof b.institutionId === 'string' && /^[A-Za-z0-9_.:@-]{1,128}$/.test(b.institutionId) ? b.institutionId : null;
    if (!institutionId) { res.status(400).json({ error: 'institutionId required (one school per call)' }); return; }
    const { settleRewards } = await import('../services/methodBanditReward');
    res.json(await settleRewards({ institutionId, limit: typeof b.limit === 'number' ? b.limit : undefined }));
  } catch (e) { next(e); }
});
router.get('/method-bandit/report', async (req, res, next) => {
  try {
    const q = req.query.institutionId;
    const institutionId = typeof q === 'string' && /^[A-Za-z0-9_.:@-]{1,128}$/.test(q) ? q : undefined;
    if (typeof q === 'string' && !institutionId) { res.status(400).json({ error: 'institutionId: letters, digits and _.:@- only' }); return; }
    const { shadowStats } = await import('../services/methodBanditShadow');
    res.json(await shadowStats({ institutionId }));
  } catch (e) { next(e); }
});
// outcomeMap (owner approved 18 Dec 2026; docs/tutor/OUTCOME_MAP_PLAN.md): link learning objectives to the outcomes of their own
// curriculum's list (nafs2026, cefr, ...; embeddings first; the tutor model only for unclear ones, under OUTCOME_MAP_AI_BUDGET_USD), the
// report per list, and the Q-matrix flags. Nothing runs unless the switch is on. run and qmatrix are dry runs unless dryRun is false;
// run calls AI only with useAi true and dryRun false. run and report take an optional framework (a registered list key).
const OM_ID = /^[A-Za-z0-9_.:@-]{1,128}$/;
const omOff = (res: Response) => res.status(409).json({ enabled: false, error: 'outcomeMap is off (ENARA_ENGINE_V2)' });
router.post('/outcome-map/run', async (req, res, next) => {
  try {
    const { outcomeMapOn, runOutcomeMap } = await import('../services/outcomeMap/run');
    if (!outcomeMapOn()) { omOff(res); return; }
    const b = (req.body ?? {}) as Record<string, unknown>;
    for (const k of ['curriculumKey', 'institutionId'] as const) {
      if (b[k] !== undefined && (typeof b[k] !== 'string' || !OM_ID.test(b[k] as string))) { res.status(400).json({ error: `${k}: letters, digits and _.:@- only` }); return; }
    }
    const { frameworkKeys } = await import('../services/outcomeMap/frameworks');
    if (b.framework !== undefined && (typeof b.framework !== 'string' || !frameworkKeys().includes(b.framework))) { res.status(400).json({ error: `framework: one of ${frameworkKeys().join(', ')}` }); return; }
    const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
    res.json(await runOutcomeMap({
      framework: b.framework as string | undefined,
      curriculumKey: b.curriculumKey as string | undefined, institutionId: b.institutionId as string | undefined,
      dryRun: bool(b.dryRun, true), useAi: bool(b.useAi, false), force: bool(b.force, false), gradeBands: bool(b.gradeBands, false),
      limit: typeof b.limit === 'number' ? b.limit : undefined, capUsd: typeof b.capUsd === 'number' ? b.capUsd : undefined,
    }));
  } catch (e) { next(e); }
});
router.get('/outcome-map/report', async (req, res, next) => {
  try {
    const { outcomeMapOn, outcomeMapReport } = await import('../services/outcomeMap/run');
    if (!outcomeMapOn()) { omOff(res); return; }
    const { frameworkKeys } = await import('../services/outcomeMap/frameworks');
    const fw = req.query.framework;
    if (fw !== undefined && (typeof fw !== 'string' || !frameworkKeys().includes(fw))) { res.status(400).json({ error: `framework: one of ${frameworkKeys().join(', ')}` }); return; }
    res.json(await outcomeMapReport({ framework: fw as string | undefined }));
  } catch (e) { next(e); }
});
// Where the objectives come from: grouped counts by school, curriculum, subject, origin, language and status, with the picked list or
// the waiting reason.
router.get('/outcome-map/objectives', async (_req, res, next) => {
  try {
    const { outcomeMapOn, objectiveBreakdown } = await import('../services/outcomeMap/run');
    if (!outcomeMapOn()) { omOff(res); return; }
    res.json(await objectiveBreakdown());
  } catch (e) { next(e); }
});
router.post('/outcome-map/qmatrix', async (req, res, next) => {
  try {
    const { outcomeMapOn } = await import('../services/outcomeMap/run');
    if (!outcomeMapOn()) { omOff(res); return; }
    const b = (req.body ?? {}) as { institutionId?: unknown; minAnswers?: unknown; dryRun?: unknown };
    if (b.institutionId !== undefined && (typeof b.institutionId !== 'string' || !OM_ID.test(b.institutionId))) { res.status(400).json({ error: 'institutionId: letters, digits and _.:@- only' }); return; }
    const { runQmatrix } = await import('../services/outcomeMap/qmatrix');
    res.json(await runQmatrix({ institutionId: b.institutionId as string | undefined, minAnswers: typeof b.minAnswers === 'number' ? b.minAnswers : undefined, dryRun: typeof b.dryRun === 'boolean' ? b.dryRun : true }));
  } catch (e) { next(e); }
});
// prediction (owner approved 18 Dec 2026; docs/tutor/PREDICTION_PLAN.md §5): calibration of the frozen predictions against released
// results, for one school or all: MAE, bias, 80%-range coverage per assessment and per skill, the last-3-scores and running-accuracy
// baselines (?modelVersion= picks one model's rows). Reads
// only; counts and rates, no learner ids. 409 while the switch is off.
router.get('/prediction/report', async (req, res, next) => {
  try {
    const { predictionOn, calibrationReport } = await import('../services/prediction/predictionService');
    if (!predictionOn()) { res.status(409).json({ error: 'prediction is switched off', code: 'PREDICTION_OFF' }); return; }
    const q = req.query.institutionId;
    const institutionId = typeof q === 'string' && /^[A-Za-z0-9_.:@-]{1,128}$/.test(q) ? q : undefined;
    if (typeof q === 'string' && !institutionId) { res.status(400).json({ error: 'institutionId: letters, digits and _.:@- only' }); return; }
    const mv = req.query.modelVersion;
    const modelVersion = typeof mv === 'string' && /^[A-Za-z0-9_.-]{1,40}$/.test(mv) ? mv : undefined;
    if (typeof mv === 'string' && !modelVersion) { res.status(400).json({ error: 'modelVersion: letters, digits and _.- only' }); return; }
    res.json(await calibrationReport({ institutionId, modelVersion }));
  } catch (e) { next(e); }
});
// Self-evolving ENARA (owner go, 18 Dec 2026; docs/tutor/SELF_EVOLVING_PLAN.md): run the capture jobs now (the same jobs the daily cron
// runs) and the report. Code only, no AI, $0; each job runs only when its switch is on. run writes unless dryRun is true.
// report: counts and rates only (no learner ids).
router.post('/self-evolve/run', async (req, res, next) => {
  try {
    const b = (req.body ?? {}) as { jobs?: unknown; institutionId?: unknown; includeDemo?: unknown; dryRun?: unknown };
    const { SELF_EVOLVE_JOBS, runSelfEvolve } = await import('../services/selfEvolve/run');
    if (b.institutionId !== undefined && (typeof b.institutionId !== 'string' || !OM_ID.test(b.institutionId))) { res.status(400).json({ error: 'institutionId: letters, digits and _.:@- only' }); return; }
    const jobs = Array.isArray(b.jobs) ? b.jobs.filter((j): j is (typeof SELF_EVOLVE_JOBS)[number] => (SELF_EVOLVE_JOBS as readonly unknown[]).includes(j)) : undefined;
    if (Array.isArray(b.jobs) && jobs!.length !== b.jobs.length) { res.status(400).json({ error: `jobs: only ${SELF_EVOLVE_JOBS.join(', ')}` }); return; }
    res.json(await runSelfEvolve({ jobs, institutionId: b.institutionId as string | undefined, includeDemo: b.includeDemo === true, dryRun: b.dryRun === true }));
  } catch (e) { next(e); }
});
router.get('/self-evolve/report', async (req, res, next) => {
  try {
    const q = req.query.institutionId;
    const institutionId = typeof q === 'string' && OM_ID.test(q) ? q : undefined;
    if (typeof q === 'string' && !institutionId) { res.status(400).json({ error: 'institutionId: letters, digits and _.:@- only' }); return; }
    const { selfEvolveReport } = await import('../services/selfEvolve/run');
    res.json(await selfEvolveReport({ institutionId }));
  } catch (e) { next(e); }
});
// Self-evolving loop 4 (docs/tutor/SELF_EVOLVING_PLAN.md §4): practice sets aimed at the top repeated mistakes. A dry run (the list and
// a cost estimate) unless capUsd is given; with a cap it calls the question generator and the judge (paid), and stops before the
// estimate passes the cap. The new items wait for a teacher in the Question bank. Owner's yes with the amount before any capped run.
router.post('/self-evolve/practice-sets', async (req, res, next) => {
  try {
    const { mistakePatternsOn } = await import('../services/selfEvolve/keys');
    if (!mistakePatternsOn()) { res.status(409).json({ enabled: false, error: 'mistakePatterns is off (ENARA_ENGINE_V2)' }); return; }
    const b = (req.body ?? {}) as { capUsd?: unknown; limit?: unknown };
    if (b.capUsd !== undefined && (typeof b.capUsd !== 'number' || !(b.capUsd >= 0) || b.capUsd > 20)) { res.status(400).json({ error: 'capUsd: a number from 0 to 20' }); return; }
    const { runPracticeSets } = await import('../services/selfEvolve/practiceSets');
    res.json(await runPracticeSets({ capUsd: b.capUsd as number | undefined, limit: typeof b.limit === 'number' ? b.limit : undefined }));
  } catch (e) { next(e); }
});
// Self-evolving loop 3 (docs/tutor/SELF_EVOLVING_PLAN.md §3): explanation cards from the replies that worked. A dry run (the candidates and
// a cost estimate) unless capUsd is given; with a cap a model rewrites and a second call checks each card (paid), stopping before the
// estimate passes the cap. Cards wait for a teacher's approval. Owner's yes with the amount before any capped run.
router.post('/self-evolve/explain-cards', async (req, res, next) => {
  try {
    const { explainCardsOn } = await import('../services/selfEvolve/keys');
    if (!explainCardsOn()) { res.status(409).json({ enabled: false, error: 'explainCards is off (ENARA_ENGINE_V2)' }); return; }
    const b = (req.body ?? {}) as { capUsd?: unknown; limit?: unknown };
    if (b.capUsd !== undefined && (typeof b.capUsd !== 'number' || !(b.capUsd >= 0) || b.capUsd > 5)) { res.status(400).json({ error: 'capUsd: a number from 0 to 5' }); return; }
    const { runCardDrafts } = await import('../services/selfEvolve/explainCards');
    res.json(await runCardDrafts({ capUsd: b.capUsd as number | undefined, limit: typeof b.limit === 'number' ? b.limit : undefined }));
  } catch (e) { next(e); }
});
