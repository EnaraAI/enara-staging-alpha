// 80% score ranges for whole assessments (backend/src/scripts/eediSim.ts and assistSim.ts). FREE, CPU ONLY, no dependencies.
//
// The old range treats a student's answers in one assessment as independent given the per-question probabilities. They are not:
// one student's answers in one sitting move together (current ability, topic, the day), so the score spreads more than a
// Poisson-binomial says and the old range is too narrow on long tests. Two fixes, both fitted on TRAINING students only:
//
//   (b) Shared shift. Every question of an assessment gets the same shift u ~ Normal(0, sigma^2) on the logit scale:
//         P(right | u) = sigmoid(a(sigma) z + u),   z = the model's logit,   a(sigma) = sqrt(1 + pi sigma^2 / 8).
//       a(sigma) keeps the average P(right) over u equal to the model's own P(right) (MacKay's logistic-normal approximation),
//       so the point prediction stays where it was and only the spread grows. sigma comes from a small table by how many
//       earlier answers the student has (less history -> larger sigma, if the data say so), fitted by maximum likelihood of the
//       observed assessment scores: P(k right) = E_u[Poisson-binomial(k; sigmoid(a z + u))], the expectation by 20-point
//       Gauss-Hermite quadrature (exact for the purpose, deterministic: no random draws, so nothing to seed).
//       The range: next to the 10th-90th percentile of the number right under that mixture, the one holding nearest 80% of it
//       (distSummary, rule 'nearest'; whole-number scores make the plain percentile range hold more than 80%).
//   (c) Residual quantiles. Empirical 10th and 90th percentiles of (actual score - median prediction) on held-out training
//       students, per assessment length bucket, added to the median prediction. Simple and calibrated by construction on the
//       training side; it ignores how sure the model is about this student.

// ------------------------------------------------------------------------------------------------ growable float array

export class GrowF32 {
  a = new Float32Array(1 << 16); n = 0;
  push(v: number) { if (this.n === this.a.length) { const b = new Float32Array(this.a.length * 2); b.set(this.a); this.a = b; } this.a[this.n++] = v; }
}

// ------------------------------------------------------------------------------------------------ Gauss-Hermite

/** Nodes and weights for E f(u), u ~ Normal(0, 1): E f(u) ~ sum_h W[h] f(T[h]). (Hermite x, w scaled: T = sqrt(2) x, W = w / sqrt(pi).) */
export function gaussHermiteNormal(n: number): { T: Float64Array; W: Float64Array } {
  const x = new Float64Array(n); const w = new Float64Array(n);
  const m = (n + 1) >> 1; const PIM4 = 0.7511255444649425;
  let z = 0; let pp = 0;
  for (let i = 0; i < m; i += 1) {
    if (i === 0) z = Math.sqrt(2 * n + 1) - 1.85575 * Math.pow(2 * n + 1, -0.16667);
    else if (i === 1) z -= (1.14 * Math.pow(n, 0.426)) / z;
    else if (i === 2) z = 1.86 * z - 0.86 * x[0];
    else if (i === 3) z = 1.91 * z - 0.91 * x[1];
    else z = 2 * z - x[i - 2];
    for (let it = 0; it < 200; it += 1) {
      let p1 = PIM4; let p2 = 0;
      for (let j = 0; j < n; j += 1) { const p3 = p2; p2 = p1; p1 = z * Math.sqrt(2 / (j + 1)) * p2 - Math.sqrt(j / (j + 1)) * p3; }
      pp = Math.sqrt(2 * n) * p2;
      const z1 = z; z = z1 - p1 / pp;
      if (Math.abs(z - z1) <= 3e-14) break;
    }
    x[i] = z; x[n - 1 - i] = -z; w[i] = 2 / (pp * pp); w[n - 1 - i] = w[i];
  }
  const T = new Float64Array(n); const W = new Float64Array(n);
  for (let i = 0; i < n; i += 1) { T[i] = Math.SQRT2 * x[i]; W[i] = w[i] / Math.sqrt(Math.PI); }
  return { T, W };
}

