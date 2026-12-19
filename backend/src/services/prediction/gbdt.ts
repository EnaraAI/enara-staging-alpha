// Prediction model pred-gbdt-v1 (docs/tutor/PREDICTION_PLAN.md "What is built"): boosted trees for P(answer right), trained offline on
// the Eedi dataset (branch with backend/src/scripts/eediSim.ts trainNewModels / exportLiveModel and eediGbdt.ts) and copied here as
// eedi_gbdt_v1.json. PURE: no database, no clock, no AI. Free CPU only.
//
//   P(right) = sigmoid(base + sum over trees of the leaf reached)
//   each tree: start at node 0; while feat[k] >= 0 go left if x[feat[k]] <= thr[k], else right; add value[k].
//
// The offline trainer kept every feature in a Float32Array, so the trees compared float32 values with float32 thresholds. Each
// feature is rounded to float32 (Math.fround) before the comparison here, so a value that sits on a threshold goes the same way.
//
// Features (15, in this order; recipes copied from the JSON's features[].how and eediSim.ts FeatState.features, frozen at the
// attempt's start, "earlier" = before it; g0 = the JSON's prior accuracy; logit clipped to [1e-4, 1 - 1e-4]; counts as ln(1 + n)):
//    0 logit(P_KT)                 KT's P(right) for the question's skills at the attempt start (ENARA's live KT, see below)
//    1 logit((r + 5 g0)/(n + 5))   the question's right rate over OTHER learners' earlier answers
//    2 ln(1 + n)                   those answers' count
//    3 logit((r + 2 g0)/(n + 2))   the learner's running right rate over all earlier answers (g0 if none)
//    4 ln(1 + n)                   the learner's earlier answers
//    5 logit((r + 2 g0)/(n + 2))   the learner's earlier answers on the question's skill (g0 if none)
//    6 ln(1 + n)                   their count
//    7 logit((r + 2 g0)/(n + 2))   the learner's earlier answers in the question's topic (g0 if none)
//    8 ln(1 + n)                   their count
//    9 (r_m + g0)/(m + 1)          last 5 answers, m = min(5, answers so far); a plain share, not a logit
//   10, 11                         the same with the last 10 and the last 20
//   12 ln(1 + hours)               since the learner's last answer on the skill; -1 if none
//   13 ln(1 + hours)               since the learner's last answer on anything; -1 if none
//   14 streak                      +k after k right in a row, -k after k wrong, clipped to [-20, 20]; 0 before any answer
// ENARA's answers can carry partial credit: an answer counts its share of points (0-1) in every sum, and as right in the streak
// when that share is at least 0.5. A question with several skills counts every earlier answer on any of them (and the latest such
// answer for feature 12); feature 0 is the mean of KT's P(right) over its skills, as the blend does.
// Feature 0 differs from training: the trees saw P_KT from Eedi-fitted KT settings; the live value comes from ENARA's own KT
// settings, which this module never changes. That input stays shifted until ENARA fits its own settings.

import raw from './eedi_gbdt_v1.json';

export const GBDT_MODEL_VERSION = 'pred-gbdt-v1';

/** The feature names in the model's order (must match the JSON's features[].name). */
export const GBDT_FEATURES = [
  'KT fitted P(correct)', 'question accuracy (train)', 'question answers (train)', 'student running accuracy', 'student answers so far',
  'skill accuracy (student)', 'skill answers (student)', 'topic accuracy (student)', 'topic answers (student)', 'last 5 accuracy',
  'last 10 accuracy', 'last 20 accuracy', 'hours since last answer on skill', 'hours since last answer', 'answer streak',
] as const;
export const NF = GBDT_FEATURES.length;

/** The per-assessment shared logit shift u ~ Normal(0, sigma^2) used only when the model file has no rangeShift (the shipped file has
 * the fitted table: docs/tutor/EEDI_SIM_REPORT.md, Range fix). */
export const DEFAULT_RANGE_SHIFT_SIGMA = 0.5;
const SIGMA_MAX = 5;

