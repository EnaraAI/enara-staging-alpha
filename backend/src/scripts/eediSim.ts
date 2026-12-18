// Eedi offline check of OUR knowledge-tracing engine (docs/tutor/EEDI_SIM_REPORT.md). FREE, CPU ONLY: no database, no network,
// no neural model, no paid service. It reads the public Eedi NeurIPS 2020 Education Challenge files (tasks 1-2) from a folder
// and replays real students' answers, in time order, through the live engine functions (services/kt/engine.ts). Nothing in the
// app changes.
//
// Three versions of our KT are compared with three simple baselines, on held-out students (split by student, fixed seed):
//   - KT, live defaults (services/kt/params.ts, config.ts): untuned, as it ships.
//   - KT fitted: per-skill BKT settings L0, T, S, G fitted on TRAINING students only, by maximum likelihood with a grid search
//     (coarse grid, then coordinate refinement on fine grids), with the engine's own arithmetic (forgetting toward L0 with the
//     engine's half-life rule). G <= 0.35, S <= 0.3. Skills with < 500 training answers use the global fit. The starting half-life
//     H is chosen globally from 3, 7, 14, 30 and 180 days (180 = the engine's maximum; the engine cannot switch forgetting off).
//     Per skill, at most --fit-cap training answers are used (whole student sequences, students in a seeded hashed order).
//   - KT fitted + difficulty: logit(p) = w0 + w1 logit(KT fitted) + w2 logit(question accuracy, training students, smoothed)
//     + w3 logit(student running accuracy so far, smoothed), fitted by logistic regression (Newton/IRLS) on training students
//     (question accuracy leave-one-out there, so a row never sees its own answer; running accuracy from earlier answers only).
// What it measures:
//   (a) next answer: P(correct) before each answer. KT: P(L)(1-S) + (1-P(L))G, P(L) decayed to the answer time; the default run
//       uses G = 1/4 (Eedi questions have 4 options; the mcq format rule) capped at 1-S, as ktService predicts a review.
//       AUC, log-loss, Brier.
//   (b) next quiz score: for each quiz attempt after the student's first, the state frozen at the attempt's first answer predicts
//       every question in it: point = mean P(correct); 80% range = 10th-90th percentile of the number right under independent
//       Bernoulli answers (Poisson-binomial). MAE in percentage points and range coverage.
// Baselines: (1) the student's running accuracy so far, (2) the question's accuracy among TRAINING students only, (3) the
// student's last quiz score.
//
// Skills: each question's deepest subject in Eedi's tree (level 3 = leaf in the public files) or --skill-level 2. Top-level
// topic: the question's level-1 subject. Eedi has no prerequisite links, so T and L0 are not prerequisite-scaled.
//
// Usage (from backend/): npx tsx src/scripts/eediSim.ts --data <folder with the Eedi csv files> [--out ../docs/tutor]
//          [--seed 2020] [--test-share 0.2] [--max-test-students 0 (all)] [--skill-level leaf|3|2]
//          [--fit-cap 60000 (training answers per skill for the fit)] [--blend-rows 3000000 (training rows for the blend)]
// Files used (found anywhere under --data): train_task_1_2.csv, answer_metadata_task_1_2.csv,
// question_metadata_task_1_2.csv, subject_metadata.csv.
// Writes <out>/EEDI_SIM_REPORT.md and <out>/eedi_sim_metrics.json.

import { createReadStream, mkdirSync, readdirSync, statSync, writeFileSync } from 'fs';
import path from 'path';
import { createInterface } from 'readline';
import { applyEvidence, guessEffective, masteryNow, type SkillState } from '../services/kt/engine';
import { guessFor, resolveParams, KT_BOUNDS, KT_PARAM_VERSION, type KtParams } from '../services/kt/params';
import { ktTuning, ruleFor } from '../services/kt/config';
import { ITEM_FORMAT_SEED } from '../data/kt/itemFormats';

// ------------------------------------------------------------------------------------------------ options

interface Opts { data: string; out: string; seed: number; testShare: number; maxTest: number; skillLevel: 'leaf' | '3' | '2'; fitCap: number; blendRows: number }

function parseArgs(argv: string[]): Opts {
  const get = (k: string, d?: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
  const data = get('data');
  if (!data) throw new Error('--data <folder> is required');
  const lvl = get('skill-level', 'leaf')!;
  if (!['leaf', '3', '2'].includes(lvl)) throw new Error('--skill-level must be leaf, 3 or 2');
  return {
    data: path.resolve(data),
    out: path.resolve(get('out', path.join(__dirname, '..', '..', '..', 'docs', 'tutor'))!),
    seed: Number(get('seed', '2020')),
    testShare: Number(get('test-share', '0.2')),
    maxTest: Number(get('max-test-students', '0')),
    skillLevel: lvl as Opts['skillLevel'],
    fitCap: Number(get('fit-cap', '60000')),
    blendRows: Number(get('blend-rows', '3000000')),
  };
}

function findFile(root: string, name: string): string {
  const stack = [root];
  while (stack.length) {
    const d = stack.pop()!;
    for (const e of readdirSync(d)) {
      const p = path.join(d, e);
      const st = statSync(p);
      if (st.isDirectory()) stack.push(p);
      else if (e === name) return p;
    }
  }
  throw new Error(`${name} not found under ${root}`);
}

// ------------------------------------------------------------------------------------------------ csv

/** One CSV line into fields (double quotes, "" escapes). Eedi files are plain; only metadata names and lists are quoted. */
function splitCsv(line: string): string[] {
  if (!line.includes('"')) return line.split(',');
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i += 1; } else if (c === '"') q = false; else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out;
}

async function eachRow(file: string, fn: (row: string[], col: Record<string, number>) => void): Promise<number> {
  const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  let col: Record<string, number> | null = null;
  let n = 0;
  for await (const raw of rl) {
    const line = raw.replace(/^\uFEFF/, '');
    if (!line) continue;
    const f = splitCsv(line);
    if (!col) { col = Object.fromEntries(f.map((h, i) => [h.trim(), i])); continue; }
    fn(f, col);
    n += 1;
  }
  return n;
}

function need(col: Record<string, number>, names: string[], file: string) {
  for (const n of names) if (!(n in col)) throw new Error(`${path.basename(file)}: column ${n} missing`);
}

// ------------------------------------------------------------------------------------------------ seeded split

