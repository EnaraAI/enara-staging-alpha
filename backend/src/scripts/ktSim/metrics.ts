// Knowledge tracing simulation metrics (plan §5 "Metrics"; spec "Simulation and evaluation"). Pure. Every metric comes per
// condition, per subject and overall, with a 95% confidence interval from a bootstrap over learners (seeded, so reruns match).
import { rng } from './hidden';

export const CONDITIONS = ['A0', 'A1', 'B'] as const;
export type Condition = (typeof CONDITIONS)[number];

/** One answered item, as the harness logged it. */
export interface AnswerPoint {
  /** ENARA's P(L) before the evidence (after forgetting) and after it (kt ledger p_before / p_after). */
  pBefore: number;
  pAfter: number;
  /** ENARA's predicted chance of a right answer before it: pBefore(1 - S) + (1 - pBefore) G. */
  predicted: number;
  /** Right per the grade (closed: the key; open: the live grader's score >= 0.5). */
  correct: boolean;
  /** The oracle's P(L) after the same evidence (BKT learners only). */
  oracle: number | null;
  /** The hidden state right after the answer and its learning step (0/1). */
  hidden: 0 | 1;
  /** The skill practised (gate 2: per-skill logging). */
  skill?: string;
  /** The turn was a review turn (B's plan), and the hidden learner already knew the skill when it was chosen. */
  review?: boolean;
  onKnown?: boolean;
  /** mastery-v1's estimate for the skill before and after this answer (null: none yet), scored next to BKT. */
  v1Before?: number | null;
  v1After?: number | null;
  /** Learning-science moves (ls-1): the tutor's move on this turn (code-tagged) and whether the item was mixed (after a sibling). */
  move?: string;
  mixed?: boolean;
}

/** Everything one (learner, condition) run contributes. */
export interface LearnerRun {
  learner: string;
  subject: string;
  kind: 'bkt' | 'continuous';
  condition: Condition;
  turns: number;
  answers: AnswerPoint[];
  /** Skills not mastered (hidden) at the start that were mastered at the end. */
  newlyMastered: number;
  /** Mean expected unaided correctness over the subject's skills, +7 and +30 days after the last session. */
  retention7: number;
  retention30: number;
  /** At the end: skills ENARA marks mastered (P >= 0.95), and how many of those are not mastered in the hidden state. */
  enaraMastered: number;
  falseMastered: number;
  /** Gate 2: the same with the lasting status (what the tutor acts on), the skills behind each false call, and mastery-v1's. */
  statusMastered?: number;
  statusFalse?: number;
  falseSkills?: string[];
  statusFalseSkills?: string[];
  statusAllMastered?: number;
  statusAllFalse?: number;
  /** The learner's forgetting factor at the end (per-learner forgetting on; else 1). */
  forgetFactor?: number;
  trueH?: number;
  v1Mastered?: number;
  v1False?: number;
  /** Learning-science moves: counts of the tutor's moves, and the effect setting of the run. */
  moves?: Record<string, number>;
  effects?: string;
}

export function auc(points: { score: number; label: boolean }[]): number | null {
  const pos = points.filter((p) => p.label).length;
  const neg = points.length - pos;
  if (!pos || !neg) return null;
  // Rank-sum (Mann-Whitney) with ties averaged.
  const sorted = points.map((p, i) => ({ ...p, i })).sort((a, b) => a.score - b.score);
  const ranks = new Array<number>(sorted.length);
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1].score === sorted[i].score) j += 1;
    const r = (i + j) / 2 + 1;
    for (let k = i; k <= j; k += 1) ranks[k] = r;
    i = j + 1;
  }
  let sum = 0;
  sorted.forEach((p, k) => { if (p.label) sum += ranks[k]; });
  return (sum - (pos * (pos + 1)) / 2) / (pos * neg);
}