export interface GbdtTree { feat: number[]; thr: number[]; left: number[]; right: number[]; value: number[] }
/** One row of a rangeShift table: applies when the learner's earlier answers n satisfy minAnswers <= n <= maxAnswers. */
export interface RangeShiftBucket { minAnswers?: number; maxAnswers?: number; sigma: number }
export interface GbdtModel {
  version: string;
  base: number;
  g0: number;
  logitClip: number;
  trees: GbdtTree[];
  /** sigma when the JSON has one (a number), else null (DEFAULT_RANGE_SHIFT_SIGMA is used). */
  rangeSigma: number | null;
  /** Optional sigma by history bucket, first matching row wins. */
  rangeBuckets: RangeShiftBucket[];
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const okSigma = (v: unknown): v is number => finite(v) && v >= 0 && v <= SIGMA_MAX;

/**
 * Reads rangeShift from the model JSON. Accepted shapes: a number (sigma); { sigma } (or { value }); and either of those with a
 * table under byHistory or buckets: [{ minAnswers?, maxAnswers?, sigma }], keyed by the learner's earlier answers. Anything else
 * (or a sigma outside [0, 5]) is ignored, so the default applies.
 */
export function parseRangeShift(rs: unknown): { sigma: number | null; buckets: RangeShiftBucket[] } {
  if (okSigma(rs)) return { sigma: rs, buckets: [] };
  if (!rs || typeof rs !== 'object') return { sigma: null, buckets: [] };
  const o = rs as Record<string, unknown>;
  const sigma = okSigma(o.sigma) ? o.sigma : okSigma(o.value) ? o.value : null;
  // The Eedi export (eediSim.ts fitRanges): historyBuckets [{ earlierAnswersMin, earlierAnswersMax }] with sigma.oneSitting[bucket]
  // (an ENARA assessment is taken in one go) and pooledSigma.oneSitting.
  if (Array.isArray(o.historyBuckets) && o.sigma && typeof o.sigma === 'object' && Array.isArray((o.sigma as Record<string, unknown>).oneSitting)) {
    const sig = (o.sigma as { oneSitting: unknown[] }).oneSitting;
    const out: RangeShiftBucket[] = [];
    (o.historyBuckets as Record<string, unknown>[]).forEach((b, i) => {
      if (!b || typeof b !== 'object' || !okSigma(sig[i])) return;
      out.push({ sigma: sig[i] as number, ...(finite(b.earlierAnswersMin) ? { minAnswers: b.earlierAnswersMin } : {}), ...(finite(b.earlierAnswersMax) ? { maxAnswers: b.earlierAnswersMax } : {}) });
    });
    const pooled = (o.pooledSigma as Record<string, unknown> | undefined)?.oneSitting;
    return { sigma: okSigma(pooled) ? pooled : null, buckets: out };
  }
  const table = Array.isArray(o.byHistory) ? o.byHistory : Array.isArray(o.buckets) ? o.buckets : [];
  const buckets: RangeShiftBucket[] = [];
  for (const b of table as Record<string, unknown>[]) {
    if (!b || typeof b !== 'object' || !okSigma(b.sigma)) continue;
    buckets.push({ sigma: b.sigma, ...(finite(b.minAnswers) ? { minAnswers: b.minAnswers } : {}), ...(finite(b.maxAnswers) ? { maxAnswers: b.maxAnswers } : {}) });
  }
  return { sigma, buckets };
}

/** sigma for a learner with n earlier answers: the first bucket that holds n, else the file's sigma, else the default. */
export function rangeSigmaFor(m: Pick<GbdtModel, 'rangeSigma' | 'rangeBuckets'>, answers: number): number {
  for (const b of m.rangeBuckets) if ((b.minAnswers ?? -Infinity) <= answers && answers <= (b.maxAnswers ?? Infinity)) return b.sigma;
  return m.rangeSigma ?? DEFAULT_RANGE_SHIFT_SIGMA;
}

/** Checks and wraps a model JSON. Throws when the shape is wrong or the features are not the 15 above in order. */
export function loadGbdt(json: unknown, version = GBDT_MODEL_VERSION): GbdtModel {
  const j = json as Record<string, unknown>;
  if (!j || !finite(j.base) || !finite(j.g0) || !Array.isArray(j.trees) || !Array.isArray(j.features)) throw new Error('gbdt: bad model file');
  const names = (j.features as { name?: string }[]).map((f) => f?.name);
  if (names.length !== NF || names.some((n, i) => n !== GBDT_FEATURES[i])) throw new Error('gbdt: features differ from the expected order');
  const trees = (j.trees as GbdtTree[]).map((t, ti) => {
    const n = t?.feat?.length ?? 0;
    if (!n || [t.thr, t.left, t.right, t.value].some((a) => !Array.isArray(a) || a.length !== n)) throw new Error(`gbdt: tree ${ti} malformed`);
    for (let k = 0; k < n; k += 1) {
      if (t.feat[k] >= NF) throw new Error(`gbdt: tree ${ti} uses feature ${t.feat[k]}`);
      if (t.feat[k] >= 0 && !(t.left[k] > k && t.right[k] > k && t.left[k] < n && t.right[k] < n)) throw new Error(`gbdt: tree ${ti} bad child at ${k}`);
    }
    return { feat: t.feat, thr: t.thr, left: t.left, right: t.right, value: t.value };
  });
  const rs = parseRangeShift(j.rangeShift);
  return { version, base: j.base, g0: j.g0, logitClip: finite(j.logitClip) && j.logitClip > 0 && j.logitClip < 0.5 ? j.logitClip : 1e-4, trees, rangeSigma: rs.sigma, rangeBuckets: rs.buckets };
}

let cached: GbdtModel | null | undefined;
/** The shipped model (eedi_gbdt_v1.json), or null when it fails the checks (the blend is used then). */
export function shippedGbdt(): GbdtModel | null {
  if (cached === undefined) { try { cached = loadGbdt(raw); } catch { cached = null; } }
  return cached;
}

/** The raw score (logit): base + the leaf value of every tree. Features are rounded to float32 first, as in training. */
export function gbdtLogit(m: Pick<GbdtModel, 'base' | 'trees'>, x: ArrayLike<number>): number {
  const xf = Array.from({ length: NF }, (_, i) => Math.fround(x[i]));
  let s = m.base;
  for (const t of m.trees) {
    let k = 0;
    while (t.feat[k] >= 0) k = xf[t.feat[k]] <= t.thr[k] ? t.left[k] : t.right[k];
    s += t.value[k];
  }
  return s;
}

export const gbdtProb = (m: Pick<GbdtModel, 'base' | 'trees'>, x: ArrayLike<number>) => 1 / (1 + Math.exp(-gbdtLogit(m, x)));

// ------------------------------------------------------------------------------------------------ features

const l1p = (v: number) => Math.log1p(Math.max(0, v));
const HOUR = 3_600_000;

/** logit with p clipped to [clip, 1 - clip] (the model file's logitClip, 1e-4). */
export const gLogit = (p: number, clip = 1e-4) => { const q = Math.min(1 - clip, Math.max(clip, Number.isFinite(p) ? p : 0.5)); return Math.log(q / (1 - q)); };

/** One earlier answer of the learner: its share of points (0-1), when it was given (ms), its skills and its topics. */
export interface HistAnswer { frac: number; at: number; skills: string[]; topics: string[] }

/** The learner-level features at the attempt start, from the earlier answers (oldest first). */
export interface LearnerSummary {
  seen: number;
  right: number;
  runAcc: number;
  last5: number;
  last10: number;
  last20: number;
  /** ln(1 + hours since the last answer), -1 if none. */
  hoursSinceLast: number;
  streak: number;
  history: HistAnswer[];
}

export function learnerSummary(history: HistAnswer[], t: number, g0: number): LearnerSummary {
  let right = 0;
  let streak = 0;
  for (const a of history) {
    right += a.frac;
    const y = a.frac >= 0.5;
    streak = y ? (streak > 0 ? streak + 1 : 1) : (streak < 0 ? streak - 1 : -1);
  }
  const seen = history.length;
  const recent = (k: number) => { const m = Math.min(k, seen); let r = 0; for (let i = seen - m; i < seen; i += 1) r += history[i].frac; return (r + g0) / (m + 1); };
  const lastAt = seen ? history[seen - 1].at : NaN;
  return {
    seen, right,
    runAcc: seen ? (right + 2 * g0) / (seen + 2) : g0,
    last5: recent(5), last10: recent(10), last20: recent(20),
    hoursSinceLast: Number.isFinite(lastAt) ? l1p((t - lastAt) / HOUR) : -1,
    streak: Math.max(-20, Math.min(20, streak)),
    history,
  };
}

/** What a question brings to its features. */
export interface GbdtItemInput {
  /** KT's P(right) for the item (mean over its skills) at the attempt start. */
  pKt: number;
  /** Other learners' earlier answers on this question (or rubric criterion): right (sum of shares) and count. */
  qRight: number;
  qN: number;
  skills: string[];
  topics: string[];
}

/** The 15 features of one item for one learner at time t (ms). */
export function itemFeatures(s: LearnerSummary, it: GbdtItemInput, t: number, g0: number, clip = 1e-4): number[] {
  const sk = new Set(it.skills);
  const tp = new Set(it.topics);
  let sr = 0; let sn = 0; let sLast = NaN;
  let tr = 0; let tn = 0;
  for (const a of s.history) {
    if (a.skills.some((k) => sk.has(k))) { sr += a.frac; sn += 1; sLast = a.at; }
    if (a.topics.some((k) => tp.has(k))) { tr += a.frac; tn += 1; }
  }
  const sm = (r: number, n: number) => (n ? (r + 2 * g0) / (n + 2) : g0);
  const qn = Math.max(0, it.qN);
  return [
    gLogit(it.pKt, clip),
    gLogit((Math.max(0, it.qRight) + 5 * g0) / (qn + 5), clip),
    l1p(qn),
    gLogit(s.runAcc, clip),
    l1p(s.seen),
    gLogit(sm(sr, sn), clip),
    l1p(sn),
    gLogit(sm(tr, tn), clip),
    l1p(tn),
    s.last5, s.last10, s.last20,
    Number.isFinite(sLast) ? l1p((t - sLast) / HOUR) : -1,
    s.hoursSinceLast,
    s.streak,
  ];
}