/** Deterministic 32-bit hash of (student, seed): the split never depends on file order. */
function hash32(x: number, seed: number): number {
  let h = (x ^ Math.imul(seed, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

// ------------------------------------------------------------------------------------------------ metrics

const EPS = 1e-4;
const clipP = (p: number) => Math.min(1 - EPS, Math.max(EPS, p));

class BinMetric {
  p: number[] = [];
  y: number[] = [];
  add(p: number, y: number) { this.p.push(p); this.y.push(y); }
  get n() { return this.p.length; }
  result() {
    const n = this.p.length;
    if (!n) return { n: 0, auc: null as number | null, logLoss: null as number | null, brier: null as number | null, meanP: null as number | null, accuracy: null as number | null };
    let ll = 0; let br = 0; let mp = 0; let acc = 0;
    for (let i = 0; i < n; i += 1) {
      const p = clipP(this.p[i]); const y = this.y[i];
      ll -= y ? Math.log(p) : Math.log(1 - p);
      br += (this.p[i] - y) ** 2; mp += this.p[i]; acc += y;
    }
    return { n, auc: auc(this.p, this.y), logLoss: ll / n, brier: br / n, meanP: mp / n, accuracy: acc / n };
  }
}

/** AUC by ranks (ties get the average rank). */
function auc(p: number[], y: number[]): number | null {
  const n = p.length;
  const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => p[a] - p[b]);
  let pos = 0; for (const v of y) pos += v;
  const neg = n - pos;
  if (!pos || !neg) return null;
  let rankSum = 0;
  for (let i = 0; i < n;) {
    let j = i;
    while (j + 1 < n && p[idx[j + 1]] === p[idx[i]]) j += 1;
    const r = (i + j) / 2 + 1;
    for (let k = i; k <= j; k += 1) if (y[idx[k]]) rankSum += r;
    i = j + 1;
  }
  return (rankSum - (pos * (pos + 1)) / 2) / (pos * neg);
}

class QuizMetric {
  absErr = 0; n = 0; covered = 0; withRange = 0; width = 0;
  add(predPct: number, actualPct: number, range?: [number, number]) {
    this.absErr += Math.abs(predPct - actualPct); this.n += 1;
    if (range) { this.withRange += 1; this.width += range[1] - range[0]; if (actualPct >= range[0] - 1e-9 && actualPct <= range[1] + 1e-9) this.covered += 1; }
  }
  result() {
    return { n: this.n, maePct: this.n ? this.absErr / this.n : null, coverage80: this.withRange ? this.covered / this.withRange : null, meanRangeWidthPct: this.withRange ? this.width / this.withRange : null };
  }
}

/** 10th and 90th percentiles of the share right, from independent Bernoulli answers (Poisson-binomial by DP). */
function range80(ps: number[]): [number, number] {
  let dist = [1];
  for (const p of ps) {
    const next = new Array(dist.length + 1).fill(0);
    for (let k = 0; k < dist.length; k += 1) { next[k] += dist[k] * (1 - p); next[k + 1] += dist[k] * p; }
    dist = next;
  }
  const n = ps.length;
  let c = 0; let lo = 0; let hi = n;
  let loSet = false;
  for (let k = 0; k <= n; k += 1) {
    c += dist[k];
    if (!loSet && c >= 0.1 - 1e-12) { lo = k; loSet = true; }
    if (c >= 0.9 - 1e-12) { hi = k; break; }
  }
  return [(100 * lo) / n, (100 * hi) / n];
}

// ------------------------------------------------------------------------------------------------ growable typed arrays

class GrowI32 {
  a = new Int32Array(1 << 16); n = 0;
  push(v: number) { if (this.n === this.a.length) { const b = new Int32Array(this.a.length * 2); b.set(this.a); this.a = b; } this.a[this.n++] = v; }
}
class GrowU8 {
  a = new Uint8Array(1 << 16); n = 0;
  push(v: number) { if (this.n === this.a.length) { const b = new Uint8Array(this.a.length * 2); b.set(this.a); this.a = b; } this.a[this.n++] = v; }
}

// ------------------------------------------------------------------------------------------------ fitting (BKT by grid search)
// The arithmetic below is the engine's applyEvidence + masteryNow for one unaided, confident, fully graded answer (score 0 or 1,
// support 0, confidence 1, concept error, no prerequisites, no learner forgetting factor), written out with plain numbers so a
// grid search can run it billions of times. selfCheckKernel() and the test replay check it against the engine itself.

const DAY = 86_400_000;
const c01 = (v: number) => (v <= 0 ? 0 : v >= 1 ? 1 : v);
const H_MIN = KT_BOUNDS.H[0];
const H_MAX = KT_BOUNDS.H[1];
const clampHk = (h: number) => Math.min(H_MAX, Math.max(H_MIN, h));
const REVIEW_LINE = 0.8; // KT_THRESHOLDS.ready, used by the engine's dueAt

interface Fit { L0: number; T: number; S: number; G: number }

/** One skill's training answers, grouped by student, each student's answers in time order. f: bit 0 = right, bit 1 = first. */
interface Bucket { t: Float64Array; f: Uint8Array; n: number }

/** Sum of log P(answer) over the first n rows of a bucket, under BKT settings prm and starting half-life H0. */
function bucketLogLik(b: Bucket, n: number, prm: Fit, H0: number): number {
  const { L0, T, S, G } = prm;
  const Gc = Math.min(G, 1 - S);
  const hStart = clampHk(H0);
  const l0High = L0 >= REVIEW_LINE;
  const lineGap = REVIEW_LINE - L0;
  const t = b.t; const f = b.f;
  let ll = 0; let p = L0; let h = hStart; let last = 0;
  for (let i = 0; i < n; i += 1) {
    const fi = f[i]; const ti = t[i]; const y = fi & 1;
    let pb: number; let has: boolean;
    if (fi & 2) { p = L0; h = hStart; pb = L0; has = false; } else {
      const d = (ti - last) / DAY;
      pb = d > 0 ? c01(L0 + (p - L0) * Math.pow(2, -d / h)) : p;
      has = true;
    }
    const pc = pb * (1 - S) + (1 - pb) * Gc;
    const q = pc < EPS ? EPS : pc > 1 - EPS ? 1 - EPS : pc;
    ll += y ? Math.log(q) : Math.log(1 - q);
    let post: number;
    if (y) { const num = pb * (1 - S); const den = num + (1 - pb) * Gc; post = den > 0 ? num / den : pb; } else { const num = pb * S; const den = num + (1 - pb) * (1 - Gc); post = den > 0 ? num / den : pb; }
    post = c01(post);
    if (has) {
      if (y) { if (p <= REVIEW_LINE || l0High || ti >= Math.trunc(last + h * Math.log2((p - L0) / lineGap) * DAY)) h = clampHk(h * 2); } else h = clampHk(h / 2);
    }
    p = c01(post + (1 - post) * T);
    last = ti;
  }
  return ll;
}

interface KState { p: number; h: number; last: number }

/** The same arithmetic for one answer of a student replay: returns P(correct) before the answer and updates the skill state. */
function kernelStep(states: Map<number, KState>, k: number, prm: KtParams & { G: number }, t: number, y: number): number {
  const { L0, T, S, G } = prm;
  const Gc = Math.min(G, 1 - S);
  let st = states.get(k);
  let pb: number; let has = false;
  if (!st) { st = { p: L0, h: clampHk(prm.H), last: t }; states.set(k, st); pb = L0; } else {
    const d = (t - st.last) / DAY;
    pb = d > 0 ? c01(L0 + (st.p - L0) * Math.pow(2, -d / st.h)) : st.p;
    has = true;
  }
  const pc = pb * (1 - S) + (1 - pb) * Gc;
  let post: number;
  if (y) { const num = pb * (1 - S); const den = num + (1 - pb) * Gc; post = den > 0 ? num / den : pb; } else { const num = pb * S; const den = num + (1 - pb) * (1 - Gc); post = den > 0 ? num / den : pb; }
  post = c01(post);
  if (has) {
    if (y) { if (st.p <= REVIEW_LINE || L0 >= REVIEW_LINE || t >= Math.trunc(st.last + st.h * Math.log2((st.p - L0) / (REVIEW_LINE - L0)) * DAY)) st.h = clampHk(st.h * 2); } else st.h = clampHk(st.h / 2);
  }
  st.p = c01(post + (1 - post) * T);
  st.last = t;
  return pc;
}

/** The engine's prediction for settings with an explicit G (what the fitted runs use). */
const pCorrectFit = (prm: KtParams & { G: number }, pL: number) => pL * (1 - prm.S) + (1 - pL) * Math.min(guessEffective(prm.G, 0), 1 - prm.S);

const rnd = (v: number) => Math.round(v * 1e6) / 1e6;
const steps = (lo: number, hi: number, step: number) => { const o: number[] = []; for (let v = lo; v <= hi + 1e-9; v += step) o.push(rnd(v)); return o; };
const G_MAX_FIT = 0.35;
const S_MAX_FIT = 0.3;
const COARSE: Record<keyof Fit, number[]> = { L0: [0.1, 0.3, 0.5, 0.7, 0.9], T: [0.02, 0.05, 0.1, 0.2, 0.4], S: [0.05, 0.15, 0.25], G: [0.1, 0.2, 0.3] };
const FINE: Record<keyof Fit, number[]> = {
  L0: steps(0.02, 0.98, 0.04),
  T: [0.01, 0.02, 0.03, 0.05, 0.075, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5], // the engine's T bounds are 0.01-0.5
  S: steps(0, S_MAX_FIT, 0.025),
  G: steps(0, G_MAX_FIT, 0.025),
};
const H_GRID = [3, 7, 14, 30, 180];

/** Maximum likelihood by grid: the coarse grid (and any extra starting points), then coordinate sweeps over the fine grids. */
function gridFit(ll: (p: Fit) => number, extra: Fit[], sweeps: number): { fit: Fit; ll: number; evals: number } {
  let best: Fit = { L0: 0.5, T: 0.1, S: 0.1, G: 0.2 }; let bestLl = -Infinity; let evals = 0;
  const tryP = (p: Fit) => { const v = ll(p); evals += 1; if (v > bestLl) { bestLl = v; best = p; return true; } return false; };
  for (const L0 of COARSE.L0) for (const T of COARSE.T) for (const S of COARSE.S) for (const G of COARSE.G) tryP({ L0, T, S, G });
  for (const p of extra) tryP(p);
  for (let s = 0; s < sweeps; s += 1) {
    let moved = false;
    for (const key of ['L0', 'T', 'S', 'G'] as (keyof Fit)[]) {
      const base = best;
      for (const v of FINE[key]) if (v !== base[key] && tryP({ ...base, [key]: v })) moved = true;
    }
    if (!moved) break;
  }
  return { fit: best, ll: bestLl, evals };
}

/** Plain logistic regression by Newton steps (IRLS) with a tiny ridge; returns [w0 (intercept), w1, ...]. */
function logisticIrls(cols: Float32Array[], y: Uint8Array, n: number): { w: number[]; iterations: number; logLoss: number } {
  const d = cols.length + 1;
  let w = new Array(d).fill(0);
  let it = 0; let lossOut = 0;
  const x = new Array(d).fill(1);
  for (; it < 30; it += 1) {
    const g = new Array(d).fill(0);
    const H = Array.from({ length: d }, () => new Array(d).fill(0));
    let loss = 0;
    for (let i = 0; i < n; i += 1) {
      for (let j = 1; j < d; j += 1) x[j] = cols[j - 1][i];
      let z = 0; for (let j = 0; j < d; j += 1) z += w[j] * x[j];
      const p = 1 / (1 + Math.exp(-z));
      const r = y[i] - p; const v = p * (1 - p);
      const pc = clipP(p); loss -= y[i] ? Math.log(pc) : Math.log(1 - pc);
      for (let a = 0; a < d; a += 1) { g[a] += r * x[a]; const va = v * x[a]; for (let b = a; b < d; b += 1) H[a][b] += va * x[b]; }
    }
    for (let a = 0; a < d; a += 1) { H[a][a] += 1e-6 * n; for (let b = 0; b < a; b += 1) H[a][b] = H[b][a]; }
    lossOut = loss / n;
    // Solve H delta = g (Gaussian elimination with partial pivoting).
    const M = H.map((row, i) => [...row, g[i]]);
    for (let c = 0; c < d; c += 1) {
      let piv = c; for (let r2 = c + 1; r2 < d; r2 += 1) if (Math.abs(M[r2][c]) > Math.abs(M[piv][c])) piv = r2;
      [M[c], M[piv]] = [M[piv], M[c]];
      for (let r2 = c + 1; r2 < d; r2 += 1) { const fct = M[r2][c] / M[c][c]; for (let k = c; k <= d; k += 1) M[r2][k] -= fct * M[c][k]; }
    }
    const delta = new Array(d).fill(0);
    for (let r2 = d - 1; r2 >= 0; r2 -= 1) { let sum = M[r2][d]; for (let k = r2 + 1; k < d; k += 1) sum -= M[r2][k] * delta[k]; delta[r2] = sum / M[r2][r2]; }
    w = w.map((v, i) => v + delta[i]);
    if (Math.max(...delta.map(Math.abs)) < 1e-7) { it += 1; break; }
  }
  return { w, iterations: it, logLoss: lossOut };
}

const logit = (p: number) => { const q = clipP(p); return Math.log(q / (1 - q)); };
const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

const quantile = (vals: number[], q: number) => { if (!vals.length) return null; const s = [...vals].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))]; };

