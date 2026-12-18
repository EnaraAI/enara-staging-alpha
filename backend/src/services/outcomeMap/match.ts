// Outcome map (docs/tutor/OUTCOME_MAP_PLAN.md): the embedding match. Pure: cosine similarity, the thresholds and the decision
// "clear (apply), unclear (AI may decide) or no close outcome". Unit-tested in test/outcomeMap.test.ts.
//
// Thresholds are INITIAL values, deliberately conservative, and tunable through env without a deploy of code. multilingual-e5-small
// compresses cosines into a narrow band (related Arabic sentences usually score about 0.80-0.92), so the run's score distribution
// (returned by every run, dry runs included) is how they are tuned on real objectives.
//   OUTCOME_MAP_HI       top-1 cosine at or above which a match can be applied without AI            (default 0.88)
//   OUTCOME_MAP_MARGIN   top-1 minus top-2 needed for a single clear outcome                          (default 0.03)
//   OUTCOME_MAP_TWO_GAP  both top-2 at or above HI and at most this far apart: two outcomes, weight 0.5 (default 0.01)
//   OUTCOME_MAP_LO       below this top-1 cosine there is no close outcome: nothing applied, nothing sent to AI (default 0.78)

export interface Thresholds { hi: number; margin: number; twoGap: number; lo: number }
export const DEFAULT_THRESHOLDS: Thresholds = { hi: 0.88, margin: 0.03, twoGap: 0.01, lo: 0.78 };
/** At most this many outcomes per objective. */
export const MAX_OUTCOMES = 2;
/** Candidates shown to the AI for an unclear objective. */
export const AI_CANDIDATES = 5;

export function thresholds(env: NodeJS.ProcessEnv = process.env): Thresholds {
  const n = (k: string, d: number, min: number, max: number) => { const x = Number(env[k]); return env[k] !== undefined && env[k] !== '' && Number.isFinite(x) && x >= min && x <= max ? x : d; };
  const t = {
    hi: n('OUTCOME_MAP_HI', DEFAULT_THRESHOLDS.hi, 0.5, 0.99),
    margin: n('OUTCOME_MAP_MARGIN', DEFAULT_THRESHOLDS.margin, 0, 0.3),
    twoGap: n('OUTCOME_MAP_TWO_GAP', DEFAULT_THRESHOLDS.twoGap, 0, 0.3),
    lo: n('OUTCOME_MAP_LO', DEFAULT_THRESHOLDS.lo, 0, 0.99),
  };
  // Inconsistent settings fall back to the defaults rather than apply links loosely.
  if (t.lo > t.hi || t.twoGap >= t.margin) return { ...DEFAULT_THRESHOLDS };
  return t;
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let dot = 0; let na = 0; let nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export interface Scored { code: string; score: number }

/** Candidates sorted by score, best first. */
export function rank(objective: ArrayLike<number>, outcomes: { code: string; vector: ArrayLike<number> }[]): Scored[] {
  return outcomes.map((o) => ({ code: o.code, score: cosine(objective, o.vector) })).sort((x, y) => y.score - x.score || x.code.localeCompare(y.code));
}

export type MatchDecision =
  | { kind: 'clear'; codes: string[]; scores: number[] }
  | { kind: 'unclear'; reason: 'below_hi' | 'small_margin' }
  | { kind: 'none'; reason: 'no_close_outcome' | 'no_candidates' };

/** The decision for one objective from its ranked candidates. */
export function decide(ranked: Scored[], t: Thresholds = DEFAULT_THRESHOLDS): MatchDecision {
  if (!ranked.length) return { kind: 'none', reason: 'no_candidates' };
  const [a, b] = ranked;
  if (a.score < t.lo) return { kind: 'none', reason: 'no_close_outcome' };
  if (a.score < t.hi) return { kind: 'unclear', reason: 'below_hi' };
  if (!b) return { kind: 'clear', codes: [a.code], scores: [a.score] };
  if (b.score >= t.hi && a.score - b.score <= t.twoGap) return { kind: 'clear', codes: [a.code, b.code], scores: [a.score, b.score] };
  if (a.score - b.score >= t.margin) return { kind: 'clear', codes: [a.code], scores: [a.score] };
  return { kind: 'unclear', reason: 'small_margin' };
}

/** Equal split of weight over an objective's outcomes. */
export const weights = (n: number): number => (n > 0 ? Math.round((1 / n) * 1000) / 1000 : 0);

/** A short summary of top-1 scores and margins, to tune the thresholds from a run. */
export function distribution(rows: Scored[][]): { n: number; top1: Record<string, number>; margin: Record<string, number>; histogramTop1: Record<string, number> } {
  const q = (xs: number[], p: number) => { if (!xs.length) return NaN; const s = [...xs].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))]; };
  const r3 = (x: number) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null) as number;
  const top1 = rows.filter((r) => r.length).map((r) => r[0].score);
  const margin = rows.filter((r) => r.length > 1).map((r) => r[0].score - r[1].score);
  const hist: Record<string, number> = {};
  for (const s of top1) { const lo = Math.floor(s * 50) / 50; const k = `${lo.toFixed(2)}-${(lo + 0.02).toFixed(2)}`; hist[k] = (hist[k] ?? 0) + 1; }
  const pct = (xs: number[]) => ({ min: r3(q(xs, 0)), p10: r3(q(xs, 0.1)), p25: r3(q(xs, 0.25)), median: r3(q(xs, 0.5)), p75: r3(q(xs, 0.75)), p90: r3(q(xs, 0.9)), max: r3(q(xs, 1)) });
  return { n: top1.length, top1: pct(top1), margin: pct(margin), histogramTop1: Object.fromEntries(Object.entries(hist).sort()) };
}