export const GH_POINTS = 20;
export const GH = gaussHermiteNormal(GH_POINTS);

/** Scale on the model's logit that keeps E_u sigmoid(a z + u) ~ sigmoid(z) for u ~ Normal(0, sigma^2). */
export const shiftScale = (sigma: number) => Math.sqrt(1 + (Math.PI * sigma * sigma) / 8);

// ------------------------------------------------------------------------------------------------ distributions

const sig = (v: number) => 1 / (1 + Math.exp(-v));

/** Poisson-binomial DP into d (length n + 1) for P(right) = sigmoid(a z[o + j] + u). */
function pbInto(d: Float64Array, z: ArrayLike<number>, o: number, n: number, a: number, u: number) {
  d.fill(0); d[0] = 1;
  for (let j = 0; j < n; j += 1) {
    const p = sig(a * z[o + j] + u); const q = 1 - p;
    for (let k = j + 1; k >= 1; k -= 1) d[k] = d[k] * q + d[k - 1] * p;
    d[0] *= q;
  }
}

/** Distribution of the number right (length n + 1) under the shared shift with this sigma (sigma 0: independent answers). */
export function shiftDist(z: ArrayLike<number>, o: number, n: number, sigma: number): Float64Array {
  const dist = new Float64Array(n + 1);
  if (sigma <= 0) { pbInto(dist, z, o, n, 1, 0); return dist; }
  const a = shiftScale(sigma); const tmp = new Float64Array(n + 1);
  for (let h = 0; h < GH.T.length; h += 1) {
    pbInto(tmp, z, o, n, a, sigma * GH.T[h]);
    const w = GH.W[h]; for (let k = 0; k <= n; k += 1) dist[k] += w * tmp[k];
  }
  return dist;
}

/**
 * Score (0-100) summary of a distribution of the number right: mean, median (lowest k with CDF >= 0.5), the 80% range and its
 * mass (the share of the distribution inside the range: what the model itself promises).
 * Range rule 'tails' (the old one, as eediSim.ts's range80): lo = lowest k with CDF >= 0.1, hi = lowest k with CDF >= 0.9; with
 * whole numbers right it holds 80% or more (often 85-90% on short tests), so it is wider than it needs to be.
 * Rule 'nearest': of the four ranges with lo in {that lo, lo + 1} and hi in {that hi - 1, hi}, the one whose mass is nearest
 * 0.8 (ties: the wider). Its mass averages about 0.8, so a calibrated model covers about 80%.
 */
export function distSummary(dist: Float64Array, rule: 'tails' | 'nearest' = 'tails'): { mean: number; median: number; lo: number; hi: number; mass: number } {
  const n = dist.length - 1;
  let mean = 0; let c = 0; let lo = 0; let hi = n; let med = n;
  let loSet = false; let medSet = false; let hiSet = false;
  for (let k = 0; k <= n; k += 1) {
    mean += k * dist[k]; c += dist[k];
    if (!loSet && c >= 0.1 - 1e-12) { lo = k; loSet = true; }
    if (!medSet && c >= 0.5 - 1e-12) { med = k; medSet = true; }
    if (!hiSet && c >= 0.9 - 1e-12) { hi = k; hiSet = true; }
  }
  const massOf = (a: number, b: number) => { let m = 0; for (let k = a; k <= b; k += 1) m += dist[k]; return m; };
  let mass = massOf(lo, hi);
  if (rule === 'nearest') {
    let best = { lo, hi, mass };
    for (const a of [lo, lo + 1]) for (const b of [hi - 1, hi]) {
      if (a > b) continue;
      const m = massOf(a, b); const d = Math.abs(m - 0.8) - Math.abs(best.mass - 0.8);
      if (d < -1e-12 || (Math.abs(d) <= 1e-12 && m > best.mass)) best = { lo: a, hi: b, mass: m };
    }
    lo = best.lo; hi = best.hi; mass = best.mass;
  }
  const s = (k: number) => (100 * k) / Math.max(1, n);
  return { mean: s(mean), median: s(med), lo: s(lo), hi: s(hi), mass };
}

