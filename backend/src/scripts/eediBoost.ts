// Improvements to the offline prediction check (backend/src/scripts/eediSim.ts and assistSim.ts; report section
// "Improvements"). FREE, CPU ONLY, no dependencies, deterministic (seeded). Everything here is fitted on TRAINING students only.
//
//   - fitEasiness: ability-adjusted question easiness (a Rasch/IRT-style difficulty) from training students: alternating Newton
//     steps for student ability theta_u and question easiness b_q in P(right) = sigmoid(c + theta_u + b_q), c = logit(prior).
//     The last step starts again from b = 0 (one Newton step with the fitted abilities) and keeps its sums, so a training
//     student's own answers come out of b_q exactly (leave-student-out), as the plain question accuracy does. (Continuing from the
//     earlier b instead would keep the student's own answer inside it: a leak where questions have few answers.) A single step
//     from 0 shrinks large |b| a little; the trees only need its order, and the online ratings adapt to its scale.
//   - Online ratings (Elo-style, used by FeatState in eediSim.ts and AState in assistSim.ts): ability overall, per top-level
//     topic and per skill, updated after each earlier answer by K(n) (y - P), P = sigmoid(c + b_q + sum of ratings).
//   - tuneGbdt: a small search over boosted-tree settings on a sample of training rows, judged on held-out training students.
//   - fitDirect: a direct assessment-score model (boosted trees for the median and the 10th/90th percentile of the score in
//     points), 80% range by split conformal (CQR) on held-out training students, per group (e.g. test length), with the
//     conformal step chosen so the calibration coverage is nearest 80% (scores are whole steps, so ties are common).

import { fitGbdt, gbdtRaw, type Gbdt, type GbdtOpts } from './eediGbdt';

const sig = (v: number) => 1 / (1 + Math.exp(-v));
const lg = (p: number) => { const q = Math.min(1 - 1e-4, Math.max(1e-4, p)); return Math.log(q / (1 - q)); };

// ------------------------------------------------------------------------------------------------ question easiness (IRT-style)

export interface Easiness {
  c: number; lambda: number;
  /** Easiness on the logit scale with every training answer (test students use this). Indexed by question id. */
  b: Float64Array;
  /** The last Newton step's start (all 0) and sums, for leave-student-out: b_q(-u) = bPrev_q + (num_q - own num) / (den_q - own den + lambda). */
  bPrev: Float64Array; num: Float64Array; den: Float64Array;
  /** Ability of each training group (student) at the last step. */
  theta: Float64Array;
  rounds: number; seconds: number;
}

/**
 * groups: each training student's row indices (any order). Q: question id per row (0 <= id < nQ), Y: 0/1.
 * Rounds: b-step, theta-step, ..., then the last b-step from b = 0 (it keeps its sums).
 */
export function fitEasiness(nQ: number, groups: ArrayLike<number>[], Q: ArrayLike<number>, Y: ArrayLike<number>, g0: number, rounds = 3, lambda = 5): Easiness {
  const t0 = Date.now();
  const c = lg(g0);
  const theta = new Float64Array(groups.length);
  groups.forEach((rs, u) => { let r = 0; for (let k = 0; k < rs.length; k += 1) r += Y[rs[k]]; theta[u] = lg((r + 2 * g0) / (rs.length + 2)) - c; });
  const b = new Float64Array(nQ); const bPrev = new Float64Array(nQ); const num = new Float64Array(nQ); const den = new Float64Array(nQ);
  for (let it = 0; it < rounds; it += 1) {
    num.fill(0); den.fill(0);
    if (it === rounds - 1) b.fill(0);
    groups.forEach((rs, u) => { for (let k = 0; k < rs.length; k += 1) { const i = rs[k]; const q = Q[i]; const p = sig(c + theta[u] + b[q]); num[q] += Y[i] - p; den[q] += p * (1 - p); } });
    bPrev.set(b);
    for (let q = 0; q < nQ; q += 1) b[q] = bPrev[q] + num[q] / (den[q] + lambda);
    if (it === rounds - 1) break;
    groups.forEach((rs, u) => { let nu = 0; let de = 0; for (let k = 0; k < rs.length; k += 1) { const i = rs[k]; const p = sig(c + theta[u] + b[Q[i]]); nu += Y[i] - p; de += p * (1 - p); } theta[u] += nu / (de + 2); });
  }
  return { c, lambda, b, bPrev, num, den, theta, rounds, seconds: Math.round((Date.now() - t0) / 100) / 10 };
}

/** A training student's own last-step sums per question (for leave-student-out easiness). */
export function ownEasinessSums(ez: Easiness, u: number, rows: ArrayLike<number>, Q: ArrayLike<number>, Y: ArrayLike<number>): Map<number, [number, number]> {
  const m = new Map<number, [number, number]>();
  for (let k = 0; k < rows.length; k += 1) {
    const i = rows[k]; const q = Q[i]; const p = sig(ez.c + ez.theta[u] + ez.bPrev[q]);
    const a = m.get(q); if (a) { a[0] += Y[i] - p; a[1] += p * (1 - p); } else m.set(q, [Y[i] - p, p * (1 - p)]);
  }
  return m;
}

