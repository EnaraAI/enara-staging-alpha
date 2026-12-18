// Prediction (docs/tutor/PREDICTION_PLAN.md, option (a): aggregate KT directly; switch `prediction`). PURE: no database, no clock,
// no AI. Same inputs (and seed) always give the same numbers, so every formula here is unit-tested (test/prediction.test.ts).
//
// Skill level at date t (plan §1):
//   p_s(t) = l0 + (p - l0) * 2^(-(t - last)/H)                         KT's own forget step (kt/engine.ts forget)
//   range:  p_s(t) ~ Beta(p * m, (1 - p) * m),  m = 2 + min(n, 20)      n = evidence count; 80% range = 10th-90th percentile
// Outcome level (plan §1): M_O = sum_s w_Os * p_s(t), weights normalised to 1; range from the same skill draws.
// Item (plan §2, option a: alpha = 0, beta = 1):
//   theta_i = mean over the item's skills of logit(p_s)
//   q_i     = G_i + (1 - G_i) * sigmoid(beta * theta_i + alpha - b_i),  b_i = 0.75 * (d_i - 3)   (d_i = author difficulty 1-5, default 3)
//   No slip term: with b_i = 0 a skill at P = 0.99 gives q = 0.99, so a strong learner can be predicted at 99 (no ceiling).
// Next assessment (plan §2): M seeded draws; each draw takes one p_s per skill (shared by all its items), then each item's points
//   (Bernoulli for 1 point, Binomial(round(pts), q) scaled to pts otherwise). Prediction = mean percent; 80% range = 10th-90th
//   percentile of the draws.
// Calibration (plan §5): MAE = mean |actual - predicted|, bias = mean (actual - predicted), coverage = share of actuals inside [low, high].

export const PREDICTION_MODEL_VERSION = 'pred-a-v1';
export const DEFAULT_DRAWS = 2000;
export const DEFAULT_TARGET = 90;
/** Evidence count at which a skill's Beta stops getting narrower (plan §1: m = 2 + min(n, 20)). */
export const EVIDENCE_CAP = 20;
const P_MIN = 0.001;
const P_MAX = 0.999;

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const logit = (p: number) => { const x = clamp(p, P_MIN, P_MAX); return Math.log(x / (1 - x)); };
export const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

// ------------------------------------------------------------------------------------------------ random numbers (seeded)

export type Rng = () => number;