/** Checks bucketLogLik against applyEvidence/masteryNow on real rows (sum of log P over up to 5,000 rows, two settings). */
function selfCheckKernel(b: Bucket, formatGuess: number, rule: ReturnType<typeof ruleFor>, sticky: boolean): number {
  const n = Math.min(b.n, 5000);
  let worst = 0;
  for (const [prm, H] of [[{ L0: 0.3, T: 0.12, S: 0.12, G: 0.22 }, 7], [{ L0: 0.85, T: 0.03, S: 0.27, G: 0.05 }, 3]] as [Fit, number][]) {
    const params: KtParams = { ...prm, H };
    let st: SkillState | null = null; let ll = 0;
    for (let i = 0; i < n; i += 1) {
      if (b.f[i] & 2) st = null;
      const at = new Date(b.t[i]); const y = b.f[i] & 1;
      const pc = pCorrectFit(params as KtParams & { G: number }, st ? masteryNow(st, at) : params.L0);
      ll += y ? Math.log(clipP(pc)) : Math.log(1 - clipP(pc));
      st = applyEvidence(st, params, { at, score: y, confidence: 1, support: 0, formatGuess, errorCause: 'concept', freeResponse: false }, [], { rule, sticky }).state;
    }
    worst = Math.max(worst, Math.abs(ll - bucketLogLik(b, n, prm, H)));
  }
  return worst;
}

interface FitInput {
  n: number; rA: Int32Array; rU: Int32Array; rQ: Int32Array; rY: Uint8Array; rTime: Float64Array;
  qSkill: Map<number, number>; qRight: Map<number, number>; qTotal: Map<number, number>; globalAcc: number;
  seed: number; fitCap: number; blendRows: number; formatGuess: number; rule: ReturnType<typeof ruleFor>; sticky: boolean;
  log: (m: string) => void;
}

