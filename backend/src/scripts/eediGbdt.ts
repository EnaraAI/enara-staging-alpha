// Small CPU models for the Eedi offline check (backend/src/scripts/eediSim.ts). FREE, CPU ONLY, no dependencies: plain
// TypeScript with typed arrays, deterministic (seeded), single thread.
//   - Gradient-boosted trees (histogram method, depth-limited, level-wise, histogram subtraction, row bagging, early stopping).
//     Losses: logloss (binary, Newton leaves) and quantile (pinball; leaves refit to the residual quantile, as LightGBM does).
//   - Poisson-binomial helpers for quiz scores: exact distribution of the number right by DP, its mean absolute deviation
//     (the noise floor of a perfect predictor), median and spread.

// ------------------------------------------------------------------------------------------------ seeded RNG

/** Mulberry32: small seeded PRNG in [0, 1). */
export function rng32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------------------------------------ Poisson-binomial

/** Distribution of the number right for independent answers with P(right) = ps[i]. dist[k] = P(k right). */
export function poissonBinomial(ps: ArrayLike<number>): Float64Array {
  const n = ps.length;
  const dist = new Float64Array(n + 1);
  dist[0] = 1;
  for (let i = 0; i < n; i += 1) {
    const p = ps[i];
    for (let k = i + 1; k >= 1; k -= 1) dist[k] = dist[k] * (1 - p) + dist[k - 1] * p;
    dist[0] *= 1 - p;
  }
  return dist;
}

/** Quiz score (0-100) statistics of a Poisson-binomial: mean, E|S - mean| (exact), variance, median (lowest k with CDF >= 0.5). */
export function scoreStats(ps: ArrayLike<number>): { mean: number; mad: number; variance: number; median: number; madFromMedian: number } {
  const n = ps.length;
  const dist = poissonBinomial(ps);
  let mean = 0; for (let i = 0; i < n; i += 1) mean += ps[i];
  mean = (100 * mean) / n;
  let mad = 0; let v = 0; let c = 0; let median = 100;
  let medianSet = false;
  for (let k = 0; k <= n; k += 1) {
    const s = (100 * k) / n;
    mad += dist[k] * Math.abs(s - mean);
    v += dist[k] * (s - mean) ** 2;
    c += dist[k];
    if (!medianSet && c >= 0.5 - 1e-12) { median = s; medianSet = true; }
  }
  let madM = 0; for (let k = 0; k <= n; k += 1) madM += dist[k] * Math.abs((100 * k) / n - median);
  return { mean, mad, variance: v, median, madFromMedian: madM };
}

// ------------------------------------------------------------------------------------------------ binning

/** Per-feature cut points (at most maxBins - 1 of them) from quantiles of a seeded row sample. */
export function makeBinEdges(X: Float32Array, n: number, F: number, maxBins: number, seed: number, stride = F): Float32Array[] {
  const sampleN = Math.min(n, 200_000);
  const r = rng32(seed);
  const idx = new Int32Array(sampleN);
  for (let i = 0; i < sampleN; i += 1) idx[i] = sampleN === n ? i : Math.floor(r() * n);
  const edges: Float32Array[] = [];
  const col = new Float32Array(sampleN);
  for (let f = 0; f < F; f += 1) {
    for (let i = 0; i < sampleN; i += 1) col[i] = X[idx[i] * stride + f];
    col.sort();
    const cuts: number[] = [];
    for (let b = 1; b < maxBins; b += 1) {
      const v = col[Math.min(sampleN - 1, Math.floor((b * sampleN) / maxBins))];
      if (!cuts.length || v > cuts[cuts.length - 1]) cuts.push(v);
    }
    // A cut at the column maximum splits nothing off; drop it.
    if (cuts.length && cuts[cuts.length - 1] >= col[sampleN - 1]) cuts.pop();
    edges.push(Float32Array.from(cuts));
  }
  return edges;
}

/** Bin of value x: the first edge index i with x <= edges[i], else edges.length. */
function binOf(e: Float32Array, x: number): number {
  let lo = 0; let hi = e.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (x <= e[mid]) hi = mid; else lo = mid + 1; }
  return lo;
}

export function binMatrix(X: Float32Array, n: number, F: number, edges: Float32Array[], stride = F): Uint8Array {
  const B = new Uint8Array(n * F);
  for (let i = 0; i < n; i += 1) for (let f = 0; f < F; f += 1) B[i * F + f] = binOf(edges[f], X[i * stride + f]);
  return B;
}