// ------------------------------------------------------------------------------------------------ assessments for fitting

/** History buckets: the student's earlier answers before the assessment. */
export const HIST_EDGES = [20, 100, 400];
export const histBucket = (n: number) => { let b = 0; while (b < HIST_EDGES.length && n >= HIST_EDGES[b]) b += 1; return b; };
export const histLabel = (b: number) => (b === 0 ? `0-${HIST_EDGES[0] - 1}` : b === HIST_EDGES.length ? `${HIST_EDGES[b - 1]}+` : `${HIST_EDGES[b - 1]}-${HIST_EDGES[b] - 1}`);

/** Assessments of held-out training students: per model the per-question logits, plus length, number right, history, tag. */
export class AssessStore {
  z: Record<string, GrowF32>;
  off: number[] = []; len: number[] = []; right: number[] = []; hist: number[] = []; tag: number[] = [];
  constructor(readonly models: string[]) { this.z = Object.fromEntries(models.map((m) => [m, new GrowF32()])); }
  get size() { return this.len.length; }
  /** ps: per model the per-question P(right); stored as logits (clipped to [1e-4, 1 - 1e-4]). */
  add(hist: number, right: number, ps: Record<string, ArrayLike<number>>, tag = 0) {
    const n = ps[this.models[0]].length;
    this.off.push(this.z[this.models[0]].n); this.len.push(n); this.right.push(right); this.hist.push(hist); this.tag.push(tag);
    for (const m of this.models) { const g = this.z[m]; const p = ps[m]; for (let j = 0; j < n; j += 1) { const q = Math.min(1 - 1e-4, Math.max(1e-4, p[j])); g.push(Math.log(q / (1 - q))); } }
  }
}

/** Log-likelihood of the observed numbers right of assessments idx under the shared shift. */
export function shiftLogLik(st: AssessStore, model: string, idx: number[], sigma: number): number {
  const z = st.z[model].a; let ll = 0;
  const a = shiftScale(sigma); const H = sigma > 0 ? GH.T.length : 1;
  let tmp = new Float64Array(64);
  for (const i of idx) {
    const n = st.len[i]; const o = st.off[i]; const k = st.right[i];
    if (tmp.length < n + 1) tmp = new Float64Array(n + 1);
    const d = tmp.subarray(0, n + 1);
    let p = 0;
    for (let h = 0; h < H; h += 1) { pbInto(d, z, o, n, sigma > 0 ? a : 1, sigma > 0 ? sigma * GH.T[h] : 0); p += (sigma > 0 ? GH.W[h] : 1) * d[k]; }
    ll += Math.log(Math.max(1e-300, p));
  }
  return ll;
}

