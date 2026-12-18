// Self-evolving ENARA (docs/tutor/SELF_EVOLVING_PLAN.md): the nightly run of the capture jobs and the report. Each job runs only when
// its switch is on (ENARA_ENGINE_V2: itemCalibration, mistakePatterns, explainCards; mishkatLabels is written at grading time).
// Code only, no AI call, $0. Nothing here changes what a student or a teacher sees.
import { ExplainEvent, ItemCalibration, MistakePattern, SelfEvolveRun } from '../../models/SelfEvolve';
import { explainCardsOn, itemCalibrationOn, mishkatLabelsOn, mistakePatternsOn } from './keys';
import { labelReport } from './mishkatLabels';

export const SELF_EVOLVE_JOBS = ['itemCalibration', 'mistakePatterns', 'explainEvents'] as const;
export type SelfEvolveJob = (typeof SELF_EVOLVE_JOBS)[number];

const on: Record<SelfEvolveJob, () => boolean> = { itemCalibration: itemCalibrationOn, mistakePatterns: mistakePatternsOn, explainEvents: explainCardsOn };

export const selfEvolveAnyOn = (): boolean => mishkatLabelsOn() || SELF_EVOLVE_JOBS.some((j) => on[j]());

/** Runs the switched-on jobs (or the ones asked for); a job that is off answers { skipped: 'off' }. */
export async function runSelfEvolve(opts: { jobs?: SelfEvolveJob[]; institutionId?: string; includeDemo?: boolean; dryRun?: boolean } = {}): Promise<Record<string, unknown>> {
  const jobs = opts.jobs?.length ? opts.jobs : [...SELF_EVOLVE_JOBS];
  const out: Record<string, unknown> = {};
  for (const job of jobs) {
    if (!on[job]()) { out[job] = { skipped: 'off' }; continue; }
    if (job === 'itemCalibration') out[job] = await (await import('./itemCalibration')).runItemCalibration(opts);
    else if (job === 'mistakePatterns') out[job] = await (await import('./mistakePatterns')).runMistakePatterns(opts);
    else out[job] = await (await import('./explainEvents')).runExplainEvents(opts);
  }
  return out;
}

/** Counts and rates only (no learner ids): what each loop has collected so far. */
export async function selfEvolveReport(p: { institutionId?: string } = {}) {
  const school = p.institutionId ? { institutionId: p.institutionId } : {};
  const [labels, items, measured, flagged, pooledItems, patterns, pooledPatterns, events, worked, runs] = await Promise.all([
    labelReport(p),
    ItemCalibration.countDocuments({ scope: 'school', ...school }),
    ItemCalibration.countDocuments({ scope: 'school', measured: true, ...school }),
    ItemCalibration.countDocuments({ scope: 'school', 'flags.0': { $exists: true }, ...school }),
    ItemCalibration.countDocuments({ scope: 'pooled' }),
    MistakePattern.countDocuments({ scope: 'school', ...school }),
    MistakePattern.countDocuments({ scope: 'pooled' }),
    ExplainEvent.countDocuments(school),
    ExplainEvent.countDocuments({ ...school, y: 1 }),
    SelfEvolveRun.find({}).select('job lastRunAt lastResult').lean(),
  ]);
  return {
    switches: { mishkatLabels: mishkatLabelsOn(), itemCalibration: itemCalibrationOn(), mistakePatterns: mistakePatternsOn(), explainCards: explainCardsOn() },
    mishkatLabels: labels,
    itemCalibration: { schoolItems: items, measured, flagged, pooledItems },
    mistakePatterns: { schoolRows: patterns, pooledActionable: pooledPatterns },
    explainEvents: { events, worked, workedRate: events ? Math.round((worked / events) * 1000) / 1000 : null },
    lastRuns: Object.fromEntries(runs.map((r) => [r.job, { at: r.lastRunAt, result: r.lastResult }])),
  };
}