// ------------------------------------------------------------------------------------------------ trees

export type Loss = { kind: 'logloss' } | { kind: 'quantile'; alpha: number };

export interface GbdtOpts {
  loss: Loss;
  rounds: number; // upper bound; early stopping on the validation rows
  learningRate: number;
  maxDepth: number;
  minLeaf: number; // minimum rows in a leaf
  lambda: number; // L2 on leaf values
  maxBins: number; // <= 256
  bagging: number; // share of training rows per tree
  patience: number; // early stopping rounds
  seed: number;
  /** Row width of X and valid.X when it is wider than F (the model uses the first F columns of each row). Default F. */
  stride?: number;
  /** Stop adding trees after this many seconds (keeps the best round so far). Default: no limit. */
  maxSeconds?: number;
  /**
   * Start from these raw scores (margins) of the training and validation rows instead of a constant: the trees then fit what an
   * earlier model left (base 0). Stack the result on that model with stackGbdt.
   */
  init?: { train: ArrayLike<number>; valid: ArrayLike<number> };
}

/** A fitted model. Trees are stored flat: node arrays, leaf when feat = -1. */
export interface Gbdt {
  F: number;
  base: number;
  feat: Int16Array[]; thr: Float32Array[]; left: Int32Array[]; right: Int32Array[]; value: Float32Array[];
  loss: Loss;
  bestRound: number;
  trainLoss: number[]; validLoss: number[];
  gainByFeature: number[];
  seconds: number;
}

/**
 * One model from two: second was fitted with init = first's raw scores (on the same rows, with at least first's features in the
 * same columns), so the raw score of the result is first's plus second's. F = second's width.
 */
export function stackGbdt(first: Gbdt, second: Gbdt): Gbdt {
  const g = new Array(second.F).fill(0); first.gainByFeature.forEach((v, i) => { g[i] += v; }); second.gainByFeature.forEach((v, i) => { g[i] += v; });
  return {
    ...second, F: second.F, base: first.base + second.base,
    feat: [...first.feat, ...second.feat], thr: [...first.thr, ...second.thr], left: [...first.left, ...second.left], right: [...first.right, ...second.right], value: [...first.value, ...second.value],
    bestRound: first.bestRound + second.bestRound, gainByFeature: g, seconds: first.seconds + second.seconds,
  };
}

/** Raw score (margin for logloss, value for quantile) of one row of raw features x (offset o, F wide). */
export function gbdtRaw(m: Gbdt, x: Float32Array | number[], o = 0): number {
  let s = m.base;
  for (let t = 0; t < m.feat.length; t += 1) {
    const feat = m.feat[t]; const thr = m.thr[t]; const L = m.left[t]; const R = m.right[t];
    let k = 0;
    while (feat[k] >= 0) k = x[o + feat[k]] <= thr[k] ? L[k] : R[k];
    s += m.value[t][k];
  }
  return s;
}

export const gbdtProb = (m: Gbdt, x: Float32Array | number[], o = 0) => 1 / (1 + Math.exp(-gbdtRaw(m, x, o)));

function lossValue(loss: Loss, y: number, f: number): number {
  if (loss.kind === 'logloss') { const p = Math.min(1 - 1e-7, Math.max(1e-7, 1 / (1 + Math.exp(-f)))); return y ? -Math.log(p) : -Math.log(1 - p); }
  const r = y - f; return r >= 0 ? loss.alpha * r : (loss.alpha - 1) * r;
}

