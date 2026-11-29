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
};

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
export function gate(t: Table): { pass: boolean; checks: { name: string; pass: boolean | null; detail: string }[] } {
  const v = (k: string, c: Condition) => t[k]?.[c]?.value ?? null;
  const fmt = (x: number | null) => (x === null ? 'n/a' : x.toFixed(3));
  const beats = (k: string) => {
    const better = METRICS[k].better;
    const b = v(k, 'B'); const a0 = v(k, 'A0'); const a1 = v(k, 'A1');
    if (b === null || a0 === null || a1 === null) return { pass: null, detail: `B ${fmt(b)}, A0 ${fmt(a0)}, A1 ${fmt(a1)}` };
    const ok = better === 'lower' ? b < a0 && b < a1 : b > a0 && b > a1;
    return { pass: ok, detail: `B ${fmt(b)}, A0 ${fmt(a0)}, A1 ${fmt(a1)}` };
  };
  const checks = [
    { name: 'Recovery error (B) < 0.1', pass: v('recoveryError', 'B') === null ? null : (v('recoveryError', 'B') as number) < TARGETS.recoveryError, detail: fmt(v('recoveryError', 'B')) },
    { name: 'Next-answer AUC (B) >= 0.75', pass: v('auc', 'B') === null ? null : (v('auc', 'B') as number) >= TARGETS.auc, detail: fmt(v('auc', 'B')) },
    { name: 'False mastery (B) < 5%', pass: (v('falseMastery', 'B') ?? 0) < TARGETS.falseMastery, detail: fmt(v('falseMastery', 'B')) },
    { name: 'Turns per newly mastered skill: B < A0 and B < A1', ...beats('turnsPerMastered') },
    { name: 'Retention +7 days: B > A0 and B > A1', ...beats('retention7') },
    { name: 'Retention +30 days: B > A0 and B > A1', ...beats('retention30') },
    { name: 'Next-item correctness: B > A0 and B > A1', ...beats('nextItemCorrect') },
  ];
  return { pass: checks.every((c) => c.pass === true), checks };
}
