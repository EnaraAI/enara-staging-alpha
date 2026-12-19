// Prediction (docs/tutor/PREDICTION_PLAN.md, option (a): aggregate KT directly; switch `prediction`). PURE: no database, no clock,
// no AI. Same inputs (and seed) always give the same numbers, so every formula here is unit-tested (test/prediction.test.ts).
//
// Skill level at date t (plan §1):
//   p_s(t) = l0 + (p - l0) * 2^(-(t - last)/H)                         KT's own forget step (kt/engine.ts forget)
//   range:  p_s(t) ~ Beta(p * m, (1 - p) * m),  m = 2 + min(n, 20)      n = evidence count; 80% range = 10th-90th percentile
// Outcome level (plan §1): M_O = sum_s w_Os * p_s(t), weights normalised to 1; range from the same skill draws.
// Item: the Eedi blend (docs/tutor/EEDI_SIM_REPORT.md, "KT fitted + difficulty": AUC 0.784 and quiz MAE 21.2 points against the
//   running-accuracy baseline's 0.718 and 22.1), the model the owner's condition was checked on:
//   P_KT_i  = mean over the item's skills of  P(L)(1 - S) + (1 - P(L)) G      (G = the skill's G, else the format's guess; G <= 1 - S)
//   qa_i    = the question's right rate in this school on this assessment's earlier released attempts, (right + 5 g) / (n + 5)
//   run     = the learner's right rate over their earlier answers, (right + 2 g) / (n + 2)     (g = the overall right rate)
//   q_i     = sigmoid(w0 + wKt logit(P_KT_i) + wQ logit(qa_i) + wRun logit(run)),  every p clipped to [0.01, 0.99] before logit
//   An item with no linked skill drops the KT term (wKt = 0, same w0, wQ, wRun). The old author-difficulty term b_i is gone: the
//   question's right rate replaces it.
// Next assessment (plan §2): M seeded draws; each draw takes one p_s per skill (shared by all its items), which feeds every item's
//   KT term, then each item's points (Bernoulli for 1 point, Binomial(round(pts), q) scaled to pts otherwise). Prediction = mean
//   percent; 80% range = 10th-90th percentile of the draws.
// pred-gbdt-v1 (gbdt.ts gives each item's logit z): predictScoreShift draws one shared shift u ~ Normal(0, sigma^2) per draw, added to
//   every item's logit, then each item's points as above. Point = the median of the draws (mean kept).
// Calibration (plan §5): MAE = mean |actual - predicted|, bias = mean (actual - predicted), coverage = share of actuals inside [low, high].

import { KT_DEFAULTS } from '../kt/params';

export const PREDICTION_MODEL_VERSION = 'pred-blend-v2';
export const DEFAULT_DRAWS = 2000;
export const DEFAULT_TARGET = 90;
/** Evidence count at which a skill's Beta stops getting narrower (plan §1: m = 2 + min(n, 20)). */
export const EVIDENCE_CAP = 20;
const P_MIN = 0.001;
const P_MAX = 0.999;

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const logit = (p: number) => { const x = clamp(p, P_MIN, P_MAX); return Math.log(x / (1 - x)); };
export const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

// ------------------------------------------------------------------------------------------------ the Eedi blend

/** The blend's weights, priors and clip. Values from docs/tutor/EEDI_SIM_REPORT.md (logistic regression on 3,000,026 Eedi training
 * answers; question accuracy smoothed with prior weight 5, running accuracy with prior weight 2). Tests may pass their own. */
export interface BlendParams {
  w0: number;
  wKt: number;
  wQ: number;
  wRun: number;
  /** Prior weight of the question's right rate (toward the overall right rate g). */
  qPrior: number;
  /** Prior weight of the learner's running right rate (toward g). */
  runPrior: number;
  pMin: number;
  pMax: number;
}
export const BLEND: Readonly<BlendParams> = Object.freeze({ w0: -0.72, wKt: 0.44, wQ: 0.93, wRun: 0.71, qPrior: 5, runPrior: 2, pMin: 0.01, pMax: 0.99 });
/** The overall right rate g when a school has no released answers yet: Eedi's share right (64%, EEDI_SIM_REPORT.md), so a cold
 * start sits where the blend was fitted. */
export const COLD_GLOBAL_ACCURACY = 0.64;
/** A school's overall right rate is pulled toward COLD_GLOBAL_ACCURACY with this weight (in answers). Not from Eedi: it only steadies
 * a school with a handful of answers. */
export const GLOBAL_PRIOR_WEIGHT = 20;

/** logit after clipping p to [pMin, pMax] (0.01-0.99 for the blend). */
export const clipLogit = (p: number, b: Pick<BlendParams, 'pMin' | 'pMax'> = BLEND) => {
  const x = clamp(Number.isFinite(p) ? p : 0.5, b.pMin, b.pMax);
  return Math.log(x / (1 - x));
};