function quantileOf(a: ArrayLike<number>, n: number, q: number): number {
  if (!n) return 0;
  const s = new Float64Array(n);
  for (let i = 0; i < n; i += 1) s[i] = a[i];
  s.sort();
  const pos = q * (n - 1); const lo = Math.floor(pos); const hi = Math.min(n - 1, lo + 1);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

/**
 * Fits gradient-boosted trees. X: raw features row-major (n x F), y: labels (0/1 for logloss, real for quantile).
 * valid: rows of the same shape for early stopping. log: progress lines.
 */
export function fitGbdt(X: Float32Array, y: Float32Array, n: number, F: number, valid: { X: Float32Array; y: Float32Array; n: number }, o: GbdtOpts, log: (m: string) => void): Gbdt {
  const t0 = Date.now();
  const S = o.stride ?? F;
  const edges = makeBinEdges(X, n, F, o.maxBins, o.seed, S);
  const Bm = binMatrix(X, n, F, edges, S);
  const NB = o.maxBins;
  const r = rng32(o.seed + 1);
  // Base score.
  let base: number;
  if (o.init) base = 0;
  else if (o.loss.kind === 'logloss') { let s = 0; for (let i = 0; i < n; i += 1) s += y[i]; const p = Math.min(1 - 1e-6, Math.max(1e-6, s / n)); base = Math.log(p / (1 - p)); } else base = quantileOf(y, n, o.loss.alpha);
  const F_ = new Float64Array(n).fill(base);
  const Fv = new Float64Array(valid.n).fill(base);
  if (o.init) { for (let i = 0; i < n; i += 1) F_[i] = o.init.train[i]; for (let i = 0; i < valid.n; i += 1) Fv[i] = o.init.valid[i]; }
  // With init, the starting loss counts as round 0: no tree is kept unless one improves on it.
  let best = Infinity; let bestRound = 0;
  if (o.init) { let v0 = 0; for (let i = 0; i < valid.n; i += 1) v0 += lossValue(o.loss, valid.y[i], Fv[i]); best = v0 / Math.max(1, valid.n); }
  const g = new Float32Array(n); const h = new Float32Array(n);
  const rows = new Int32Array(n); const tmp = new Int32Array(n);
  const model: Gbdt = { F, base, feat: [], thr: [], left: [], right: [], value: [], loss: o.loss, bestRound: 0, trainLoss: [], validLoss: [], gainByFeature: new Array(F).fill(0), seconds: 0 };
  const histSize = F * NB;
  const resid = new Float64Array(n);

  for (let round = 0; round < o.rounds; round += 1) {
    // Gradients.
    if (o.loss.kind === 'logloss') {
      for (let i = 0; i < n; i += 1) { const p = 1 / (1 + Math.exp(-F_[i])); g[i] = p - y[i]; h[i] = Math.max(p * (1 - p), 1e-6); }
    } else {
      const a = o.loss.alpha;
      for (let i = 0; i < n; i += 1) { g[i] = y[i] - F_[i] >= 0 ? -a : 1 - a; h[i] = 1; }
    }
    // Bagging.
    let m = 0;
    for (let i = 0; i < n; i += 1) if (o.bagging >= 1 || r() < o.bagging) rows[m++] = i;
    // Tree, level by level. Nodes: [start, end) ranges in rows.
    const feat: number[] = []; const thr: number[] = []; const left: number[] = []; const right: number[] = []; const value: number[] = [];
    const nodeStart: number[] = []; const nodeEnd: number[] = []; const nodeHist: (Float64Array | null)[] = [];
    const newNode = (s: number, e: number) => { feat.push(-1); thr.push(0); left.push(-1); right.push(-1); value.push(0); nodeStart.push(s); nodeEnd.push(e); nodeHist.push(null); return feat.length - 1; };
    const buildHist = (s: number, e: number) => {
      const H = new Float64Array(histSize * 3);
      for (let x = s; x < e; x += 1) {
        const i = rows[x]; const gi = g[i]; const hi = h[i]; const off = i * F;
        for (let f = 0; f < F; f += 1) { const k = (f * NB + Bm[off + f]) * 3; H[k] += gi; H[k + 1] += hi; H[k + 2] += 1; }
      }
      return H;
    };
    const root = newNode(0, m);
    nodeHist[root] = buildHist(0, m);
    let level = [root];
    for (let depth = 0; depth < o.maxDepth && level.length; depth += 1) {
      const next: number[] = [];
      for (const nd of level) {
        const H = nodeHist[nd]!; const s = nodeStart[nd]; const e = nodeEnd[nd]; const cnt = e - s;
        if (cnt < 2 * o.minLeaf) continue;
        let G = 0; let Hs = 0; for (let b = 0; b < NB; b += 1) { G += H[b * 3]; Hs += H[b * 3 + 1]; }
        const parentScore = (G * G) / (Hs + o.lambda);
        let bestGain = 1e-9; let bf = -1; let bb = -1;
        for (let f = 0; f < F; f += 1) {
          const nb = edges[f].length; // bins 0..nb; split after bin b (b < nb)
          let gl = 0; let hl = 0; let cl = 0;
          for (let b = 0; b < nb; b += 1) {
            const k = (f * NB + b) * 3; gl += H[k]; hl += H[k + 1]; cl += H[k + 2];
            if (cl < o.minLeaf) continue;
            if (cnt - cl < o.minLeaf) break;
            const gr = G - gl; const hr = Hs - hl;
            const gain = (gl * gl) / (hl + o.lambda) + (gr * gr) / (hr + o.lambda) - parentScore;
            if (gain > bestGain) { bestGain = gain; bf = f; bb = b; }
          }
        }
        if (bf < 0) continue;
        // Partition rows[s, e) by bin <= bb.
        let a = s; let z = 0;
        for (let x = s; x < e; x += 1) { const i = rows[x]; if (Bm[i * F + bf] <= bb) rows[a++] = i; else tmp[z++] = i; }
        rows.set(tmp.subarray(0, z), a);
        const L = newNode(s, a); const R = newNode(a, e);
        feat[nd] = bf; thr[nd] = edges[bf][bb]; left[nd] = L; right[nd] = R;
        model.gainByFeature[bf] += bestGain;
        if (depth + 1 < o.maxDepth) {
          const small = a - s <= e - a ? L : R; const big = small === L ? R : L;
          const hs = buildHist(nodeStart[small], nodeEnd[small]);
          const hb = new Float64Array(H.length); for (let k = 0; k < H.length; k += 1) hb[k] = H[k] - hs[k];
          nodeHist[small] = hs; nodeHist[big] = hb;
        }
        nodeHist[nd] = null;
        next.push(L, R);
      }
      for (const nd of level) nodeHist[nd] = null;
      level = next;
    }
    // Leaf values.
    for (let nd = 0; nd < feat.length; nd += 1) {
      if (feat[nd] >= 0) continue;
      const s = nodeStart[nd]; const e = nodeEnd[nd];
      if (o.loss.kind === 'logloss') {
        let G = 0; let Hs = 0; for (let x = s; x < e; x += 1) { G += g[rows[x]]; Hs += h[rows[x]]; }
        value[nd] = (o.learningRate * -G) / (Hs + o.lambda);
      } else {
        let c = 0; for (let x = s; x < e; x += 1) { const i = rows[x]; resid[c++] = y[i] - F_[i]; }
        value[nd] = c ? o.learningRate * quantileOf(resid, c, o.loss.alpha) : 0;
      }
    }
    const tree = { feat: Int16Array.from(feat), thr: Float32Array.from(thr), left: Int32Array.from(left), right: Int32Array.from(right), value: Float32Array.from(value) };
    model.feat.push(tree.feat); model.thr.push(tree.thr); model.left.push(tree.left); model.right.push(tree.right); model.value.push(tree.value);
    // Update scores (training rows by bins, validation rows by raw values).
    const one: Gbdt = { ...model, base: 0, feat: [tree.feat], thr: [tree.thr], left: [tree.left], right: [tree.right], value: [tree.value] };
    let tl = 0;
    for (let i = 0; i < n; i += 1) {
      let k = 0; const off = i * S;
      while (tree.feat[k] >= 0) { const f = tree.feat[k]; k = X[off + f] <= tree.thr[k] ? tree.left[k] : tree.right[k]; }
      F_[i] += tree.value[k];
      tl += lossValue(o.loss, y[i], F_[i]);
    }
    let vl = 0;
    for (let i = 0; i < valid.n; i += 1) { Fv[i] += gbdtRaw(one, valid.X, i * S); vl += lossValue(o.loss, valid.y[i], Fv[i]); }
    tl /= n; vl /= Math.max(1, valid.n);
    model.trainLoss.push(tl); model.validLoss.push(vl);
    if (vl < best - 1e-7) { best = vl; bestRound = round + 1; }
    if ((round + 1) % 25 === 0 || round === 0) log(`gbdt ${o.loss.kind}${o.loss.kind === 'quantile' ? ` ${o.loss.alpha}` : ''}: round ${round + 1}, train ${tl.toFixed(4)}, valid ${vl.toFixed(4)} (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
    if (round + 1 - bestRound >= o.patience) break;
    if (o.maxSeconds && (Date.now() - t0) / 1000 > o.maxSeconds) { log(`gbdt: time cap ${o.maxSeconds}s reached at round ${round + 1}`); break; }
  }
  // Keep the trees up to the best validation round.
  for (const k of ['feat', 'thr', 'left', 'right', 'value'] as const) (model[k] as unknown[]).length = bestRound;
  model.bestRound = bestRound;
  model.seconds = Math.round((Date.now() - t0) / 1000);
  return model;
}