export function easinessOf(ez: Easiness, q: number, own: Map<number, [number, number]> | null | undefined): number {
  if (q < 0 || q >= ez.b.length) return 0;
  const o = own?.get(q);
  if (!o) return ez.b[q];
  return ez.bPrev[q] + (ez.num[q] - o[0]) / Math.max(1e-9, ez.den[q] - o[1] + ez.lambda);
}

// ------------------------------------------------------------------------------------------------ online ratings

/** K(n) = k0 / (1 + n / n0), at least kMin: big steps while little is known, small ones later. */
export const RATING_K = { overall: { k0: 0.6, n0: 20, kMin: 0.05 }, topic: { k0: 0.5, n0: 20, kMin: 0.05 }, skill: { k0: 0.4, n0: 10, kMin: 0.08 } };
export const kOf = (s: { k0: number; n0: number; kMin: number }, n: number) => Math.max(s.kMin, s.k0 / (1 + n / s.n0));
/** Half-lives of the decayed accuracies (answers or days). */
export const DECAY = { fastAnswers: 10, slowAnswers: 50, fastDays: 3, slowDays: 30, topicAnswers: 20, residualAnswers: 30 };
export const decayFactor = (halfLife: number) => Math.pow(2, -1 / halfLife);
export { sig as sigmoidB, lg as logitB };

// ------------------------------------------------------------------------------------------------ tuning

export interface TuneConfig { name: string; maxDepth: number; learningRate: number; minLeaf: number; lambda: number; bagging: number }
export interface TuneResult extends TuneConfig { features: string; validLoss: number; trees: number; seconds: number }