/** Maximum-likelihood sigma in [0, 3]: coarse grid (step 0.2), then golden-section search within one grid step of the best point. */
export function fitSigma(st: AssessStore, model: string, idx: number[]): { sigma: number; logLik: number; logLikAtZero: number; evals: number } {
  if (!idx.length) return { sigma: 0, logLik: 0, logLikAtZero: 0, evals: 0 };
  const f = (s: number) => shiftLogLik(st, model, idx, s);
  let evals = 0; let best = 0; let bestLl = -Infinity; let ll0 = 0;
  for (let k = 0; k <= 15; k += 1) { const s = k / 5; const v = f(s); evals += 1; if (k === 0) ll0 = v; if (v > bestLl) { bestLl = v; best = s; } }
  let lo = Math.max(0, best - 0.2); let hi = Math.min(3, best + 0.2);
  const g = (Math.sqrt(5) - 1) / 2;
  let x1 = hi - g * (hi - lo); let x2 = lo + g * (hi - lo); let f1 = f(x1); let f2 = f(x2); evals += 2;
  for (let it = 0; it < 16; it += 1) {
    if (f1 >= f2) { hi = x2; x2 = x1; f2 = f1; x1 = hi - g * (hi - lo); f1 = f(x1); } else { lo = x1; x1 = x2; f1 = f2; x2 = lo + g * (hi - lo); f2 = f(x2); }
    evals += 1;
  }
  const cand = f1 >= f2 ? { s: x1, v: f1 } : { s: x2, v: f2 };
  if (cand.v > bestLl) { best = cand.s; bestLl = cand.v; }
  return { sigma: Math.round(best * 1000) / 1000, logLik: bestLl, logLikAtZero: ll0, evals };
}

export interface SigmaTable {
  model: string; kind: string; assessments: number; seconds: number;
  pooled: { sigma: number; logLikGainPerAssessment: number };
  buckets: { bucket: number; history: string; assessments: number; sigma: number; fromPooled: boolean; logLikGainPerAssessment: number | null }[];
}

/**
 * sigma by history bucket for one model and one kind of assessment (idx: which stored assessments). A bucket with fewer than
 * minCount assessments uses the pooled sigma.
 */
export function fitSigmaTable(st: AssessStore, model: string, kind: string, idx: number[], minCount = 300): SigmaTable {
  const t0 = Date.now();
  const pooled = fitSigma(st, model, idx);
  const buckets = Array.from({ length: HIST_EDGES.length + 1 }, (_, b) => {
    const sub = idx.filter((i) => histBucket(st.hist[i]) === b);
    if (sub.length < minCount) return { bucket: b, history: histLabel(b), assessments: sub.length, sigma: pooled.sigma, fromPooled: true, logLikGainPerAssessment: null };
    const r = fitSigma(st, model, sub);
    return { bucket: b, history: histLabel(b), assessments: sub.length, sigma: r.sigma, fromPooled: false, logLikGainPerAssessment: (r.logLik - r.logLikAtZero) / sub.length };
  });
  return { model, kind, assessments: idx.length, seconds: Math.round((Date.now() - t0) / 100) / 10, pooled: { sigma: pooled.sigma, logLikGainPerAssessment: idx.length ? (pooled.logLik - pooled.logLikAtZero) / idx.length : 0 }, buckets };
}

export const sigmaOf = (t: SigmaTable | null | undefined, hist: number) => (t ? t.buckets[histBucket(hist)].sigma : 0);

/** Every assessment with length >= 15 plus a systematic sample of the shorter ones, at most cap in all (keeps fits fast). */
export function sampleForFit(st: AssessStore, idx: number[], cap: number): number[] {
  if (idx.length <= cap) return idx;
  const long = idx.filter((i) => st.len[i] >= 15); const short = idx.filter((i) => st.len[i] < 15);
  const room = Math.max(0, cap - long.length); const step = short.length / Math.max(1, room);
  const pick: number[] = []; for (let k = 0; k < room && Math.floor(k * step) < short.length; k += 1) pick.push(short[Math.floor(k * step)]);
  return [...long, ...pick];
}

// ------------------------------------------------------------------------------------------------ residual quantiles

/**
 * 80% residual range (actual - median prediction, points) from held-out residuals: start from the empirical 10th and 90th
 * percentiles (conformal-style order statistics); residuals are whole-score steps with many ties, so that range often holds
 * more than 80%; of it and the ranges one distinct value narrower on either side, keep the one whose share of the held-out
 * residuals is nearest 0.8 (ties: the wider). coverage = that share.
 */