/** Fits the per-skill BKT settings and the difficulty blend on training students only. */
function fitOnTraining(inp: FitInput) {
  const { n, rA, rU, rQ, rY, rTime, qSkill, log } = inp;
  const tFit0 = Date.now();
  // Dense skill index over every mapped question's skill.
  const skillIds = [...new Set(qSkill.values())].sort((a, b) => a - b);
  const skIdx = new Map(skillIds.map((s, i) => [s, i]));
  const K = skillIds.length;
  // Students: rows grouped by student (CSR), each student's rows in time order (ties: AnswerId).
  const uIdx = new Map<number, number>(); const users: number[] = []; const cnt: number[] = [];
  const rowU = new Int32Array(n).fill(-1); const rowK = new Int32Array(n).fill(-1);
  let dropped = 0;
  for (let j = 0; j < n; j += 1) {
    const sk = qSkill.get(rQ[j]);
    if (sk === undefined || !Number.isFinite(rTime[j])) { dropped += 1; continue; }
    let u = uIdx.get(rU[j]); if (u === undefined) { u = users.length; uIdx.set(rU[j], u); users.push(rU[j]); cnt.push(0); }
    cnt[u] += 1; rowU[j] = u; rowK[j] = skIdx.get(sk)!;
  }
  const U = users.length;
  const off = new Int32Array(U + 1); for (let u = 0; u < U; u += 1) off[u + 1] = off[u] + cnt[u];
  const cur = off.slice(0, U); const order = new Int32Array(off[U]);
  for (let j = 0; j < n; j += 1) if (rowU[j] >= 0) order[cur[rowU[j]]++] = j;
  for (let u = 0; u < U; u += 1) order.subarray(off[u], off[u + 1]).sort((a, b) => rTime[a] - rTime[b] || rA[a] - rA[b]);
  log(`fit: ${off[U].toLocaleString('en-US')} training answers, ${U.toLocaleString('en-US')} students, ${K} skills; ${dropped} rows without skill or time`);

  // Buckets per skill: whole student sequences, students in a seeded hashed order, until the cap.
  const uOrder = Array.from({ length: U }, (_, i) => i).sort((a, b) => hash32(users[a], inp.seed + 2) - hash32(users[b], inp.seed + 2));
  const allCount = new Int32Array(K); const bT: number[][] = Array.from({ length: K }, () => []); const bF: number[][] = Array.from({ length: K }, () => []);
  const stamp = new Int32Array(K).fill(-1); const take = new Uint8Array(K);
  for (const u of uOrder) {
    for (let x = off[u]; x < off[u + 1]; x += 1) {
      const j = order[x]; const k = rowK[j];
      allCount[k] += 1;
      let first = false;
      if (stamp[k] !== u) { stamp[k] = u; take[k] = bT[k].length < inp.fitCap ? 1 : 0; first = true; }
      if (take[k]) { bT[k].push(rTime[j]); bF[k].push(rY[j] | (first ? 2 : 0)); }
    }
  }
  const buckets: Bucket[] = bT.map((t, k) => ({ t: Float64Array.from(t), f: Uint8Array.from(bF[k]), n: t.length }));
  bT.length = 0; bF.length = 0;
  const usedRows = buckets.reduce((a, b) => a + b.n, 0);
  log(`fit: ${usedRows.toLocaleString('en-US')} answers used for the fit (cap ${inp.fitCap.toLocaleString('en-US')} per skill)`);

  // Self-check: the fast arithmetic equals the engine on real rows.
  const big = buckets.reduce((a, b) => (b.n > a.n ? b : a));
  const kernelCheck = big.n ? selfCheckKernel(big, inp.formatGuess, inp.rule, inp.sticky) : 0;
  if (kernelCheck > 1e-6) throw new Error(`fit: kernel differs from the engine (log-lik diff ${kernelCheck})`);
  log(`fit: kernel matches the engine (max log-lik diff ${kernelCheck.toExponential(2)})`);

  // Global fit on a pooled sample (up to ~2,000 answers per skill, whole sequences) for each starting half-life H.
  const poolN = buckets.map((b) => { let m = Math.min(b.n, 2000); while (m < b.n && !(b.f[m] & 2)) m += 1; return m; });
  const poolRows = poolN.reduce((a, b) => a + b, 0);
  const poolLl = (H: number) => (p: Fit) => { let s = 0; for (let k = 0; k < K; k += 1) if (poolN[k]) s += bucketLogLik(buckets[k], poolN[k], p, H); return s; };
  const byH: { H: number; logLoss: number; fit: Fit }[] = [];
  for (const H of H_GRID) {
    const r = gridFit(poolLl(H), [], 1);
    byH.push({ H, logLoss: -r.ll / poolRows, fit: r.fit });
    log(`fit: H ${H} days -> pooled log-loss ${(-r.ll / poolRows).toFixed(4)} at ${JSON.stringify(r.fit)} (${r.evals} evals)`);
  }
  const bestH = byH.reduce((a, b) => (b.logLoss < a.logLoss ? b : a));
  const H = bestH.H;
  const g = gridFit(poolLl(H), [bestH.fit], 4);
  const globalFit = g.fit;
  log(`fit: global ${JSON.stringify(globalFit)} at H ${H}, pooled log-loss ${(-g.ll / poolRows).toFixed(4)}`);

  // Per skill (same H); thin skills fall back to the global fit.
  const MIN_ANSWERS = 500;
  const perSkill: { skillId: number; trainAnswers: number; usedAnswers: number; fitted: boolean; fit: Fit; logLoss: number | null }[] = [];
  let evalsTotal = 0;
  for (let k = 0; k < K; k += 1) {
    const b = buckets[k];
    if (allCount[k] < MIN_ANSWERS || !b.n) { perSkill.push({ skillId: skillIds[k], trainAnswers: allCount[k], usedAnswers: b.n, fitted: false, fit: globalFit, logLoss: null }); continue; }
    const r = gridFit((p) => bucketLogLik(b, b.n, p, H), [globalFit], 3);
    evalsTotal += r.evals;
    perSkill.push({ skillId: skillIds[k], trainAnswers: allCount[k], usedAnswers: b.n, fitted: true, fit: r.fit, logLoss: -r.ll / b.n });
  }
  log(`fit: per-skill done (${perSkill.filter((s) => s.fitted).length} fitted, ${perSkill.filter((s) => !s.fitted).length} on the global fit; ${evalsTotal} evaluations)`);
  const paramsBySkill = new Map<number, KtParams & { G: number }>(perSkill.map((s) => [s.skillId, { ...s.fit, H }]));
  const globalParams: KtParams & { G: number } = { ...globalFit, H };
  const paramsOf = (skillId: number) => paramsBySkill.get(skillId) ?? globalParams;
  buckets.length = 0;

  // Blend: training students in another seeded order until blendRows; features from earlier answers only.
  const tBlend0 = Date.now();
  const g0 = inp.globalAcc;
  const uOrder2 = Array.from({ length: U }, (_, i) => i).sort((a, b) => hash32(users[a], inp.seed + 3) - hash32(users[b], inp.seed + 3));
  let rows = 0; const chosen: number[] = [];
  for (const u of uOrder2) { if (rows >= inp.blendRows) break; chosen.push(u); rows += cnt[u]; }
  const x1 = new Float32Array(rows); const x2 = new Float32Array(rows); const x3 = new Float32Array(rows); const yb = new Uint8Array(rows);
  let m = 0;
  for (const u of chosen) {
    const states = new Map<number, KState>();
    let right = 0; let seen = 0;
    for (let x = off[u]; x < off[u + 1]; x += 1) {
      const j = order[x]; const q = rQ[j]; const y = rY[j]; const sk = skillIds[rowK[j]];
      const pk = kernelStep(states, sk, paramsOf(sk), rTime[j], y);
      const nq = inp.qTotal.get(q) ?? 0;
      const qa = (((inp.qRight.get(q) ?? 0) - y) + 5 * g0) / (nq - 1 + 5); // leave-one-out: never its own answer
      const run = seen ? (right + 2 * g0) / (seen + 2) : g0;
      x1[m] = logit(pk); x2[m] = logit(qa); x3[m] = logit(run); yb[m] = y; m += 1;
      right += y; seen += 1;
    }
  }
  const lr = logisticIrls([x1, x2, x3], yb, m);
  log(`fit: blend on ${m.toLocaleString('en-US')} training answers (${chosen.length.toLocaleString('en-US')} students): w = ${lr.w.map((v) => v.toFixed(3)).join(', ')} (${lr.iterations} Newton steps)`);

  const fitted = perSkill.filter((s) => s.fitted);
  const dist = (key: keyof Fit) => ({ p10: quantile(fitted.map((s) => s.fit[key]), 0.1), median: quantile(fitted.map((s) => s.fit[key]), 0.5), p90: quantile(fitted.map((s) => s.fit[key]), 0.9) });
  const info = {
    method: 'maximum likelihood, grid search (coarse grid, then coordinate sweeps on fine grids), engine arithmetic incl. forgetting',
    bounds: { G: [0, G_MAX_FIT], S: [0, S_MAX_FIT], T: [FINE.T[0], FINE.T[FINE.T.length - 1]], L0: [FINE.L0[0], FINE.L0[FINE.L0.length - 1]] },
    grids: { coarse: COARSE, fine: FINE, H: H_GRID },
    trainingAnswers: off[U], trainingStudents: U, answersUsedForSkillFits: usedRows, capPerSkill: inp.fitCap,
    subsample: 'per skill, whole student sequences, students in a seeded hashed order, until the cap',
    pooledAnswersForGlobalAndH: poolRows,
    halfLifeByPooledLogLoss: byH.map((r) => ({ H: r.H, logLoss: r.logLoss, fit: r.fit })),
    H, global: globalFit, minAnswersPerSkill: MIN_ANSWERS,
    skillsFitted: fitted.length, skillsOnGlobal: perSkill.length - fitted.length,
    perSkillDistribution: { L0: dist('L0'), T: dist('T'), S: dist('S'), G: dist('G') },
    atFitBounds: { sAtMax: fitted.filter((s) => s.fit.S >= S_MAX_FIT).length, gAtMax: fitted.filter((s) => s.fit.G >= G_MAX_FIT).length },
    outsideEngineBounds: { sAbove: fitted.filter((s) => s.fit.S > KT_BOUNDS.S[1]).length, gAbove: fitted.filter((s) => s.fit.G > KT_BOUNDS.G[1]).length, engineS: KT_BOUNDS.S, engineG: KT_BOUNDS.G },
    kernelSelfCheckMaxLogLikDiff: kernelCheck,
    blend: { weights: { intercept: lr.w[0], ktFitted: lr.w[1], questionAccuracy: lr.w[2], runningAccuracy: lr.w[3] }, trainingAnswers: m, trainingStudents: chosen.length, newtonSteps: lr.iterations, trainLogLoss: lr.logLoss, questionAccuracyOnTraining: 'leave-one-out (own answer removed), prior weight 5', runningAccuracyPriorWeight: 2 },
    seconds: { skillFits: Math.round((tBlend0 - tFit0) / 1000), blend: Math.round((Date.now() - tBlend0) / 1000) },
    perSkill: perSkill.map((s) => ({ skillId: s.skillId, trainAnswers: s.trainAnswers, usedAnswers: s.usedAnswers, fitted: s.fitted, ...s.fit, logLoss: s.logLoss })),
  };
  return { paramsOf, blendW: lr.w, info };
}