/** A right rate smoothed toward a prior: (right + weight * prior) / (n + weight). n = 0 gives the prior. */
export const smoothedRate = (right: number, n: number, prior: number, weight: number) => {
  const nn = Math.max(0, n || 0);
  return nn + weight > 0 ? (Math.max(0, right || 0) + weight * prior) / (nn + weight) : prior;
};

/** KT's answer model: P(right) = P(L)(1 - S) + (1 - P(L)) G, with G capped at 1 - S (as ktService does). */
export function ktCorrect(pL: number, G: number, S: number = KT_DEFAULTS.S): number {
  const s = clamp(Number.isFinite(S) ? S : KT_DEFAULTS.S, 0, 0.99);
  const g = Math.min(clamp(Number.isFinite(G) ? G : 0, 0, 0.99), 1 - s);
  const p = clamp(pL, 0, 1);
  return p * (1 - s) + (1 - p) * g;
}

/** The blended P(right): sigmoid(w0 + wKt logit(pKt) + wQ logit(qa) + wRun logit(run)). pKt null (no linked skill) drops that term. */
export function blendP(pKt: number | null, qa: number, run: number, b: BlendParams = BLEND): number {
  const kt = pKt === null ? 0 : b.wKt * clipLogit(pKt, b);
  return sigmoid(b.w0 + kt + b.wQ * clipLogit(qa, b) + b.wRun * clipLogit(run, b));
}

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
  /** The skill's own KT slip (LearningObjective.kt.S, bounded); missing = KT_DEFAULTS.S. */
  S?: number;
  /** The skill's own KT guess, which overrides the item format's guess (as ktService does); missing = the format's. */
  G?: number;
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

/** P_KT for an item: the mean over its skills of KT's answer model at each skill's level p (the point level or one draw). */
export function itemKt(ps: number[], levels: (SkillLevel | undefined)[], formatG: number): number {
  if (!ps.length) return NaN;
  let sum = 0;
  for (let i = 0; i < ps.length; i += 1) sum += ktCorrect(ps[i], levels[i]?.G ?? formatG, levels[i]?.S ?? KT_DEFAULTS.S);
  return sum / ps.length;
}

/** One scored unit: a question, or one rubric criterion of a question (its own points and skills). */
export interface PredItem {
  key: string;
  questionId: string;
  criterionId?: string;
  pts: number;
  /** Skill ids; empty = no linked skill (no KT term; grouped under the pseudo-skill ITEM_RATE). */
  skills: string[];
  /** The item format's guess (KT's guessFor). */
  G: number;
  /** The question's smoothed right rate in this school (qa_i); missing = the overall right rate g given to predictScore. */
  qa?: number;
}

/** The pseudo-skill that stands for "no linked skill", and the key of the learner's running right rate in a levels map. */
export const ITEM_RATE = '__item_rate__';

/** The learner's running right rate, (right + runPrior g) / (n + runPrior), as a level (m = 2 + min(n, 20), for the record only). */
export const runningLevel = (right: number, n: number, g: number = COLD_GLOBAL_ACCURACY, b: Pick<BlendParams, 'runPrior'> = BLEND): SkillLevel =>
  ({ p: smoothedRate(right, n, g, b.runPrior), m: strengthOf(n), n, source: 'item_rate' });