export function residualQuantiles(res: number[]): { lo: number; hi: number; count: number; heldOutCoverage: number } {
  const m = res.length; if (!m) return { lo: 0, hi: 0, count: 0, heldOutCoverage: 0 };
  const s = Float64Array.from(res).sort();
  const loI = Math.max(0, Math.floor(0.1 * (m + 1)) - 1); const hiI = Math.min(m - 1, Math.ceil(0.9 * (m + 1)) - 1);
  const share = (a: number, b: number) => { let c = 0; for (let i = 0; i < m; i += 1) if (s[i] >= a - 1e-9 && s[i] <= b + 1e-9) c += 1; return c / m; };
  let up = loI; while (up < m && s[up] <= s[loI] + 1e-9) up += 1;
  let dn = hiI; while (dn >= 0 && s[dn] >= s[hiI] - 1e-9) dn -= 1;
  let best = { lo: s[loI], hi: s[hiI], c: share(s[loI], s[hiI]) };
  for (const a of [s[loI], up < m ? s[up] : s[loI]]) for (const b of [dn >= 0 ? s[dn] : s[hiI], s[hiI]]) {
    if (a > b) continue;
    const c = share(a, b); const d = Math.abs(c - 0.8) - Math.abs(best.c - 0.8);
    if (d < -1e-12 || (Math.abs(d) <= 1e-12 && b - a > best.hi - best.lo)) best = { lo: a, hi: b, c };
  }
  return { lo: best.lo, hi: best.hi, count: m, heldOutCoverage: best.c };
}

/** Median (independent answers) of a stored assessment's score for a model. */
export function storedMedian(st: AssessStore, model: string, i: number): number {
  return distSummary(shiftDist(st.z[model].a, st.off[i], st.len[i], 0)).median;
}

// ------------------------------------------------------------------------------------------------ evaluation records

/** Per test assessment: length, floor, actual, and per variant (a point and maybe a range) its error and range hit. */
export class RangeRec {
  len: number[] = []; floor: number[] = []; actual: number[] = [];
  v: Record<string, { err: number[]; cov: number[]; width: number[]; mass: number[] }> = {};
  add(len: number, floor: number, actual: number, entries: Record<string, { point: number; range?: [number, number]; mass?: number }>) {
    const i = this.len.length;
    this.len.push(len); this.floor.push(floor); this.actual.push(actual);
    for (const [k, e] of Object.entries(entries)) {
      const r = (this.v[k] ??= { err: [], cov: [], width: [], mass: [] });
      while (r.err.length < i) { r.err.push(NaN); r.cov.push(NaN); r.width.push(NaN); r.mass.push(NaN); }
      r.err.push(e.point - actual);
      r.cov.push(e.range ? (actual >= e.range[0] - 1e-9 && actual <= e.range[1] + 1e-9 ? 1 : 0) : NaN);
      r.width.push(e.range ? e.range[1] - e.range[0] : NaN);
      r.mass.push(e.mass ?? NaN);
    }
  }
  summary(idx?: number[]) {
    const all = idx ?? this.len.map((_, i) => i);
    const mean = (a: number[], f: (v: number) => number = (v) => v) => { let s = 0; let n = 0; for (const i of all) { const v = a[i]; if (v !== undefined && Number.isFinite(v)) { s += f(v); n += 1; } } return n ? s / n : null; };
    const floor = mean(this.floor);
    return {
      count: all.length, meanLength: mean(this.len), floorPct: floor, meanActualPct: mean(this.actual),
      variants: Object.fromEntries(Object.entries(this.v).map(([k, r]) => {
        const mae = mean(r.err, Math.abs);
        return [k, { maePct: mae, aboveFloorPct: mae === null || floor === null ? null : mae - floor, meanErrorPct: mean(r.err), coverage80: mean(r.cov), meanWidthPct: mean(r.width), promised80: mean(r.mass) }];
      })),
    };
  }
}

export const clip100 = (r: [number, number]): [number, number] => [Math.max(0, Math.min(100, r[0])), Math.max(0, Math.min(100, r[1]))];