// ------------------------------------------------------------------------------------------------ main

const MODELS = ['kt', 'ktFit', 'ktFitDiff', 'runningAccuracy', 'questionAccuracy', 'lastQuiz'] as const;
type Model = (typeof MODELS)[number];
const BASELINES: Model[] = ['runningAccuracy', 'questionAccuracy', 'lastQuiz'];
const MODEL_LABEL: Record<Model, string> = {
  kt: 'Our KT, live defaults',
  ktFit: 'Our KT, fitted',
  ktFitDiff: 'Our KT, fitted + difficulty',
  runningAccuracy: 'Baseline 1: student running accuracy',
  questionAccuracy: 'Baseline 2: question accuracy (train students)',
  lastQuiz: 'Baseline 3: student last quiz score',
};

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const t0 = Date.now();
  const log = (m: string) => console.error(`[eediSim ${((Date.now() - t0) / 1000).toFixed(0)}s] ${m}`);

  const fTrain = findFile(o.data, 'train_task_1_2.csv');
  const fAns = findFile(o.data, 'answer_metadata_task_1_2.csv');
  const fQ = findFile(o.data, 'question_metadata_task_1_2.csv');
  const fS = findFile(o.data, 'subject_metadata.csv');

  // Subjects: level and parent.
  const subjLevel = new Map<number, number>();
  const subjParent = new Map<number, number | null>();
  const subjName = new Map<number, string>();
  await eachRow(fS, (r, c) => {
    need(c, ['SubjectId', 'Name', 'ParentId', 'Level'], fS);
    const id = Number(r[c.SubjectId]);
    subjLevel.set(id, Number(r[c.Level]));
    const par = r[c.ParentId]?.trim();
    subjParent.set(id, par && par !== 'NaN' && par !== '' ? Number(par) : null);
    subjName.set(id, r[c.Name]);
  });
  const ancestorAt = (id: number, level: number): number | null => {
    let cur: number | null = id;
    for (let g = 0; cur !== null && g < 10; g += 1) {
      if (subjLevel.get(cur) === level) return cur;
      cur = subjParent.get(cur) ?? null;
    }
    return null;
  };

  // Questions -> skill and top-level topic.
  const qSkill = new Map<number, number>();
  const qTopic = new Map<number, number>();
  const leafLevels = new Map<number, number>();
  let multiDeepest = 0;
  await eachRow(fQ, (r, c) => {
    need(c, ['QuestionId', 'SubjectId'], fQ);
    const q = Number(r[c.QuestionId]);
    const ids = (r[c.SubjectId].match(/\d+/g) ?? []).map(Number).filter((s) => subjLevel.has(s));
    if (!ids.length) return;
    const deepest = ids.reduce((a, b) => ((subjLevel.get(b) ?? 0) > (subjLevel.get(a) ?? 0) ? b : a));
    const dl = subjLevel.get(deepest)!;
    if (ids.filter((x) => subjLevel.get(x) === dl).length > 1) multiDeepest += 1;
    leafLevels.set(dl, (leafLevels.get(dl) ?? 0) + 1);
    const skill = o.skillLevel === 'leaf' ? deepest : ancestorAt(deepest, Number(o.skillLevel)) ?? deepest;
    qSkill.set(q, skill);
    const top = ancestorAt(deepest, 1);
    if (top !== null) qTopic.set(q, top);
  });
  log(`questions mapped: ${qSkill.size}; deepest-subject levels ${JSON.stringify(Object.fromEntries(leafLevels))}`);

  // Pass 1: answers. Training students give question accuracy; test students' answers are kept.
  const cut = Math.floor(o.testShare * 2 ** 32);
  const qRight = new Map<number, number>();
  const qTotal = new Map<number, number>();
  let trainRight = 0; let trainTotal = 0;
  const testStudents = new Set<number>();
  const trainStudents = new Set<number>();
  const tA: number[] = []; const tU: number[] = []; const tQ: number[] = []; const tY: number[] = [];
  // Training answers, kept for the fit (typed arrays: ~12.7M rows on the real data).
  const rA = new GrowI32(); const rU = new GrowI32(); const rQ = new GrowI32(); const rY = new GrowU8();
  let allRows = 0; let unmapped = 0;
  allRows = await eachRow(fTrain, (r, c) => {
    need(c, ['QuestionId', 'UserId', 'AnswerId', 'IsCorrect'], fTrain);
    const u = Number(r[c.UserId]); const q = Number(r[c.QuestionId]); const y = Number(r[c.IsCorrect]) ? 1 : 0;
    if (hash32(u, o.seed) < cut) {
      testStudents.add(u);
      if (!qSkill.has(q)) { unmapped += 1; return; }
      tA.push(Number(r[c.AnswerId])); tU.push(u); tQ.push(q); tY.push(y);
    } else {
      trainStudents.add(u);
      qRight.set(q, (qRight.get(q) ?? 0) + y); qTotal.set(q, (qTotal.get(q) ?? 0) + 1);
      trainRight += y; trainTotal += 1;
      rA.push(Number(r[c.AnswerId])); rU.push(u); rQ.push(q); rY.push(y);
    }
  });
  const globalAcc = trainRight / trainTotal;
  log(`answers ${allRows}; train students ${trainStudents.size}, test students ${testStudents.size}; test answers kept ${tA.length}`);

  // Optional cap on test students (a seeded subset).
  let keepStudent: (u: number) => boolean = () => true;
  let testUsed = testStudents.size;
  if (o.maxTest > 0 && testStudents.size > o.maxTest) {
    const chosen = new Set([...testStudents].sort((a, b) => hash32(a, o.seed + 1) - hash32(b, o.seed + 1)).slice(0, o.maxTest));
    keepStudent = (u) => chosen.has(u);
    testUsed = chosen.size;
  }

  // Pass 2: time (and quiz, for test answers) of each kept answer. pos: test row i as i, training row j as -(j + 2).
  const rN = rA.n;
  let maxA = 0; for (const a of tA) if (a > maxA) maxA = a;
  for (let j = 0; j < rN; j += 1) if (rA.a[j] > maxA) maxA = rA.a[j];
  const pos = new Int32Array(maxA + 1).fill(-1);
  for (let j = 0; j < rN; j += 1) if (rA.a[j] >= 0) pos[rA.a[j]] = -(j + 2);
  for (let i = 0; i < tA.length; i += 1) if (keepStudent(tU[i])) pos[tA[i]] = i;
  const tTime = new Float64Array(tA.length).fill(NaN);
  const tQuiz = new Int32Array(tA.length).fill(-1);
  const rTime = new Float64Array(rN).fill(NaN);
  await eachRow(fAns, (r, c) => {
    need(c, ['AnswerId', 'DateAnswered', 'QuizId'], fAns);
    const a = Number(r[c.AnswerId]);
    if (a > maxA || a < 0) return;
    const i = pos[a];
    if (i === -1) return;
    const d = r[c.DateAnswered].trim().replace(' ', 'T');
    const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(d) ? d : `${d}Z`);
    if (i < -1) { rTime[-i - 2] = t; return; }
    tTime[i] = t;
    tQuiz[i] = Number(r[c.QuizId]);
  });

  // Group by student, time order (ties: AnswerId).
  const byStudent = new Map<number, number[]>();
  let noTime = 0;
  for (let i = 0; i < tA.length; i += 1) {
    if (!keepStudent(tU[i])) continue;
    if (!Number.isFinite(tTime[i])) { noTime += 1; continue; }
    const l = byStudent.get(tU[i]); if (l) l.push(i); else byStudent.set(tU[i], [i]);
  }
  log(`test students used ${byStudent.size}; answers without a time ${noTime}`);

  // Engine settings: the live defaults, untuned.
  const tuning = ktTuning({} as NodeJS.ProcessEnv);
  const params = resolveParams({}, { defaultH: tuning.defaultH });
  const rule = ruleFor('recognition', tuning);
  const mcq = ITEM_FORMAT_SEED.find((f) => f.id === 'mcq');
  const formatGuess = guessFor(mcq, 4);
  const gPred = Math.min(guessEffective(typeof params.G === 'number' ? params.G : formatGuess, 0), 1 - params.S);
  const pCorrect = (pL: number) => pL * (1 - params.S) + (1 - pL) * gPred;
  const qAcc = (q: number) => { const n = qTotal.get(q) ?? 0; return ((qRight.get(q) ?? 0) + 5 * globalAcc) / (n + 5); };

  // Fit on training students only: per-skill BKT settings (KT fitted) and the difficulty blend.
  const fit = fitOnTraining({ n: rN, rA: rA.a, rU: rU.a, rQ: rQ.a, rY: rY.a, rTime, qSkill, qRight, qTotal, globalAcc, seed: o.seed, fitCap: o.fitCap, blendRows: o.blendRows, formatGuess, rule, sticky: tuning.sticky, log });
  const [w0, w1, w2, w3] = fit.blendW;
  const blend = (pKt: number, qa: number, run: number) => sigmoid(w0 + w1 * logit(pKt) + w2 * logit(qa) + w3 * logit(run));
  let kernelVsEngineMax = 0;

  // Metrics holders.
  // One row per scored answer (predictions of every model); metrics by skill or topic are computed from index lists.
  const recP = Object.fromEntries(MODELS.map((m) => [m, [] as number[]])) as Record<Model, number[]>;
  const recY: number[] = []; const recSkill: number[] = []; const recTopic: number[] = [];
  const quizAll = Object.fromEntries(MODELS.map((m) => [m, new QuizMetric()])) as Record<Model, QuizMetric>;
  const quizByTopic = new Map<number, Record<Model, QuizMetric>>();
  const holder = <T>(map: Map<number, Record<Model, T>>, k: number, make: () => T) => {
    let h = map.get(k); if (!h) { h = Object.fromEntries(MODELS.map((m) => [m, make()])) as Record<Model, T>; map.set(k, h); } return h;
  };
  let attempts = 0; let quizStudents = 0;

  for (const list of byStudent.values()) {
    list.sort((a, b) => tTime[a] - tTime[b] || tA[a] - tA[b]);
    const states = new Map<number, SkillState>();
    const statesF = new Map<number, SkillState>();
    const kStates = new Map<number, KState>(); // the fit's arithmetic, to check it against the engine on every test answer
    let right = 0; let seen = 0;
    let lastQuiz: number | null = null;
    let attemptNo = 0;
    let usedForQuiz = false;
    // Quiz attempts: consecutive runs of the same QuizId in the student's time order.
    for (let s = 0; s < list.length;) {
      let e = s;
      while (e + 1 < list.length && tQuiz[list[e + 1]] === tQuiz[list[s]]) e += 1;
      const items = list.slice(s, e + 1);
      const startAt = new Date(tTime[items[0]]);
      // (b) the quiz, predicted from the state frozen at its start, before any of its answers.
      if (attemptNo >= 1) {
        const ktPs = items.map((i) => { const st = states.get(qSkill.get(tQ[i])!); return pCorrect(st ? masteryNow(st, startAt) : params.L0); });
        const qPs = items.map((i) => qAcc(tQ[i]));
        const actual = (100 * items.reduce((a, i) => a + tY[i], 0)) / items.length;
        const run = seen ? (right + 2 * globalAcc) / (seen + 2) : globalAcc;
        const fitPs = items.map((i) => { const sk = qSkill.get(tQ[i])!; const pf = fit.paramsOf(sk); const st = statesF.get(sk); return pCorrectFit(pf, st ? masteryNow(st, startAt) : pf.L0); });
        const blendPs = fitPs.map((pf, x) => blend(pf, qPs[x], run));
        const mean = (a: number[]) => (100 * a.reduce((s2, v) => s2 + v, 0)) / a.length;
        const preds: Record<Model, number> = {
          kt: mean(ktPs),
          ktFit: mean(fitPs),
          ktFitDiff: mean(blendPs),
          runningAccuracy: 100 * run,
          questionAccuracy: (100 * qPs.reduce((a, b) => a + b, 0)) / items.length,
          lastQuiz: lastQuiz ?? 100 * run,
        };
        const topicCount = new Map<number, number>();
        for (const i of items) { const t = qTopic.get(tQ[i]); if (t !== undefined) topicCount.set(t, (topicCount.get(t) ?? 0) + 1); }
        const topic = [...topicCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
        for (const m of MODELS) {
          const rng = m === 'kt' ? range80(ktPs) : m === 'ktFit' ? range80(fitPs) : m === 'ktFitDiff' ? range80(blendPs) : m === 'questionAccuracy' ? range80(qPs) : undefined;
          quizAll[m].add(preds[m], actual, rng);
          if (topic !== undefined) holder(quizByTopic, topic, () => new QuizMetric())[m].add(preds[m], actual, rng);
        }
        attempts += 1; usedForQuiz = true;
      }
      // (a) each answer in order: predict, then update.
      let quizRight = 0;
      for (const i of items) {
        const q = tQ[i]; const skill = qSkill.get(q)!; const at = new Date(tTime[i]); const y = tY[i];
        const st = states.get(skill) ?? null;
        const stF = statesF.get(skill) ?? null; const pf = fit.paramsOf(skill);
        const run = seen ? (right + 2 * globalAcc) / (seen + 2) : globalAcc;
        const pFit = pCorrectFit(pf, stF ? masteryNow(stF, at) : pf.L0);
        const pK = kernelStep(kStates, skill, pf, tTime[i], y);
        if (Math.abs(pK - pFit) > kernelVsEngineMax) kernelVsEngineMax = Math.abs(pK - pFit);
        const preds: Record<Model, number> = {
          kt: pCorrect(st ? masteryNow(st, at) : params.L0),
          ktFit: pFit,
          ktFitDiff: blend(pFit, qAcc(q), run),
          runningAccuracy: run,
          questionAccuracy: qAcc(q),
          lastQuiz: lastQuiz !== null ? clipP(lastQuiz / 100) : run,
        };
        for (const m of MODELS) recP[m].push(preds[m]);
        recY.push(y); recSkill.push(skill); recTopic.push(qTopic.get(q) ?? -1);
        const r = applyEvidence(st, params, { at, score: y, confidence: 1, support: 0, formatGuess, errorCause: 'concept', freeResponse: false }, [], { rule, sticky: tuning.sticky });
        states.set(skill, r.state);
        statesF.set(skill, applyEvidence(stF, pf, { at, score: y, confidence: 1, support: 0, formatGuess, errorCause: 'concept', freeResponse: false }, [], { rule, sticky: tuning.sticky }).state);
        right += y; seen += 1; quizRight += y;
      }
      lastQuiz = (100 * quizRight) / items.length;
      attemptNo += 1;
      s = e + 1;
    }
    if (usedForQuiz) quizStudents += 1;
  }
  log(`replayed; quiz attempts scored ${attempts}; fit arithmetic vs engine, max P difference ${kernelVsEngineMax.toExponential(2)}`);
  if (kernelVsEngineMax > 1e-9) throw new Error(`the fit's arithmetic differs from the engine on test answers (${kernelVsEngineMax})`);

  // ---------------------------------------------------------------------------------------------- results
  const metricsFor = (idx: number[] | null) => Object.fromEntries(MODELS.map((m) => {
    const b = new BinMetric();
    if (idx) for (const i of idx) b.add(recP[m][i], recY[i]); else { b.p = recP[m]; b.y = recY; }
    return [m, b.result()];
  })) as Record<Model, ReturnType<BinMetric['result']>>;
  const groupIdx = (keys: number[]) => { const g = new Map<number, number[]>(); keys.forEach((k, i) => { if (k < 0) return; const l = g.get(k); if (l) l.push(i); else g.set(k, [i]); }); return g; };
  const nextRes = metricsFor(null);
  const quizRes = Object.fromEntries(MODELS.map((m) => [m, quizAll[m].result()]));
  const bySkill = groupIdx(recSkill);
  const perSkill = [...bySkill.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 20)
    .map(([id, idx]) => ({ skillId: id, name: subjName.get(id) ?? String(id), ...metricsFor(idx) }));
  const perTopic = [...groupIdx(recTopic).entries()].sort((a, b) => b[1].length - a[1].length).map(([id, idx]) => ({
    topicId: id, name: subjName.get(id) ?? String(id),
    next: metricsFor(idx),
    quiz: quizByTopic.has(id) ? Object.fromEntries(MODELS.map((m) => [m, quizByTopic.get(id)![m].result()])) : null,
  }));
  const skillsUsed = bySkill.size;
  const metrics = {
    generatedAt: new Date().toISOString(),
    engine: { paramVersion: KT_PARAM_VERSION, params, guess: gPred, rule, sticky: tuning.sticky, learnerForgettingUsedInPrediction: false, prerequisites: 'none (Eedi has no prerequisite links)' },
    fit: { ...fit.info, perSkill: fit.info.perSkill.map((x) => ({ name: subjName.get(x.skillId) ?? String(x.skillId), ...x })), testKernelVsEngineMaxPDiff: kernelVsEngineMax },
    data: { answersInFile: allRows, trainStudents: trainStudents.size, trainAnswers: rN, testStudentsInSplit: testStudents.size, testStudentsUsed: byStudent.size, testStudentCap: o.maxTest || null, testAnswersScored: recY.length, testAnswersDroppedUnmappedQuestion: unmapped, testAnswersDroppedNoTime: noTime, quizAttemptsScored: attempts, studentsWithQuizScored: quizStudents, trainGlobalAccuracy: globalAcc },
    split: { seed: o.seed, testShare: o.testShare, by: 'student (seeded hash of UserId)' },
    skills: { level: o.skillLevel, deepestSubjectLevelCounts: Object.fromEntries(leafLevels), questionsWithSeveralDeepestSubjects: multiDeepest, skillsSeenInTest: skillsUsed },
    smoothing: { runningAccuracyPriorWeight: 2, questionAccuracyPriorWeight: 5, prior: 'train global accuracy' },
    nextAnswer: nextRes,
    nextQuiz: quizRes,
    perSkillTop20: perSkill,
    perTopic,
    runtimeSeconds: Math.round((Date.now() - t0) / 1000),
  };
  mkdirSync(o.out, { recursive: true });
  writeFileSync(path.join(o.out, 'eedi_sim_metrics.json'), `${JSON.stringify(metrics, null, 2)}\n`);
  writeFileSync(path.join(o.out, 'EEDI_SIM_REPORT.md'), report(metrics, testUsed));
  log(`wrote ${path.join(o.out, 'EEDI_SIM_REPORT.md')}`);
}