export interface ScoreRange {
  /** Expected percent at the point levels (no draws): 100 * sum pts * q / sum pts. */
  expected: number;
  /** The prediction shown: the mean of the simulated percents (blend), or their median (pred-gbdt-v1). */
  predicted: number;
  /** Mean and median of the simulated percents. */
  mean: number;
  median: number;
  low: number;
  high: number;
  maxPoints: number;
  draws: number;
  /** Share of draws at or above the target (only for the 90/90 count, never shown as the prediction). */
  shareAtTarget: number;
  /** Each item's q at the point levels. */
  itemQ: Record<string, number>;
  /** Each item's P_KT at the point levels (null: no linked skill, no KT term). */
  itemKt: Record<string, number | null>;
  /** The question right rate used for each item, and the learner's running right rate. */
  itemQa: Record<string, number>;
  running: number;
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

const skillsOfItem = (it: Pick<PredItem, 'skills'>) => (it.skills.length ? it.skills : [ITEM_RATE]);

export interface PredictOpts {
  draws?: number;
  seed?: number;
  target?: number;
  coverage?: number;
  /** The overall right rate g: an item's qa when it has none, and the running rate when levels has no ITEM_RATE. */
  globalAcc?: number;
  blend?: BlendParams;
}

/** One item's points in a draw: Bernoulli for 1 point, Binomial(round(pts), q) scaled to pts otherwise. */
function drawPoints(pts: number, q: number, rng: Rng): number {
  if (pts <= 1) return rng() < q ? pts : 0;
  const k = Math.max(1, Math.min(100, Math.round(pts)));
  let s = 0;
  for (let j = 0; j < k; j += 1) if (rng() < q) s += 1;
  return (pts * s) / k;
}

/** The draws' summary: mean, median, the range and the per-skill sub-scores. point picks what `predicted` reports. */
function summariseDraws(items: Pick<PredItem, 'pts' | 'skills'>[], totals: Float64Array, perSkill: Map<string, Float64Array>, target: number, tail: number, point: 'mean' | 'median') {
  const M = totals.length;
  const sorted = Float64Array.from(totals).sort();
  const mean = totals.reduce((a, x) => a + x, 0) / M;
  const median = percentile(sorted, 0.5);
  const skillMax = new Map<string, number>();
  for (const it of items) for (const s of skillsOfItem(it)) skillMax.set(s, (skillMax.get(s) ?? 0) + it.pts);
  const skillScores = [...perSkill.keys()].sort().map((s) => {
    const max = skillMax.get(s) ?? 0;
    const arr = Float64Array.from(perSkill.get(s)!, (x) => (max > 0 ? (100 * x) / max : 0)).sort();
    const pt = point === 'median' ? percentile(arr, 0.5) : arr.reduce((a, x) => a + x, 0) / M;
    return { skillId: s, maxPoints: max, predicted: round1(pt), low: round1(percentile(arr, tail)), high: round1(percentile(arr, 1 - tail)) };
  });
  return {
    predicted: round1(point === 'median' ? median : mean),
    mean: round1(mean),
    median: round1(median),
    low: round1(percentile(sorted, tail)),
    high: round1(percentile(sorted, 1 - tail)),
    shareAtTarget: Math.round((totals.reduce((a, x) => a + (x >= target ? 1 : 0), 0) / M) * 1000) / 1000,
    skillScores,
  };
}

/**
 * The next-assessment score and its range (plan §2, items by the Eedi blend). levels holds the skills the items name (a missing one
 * falls back to a wide prior at 0.5) and, under ITEM_RATE, the learner's running right rate (missing = g). predicted = the mean.
 */
export function predictScore(items: PredItem[], levels: Map<string, SkillLevel>, opts: PredictOpts = {}): ScoreRange {
  const M = Math.max(1, Math.floor(opts.draws ?? DEFAULT_DRAWS));
  const target = opts.target ?? DEFAULT_TARGET;
  const tail = (1 - (opts.coverage ?? 0.8)) / 2;
  const bp = opts.blend ?? BLEND;
  const g = opts.globalAcc ?? COLD_GLOBAL_ACCURACY;
  const running = levels.get(ITEM_RATE)?.p ?? g;
  const rng = seededRng(opts.seed ?? 1);
  // KT skills (drawn); ITEM_RATE only groups the items with no skill and is never drawn.
  const used = new Map<string, SkillLevel>();
  for (const it of items) for (const s of it.skills) used.set(s, levels.get(s) ?? { p: 0.5, m: 2, n: 0, source: 'prior' });
  const maxPoints = items.reduce((a, it) => a + Math.max(0, it.pts), 0);
  const qaOf = (it: PredItem) => (typeof it.qa === 'number' && Number.isFinite(it.qa) ? it.qa : g);
  const qPoint: Record<string, number> = {};
  const ktPoint: Record<string, number | null> = {};
  const qaPoint: Record<string, number> = {};
  const expectedLost: Record<string, number> = {};
  let expectedPts = 0;
  for (const it of items) {
    const ss = skillsOfItem(it);
    const lv = it.skills.map((s) => used.get(s)!);
    const pKt = it.skills.length ? itemKt(lv.map((l) => l.p), lv, it.G) : null;
    const q = blendP(pKt, qaOf(it), running, bp);
    qPoint[it.key] = q;
    ktPoint[it.key] = pKt;
    qaPoint[it.key] = qaOf(it);
    expectedPts += it.pts * q;
    for (const s of ss) expectedLost[s] = (expectedLost[s] ?? 0) + (it.pts * (1 - q)) / ss.length;
  }
  if (!(maxPoints > 0)) {
    return { expected: 0, predicted: 0, mean: 0, median: 0, low: 0, high: 0, maxPoints: 0, draws: 0, shareAtTarget: 0, itemQ: qPoint, itemKt: ktPoint, itemQa: qaPoint, running, skillScores: [], expectedLost };
  }
  const draws = drawSkills(used, M, rng);
  const groupIds = [...new Set(items.flatMap(skillsOfItem))].sort();
  const totals = new Float64Array(M);
  const perSkill = new Map(groupIds.map((s) => [s, new Float64Array(M)]));
  const itemLv = items.map((it) => it.skills.map((s) => used.get(s)!));
  const itemDraws = items.map((it) => it.skills.map((s) => draws.get(s)!));
  for (let m = 0; m < M; m += 1) {
    let total = 0;
    for (let x = 0; x < items.length; x += 1) {
      const it = items[x];
      const pKt = it.skills.length ? itemKt(itemDraws[x].map((d) => d[m]), itemLv[x], it.G) : null;
      const got = drawPoints(it.pts, blendP(pKt, qaOf(it), running, bp), rng);
      total += got;
      for (const s of skillsOfItem(it)) perSkill.get(s)![m] += got;
    }
    totals[m] = (100 * total) / maxPoints;
  }
  return {
    expected: round1((100 * expectedPts) / maxPoints),
    ...summariseDraws(items, totals, perSkill, target, tail, 'mean'),
    maxPoints,
    draws: M,
    itemQ: qPoint,
    itemKt: ktPoint,
    itemQa: qaPoint,
    running,
    expectedLost,
  };
}

/** An item for the shared-shift simulation: its points, skills (for sub-scores) and its logit z (the model's raw score). */
export interface ShiftItem { key: string; pts: number; skills: string[]; z: number }

/**
 * The next-assessment score from per-item logits (model pred-gbdt-v1). Range: each draw adds one shared shift u ~ Normal(0, sigma^2)
 * to every item's logit (the learner's day: every question moves together), then draws each item's points. predicted = the median
 * of the draws (the score point the Eedi check reported); mean kept. Seeded: same inputs and seed, same numbers.
 */
export function predictScoreShift(items: ShiftItem[], sigma: number, opts: Pick<PredictOpts, 'draws' | 'seed' | 'target' | 'coverage'> = {}): Omit<ScoreRange, 'itemKt' | 'itemQa' | 'running'> {
  const M = Math.max(1, Math.floor(opts.draws ?? DEFAULT_DRAWS));
  const target = opts.target ?? DEFAULT_TARGET;
  const tail = (1 - (opts.coverage ?? 0.8)) / 2;
  const sd = Number.isFinite(sigma) && sigma > 0 ? sigma : 0;
  // Logits scaled by sqrt(1 + pi sigma^2 / 8) so the average P(right) over u stays the model's own (as fitted offline, eediSim.ts).
  const scale = Math.sqrt(1 + (Math.PI * sd * sd) / 8);
  const rng = seededRng(opts.seed ?? 1);
  const maxPoints = items.reduce((a, it) => a + Math.max(0, it.pts), 0);
  const itemQ: Record<string, number> = {};
  const expectedLost: Record<string, number> = {};
  let expectedPts = 0;
  for (const it of items) {
    const q = sigmoid(it.z);
    itemQ[it.key] = q;
    expectedPts += it.pts * q;
    const ss = skillsOfItem(it);
    for (const s of ss) expectedLost[s] = (expectedLost[s] ?? 0) + (it.pts * (1 - q)) / ss.length;
  }
  if (!(maxPoints > 0)) return { expected: 0, predicted: 0, mean: 0, median: 0, low: 0, high: 0, maxPoints: 0, draws: 0, shareAtTarget: 0, itemQ, skillScores: [], expectedLost };
  const groupIds = [...new Set(items.flatMap(skillsOfItem))].sort();
  const totals = new Float64Array(M);
  const perSkill = new Map(groupIds.map((s) => [s, new Float64Array(M)]));
  for (let m = 0; m < M; m += 1) {
    const u = sd > 0 ? sd * normal(rng) : 0;
    let total = 0;
    for (const it of items) {
      const got = drawPoints(it.pts, sigmoid(scale * it.z + u), rng);
      total += got;
      for (const s of skillsOfItem(it)) perSkill.get(s)![m] += got;
    }
    totals[m] = (100 * total) / maxPoints;
  }
  return { expected: round1((100 * expectedPts) / maxPoints), ...summariseDraws(items, totals, perSkill, target, tail, 'median'), maxPoints, draws: M, itemQ, expectedLost };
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

/** AUC (rank form, ties counted half) of predictions p against 0/1 outcomes y; null when one class is missing. */
export function auc(p: number[], y: number[]): number | null {
  const idx = p.map((_, i) => i).filter((i) => Number.isFinite(p[i]) && (y[i] === 0 || y[i] === 1)).sort((a, b) => p[a] - p[b]);
  const pos = idx.filter((i) => y[i] === 1).length;
  const neg = idx.length - pos;
  if (!pos || !neg) return null;
  let rankSum = 0;
  for (let i = 0; i < idx.length;) {
    let j = i;
    while (j + 1 < idx.length && p[idx[j + 1]] === p[idx[i]]) j += 1;
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k += 1) if (y[idx[k]] === 1) rankSum += avgRank;
    i = j + 1;
  }
  return Math.round(((rankSum - (pos * (pos + 1)) / 2) / (pos * neg)) * 1000) / 1000;
}
