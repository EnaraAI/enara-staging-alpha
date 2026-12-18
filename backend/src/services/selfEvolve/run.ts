// Self-evolving ENARA (docs/tutor/SELF_EVOLVING_PLAN.md): the nightly run of the capture jobs and the report. Each job runs only when
// its switch is on (ENARA_ENGINE_V2: itemCalibration, mistakePatterns, explainCards; mishkatLabels is written at grading time).
// Code only, no AI call, $0. Nothing here changes what a student or a teacher sees.
import { ExplainEvent, ItemCalibration, MistakePattern, SelfEvolveRun } from '../../models/SelfEvolve';
import { explainCardsOn, itemCalibrationOn, mishkatLabelsOn, mistakePatternsOn } from './keys';
import { labelReport } from './mishkatLabels';
import { MishkatCalibration, mishkatCalibOn } from './mishkatCalibration';
import { ExplanationCard } from '../../models/SelfEvolve';
import { explainReuseOn } from './explainCards';

export const SELF_EVOLVE_JOBS = ['itemCalibration', 'mistakePatterns', 'explainEvents', 'mishkatCalibration'] as const;
export type SelfEvolveJob = (typeof SELF_EVOLVE_JOBS)[number];

const on: Record<SelfEvolveJob, () => boolean> = { itemCalibration: itemCalibrationOn, mistakePatterns: mistakePatternsOn, explainEvents: explainCardsOn, mishkatCalibration: mishkatCalibOn };

export const selfEvolveAnyOn = (): boolean => mishkatLabelsOn() || SELF_EVOLVE_JOBS.some((j) => on[j]());

/** Runs the switched-on jobs (or the ones asked for); a job that is off answers { skipped: 'off' }. */
export async function runSelfEvolve(opts: { jobs?: SelfEvolveJob[]; institutionId?: string; includeDemo?: boolean; dryRun?: boolean } = {}): Promise<Record<string, unknown>> {
  const jobs = opts.jobs?.length ? opts.jobs : [...SELF_EVOLVE_JOBS];
  const out: Record<string, unknown> = {};
  for (const job of jobs) {
    if (!on[job]()) { out[job] = { skipped: 'off' }; continue; }
    if (job === 'itemCalibration') out[job] = await (await import('./itemCalibration')).runItemCalibration(opts);
    else if (job === 'mistakePatterns') out[job] = await (await import('./mistakePatterns')).runMistakePatterns(opts);
    else if (job === 'explainEvents') {
      out[job] = await (await import('./explainEvents')).runExplainEvents(opts);
      // Credit the cards and "fresh" offered in sessions with the new outcomes, and retire cards that do worse than fresh.
      if (!opts.dryRun) out.explainSettle = await (await import('./explainCards')).settleOffers();
    }
    else out[job] = await (await import('./mishkatCalibration')).runMishkatCalibration(opts);
  }
  return out;
}

/** Counts and rates only (no learner ids): what each loop has collected so far. */
export async function selfEvolveReport(p: { institutionId?: string } = {}) {
  const school = p.institutionId ? { institutionId: p.institutionId } : {};
  const [labels, items, measured, flagged, pooledItems, patterns, pooledPatterns, events, worked, runs, calibGroups, calibActive, cards, approvedCards, publishedCards, stoppedCards] = await Promise.all([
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
    MishkatCalibration.countDocuments(school),
    MishkatCalibration.countDocuments({ ...school, active: true }),
    ExplanationCard.countDocuments({ status: { $in: ['suggested', 'published'] } }),
    ExplanationCard.countDocuments({ status: 'suggested', ...(p.institutionId ? { approvedSchools: p.institutionId } : { 'approvedSchools.0': { $exists: true } }) }),
    ExplanationCard.countDocuments({ status: 'published' }),
    ExplanationCard.countDocuments({ status: { $in: ['suggested', 'published'] }, ...(p.institutionId ? { stoppedSchools: p.institutionId } : { 'stoppedSchools.0': { $exists: true } }) }),
  ]);
  return {
    switches: { mishkatLabels: mishkatLabelsOn(), itemCalibration: itemCalibrationOn(), mistakePatterns: mistakePatternsOn(), explainCards: explainCardsOn(), mishkatCalib: mishkatCalibOn(), explainReuse: explainReuseOn() },
    mishkatLabels: labels,
    mishkatCalibration: { tables: calibGroups, active: calibActive },
    itemCalibration: { schoolItems: items, measured, flagged, pooledItems },
    mistakePatterns: { schoolRows: patterns, pooledActionable: pooledPatterns },
    explainEvents: { events, worked, workedRate: events ? Math.round((worked / events) * 1000) / 1000 : null },
    explainCards: { cards, published: publishedCards, approved: approvedCards, stopped: stoppedCards },
    lastRuns: Object.fromEntries(runs.map((r) => [r.job, { at: r.lastRunAt, result: r.lastResult }])),
  };
}