/** mulberry32: small, fast, seeded uniform [0, 1). */
export function seededRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A 32-bit seed from a string (FNV-1a), so one learner and assessment always get the same draws. */
export function seedOf(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

function normal(rng: Rng): number {
  let u = 0;
  while (u === 0) u = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

/** Gamma(shape, 1) by Marsaglia-Tsang (shape < 1 boosted). */
export function sampleGamma(shape: number, rng: Rng): number {
  if (shape < 1) return sampleGamma(shape + 1, rng) * Math.pow(rng() || Number.MIN_VALUE, 1 / shape);
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x: number;
    let v: number;
    do { x = normal(rng); v = 1 + c * x; } while (v <= 0);
    v = v * v * v;
    const u = rng();
    if (u < 1 - 0.0331 * x ** 4) return d * v;
    if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

export function sampleBeta(a: number, b: number, rng: Rng): number {
  const x = sampleGamma(a, rng);
  const y = sampleGamma(b, rng);
  return x + y > 0 ? x / (x + y) : 0.5;
}

// ------------------------------------------------------------------------------------------------ Beta quantiles (exact, no draws)

function logGamma(z: number): number {
  // Lanczos approximation (g = 7, n = 9).
  const g = 7;
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  z -= 1;
  let x = c[0];
  for (let i = 1; i < g + 2; i += 1) x += c[i] / (z + i);
  const t = z + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}

function betaContinuedFraction(x: number, a: number, b: number): number {
  const MAXIT = 300;
  const EPS = 3e-14;
  const FPMIN = 1e-300;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= MAXIT; m += 1) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d; h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}

/** Regularised incomplete beta I_x(a, b): the Beta(a, b) CDF at x. */
export function betaCdf(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const lnBt = logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x);
  const bt = Math.exp(lnBt);
  return x < (a + 1) / (a + b + 2) ? (bt * betaContinuedFraction(x, a, b)) / a : 1 - (bt * betaContinuedFraction(1 - x, b, a)) / b;
}

/** The q-quantile of Beta(a, b), by bisection on the CDF. */
export function betaQuantile(q: number, a: number, b: number): number {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 80; i += 1) {
    const mid = (lo + hi) / 2;
    if (betaCdf(mid, a, b) < q) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

// ------------------------------------------------------------------------------------------------ skill level

export type SkillSource = 'kt' | 'mastery' | 'class_mean' | 'prior' | 'item_rate';

/** One skill's level for a learner at a date: the point value and the Beta strength m that carries its uncertainty. */
export interface SkillLevel {
  p: number;
  m: number;
  n: number;
  source: SkillSource;
}

export interface SkillRange extends SkillLevel {
  low: number;
  high: number;
}

/** Beta strength from the evidence count: m = 2 + min(n, 20). */
export const strengthOf = (n: number) => 2 + Math.min(Math.max(0, Math.floor(n || 0)), EVIDENCE_CAP);

/** KT's forget step, decayed to date t (days): p_s(t) = l0 + (p - l0) * 2^(-dt/H). */
export function decayTo(p: number, l0: number, lastAt: Date | number, t: Date | number, halfLifeDays: number): number {
  const dt = (+new Date(t) - +new Date(lastAt)) / 86_400_000;
  if (!(dt > 0) || !(halfLifeDays > 0)) return clamp(p, 0, 1);
  return clamp(l0 + (p - l0) * Math.pow(2, -dt / halfLifeDays), 0, 1);
}

/** The Beta parameters of a skill level (shape kept away from 0 so a draw is always defined). */
export function betaParams(s: Pick<SkillLevel, 'p' | 'm'>): [number, number] {
  const p = clamp(s.p, 0.01, 0.99);
  return [p * s.m, (1 - p) * s.m];
}

/** The 80% range (10th-90th percentile) of a skill level, from the Beta quantiles. */
export function skillRange(s: SkillLevel, coverage = 0.8): SkillRange {
  const [a, b] = betaParams(s);
  const tail = (1 - coverage) / 2;
  return { ...s, low: betaQuantile(tail, a, b), high: betaQuantile(1 - tail, a, b) };
}

/** A level from a knowledge-tracing state row, decayed to date t. */
export function levelFromKt(row: { p_mastery: number; l0: number; half_life: number; last_evidence_at: Date | string; evidence_count: number }, t: Date | number): SkillLevel {
  const n = row.evidence_count || 0;
  return { p: decayTo(row.p_mastery, row.l0, new Date(row.last_evidence_at), t, row.half_life), m: strengthOf(n), n, source: 'kt' };
}

/** No evidence: a stand-in level (the class mean, or the skill's L0) with m = 2, a wide range. */
export const levelNoEvidence = (p: number, source: 'class_mean' | 'prior'): SkillLevel => ({ p: clamp(p, 0, 1), m: 2, n: 0, source });

// ------------------------------------------------------------------------------------------------ items and the score

/** b_i from the author's difficulty (1 easy .. 5 hard): 0.75 * (d - 3); missing = 3 (b = 0). */
export const difficultyB = (d?: number | null) => (typeof d === 'number' && d >= 1 && d <= 5 ? 0.75 * (d - 3) : 0);

/** P(right) for one item: q = G + (1 - G) * sigmoid(beta * theta + alpha - b). */
export function itemQ(theta: number, G: number, b: number, alpha = 0, beta = 1): number {
  const g = clamp(G, 0, 0.99);
  return g + (1 - g) * sigmoid(beta * theta + alpha - b);
}

/** theta for an item: the mean logit of its skills' levels. */
export function thetaOf(ps: number[]): number {
  if (!ps.length) return 0;
  return ps.reduce((a, p) => a + logit(p), 0) / ps.length;
}

/** One scored unit: a question, or one rubric criterion of a question (its own points and skills). */
export interface PredItem {
  key: string;
  questionId: string;
  criterionId?: string;
  pts: number;
  /** Skill ids; empty = no linked skill (uses the learner's item rate, skill id ITEM_RATE). */
  skills: string[];
  G: number;
  b: number;
}

/** The pseudo-skill that stands for "no linked skill": the learner's smoothed right rate on past released items. */
export const ITEM_RATE = '__item_rate__';

/** Smoothed right rate: (right + 1) / (n + 2), as a level with m = 2 + min(n, 20). */
export const itemRateLevel = (right: number, n: number): SkillLevel => ({ p: (right + 1) / (n + 2), m: strengthOf(n), n, source: 'item_rate' });

export interface ScoreRange {
  /** Expected percent at the point levels (no draws): 100 * sum pts * q / sum pts. */
  expected: number;
  /** Mean of the simulated percents: the prediction shown. */
  predicted: number;
  low: number;
  high: number;
  maxPoints: number;
  draws: number;
  /** Share of draws at or above the target (only for the 90/90 count, never shown as the prediction). */
  shareAtTarget: number;
  /** Each item's q at the point levels. */
  itemQ: Record<string, number>;
  /** Per skill: its items' sub-score (percent of their points), point estimate and 80% range. */
  skillScores: { skillId: string; maxPoints: number; predicted: number; low: number; high: number }[];
  /** Points expected to be lost per skill, sum over its items of pts * (1 - q) (split evenly over an item's skills). */
  expectedLost: Record<string, number>;
}

/** The p-th percentile (0-1) of a sorted array, by linear interpolation. */
export function percentile(sorted: ArrayLike<number>, p: number): number {
  const n = sorted.length;
  if (!n) return NaN;
  const idx = clamp(p, 0, 1) * (n - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

const round1 = (x: number) => Math.round(x * 10) / 10;

/** Draws every skill's level M times (one shared draw per skill per sitting). */
export function drawSkills(levels: Map<string, SkillLevel>, M: number, rng: Rng): Map<string, Float64Array> {
  const out = new Map<string, Float64Array>();
  for (const [id, s] of [...levels.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const [a, b] = betaParams(s);
    const arr = new Float64Array(M);
    for (let m = 0; m < M; m += 1) arr[m] = sampleBeta(a, b, rng);
    out.set(id, arr);
  }
  return out;
}

const skillsOfItem = (it: PredItem) => (it.skills.length ? it.skills : [ITEM_RATE]);

/**
 * The next-assessment score and its range (plan §2). levels must hold every skill the items name (and ITEM_RATE when an item has
 * none); a missing skill falls back to a wide prior at 0.5.
 */
export function predictScore(items: PredItem[], levels: Map<string, SkillLevel>, opts: { draws?: number; seed?: number; target?: number; coverage?: number } = {}): ScoreRange {
  const M = Math.max(1, Math.floor(opts.draws ?? DEFAULT_DRAWS));
  const target = opts.target ?? DEFAULT_TARGET;
  const tail = (1 - (opts.coverage ?? 0.8)) / 2;
  const rng = seededRng(opts.seed ?? 1);
  const used = new Map<string, SkillLevel>();
  for (const it of items) for (const s of skillsOfItem(it)) used.set(s, levels.get(s) ?? { p: 0.5, m: 2, n: 0, source: 'prior' });
  const maxPoints = items.reduce((a, it) => a + Math.max(0, it.pts), 0);
  const qPoint: Record<string, number> = {};
  const expectedLost: Record<string, number> = {};
  let expectedPts = 0;
  for (const it of items) {
    const ss = skillsOfItem(it);
    const q = itemQ(thetaOf(ss.map((s) => used.get(s)!.p)), it.G, it.b);
    qPoint[it.key] = q;
    expectedPts += it.pts * q;
    for (const s of ss) expectedLost[s] = (expectedLost[s] ?? 0) + (it.pts * (1 - q)) / ss.length;
  }
  if (!(maxPoints > 0)) {
    return { expected: 0, predicted: 0, low: 0, high: 0, maxPoints: 0, draws: 0, shareAtTarget: 0, itemQ: qPoint, skillScores: [], expectedLost };
  }
  const draws = drawSkills(used, M, rng);
  const skillIds = [...used.keys()].sort();
  const skillMax = new Map(skillIds.map((s) => [s, 0]));
  for (const it of items) for (const s of skillsOfItem(it)) skillMax.set(s, skillMax.get(s)! + it.pts);
  const totals = new Float64Array(M);
  const perSkill = new Map(skillIds.map((s) => [s, new Float64Array(M)]));
  for (let m = 0; m < M; m += 1) {
    let total = 0;
    for (const it of items) {
      const ss = skillsOfItem(it);
      const q = itemQ(thetaOf(ss.map((s) => draws.get(s)![m])), it.G, it.b);
      let got: number;
      if (it.pts <= 1) got = rng() < q ? it.pts : 0;
      else {
        const k = Math.max(1, Math.min(100, Math.round(it.pts)));
        let s = 0;
        for (let j = 0; j < k; j += 1) if (rng() < q) s += 1;
        got = (it.pts * s) / k;
      }
      total += got;
      for (const s of ss) perSkill.get(s)![m] += got;
    }
    totals[m] = (100 * total) / maxPoints;
  }
  const sorted = Float64Array.from(totals).sort();
  const mean = totals.reduce((a, x) => a + x, 0) / M;
  const shareAtTarget = totals.reduce((a, x) => a + (x >= target ? 1 : 0), 0) / M;
  const skillScores = skillIds.map((s) => {
    const max = skillMax.get(s)!;
    const arr = Float64Array.from(perSkill.get(s)!, (x) => (max > 0 ? (100 * x) / max : 0)).sort();
    return { skillId: s, maxPoints: max, predicted: round1(arr.reduce((a, x) => a + x, 0) / M), low: round1(percentile(arr, tail)), high: round1(percentile(arr, 1 - tail)) };
  });
  return {
    expected: round1((100 * expectedPts) / maxPoints),
    predicted: round1(mean),
    low: round1(percentile(sorted, tail)),
    high: round1(percentile(sorted, 1 - tail)),
    maxPoints,
    draws: M,
    shareAtTarget: Math.round(shareAtTarget * 1000) / 1000,
    itemQ: qPoint,
    skillScores,
    expectedLost,
  };
}

// ------------------------------------------------------------------------------------------------ outcomes

/** Weights normalised to sum to 1 (equal weights when none are positive). */
export function normaliseWeights(ws: { skillId: string; weight: number }[]): { skillId: string; weight: number }[] {
  const pos = ws.map((w) => ({ skillId: w.skillId, weight: w.weight > 0 && Number.isFinite(w.weight) ? w.weight : 0 }));
  const sum = pos.reduce((a, w) => a + w.weight, 0);
  if (!(sum > 0)) return ws.map((w) => ({ skillId: w.skillId, weight: ws.length ? 1 / ws.length : 0 }));
  return pos.map((w) => ({ skillId: w.skillId, weight: w.weight / sum }));
}

/** An outcome's level: M_O = sum w * p_s at the point levels; 80% range from the same seeded skill draws. */
export function outcomeLevel(weights: { skillId: string; weight: number }[], levels: Map<string, SkillLevel>, opts: { draws?: number; seed?: number; coverage?: number } = {}): { p: number; low: number; high: number; skills: number } {
  const w = normaliseWeights(weights);
  const M = Math.max(1, Math.floor(opts.draws ?? DEFAULT_DRAWS));
  const tail = (1 - (opts.coverage ?? 0.8)) / 2;
  const lv = new Map(w.map((x) => [x.skillId, levels.get(x.skillId) ?? { p: 0.5, m: 2, n: 0, source: 'prior' as const }]));
  const point = w.reduce((a, x) => a + x.weight * lv.get(x.skillId)!.p, 0);
  const draws = drawSkills(lv, M, seededRng(opts.seed ?? 1));
  const arr = new Float64Array(M);
  for (let m = 0; m < M; m += 1) arr[m] = w.reduce((a, x) => a + x.weight * draws.get(x.skillId)![m], 0);
  arr.sort();
  return { p: point, low: percentile(arr, tail), high: percentile(arr, 1 - tail), skills: w.length };
}

// ------------------------------------------------------------------------------------------------ early warning (plan §6)

export type WarningStatus = 'on_track' | 'heading_below' | 'clearly_below';

/** heading_below: predicted under the target; clearly_below: the top of the 80% range under it. */
export function earlyWarning(r: Pick<ScoreRange, 'predicted' | 'high'>, target = DEFAULT_TARGET): WarningStatus {
  if (r.high < target) return 'clearly_below';
  if (r.predicted < target) return 'heading_below';
  return 'on_track';
}

// ------------------------------------------------------------------------------------------------ calibration (plan §5)

export interface CalibrationPair { predicted: number; low: number; high: number; actual: number }
export interface CalibrationStats { n: number; mae: number | null; bias: number | null; coverage: number | null }

/** MAE, bias (actual - predicted) and 80%-range coverage over predicted/actual pairs (percent points). */
export function calibrationStats(pairs: CalibrationPair[]): CalibrationStats {
  const ok = pairs.filter((x) => [x.predicted, x.low, x.high, x.actual].every((v) => typeof v === 'number' && Number.isFinite(v)));
  if (!ok.length) return { n: 0, mae: null, bias: null, coverage: null };
  const n = ok.length;
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  return {
    n,
    mae: r3(ok.reduce((a, x) => a + Math.abs(x.actual - x.predicted), 0) / n),
    bias: r3(ok.reduce((a, x) => a + (x.actual - x.predicted), 0) / n),
    coverage: r3(ok.reduce((a, x) => a + (x.actual >= x.low && x.actual <= x.high ? 1 : 0), 0) / n),
  };
}