type MetricFn = (runs: LearnerRun[]) => number | null;
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export const METRICS: Record<string, { label: string; fn: MetricFn; better: 'lower' | 'higher' }> = {
  recoveryError: { label: 'Mastery recovery error (|ENARA P - oracle P|)', better: 'lower', fn: (rs) => mean(rs.flatMap((r) => r.answers.filter((a) => a.oracle !== null).map((a) => Math.abs(a.pAfter - (a.oracle as number))))) },
  brier: { label: 'Brier score of P(L) vs the hidden state', better: 'lower', fn: (rs) => mean(rs.flatMap((r) => r.answers.map((a) => (a.pAfter - a.hidden) ** 2))) },
  auc: { label: 'Next-answer AUC', better: 'higher', fn: (rs) => auc(rs.flatMap((r) => r.answers.map((a) => ({ score: a.predicted, label: a.correct })))) },
  turnsPerMastered: { label: 'Turns per newly mastered skill', better: 'lower', fn: (rs) => { const t = rs.reduce((a, r) => a + r.turns, 0); const n = rs.reduce((a, r) => a + r.newlyMastered, 0); return n ? t / n : null; } },
  retention7: { label: 'Retention at +7 days (expected unaided correctness)', better: 'higher', fn: (rs) => mean(rs.map((r) => r.retention7)) },
  retention30: { label: 'Retention at +30 days', better: 'higher', fn: (rs) => mean(rs.map((r) => r.retention30)) },
  falseMastery: { label: 'False mastery (ENARA mastered, hidden not)', better: 'lower', fn: (rs) => { const m = rs.reduce((a, r) => a + r.enaraMastered, 0); return m ? rs.reduce((a, r) => a + r.falseMastered, 0) / m : 0; } },
  nextItemCorrect: { label: 'Next-item correctness after help (unaided)', better: 'higher', fn: (rs) => mean(rs.flatMap((r) => r.answers.map((a) => (a.correct ? 1 : 0)))) },
  falseMasteryStatus: { label: 'False mastery, lasting status shown as mastered (not due)', better: 'lower', fn: (rs) => { const m = rs.reduce((a, r) => a + (r.statusMastered ?? 0), 0); return m ? rs.reduce((a, r) => a + (r.statusFalse ?? 0), 0) / m : 0; } },
  falseMasteryStatusAll: { label: 'False mastery, lasting status including due skills', better: 'lower', fn: (rs) => { const m = rs.reduce((a, r) => a + (r.statusAllMastered ?? 0), 0); return m ? rs.reduce((a, r) => a + (r.statusAllFalse ?? 0), 0) / m : 0; } },
  turnsOnKnown: { label: 'Share of turns on a skill the learner already knew', better: 'lower', fn: (rs) => mean(rs.flatMap((r) => r.answers.filter((a) => a.onKnown !== undefined).map((a) => (a.onKnown ? 1 : 0)))) },
  reviewShare: { label: 'Share of turns that were review', better: 'lower', fn: (rs) => mean(rs.flatMap((r) => r.answers.map((a) => (a.review ? 1 : 0)))) },
  v1RecoveryError: { label: 'mastery-v1: recovery error (|v1 estimate - oracle P|)', better: 'lower', fn: (rs) => mean(rs.flatMap((r) => r.answers.filter((a) => a.oracle !== null && typeof a.v1After === 'number').map((a) => Math.abs((a.v1After as number) - (a.oracle as number))))) },
  v1Brier: { label: 'mastery-v1: Brier score vs the hidden state', better: 'lower', fn: (rs) => mean(rs.flatMap((r) => r.answers.filter((a) => typeof a.v1After === 'number').map((a) => ((a.v1After as number) - a.hidden) ** 2))) },
  v1Auc: { label: 'mastery-v1: next-answer AUC (its estimate before the answer)', better: 'higher', fn: (rs) => auc(rs.flatMap((r) => r.answers.filter((a) => typeof a.v1Before === 'number').map((a) => ({ score: a.v1Before as number, label: a.correct })))) },
  v1FalseMastery: { label: 'mastery-v1: false mastery (status "mastered", hidden not)', better: 'lower', fn: (rs) => { const m = rs.reduce((a, r) => a + (r.v1Mastered ?? 0), 0); return m ? rs.reduce((a, r) => a + (r.v1False ?? 0), 0) / m : 0; } },
};

/** The metrics reported first (gate 2 item 8: the primary outcome) and the ones the gate checks, in report order. */
export const PRIMARY = 'retention30';

export interface Estimate { value: number | null; lo: number | null; hi: number | null; n: number }