// ------------------------------------------------------------------------------------------------ report

const f3 = (v: number | null | undefined) => (v === null || v === undefined ? 'n/a' : v.toFixed(3));
const f2 = (v: number | null | undefined) => (v === null || v === undefined ? 'n/a' : v.toFixed(2));
const f1 = (v: number | null | undefined) => (v === null || v === undefined ? 'n/a' : v.toFixed(1));
const pc = (v: number | null | undefined) => (v === null || v === undefined ? 'n/a' : `${(100 * v).toFixed(0)}%`);
const sgn = (v: number, d: number) => `${v >= 0 ? '+' : ''}${v.toFixed(d)}`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function report(m: any, testUsed: number): string {
  const L: string[] = [];
  const na = m.nextAnswer; const nq = m.nextQuiz; const ft = m.fit;
  const bestOf = (models: Model[], v: (k: Model) => number | null, higher: boolean) => models.reduce((a, b) => {
    const va = v(a); const vb = v(b);
    if (vb === null) return a; if (va === null) return b;
    return higher ? (vb > va ? b : a) : (vb < va ? b : a);
  });
  const bestAuc = bestOf([...MODELS], (k) => na[k].auc, true);
  const bestLl = bestOf([...MODELS], (k) => na[k].logLoss, false);
  const bestQuiz = bestOf([...MODELS], (k) => nq[k].maePct, false);
  const baseAuc = bestOf(BASELINES, (k) => na[k].auc, true);
  const baseQuiz = bestOf(BASELINES, (k) => nq[k].maePct, false);
  const n0 = (v: number) => v.toLocaleString('en-US');

  L.push('# Eedi offline check of our knowledge-tracing engine', '');
  L.push(`Generated ${m.generatedAt}. Free, CPU only: no neural model, no paid service; BKT settings fitted on training students by grid search. Script: \`backend/src/scripts/eediSim.ts\`; raw numbers: \`eedi_sim_metrics.json\`. Run time ${Math.round(m.runtimeSeconds / 60)} min.`, '');
  L.push('## What was run', '');
  L.push(`- Data: public Eedi NeurIPS 2020 Education Challenge, tasks 1-2 (${n0(m.data.answersInFile)} answers).`);
  L.push(`- Split by student, seed ${m.split.seed}: ${n0(m.data.trainStudents)} training students (fits and baseline 2 only), ${n0(m.data.testStudentsInSplit)} test students${m.data.testStudentCap ? `, of which ${n0(testUsed)} sampled` : ''}. Every number below is on test students.`);
  L.push(`- Scored: ${n0(m.data.testAnswersScored)} test answers; ${n0(m.data.quizAttemptsScored)} quiz attempts (each student's second attempt onward).`);
  L.push(`- Skills: Eedi's ${m.skills.level === 'leaf' ? 'deepest (leaf) subjects' : `level-${m.skills.level} subjects`}; ${m.skills.skillsSeenInTest} skills seen in test. One skill per question.`);
  L.push(`- KT, live defaults: L0 ${m.engine.params.L0}, T ${m.engine.params.T}, S ${m.engine.params.S}, H ${m.engine.params.H} days, guess ${m.engine.guess}. P(correct) = P(L)(1-S) + (1-P(L))G, P(L) decayed to the answer time.`);
  L.push(`- KT, fitted: the same engine functions with per-skill L0, T, S, G fitted on training students (see below).`);
  L.push(`- KT, fitted + difficulty: logit(p) = ${f2(ft.blend.weights.intercept)} + ${f2(ft.blend.weights.ktFitted)} logit(KT fitted) + ${f2(ft.blend.weights.questionAccuracy)} logit(question accuracy) + ${f2(ft.blend.weights.runningAccuracy)} logit(student running accuracy), fitted on ${n0(ft.blend.trainingAnswers)} training answers.`);
  L.push('- Quiz: the state at the quiz start predicts every question; point = mean P(correct), 80% range from independent per-question answers.', '');

  L.push('## Next answer', '');
  L.push('| Model | AUC (higher better) | Log-loss (lower better) | Brier (lower better) | Mean predicted |', '|---|---|---|---|---|');
  for (const k of MODELS) L.push(`| ${MODEL_LABEL[k]} | ${f3(na[k].auc)} | ${f3(na[k].logLoss)} | ${f3(na[k].brier)} | ${pc(na[k].meanP)} |`);
  L.push('', `Actual share right: ${pc(na.kt.accuracy)}.`, '');

  L.push('## Next quiz score', '');
  L.push('| Model | MAE, points (lower better) | 80% range coverage | Mean range width, points |', '|---|---|---|---|');
  for (const k of MODELS) L.push(`| ${MODEL_LABEL[k]} | ${f1(nq[k].maePct)} | ${nq[k].coverage80 === null ? 'n/a' : pc(nq[k].coverage80)} | ${f1(nq[k].meanRangeWidthPct)} |`);

  L.push('', '## Fitted settings', '');
  const d = ft.perSkillDistribution;
  L.push(`- Method: maximum likelihood by grid search (coarse grid, then coordinate sweeps on fine grids) with the engine's own update and forgetting; G <= ${ft.bounds.G[1]}, S <= ${ft.bounds.S[1]}, T ${ft.bounds.T[0]}-${ft.bounds.T[1]}. ${n0(ft.answersUsedForSkillFits)} of ${n0(ft.trainingAnswers)} training answers used (at most ${n0(ft.capPerSkill)} per skill, whole student sequences, students in a seeded order).`);
  L.push(`- Starting half-life H (global, pooled log-loss): ${ft.halfLifeByPooledLogLoss.map((r: { H: number; logLoss: number }) => `${r.H} d ${r.logLoss.toFixed(4)}`).join(', ')}. Chosen: ${ft.H} days${ft.H === 180 ? ' (the engine maximum: forgetting barely helps)' : ''}. The engine still halves H after a wrong answer and doubles it after a right one.`);
  L.push(`- Global: L0 ${ft.global.L0}, T ${ft.global.T}, S ${ft.global.S}, G ${ft.global.G}.`);
  L.push(`- Per skill: ${ft.skillsFitted} skills fitted, ${ft.skillsOnGlobal} on the global values (< ${ft.minAnswersPerSkill} training answers). 10th / median / 90th percentile: L0 ${d.L0.p10} / ${d.L0.median} / ${d.L0.p90}; T ${d.T.p10} / ${d.T.median} / ${d.T.p90}; S ${d.S.p10} / ${d.S.median} / ${d.S.p90}; G ${d.G.p10} / ${d.G.median} / ${d.G.p90}.`);
  L.push(`- At the fit caps: ${ft.atFitBounds.sAtMax} skills with S = ${ft.bounds.S[1]}, ${ft.atFitBounds.gAtMax} with G = ${ft.bounds.G[1]}. Outside the engine's stored bounds (S <= ${ft.outsideEngineBounds.engineS[1]}, G <= ${ft.outsideEngineBounds.engineG[1]}): ${ft.outsideEngineBounds.sAbove} skills on S, ${ft.outsideEngineBounds.gAbove} on G.`);

  L.push('', '## Per top-level topic', '');
  L.push('| Topic | Answers | AUC defaults | AUC fitted | AUC fitted + diff. | AUC best baseline | Quiz MAE defaults | fitted | fitted + diff. | best baseline |', '|---|---|---|---|---|---|---|---|---|---|');
  for (const t of m.perTopic) {
    const bA = Math.max(...BASELINES.map((k) => t.next[k].auc ?? 0));
    const bQ = t.quiz ? Math.min(...BASELINES.map((k) => t.quiz[k].maePct ?? Infinity)) : null;
    const q = (k: Model) => (t.quiz ? f1(t.quiz[k].maePct) : 'n/a');
    L.push(`| ${t.name} | ${n0(t.next.kt.n)} | ${f3(t.next.kt.auc)} | ${f3(t.next.ktFit.auc)} | ${f3(t.next.ktFitDiff.auc)} | ${f3(bA)} | ${q('kt')} | ${q('ktFit')} | ${q('ktFitDiff')} | ${bQ === null || !Number.isFinite(bQ) ? 'n/a' : f1(bQ)} |`);
  }
  L.push('', '## Top 20 skills by volume (next answer AUC)', '');
  L.push('| Skill | Answers | Defaults | Fitted | Fitted + diff. | Running acc. | Question acc. | Last quiz |', '|---|---|---|---|---|---|---|---|');
  for (const s of m.perSkillTop20) L.push(`| ${s.name} | ${n0(s.kt.n)} | ${f3(s.kt.auc)} | ${f3(s.ktFit.auc)} | ${f3(s.ktFitDiff.auc)} | ${f3(s.runningAccuracy.auc)} | ${f3(s.questionAccuracy.auc)} | ${f3(s.lastQuiz.auc)} |`);

  // Plain takeaways, written from the numbers.
  L.push('', '## Plain takeaways', '');
  const dA = (na.ktFit.auc ?? 0) - (na.kt.auc ?? 0); const dQ = (nq.ktFit.maePct ?? 0) - (nq.kt.maePct ?? 0);
  L.push(`- Fitting the settings ${dA > 0.005 || dQ < -0.5 ? 'helped' : dA < -0.005 || dQ > 0.5 ? 'made things worse' : 'changed little'}: AUC ${f3(na.kt.auc)} -> ${f3(na.ktFit.auc)} (${sgn(dA, 3)}), log-loss ${f3(na.kt.logLoss)} -> ${f3(na.ktFit.logLoss)}, quiz MAE ${f1(nq.kt.maePct)} -> ${f1(nq.ktFit.maePct)} points, 80% range coverage ${pc(nq.kt.coverage80)} -> ${pc(nq.ktFit.coverage80)}.`);
  const calib = (k: Model) => { const gap = (na[k].meanP ?? 0) - (na[k].accuracy ?? 0); return Math.abs(gap) < 0.02 ? 'close to actual' : gap < 0 ? 'still too low' : 'too high'; };
  L.push(`- Average prediction: defaults ${pc(na.kt.meanP)}, fitted ${pc(na.ktFit.meanP)}, fitted + difficulty ${pc(na.ktFitDiff.meanP)}, against ${pc(na.kt.accuracy)} actual (fitted: ${calib('ktFit')}).`);
  const gapA = (na.ktFitDiff.auc ?? 0) - (na[baseAuc].auc ?? 0); const gapQ = (nq.ktFitDiff.maePct ?? 0) - (nq[baseQuiz].maePct ?? 0);
  L.push(`- Adding question difficulty and the student's running accuracy: AUC ${f3(na.ktFitDiff.auc)}, quiz MAE ${f1(nq.ktFitDiff.maePct)} points. That is ${gapA > 0 ? `${gapA.toFixed(3)} AUC ahead of` : `${(-gapA).toFixed(3)} AUC behind`} the best baseline on AUC (${MODEL_LABEL[baseAuc]}, ${f3(na[baseAuc].auc)}) and ${gapQ < 0 ? `${(-gapQ).toFixed(1)} points better than` : `${gapQ.toFixed(1)} points worse than`} the best baseline on quiz scores (${MODEL_LABEL[baseQuiz]}, ${f1(nq[baseQuiz].maePct)}).`);
  const w = ft.blend.weights;
  const parts = [['KT fitted', w.ktFitted], ['question accuracy', w.questionAccuracy], ['running accuracy', w.runningAccuracy]] as [string, number][];
  const top = parts.reduce((a, b) => (Math.abs(b[1]) > Math.abs(a[1]) ? b : a));
  L.push(`- In the blend the largest weight is on ${top[0]} (${f2(top[1])}; all three inputs are on the same logit scale). Best overall: AUC ${MODEL_LABEL[bestAuc]}, log-loss ${MODEL_LABEL[bestLl]}, quiz ${MODEL_LABEL[bestQuiz]}.`);
  if (ft.outsideEngineBounds.sAbove || ft.outsideEngineBounds.gAbove) L.push(`- Shipping these settings as they are would need wider engine bounds: ${ft.outsideEngineBounds.sAbove} skills fit S above ${ft.outsideEngineBounds.engineS[1]} and ${ft.outsideEngineBounds.gAbove} fit G above ${ft.outsideEngineBounds.engineG[1]}.`);

  L.push('', '## Limits', '');
  L.push('- Settings and blend weights are fitted on training students and scored on other (test) students; the blend\'s KT input on training students is in-sample for the KT settings.');
  L.push(`- Eedi questions are 4-option multiple choice from UK maths; one skill per question (${m.skills.questionsWithSeveralDeepestSubjects} questions list more than one deepest subject; the first is used); no prerequisites, no hints, no tutor turns.`);
  L.push('- A quiz attempt is a run of the same QuizId in the student\'s time order. Within a quiz, next-answer predictions update after each answer; the quiz-score prediction does not.');
  L.push('- The 80% range assumes answers are independent given the predictions; a discrete score makes the range a little wider than 80%.');
  L.push('- Grid search finds a good point on the grid, not the exact optimum. Running accuracy is smoothed toward the training average with prior weight 2, question accuracy with weight 5.');
  L.push('');
  return L.join('\n');
}

if (require.main === module) {
  main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
}

export { range80, auc, hash32, bucketLogLik, kernelStep, gridFit, logisticIrls };