/** Fits each config on (X, y) with early stopping on valid, returns them sorted by validation loss. */
export function tuneGbdt(
  data: { X: Float32Array; y: Float32Array; n: number }, valid: { X: Float32Array; y: Float32Array; n: number }, F: number, stride: number,
  configs: TuneConfig[], base: Omit<GbdtOpts, 'maxDepth' | 'learningRate' | 'minLeaf' | 'lambda' | 'bagging'>, featuresLabel: string, log: (m: string) => void,
): TuneResult[] {
  const out: TuneResult[] = [];
  for (const c of configs) {
    const m = fitGbdt(data.X, data.y, data.n, F, valid, { ...base, maxDepth: c.maxDepth, learningRate: c.learningRate, minLeaf: c.minLeaf, lambda: c.lambda, bagging: c.bagging, stride }, () => {});
    const r = { ...c, features: featuresLabel, validLoss: m.validLoss[m.bestRound - 1] ?? Infinity, trees: m.bestRound, seconds: m.seconds };
    log(`tune ${featuresLabel} ${c.name}: valid log-loss ${r.validLoss.toFixed(5)}, ${r.trees} trees, ${r.seconds}s`);
    out.push(r);
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ direct assessment-score model

export interface DirectModel {
  med: Gbdt; lo: Gbdt; hi: Gbdt; F: number;
  /** Conformal step (points) per group, and pooled. */
  cqr: Map<number, number>; cqrPooled: number;
  info: { fitRows: number; earlyStopRows: number; calibrationRows: number; trees: { median: number; p10: number; p90: number }; cqrByGroup: Record<string, number>; cqrPooled: number; calibrationCoverage: Record<string, number>; seconds: number; gainShare: { feature: string; share: number }[] };
}

/**
 * Nearest-80% conformal step: E_i = max(lo_i - y_i, y_i - hi_i); coverage(c) = share of E_i <= c. Starts from the
 * conformal order statistic and also tries the next distinct value below it; keeps the one whose coverage is nearest 0.8.
 */
export function conformalStep(E: number[]): { step: number; coverage: number } {
  if (!E.length) return { step: 0, coverage: 0 };
  const s = [...E].sort((a, b) => a - b); const m = s.length;
  const cov = (c: number) => { let k = 0; while (k < m && s[k] <= c + 1e-9) k += 1; return k / m; };
  const i0 = Math.min(m - 1, Math.max(0, Math.ceil((m + 1) * 0.8) - 1));
  const cands = [s[i0]]; let j = i0; while (j > 0 && s[j] >= s[i0] - 1e-9) j -= 1; if (s[j] < s[i0] - 1e-9) cands.push(s[j]);
  let best = { step: cands[0], coverage: cov(cands[0]) };
  for (const c of cands.slice(1)) { const v = cov(c); if (Math.abs(v - 0.8) < Math.abs(best.coverage - 0.8) - 1e-12) best = { step: c, coverage: v }; }
  return best;
}

/**
 * X: n x F rows, y: score in points, part[i]: 0 fit, 1 early stopping, 2 calibration (split by student before the call),
 * group[i]: conformal group (groups with fewer than minGroup calibration rows use the pooled step).
 */
export function fitDirect(X: Float32Array, y: Float32Array, n: number, F: number, part: Uint8Array, group: Int32Array, names: readonly string[], o: { seed: number; maxDepth?: number; minLeaf?: number; learningRate?: number; rounds?: number; minGroup?: number; maxSeconds?: number; maxFitRows?: number }, log: (m: string) => void): DirectModel {
  const t0 = Date.now();
  let nFit = 0; for (let i = 0; i < n; i += 1) if (part[i] === 0) nFit += 1;
  // Fit rows above maxFitRows: an even systematic sample of them (keeps the run time bounded).
  const keepEvery = o.maxFitRows && nFit > o.maxFitRows ? nFit / o.maxFitRows : 1; let fitSeen = 0; let nextKeep = 0;
  const sel = (k: number) => { const idx: number[] = []; for (let i = 0; i < n; i += 1) { if (part[i] !== k) continue; if (k === 0 && keepEvery > 1) { if (fitSeen++ < nextKeep) continue; nextKeep += keepEvery; } idx.push(i); } const Xs = new Float32Array(idx.length * F); const ys = new Float32Array(idx.length); idx.forEach((i, r) => { Xs.set(X.subarray(i * F, i * F + F), r * F); ys[r] = y[i]; }); return { X: Xs, y: ys, n: idx.length, idx }; };
  const A = sel(0); const V = sel(1); const C = sel(2);
  const opts = (alpha: number): GbdtOpts => ({ loss: { kind: 'quantile', alpha }, rounds: o.rounds ?? 1000, learningRate: o.learningRate ?? 0.05, maxDepth: o.maxDepth ?? 5, minLeaf: o.minLeaf ?? 100, lambda: 1, maxBins: 64, bagging: 0.8, patience: 40, seed: o.seed + Math.round(alpha * 100), maxSeconds: o.maxSeconds });
  const med = fitGbdt(A.X, A.y, A.n, F, V, opts(0.5), log);
  const lo = fitGbdt(A.X, A.y, A.n, F, V, opts(0.1), log);
  const hi = fitGbdt(A.X, A.y, A.n, F, V, opts(0.9), log);
  const byG = new Map<number, number[]>(); const all: number[] = [];
  for (let r = 0; r < C.n; r += 1) {
    const e = Math.max(gbdtRaw(lo, C.X, r * F) - C.y[r], C.y[r] - gbdtRaw(hi, C.X, r * F));
    all.push(e); const g = group[C.idx[r]]; const l = byG.get(g); if (l) l.push(e); else byG.set(g, [e]);
  }
  const pooled = conformalStep(all);
  const cqr = new Map<number, number>(); const cqrByGroup: Record<string, number> = {}; const calibrationCoverage: Record<string, number> = { pooled: pooled.coverage };
  for (const [g, es] of byG) { if (es.length < (o.minGroup ?? 200)) continue; const c = conformalStep(es); cqr.set(g, c.step); cqrByGroup[String(g)] = c.step; calibrationCoverage[String(g)] = c.coverage; }
  const tot = med.gainByFeature.reduce((a, b) => a + b, 0) || 1;
  const info = {
    fitRows: A.n, earlyStopRows: V.n, calibrationRows: C.n, trees: { median: med.bestRound, p10: lo.bestRound, p90: hi.bestRound }, cqrByGroup, cqrPooled: pooled.step, calibrationCoverage,
    seconds: Math.round((Date.now() - t0) / 1000), gainShare: med.gainByFeature.map((g, i) => ({ feature: names[i], share: g / tot })).sort((a, b) => b.share - a.share).slice(0, 8),
  };
  log(`direct model: ${A.n} fit / ${V.n} early-stop / ${C.n} calibration rows; trees ${med.bestRound}/${lo.bestRound}/${hi.bestRound}; conformal step pooled ${pooled.step.toFixed(2)} (calibration coverage ${(100 * pooled.coverage).toFixed(1)}%) ${Object.entries(cqrByGroup).map(([g, v]) => `group ${g} ${v.toFixed(2)}`).join(', ')} (${info.seconds}s)`);
  return { med, lo, hi, F, cqr, cqrPooled: pooled.step, info };
}

export function directPredict(m: DirectModel, x: Float32Array, o: number, group: number): { point: number; range: [number, number] } {
  const point = Math.min(100, Math.max(0, gbdtRaw(m.med, x, o)));
  const c = m.cqr.get(group) ?? m.cqrPooled;
  let lo = gbdtRaw(m.lo, x, o) - c; let hi = gbdtRaw(m.hi, x, o) + c;
  if (hi < lo) { const mid = (lo + hi) / 2; lo = mid; hi = mid; }
  return { point, range: [Math.max(0, Math.min(100, lo)), Math.max(0, Math.min(100, hi))] };
}