/** The metric and its 95% bootstrap interval, resampling learners (all their points together). */
export function estimate(runs: LearnerRun[], fn: MetricFn, opts: { resamples?: number; seed?: number } = {}): Estimate {
  const value = fn(runs);
  const learners = [...new Set(runs.map((r) => r.learner))];
  if (!learners.length || value === null) return { value, lo: null, hi: null, n: learners.length };
  const byLearner = new Map(learners.map((l) => [l, runs.filter((r) => r.learner === l)]));
  const r = rng(opts.seed ?? 7);
  const vals: number[] = [];
  for (let b = 0; b < (opts.resamples ?? 500); b += 1) {
    const sample: LearnerRun[] = [];
    for (let i = 0; i < learners.length; i += 1) sample.push(...byLearner.get(learners[Math.floor(r() * learners.length)])!);
    const v = fn(sample);
    if (v !== null) vals.push(v);
  }
  vals.sort((a, b) => a - b);
  const q = (p: number) => vals[Math.min(vals.length - 1, Math.max(0, Math.floor(p * vals.length)))];
  return { value, lo: vals.length ? q(0.025) : null, hi: vals.length ? q(0.975) : null, n: learners.length };
}

export const TARGETS = {
  recoveryError: 0.1,
  auc: 0.75,
  falseMastery: 0.05,
} as const;

export type Table = Record<string, Record<Condition, Estimate>>;

/** Per metric and condition, for a set of runs (one subject or all). */
export function table(runs: LearnerRun[], opts: { resamples?: number } = {}): Table {
  const out: Table = {};
  for (const [k, m] of Object.entries(METRICS)) {
    out[k] = Object.fromEntries(CONDITIONS.map((c) => [c, estimate(runs.filter((r) => r.condition === c), m.fn, opts)])) as Record<Condition, Estimate>;
  }
  return out;
}

/** The Phase 1 gate (plan §5-6): recovery error < 0.1 and B beats both A0 and A1, on BKT learners, overall. */
/**
 * Gate 2 (item 7): a "B beats the baseline" check passes only when B is better AND its 95% interval does not overlap the
 * baseline's (a tie is a tie). The primary outcome (item 8) comes first.
 */
export function gate(t: Table): { pass: boolean; checks: { name: string; pass: boolean | null; detail: string }[] } {
  const v = (k: string, c: Condition) => t[k]?.[c]?.value ?? null;
  const fmt = (x: number | null) => (x === null ? 'n/a' : x.toFixed(3));
  const beats = (k: string) => {
    const better = METRICS[k].better;
    const e = (c: Condition) => t[k]?.[c];
    const b = v(k, 'B'); const a0 = v(k, 'A0'); const a1 = v(k, 'A1');
    if (b === null || a0 === null || a1 === null) return { pass: null, detail: `B ${fmt(b)}, A0 ${fmt(a0)}, A1 ${fmt(a1)}` };
    const clear = (c: Condition) => {
      const x = e('B'); const y = e(c);
      if (!x || !y || x.lo === null || x.hi === null || y.lo === null || y.hi === null) return false;
      return better === 'lower' ? x.hi < y.lo : x.lo > y.hi;
    };
    const ok = clear('A0') && clear('A1');
    const tie = !ok && (better === 'lower' ? b < a0 && b < a1 : b > a0 && b > a1) ? ' (better, but the intervals overlap: a tie)' : '';
    return { pass: ok, detail: `B ${fmt(b)}, A0 ${fmt(a0)}, A1 ${fmt(a1)}${tie}` };
  };
  const checks = [
    { name: 'PRIMARY: unaided correctness over all skills at +30 days: B above A0 and A1, intervals apart', ...beats('retention30') },
    { name: 'Recovery error (B) < 0.1', pass: v('recoveryError', 'B') === null ? null : (v('recoveryError', 'B') as number) < TARGETS.recoveryError, detail: fmt(v('recoveryError', 'B')) },
    { name: 'Next-answer AUC (B) >= 0.75', pass: v('auc', 'B') === null ? null : (v('auc', 'B') as number) >= TARGETS.auc, detail: fmt(v('auc', 'B')) },
    { name: 'False mastery, lasting status (B) < 5%', pass: (v('falseMasteryStatus', 'B') ?? 0) < TARGETS.falseMastery, detail: fmt(v('falseMasteryStatus', 'B')) },
    { name: 'Turns per newly mastered skill: B below A0 and A1, intervals apart', ...beats('turnsPerMastered') },
    { name: 'Retention +7 days: B above A0 and A1, intervals apart', ...beats('retention7') },
    { name: 'Next-item correctness: B above A0 and A1, intervals apart', ...beats('nextItemCorrect') },
  ];
  return { pass: checks.every((c) => c.pass === true), checks };
}
