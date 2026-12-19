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
// Richer models (see trainNewModels; all CPU, plain TypeScript, eediGbdt.ts): 29 features per answer from earlier answers only;
// a standardised logistic regression and gradient-boosted trees on them (training students, part A), and a direct quiz-score
// model (boosted trees for the median and the 10th/90th percentile of the quiz percentage, range calibrated by split conformal)
// on quiz attempts of other training students (part B). Noise floor (noiseFloor): for each test attempt, the exact
// E|S - E S| of the quiz score S under the boosted trees' per-question probabilities (Poisson-binomial), by quiz length and for
// other test lengths, plus a model-free split-half check and a parallel-quiz check.
// Longer tests (report section "Longer tests"): Eedi attempts with 15+ and 20+ questions; tests built from real answers (the next
// 20 or 40 answers in a quiz's main top-level topic within 14 days of a quiz start, non-overlapping, predicted from the state
// frozen at the start); and, if --assist-metrics points to assistSim.ts's output, ASSISTments 2009-2010 assignments.
// Live-feature model: boosted trees on the 15 features ENARA can compute live (LIVE_FEATS), at most 150 trees of depth 5,
// exported with its feature order and recipes to <out>/eedi_gbdt_model.json (exportLiveModel) and checked after a JSON round trip.
// Range fix (report section "Range fix", eediRange.ts): the old 80% range assumes independent answers. On part-B training students
// (quiz attempts and built tests) it fits (b) a shared per-assessment logit shift u ~ Normal(0, sigma^2), sigma by history bucket
// and by kind (one sitting / over days), by maximum likelihood with Gauss-Hermite quadrature, and (c) residual quantiles around the
// median by length; compares (a), (b), (c) on test students, and exports the live model's sigma table (rangeShift in the JSON).
//
// Improvements (report section "Improvements", eediBoost.ts): 15 more features per answer (ability-adjusted question easiness,
// online Elo-style ratings overall / per topic / per skill, decayed accuracies by answers and by days, a difficulty-adjusted
// residual, PFA counts, last 3 quiz scores, hours since the topic was last seen); a small search over tree settings (judged on
// held-out training students); improved boosted trees and improved live-feature trees on them; direct test-score models for
// quiz attempts and for built 20/40-question tests (part B, assessment-level features, median + 10th/90th percentile, 80% range
// by split conformal); shared-shift sigma for the improved trees; the noise floor from the improved trees per test kind. The old
// models are kept and stay in every table. The improved live-feature trees replace the export only if they beat the old ones on
// test students.
//
// Cold start (report section "Improvements", cold-start rows; eediClass.ts): class features from the OTHER students of the
// question's class (GroupId), only their answers strictly before the prediction time (DateAnswered; the student left out, checked
// by brute force on sampled answers): class accuracy overall / per top-level topic / per skill with counts, the classmates' mean
// overall rating (a separate rating pass over all students) and how many answered, and the student's accuracy shrunk toward the
// class's ((right + k class rate) / (n + k), k by a small grid on training students). Added to the improved trees, the improved
// live-feature trees and the direct test-score models as new "cold-start" models (the others stay); the cold-start live-feature
// trees take the export only if they beat the current choice on held-out training students. Report rows by the student's earlier
// answers (0-19, 20-99, 100+) and for first quiz attempts.
//
// Skills: each question's deepest subject in Eedi's tree (level 3 = leaf in the public files) or --skill-level 2. Top-level
// topic: the question's level-1 subject. Eedi has no prerequisite links, so T and L0 are not prerequisite-scaled.
//
// Usage (from backend/): npx tsx src/scripts/eediSim.ts --data <folder with the Eedi csv files> [--out ../docs/tutor]
//          [--seed 2020] [--test-share 0.2] [--max-test-students 0 (all)] [--skill-level leaf|3|2]
//          [--fit-cap 60000 (training answers per skill for the fit)] [--blend-rows 3000000 (training rows for the blend)]
//          [--gbdt-rows 3000000 (part-A rows for the new answer models)] [--gbdt-rounds 300] [--quiz-share 0.25 (part B share of
//          training students)] [--quiz-rows 300000 (part-B quiz attempts)]
//          [--tune-rows 400000 (part-A rows for the settings search)] [--tune-seconds 45 (cap per searched setting)]
//          [--gb2-rounds 300] [--gb2-seconds 360 (time cap of the improved trees' fit; the live-feature ones get half)]
//          [--gb3-seconds 180 (time cap of the cold-start correction trees; the cold-start live-feature ones get half)]
//          [--assist-metrics <assist_sim_metrics.json from assistSim.ts; its section is added to the report if the file exists>]
//        or: npx tsx src/scripts/eediSim.ts --report-only <eedi_sim_metrics.json> [--out <folder>] (re-writes the report)
// Files used (found anywhere under --data): train_task_1_2.csv, answer_metadata_task_1_2.csv,
// question_metadata_task_1_2.csv, subject_metadata.csv.
// Writes <out>/EEDI_SIM_REPORT.md, <out>/eedi_sim_metrics.json and <out>/eedi_gbdt_model.json.

import { createReadStream, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'fs';
import path from 'path';
import { createInterface } from 'readline';
import { applyEvidence, guessEffective, masteryNow, type SkillState } from '../services/kt/engine';
import { guessFor, resolveParams, KT_BOUNDS, KT_PARAM_VERSION, type KtParams } from '../services/kt/params';
import { ktTuning, ruleFor } from '../services/kt/config';
import { ITEM_FORMAT_SEED } from '../data/kt/itemFormats';
import { fitGbdt, gbdtProb, gbdtRaw, rng32, scoreStats, stackGbdt, type Gbdt } from './eediGbdt';
import { DECAY, RATING_K, decayFactor, directPredict, easinessOf, fitDirect, fitEasiness, kOf, ownEasinessSums, tuneGbdt, type Easiness, type TuneConfig } from './eediBoost';
import { ClassIndex, OwnTally, checkClassIndex, classFeat, fitShrinkK, shrunk, type ClassCount, type ClassEvents, type ClassFeat } from './eediClass';
import { AssessStore, GH, GH_POINTS, HIST_EDGES, RangeRec, clip100, distSummary, fitSigmaTable, histLabel, residualQuantiles, sampleForFit, shiftDist, sigmaOf, storedMedian, type SigmaTable } from './eediRange';

// ------------------------------------------------------------------------------------------------ options

interface Opts { data: string; out: string; seed: number; testShare: number; maxTest: number; skillLevel: 'leaf' | '3' | '2'; fitCap: number; blendRows: number; gbdtRows: number; gbdtRounds: number; quizShare: number; quizRows: number; tuneRows: number; tuneSeconds: number; gb2Rounds: number; gb2Seconds: number; gb3Seconds: number; assistMetrics: string | null }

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
    gbdtRows: Number(get('gbdt-rows', '3000000')),
    gbdtRounds: Number(get('gbdt-rounds', '300')),
    quizShare: Number(get('quiz-share', '0.25')),
    quizRows: Number(get('quiz-rows', '300000')),
    tuneRows: Number(get('tune-rows', '400000')),
    tuneSeconds: Number(get('tune-seconds', '45')),
    gb2Rounds: Number(get('gb2-rounds', '300')),
    gb2Seconds: Number(get('gb2-seconds', '360')),
    gb3Seconds: Number(get('gb3-seconds', '180')),
    assistMetrics: get('assist-metrics') ? path.resolve(get('assist-metrics')!) : null,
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
  return { paramsOf, blendW: lr.w, info, csr: { users, off, order, cnt } };
}

// ------------------------------------------------------------------------------------------------ richer models (features)
// Features per answer, all from EARLIER answers only (the student's own history before the answer, question and quiz statistics
// from training students). On training students, question and quiz accuracy leave the student out (all of the student's own
// answers to that question or quiz are removed), so a row never sees its own answer or the student's other attempts at it.
// "Frozen" mode gives the features of a quiz question as at the quiz start: nothing of the attempt is known yet, which is
// exactly what the first question of every attempt looks like in training, so the same model serves both uses.

const FEAT_NAMES = [
  'KT fitted P(correct)', 'KT fitted P(L)', 'question accuracy (train)', 'question answers (train)', 'student running accuracy',
  'student answers so far', 'skill accuracy (student)', 'skill answers (student)', 'area accuracy (student)', 'area answers (student)',
  'topic accuracy (student)', 'topic answers (student)', 'last 5 accuracy', 'last 10 accuracy', 'last 20 accuracy',
  'hours since last answer on skill', 'hours since last answer', 'answer streak', 'same question before', 'quiz accuracy (train)',
  'quiz length', 'earlier attempts at this quiz', 'last quiz score', 'mean past quiz score', 'spread of past quiz scores',
  'past quizzes', 'answers so far in this attempt', 'accuracy so far in this attempt', 'days since last quiz',
] as const;
const NF = FEAT_NAMES.length;
/**
 * Improvement features (eediBoost.ts; report section "Improvements"), all from earlier answers only, appended after FEAT_NAMES:
 * ability-adjusted question easiness (training students, leave-student-out on training rows), online ability ratings (Elo-style)
 * overall / per top-level topic / per skill and the P(right) they expect, decayed accuracies (by answers and by days), a
 * difficulty-adjusted residual, PFA counts per skill, the mean of the last 3 quiz scores and hours since the last answer in the topic.
 */
const EXT_NAMES = [
  'question easiness (ability-adjusted, train)', 'ability rating (overall)', 'ability rating (topic)', 'ability rating (skill)',
  'rating expected P(correct)', 'decayed accuracy (10-answer half-life)', 'decayed accuracy (50-answer half-life)',
  'decayed accuracy (3-day half-life)', 'decayed accuracy (30-day half-life)', 'decayed topic accuracy (20-answer half-life)',
  'difficulty-adjusted residual (30-answer half-life)', 'skill rights (PFA)', 'skill wrongs (PFA)', 'mean of last 3 quiz scores',
  'hours since last answer in topic',
] as const;
const NE = EXT_NAMES.length;
/** Row width of the feature buffers: the old 29 features first (the old models read only those), then the improvement features. */
const NX = NF + NE;
const ALL_FEAT_NAMES = [...FEAT_NAMES, ...EXT_NAMES] as const;
const EXT_QUIZ_ONLY = [NF + 13]; // mean of the last 3 quiz scores: depends on Eedi's quiz design

/**
 * Features ENARA can compute live from its own answer log (indices into FEAT_NAMES), for the exported restricted model
 * (docs/tutor/eedi_gbdt_model.json). No quiz-structure or past-quiz features: those depend on Eedi's quiz design.
 */
const LIVE_FEATS = [0, 2, 3, 4, 5, 6, 7, 10, 11, 12, 13, 14, 15, 16, 17] as const;
const NLF = LIVE_FEATS.length;
/** How each live feature is computed (g0 = prior accuracy; logit clipped to [1e-4, 1 - 1e-4]; counts as ln(1 + n)). */
const LIVE_FEAT_HOW: Record<number, string> = {
  0: 'logit(P(correct)) from our KT engine for the question\'s skill at answer time: P(L)(1-S) + (1-P(L)) min(G, 1-S), P(L) decayed toward L0 with the engine half-life. In this file the KT settings are the Eedi-fitted per-skill ones; live ENARA settings differ, so this input will be shifted until ENARA fits its own.',
  2: 'logit((right + 5 g0) / (answers + 5)) for the question over other students (Eedi: training students; never the student\'s own answers).',
  3: 'ln(1 + answers to the question by other students).',
  4: 'logit((right + 2 g0) / (seen + 2)) over all the student\'s earlier answers; g0 if none.',
  5: 'ln(1 + number of the student\'s earlier answers).',
  6: 'logit((right + 2 g0) / (n + 2)) over the student\'s earlier answers on the question\'s skill (leaf subject); g0 if none.',
  7: 'ln(1 + student\'s earlier answers on the skill).',
  10: 'logit((right + 2 g0) / (n + 2)) over the student\'s earlier answers in the question\'s top-level topic; g0 if none.',
  11: 'ln(1 + student\'s earlier answers in the topic).',
  12: '(right in the last m answers + g0) / (m + 1), m = min(5, answers so far); plain share, not logit.',
  13: 'same with the last 10 answers.',
  14: 'same with the last 20 answers.',
  15: 'ln(1 + hours since the student\'s last answer on the skill); -1 if none.',
  16: 'ln(1 + hours since the student\'s last answer on anything); -1 if none.',
  17: 'signed run of the latest equal answers: +k after k right in a row, -k after k wrong in a row, clipped to [-20, 20]; 0 before any answer.',
};
const toLive = (x: Float32Array, o: number, out: Float32Array, oo = 0) => { for (let i = 0; i < NLF; i += 1) out[oo + i] = x[o + LIVE_FEATS[i]]; return out; };
/** New live-feature model: the old live features plus every improvement feature ENARA can compute from its own answer log. */
const LIVE2_FEATS = [...LIVE_FEATS, ...Array.from({ length: NE }, (_, k) => NF + k).filter((i) => !EXT_QUIZ_ONLY.includes(i))];
const NLF2 = LIVE2_FEATS.length;
const toLive2 = (x: Float32Array, o: number, out: Float32Array, oo = 0) => { for (let i = 0; i < NLF2; i += 1) out[oo + i] = x[o + LIVE2_FEATS[i]]; return out; };
const EXT_HOW: Record<number, string> = {
  [NF + 0]: 'b_q: the question\'s easiness on the logit scale, adjusted for who answered it: P(right) = sigmoid(c + theta_u + b_q), c = logit(g0), fitted on other students by 3 alternating Newton steps (b-step, ability step, b-step; ridge 5 on b, 2 on theta; theta started at logit of the student\'s smoothed accuracy - c). 0 for an unseen question.',
  [NF + 1]: 'theta_all: online rating. Before each answer P = sigmoid(c + b_q + theta_all + theta_topic + theta_skill); after it theta_all += K(n) (y - P) with K(n) = max(0.05, 0.6 / (1 + n / 20)), n = the student\'s earlier answers. 0 at the start.',
  [NF + 2]: 'theta_topic for the question\'s top-level topic: same update with K = max(0.05, 0.5 / (1 + n_topic / 20)).',
  [NF + 3]: 'theta_skill for the question\'s skill: same update with K = max(0.08, 0.4 / (1 + n_skill / 10)).',
  [NF + 4]: 'c + b_q + theta_all + theta_topic + theta_skill (the logit of the rating\'s P(right)).',
  [NF + 5]: '(S + g0) / (W + 1), S and W the right answers and answers weighted 2^(-k / 10) for the k-th latest answer (k = 0 latest).',
  [NF + 6]: 'same with half-life 50 answers.',
  [NF + 7]: 'same weighted by age: 2^(-days old / 3), ages counted to the moment of the prediction.',
  [NF + 8]: 'same with half-life 30 days.',
  [NF + 9]: 'same as the 10-answer one, over the student\'s answers in the question\'s top-level topic, half-life 20 answers.',
  [NF + 10]: 'R / (W + 1): R = sum over earlier answers of (y - sigmoid(c + b_q)) weighted 2^(-k / 30), W the weights (how much better than the question difficulty says).',
  [NF + 11]: 'ln(1 + the student\'s right answers on the skill).',
  [NF + 12]: 'ln(1 + the student\'s wrong answers on the skill).',
  [NF + 14]: 'ln(1 + hours since the student\'s last answer in the question\'s top-level topic); -1 if none.',
};
const LIVE2_HOW = (i: number) => (i < NF ? LIVE_FEAT_HOW[i] : EXT_HOW[i]);
const live2MaxTrees = (info: { improved: { liveBoostedTrees: { maxRounds: number } } }) => info.improved.liveBoostedTrees.maxRounds;
/**
 * Cold-start features (eediClass.ts; report section "Improvements", "Cold start"), appended after the improvement features: from
 * the answers of OTHER students in the question's class (Eedi GroupId) strictly before the prediction time (the student left out):
 * the class's smoothed accuracy overall, in the question's top-level topic and on its skill, with the count behind each, the
 * classmates' mean ability rating and how many classmates answered; and the student's own accuracy (overall, and in the topic)
 * shrunk toward the class's, (right + k class rate) / (n + k), k fitted on training students. A student with few answers then
 * leans on the class.
 */
const CLASS_NAMES = [
  'class accuracy (classmates, earlier)', 'class answers (classmates, earlier)', 'class topic accuracy (classmates)', 'class topic answers (classmates)',
  'class skill accuracy (classmates)', 'class skill answers (classmates)', 'class mean ability rating (classmates)', 'classmates seen',
  'student accuracy shrunk to class', 'student topic accuracy shrunk to class topic',
] as const;
const NC = CLASS_NAMES.length;
/** Row width of the feature buffers: old 29, improvement 15, cold-start 10 (each model reads its own first columns). */
const NW = NX + NC;
const ALL3_NAMES = [...ALL_FEAT_NAMES, ...CLASS_NAMES] as const;
/** Cold-start live-feature model: the improved live features plus every class feature (ENARA can compute class averages live). */
const LIVE3_FEATS = [...LIVE2_FEATS, ...Array.from({ length: NC }, (_, k) => NX + k)];
const NLF3 = LIVE3_FEATS.length;
const toLive3 = (x: Float32Array, o: number, out: Float32Array, oo = 0) => { for (let i = 0; i < NLF3; i += 1) out[oo + i] = x[o + LIVE3_FEATS[i]]; return out; };
const CLASS_HOW: Record<number, string> = {
  [NX + 0]: 'logit((R + 5 g0) / (N + 5)): R right out of N answers given by the OTHER students of the question\'s class strictly before now (the student\'s own answers removed). ENARA can keep these class totals live (class = the teaching group the assignment was set to).',
  [NX + 1]: 'ln(1 + N), N as above.',
  [NX + 2]: 'same as the class accuracy, counting only classmates\' answers in the question\'s top-level topic.',
  [NX + 3]: 'ln(1 + classmates\' earlier answers in the topic).',
  [NX + 4]: 'same as the class accuracy, counting only classmates\' answers on the question\'s skill.',
  [NX + 5]: 'ln(1 + classmates\' earlier answers on the skill).',
  [NX + 6]: 'mean over the classmates who answered before now of their latest overall rating theta: a separate rating per student, theta += K(n) (y - sigmoid(c + b_q + theta)) after each answer, K(n) = max(0.05, 0.6 / (1 + n / 20)), b_q the question easiness, c = logit(g0); 0 if no classmate yet.',
  [NX + 7]: 'ln(1 + number of classmates who answered before now).',
  [NX + 8]: 'logit((r + k p) / (n + k)): r right out of n of the student\'s own earlier answers (all classes), p the class accuracy above as a share, k fitted on training students (kShrink in this file).',
  [NX + 9]: 'logit((r + k p) / (n + k)) over the student\'s earlier answers in the question\'s top-level topic toward the class topic accuracy, k = kShrinkTopic in this file.',
};
const LIVE3_HOW = (i: number) => (i < NX ? LIVE2_HOW(i) : CLASS_HOW[i]);
/** Test-level cold-start features for the cold-start direct test-score models (appended after ASSESS_FEAT_NAMES). */
const ASSESS3_EXTRA = [
  'cold-start trees: mean P(correct)', 'cold-start trees: median score', 'cold-start trees: score spread', 'class accuracy (test class)', 'class answers (test class)',
  'class accuracy (main topic)', 'class mean ability rating', 'classmates seen', 'student accuracy shrunk to class', 'mean class skill accuracy over test questions',
] as const;
const DF_FAST = decayFactor(DECAY.fastAnswers); const DF_SLOW = decayFactor(DECAY.slowAnswers); const DF_TOPIC = decayFactor(DECAY.topicAnswers); const DF_RES = decayFactor(DECAY.residualAnswers);

/** Assessment-level features for the direct test-score models (quizzes and built tests); scores in points 0-100. */
const ASSESS_FEAT_NAMES = [
  'new trees: mean P(correct)', 'new trees: median score', 'new trees: score spread', 'old trees: mean P(correct)', 'new live-feature trees: mean P(correct)',
  'KT fitted + difficulty: mean P(correct)', 'student running accuracy', 'decayed accuracy (10 answers)', 'decayed accuracy (50 answers)',
  'decayed accuracy (3 days)', 'decayed accuracy (30 days)', 'accuracy trend (10 minus 50 answers)', 'ability rating (overall)',
  'ability rating (main topic)', 'topic accuracy (main topic)', 'topic answers (main topic)', 'difficulty-adjusted residual', 'mean past quiz score',
  'mean of last 3 quiz scores', 'last quiz score', 'past quizzes', 'days since last quiz', 'student answers so far', 'hours since last answer',
  'mean question easiness', 'spread of question easiness', 'mean question accuracy (train)', 'distinct skills in test', 'share of test skills practised',
  'mean ln(1 + skill answers) over test questions', 'mean skill accuracy over test questions', 'questions in test', 'quiz accuracy (train)',
  'earlier attempts at this quiz', 'last score on this quiz',
] as const;
const NAS = ASSESS_FEAT_NAMES.length;
const NAS3 = NAS + ASSESS3_EXTRA.length;
const ASSESS3_NAMES = [...ASSESS_FEAT_NAMES, ...ASSESS3_EXTRA] as const;

const QUIZ_FEAT_NAMES = [
  'boosted trees: mean P(correct)', 'boosted trees: median score', 'boosted trees: score spread', 'rich logistic: mean P(correct)',
  'KT fitted + difficulty: mean P(correct)', 'student running accuracy', 'mean past quiz score', 'spread of past quiz scores',
  'last quiz score', 'past quizzes', 'days since last quiz', 'quiz accuracy (train)', 'quiz length', 'earlier attempts at this quiz',
  'mean question accuracy (train)', 'last score on this quiz',
] as const;
const NQF = QUIZ_FEAT_NAMES.length;

interface FeatCtx {
  paramsOf: (skill: number) => KtParams & { G: number };
  qSkill: Map<number, number>; qArea: Map<number, number>; qTopic: Map<number, number>;
  qRight: Map<number, number>; qTotal: Map<number, number>; quizRight: Map<number, number>; quizTotal: Map<number, number>;
  g0: number;
  /** Ability-adjusted question easiness (eediBoost.ts), fitted on training students. */
  ez: Easiness;
  /** Cold start (eediClass.ts): class index over every student's answers, and the shrink weights (fitted on training students). */
  cls: { ix: ClassIndex; k: number; kTopic: number } | null;
}
type Own = { q: Map<number, [number, number]>; quiz: Map<number, [number, number]>; ez?: Map<number, [number, number]> };
interface Acc { r: number; n: number; last: number }

const l1p = (v: number) => Math.log1p(Math.max(0, v));

/** One student's running state for the rich features. */
class FeatState {
  kStates = new Map<number, KState>();
  right = 0; seen = 0;
  sk = new Map<number, Acc>(); ar = new Map<number, Acc>(); tp = new Map<number, Acc>();
  ring = new Uint8Array(32); ringN = 0;
  lastT = NaN; streak = 0;
  seenQ = new Map<number, number>();
  qsN = 0; qsSum = 0; qsSq = 0; lastQuiz = -1; lastQuizEnd = NaN;
  quizAttempts = new Map<number, { n: number; last: number }>();
  curQuiz = -1; curLen = 0; aSeen = 0; aRight = 0;
  // Improvement features (EXT_NAMES): ratings, decayed accuracies ([weighted right, weight]), last 3 quiz scores.
  thA = 0; thT = new Map<number, [number, number]>(); thS = new Map<number, [number, number]>();
  ewF: [number, number] = [0, 0]; ewS: [number, number] = [0, 0]; ewR: [number, number] = [0, 0];
  dF: [number, number] = [0, 0]; dS: [number, number] = [0, 0]; dLast = NaN;
  tpEw = new Map<number, [number, number]>();
  q3: number[] = [];
  // Cold start: the student's own answers per class (left out of the class numbers), the current attempt's class, and the inputs
  // of the two shrunk features at the last features() call (for fitting k on training rows).
  ot = new OwnTally(); curGroup = -1;
  private cc: ClassCount = { n: 0, r: 0, rat: 0, users: 0 };
  cf: ClassFeat = { acc: 0, n: 0, tAcc: 0, tN: 0, sAcc: 0, sN: 0, rating: 0, users: 0 };
  shrinkIn = new Float32Array(6);
  constructor(private ctx: FeatCtx, private own: Own | null) {}

  /** Class numbers of class g for question q at time t (own answers before t left out); defaults when there is no class. */
  classAt(g: number, topic: number, skill: number, t: number): ClassFeat {
    const c = this.ctx.cls;
    if (!c || g < 0) { const f = this.cf; f.acc = this.ctx.g0; f.n = 0; f.tAcc = this.ctx.g0; f.tN = 0; f.sAcc = this.ctx.g0; f.sN = 0; f.rating = 0; f.users = 0; return f; }
    this.ot.flush(t);
    return classFeat(c.ix, this.ot, g, topic, skill, t, this.ctx.g0, this.cc, this.cf);
  }

  easeOf(q: number) { return easinessOf(this.ctx.ez, q, this.own?.ez); }
  /** Logit of the ratings' P(right) for question q (easiness b). */
  ratingLogit(q: number, b: number) { return this.ctx.ez.c + b + this.thA + (this.thT.get(this.ctx.qTopic.get(q) ?? -1)?.[0] ?? 0) + (this.thS.get(this.ctx.qSkill.get(q)!)?.[0] ?? 0); }
  /** Decayed accuracies by days, as at time t: [fast, slow]. */
  dayAcc(t: number): [number, number] {
    const g0 = this.ctx.g0; const d = Number.isFinite(this.dLast) ? Math.max(0, (t - this.dLast) / DAY) : 0;
    const fF = Math.pow(2, -d / DECAY.fastDays); const fS = Math.pow(2, -d / DECAY.slowDays);
    return [(this.dF[0] * fF + g0) / (this.dF[1] * fF + 1), (this.dS[0] * fS + g0) / (this.dS[1] * fS + 1)];
  }

  beginAttempt(quiz: number, len: number, group = -1) { this.curQuiz = quiz; this.curLen = len; this.aSeen = 0; this.aRight = 0; this.curGroup = group; }

  endAttempt(t: number) {
    if (!this.aSeen) return;
    const sc = this.aRight / this.aSeen;
    this.qsN += 1; this.qsSum += sc; this.qsSq += sc * sc; this.lastQuiz = sc; this.lastQuizEnd = t;
    this.q3.push(sc); if (this.q3.length > 3) this.q3.shift();
    const qa = this.quizAttempts.get(this.curQuiz);
    if (qa) { qa.n += 1; qa.last = sc; } else this.quizAttempts.set(this.curQuiz, { n: 1, last: sc });
  }

  /** P(L) and P(correct) of the fitted KT for question q at time t (no update). */
  kt(q: number, t: number): [number, number] {
    const sk = this.ctx.qSkill.get(q)!; const prm = this.ctx.paramsOf(sk); const st = this.kStates.get(sk);
    let pL = prm.L0;
    if (st) { const d = (t - st.last) / DAY; pL = d > 0 ? c01(prm.L0 + (st.p - prm.L0) * Math.pow(2, -d / st.h)) : st.p; }
    return [pL, pL * (1 - prm.S) + (1 - pL) * Math.min(prm.G, 1 - prm.S)];
  }

  qAccOf(q: number): [number, number] {
    let r = this.ctx.qRight.get(q) ?? 0; let n = this.ctx.qTotal.get(q) ?? 0;
    const o = this.own?.q.get(q); if (o) { r -= o[0]; n -= o[1]; }
    return [(r + 5 * this.ctx.g0) / (n + 5), n];
  }

  quizAccOf(quiz: number): number {
    let r = this.ctx.quizRight.get(quiz) ?? 0; let n = this.ctx.quizTotal.get(quiz) ?? 0;
    const o = this.own?.quiz.get(quiz); if (o) { r -= o[0]; n -= o[1]; }
    return (r + 5 * this.ctx.g0) / (n + 5);
  }

  runAcc() { return this.seen ? (this.right + 2 * this.ctx.g0) / (this.seen + 2) : this.ctx.g0; }

  /**
   * Writes the NF features of question q at time t into out[o..]. frozen: as at the attempt start (nothing of it seen).
   * quizCtx: the quiz the question belongs to and its length, when it is not the current attempt's (longer built tests).
   */
  features(q: number, t: number, out: Float32Array, o: number, frozen: boolean, quizCtx?: { quiz: number; len: number; group?: number }) {
    const g0 = this.ctx.g0;
    const curQuiz = quizCtx ? quizCtx.quiz : this.curQuiz; const curLen = quizCtx ? quizCtx.len : this.curLen;
    const [pL, pc] = this.kt(q, t);
    const [qa, qn] = this.qAccOf(q);
    const sm = (a: Acc | undefined) => (a ? (a.r + 2 * g0) / (a.n + 2) : g0);
    const sk = this.sk.get(this.ctx.qSkill.get(q)!); const ar = this.ar.get(this.ctx.qArea.get(q) ?? -1); const tp = this.tp.get(this.ctx.qTopic.get(q) ?? -1);
    const recent = (k: number) => { const m = Math.min(k, this.ringN); let r = 0; for (let i = 1; i <= m; i += 1) r += this.ring[(this.ringN - i) & 31]; return (r + g0) / (m + 1); };
    const seenQ = this.seenQ.get(q);
    const qa2 = this.quizAttempts.get(curQuiz);
    const sd = this.qsN >= 2 ? Math.sqrt(Math.max(0, this.qsSq / this.qsN - (this.qsSum / this.qsN) ** 2)) : -1;
    const v = [
      logit(pc), logit(pL), logit(qa), l1p(qn), logit(this.runAcc()), l1p(this.seen),
      logit(sm(sk)), l1p(sk?.n ?? 0), logit(sm(ar)), l1p(ar?.n ?? 0), logit(sm(tp)), l1p(tp?.n ?? 0),
      recent(5), recent(10), recent(20),
      sk ? l1p((t - sk.last) / 3.6e6) : -1, Number.isFinite(this.lastT) ? l1p((t - this.lastT) / 3.6e6) : -1,
      Math.max(-20, Math.min(20, this.streak)), seenQ === undefined ? -1 : seenQ,
      logit(this.quizAccOf(curQuiz)), curLen, qa2?.n ?? 0,
      this.lastQuiz, this.qsN ? this.qsSum / this.qsN : -1, sd, l1p(this.qsN),
      frozen ? 0 : this.aSeen, frozen ? g0 : (this.aRight + g0) / (this.aSeen + 1),
      Number.isFinite(this.lastQuizEnd) ? l1p((t - this.lastQuizEnd) / DAY) : -1,
    ];
    for (let i = 0; i < NF; i += 1) out[o + i] = v[i];
    // Improvement features.
    const b = this.easeOf(q); const tk = this.ctx.qTopic.get(q) ?? -1; const skk = this.ctx.qSkill.get(q)!;
    const [dFa, dSl] = this.dayAcc(t); const te = this.tpEw.get(tk);
    const x = [
      b, this.thA, this.thT.get(tk)?.[0] ?? 0, this.thS.get(skk)?.[0] ?? 0, this.ratingLogit(q, b),
      (this.ewF[0] + g0) / (this.ewF[1] + 1), (this.ewS[0] + g0) / (this.ewS[1] + 1), dFa, dSl, te ? (te[0] + g0) / (te[1] + 1) : g0,
      this.ewR[0] / (this.ewR[1] + 1), l1p(sk?.r ?? 0), l1p((sk?.n ?? 0) - (sk?.r ?? 0)), this.q3.length ? this.q3.reduce((a2, c2) => a2 + c2, 0) / this.q3.length : -1,
      tp ? l1p((t - tp.last) / 3.6e6) : -1,
    ];
    for (let i = 0; i < NE; i += 1) out[o + NF + i] = x[i];
    // Cold-start features (classmates' answers strictly before t; the student left out).
    const g = quizCtx?.group ?? this.curGroup;
    const cf = this.classAt(g, tk, skk, t); const k = this.ctx.cls?.k ?? 10; const kT = this.ctx.cls?.kTopic ?? 10;
    const tR = tp?.r ?? 0; const tN = tp?.n ?? 0;
    const si = this.shrinkIn; si[0] = this.right; si[1] = this.seen; si[2] = cf.acc; si[3] = tR; si[4] = tN; si[5] = cf.tAcc;
    const c = [logit(cf.acc), l1p(cf.n), logit(cf.tAcc), l1p(cf.tN), logit(cf.sAcc), l1p(cf.sN), cf.rating, l1p(cf.users), shrunk(this.right, this.seen, cf.acc, k), shrunk(tR, tN, cf.tAcc, kT)];
    for (let i = 0; i < NC; i += 1) out[o + NX + i] = c[i];
  }

  /**
   * Test-level cold-start features (ASSESS3_EXTRA) of a test of questions items in class g as at time t (frozen), from the
   * cold-start trees' per-question P(right) gb3.
   */
  assess3Features(t: number, items: number[], g: number, gb3: number[], out: Float32Array, o: number) {
    const st = scoreStats(gb3); const n = items.length;
    const tc = new Map<number, number>(); for (const q of items) { const k2 = this.ctx.qTopic.get(q); if (k2 !== undefined) tc.set(k2, (tc.get(k2) ?? 0) + 1); }
    const mainT = [...tc.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? -1;
    let sk = 0; for (const q of items) sk += this.classAt(g, -1, this.ctx.qSkill.get(q)!, t).sAcc;
    const cf = this.classAt(g, mainT, -1, t);
    const v = [st.mean, st.median, Math.sqrt(st.variance), 100 * cf.acc, l1p(cf.n), 100 * cf.tAcc, cf.rating, l1p(cf.users), 100 * sigmoid(shrunk(this.right, this.seen, cf.acc, this.ctx.cls?.k ?? 10)), (100 * sk) / n];
    for (let i = 0; i < ASSESS3_EXTRA.length; i += 1) out[o + i] = v[i];
  }

  /**
   * Assessment-level features (ASSESS_FEAT_NAMES) of a whole test of questions items, as at time t (frozen: nothing of it seen).
   * ps: per-question P(right) of the new trees, the old trees, the new live-feature trees and the KT + difficulty blend.
   * quiz: the quiz id for a real quiz attempt (its quiz statistics), null for a built test.
   */
  assessFeatures(t: number, items: number[], ps: { gb2: number[]; gb: number[]; live2: number[]; bl: number[] }, quiz: number | null, out: Float32Array, o: number) {
    const g0 = this.ctx.g0; const n = items.length;
    const st = scoreStats(ps.gb2);
    const mean = (a: number[]) => (100 * a.reduce((x2, y2) => x2 + y2, 0)) / a.length;
    const tc = new Map<number, number>(); for (const q of items) { const k = this.ctx.qTopic.get(q); if (k !== undefined) tc.set(k, (tc.get(k) ?? 0) + 1); }
    const mainT = [...tc.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? -1;
    const tAcc = this.tp.get(mainT);
    const bs = items.map((q) => this.easeOf(q)); const bm = bs.reduce((a, c) => a + c, 0) / n; const bsd = Math.sqrt(bs.reduce((a, c) => a + (c - bm) ** 2, 0) / n);
    const skills = new Set(items.map((q) => this.ctx.qSkill.get(q)!)); let practised = 0; for (const k of skills) if (this.sk.has(k)) practised += 1;
    let skN = 0; let skA = 0; for (const q of items) { const a = this.sk.get(this.ctx.qSkill.get(q)!); skN += l1p(a?.n ?? 0); skA += a ? (a.r + 2 * g0) / (a.n + 2) : g0; }
    const [dFa, dSl] = this.dayAcc(t);
    const eF = (this.ewF[0] + g0) / (this.ewF[1] + 1); const eS = (this.ewS[0] + g0) / (this.ewS[1] + 1);
    const qa2 = quiz === null ? undefined : this.quizAttempts.get(quiz);
    const v = [
      st.mean, st.median, Math.sqrt(st.variance), mean(ps.gb), mean(ps.live2), mean(ps.bl), 100 * this.runAcc(), 100 * eF, 100 * eS, 100 * dFa, 100 * dSl, 100 * (eF - eS),
      this.thA, this.thT.get(mainT)?.[0] ?? 0, tAcc ? (100 * (tAcc.r + 2 * g0)) / (tAcc.n + 2) : 100 * g0, l1p(tAcc?.n ?? 0), this.ewR[0] / (this.ewR[1] + 1),
      this.qsN ? (100 * this.qsSum) / this.qsN : -1, this.q3.length ? (100 * this.q3.reduce((a, c) => a + c, 0)) / this.q3.length : -1, this.lastQuiz >= 0 ? 100 * this.lastQuiz : -1, l1p(this.qsN),
      Number.isFinite(this.lastQuizEnd) ? l1p((t - this.lastQuizEnd) / DAY) : -1, l1p(this.seen), Number.isFinite(this.lastT) ? l1p((t - this.lastT) / 3.6e6) : -1,
      bm, bsd, mean(items.map((q) => this.qAccOf(q)[0])), skills.size, practised / skills.size, skN / n, (100 * skA) / n, n,
      quiz === null ? -1 : 100 * this.quizAccOf(quiz), qa2?.n ?? (quiz === null ? -1 : 0), qa2 ? 100 * qa2.last : -1,
    ];
    for (let i = 0; i < NAS; i += 1) out[o + i] = v[i];
  }

  /** Quiz-level features for the direct quiz-score model (scores in points 0-100). */
  quizFeatures(t: number, items: number[], gbPs: number[], lrPs: number[], blendPs: number[], out: Float32Array, o: number) {
    const st = scoreStats(gbPs);
    const mean = (a: number[]) => (100 * a.reduce((x, y) => x + y, 0)) / a.length;
    const qa2 = this.quizAttempts.get(this.curQuiz);
    const sd = this.qsN >= 2 ? 100 * Math.sqrt(Math.max(0, this.qsSq / this.qsN - (this.qsSum / this.qsN) ** 2)) : -1;
    const v = [
      st.mean, st.median, Math.sqrt(st.variance), mean(lrPs), mean(blendPs), 100 * this.runAcc(),
      this.qsN ? (100 * this.qsSum) / this.qsN : -1, sd, this.lastQuiz >= 0 ? 100 * this.lastQuiz : -1, l1p(this.qsN),
      Number.isFinite(this.lastQuizEnd) ? l1p((t - this.lastQuizEnd) / DAY) : -1,
      100 * this.quizAccOf(this.curQuiz), items.length, qa2?.n ?? 0, mean(items.map((q) => this.qAccOf(q)[0])), qa2 ? 100 * qa2.last : -1,
    ];
    for (let i = 0; i < NQF; i += 1) out[o + i] = v[i];
  }

  /** After an answer at time t; g: its class (-1 none), rat: the student's overall rating after it (the separate rating pass). */
  update(q: number, t: number, y: number, g = -1, rat = 0) {
    const sk = this.ctx.qSkill.get(q)!;
    this.ot.push(g, t, y, this.ctx.qTopic.get(q) ?? -1, sk, rat);
    {
      // Ratings (before the counts move), decayed accuracies, residual.
      const b = this.easeOf(q); const tk = this.ctx.qTopic.get(q) ?? -1;
      const e = y - 1 / (1 + Math.exp(-this.ratingLogit(q, b)));
      this.thA += kOf(RATING_K.overall, this.seen) * e;
      const a1 = this.thT.get(tk) ?? [0, 0]; a1[0] += kOf(RATING_K.topic, a1[1]) * e; a1[1] += 1; this.thT.set(tk, a1);
      const a2 = this.thS.get(sk) ?? [0, 0]; a2[0] += kOf(RATING_K.skill, a2[1]) * e; a2[1] += 1; this.thS.set(sk, a2);
      this.ewF = [this.ewF[0] * DF_FAST + y, this.ewF[1] * DF_FAST + 1]; this.ewS = [this.ewS[0] * DF_SLOW + y, this.ewS[1] * DF_SLOW + 1];
      this.ewR = [this.ewR[0] * DF_RES + (y - 1 / (1 + Math.exp(-(this.ctx.ez.c + b)))), this.ewR[1] * DF_RES + 1];
      const d = Number.isFinite(this.dLast) ? Math.max(0, (t - this.dLast) / DAY) : 0;
      const fF = Math.pow(2, -d / DECAY.fastDays); const fS = Math.pow(2, -d / DECAY.slowDays);
      this.dF = [this.dF[0] * fF + y, this.dF[1] * fF + 1]; this.dS = [this.dS[0] * fS + y, this.dS[1] * fS + 1]; this.dLast = t;
      const te = this.tpEw.get(tk) ?? [0, 0]; te[0] = te[0] * DF_TOPIC + y; te[1] = te[1] * DF_TOPIC + 1; this.tpEw.set(tk, te);
    }
    kernelStep(this.kStates, sk, this.ctx.paramsOf(sk), t, y);
    this.right += y; this.seen += 1;
    const bump = (m: Map<number, Acc>, k: number | undefined) => { if (k === undefined) return; const a = m.get(k); if (a) { a.r += y; a.n += 1; a.last = t; } else m.set(k, { r: y, n: 1, last: t }); };
    bump(this.sk, sk); bump(this.ar, this.ctx.qArea.get(q)); bump(this.tp, this.ctx.qTopic.get(q));
    this.ring[this.ringN & 31] = y; this.ringN += 1;
    this.lastT = t;
    this.streak = y ? (this.streak > 0 ? this.streak + 1 : 1) : (this.streak < 0 ? this.streak - 1 : -1);
    this.seenQ.set(q, y);
    this.aSeen += 1; this.aRight += y;
  }
}

/** Standardised logistic regression on the NF features (Newton/IRLS). */
interface RichLr { w: number[]; mu: number[]; sd: number[]; trainLogLoss: number; iterations: number }
function fitRichLr(X: Float32Array, y: Uint8Array, n: number, S: number = NF): RichLr {
  const mu = new Array(NF).fill(0); const sd = new Array(NF).fill(0);
  for (let i = 0; i < n; i += 1) for (let f = 0; f < NF; f += 1) mu[f] += X[i * S + f];
  for (let f = 0; f < NF; f += 1) mu[f] /= n;
  for (let i = 0; i < n; i += 1) for (let f = 0; f < NF; f += 1) sd[f] += (X[i * S + f] - mu[f]) ** 2;
  for (let f = 0; f < NF; f += 1) sd[f] = Math.sqrt(sd[f] / n) || 1;
  const cols = Array.from({ length: NF }, (_, f) => { const c = new Float32Array(n); for (let i = 0; i < n; i += 1) c[i] = (X[i * S + f] - mu[f]) / sd[f]; return c; });
  const r = logisticIrls(cols, y, n);
  return { w: r.w, mu, sd, trainLogLoss: r.logLoss, iterations: r.iterations };
}
const richLrProb = (m: RichLr, x: Float32Array, o: number) => { let z = m.w[0]; for (let f = 0; f < NF; f += 1) z += (m.w[f + 1] * (x[o + f] - m.mu[f])) / m.sd[f]; return sigmoid(z); };

/** Answer arrays of one student group (test rows or training rows): question, right, time, quiz; and question -> top-level topic. */
interface RowArrays { Q: ArrayLike<number>; Y: ArrayLike<number>; T: ArrayLike<number>; QZ: ArrayLike<number>; G: ArrayLike<number>; topicOf: Map<number, number> }
interface WinOut { N: number; gbPs: number[]; livePs: number[]; blPs: number[]; qPs: number[]; gb2Ps: number[]; live2Ps: number[]; gb3Ps: number[]; live3Ps: number[]; items: number[]; right: number; lastT: number; quizzes: number; group: number }

/**
 * Longer built tests starting at a quiz start (position s in the student's time-ordered rows, time t0): for each N in
 * WINDOW_NS, the next N answers in the quiz's main top-level topic within WINDOW_DAYS, when there are N, not overlapping the
 * previous built test in that topic (windowEnd). Every question is predicted from the state frozen at t0 (each keeps its own
 * quiz context). Used on test students (report) and on part-B training students (range fits).
 */
function builtWindowsAt(fs: FeatState, rows: ArrayLike<number>, s: number, t0: number, topic: number, A: RowArrays, attLenAt: Int32Array, windowEnd: Map<string, number>, m: { gb: Gbdt; gbLive: Gbdt; gb2: Gbdt; gbLive2: Gbdt; gb3c: Gbdt; gbLive3c: Gbdt | null; blend: (pKt: number, qa: number, run: number) => number }, tried: Map<number, number> | null, buf: { b: Float32Array }, lbuf: Float32Array, lbuf2: Float32Array, lbuf3: Float32Array): WinOut[] {
  const out: WinOut[] = [];
  for (const N of WINDOW_NS) {
    const key = `${N}:${topic}`;
    if (t0 <= (windowEnd.get(key) ?? -Infinity)) continue;
    if (tried) tried.set(N, (tried.get(N) ?? 0) + 1);
    const pick: number[] = [];
    for (let x = s; x < rows.length && pick.length < N; x += 1) {
      const i = rows[x];
      if (A.T[i] > t0 + WINDOW_DAYS * DAY) break;
      if (A.topicOf.get(A.Q[i]) === topic) pick.push(x);
    }
    if (pick.length < N) continue;
    const last = rows[pick[pick.length - 1]];
    windowEnd.set(key, A.T[last]);
    if (N * NW > buf.b.length) buf.b = new Float32Array(N * NW);
    const wb = buf.b;
    const gbPs: number[] = []; const livePs: number[] = []; const blPs: number[] = []; const qPs: number[] = []; const gb2Ps: number[] = []; const live2Ps: number[] = []; const gb3Ps: number[] = []; const live3Ps: number[] = []; const items: number[] = [];
    const run0 = fs.runAcc(); let right = 0; const qz = new Set<number>();
    pick.forEach((x, k) => {
      const i = rows[x]; const q = A.Q[i];
      fs.features(q, t0, wb, k * NW, true, { quiz: A.QZ[i], len: attLenAt[x], group: A.G[i] });
      gbPs.push(gbdtProb(m.gb, wb, k * NW)); livePs.push(gbdtProb(m.gbLive, toLive(wb, k * NW, lbuf), 0));
      const z2 = gbdtRaw(m.gb2, wb, k * NW); const zl2 = gbdtRaw(m.gbLive2, toLive2(wb, k * NW, lbuf2), 0);
      gb2Ps.push(sigmoid(z2)); live2Ps.push(sigmoid(zl2)); items.push(q);
      gb3Ps.push(sigmoid(z2 + gbdtRaw(m.gb3c, wb, k * NW))); if (m.gbLive3c) live3Ps.push(sigmoid(zl2 + gbdtRaw(m.gbLive3c, toLive3(wb, k * NW, lbuf3), 0)));
      const qa = fs.qAccOf(q)[0]; qPs.push(qa); blPs.push(m.blend(fs.kt(q, t0)[1], qa, run0));
      right += A.Y[i]; qz.add(A.QZ[i]);
    });
    out.push({ N, gbPs, livePs, blPs, qPs, gb2Ps, live2Ps, gb3Ps, live3Ps, items, right, lastT: A.T[last], quizzes: qz.size, group: A.G[rows[s]] });
  }
  return out;
}

/** The most frequent top-level topic of the given rows (ties: the first seen). */
function mainTopic(rows: number[], A: RowArrays): number | undefined {
  const c = new Map<number, number>();
  for (const i of rows) { const t = A.topicOf.get(A.Q[i]); if (t !== undefined) c.set(t, (c.get(t) ?? 0) + 1); }
  return [...c.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/** Length of the attempt (run of one QuizId) each position of a time-ordered row list belongs to. */
function attemptLengths(rows: ArrayLike<number>, QZ: ArrayLike<number>): Int32Array {
  const out = new Int32Array(rows.length);
  for (let s = 0; s < rows.length;) { let e = s; while (e + 1 < rows.length && QZ[rows[e + 1]] === QZ[rows[s]]) e += 1; for (let x = s; x <= e; x += 1) out[x] = e - s + 1; s = e + 1; }
  return out;
}

interface NewModelOpts { seed: number; gbdtRows: number; gbdtRounds: number; quizShare: number; quizRows: number; tuneRows: number; tuneSeconds: number; gb2Rounds: number; gb2Seconds: number; gb3Seconds: number; log: (m: string) => void }

/** Boosted-tree settings tried by the small search (learning rate 0.2, as in the final fit, which keeps at most 300 trees so that
 * scoring every test answer, quiz and built test stays inside the runner's time). */
const TUNE_CONFIGS: TuneConfig[] = [
  { name: 'old settings (depth 6, min leaf 200)', maxDepth: 6, learningRate: 0.2, minLeaf: 200, lambda: 1, bagging: 0.7 },
  { name: 'depth 8, min leaf 200', maxDepth: 8, learningRate: 0.2, minLeaf: 200, lambda: 1, bagging: 0.7 },
  { name: 'depth 8, min leaf 1000, L2 5', maxDepth: 8, learningRate: 0.2, minLeaf: 1000, lambda: 5, bagging: 0.7 },
  { name: 'depth 7, min leaf 500, L2 5, bagging 0.8', maxDepth: 7, learningRate: 0.2, minLeaf: 500, lambda: 5, bagging: 0.8 },
];
const lenBucket = (n: number) => Math.max(0, LEN_BUCKETS.findIndex(([lo, hi]) => n >= lo && n <= hi));

/** Rows of a training student in time order, grouped into attempts (runs of the same QuizId). */
function attemptsOf(rows: Int32Array, rQuiz: Int32Array): [number, number][] {
  const out: [number, number][] = [];
  for (let s = 0; s < rows.length;) { let e = s; while (e + 1 < rows.length && rQuiz[rows[e + 1]] === rQuiz[rows[s]]) e += 1; out.push([s, e + 1]); s = e + 1; }
  return out;
}

/**
 * Trains the richer models on TRAINING students only:
 *   part A (training students outside part B): rich logistic regression and boosted trees on next-answer rows
 *   (a slice of part-A students is held out for early stopping);
 *   part B (a seeded share of training students): quiz attempts scored by the part-A models (out of sample), used to fit the
 *   direct quiz-score model (median, 10th and 90th percentile boosted trees) and to calibrate its 80% range (split conformal).
 */
function trainNewModels(ctx: FeatCtx, csr: { users: number[]; off: Int32Array; order: Int32Array; cnt: number[] }, rQ: Int32Array, rY: Uint8Array, rTime: Float64Array, rQuiz: Int32Array, cg: { G: Int32Array; R: Float32Array }, blend: (pKt: number, qa: number, run: number) => number, o: NewModelOpts) {
  const { users, off, order, cnt } = csr; const log = o.log;
  const t0 = Date.now();
  const U = users.length;
  const cutB = Math.floor(o.quizShare * 2 ** 32);
  const isB = (u: number) => hash32(users[u], o.seed + 4) < cutB;
  const isValid = (u: number) => hash32(users[u], o.seed + 5) < Math.floor(0.08 * 2 ** 32);
  const ownOf = (rows: Int32Array, u: number): Own => {
    const q = new Map<number, [number, number]>(); const quiz = new Map<number, [number, number]>();
    for (const j of rows) {
      const a = q.get(rQ[j]); if (a) { a[0] += rY[j]; a[1] += 1; } else q.set(rQ[j], [rY[j], 1]);
      const b = quiz.get(rQuiz[j]); if (b) { b[0] += rY[j]; b[1] += 1; } else quiz.set(rQuiz[j], [rY[j], 1]);
    }
    return { q, quiz, ez: ownEasinessSums(ctx.ez, u, rows, rQ, rY) };
  };
  const rowsOf = (u: number) => order.subarray(off[u], off[u + 1]);

  // Part A next-answer rows (seeded student order until the cap), and validation rows.
  const aOrder = Array.from({ length: U }, (_, i) => i).filter((u) => !isB(u)).sort((a, b) => hash32(users[a], o.seed + 6) - hash32(users[b], o.seed + 6));
  const trainU: number[] = []; const validU: number[] = []; let nTr = 0; let nVa = 0;
  const validCap = Math.max(20_000, Math.round(o.gbdtRows * 0.1));
  for (const u of aOrder) {
    if (isValid(u)) { if (nVa < validCap) { validU.push(u); nVa += cnt[u]; } } else if (nTr < o.gbdtRows) { trainU.push(u); nTr += cnt[u]; }
    if (nTr >= o.gbdtRows && nVa >= validCap) break;
  }
  // Cold start: the inputs of the two shrunk features per row (student right, answers, class rate; same in the topic), to fit k.
  const collect = (us: number[], n: number) => {
    const X = new Float32Array(n * NW); const y = new Uint8Array(n); const sh = new Float32Array(n * 6); let m = 0;
    for (const u of us) {
      const rows = rowsOf(u); const fs = new FeatState(ctx, ownOf(rows, u));
      for (const [s, e] of attemptsOf(rows, rQuiz)) {
        fs.beginAttempt(rQuiz[rows[s]], e - s, cg.G[rows[s]]);
        for (let x = s; x < e; x += 1) { const j = rows[x]; fs.features(rQ[j], rTime[j], X, m * NW, false); sh.set(fs.shrinkIn, m * 6); y[m] = rY[j]; m += 1; fs.update(rQ[j], rTime[j], rY[j], cg.G[j], cg.R[j]); }
        fs.endAttempt(rTime[rows[e - 1]]);
      }
    }
    return { X, y, n: m, sh };
  };
  const tr = collect(trainU, nTr); const va = collect(validU, nVa);
  // Cold start: k of the two shrunk features by log-loss on the part-A training rows, then those two columns are rewritten.
  const shCol = (d: { sh: Float32Array; n: number }, a: number) => { const v = new Float32Array(d.n); for (let i = 0; i < d.n; i += 1) v[i] = d.sh[i * 6 + a]; return v; };
  const kAll = fitShrinkK(shCol(tr, 0), shCol(tr, 1), shCol(tr, 2), tr.y, tr.n); const kTop = fitShrinkK(shCol(tr, 3), shCol(tr, 4), shCol(tr, 5), tr.y, tr.n);
  if (ctx.cls) { ctx.cls.k = kAll.k; ctx.cls.kTopic = kTop.k; }
  for (const d of [tr, va]) for (let i = 0; i < d.n; i += 1) { const b = i * 6; d.X[i * NW + NX + 8] = shrunk(d.sh[b], d.sh[b + 1], d.sh[b + 2], kAll.k); d.X[i * NW + NX + 9] = shrunk(d.sh[b + 3], d.sh[b + 4], d.sh[b + 5], kTop.k); }
  tr.sh = new Float32Array(0); va.sh = new Float32Array(0);
  log(`cold start: shrink k = ${kAll.k} (overall), ${kTop.k} (topic); log-loss by k ${JSON.stringify(kAll.logLoss)} / ${JSON.stringify(kTop.logLoss)}`);
  log(`new models: part A ${tr.n.toLocaleString('en-US')} training rows (${trainU.length} students), ${va.n.toLocaleString('en-US')} early-stopping rows (${validU.length} students); features ${((Date.now() - t0) / 1000).toFixed(0)}s`);

  const tLr = Date.now();
  const lrN = Math.min(tr.n, 2_000_000);
  const lr = fitRichLr(tr.X, tr.y, lrN, NW);
  log(`new models: rich logistic on ${lrN.toLocaleString('en-US')} rows, ${lr.iterations} Newton steps, train log-loss ${lr.trainLogLoss.toFixed(4)} (${((Date.now() - tLr) / 1000).toFixed(0)}s)`);

  const yF = Float32Array.from(tr.y); const yV = Float32Array.from(va.y);
  const gb = fitGbdt(tr.X, yF, tr.n, NF, { X: va.X, y: yV, n: va.n }, { loss: { kind: 'logloss' }, rounds: o.gbdtRounds, learningRate: 0.1, maxDepth: 6, minLeaf: 200, lambda: 1, maxBins: 64, bagging: 0.7, patience: 20, seed: o.seed + 7, stride: NW }, log);
  log(`new models: boosted trees ${gb.bestRound} trees kept (${gb.seconds}s), valid log-loss ${gb.validLoss[gb.bestRound - 1]?.toFixed(4)}`);
  // Restricted model on the live features only (exported for ENARA): capped at 150 trees of depth 5 to keep the file small.
  const sub = (d: { X: Float32Array; n: number }) => { const X = new Float32Array(d.n * NLF); for (let i = 0; i < d.n; i += 1) toLive(d.X, i * NW, X, i * NLF); return X; };
  const liveOpts = { loss: { kind: 'logloss' as const }, rounds: Math.min(150, o.gbdtRounds), learningRate: 0.2, maxDepth: 5, minLeaf: 200, lambda: 1, maxBins: 64, bagging: 0.7, patience: 20, seed: o.seed + 13 };
  const gbLive = fitGbdt(sub(tr), yF, tr.n, NLF, { X: sub(va), y: yV, n: va.n }, liveOpts, log);
  log(`new models: live-feature boosted trees ${gbLive.bestRound} trees kept (${gbLive.seconds}s), valid log-loss ${gbLive.validLoss[gbLive.bestRound - 1]?.toFixed(4)}`);

  // Improvements (report section "Improvements"). Idea 4: a small search over tree settings on a sample of part-A rows, judged
  // on the early-stopping students, with the old 29 features and with the improvement features (idea 1); then the full fit of
  // the new trees with the best settings, and the new live-feature trees.
  const tTune = Date.now();
  const tuneN = Math.min(tr.n, o.tuneRows); const tvN = Math.min(va.n, Math.max(50_000, Math.round(o.tuneRows / 4)));
  const trS = { X: tr.X.subarray(0, tuneN * NW), y: yF.subarray(0, tuneN), n: tuneN }; const vaS = { X: va.X.subarray(0, tvN * NW), y: yV.subarray(0, tvN), n: tvN };
  const baseT = { loss: { kind: 'logloss' as const }, rounds: 400, maxBins: 64, patience: 20, seed: o.seed + 31, maxSeconds: o.tuneSeconds };
  const tuneOld = tuneGbdt(trS, vaS, NF, NW, [TUNE_CONFIGS[0]], baseT, 'old 29 features', log);
  const tuneNew = tuneGbdt(trS, vaS, NX, NW, TUNE_CONFIGS, baseT, `with the ${NE} improvement features`, log);
  const bestT = [...tuneNew].sort((a, b) => a.validLoss - b.validLoss)[0];
  const tuneOldBest = bestT.name === TUNE_CONFIGS[0].name ? tuneOld : tuneGbdt(trS, vaS, NF, NW, [TUNE_CONFIGS.find((c) => c.name === bestT.name)!], baseT, 'old 29 features', log);
  const leafScale = Math.sqrt(Math.max(1, tr.n / Math.max(1, tuneN)));
  const minLeaf2 = Math.round(bestT.minLeaf * leafScale);
  const gb2Opts = { loss: { kind: 'logloss' as const }, rounds: o.gb2Rounds, learningRate: 0.2, maxDepth: bestT.maxDepth, minLeaf: minLeaf2, lambda: bestT.lambda, maxBins: 64, bagging: bestT.bagging, patience: 20, seed: o.seed + 17, stride: NW, maxSeconds: o.gb2Seconds };
  const tuneSeconds = Math.round((Date.now() - tTune) / 1000);
  const gb2 = fitGbdt(tr.X, yF, tr.n, NX, { X: va.X, y: yV, n: va.n }, gb2Opts, log);
  log(`new models: improved boosted trees (${NX} features, ${bestT.name}, min leaf ${minLeaf2}) ${gb2.bestRound} trees kept (${gb2.seconds}s), valid log-loss ${gb2.validLoss[gb2.bestRound - 1]?.toFixed(4)}; search ${tuneSeconds}s`);
  const sub2 = (d: { X: Float32Array; n: number }) => { const X = new Float32Array(d.n * NLF2); for (let i = 0; i < d.n; i += 1) toLive2(d.X, i * NW, X, i * NLF2); return X; };
  const live2Opts = { loss: { kind: 'logloss' as const }, rounds: Math.min(150, o.gb2Rounds), learningRate: 0.2, maxDepth: Math.min(6, bestT.maxDepth), minLeaf: minLeaf2, lambda: bestT.lambda, maxBins: 64, bagging: bestT.bagging, patience: 20, seed: o.seed + 19, maxSeconds: Math.round(o.gb2Seconds / 2) };
  const gbLive2 = fitGbdt(sub2(tr), yF, tr.n, NLF2, { X: sub2(va), y: yV, n: va.n }, live2Opts, log);
  // The improved live-feature trees replace the export when they beat the old ones on the held-out training students (decided
  // here, before any test student is seen); the report then shows both on test students.
  const live2Valid = gbLive2.validLoss[gbLive2.bestRound - 1] ?? Infinity; const liveValid = gbLive.validLoss[gbLive.bestRound - 1] ?? Infinity;
  const useLive2 = live2Valid < liveValid - 1e-4;
  log(`new models: improved live-feature boosted trees (${NLF2} features) ${gbLive2.bestRound} trees kept (${gbLive2.seconds}s), valid log-loss ${live2Valid.toFixed(4)} (old ${liveValid.toFixed(4)}): ${useLive2 ? 'replaces' : 'does not replace'} the export`);
  // Cold start: the improved trees and the improved live-feature trees go on with the class features. Correction trees on all
  // features start from the improved model's scores (same depth and leaf settings, learning rate 0.1, early stopping on the held-out
  // training students, time-capped) and are stacked on it, so the cold-start model is the improved model plus what the class
  // features add: a gain or loss against it comes from the class features, not from a different number of trees. The cold-start
  // live-feature trees take the export only if they beat the current choice on the held-out training students (decided here).
  const margins = (m: Gbdt, X: Float32Array, n: number, stride: number) => { const z = new Float64Array(n); for (let i = 0; i < n; i += 1) z[i] = gbdtRaw(m, X, i * stride); return z; };
  const gb2Valid = gb2.validLoss[gb2.bestRound - 1] ?? Infinity;
  const corrOpts = { ...gb2Opts, rounds: 150, learningRate: 0.1, seed: o.seed + 23, maxSeconds: o.gb3Seconds };
  const gb3c = fitGbdt(tr.X, yF, tr.n, NW, { X: va.X, y: yV, n: va.n }, { ...corrOpts, init: { train: margins(gb2, tr.X, tr.n, NW), valid: margins(gb2, va.X, va.n, NW) } }, log);
  const gb3 = stackGbdt(gb2, gb3c); const gb3Valid = gb3c.bestRound ? gb3c.validLoss[gb3c.bestRound - 1] : gb2Valid;
  log(`new models: cold-start boosted trees (${NW} features): improved trees + ${gb3c.bestRound} correction trees (${gb3c.seconds}s), valid log-loss ${gb3Valid.toFixed(4)} (improved ${gb2Valid.toFixed(4)})`);
  const sub3 = (d: { X: Float32Array; n: number }) => { const X = new Float32Array(d.n * NLF3); for (let i = 0; i < d.n; i += 1) toLive3(d.X, i * NW, X, i * NLF3); return X; };
  const live3Opts = { ...live2Opts, rounds: 100, learningRate: 0.1, seed: o.seed + 29, maxSeconds: Math.round(o.gb3Seconds / 2) };
  const tr3 = sub3(tr); const va3 = sub3(va);
  const gbLive3c = fitGbdt(tr3, yF, tr.n, NLF3, { X: va3, y: yV, n: va.n }, { ...live3Opts, init: { train: margins(gbLive2, tr3, tr.n, NLF3), valid: margins(gbLive2, va3, va.n, NLF3) } }, log);
  const gbLive3 = stackGbdt(gbLive2, gbLive3c);
  const live3Valid = gbLive3c.bestRound ? gbLive3c.validLoss[gbLive3c.bestRound - 1] : live2Valid;
  const exportKind: 'live' | 'live2' | 'live3' = live3Valid < Math.min(liveValid, useLive2 ? live2Valid : liveValid) - 1e-4 ? 'live3' : useLive2 ? 'live2' : 'live';
  log(`new models: cold-start live-feature boosted trees (${NLF3} features): improved live-feature trees + ${gbLive3c.bestRound} correction trees (${gbLive3c.seconds}s), valid log-loss ${live3Valid.toFixed(4)}: export ${exportKind}`);
  tr.X = new Float32Array(0); va.X = new Float32Array(0);

  // Part B quiz attempts (each student's second attempt onward), scored by the part-A models.
  const tB = Date.now();
  const bOrder = Array.from({ length: U }, (_, i) => i).filter(isB).sort((a, b) => hash32(users[a], o.seed + 8) - hash32(users[b], o.seed + 8));
  const QX: number[] = []; const QY: number[] = []; const QS: number[] = []; // quiz features, actual score, student index (for the split)
  const buf = new Float32Array(64 * NW); let bStudents = 0;
  // Direct test-score models (ideas 2 and 3): assessment features of part-B quiz attempts and built tests.
  const AQX: number[] = []; const AQY: number[] = []; const AQS: number[] = []; const AQG: number[] = [];
  const AWX: number[] = []; const AWY: number[] = []; const AWS: number[] = []; const AWG: number[] = [];
  const afb = new Float32Array(NAS); const lb2 = new Float32Array(NLF2);
  // Cold start: the same assessments with the test-level class features appended (cold-start direct models).
  const AQX3: number[] = []; const AWX3: number[] = []; const af3 = new Float32Array(ASSESS3_EXTRA.length); const lb3 = new Float32Array(NLF3);
  const withLive3 = exportKind === 'live3';
  // Range fits (see eediRange.ts): part-B quiz attempts and built tests with the per-question probabilities of the boosted trees,
  // the live-feature trees and the KT + difficulty blend, all out of sample for the answer models.
  const RM = [...RANGE_MODELS, ...(withLive3 ? ['live3'] : [])] as string[];
  const quizStore = new AssessStore(RM); const winStore = new AssessStore(RM);
  const A: RowArrays = { Q: rQ, Y: rY, T: rTime, QZ: rQuiz, G: cg.G, topicOf: ctx.qTopic };
  const wb = { b: new Float32Array(64 * NW) }; const lb = new Float32Array(NLF);
  for (const u of bOrder) {
    if (QY.length >= o.quizRows) break;
    bStudents += 1;
    const rows = rowsOf(u); const fs = new FeatState(ctx, ownOf(rows, u));
    const atts = attemptsOf(rows, rQuiz);
    const attLenAt = attemptLengths(rows, rQuiz); const windowEnd = new Map<string, number>();
    for (let a = 0; a < atts.length; a += 1) {
      const [s, e] = atts[a]; const len = e - s;
      fs.beginAttempt(rQuiz[rows[s]], len, cg.G[rows[s]]);
      if (a >= 1) {
        const t = rTime[rows[s]]; const items: number[] = []; const gbPs: number[] = []; const lrPs: number[] = []; const blPs: number[] = []; const livePs: number[] = []; const gb2Ps: number[] = []; const live2Ps: number[] = []; const gb3Ps: number[] = []; const live3Ps: number[] = [];
        const fb = len * NW > buf.length ? new Float32Array(len * NW) : buf;
        for (let x = 0; x < len; x += 1) {
          const q = rQ[rows[s + x]]; items.push(q);
          fs.features(q, t, fb, x * NW, true);
          gbPs.push(gbdtProb(gb, fb, x * NW)); lrPs.push(richLrProb(lr, fb, x * NW));
          blPs.push(blend(sigmoid(fb[x * NW]), sigmoid(fb[x * NW + 2]), sigmoid(fb[x * NW + 4])));
          livePs.push(gbdtProb(gbLive, toLive(fb, x * NW, lb), 0));
          const z2 = gbdtRaw(gb2, fb, x * NW); const zl2 = gbdtRaw(gbLive2, toLive2(fb, x * NW, lb2), 0);
          gb2Ps.push(sigmoid(z2)); live2Ps.push(sigmoid(zl2));
          gb3Ps.push(sigmoid(z2 + gbdtRaw(gb3c, fb, x * NW))); if (withLive3) live3Ps.push(sigmoid(zl2 + gbdtRaw(gbLive3c, toLive3(fb, x * NW, lb3), 0)));
        }
        const qf = new Float32Array(NQF); fs.quizFeatures(t, items, gbPs, lrPs, blPs, qf, 0);
        for (let i = 0; i < NQF; i += 1) QX.push(qf[i]);
        let right = 0; for (let x = s; x < e; x += 1) right += rY[rows[x]];
        QY.push((100 * right) / len); QS.push(users[u]);
        fs.assessFeatures(t, items, { gb2: gb2Ps, gb: gbPs, live2: live2Ps, bl: blPs }, rQuiz[rows[s]], afb, 0);
        for (let i = 0; i < NAS; i += 1) AQX.push(afb[i]);
        fs.assess3Features(t, items, cg.G[rows[s]], gb3Ps, af3, 0); for (let i = 0; i < NAS; i += 1) AQX3.push(afb[i]); for (const v of af3) AQX3.push(v);
        AQY.push((100 * right) / len); AQS.push(users[u]); AQG.push(lenBucket(len));
        quizStore.add(fs.seen, right, { gb: gbPs, live: livePs, blend: blPs, live2: live2Ps, live3: live3Ps }, len);
        const topic = mainTopic(Array.from(rows.subarray(s, e)), A);
        if (topic !== undefined) {
          for (const w of builtWindowsAt(fs, rows, s, t, topic, A, attLenAt, windowEnd, { gb, gbLive, gb2, gbLive2, gb3c, gbLive3c: withLive3 ? gbLive3c : null, blend }, null, wb, lb, lb2, lb3)) {
            winStore.add(fs.seen, w.right, { gb: w.gbPs, live: w.livePs, blend: w.blPs, live2: w.live2Ps, live3: w.live3Ps }, w.N);
            fs.assessFeatures(t, w.items, { gb2: w.gb2Ps, gb: w.gbPs, live2: w.live2Ps, bl: w.blPs }, null, afb, 0);
            for (let i = 0; i < NAS; i += 1) AWX.push(afb[i]);
            fs.assess3Features(t, w.items, w.group, w.gb3Ps, af3, 0); for (let i = 0; i < NAS; i += 1) AWX3.push(afb[i]); for (const v of af3) AWX3.push(v);
            AWY.push((100 * w.right) / w.N); AWS.push(users[u]); AWG.push(w.N);
          }
        }
      }
      for (let x = s; x < e; x += 1) { const j = rows[x]; fs.update(rQ[j], rTime[j], rY[j], cg.G[j], cg.R[j]); }
      fs.endAttempt(rTime[rows[e - 1]]);
    }
  }
  log(`new models: part B ${QY.length.toLocaleString('en-US')} quiz attempts from ${bStudents} students, ${winStore.size.toLocaleString('en-US')} built tests for the range fits (${((Date.now() - tB) / 1000).toFixed(0)}s)`);

  // Split part B by student: 70% fit, 10% early stopping, 20% range calibration.
  const part = (sid: number) => { const h = hash32(sid, o.seed + 9) / 2 ** 32; return h < 0.7 ? 0 : h < 0.8 ? 1 : 2; };
  const sel = (k: number) => { const idx: number[] = []; for (let i = 0; i < QY.length; i += 1) if (part(QS[i]) === k) idx.push(i); const X = new Float32Array(idx.length * NQF); const y = new Float32Array(idx.length); idx.forEach((i, r) => { for (let f = 0; f < NQF; f += 1) X[r * NQF + f] = QX[i * NQF + f]; y[r] = QY[i]; }); return { X, y, n: idx.length }; };
  const qFit = sel(0); const qVal = sel(1); const qCal = sel(2);
  const qOpts = (alpha: number) => ({ loss: { kind: 'quantile' as const, alpha }, rounds: 1000, learningRate: 0.05, maxDepth: 5, minLeaf: 100, lambda: 1, maxBins: 64, bagging: 0.8, patience: 40, seed: o.seed + 10 + Math.round(alpha * 100) });
  const qMed = fitGbdt(qFit.X, qFit.y, qFit.n, NQF, qVal, qOpts(0.5), log);
  const qLo = fitGbdt(qFit.X, qFit.y, qFit.n, NQF, qVal, qOpts(0.1), log);
  const qHi = fitGbdt(qFit.X, qFit.y, qFit.n, NQF, qVal, qOpts(0.9), log);
  // Split conformal (CQR): widen or narrow the 10-90 band by the conformity score's 80% quantile on the calibration students.
  const E: number[] = [];
  for (let i = 0; i < qCal.n; i += 1) { const lo = gbdtRaw(qLo, qCal.X, i * NQF); const hi = gbdtRaw(qHi, qCal.X, i * NQF); E.push(Math.max(lo - qCal.y[i], qCal.y[i] - hi)); }
  E.sort((a, b) => a - b);
  const qIdx = Math.min(E.length - 1, Math.ceil((E.length + 1) * 0.8) - 1);
  const cqr = E.length ? E[Math.max(0, qIdx)] : 0;
  log(`new models: direct quiz model trees ${qMed.bestRound}/${qLo.bestRound}/${qHi.bestRound}; conformal adjustment ${cqr.toFixed(2)} points on ${qCal.n} calibration attempts`);
  const directPredict = (qf: Float32Array): { point: number; range: [number, number] } => {
    const point = Math.min(100, Math.max(0, gbdtRaw(qMed, qf, 0)));
    let lo = gbdtRaw(qLo, qf, 0) - cqr; let hi = gbdtRaw(qHi, qf, 0) + cqr;
    if (hi < lo) { const m = (lo + hi) / 2; lo = m; hi = m; }
    return { point, range: [Math.max(0, lo), Math.min(100, hi)] };
  };
  // Direct test-score models on the improved features (same 70/10/20 split by student as the old direct quiz model).
  const fitD = (X: number[], Y: number[], S2: number[], G: number[], seed: number, minLeaf: number, minGroup: number, F: number = NAS, names: readonly string[] = ASSESS_FEAT_NAMES, maxSeconds = 120) => {
    const n = Y.length; const pa = new Uint8Array(n); for (let i = 0; i < n; i += 1) pa[i] = part(S2[i]);
    return fitDirect(Float32Array.from(X), Float32Array.from(Y), n, F, pa, Int32Array.from(G), names, { seed, minLeaf, minGroup, maxSeconds, maxFitRows: 150_000 }, log);
  };
  const quizDirect2 = fitD(AQX, AQY, AQS, AQG, o.seed + 40, 100, 200);
  const winDirect = AWY.length >= 200 ? fitD(AWX, AWY, AWS, AWG, o.seed + 50, 50, 100) : null;
  if (!winDirect) log(`new models: only ${AWY.length} part-B built tests: no direct built-test model`);
  // Cold-start direct test-score models: the same split and settings, with the test-level class features (time cap 90 s each).
  const tD3 = Date.now();
  const quizDirect3 = fitD(AQX3, AQY, AQS, AQG, o.seed + 60, 100, 200, NAS3, ASSESS3_NAMES, 90);
  const winDirect3 = AWY.length >= 200 ? fitD(AWX3, AWY, AWS, AWG, o.seed + 70, 50, 100, NAS3, ASSESS3_NAMES, 90) : null;
  log(`new models: cold-start direct test-score models (${NAS3} features) ${Math.round((Date.now() - tD3) / 1000)}s`);
  const imp = (m: Gbdt, names: readonly string[]) => { const tot = m.gainByFeature.reduce((a, b) => a + b, 0) || 1; return m.gainByFeature.map((g, i) => ({ feature: names[i], share: g / tot })).sort((a, b) => b.share - a.share); };
  const info = {
    partA: { trainRows: tr.n, trainStudents: trainU.length, earlyStopRows: va.n, earlyStopStudents: validU.length },
    partB: { quizShareOfTrainingStudents: o.quizShare, students: bStudents, quizAttempts: QY.length, fitAttempts: qFit.n, earlyStopAttempts: qVal.n, calibrationAttempts: qCal.n },
    richLogistic: { rows: lrN, newtonSteps: lr.iterations, trainLogLoss: lr.trainLogLoss, weightsStandardised: Object.fromEntries(FEAT_NAMES.map((f, i) => [f, lr.w[i + 1]])), intercept: lr.w[0] },
    boostedTrees: { trees: gb.bestRound, maxRounds: o.gbdtRounds, learningRate: 0.1, maxDepth: 6, minLeaf: 200, bagging: 0.7, bins: 64, seconds: gb.seconds, validLogLoss: gb.validLoss[gb.bestRound - 1] ?? null, featureGainShare: imp(gb, FEAT_NAMES) },
    liveBoostedTrees: { trees: gbLive.bestRound, maxRounds: liveOpts.rounds, learningRate: liveOpts.learningRate, maxDepth: liveOpts.maxDepth, minLeaf: liveOpts.minLeaf, bagging: liveOpts.bagging, bins: liveOpts.maxBins, seconds: gbLive.seconds, validLogLoss: gbLive.validLoss[gbLive.bestRound - 1] ?? null, features: LIVE_FEATS.map((i) => FEAT_NAMES[i]), featureGainShare: imp(gbLive, LIVE_FEATS.map((i) => FEAT_NAMES[i])) },
    directQuiz: { trees: { median: qMed.bestRound, p10: qLo.bestRound, p90: qHi.bestRound }, conformalAdjustmentPoints: cqr, featureGainShare: imp(qMed, QUIZ_FEAT_NAMES), seconds: qMed.seconds + qLo.seconds + qHi.seconds },
    features: FEAT_NAMES, quizFeatures: QUIZ_FEAT_NAMES,
    improved: {
      features: ALL_FEAT_NAMES, assessFeatures: ASSESS_FEAT_NAMES,
      tuning: { rows: tuneN, earlyStopRows: tvN, learningRateInSearch: 0.2, secondsCapEach: o.tuneSeconds, oldFeatures: tuneOld, oldFeaturesBestSettings: tuneOldBest, newFeatures: tuneNew, best: bestT.name, seconds: tuneSeconds },
      boostedTrees: { trees: gb2.bestRound, maxRounds: o.gb2Rounds, learningRate: gb2Opts.learningRate, maxDepth: bestT.maxDepth, minLeaf: minLeaf2, lambda: bestT.lambda, bagging: bestT.bagging, bins: 64, seconds: gb2.seconds, secondsCap: o.gb2Seconds, validLogLoss: gb2.validLoss[gb2.bestRound - 1] ?? null, oldValidLogLoss: gb.validLoss[gb.bestRound - 1] ?? null, featureGainShare: imp(gb2, ALL_FEAT_NAMES).slice(0, 12) },
      liveBoostedTrees: { trees: gbLive2.bestRound, maxRounds: live2Opts.rounds, learningRate: live2Opts.learningRate, maxDepth: live2Opts.maxDepth, minLeaf: live2Opts.minLeaf, seconds: gbLive2.seconds, validLogLoss: gbLive2.validLoss[gbLive2.bestRound - 1] ?? null, oldValidLogLoss: gbLive.validLoss[gbLive.bestRound - 1] ?? null, features: LIVE2_FEATS.map((i) => ALL_FEAT_NAMES[i]), featureGainShare: imp(gbLive2, LIVE2_FEATS.map((i) => ALL_FEAT_NAMES[i])).slice(0, 12) },
      directQuiz: { attempts: AQY.length, ...quizDirect2.info },
      directBuiltTest: winDirect ? { tests: AWY.length, ...winDirect.info } : { tests: AWY.length, notFitted: true },
    },
    coldStart: {
      classFeatures: CLASS_NAMES, assessFeatures: ASSESS3_EXTRA, shrinkK: { overall: kAll.k, topic: kTop.k, logLossByK: { overall: kAll.logLoss, topic: kTop.logLoss } },
      how: 'improved model + correction trees on all features (class features included), fitted from the improved model\'s scores (learning rate 0.1, early stopping on held-out training students, time cap); stacked into one model',
      boostedTrees: { trees: gb3.bestRound, correctionTrees: gb3c.bestRound, maxCorrectionRounds: corrOpts.rounds, learningRate: corrOpts.learningRate, maxDepth: gb2Opts.maxDepth, correctionMaxDepth: corrOpts.maxDepth, minLeaf: gb2Opts.minLeaf, seconds: gb3c.seconds, secondsCap: o.gb3Seconds, validLogLoss: gb3Valid, improvedValidLogLoss: gb2Valid, featureGainShare: imp(gb3c, ALL3_NAMES).slice(0, 15), gainShareOf: 'the correction trees' },
      liveBoostedTrees: { trees: gbLive3.bestRound, correctionTrees: gbLive3c.bestRound, maxRounds: live2Opts.rounds + live3Opts.rounds, learningRate: `${live2Opts.learningRate} (improved part), ${live3Opts.learningRate} (correction trees)`, maxDepth: live2Opts.maxDepth, correctionMaxDepth: live3Opts.maxDepth, minLeaf: live3Opts.minLeaf, seconds: gbLive3c.seconds, validLogLoss: live3Valid, improvedValidLogLoss: live2Valid, oldValidLogLoss: liveValid, features: LIVE3_FEATS.map((i) => ALL3_NAMES[i]), featureGainShare: imp(gbLive3c, LIVE3_FEATS.map((i) => ALL3_NAMES[i])).slice(0, 12), gainShareOf: 'the correction trees' },
      directQuiz: { attempts: AQY.length, ...quizDirect3.info },
      directBuiltTest: winDirect3 ? { tests: AWY.length, ...winDirect3.info } : { tests: AWY.length, notFitted: true },
      exportKind,
    },
    seconds: Math.round((Date.now() - t0) / 1000),
  };
  return { gb, gbLive, lr, directPredict, info, quizStore, winStore, gb2, gbLive2, quizDirect2, winDirect, useLive2, gb3, gbLive3, gb3c, gbLive3c, quizDirect3, winDirect3, exportKind };
}

// ------------------------------------------------------------------------------------------------ noise floor

interface AttRec { len: number[]; floorGb: number[]; varGb: number[]; floorMedGb: number[]; floorBl: number[]; varBl: number[]; halfVar: number[]; halfA: number[]; halfB: number[]; actual: number[] }

/**
 * How much of the quiz-score error is noise that no predictor can remove.
 * Model-based: for each test attempt, S = 100 * mean(Bernoulli(p_i)) with p_i the boosted trees' per-question probabilities
 * frozen at the quiz start; E|S - E S| exactly by DP (Poisson-binomial). This is the error of a perfect predictor that knows
 * the true p_i, if our p_i were exactly right.
 * Model-free: split each attempt's questions at random into two halves A and B. With equal-difficulty halves,
 * Var(score - true score) = (nA nB / n^2) E(A - B)^2. Halves differ in difficulty too, so this leans high.
 */
function noiseFloor(att: AttRec, attErr: Record<QModel, number[]>, gbPs: number[][], parallel: { n: number; absDiff: number; gbErr: number; directErr: number }, seed: number) {
  const N = att.len.length;
  const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const pick = <T>(a: T[], idx: number[]) => idx.map((i) => a[i]);
  const all = Array.from({ length: N }, (_, i) => i);
  const lens = [...att.len].sort((a, b) => a - b);
  const pct = (q: number) => (lens.length ? lens[Math.min(lens.length - 1, Math.floor(q * (lens.length - 1)))] : null);
  const two = all.filter((i) => att.len[i] >= 2);
  const four = all.filter((i) => att.len[i] >= 4);
  // Split-half correlation across attempts (n >= 4), Spearman-Brown to the full length.
  const A = pick(att.halfA, four); const B = pick(att.halfB, four);
  const ma = mean(A) ?? 0; const mb = mean(B) ?? 0;
  let sab = 0; let saa = 0; let sbb = 0;
  for (let k = 0; k < A.length; k += 1) { sab += (A[k] - ma) * (B[k] - mb); saa += (A[k] - ma) ** 2; sbb += (B[k] - mb) ** 2; }
  const r = saa && sbb ? sab / Math.sqrt(saa * sbb) : null;
  const sb = r === null ? null : (2 * r) / (1 + r);
  const rmsOf = (v: number[]) => { const m = mean(v); return m === null ? null : Math.sqrt(m); };
  const freeImplied = (idx: number[]) => {
    const i2 = idx.filter((i) => att.len[i] >= 2);
    const rf = rmsOf(pick(att.halfVar, i2)); const rm = rmsOf(pick(att.varGb, i2)); const fl = mean(pick(att.floorGb, i2));
    return rf === null || rm === null || fl === null || !rm ? null : (fl * rf) / rm;
  };
  const absMean = (m: QModel, idx: number[]) => mean(idx.map((i) => Math.abs(attErr[m][i])));
  const varMean = mean(att.varGb) ?? 0;
  const models = QUIZ_MODELS.map((m) => {
    const mae = absMean(m, all); const mse = mean(attErr[m].map((e) => e * e));
    return { model: m, maePct: mae, meanErrorPct: mean(attErr[m]), rmsePct: mse === null ? null : Math.sqrt(mse), fixableRmsPct: mse === null ? null : Math.sqrt(Math.max(0, mse - varMean)), maeAboveFloorPct: mae === null ? null : mae - (mean(att.floorGb) ?? 0) };
  });
  const byLength = LEN_BUCKETS.map(([lo, hi, label]) => {
    const idx = all.filter((i) => att.len[i] >= lo && att.len[i] <= hi);
    return {
      length: label, attempts: idx.length, share: N ? idx.length / N : null,
      floorPct: mean(pick(att.floorGb, idx)), floorSplitHalfPct: freeImplied(idx),
      mae: Object.fromEntries(QUIZ_MODELS.map((m) => [m, absMean(m, idx)])) as Record<QModel, number | null>,
    };
  });
  // Same per-question noise, other test lengths: resample each attempt's probabilities with replacement (seeded sample).
  const rg = rng32(seed + 12);
  const sampleIdx = N <= 100_000 ? all : Array.from({ length: 100_000 }, () => Math.floor(rg() * N));
  const hypothetical = HYPO_LENGTHS.map((L) => {
    let sum = 0;
    for (const i of sampleIdx) { const ps = gbPs[i]; const res = new Array(L); for (let k = 0; k < L; k += 1) res[k] = ps[Math.floor(rg() * ps.length)]; sum += scoreStats(res).mad; }
    return { questions: L, floorPct: sampleIdx.length ? sum / sampleIdx.length : null };
  });
  return {
    attempts: N,
    quizLength: { mean: mean(att.len), p10: pct(0.1), median: pct(0.5), p90: pct(0.9), max: lens.length ? lens[lens.length - 1] : null, buckets: byLength.map((b) => ({ length: b.length, attempts: b.attempts, share: b.share })) },
    floorPct: mean(att.floorGb),
    floorIfPredictingMedianPct: mean(att.floorMedGb),
    floorWithKtFitDiffProbsPct: mean(att.floorBl),
    noiseRmsPct: rmsOf(att.varGb),
    splitHalf: {
      attempts: two.length, noiseRmsPct: rmsOf(pick(att.halfVar, two)), modelNoiseRmsSameAttemptsPct: rmsOf(pick(att.varGb, two)),
      impliedFloorPct: freeImplied(all), correlationAttempts: four.length, halfCorrelation: r, spearmanBrownReliability: sb,
    },
    parallelQuiz: { pairs: parallel.n, maePrevQuizPct: parallel.n ? parallel.absDiff / parallel.n : null, maeBoostedTreesSamePct: parallel.n ? parallel.gbErr / parallel.n : null, maeDirectSamePct: parallel.n ? parallel.directErr / parallel.n : null },
    byLength, hypothetical, models,
  };
}

// ------------------------------------------------------------------------------------------------ range fix (fits)

/** Models with a shared-shift sigma table; live2 / live3 (improved / cold-start live-feature trees) only when they take the export. */
const RANGE_MODELS = ['gb', 'live', 'blend', 'live2'] as const;
type RangeModel = (typeof RANGE_MODELS)[number] | 'live3';
type RangeKind = 'quiz' | 'window';
interface RangeFits {
  sigma: Record<RangeKind, Record<'gb' | 'live' | 'blend', SigmaTable> & { live2?: SigmaTable; live3?: SigmaTable }>;
  residual: { quiz: { length: string; min: number; max: number; lo: number; hi: number; count: number; heldOutCoverage: number; fallback: boolean }[]; window: { questions: number; lo: number; hi: number; count: number; heldOutCoverage: number }[] };
  fitAssessments: { quizAttempts: number; quizAttemptsUsedForSigma: number; builtTests: Record<string, number>; builtTestsUsedForSigma: number };
  seconds: number;
}

/**
 * Fits both range fixes on part-B training students (never used to train the answer models): sigma tables by history bucket for
 * each model, for one-sitting quizzes and for built tests spread over days (separately, since a multi-day test drifts), by
 * maximum likelihood (eediRange.ts); and residual quantiles around the boosted trees' median score, by quiz length bucket and by
 * built-test length.
 */
function fitRanges(qs: AssessStore, ws: AssessStore, log: (m: string) => void, exportKind: 'live' | 'live2' | 'live3'): RangeFits {
  const t0 = Date.now();
  const allQ = qs.len.map((_, i) => i);
  const qIdx = sampleForFit(qs, allQ, 120_000);
  const wIdx: number[] = [];
  for (const N of WINDOW_NS) {
    const idx = ws.tag.map((t, i) => (t === N ? i : -1)).filter((i) => i >= 0);
    const cap = N >= 40 ? 5_000 : 12_000; const step = idx.length / Math.max(1, Math.min(cap, idx.length));
    for (let k = 0; k < Math.min(cap, idx.length); k += 1) wIdx.push(idx[Math.floor(k * step)]);
  }
  const sigma = { quiz: {}, window: {} } as RangeFits['sigma'];
  for (const m of [...RANGE_MODELS, 'live3'] as RangeModel[]) {
    if ((m === 'live2' || m === 'live3') && m !== exportKind) continue;
    const sq = fitSigmaTable(qs, m, 'one sitting (quiz)', qIdx);
    const sw = ws.size ? fitSigmaTable(ws, m, 'over days (built test)', wIdx) : fitSigmaTable(qs, m, 'over days (no built tests: quiz values)', qIdx);
    sigma.quiz[m] = sq; sigma.window[m] = sw;
    log(`range fit ${m}: sigma one sitting ${sq.buckets.map((b) => b.sigma).join('/')} (pooled ${sq.pooled.sigma}), over days ${sw.buckets.map((b) => b.sigma).join('/')} (pooled ${sw.pooled.sigma}) by history ${HIST_EDGES.join('/')}; ${sq.seconds + sw.seconds}s`);
  }
  const resQ = qs.len.map((n, i) => ({ n, r: (100 * qs.right[i]) / n - storedMedian(qs, 'gb', i) }));
  // A length bucket with fewer than 100 part-B attempts uses the residuals of all quiz attempts (fallback).
  const quiz = LEN_BUCKETS.map(([lo, hi, label]) => {
    const r = residualQuantiles(resQ.filter((x) => x.n >= lo && x.n <= hi).map((x) => x.r));
    return r.count >= 100 ? { length: label, min: lo, max: hi, ...r, fallback: false } : { length: label, min: lo, max: hi, ...residualQuantiles(resQ.map((x) => x.r)), bucketCount: r.count, fallback: true };
  });
  const window = WINDOW_NS.map((N) => ({ questions: N, ...residualQuantiles(ws.tag.map((t, i) => (t === N ? (100 * ws.right[i]) / ws.len[i] - storedMedian(ws, 'gb', i) : NaN)).filter(Number.isFinite)) }));
  log(`range fit residual quantiles: quizzes ${quiz.map((q) => `${q.length} [${q.lo.toFixed(1)}, ${q.hi.toFixed(1)}]`).join(', ')}; built ${window.map((w) => `${w.questions}q [${w.lo.toFixed(1)}, ${w.hi.toFixed(1)}]`).join(', ')}`);
  return {
    sigma, residual: { quiz, window },
    fitAssessments: { quizAttempts: qs.size, quizAttemptsUsedForSigma: qIdx.length, builtTests: Object.fromEntries(WINDOW_NS.map((N) => [N, ws.tag.filter((t) => t === N).length])), builtTestsUsedForSigma: wIdx.length },
    seconds: Math.round((Date.now() - t0) / 1000),
  };
}

/**
 * Point and 80% range of one test assessment for every variant compared in the report's "Range fix" section:
 * boosted trees (median and mean) with (a) the independent range, (b) the shared-shift range, (c) residual quantiles; the blend
 * and the live-feature trees with (a) and (b); and the running-accuracy baseline (point only).
 */
function rangeEntries(rf: RangeFits, kind: RangeKind, hist: number, ps: Record<string, number[]>, run: number, resid: { lo: number; hi: number }) {
  // (a) keeps the old range rule ('tails'); (b) uses the range whose mass is nearest 80% ('nearest', see distSummary).
  const S = (m: RangeModel, sg: number | null) => { const z = Float64Array.from(ps[m], logit); return distSummary(shiftDist(z, 0, z.length, sg ?? 0), sg === null ? 'tails' : 'nearest'); };
  const gI = S('gb', null); const gS = S('gb', sigmaOf(rf.sigma[kind].gb, hist));
  const bI = S('blend', null); const bS = S('blend', sigmaOf(rf.sigma[kind].blend, hist));
  const lI = S('live', null); const lS = S('live', sigmaOf(rf.sigma[kind].live, hist));
  const l2 = rf.sigma[kind].live2; const l2I = l2 ? S('live2', null) : null; const l2S = l2 ? S('live2', sigmaOf(l2, hist)) : null;
  const l3 = rf.sigma[kind].live3; const l3I = l3 ? S('live3', null) : null; const l3S = l3 ? S('live3', sigmaOf(l3, hist)) : null;
  const R = (d: ReturnType<typeof distSummary>): [number, number] => [d.lo, d.hi];
  return {
    gbMedInd: { point: gI.median, range: R(gI), mass: gI.mass },
    gbMedShift: { point: gS.median, range: R(gS), mass: gS.mass },
    gbMedResid: { point: gI.median, range: clip100([gI.median + resid.lo, gI.median + resid.hi]) },
    gbMeanInd: { point: gI.mean, range: R(gI), mass: gI.mass },
    gbMeanShift: { point: gS.mean, range: R(gS), mass: gS.mass },
    blendInd: { point: bI.mean, range: R(bI), mass: bI.mass },
    blendShift: { point: bS.mean, range: R(bS), mass: bS.mass },
    liveInd: { point: lI.median, range: R(lI), mass: lI.mass },
    liveShift: { point: lS.median, range: R(lS), mass: lS.mass },
    ...(l2I && l2S ? { live2Ind: { point: l2I.median, range: R(l2I), mass: l2I.mass }, live2Shift: { point: l2S.median, range: R(l2S), mass: l2S.mass } } : {}),
    ...(l3I && l3S ? { live3Ind: { point: l3I.median, range: R(l3I), mass: l3I.mass }, live3Shift: { point: l3S.median, range: R(l3S), mass: l3S.mass } } : {}),
    running: { point: 100 * run },
  };
}

// ------------------------------------------------------------------------------------------------ main

/** Models scored on every answer (and, from their per-question probabilities, on quiz scores). */
const MODELS = ['kt', 'ktFit', 'ktFitDiff', 'lrRich', 'gbdt', 'gbdtLive', 'gbdt2', 'gbdtLive2', 'gbdt3', 'gbdtLive3', 'runningAccuracy', 'questionAccuracy', 'lastQuiz'] as const;
/** Models scored on quiz scores only. */
const QUIZ_ONLY = ['gbdtMedian', 'quizDirect', 'gbdt2Median', 'quizDirect2', 'gbdt3Median', 'quizDirect3'] as const;
const QUIZ_MODELS = [...MODELS, ...QUIZ_ONLY] as const;
type Model = (typeof MODELS)[number];
type QModel = (typeof QUIZ_MODELS)[number];
const BASELINES: Model[] = ['runningAccuracy', 'questionAccuracy', 'lastQuiz'];
const MODEL_LABEL: Record<QModel, string> = {
  kt: 'Our KT, live defaults',
  ktFit: 'Our KT, fitted',
  ktFitDiff: 'Our KT, fitted + difficulty',
  lrRich: 'New: logistic, rich features',
  gbdt: 'New: boosted trees',
  gbdtLive: 'New: boosted trees, live features only',
  gbdtMedian: 'New: boosted trees, median score',
  quizDirect: 'New: direct quiz-score model',
  gbdt2: 'Improved: boosted trees (ratings, decay, tuned)',
  gbdtLive2: 'Improved: boosted trees, live features only',
  gbdt2Median: 'Improved: boosted trees, median score',
  quizDirect2: 'Improved: direct test-score model',
  gbdt3: 'Cold start: boosted trees (+ class features)',
  gbdtLive3: 'Cold start: boosted trees, live features only (+ class features)',
  gbdt3Median: 'Cold start: boosted trees, median score',
  quizDirect3: 'Cold start: direct test-score model',
  runningAccuracy: 'Baseline 1: student running accuracy',
  questionAccuracy: 'Baseline 2: question accuracy (train students)',
  lastQuiz: 'Baseline 3: student last quiz score',
};
const LEN_BUCKETS: [number, number, string][] = [[1, 4, '1-4'], [5, 9, '5-9'], [10, 14, '10-14'], [15, 19, '15-19'], [20, 1e9, '20+']];
const HYPO_LENGTHS = [5, 10, 15, 20, 40];

/** Models scored on the longer built tests (Eedi windows) and the ASSISTments assignments. */
const LONG_MODELS = ['ktFitDiff', 'gbdt', 'gbdtMedian', 'gbdtLive', 'gbdt2', 'gbdt2Median', 'gbdtLive2', 'gbdt3', 'gbdt3Median', 'gbdtLive3', 'runningAccuracy', 'questionAccuracy'] as const;
/** Old models (before the improvements) and new ones, for the report's "Improvements" table. */
const OLD_LONG: string[] = ['ktFitDiff', 'gbdt', 'gbdtMedian', 'gbdtLive', 'quizDirect'];
const NEW_LONG: string[] = ['gbdt2', 'gbdt2Median', 'gbdtLive2', 'quizDirect2', 'testDirect'];
/** Cold-start models (class features), for the report's history rows. */
const COLD_LONG: string[] = ['gbdt3', 'gbdt3Median', 'gbdtLive3', 'quizDirect3', 'testDirect3'];
/** Student history groups (earlier answers before the test) for the cold-start rows. */
const HIST_GROUPS: [number, number, string][] = [[0, 19, '0-19'], [20, 99, '20-99'], [100, 1e9, '100+']];
type LModel = (typeof LONG_MODELS)[number];
const WINDOW_NS = [20, 40];
const WINDOW_DAYS = 14;

/** Per built test (or long quiz): length, floor, actual, each model's error and 80%-range hit (NaN = no range). */
class LongRec {
  len: number[] = []; floor: number[] = []; floorMed: number[] = []; actual: number[] = []; spanDays: number[] = []; quizzes: number[] = []; floor2: number[] = [];
  err: Record<string, number[]> = {}; cov: Record<string, number[]> = {}; width: Record<string, number[]> = {};
  /** floor2: the noise floor from the improved model's per-question probabilities (NaN if not given). */
  add(len: number, floor: number, floorMed: number, actual: number, preds: Record<string, number>, ranges: Record<string, [number, number] | undefined>, spanDays = NaN, quizzes = NaN, floor2 = NaN) {
    const i0 = this.len.length;
    this.len.push(len); this.floor.push(floor); this.floorMed.push(floorMed); this.actual.push(actual); this.spanDays.push(spanDays); this.quizzes.push(quizzes); this.floor2.push(floor2);
    for (const [m, p] of Object.entries(preds)) {
      for (const k of [this.err, this.cov, this.width]) { const a = (k[m] ??= []); while (a.length < i0) a.push(NaN); }
      (this.err[m] ??= []).push(p - actual);
      const r = ranges[m];
      (this.cov[m] ??= []).push(r ? (actual >= r[0] - 1e-9 && actual <= r[1] + 1e-9 ? 1 : 0) : NaN);
      (this.width[m] ??= []).push(r ? r[1] - r[0] : NaN);
    }
  }
  /** Summary over the records idx (all if omitted). */
  summary(idx?: number[]) {
    const all = idx ?? this.len.map((_, i) => i);
    const mean = (a: number[]) => { let s2 = 0; let n = 0; for (const i of all) { const v = a[i]; if (Number.isFinite(v)) { s2 += v; n += 1; } } return n ? s2 / n : null; };
    const floor = mean(this.floor);
    const lens = all.map((i) => this.len[i]).sort((a, b) => a - b);
    const models = Object.fromEntries(Object.keys(this.err).map((m) => {
      const absE = this.err[m].map(Math.abs); const sq = this.err[m].map((e) => e * e);
      const mae = mean(absE); const mse = mean(sq);
      return [m, { maePct: mae, aboveFloorPct: mae === null || floor === null ? null : mae - floor, rmsePct: mse === null ? null : Math.sqrt(mse), meanErrorPct: mean(this.err[m]), coverage80: mean(this.cov[m]), meanRangeWidthPct: mean(this.width[m]) }];
    }));
    return {
      count: all.length, meanLength: mean(this.len), medianLength: lens.length ? lens[Math.floor((lens.length - 1) / 2)] : null,
      floorPct: floor, floorIfPredictingMedianPct: mean(this.floorMed), floorImprovedModelPct: mean(this.floor2), meanActualPct: mean(this.actual), meanSpanDays: mean(this.spanDays), meanQuizzes: mean(this.quizzes), models,
    };
  }
}

/** The restricted (live-feature) answer model as plain JSON: trees, feature order and how each feature is computed. */
function exportLiveModel(gb: Gbdt, g0: number, extra: Record<string, unknown>, feats: readonly number[] = LIVE_FEATS, how: (i: number) => string = (i) => LIVE_FEAT_HOW[i], caps = { maxTrees: 150, maxDepth: 5, note: 'capped to keep the file small; the full 29-feature model is not exported' }) {
  const p6 = (v: number) => Number(v.toPrecision(6));
  return {
    model: 'gradient-boosted trees (binary log-loss) for P(next answer right), trained on Eedi NeurIPS 2020 training students',
    script: 'backend/src/scripts/eediSim.ts (trainNewModels, exportLiveModel)',
    output: 'P(correct) = 1 / (1 + exp(-(base + sum over trees of the value of the leaf reached)))',
    traversal: 'each tree: start at node 0; while feat[k] >= 0, go to left[k] if x[feat[k]] <= thr[k] else right[k]; then add value[k] (value is 0 on inner nodes)',
    g0, g0Meaning: 'prior accuracy used in every smoothed accuracy feature (Eedi training global share right); ENARA can keep it or use its own',
    logitClip: 1e-4,
    caps,
    features: feats.map((i, k) => ({ index: k, name: ALL3_NAMES[i], how: how(i) })),
    base: p6(gb.base),
    // Thresholds are kept exact (they are data values, so x == thr happens and rounding would flip those rows); leaf values 6 digits.
    trees: gb.feat.map((f, t) => ({
      feat: Array.from(f), thr: Array.from(gb.thr[t], (v, k) => (f[k] >= 0 ? v : 0)), left: Array.from(gb.left[t]), right: Array.from(gb.right[t]),
      value: Array.from(gb.value[t], (v, k) => (f[k] < 0 ? p6(v) : 0)),
    })),
    ...extra,
  };
}

/** The shared-shift range for the exported live-feature model: sigma table and how to use it (eedi_gbdt_model.json, rangeShift). */
function exportRangeShift(rf: RangeFits, groups: { key: string; kind: string; count: number; variants: Record<string, { coverage80: number | null; meanWidthPct: number | null }> }[], model: 'live' | 'live2' | 'live3' = 'live') {
  const ind = `${model}Ind`; const shift = `${model}Shift`;
  const sq = rf.sigma.quiz[model]; const sw = rf.sigma.window[model];
  if (!sq || !sw) throw new Error(`no sigma table for ${model}`);
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const bucketRows = sq.buckets.map((b, k) => ({ bucket: k, earlierAnswersMin: k === 0 ? 0 : HIST_EDGES[k - 1], earlierAnswersMax: k < HIST_EDGES.length ? HIST_EDGES[k] - 1 : null }));
  const pick = (k: string, v: string) => { const g = groups.find((x) => x.key === k); const x = g?.variants[v]; return g && x ? { assessments: g.count, coverage80: x.coverage80 === null ? null : r3(x.coverage80), meanWidthPoints: x.meanWidthPct === null ? null : r3(x.meanWidthPct) } : null; };
  return {
    what: '80% range for a whole assessment score (share right over its questions) from this model\'s per-question P(right), allowing for one student\'s answers in an assessment moving together (current ability, topic, the day): every question of the assessment gets the same shift u ~ Normal(0, sigma^2) on the logit scale.',
    fittedOn: 'held-out Eedi training students (part B: never used to train the trees), by maximum likelihood of their assessment scores with this model\'s own probabilities; Poisson-binomial with u integrated by 20-point Gauss-Hermite quadrature. script: backend/src/scripts/eediSim.ts (fitRanges) + eediRange.ts',
    historyBuckets: bucketRows,
    sigma: { oneSitting: sq.buckets.map((b) => b.sigma), overDays: sw.buckets.map((b) => b.sigma) },
    pooledSigma: { oneSitting: sq.pooled.sigma, overDays: sw.pooled.sigma },
    sigmaMeaning: 'sigma[kind][bucket]: oneSitting for a test or quiz taken in one go (fitted on Eedi quizzes); overDays for questions answered over several days (fitted on Eedi tests built from the next 20 or 40 answers in a topic within 14 days, about 5-7 days on average). bucket from the student\'s number of earlier answers before the assessment (historyBuckets).',
    use: [
      '1. For each question j of the assessment (n questions), z_j = logit(P(right)) from this model, P clipped to [1e-4, 1 - 1e-4].',
      '2. sigma = sigma[kind][bucket]. a = sqrt(1 + pi * sigma^2 / 8): scaling z by a keeps the average P(right) over u at the model\'s own P(right), so the point estimate does not move.',
      '3. For each quadrature point h (T[h], W[h] below): p_jh = sigmoid(a * z_j + sigma * T[h]); the distribution of the number right k = 0..n by the Poisson-binomial DP (d[0] = 1; for each question, for k from j+1 down to 1: d[k] = d[k] (1 - p) + d[k-1] p; d[0] *= 1 - p). Mix: dist[k] = sum over h of W[h] * d_h[k].',
      '4. 80% range: L = lowest k with cumulative dist >= 0.1, H = lowest k with cumulative dist >= 0.9; of the four ranges [lo, hi] with lo in {L, L + 1}, hi in {H - 1, H}, lo <= hi, keep the one whose mass (sum of dist[lo..hi]) is nearest 0.8 (ties: the wider). Whole-number scores make [L, H] hold more than 80%; this keeps the range about 80%. Report 100 lo / n to 100 hi / n. Median = lowest k with cumulative >= 0.5; mean = sum k dist[k] / n x 100 (about the plain mean of P(right) x 100).',
      'Same result by random draws (slower; use a seeded generator): draw u ~ Normal(0, sigma^2) M >= 2000 times, each time the Poisson-binomial with p_j = sigmoid(a z_j + u), and average the distributions.',
    ],
    quadrature: { points: GH_POINTS, T: Array.from(GH.T, (v) => Number(v.toPrecision(15))), W: Array.from(GH.W, (v) => Number(v.toPrecision(15))), meaning: 'E f(u) for u ~ Normal(0, 1) ~ sum W[h] f(T[h]); for Normal(0, sigma^2) use sigma * T[h]' },
    checkOnEediTestStudents: {
      oldIndependentRange: { allQuizzes: pick('quizAll', ind), quizzes20Plus: pick('quiz20', ind), built20: pick('built20', ind), built40: pick('built40', ind) },
      sharedShiftRange: { allQuizzes: pick('quizAll', shift), quizzes20Plus: pick('quiz20', shift), built20: pick('built20', shift), built40: pick('built40', shift) },
      note: 'coverage = share of test assessments whose real score fell inside the range (target 0.8). The old rule holds 80% or more of its own distribution because scores are whole numbers right (85-90% on short quizzes); the shared-shift rule (step 4) takes the range nearest 80%.',
    },
  };
}

/** Plain evaluation of an exported model (what a consumer of the JSON would do), used to check the export. */
function evalExported(m: { base: number; trees: { feat: number[]; thr: number[]; left: number[]; right: number[]; value: number[] }[] }, x: ArrayLike<number>): number {
  let s = m.base;
  for (const t of m.trees) { let k = 0; while (t.feat[k] >= 0) k = x[t.feat[k]] <= t.thr[k] ? t.left[k] : t.right[k]; s += t.value[k]; }
  return 1 / (1 + Math.exp(-s));
}

async function main() {
  // --report-only <metrics.json> [--out dir]: re-write the report from saved metrics (no data needed).
  const ro = process.argv.indexOf('--report-only');
  if (ro >= 0) {
    const mFile = path.resolve(process.argv[ro + 1]);
    const oi = process.argv.indexOf('--out');
    const outDir = oi >= 0 ? path.resolve(process.argv[oi + 1]) : path.dirname(mFile);
    const saved = JSON.parse(readFileSync(mFile, 'utf8'));
    writeFileSync(path.join(outDir, 'EEDI_SIM_REPORT.md'), report(saved, saved.data.testStudentsUsed));
    return;
  }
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
  const qArea = new Map<number, number>();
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
    const area = ancestorAt(deepest, 2);
    if (area !== null) qArea.set(q, area);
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
  const rQuiz = new Int32Array(rN).fill(-1);
  // Class (GroupId) of each answer, for the cold-start class features; -1 when missing.
  const tGroup = new Int32Array(tA.length).fill(-1); const rGroup = new Int32Array(rN).fill(-1);
  await eachRow(fAns, (r, c) => {
    need(c, ['AnswerId', 'DateAnswered', 'QuizId'], fAns);
    const a = Number(r[c.AnswerId]);
    if (a > maxA || a < 0) return;
    const i = pos[a];
    if (i === -1) return;
    const d = r[c.DateAnswered].trim().replace(' ', 'T');
    const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(d) ? d : `${d}Z`);
    const gv = c.GroupId === undefined ? NaN : Number(r[c.GroupId]); const g = Number.isFinite(gv) && gv >= 0 ? gv : -1;
    if (i < -1) { rTime[-i - 2] = t; rQuiz[-i - 2] = Number(r[c.QuizId]); rGroup[-i - 2] = g; return; }
    tTime[i] = t;
    tQuiz[i] = Number(r[c.QuizId]);
    tGroup[i] = g;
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

  // Richer models, trained on training students only (see trainNewModels).
  const quizRight = new Map<number, number>(); const quizTotal = new Map<number, number>();
  for (let j = 0; j < rN; j += 1) { const z = rQuiz[j]; if (z < 0) continue; quizRight.set(z, (quizRight.get(z) ?? 0) + rY.a[j]); quizTotal.set(z, (quizTotal.get(z) ?? 0) + 1); }
  // Ability-adjusted question easiness (improvement features), on training students only.
  let maxQ = 0; for (const q of qSkill.keys()) if (q > maxQ) maxQ = q;
  const csr = fit.csr;
  const ez = fitEasiness(maxQ + 1, csr.users.map((_, u) => csr.order.subarray(csr.off[u], csr.off[u + 1])), rQ.a, rY.a, globalAcc);
  log(`question easiness (ability-adjusted) fitted on ${csr.users.length} training students (${ez.seconds}s)`);
  const ctx: FeatCtx = { paramsOf: fit.paramsOf, qSkill, qArea, qTopic, qRight, qTotal, quizRight, quizTotal, g0: globalAcc, ez, cls: null };
  // Cold start (eediClass.ts): one overall rating per student over every student's answers in time order (training students with
  // their own answers left out of the question easiness, as everywhere), then the class index over every answer with a class.
  const tCls = Date.now();
  for (const list of byStudent.values()) list.sort((a, b) => tTime[a] - tTime[b] || tA[a] - tA[b]);
  const rRat = new Float32Array(rN); const tRat = new Float32Array(tA.length);
  const classInfo = ((): Record<string, unknown> => { // block: the event arrays are freed once the index is built
  let nEv = 0; for (let u = 0; u < csr.users.length; u += 1) nEv += csr.off[u + 1] - csr.off[u]; for (const l of byStudent.values()) nEv += l.length;
  const ev = { key: new Int32Array(nEv), t: new Float64Array(nEv), y: new Uint8Array(nEv), user: new Int32Array(nEv), topic: new Int32Array(nEv), skill: new Int32Array(nEv), ratDelta: new Float32Array(nEv), first: new Uint8Array(nEv) };
  let e0 = 0; let withGroup = 0;
  const ratePass = (rows: ArrayLike<number>, Q: ArrayLike<number>, Y: ArrayLike<number>, T: ArrayLike<number>, G: ArrayLike<number>, R: Float32Array, uid: number, ownEz: Map<number, [number, number]> | null) => {
    let th = 0; let n = 0; const last = new Map<number, number>();
    for (let x = 0; x < rows.length; x += 1) {
      const j = rows[x]; const q = Q[j]; const y = Y[j];
      const p = sigmoid(ez.c + easinessOf(ez, q, ownEz) + th); th += kOf(RATING_K.overall, n) * (y - p); n += 1; R[j] = th;
      const g = G[j]; const prev = g >= 0 ? last.get(g) : undefined; if (g >= 0) { last.set(g, th); withGroup += 1; }
      ev.key[e0] = g; ev.t[e0] = T[j]; ev.y[e0] = y; ev.user[e0] = uid; ev.topic[e0] = qTopic.get(q) ?? -1; ev.skill[e0] = qSkill.get(q) ?? -1;
      ev.ratDelta[e0] = th - (prev ?? 0); ev.first[e0] = g >= 0 && prev === undefined ? 1 : 0; e0 += 1;
    }
  };
  for (let u = 0; u < csr.users.length; u += 1) { const rows = csr.order.subarray(csr.off[u], csr.off[u + 1]); ratePass(rows, rQ.a, rY.a, rTime, rGroup, rRat, csr.users[u], ownEasinessSums(ez, u, rows, rQ.a, rY.a)); }
  for (const [u, l] of byStudent) ratePass(l, tQ, tY, tTime, tGroup, tRat, u, null);
  const clsEv: ClassEvents = { n: e0, ...ev };
  if (!withGroup) { log('cold start: no GroupId in the answer metadata; class features stay at their defaults'); return { used: false, answersWithClass: 0, answers: e0 }; }
  {
    const ix = new ClassIndex(clsEv);
    const chk = checkClassIndex(ix, clsEv, 2000, o.seed + 77);
    ctx.cls = { ix, k: 10, kTopic: 10 };
    const seconds = Math.round((Date.now() - tCls) / 1000);
    log(`cold start: class index over ${withGroup.toLocaleString('en-US')} of ${e0.toLocaleString('en-US')} answers, ${ix.classes} classes (${ix.seconds}s); leak check ${chk.queries} queries, max difference ${chk.maxDiff}; ${seconds}s`);
    return { used: true, answersWithClass: withGroup, answers: e0, classes: ix.classes, indexSeconds: ix.seconds, leakCheck: { ...chk, what: 'brute force on sampled answers, through the same leave-student-out code the models use: other students of the same class strictly before the answer time (counts, rights, topic, skill, classmates, ratings)' }, seconds };
  }
  })();
  const nm = trainNewModels(ctx, fit.csr, rQ.a, rY.a, rTime, rQuiz, { G: rGroup, R: rRat }, blend, { seed: o.seed, gbdtRows: o.gbdtRows, gbdtRounds: o.gbdtRounds, quizShare: o.quizShare, quizRows: o.quizRows, tuneRows: o.tuneRows, tuneSeconds: o.tuneSeconds, gb2Rounds: o.gb2Rounds, gb2Seconds: o.gb2Seconds, gb3Seconds: o.gb3Seconds, log });
  // Range fix: sigma tables and residual quantiles on part-B training students (see fitRanges, eediRange.ts).
  const rf = fitRanges(nm.quizStore, nm.winStore, log, nm.exportKind);
  nm.quizStore.z = {}; nm.winStore.z = {};
  const tTest0 = Date.now();

  // Metrics holders.
  // One row per scored answer (predictions of every model); metrics by skill or topic are computed from index lists.
  const recP = Object.fromEntries(MODELS.map((m) => [m, [] as number[]])) as Record<Model, number[]>;
  const recY: number[] = []; const recSkill: number[] = []; const recTopic: number[] = [];
  const quizAll = Object.fromEntries(QUIZ_MODELS.map((m) => [m, new QuizMetric()])) as Record<QModel, QuizMetric>;
  const quizByTopic = new Map<number, Record<QModel, QuizMetric>>();
  const holder = <T>(map: Map<number, Record<QModel, T>>, k: number, make: () => T) => {
    let h = map.get(k); if (!h) { h = Object.fromEntries(QUIZ_MODELS.map((m) => [m, make()])) as Record<QModel, T>; map.set(k, h); } return h;
  };
  let attempts = 0; let quizStudents = 0;
  // Per quiz attempt, for the noise floor: length, floors and variances from the per-question probabilities, split-half halves,
  // each quiz model's error.
  const att = { len: [] as number[], floorGb: [] as number[], varGb: [] as number[], floorMedGb: [] as number[], floorBl: [] as number[], varBl: [] as number[], halfVar: [] as number[], halfA: [] as number[], halfB: [] as number[], actual: [] as number[], floorGb2: [] as number[], floorMedGb2: [] as number[] };
  const attErr = Object.fromEntries(QUIZ_MODELS.map((m) => [m, [] as number[]])) as Record<QModel, number[]>;
  const attGbPs: number[][] = [];
  const parallel = { n: 0, absDiff: 0, gbErr: 0, directErr: 0 };
  const halfRng = rng32(o.seed + 11);
  const fbuf = new Float32Array(NW); let qbuf = new Float32Array(64 * NW); const qfBuf = new Float32Array(NQF); const lbuf = new Float32Array(NLF); const lbuf2 = new Float32Array(NLF2); const afBuf = new Float32Array(NAS);
  const lbuf3 = new Float32Array(NLF3); const af3Buf = new Float32Array(NAS3);
  // Cold start: earlier answers before each scored answer / quiz / built test, and first quiz attempts (no history at all).
  const recHist: number[] = []; const attHist: number[] = []; const winHist = new Map<number, number[]>(WINDOW_NS.map((N) => [N, []]));
  const firstRec = new LongRec(); let firstAttempts = 0;
  const attCov = Object.fromEntries(QUIZ_MODELS.map((m) => [m, [] as number[]])) as Record<QModel, number[]>;
  // Longer built tests: the next N answers in the quiz's top-level topic within WINDOW_DAYS of a quiz start (non-overlapping).
  const windows = new Map<number, LongRec>(WINDOW_NS.map((N) => [N, new LongRec()]));
  const windowsTried = new Map<number, number>(WINDOW_NS.map((N) => [N, 0]));
  const wb = { b: new Float32Array(64 * NW) };
  const TA: RowArrays = { Q: tQ, Y: tY, T: tTime, QZ: tQuiz, G: tGroup, topicOf: qTopic };
  const winModels = { gb: nm.gb, gbLive: nm.gbLive, gb2: nm.gb2, gbLive2: nm.gbLive2, gb3c: nm.gb3c, gbLive3c: nm.gbLive3c, blend };
  // Cold-start trees = improved trees + correction trees: P = sigmoid(improved raw score + correction raw score).
  const p23 = (x: Float32Array, o: number): [number, number, number, number] => { const z2 = gbdtRaw(nm.gb2, x, o); const zl2 = gbdtRaw(nm.gbLive2, toLive2(x, o, lbuf2), 0); return [sigmoid(z2), sigmoid(z2 + gbdtRaw(nm.gb3c, x, o)), sigmoid(zl2), sigmoid(zl2 + gbdtRaw(nm.gbLive3c, toLive3(x, o, lbuf3), 0))]; };
  // Range fix on test students: every quiz attempt, and every built test.
  const quizRange = new RangeRec();
  const winRange = new Map<number, RangeRec>(WINDOW_NS.map((N) => [N, new RangeRec()]));
  const lenBucketOf = (n: number) => Math.max(0, LEN_BUCKETS.findIndex(([lo, hi]) => n >= lo && n <= hi));
  const exportCheck: number[][] = []; const exportCheckP: number[] = []; const exportCheck2: number[][] = []; const exportCheckP2: number[] = []; const exportCheck3: number[][] = []; const exportCheckP3: number[] = [];
  const tWin = { ms: 0 };

  for (const list of byStudent.values()) {
    list.sort((a, b) => tTime[a] - tTime[b] || tA[a] - tA[b]);
    const states = new Map<number, SkillState>();
    const statesF = new Map<number, SkillState>();
    const kStates = new Map<number, KState>(); // the fit's arithmetic, to check it against the engine on every test answer
    let right = 0; let seen = 0;
    let lastQuiz: number | null = null;
    let lastQuizEnd = NaN; let lastQuizId = -1;
    let attemptNo = 0;
    let usedForQuiz = false;
    const fs = new FeatState(ctx, null);
    // Length of the attempt each answer belongs to (quiz context of the questions in a built test).
    const attLenAt = attemptLengths(list, tQuiz);
    const windowEnd = new Map<string, number>(); // `${N}:${topic}` -> time of the last answer of the previous built test
    // Quiz attempts: consecutive runs of the same QuizId in the student's time order.
    for (let s = 0; s < list.length;) {
      let e = s;
      while (e + 1 < list.length && tQuiz[list[e + 1]] === tQuiz[list[s]]) e += 1;
      const items = list.slice(s, e + 1);
      const startAt = new Date(tTime[items[0]]);
      fs.beginAttempt(tQuiz[items[0]], items.length, tGroup[items[0]]);
      // Cold start: the first attempt (no earlier answer at all), for the history rows only: improved vs cold-start trees from the
      // state at its start, the global guess (prior accuracy) and the class guess (classmates' earlier accuracy).
      if (attemptNo === 0) {
        if (items.length * NW > qbuf.length) qbuf = new Float32Array(items.length * NW);
        const p: Record<'gb' | 'gb2' | 'gb3' | 'l2' | 'l3', number[]> = { gb: [], gb2: [], gb3: [], l2: [], l3: [] };
        items.forEach((i, x) => {
          fs.features(tQ[i], tTime[items[0]], qbuf, x * NW, true); p.gb.push(gbdtProb(nm.gb, qbuf, x * NW));
          const [a2, a3, l2, l3] = p23(qbuf, x * NW); p.gb2.push(a2); p.gb3.push(a3); p.l2.push(l2); p.l3.push(l3);
        });
        const actual = (100 * items.reduce((a, i) => a + tY[i], 0)) / items.length; const sGb = scoreStats(p.gb); const s2 = scoreStats(p.gb2); const s3 = scoreStats(p.gb3);
        const m2 = (a: number[]) => (100 * a.reduce((x2, v) => x2 + v, 0)) / a.length;
        const clsAcc = 100 * fs.classAt(tGroup[items[0]], -1, -1, tTime[items[0]]).acc;
        firstRec.add(items.length, sGb.mad, sGb.madFromMedian, actual,
          { gbdt2: s2.mean, gbdt2Median: s2.median, gbdtLive2: m2(p.l2), gbdt3: s3.mean, gbdt3Median: s3.median, gbdtLive3: m2(p.l3), runningAccuracy: 100 * globalAcc, classGuess: clsAcc },
          { gbdt2: range80(p.gb2), gbdt2Median: range80(p.gb2), gbdtLive2: range80(p.l2), gbdt3: range80(p.gb3), gbdt3Median: range80(p.gb3), gbdtLive3: range80(p.l3) }, NaN, NaN, s2.mad);
        firstAttempts += 1;
      }
      // (b) the quiz, predicted from the state frozen at its start, before any of its answers.
      if (attemptNo >= 1) {
        const ktPs = items.map((i) => { const st = states.get(qSkill.get(tQ[i])!); return pCorrect(st ? masteryNow(st, startAt) : params.L0); });
        const qPs = items.map((i) => qAcc(tQ[i]));
        const actual = (100 * items.reduce((a, i) => a + tY[i], 0)) / items.length;
        const run = seen ? (right + 2 * globalAcc) / (seen + 2) : globalAcc;
        const fitPs = items.map((i) => { const sk = qSkill.get(tQ[i])!; const pf = fit.paramsOf(sk); const st = statesF.get(sk); return pCorrectFit(pf, st ? masteryNow(st, startAt) : pf.L0); });
        const blendPs = fitPs.map((pf, x) => blend(pf, qPs[x], run));
        const mean = (a: number[]) => (100 * a.reduce((s2, v) => s2 + v, 0)) / a.length;
        // Rich features frozen at the attempt start.
        if (items.length * NW > qbuf.length) qbuf = new Float32Array(items.length * NW);
        const gbPs: number[] = []; const lrPs: number[] = []; const livePs: number[] = []; const gb2Ps: number[] = []; const live2Ps: number[] = []; const gb3Ps: number[] = []; const live3Ps: number[] = [];
        items.forEach((i, x) => {
          fs.features(tQ[i], tTime[items[0]], qbuf, x * NW, true); gbPs.push(gbdtProb(nm.gb, qbuf, x * NW)); lrPs.push(richLrProb(nm.lr, qbuf, x * NW)); livePs.push(gbdtProb(nm.gbLive, toLive(qbuf, x * NW, lbuf), 0));
          const [a2, a3, l2, l3] = p23(qbuf, x * NW); gb2Ps.push(a2); live2Ps.push(l2); gb3Ps.push(a3); live3Ps.push(l3);
        });
        fs.quizFeatures(tTime[items[0]], items.map((i) => tQ[i]), gbPs, lrPs, blendPs, qfBuf, 0);
        const direct = nm.directPredict(qfBuf);
        fs.assessFeatures(tTime[items[0]], items.map((i) => tQ[i]), { gb2: gb2Ps, gb: gbPs, live2: live2Ps, bl: blendPs }, tQuiz[items[0]], afBuf, 0);
        const direct2 = directPredict(nm.quizDirect2, afBuf, 0, lenBucket(items.length));
        af3Buf.set(afBuf); fs.assess3Features(tTime[items[0]], items.map((i) => tQ[i]), tGroup[items[0]], gb3Ps, af3Buf, NAS);
        const direct3 = directPredict(nm.quizDirect3, af3Buf, 0, lenBucket(items.length));
        const stGb = scoreStats(gbPs); const stBl = scoreStats(blendPs); const stGb2 = scoreStats(gb2Ps); const stGb3 = scoreStats(gb3Ps);
        const preds: Record<QModel, number> = {
          kt: mean(ktPs),
          ktFit: mean(fitPs),
          ktFitDiff: mean(blendPs),
          lrRich: mean(lrPs),
          gbdt: stGb.mean,
          gbdtLive: mean(livePs),
          gbdtMedian: stGb.median,
          quizDirect: direct.point,
          gbdt2: stGb2.mean,
          gbdtLive2: mean(live2Ps),
          gbdt2Median: stGb2.median,
          quizDirect2: direct2.point,
          gbdt3: stGb3.mean,
          gbdtLive3: mean(live3Ps),
          gbdt3Median: stGb3.median,
          quizDirect3: direct3.point,
          runningAccuracy: 100 * run,
          questionAccuracy: (100 * qPs.reduce((a, b) => a + b, 0)) / items.length,
          lastQuiz: lastQuiz ?? 100 * run,
        };
        // Noise floor inputs.
        const n = items.length;
        att.floorGb2.push(stGb2.mad); att.floorMedGb2.push(stGb2.madFromMedian);
        attHist.push(fs.seen);
        att.len.push(n); att.floorGb.push(stGb.mad); att.varGb.push(stGb.variance); att.floorMedGb.push(stGb.madFromMedian); att.floorBl.push(stBl.mad); att.varBl.push(stBl.variance); att.actual.push(actual);
        attGbPs.push(gbPs);
        if (n >= 2) {
          const perm = items.map((i) => tY[i]);
          for (let k = n - 1; k > 0; k -= 1) { const r = Math.floor(halfRng() * (k + 1)); [perm[k], perm[r]] = [perm[r], perm[k]]; }
          const nA = Math.floor(n / 2); const nB = n - nA;
          let ra = 0; for (let k = 0; k < nA; k += 1) ra += perm[k];
          let rb = 0; for (let k = nA; k < n; k += 1) rb += perm[k];
          const A = (100 * ra) / nA; const B = (100 * rb) / nB;
          att.halfVar.push(((nA * nB) / (n * n)) * (A - B) ** 2); att.halfA.push(A); att.halfB.push(B);
        } else { att.halfVar.push(NaN); att.halfA.push(NaN); att.halfB.push(NaN); }
        for (const m of QUIZ_MODELS) attErr[m].push(preds[m] - actual);
        quizRange.add(n, stGb.mad, actual, { ...rangeEntries(rf, 'quiz', fs.seen, { gb: gbPs, live: livePs, blend: blendPs, live2: live2Ps, live3: live3Ps }, run, rf.residual.quiz[lenBucketOf(n)]), direct2: { point: direct2.point, range: direct2.range }, direct3: { point: direct3.point, range: direct3.range } });
        if (lastQuiz !== null && lastQuizId !== tQuiz[items[0]] && tTime[items[0]] - lastQuizEnd <= 7 * DAY) {
          parallel.n += 1; parallel.absDiff += Math.abs(lastQuiz - actual); parallel.gbErr += Math.abs(preds.gbdt - actual); parallel.directErr += Math.abs(preds.quizDirect - actual);
        }
        const topicCount = new Map<number, number>();
        for (const i of items) { const t = qTopic.get(tQ[i]); if (t !== undefined) topicCount.set(t, (topicCount.get(t) ?? 0) + 1); }
        const topic = [...topicCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
        for (const m of QUIZ_MODELS) {
          const rng = m === 'kt' ? range80(ktPs) : m === 'ktFit' ? range80(fitPs) : m === 'ktFitDiff' ? range80(blendPs) : m === 'questionAccuracy' ? range80(qPs)
            : m === 'lrRich' ? range80(lrPs) : m === 'gbdt' || m === 'gbdtMedian' ? range80(gbPs) : m === 'gbdtLive' ? range80(livePs) : m === 'quizDirect' ? direct.range
              : m === 'gbdt2' || m === 'gbdt2Median' ? range80(gb2Ps) : m === 'gbdtLive2' ? range80(live2Ps) : m === 'quizDirect2' ? direct2.range
                : m === 'gbdt3' || m === 'gbdt3Median' ? range80(gb3Ps) : m === 'gbdtLive3' ? range80(live3Ps) : m === 'quizDirect3' ? direct3.range : undefined;
          quizAll[m].add(preds[m], actual, rng);
          attCov[m].push(rng ? (actual >= rng[0] - 1e-9 && actual <= rng[1] + 1e-9 ? 1 : 0) : NaN);
          if (topic !== undefined) holder(quizByTopic, topic, () => new QuizMetric())[m].add(preds[m], actual, rng);
        }
        attempts += 1; usedForQuiz = true;

        // Longer built tests starting at this quiz start: the next N answers in the quiz's main top-level topic within
        // WINDOW_DAYS, predicted from the same frozen state (time t0; each question keeps its own quiz context).
        const tw0 = Date.now();
        const t0 = tTime[items[0]];
        if (topic !== undefined) {
          for (const w of builtWindowsAt(fs, list, s, t0, topic, TA, attLenAt, windowEnd, winModels, windowsTried, wb, lbuf, lbuf2, lbuf3)) {
            const N = w.N; const sG = scoreStats(w.gbPs); const sG2 = scoreStats(w.gb2Ps); const sG3 = scoreStats(w.gb3Ps);
            const m2 = (a: number[]) => (100 * a.reduce((s2, v) => s2 + v, 0)) / a.length;
            const run0 = fs.runAcc();
            let td: { point: number; range: [number, number] } | null = null;
            let td3: { point: number; range: [number, number] } | null = null;
            if (nm.winDirect) { fs.assessFeatures(t0, w.items, { gb2: w.gb2Ps, gb: w.gbPs, live2: w.live2Ps, bl: w.blPs }, null, afBuf, 0); td = directPredict(nm.winDirect, afBuf, 0, N); }
            if (nm.winDirect3) { af3Buf.set(afBuf); fs.assess3Features(t0, w.items, w.group, w.gb3Ps, af3Buf, NAS); td3 = directPredict(nm.winDirect3, af3Buf, 0, N); }
            windows.get(N)!.add(N, sG.mad, sG.madFromMedian, (100 * w.right) / N,
              { ktFitDiff: m2(w.blPs), gbdt: sG.mean, gbdtMedian: sG.median, gbdtLive: m2(w.livePs), gbdt2: sG2.mean, gbdt2Median: sG2.median, gbdtLive2: m2(w.live2Ps), gbdt3: sG3.mean, gbdt3Median: sG3.median, gbdtLive3: m2(w.live3Ps), runningAccuracy: 100 * run0, questionAccuracy: m2(w.qPs), ...(td ? { testDirect: td.point } : {}), ...(td3 ? { testDirect3: td3.point } : {}) },
              { ktFitDiff: range80(w.blPs), gbdt: range80(w.gbPs), gbdtMedian: range80(w.gbPs), gbdtLive: range80(w.livePs), gbdt2: range80(w.gb2Ps), gbdt2Median: range80(w.gb2Ps), gbdtLive2: range80(w.live2Ps), gbdt3: range80(w.gb3Ps), gbdt3Median: range80(w.gb3Ps), gbdtLive3: range80(w.live3Ps), questionAccuracy: range80(w.qPs), ...(td ? { testDirect: td.range } : {}), ...(td3 ? { testDirect3: td3.range } : {}) },
              (w.lastT - t0) / DAY, w.quizzes, sG2.mad);
            winHist.get(N)!.push(fs.seen);
            winRange.get(N)!.add(N, sG.mad, (100 * w.right) / N, { ...rangeEntries(rf, 'window', fs.seen, { gb: w.gbPs, live: w.livePs, blend: w.blPs, live2: w.live2Ps, live3: w.live3Ps }, run0, rf.residual.window[WINDOW_NS.indexOf(N)]), ...(td ? { direct2: { point: td.point, range: td.range } } : {}), ...(td3 ? { direct3: { point: td3.point, range: td3.range } } : {}) });
          }
        }
        tWin.ms += Date.now() - tw0;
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
        fs.features(q, tTime[i], fbuf, 0, false);
        const [pGb2, pGb3, pLive2, pLive3] = p23(fbuf, 0);
        const preds: Record<Model, number> = {
          kt: pCorrect(st ? masteryNow(st, at) : params.L0),
          ktFit: pFit,
          ktFitDiff: blend(pFit, qAcc(q), run),
          lrRich: richLrProb(nm.lr, fbuf, 0),
          gbdt: gbdtProb(nm.gb, fbuf, 0),
          gbdtLive: gbdtProb(nm.gbLive, toLive(fbuf, 0, lbuf), 0),
          gbdt2: pGb2,
          gbdtLive2: pLive2,
          gbdt3: pGb3,
          gbdtLive3: pLive3,
          runningAccuracy: run,
          questionAccuracy: qAcc(q),
          lastQuiz: lastQuiz !== null ? clipP(lastQuiz / 100) : run,
        };
        for (const m of MODELS) recP[m].push(preds[m]);
        if (exportCheck.length < 5000 && (recY.length % 97) === 0) { exportCheck.push(Array.from(lbuf)); exportCheckP.push(preds.gbdtLive); exportCheck2.push(Array.from(lbuf2)); exportCheckP2.push(pLive2); exportCheck3.push(Array.from(lbuf3)); exportCheckP3.push(pLive3); }
        recHist.push(seen); recY.push(y); recSkill.push(skill); recTopic.push(qTopic.get(q) ?? -1);
        const r = applyEvidence(st, params, { at, score: y, confidence: 1, support: 0, formatGuess, errorCause: 'concept', freeResponse: false }, [], { rule, sticky: tuning.sticky });
        states.set(skill, r.state);
        statesF.set(skill, applyEvidence(stF, pf, { at, score: y, confidence: 1, support: 0, formatGuess, errorCause: 'concept', freeResponse: false }, [], { rule, sticky: tuning.sticky }).state);
        right += y; seen += 1; quizRight += y;
        fs.update(q, tTime[i], y, tGroup[i], tRat[i]);
      }
      fs.endAttempt(tTime[items[items.length - 1]]);
      lastQuiz = (100 * quizRight) / items.length;
      lastQuizEnd = tTime[items[items.length - 1]]; lastQuizId = tQuiz[items[0]];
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
  const quizRes = Object.fromEntries(QUIZ_MODELS.map((m) => [m, quizAll[m].result()]));
  const tNoise = Date.now();
  const noise = noiseFloor(att, attErr, attGbPs, parallel, o.seed);
  log(`noise floor ${noise.floorPct?.toFixed(2)} points (${((Date.now() - tNoise) / 1000).toFixed(0)}s); test replay ${((tNoise - tTest0) / 1000).toFixed(0)}s`);
  const bySkill = groupIdx(recSkill);
  const perSkill = [...bySkill.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 20)
    .map(([id, idx]) => ({ skillId: id, name: subjName.get(id) ?? String(id), ...metricsFor(idx) }));
  const perTopic = [...groupIdx(recTopic).entries()].sort((a, b) => b[1].length - a[1].length).map(([id, idx]) => ({
    topicId: id, name: subjName.get(id) ?? String(id),
    next: metricsFor(idx),
    quiz: quizByTopic.has(id) ? Object.fromEntries(QUIZ_MODELS.map((m) => [m, quizByTopic.get(id)![m].result()])) : null,
  }));
  const skillsUsed = bySkill.size;

  // Longer tests: real long Eedi quizzes (15+, 20+ questions) and built tests from real answers (windows).
  const realLong = new LongRec();
  for (let i = 0; i < att.len.length; i += 1) {
    const preds: Record<string, number> = {}; const ranges: Record<string, [number, number] | undefined> = {};
    for (const m of [...LONG_MODELS, 'quizDirect', 'quizDirect2', 'quizDirect3'] as QModel[]) { preds[m] = att.actual[i] + attErr[m][i]; }
    realLong.add(att.len[i], att.floorGb[i], att.floorMedGb[i], att.actual[i], preds, ranges, NaN, NaN, att.floorGb2[i]);
    for (const m of [...LONG_MODELS, 'quizDirect', 'quizDirect2', 'quizDirect3'] as QModel[]) { realLong.cov[m][i] = attCov[m][i]; realLong.width[m][i] = NaN; }
  }
  const longIdx = (min: number) => att.len.map((n, i) => (n >= min ? i : -1)).filter((i) => i >= 0);
  const longTests = {
    realQuizzes: [15, 20].map((min) => ({ minQuestions: min, ...realLong.summary(longIdx(min)) })),
    builtTests: WINDOW_NS.map((N) => ({ questions: N, windowDays: WINDOW_DAYS, windowsTried: windowsTried.get(N), ...windows.get(N)!.summary() })),
    builtHow: `for each test student, at each quiz start from the second attempt on: the next N answers in that quiz's main top-level topic within ${WINDOW_DAYS} days (answers from the starting quiz on, any quiz), when there are N; a new window in the same topic starts only at a quiz start after the previous window's last answer (no shared answers). Every model predicts the share right over the N answers from the state frozen at the window start (features at time t0, nothing of the window known; each question keeps its own quiz's id and length). Floor: exact Poisson-binomial from the boosted trees' per-question probabilities.`,
    seconds: Math.round(tWin.ms / 1000),
    allQuizzesFloorImprovedPct: realLong.summary().floorImprovedModelPct,
  };
  // Cold start: every test kind split by the student's earlier answers before it; first quiz attempts on their own.
  const byHist = (hist: number[], fn: (idx: number[]) => unknown) => HIST_GROUPS.map(([lo, hi, label]) => ({ history: label, min: lo, max: hi, ...(fn(hist.map((h, i) => (h >= lo && h <= hi ? i : -1)).filter((i) => i >= 0)) as object) }));
  const nextKeys: Model[] = ['gbdt2', 'gbdt3', 'gbdtLive2', 'gbdtLive3', 'runningAccuracy', 'questionAccuracy'];
  const coldStart = {
    how: 'history = the student\'s answers before the test (or before the answer for the next-answer rows). Before = the improved models (no class features); after = the same models refitted with the class features (classmates\' answers strictly before the test start, the student left out). First quiz attempts (no earlier answer at all) are not in the quiz tables: they are shown on their own, with the global guess (prior accuracy) and the class guess (classmates\' earlier accuracy).',
    classInfo, shrinkK: nm.info.coldStart.shrinkK,
    builtTests: WINDOW_NS.map((N) => ({ questions: N, byHistory: byHist(winHist.get(N)!, (idx) => windows.get(N)!.summary(idx)) })),
    quizzes: byHist(attHist, (idx) => realLong.summary(idx)),
    firstAttempts: { attempts: firstAttempts, ...firstRec.summary() },
    nextAnswer: byHist(recHist, (idx) => ({ answers: idx.length, models: Object.fromEntries(Object.entries(metricsFor(idx)).filter(([k]) => (nextKeys as string[]).includes(k))) })),
    rangeByHistory: {
      quizzes: byHist(attHist, (idx) => { const r = quizRange.summary(idx); return { count: r.count, direct2: r.variants.direct2 ?? null, direct3: r.variants.direct3 ?? null }; }),
      builtTests: WINDOW_NS.map((N) => ({ questions: N, byHistory: byHist(winHist.get(N)!, (idx) => { const r = winRange.get(N)!.summary(idx); return { count: r.count, direct2: r.variants.direct2 ?? null, direct3: r.variants.direct3 ?? null }; }) })),
    },
  };
  log(`cold start by history: ${coldStart.builtTests.map((b) => `built ${b.questions}q ${b.byHistory.map((h: any) => `${h.history} n=${h.count} ${f1(h.models?.testDirect?.maePct)}->${f1(h.models?.testDirect3?.maePct)}`).join(' ')}`).join('; ')}; quizzes ${coldStart.quizzes.map((h: any) => `${h.history} n=${h.count} ${f1(h.models?.quizDirect2?.maePct)}->${f1(h.models?.quizDirect3?.maePct)}`).join(' ')}; first attempts n=${firstAttempts} global ${f1(coldStart.firstAttempts.models.runningAccuracy?.maePct)} class ${f1(coldStart.firstAttempts.models.classGuess?.maePct)} trees ${f1(coldStart.firstAttempts.models.gbdt2Median?.maePct)}->${f1(coldStart.firstAttempts.models.gbdt3Median?.maePct)}`);
  log(`longer tests: built ${WINDOW_NS.map((N) => `${N}q ${windows.get(N)!.len.length}`).join(', ')} (${longTests.seconds}s)`);

  // Range fix: the three ranges on every kind of test (ASSISTments comes from assistSim.ts's metrics).
  const qLong = (min: number) => quizRange.len.map((n, i) => (n >= min ? i : -1)).filter((i) => i >= 0);
  const rangeFix = {
    how: 'Boosted trees median score with three 80% ranges: (a) independent answers (Poisson-binomial, as before); (b) shared per-assessment shift u ~ Normal(0, sigma^2) added to every question\'s logit (base logits scaled by sqrt(1 + pi sigma^2 / 8) so the mean P(right) is kept), sigma by the student\'s earlier answers, fitted by maximum likelihood (Gauss-Hermite, 20 points) on part-B training students, separately for one-sitting quizzes and built tests over days, range = the one next to the 10th-90th percentile holding nearest 80%; (c) residual quantiles: 10th/90th percentile of (actual - median) on part-B training students, by quiz length bucket or built-test length, added to the median. Points: median and mean of each distribution.',
    histEdges: HIST_EDGES, quadraturePoints: GH_POINTS,
    sigma: rf.sigma, residual: rf.residual, fitAssessments: rf.fitAssessments, fitSeconds: rf.seconds,
    groups: [
      { key: 'quizAll', label: `All Eedi quizzes (median ${noise.quizLength.median} questions)`, kind: 'quiz', ...quizRange.summary() },
      { key: 'quiz15', label: 'Real Eedi quizzes, 15+ questions', kind: 'quiz', ...quizRange.summary(qLong(15)) },
      { key: 'quiz20', label: 'Real Eedi quizzes, 20+ questions', kind: 'quiz', ...quizRange.summary(qLong(20)) },
      ...WINDOW_NS.map((N) => ({ key: `built${N}`, label: `Built ${N}-question tests (over days)`, kind: 'window', ...winRange.get(N)!.summary() })),
    ],
  };
  const cov = (g: { variants: Record<string, { coverage80: number | null }> }, k: string) => g.variants[k]?.coverage80 ?? null;
  log(`range fix on test: ${rangeFix.groups.map((g) => `${g.key} cov ind ${pc(cov(g, 'gbMedInd'))} shift ${pc(cov(g, 'gbMedShift'))} resid ${pc(cov(g, 'gbMedResid'))}`).join('; ')}`);

  // Export the live-feature model and check the JSON against the in-memory model. The improved live-feature trees replace the old
  // ones when they were better on the held-out training students (decided in trainNewModels, before any test student); every
  // input of both models can be computed live by ENARA from its own answer log (see each recipe). Test numbers for both follow.
  const liveSum = (k: 'gbdtLive' | 'gbdtLive2' | 'gbdtLive3') => ({ nextAnswer: { auc: nextRes[k].auc, logLoss: nextRes[k].logLoss, brier: nextRes[k].brier }, quizMaePct: quizRes[k].maePct, builtTestMaePct: Object.fromEntries(longTests.builtTests.map((b) => [b.questions, b.models[k]?.maePct ?? null])) });
  const liveSummary = liveSum('gbdtLive'); const live2Summary = liveSum('gbdtLive2'); const live3Summary = liveSum('gbdtLive3');
  const b20 = longTests.builtTests.find((b) => b.questions === 20);
  const m20 = (k: string) => (b20?.models[k]?.maePct ?? null) as number | null;
  const useLive2 = nm.useLive2; const ek = nm.exportKind;
  const testWorse = (nextRes.gbdtLive2.logLoss ?? 0) > (nextRes.gbdtLive.logLoss ?? 0) + 0.0005 || ((m20('gbdtLive2') ?? 0) > (m20('gbdtLive') ?? 0) + 0.05);
  const vl = nm.info.improved.liveBoostedTrees; const vl3 = nm.info.coldStart.liveBoostedTrees;
  const cur = useLive2 ? 'gbdtLive2' : 'gbdtLive';
  const test3Worse = (nextRes.gbdtLive3.logLoss ?? 0) > (nextRes[cur].logLoss ?? 0) + 0.0005 || ((m20('gbdtLive3') ?? 0) > (m20(cur) ?? 0) + 0.05);
  const exportWhy = `${useLive2 ? 'the improved live-feature trees replace it' : 'the old live-feature trees stay'}: held-out training students' log-loss ${f3(vl.validLogLoss)} improved against ${f3(vl.oldValidLogLoss)} old (decided before any test student); on test students next-answer log-loss ${f3(nextRes.gbdtLive2.logLoss)} against ${f3(nextRes.gbdtLive.logLoss)}, built 20-question tests ${f1(m20('gbdtLive2'))} against ${f1(m20('gbdtLive'))} points${useLive2 && testWorse ? ' (worse on test students: treat the swap with care)' : ''}`
    + `. Cold start: ${ek === 'live3' ? 'the cold-start live-feature trees (with the class features) take the export' : 'the cold-start live-feature trees do not take the export'}: held-out training students' log-loss ${f3(vl3.validLogLoss)} against ${f3(Math.min(vl3.oldValidLogLoss ?? Infinity, useLive2 ? vl3.improvedValidLogLoss ?? Infinity : Infinity))} for the current choice; on test students next-answer log-loss ${f3(nextRes.gbdtLive3.logLoss)}, built 20-question tests ${f1(m20('gbdtLive3'))} points${ek === 'live3' && test3Worse ? ' (worse on test students: treat the swap with care)' : ''}`;
  const rangeShift = exportRangeShift(rf, rangeFix.groups, ek);
  const gen = { generatedAt: new Date().toISOString() };
  const exported = ek === 'live3'
    ? exportLiveModel(nm.gbLive3, globalAcc, { metricsOnEediTestStudents: live3Summary, improvedModelMetricsOnEediTestStudents: live2Summary, oldModelMetricsOnEediTestStudents: liveSummary, whyThisModel: exportWhy, rangeShift, kShrink: nm.info.coldStart.shrinkK.overall, kShrinkTopic: nm.info.coldStart.shrinkK.topic, classNote: 'The class inputs come from the OTHER students of the question\'s class (the teaching group the work was set to), counting only answers given before the moment of the prediction and never the student\'s own: ENARA can keep these class totals (overall, per top-level topic, per skill, classmates\' latest ratings) live as answers arrive. With no class, use g0 for the accuracies, 0 for the counts, the rating and the classmates, and the student\'s plain smoothed accuracy for the shrunk inputs.', ...gen }, LIVE3_FEATS, LIVE3_HOW, { maxTrees: nm.info.coldStart.liveBoostedTrees.maxRounds, maxDepth: nm.gbLive3.feat.length ? nm.info.coldStart.liveBoostedTrees.maxDepth : 0, note: `capped to keep the file small; the full ${NW}-feature model is not exported` })
    : ek === 'live2'
      ? exportLiveModel(nm.gbLive2, globalAcc, { metricsOnEediTestStudents: live2Summary, oldModelMetricsOnEediTestStudents: liveSummary, whyThisModel: exportWhy, rangeShift, ...gen }, LIVE2_FEATS, LIVE2_HOW, { maxTrees: live2MaxTrees(nm.info), maxDepth: nm.gbLive2.feat.length ? nm.info.improved.liveBoostedTrees.maxDepth : 0, note: `capped to keep the file small; the full ${NX}-feature model is not exported` })
      : exportLiveModel(nm.gbLive, globalAcc, { metricsOnEediTestStudents: liveSummary, whyThisModel: exportWhy, rangeShift, ...gen });
  const parsed = JSON.parse(JSON.stringify(exported));
  const chk = ek === 'live3' ? exportCheck3 : ek === 'live2' ? exportCheck2 : exportCheck; const chkP = ek === 'live3' ? exportCheckP3 : ek === 'live2' ? exportCheckP2 : exportCheckP;
  let exportMaxDiff = 0; chk.forEach((x, k) => { exportMaxDiff = Math.max(exportMaxDiff, Math.abs(evalExported(parsed, x) - chkP[k])); });
  const exportedLabel = ek === 'live3' ? 'cold start' : ek === 'live2' ? 'improved' : 'old';
  log(`live model export (${exportedLabel}): ${exported.trees.length} trees; JSON vs model max P difference ${exportMaxDiff.toExponential(2)} on ${chk.length} test rows; ${exportWhy}`);
  let assistments: unknown = null;
  if (o.assistMetrics) {
    try { assistments = JSON.parse(readFileSync(o.assistMetrics, 'utf8')); log(`ASSISTments metrics read from ${o.assistMetrics}`); } catch { log(`ASSISTments metrics not found at ${o.assistMetrics}; section marked as not run`); assistments = { notRun: true }; }
  }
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
    noiseFloor: noise,
    longTests,
    rangeFix,
    liveModel: { ...(ek === 'live3' ? nm.info.coldStart.liveBoostedTrees : ek === 'live2' ? { ...nm.info.improved.liveBoostedTrees, maxRounds: nm.info.improved.liveBoostedTrees.maxRounds } : nm.info.liveBoostedTrees), exported: exportedLabel === 'cold start' ? 'coldStart' : exportedLabel, whyThisModel: exportWhy, file: 'eedi_gbdt_model.json', exportedTrees: exported.trees.length, exportCheckMaxPDiff: exportMaxDiff, exportCheckRows: chk.length, ...(ek === 'live3' ? live3Summary : ek === 'live2' ? live2Summary : liveSummary), old: { ...nm.info.liveBoostedTrees, ...liveSummary }, improved: { ...nm.info.improved.liveBoostedTrees, ...live2Summary }, coldStart: { ...nm.info.coldStart.liveBoostedTrees, ...live3Summary } },
    coldStart,
    assistments,
    newModels: nm.info,
    perSkillTop20: perSkill,
    perTopic,
    runtimeSeconds: Math.round((Date.now() - t0) / 1000),
  };
  mkdirSync(o.out, { recursive: true });
  writeFileSync(path.join(o.out, 'eedi_sim_metrics.json'), `${JSON.stringify(metrics, null, 2)}\n`);
  writeFileSync(path.join(o.out, 'eedi_gbdt_model.json'), `${JSON.stringify(exported)}\n`);
  writeFileSync(path.join(o.out, 'EEDI_SIM_REPORT.md'), report(metrics, testUsed));
  log(`wrote ${path.join(o.out, 'EEDI_SIM_REPORT.md')}`);
}

// ------------------------------------------------------------------------------------------------ report

const f3 = (v: number | null | undefined) => (v === null || v === undefined ? 'n/a' : v.toFixed(3));
const f2 = (v: number | null | undefined) => (v === null || v === undefined ? 'n/a' : v.toFixed(2));
const f1 = (v: number | null | undefined) => (v === null || v === undefined ? 'n/a' : v.toFixed(1));
const pc = (v: number | null | undefined) => (v === null || v === undefined ? 'n/a' : `${(100 * v).toFixed(0)}%`);
const sgn = (v: number, d: number) => `${v >= 0 ? '+' : ''}${v.toFixed(d)}`;

/* eslint-disable @typescript-eslint/no-explicit-any */
/** The "Longer tests" section: real long Eedi quizzes, built tests from real answers, ASSISTments assignments, takeaways. */
function longTestsSection(L: string[], m: any) {
  const lt = m.longTests; const nf = m.noiseFloor;
  const n0 = (v: number) => v.toLocaleString('en-US');
  const label = (k: string) => (k === 'testDirect' ? 'Improved: direct test-score model' : (MODEL_LABEL as Record<string, string>)[k] ?? k);
  const cols = (groups: { name: string; s: any }[], keys: string[], lab: (k: string) => string) => {
    L.push(`| Model | ${groups.map((g) => `${g.name} MAE | above floor | 80% range coverage`).join(' | ')} |`, `|---|${groups.map(() => '---|---|---').join('|')}|`);
    for (const k of keys) {
      if (!groups.some((g) => g.s.models[k])) continue;
      L.push(`| ${lab(k)} | ${groups.map((g) => { const x = g.s.models[k]; return x ? `${f1(x.maePct)} | ${f1(x.aboveFloorPct)} | ${x.coverage80 === null ? 'n/a' : pc(x.coverage80)}` : 'n/a | n/a | n/a'; }).join(' | ')} |`);
    }
    L.push('');
  };
  const best = (sm: any, keys: string[]) => keys.filter((k) => sm.models[k]?.maePct !== null && sm.models[k]?.maePct !== undefined).reduce((a: string | null, k) => (a === null || sm.models[k].maePct < sm.models[a].maePct ? k : a), null);
  const LK = [...LONG_MODELS] as string[];
  L.push('## Longer tests', '');
  L.push(`Eedi quizzes are short (median ${nf.quizLength.median} questions), so the quiz-score error above sits close to a high noise floor. Here the same models predict longer assessments: Eedi's own long quizzes, longer tests built from real Eedi answers, and ASSISTments 2009-2010 assignments. Every number is on held-out (test) students, with everything frozen at the start of the assessment.`, '');

  // Real long quizzes.
  const rq = lt.realQuizzes as any[];
  L.push('### Real long Eedi quizzes', '');
  L.push(rq.map((r) => `${r.minQuestions}+ questions: ${n0(r.count)} attempts (${pc(r.count / Math.max(1, nf.attempts))} of all), mean ${f1(r.meanLength)} questions, floor ${f1(r.floorPct)} points`).join('; ') + '.', '');
  if (rq.some((r) => r.count)) cols(rq.map((r) => ({ name: `${r.minQuestions}+`, s: r })), [...LK, 'quizDirect', 'quizDirect2'], label);

  // Built tests.
  const bt = lt.builtTests as any[];
  L.push('### Longer tests built from real Eedi answers', '');
  L.push(`${bt.map((b) => `${b.questions} questions: ${n0(b.count)} tests (from ${n0(b.windowsTried ?? 0)} quiz starts tried), spanning on average ${f1(b.meanSpanDays)} days and ${f1(b.meanQuizzes)} quizzes, floor ${f1(b.floorPct)} points, mean score ${f1(b.meanActualPct)}`).join('; ')}.`, '');
  if (bt.some((b) => b.count)) cols(bt.map((b) => ({ name: `${b.questions}q`, s: b })), [...LK, 'testDirect'], label);
  L.push(`How: ${lt.builtHow}`, '');

  // ASSISTments.
  const as = m.assistments;
  L.push('### ASSISTments 2009-2010 skill builder assignments', '');
  let asBest: { k: string; s: any } | null = null;
  if (!as || as.notRun) L.push(as ? 'Not run this time (the optional ASSISTments download or step did not finish); the rest of the report is unaffected.' : 'Not run (no ASSISTments metrics given).', '');
  else {
    const ag = as.assignments as any[];
    L.push(`Source: ${as.source}. ${n0(as.data.firstAttemptRows)} first-attempt answers (original = 1) of ${n0(as.data.students)} students; split by student (${n0(as.data.trainStudents)} training, ${n0(as.data.testStudents)} test). Assignment = (student, assignment id); kept when it has ${as.minProblems}+ problems.`);
    L.push(ag.map((a) => `${a.minProblems}+ problems: ${n0(a.count)} test assignments, mean ${f1(a.meanLength)} problems, floor ${f1(a.floorPct)} points, mean score ${f1(a.meanActualPct)}`).join('; ') + '.', '');
    const AK = ['ktFitDiff', 'ktFit', 'gbdt', 'gbdtMedian', 'gbdt2', 'gbdt2Median', 'asgDirectNoKind', 'asgDirect', 'runningAccuracy', 'questionAccuracy'];
    const alab = (k: string) => (as.labels?.[k] ?? label(k));
    if (ag.some((a) => a.count)) cols(ag.map((a) => ({ name: `${a.minProblems}+`, s: a })), AK, alab);
    L.push(`Models: ${as.modelsNote}`, '');
    const a20 = ag[0]; const kb = a20 && a20.count ? best(a20, AK) : null;
    if (kb) asBest = { k: alab(kb), s: a20.models[kb] };
  }

  // Takeaways from the numbers.
  L.push('### Plain takeaways (longer tests)', '');
  const shortBest = m.nextQuiz ? Object.entries(m.nextQuiz).reduce((a: any, [k, v]: [string, any]) => (v.maePct !== null && (a === null || v.maePct < a.v.maePct) ? { k, v } : a), null) : null;
  const shortGap = shortBest && nf.floorPct !== null ? shortBest.v.maePct - nf.floorPct : null;
  for (const b of bt) {
    if (!b.count) { L.push(`- ${b.questions}-question built tests: none found.`); continue; }
    const k = best(b, LK)!; const x = b.models[k];
    L.push(`- ${b.questions}-question tests: best ${label(k)} misses by ${f1(x.maePct)} points against a floor of ${f1(b.floorPct)}, so ${f1(x.aboveFloorPct)} points above it (the floor is ${pc(b.floorPct / x.maePct)} of the error). Running accuracy alone: ${f1(b.models.runningAccuracy?.maePct)}. Boosted trees' 80% range covers ${pc(b.models.gbdt?.coverage80)}.`);
  }
  if (shortGap !== null && bt.every((b) => b.count)) {
    const g = bt.map((b) => b.models[best(b, LK)!].aboveFloorPct as number);
    const sg = shortGap as number;
    const trend = g.every((v) => v > sg + 0.5) ? 'grows on longer tests: there the model, not the answer noise, is the main limit, so better features or models can still help'
      : g.every((v) => v < sg - 0.5) ? 'shrinks on longer tests: the models track a student well over many questions' : 'is about the same as on the short quizzes';
    L.push(`- Compared with the short quizzes (best ${f1(shortBest.v.maePct)}, ${f1(sg)} points above a floor of ${f1(nf.floorPct)}): on ${bt.map((b) => b.questions).join(' and ')} questions the floor drops to ${bt.map((b) => f1(b.floorPct)).join(' and ')} points and the best error to ${bt.map((b) => f1(b.models[best(b, LK)!].maePct)).join(' and ')}; the gap above the floor (${g.map((v) => f1(v)).join(' and ')} points) ${trend}.`);
  }
  const r20 = rq.find((r) => r.minQuestions === 20);
  if (r20?.count) { const k = best(r20, [...LK, 'quizDirect'])!; L.push(`- Real Eedi quizzes with 20+ questions (${n0(r20.count)}): best ${label(k)} ${f1(r20.models[k].maePct)} points, ${f1(r20.models[k].aboveFloorPct)} above a floor of ${f1(r20.floorPct)}.`); }
  if (asBest) L.push(`- ASSISTments assignments with ${as.minProblems}+ problems: best ${asBest.k} ${f1(asBest.s.maePct)} points, ${f1(asBest.s.aboveFloorPct)} above a floor of ${f1(as.assignments[0].floorPct)}; on average it predicts ${f1(Math.abs(asBest.s.meanErrorPct ?? 0))} points too ${(asBest.s.meanErrorPct ?? 0) >= 0 ? 'high' : 'low'} (mean score ${f1(as.assignments[0].meanActualPct)}). Skill-builder assignments end when the student masters the skill (usually 3 right in a row), so the long ones are mostly the students who struggled: read these as a hard case, not a typical test.`);
  L.push('');
}

/**
 * The "Improvements" section (right after the noise floor): old best against new best on every test kind, in the layout of the
 * earlier tables, then which ideas helped and by how much, all from the numbers in the metrics.
 */
function improvementsSection(L: string[], m: any) {
  const imp = m.newModels?.improved; if (!imp || !m.longTests) return;
  const lt = m.longTests; const rf = m.rangeFix; const nq = m.nextQuiz; const na = m.nextAnswer; const nf = m.noiseFloor;
  const as = m.assistments && !m.assistments.notRun && m.assistments.improved ? m.assistments : null;
  const lab = (k: string) => (k === 'testDirect' ? 'Improved: direct test-score model' : k === 'testDirect3' ? 'Cold start: direct test-score model' : k === 'classGuess' ? 'class guess (classmates\' earlier accuracy)' : (MODEL_LABEL as Record<string, string>)[k] ?? as?.labels?.[k] ?? k);
  const bestK = (models: any, keys: string[]) => keys.filter((k) => models?.[k]?.maePct !== null && models?.[k]?.maePct !== undefined).reduce((a: string | null, k) => (a === null || models[k].maePct < models[a].maePct ? k : a), null);
  const grp = (key: string) => rf?.groups?.find((g: any) => g.key === key);
  const cv = (g: any, k: string) => g?.variants?.[k]?.coverage80 ?? null;
  interface Row { kind: string; count: number; oldK: string | null; oldMae: number | null; newK: string | null; newMae: number | null; floor: number | null; floorNew: number | null; simple: number | null; covOld: number | null; covOldHow: string; covNew: number | null; covNewHow: string; wOld?: number | null; wNew?: number | null }
  const rows: Row[] = [];
  const OLDQ = ['kt', 'ktFit', 'ktFitDiff', 'lrRich', 'gbdt', 'gbdtLive', 'gbdtMedian', 'quizDirect', 'runningAccuracy', 'questionAccuracy', 'lastQuiz'];
  const NEWQ = ['gbdt2', 'gbdt2Median', 'gbdtLive2', 'quizDirect2'];
  for (const b of lt.builtTests ?? []) {
    if (!b.count) continue;
    const oK = bestK(b.models, OLD_LONG); const nK = bestK(b.models, NEW_LONG); const g = grp(`built${b.questions}`);
    rows.push({ kind: `Built ${b.questions}-question tests`, count: b.count, oldK: oK, oldMae: oK ? b.models[oK].maePct : null, newK: nK, newMae: nK ? b.models[nK].maePct : null, floor: b.floorPct, floorNew: b.floorImprovedModelPct ?? null, simple: b.models.runningAccuracy?.maePct ?? null,
      covOld: cv(g, 'gbMedShift'), covOldHow: 'shared shift', covNew: b.models.testDirect?.coverage80 ?? cv(g, 'gb2MedShift'), covNewHow: b.models.testDirect ? 'direct model' : 'shared shift', wOld: g?.variants?.gbMedShift?.meanWidthPct ?? null, wNew: g?.variants?.direct2?.meanWidthPct ?? null });
  }
  const r20 = (lt.realQuizzes ?? []).find((r: any) => r.minQuestions === 20);
  if (r20?.count) {
    const oK = bestK(r20.models, OLD_LONG); const nK = bestK(r20.models, NEW_LONG); const g = grp('quiz20');
    rows.push({ kind: 'Real Eedi quizzes, 20+ questions', count: r20.count, oldK: oK, oldMae: oK ? r20.models[oK].maePct : null, newK: nK, newMae: nK ? r20.models[nK].maePct : null, floor: r20.floorPct, floorNew: r20.floorImprovedModelPct ?? null, simple: r20.models.runningAccuracy?.maePct ?? null,
      covOld: cv(g, 'gbMedShift'), covOldHow: 'shared shift', covNew: r20.models.quizDirect2?.coverage80 ?? null, covNewHow: 'direct model', wOld: g?.variants?.gbMedShift?.meanWidthPct ?? null, wNew: g?.variants?.direct2?.meanWidthPct ?? null });
  }
  if (nq) {
    const oK = bestK(nq, OLDQ); const nK = bestK(nq, NEWQ); const g = grp('quizAll');
    rows.push({ kind: `All Eedi quizzes (median ${nf?.quizLength?.median ?? 'n/a'} questions)`, count: nq.gbdt?.n ?? 0, oldK: oK, oldMae: oK ? nq[oK].maePct : null, newK: nK, newMae: nK ? nq[nK].maePct : null, floor: nf?.floorPct ?? null, floorNew: lt.allQuizzesFloorImprovedPct ?? null, simple: nq.runningAccuracy?.maePct ?? null,
      covOld: cv(g, 'gbMedShift'), covOldHow: 'shared shift', covNew: nq.quizDirect2?.coverage80 ?? null, covNewHow: 'direct model', wOld: g?.variants?.gbMedShift?.meanWidthPct ?? null, wNew: nq.quizDirect2?.meanRangeWidthPct ?? null });
  }
  if (as) {
    const OLDA = ['ktFitDiff', 'ktFit', 'gbdt', 'gbdtMedian', 'questionAccuracy'];
    // Two rows per length: strictly frozen (fitted on every assignment, not told the length) and fitted on 10+ assignments by
    // length bucket (the knowledge the old residual range already used). See the caution below the table.
    const variants: [string, string[], string][] = [['strictly frozen', ['gbdt2', 'gbdt2Median', 'asgDirectNoKind'], 'directNoKind'], ['told the length bucket', ['asgDirect'], 'directQ']];
    (as.assignments as any[]).forEach((a, k) => {
      if (!a.count) return;
      const g = as.rangeFix.groups[k]; const oK = bestK(a.models, OLDA);
      const oc = ['gbMedShift', 'gbMedResid'].map((v) => ({ v, c: cv(g, v) })).filter((x) => x.c !== null).sort((x, y) => Math.abs((x.c as number) - 0.8) - Math.abs((y.c as number) - 0.8))[0];
      for (const [vl, keys, rk] of variants) {
        const nK = bestK(a.models, keys); if (!nK) continue;
        rows.push({ kind: `ASSISTments, ${a.minProblems}+ problems, ${vl}`, count: a.count, oldK: oK, oldMae: oK ? a.models[oK].maePct : null, newK: nK, newMae: a.models[nK].maePct, floor: a.floorPct, floorNew: a.floorImprovedModelPct ?? null, simple: a.models.runningAccuracy?.maePct ?? null,
          covOld: oc?.c ?? null, covOldHow: oc?.v === 'gbMedResid' ? 'residual quantiles' : 'shared shift', covNew: cv(g, rk), covNewHow: 'direct model', wOld: oc ? g.variants[oc.v].meanWidthPct : null, wNew: g?.variants?.[rk]?.meanWidthPct ?? null });
      }
    });
  }
  if (!rows.length) return;
  const arrow = (a: number | null, b: number | null, f: (v: number | null) => string) => `${f(a)} -> ${f(b)}`;
  const gap = (mae: number | null, fl: number | null) => (mae === null || fl === null ? null : mae - fl);
  L.push('## Improvements', '');
  L.push('This round tried six ideas, each measured on test students with everything frozen at the test start, fitted on training students only (the old models stay in every table below, so the change is visible): (1) ability ratings and decay (an ability-adjusted question easiness from training students, online Elo-style ratings overall / per topic / per skill and the P(right) they expect, accuracies decayed by answers and by days, a difficulty-adjusted residual, PFA counts per skill); (2) test-level features (the test\'s mean easiness and spread, recent quiz scores, accuracy trend, how many of the test\'s skills the student has practised); (3) a direct test-score model trained on built tests and quiz attempts of training students, stacking the per-answer models with those features (boosted trees, median and 10th/90th percentile, 80% range by split conformal on held-out training students); (4) a small search over tree settings; (5) ASSISTments: its richer columns of earlier answers (hints, first action, bottom hint, attempts, first-response time) and a range from a quantile model of the score; (6) the noise floor recomputed per test kind; (7) cold start for students with little history: class features from the other students of the class (Eedi GroupId; ASSISTments student_class_id and school_id), only their answers before the test start, and the student\'s own accuracy shrunk toward the class\'s (rows at the end of the table, by the student\'s earlier answers).', '');
  L.push('Error = mean absolute error in points; in brackets the gap above the limit (old floor for both, so the gaps compare). Limit = noise floor of that test kind (from the old boosted trees\' per-question probabilities; in brackets from the improved trees\'). Simple guess = the student\'s running accuracy. Coverage target 78-82%.', '');
  L.push('| Test kind | Error, old best -> new best | Limit | Simple guess | 80% range coverage, old -> new |', '|---|---|---|---|---|');
  const rowLine = (r: Row) => {
    const fl = r.floorNew !== null && r.floor !== null && Math.abs(r.floorNew - r.floor) >= 0.05 ? `${f1(r.floor)} (${f1(r.floorNew)})` : f1(r.floor);
    L.push(`| ${r.kind} (${r.count.toLocaleString('en-US')}) | ${arrow(r.oldMae, r.newMae, f1)} (gap ${arrow(gap(r.oldMae, r.floor), gap(r.newMae, r.floor), f1)}) | ${fl} | ${f1(r.simple)} | ${pc(r.covOld)} -> ${pc(r.covNew)} |`);
  };
  rows.forEach(rowLine);
  // Cold start: the same test kinds split by the student's earlier answers; before = improved models, after = with class features.
  const cs = m.coldStart; const cold: Row[] = [];
  if (cs) {
    const add = (kind: string, s2: any, beforeKeys: string[], afterKeys: string[], covB: string, covA: string) => {
      if (!s2?.count) return;
      const bK = bestK(s2.models, beforeKeys); const aK = bestK(s2.models, afterKeys);
      cold.push({ kind, count: s2.count, oldK: bK, oldMae: bK ? s2.models[bK].maePct : null, newK: aK, newMae: aK ? s2.models[aK].maePct : null, floor: s2.floorPct, floorNew: null, simple: s2.models.runningAccuracy?.maePct ?? null,
        covOld: s2.models[covB]?.coverage80 ?? null, covOldHow: lab(covB), covNew: s2.models[covA]?.coverage80 ?? null, covNewHow: lab(covA) });
    };
    for (const b of cs.builtTests ?? []) for (const h of b.byHistory) add(`Built ${b.questions}-question tests, ${h.history} earlier answers`, h, NEW_LONG, COLD_LONG, 'testDirect', 'testDirect3');
    for (const h of cs.quizzes ?? []) add(`All Eedi quizzes, ${h.history} earlier answers`, h, ['gbdt2', 'gbdt2Median', 'gbdtLive2', 'quizDirect2'], ['gbdt3', 'gbdt3Median', 'gbdtLive3', 'quizDirect3'], 'quizDirect2', 'quizDirect3');
    add('First quiz attempt, no earlier answer', cs.firstAttempts, ['gbdt2', 'gbdt2Median', 'gbdtLive2'], ['gbdt3', 'gbdt3Median', 'gbdtLive3'], 'gbdt2Median', 'gbdt3Median');
    for (const h of as?.coldStart?.assignments ?? []) add(`ASSISTments, ${h.minProblems}+ problems, ${h.history} earlier answers (strictly frozen)`, h, ['gbdt2', 'gbdt2Median', 'asgDirectNoKind'], ['gbdt3', 'gbdt3Median', 'asgDirectNoKind3'], 'asgDirectNoKind', 'asgDirectNoKind3');
    if (cold.length) {
      L.push(`| **Cold start, by the student's earlier answers: error before -> after the class features** | | | | |`);
      cold.forEach(rowLine);
    }
  }
  L.push('', `Old best / new best model per row: ${rows.map((r) => `${r.kind}: ${r.oldK ? lab(r.oldK) : 'n/a'} / ${r.newK ? lab(r.newK) : 'n/a'}`).join('; ')}. Old range: ${[...new Set(rows.map((r) => r.covOldHow))].join(' or ')} (the best old range, section "Range fix"); new range: the direct model's 80% range (split conformal).`, '');
  if (cold.length) L.push(`Cold-start rows: error of the best improved model (no class features) -> the best cold-start model (the same models refitted with the class features: classmates' answers strictly before the test start, the student left out); limit and simple guess (running accuracy; for first attempts the prior accuracy) for that group; coverage of ${[...new Set(cold.map((r) => `${r.covOldHow} -> ${r.covNewHow}`))].join(', ')}. Best models per row: ${cold.map((r) => `${r.kind}: ${r.oldK ? lab(r.oldK) : 'n/a'} -> ${r.newK ? lab(r.newK) : 'n/a'}`).join('; ')}.`, '');

  // Which ideas helped.
  L.push('### Which ideas helped, and by how much', '');
  const t = imp.tuning; const dl = (a: number, b: number) => sgn(b - a, 4);
  if (t?.oldFeatures?.length && t?.newFeatures?.length) {
    const base = t.oldFeatures[0].validLoss; const newDef = t.newFeatures.find((x: any) => x.name === t.oldFeatures[0].name)?.validLoss ?? null;
    const newBest = Math.min(...t.newFeatures.map((x: any) => x.validLoss)); const oldBest = t.oldFeaturesBestSettings?.[0]?.validLoss ?? base;
    L.push(`- Next answer, held-out training students (log-loss of the settings search on ${t.rows.toLocaleString('en-US')} rows, lower is better): old features and settings ${f3(base)}; settings search alone (idea 4) ${f3(oldBest)} (${dl(base, oldBest)}); improvement features alone (idea 1) ${newDef === null ? 'n/a' : `${f3(newDef)} (${dl(base, newDef)})`}; both ${f3(newBest)} (${dl(base, newBest)}). Best settings: ${t.best}.`);
  }
  const verdict = (o: number | null, n: number | null) => (o === null || n === null ? '' : n < o - 0.0005 ? 'better' : n > o + 0.0005 ? 'worse: keep the old trees' : 'no real change');
  if (na?.gbdt2) L.push(`- Next answer, test students: AUC ${f3(na.gbdt.auc)} -> ${f3(na.gbdt2.auc)}, log-loss ${f3(na.gbdt.logLoss)} -> ${f3(na.gbdt2.logLoss)} (old boosted trees -> improved: ${verdict(na.gbdt.logLoss, na.gbdt2.logLoss)}); live-feature trees AUC ${f3(na.gbdtLive?.auc)} -> ${f3(na.gbdtLive2?.auc)}, log-loss ${f3(na.gbdtLive?.logLoss)} -> ${f3(na.gbdtLive2?.logLoss)} (${verdict(na.gbdtLive?.logLoss ?? null, na.gbdtLive2?.logLoss ?? null)}).`);
  const chain = (name: string, models: any, steps: [string, string][]) => {
    const v = steps.map(([k, l]) => ({ l, x: models?.[k]?.maePct ?? null })).filter((s2) => s2.x !== null);
    if (v.length < 2) return;
    L.push(`- ${name}: ${v.map((s2, i) => `${s2.l} ${f1(s2.x)}${i ? ` (${sgn((s2.x as number) - (v[i - 1].x as number), 1)})` : ''}`).join(' -> ')}.`);
  };
  for (const b of lt.builtTests ?? []) if (b.count) chain(`Built ${b.questions}-question tests, test students (MAE)`, b.models, [['gbdtMedian', 'old trees, median'], ['gbdt2Median', 'improved trees, median (ideas 1, 4)'], ['testDirect', 'direct test model (ideas 2, 3)']]);
  if (r20?.count) chain('Real Eedi quizzes with 20+ questions (MAE)', r20.models, [['gbdtMedian', 'old trees, median'], ['quizDirect', 'old direct quiz model'], ['gbdt2Median', 'improved trees, median'], ['quizDirect2', 'direct test model']]);
  if (as) (as.assignments as any[]).forEach((a) => { if (a.count) chain(`ASSISTments ${a.minProblems}+ problems (MAE)`, a.models, [['gbdtMedian', 'old trees, median'], ['gbdt2Median', 'improved trees, median (ideas 1, 4, 5)'], ['asgDirectNoKind', 'direct model, strictly frozen (all assignments, length not told)'], ['asgDirect', 'direct model fitted on 10+ assignments, told the length bucket']]); });
  if (as) L.push('- ASSISTments caution: a skill builder stops when the student masters the skill, so its length is known only at the end and long assignments are mostly the students who struggled. The old residual range was already fitted on 10+ assignments by length bucket (20-39 / 40+); the direct model "fitted on 10+ assignments, told the length bucket" uses that knowledge the same way, on its point too, so read its row as the same selected, hard case. The "strictly frozen" model is fitted on every training assignment and not told the length: it is the fair frozen-at-the-start number.');
  if (imp.directBuiltTest?.gainShare) L.push(`- The direct built-test model uses most (share of split gain): ${imp.directBuiltTest.gainShare.slice(0, 5).map((x: any) => `${x.feature} ${pc(x.share)}`).join(', ')}.`);
  if (imp.boostedTrees?.featureGainShare) { const ext = new Set<string>(EXT_NAMES as readonly string[]); const sh = imp.boostedTrees.featureGainShare.filter((x: any) => ext.has(x.feature)); if (sh.length) L.push(`- Improvement features among the improved trees' top 12 (share of split gain): ${sh.map((x: any) => `${x.feature} ${pc(x.share)}`).join(', ')}.`); }
  // Ranges.
  const rr = rows.filter((r) => r.covOld !== null && r.covNew !== null);
  if (rr.length) L.push(`- 80% ranges: ${rr.map((r) => `${r.kind} ${pc(r.covOld)} -> ${pc(r.covNew)}${r.wOld !== null && r.wOld !== undefined && r.wNew !== null && r.wNew !== undefined ? ` (width ${f1(r.wOld)} -> ${f1(r.wNew)} points)` : ''}`).join('; ')}.`);
  if (as) {
    const g = as.rangeFix.groups[0]; const s2 = as.rangeFix.strugglers ?? [];
    L.push(`- ASSISTments ranges, ${g.minProblems}+ problems: shared shift ${pc(cv(g, 'gbMedShift'))}, residual quantiles ${pc(cv(g, 'gbMedResid'))}, direct model (10+, length bucket) with conformal step ${pc(cv(g, 'directQ'))}, the same with residuals by predicted score ${pc(cv(g, 'directResid'))}, strictly frozen direct model ${pc(cv(g, 'directNoKind'))}.`);
    for (const x of s2) if (x.count) L.push(`- Strugglers (${x.label}, ${x.count}): mean error old trees median ${sgn(x.variants.gbMedInd?.meanErrorPct ?? 0, 1)} -> direct model (10+, length bucket) ${sgn(x.variants.directQ?.meanErrorPct ?? 0, 1)} points, strictly frozen direct model ${sgn(x.variants.directNoKind?.meanErrorPct ?? 0, 1)} (+ = predicted too high); coverage ${pc(x.variants.gbMedResid?.coverage80)} (old residual quantiles) / ${pc(x.variants.gbMedShift?.coverage80)} (old shared shift) -> ${pc(x.variants.directQ?.coverage80)} (direct model, 10+, length bucket) / ${pc(x.variants.directNoKind?.coverage80)} (strictly frozen).`);
  }
  // Plain takeaways.
  L.push('', '### Plain takeaways (improvements)', '');
  for (const r of rows) {
    if (r.oldMae === null || r.newMae === null) continue;
    const d = r.newMae - r.oldMae; const g0 = gap(r.oldMae, r.floor); const g1 = gap(r.newMae, r.floor);
    const closed = g0 !== null && g1 !== null && g0 > 0 ? (g0 - g1) / g0 : null;
    if (d < -0.05) L.push(`- ${r.kind}: error ${f1(r.oldMae)} -> ${f1(r.newMae)} points (${sgn(d, 1)}); the gap above the limit drops ${f1(g0)} -> ${f1(g1)}${closed !== null && (g1 as number) >= 0 ? ` (${pc(closed)} of it closed)` : ''}. Keep the new model (${lab(r.newK!)}).${(g1 ?? 0) < 0 ? ' The error is below the old limit: that limit comes from the old trees\' per-question probabilities, which are far off for these students, so it is not a real limit here.' : ''}`);
    else if (d > 0.05) L.push(`- ${r.kind}: the new models are worse (${f1(r.oldMae)} -> ${f1(r.newMae)}); keep the old best (${lab(r.oldK!)}).`);
    else L.push(`- ${r.kind}: no real change (${f1(r.oldMae)} -> ${f1(r.newMae)}).`);
    if (r.covNew !== null && r.covOld !== null) { const inT = (c: number) => c >= 0.78 - 1e-9 && c <= 0.82 + 1e-9; L.push(`  80% range: ${pc(r.covOld)} -> ${pc(r.covNew)} (${inT(r.covNew) ? 'in' : 'outside'} the 78-82% target${inT(r.covOld) && !inT(r.covNew) ? '; the old range was in it, so keep the old range here' : ''}).`); }
  }
  if (cold.length) {
    L.push('', '### Plain takeaways (cold start)', '');
    for (const r of cold) {
      if (r.oldMae === null || r.newMae === null) continue;
      const d = r.newMae - r.oldMae; const g0 = gap(r.oldMae, r.floor); const g1 = gap(r.newMae, r.floor);
      const closed = g0 !== null && g1 !== null && g0 > 0 ? (g0 - g1) / g0 : null;
      const cov = r.covOld !== null && r.covNew !== null ? ` 80% range ${pc(r.covOld)} -> ${pc(r.covNew)}.` : '';
      L.push(`- ${r.kind} (${r.count.toLocaleString('en-US')}): ${d <= -0.1 ? `class features help, ${f1(r.oldMae)} -> ${f1(r.newMae)} points (${sgn(d, 1)}; gap above the limit ${f1(g0)} -> ${f1(g1)}${closed !== null && (g1 as number) >= 0 ? `, ${pc(closed)} of it closed` : ''})` : d >= 0.1 ? `worse with the class features (${f1(r.oldMae)} -> ${f1(r.newMae)}); keep the improved model here` : `no real change (${f1(r.oldMae)} -> ${f1(r.newMae)})`}; simple guess ${f1(r.simple)}.${cov}`);
    }
    const fa = cs.firstAttempts?.models;
    if (fa?.classGuess && fa?.runningAccuracy) L.push(`- First attempts: the class guess alone (classmates' earlier accuracy) ${f1(fa.classGuess.maePct)} points against the global guess ${f1(fa.runningAccuracy.maePct)}.`);
    const na3 = (cs.nextAnswer ?? []).filter((h: any) => h.answers);
    const naA = (as?.coldStart?.nextAnswer ?? []).filter((h: any) => h.models?.gbdt2?.n);
    if (naA.length) L.push(`- ASSISTments next answer by history (log-loss, improved -> cold-start trees, class and school features): ${naA.map((h: any) => `${h.history} (${h.models.gbdt2.n.toLocaleString('en-US')} answers) ${f3(h.models.gbdt2.logLoss)} -> ${f3(h.models.gbdt3?.logLoss)}`).join('; ')}; shrink k = ${as.coldStart.shrinkK?.overall} (overall), ${as.coldStart.shrinkK?.skill} (skill); class and school numbers only from other students' answers with a smaller order_id than the assignment start (brute-force check: class max difference ${as.coldStart.classInfo?.classLeakCheck?.maxDiff ?? 'n/a'}, school ${as.coldStart.classInfo?.schoolLeakCheck?.maxDiff ?? 'n/a'}).`);
    if (na3.length) L.push(`- Next answer by history (log-loss, improved -> cold-start trees; live-feature trees in brackets): ${na3.map((h: any) => `${h.history} (${h.answers.toLocaleString('en-US')} answers) ${f3(h.models.gbdt2?.logLoss)} -> ${f3(h.models.gbdt3?.logLoss)} (${f3(h.models.gbdtLive2?.logLoss)} -> ${f3(h.models.gbdtLive3?.logLoss)})`).join('; ')}.`);
    const c3 = imp && m.newModels?.coldStart;
    if (c3?.boostedTrees?.featureGainShare) { const cn = new Set<string>(CLASS_NAMES as readonly string[]); const sh = c3.boostedTrees.featureGainShare.filter((x: any) => cn.has(x.feature)); L.push(`- Class features among the top 15 inputs of the cold-start correction trees (share of their split gain): ${sh.length ? sh.map((x: any) => `${x.feature} ${pc(x.share)}`).join(', ') : 'none'}. Shrink weight k = ${c3.shrinkK?.overall} (overall), ${c3.shrinkK?.topic} (topic), fitted on training students.`); }
    const ci = cs.classInfo;
    if (ci?.used) L.push(`- No leak: class numbers use only other students' answers strictly before the test start (Eedi DateAnswered), never the student's own; a brute-force check on ${ci.leakCheck?.queries} sampled answers matched exactly (max difference ${ci.leakCheck?.maxDiff}). ${ci.classes?.toLocaleString?.('en-US') ?? ci.classes} classes, ${ci.answersWithClass?.toLocaleString?.('en-US')} answers with a class; index and rating pass ${ci.seconds}s.`);
    else if (ci) L.push('- The answer file has no class (GroupId): the class features stayed at their defaults, so the cold-start rows only repeat the improved models.');
  }
  const lm = m.liveModel;
  if (lm?.whyThisModel) L.push(`- Live export (\`docs/tutor/eedi_gbdt_model.json\`): ${lm.exported === 'old' ? 'unchanged:' : 'replaced, because'} ${lm.whyThisModel}. ${lm.exported !== 'old' ? `All its inputs can be computed live from ENARA's own answer log (recipes in the file); the question easiness and the question accuracy must come from ENARA's own students${lm.exported === 'coldStart' ? '; the class inputs from the live class totals of the other students in the class (classNote in the file)' : ''}.` : ''}`);
  L.push('');
}

/** The "Range fix" section: the old independent range against the shared-shift and residual-quantile ranges on every test kind. */
function rangeFixSection(L: string[], m: any) {
  const rf = m.rangeFix; if (!rf) return;
  const as = m.assistments && !m.assistments.notRun ? m.assistments.rangeFix : null;
  const groups: any[] = [...rf.groups, ...(as ? as.groups.map((g: any) => ({ ...g, key: `assist${g.minProblems}`, label: `ASSISTments, ${g.minProblems}+ problems`, kind: 'assignment' })) : [])].filter((g) => g.count);
  const n0 = (v: number) => v.toLocaleString('en-US');
  const V = (g: any, k: string) => g.variants?.[k] ?? null;
  const cw = (g: any, k: string) => { const x = V(g, k); return x && x.coverage80 !== null ? `${pc(x.coverage80)} / ${f1(x.meanWidthPct)}` : 'n/a'; };
  const inTarget = (c: number | null) => c !== null && c >= 0.78 - 1e-9 && c <= 0.82 + 1e-9;
  L.push('## Range fix', '');
  L.push('The old 80% range treats each answer in an assessment as independent. One student\'s answers in one assessment move together (current ability, topic, the day), so the real score spreads more and the old range is too narrow on long tests. Two fixes, both fitted on training students only (part B, which the answer models never saw), compared on test students:', '');
  L.push('- **(b) Shared shift**: every question of an assessment gets the same shift u ~ Normal(0, sigma^2) on the logit scale (the model\'s logits scaled by sqrt(1 + pi sigma^2 / 8), so the average P(right) stays the model\'s own). sigma depends on how many earlier answers the student has, and on the kind of test (one sitting, or built over days, which drifts). Fitted by maximum likelihood of the training students\' assessment scores (Poisson-binomial, u integrated by 20-point Gauss-Hermite quadrature: exact and deterministic, so no random draws to seed). The range: of the ranges next to the 10th-90th percentile, the one holding nearest 80% of that distribution (whole-number scores make the plain percentile range hold more than 80%, often 85-90% on short tests).');
  L.push('- **(c) Residual quantiles**: the 10th and 90th percentile of (real score - median prediction) on training students, by assessment length (nudged one step where ties make it hold more than 80% of those training residuals), added to the median. Calibrated by construction, but the same width for every student.', '');
  L.push('Cells are "80% coverage / mean width in points"; target coverage 78-82%. MAE is the boosted trees\' median score (independent answers); the floor is the noise floor of that test kind.', '');
  L.push('| Test | Count | Floor | Running accuracy MAE | Boosted trees median MAE | Above floor | (a) old independent | (b) shared shift | (c) residual quantiles |', '|---|---|---|---|---|---|---|---|---|');
  for (const g of groups) L.push(`| ${g.label} | ${n0(g.count)} | ${f1(g.floorPct)} | ${f1(V(g, 'running')?.maePct)} | ${f1(V(g, 'gbMedInd')?.maePct)} | ${f1(V(g, 'gbMedInd')?.aboveFloorPct)} | ${cw(g, 'gbMedInd')} | ${cw(g, 'gbMedShift')} | ${cw(g, 'gbMedResid')} |`);
  L.push('', 'Other points and models with the shared shift (MAE in points; coverage old -> shared shift). "Promised" is the share of the model\'s own distribution inside its range (the old rule gives 80% or more because scores are whole numbers right; the shared-shift range takes the one nearest 80%): coverage near the promise means a calibrated distribution.', '');
  L.push('| Test | Shift median MAE | Shift mean MAE | Promised (a) -> (b) | Blend (KT + difficulty) MAE | Blend coverage | Live-feature trees coverage |', '|---|---|---|---|---|---|---|');
  const arrow = (g: any, a: string, b: string, f: (x: any) => string) => (V(g, a) && V(g, b) ? `${f(V(g, a))} -> ${f(V(g, b))}` : 'n/a');
  for (const g of groups) L.push(`| ${g.label} | ${f1(V(g, 'gbMedShift')?.maePct)} | ${f1(V(g, 'gbMeanShift')?.maePct)} | ${arrow(g, 'gbMedInd', 'gbMedShift', (x) => pc(x.promised80))} | ${f1(V(g, 'blendInd')?.maePct)} | ${arrow(g, 'blendInd', 'blendShift', (x) => pc(x.coverage80))} | ${V(g, 'liveInd') ? arrow(g, 'liveInd', 'liveShift', (x) => pc(x.coverage80)) : 'n/a'} |`);
  // Fitted sigma.
  const st = rf.sigma; const hist = st.quiz.gb.buckets.map((b: any) => b.history);
  const sv = (t: any, k: number) => (t ? `${f2(t.buckets[k].sigma)}${t.buckets[k].fromPooled ? '*' : ''}` : 'n/a');
  L.push('', 'Fitted sigma (logit scale) by the student\'s earlier answers before the assessment (* = too few training assessments in that row: the pooled value):', '');
  L.push(`| Earlier answers | Boosted trees, one sitting | Boosted trees, over days | Live-feature trees, one sitting | Live-feature trees, over days | Blend, one sitting | Blend, over days |${as ? ' ASSISTments boosted trees | ASSISTments blend |' : ''}`, `|---|---|---|---|---|---|---|${as ? '---|---|' : ''}`);
  hist.forEach((h: string, k: number) => L.push(`| ${h} | ${sv(st.quiz.gb, k)} | ${sv(st.window.gb, k)} | ${sv(st.quiz.live, k)} | ${sv(st.window.live, k)} | ${sv(st.quiz.blend, k)} | ${sv(st.window.blend, k)} |${as ? ` ${sv(as.sigma.gb, k)} | ${sv(as.sigma.blend, k)} |` : ''}`));
  L.push(`| pooled | ${f2(st.quiz.gb.pooled.sigma)} | ${f2(st.window.gb.pooled.sigma)} | ${f2(st.quiz.live.pooled.sigma)} | ${f2(st.window.live.pooled.sigma)} | ${f2(st.quiz.blend.pooled.sigma)} | ${f2(st.window.blend.pooled.sigma)} |${as ? ` ${f2(as.sigma.gb.pooled.sigma)} | ${f2(as.sigma.blend.pooled.sigma)} |` : ''}`);
  const fa = rf.fitAssessments;
  L.push('', `Fitted on ${fa.quizAttemptsUsedForSigma === fa.quizAttempts ? `all ${n0(fa.quizAttempts)}` : `${n0(fa.quizAttemptsUsedForSigma)} of ${n0(fa.quizAttempts)}`} part-B quiz attempts${fa.quizAttemptsUsedForSigma === fa.quizAttempts ? '' : ' (all with 15+ questions, a systematic sample of the rest)'} and ${n0(fa.builtTestsUsedForSigma)} part-B built tests (${Object.entries(fa.builtTests).map(([k, v]) => `${n0(v as number)} of ${k} questions`).join(', ')}); ${rf.fitSeconds} s.${as ? ` ASSISTments: fitted on ${n0(as.fitAssignments)} assignments with ${as.fitMinProblems}+ problems of ${n0(as.rangeStudents)} training students kept out of the answer models.` : ''}`);
  L.push(`Residual quantiles (points added to the median): quizzes ${rf.residual.quiz.map((q: any) => `${q.length} questions [${sgn(q.lo, 1)}, ${sgn(q.hi, 1)}]${q.fallback ? ' (too few: all lengths)' : ''}`).join(', ')}; built tests ${rf.residual.window.map((w: any) => `${w.questions} [${sgn(w.lo, 1)}, ${sgn(w.hi, 1)}]`).join(', ')}${as ? `; ASSISTments ${as.residual.map((r: any) => `${r.label} [${sgn(r.lo, 1)}, ${sgn(r.hi, 1)}]${r.fallback ? ' (too few: all 10+)' : ''}`).join(', ')}` : ''}.`, '');
  // Takeaways from the numbers.
  L.push('### Plain takeaways (range fix)', '');
  // Eedi long tests; ASSISTments separately (its long assignments are a biased, struggling subset).
  const longG = groups.filter((g) => (g.meanLength ?? 0) >= 15 && g.kind !== 'assignment');
  const rngTxt = (gs: any[], k: string) => { const c = gs.map((g) => V(g, k)?.coverage80).filter((v) => v !== null && v !== undefined) as number[]; return c.length ? (Math.min(...c) === Math.max(...c) ? pc(c[0]) : `${pc(Math.min(...c))}-${pc(Math.max(...c))}`) : 'n/a'; };
  const meanW = (gs: any[], k: string) => { const w = gs.map((g) => V(g, k)?.meanWidthPct).filter((v) => v !== null && v !== undefined) as number[]; return w.length ? w.reduce((a, b) => a + b, 0) / w.length : null; };
  const miss = (gs: any[], k: string) => { const c = gs.map((g) => V(g, k)?.coverage80).filter((v) => v !== null && v !== undefined) as number[]; return c.length ? c.reduce((a, b) => a + Math.abs(b - 0.8), 0) / c.length : null; };
  const hits = (gs: any[], k: string) => gs.filter((g) => inTarget(V(g, k)?.coverage80 ?? null)).length;
  if (longG.length) {
    L.push(`- Eedi long tests (${longG.map((g) => g.label).join('; ')}): the old range covers ${rngTxt(longG, 'gbMedInd')} (mean width ${f1(meanW(longG, 'gbMedInd'))} points). Shared shift: ${rngTxt(longG, 'gbMedShift')} (width ${f1(meanW(longG, 'gbMedShift'))}), in the 78-82% target on ${hits(longG, 'gbMedShift')} of ${longG.length}. Residual quantiles: ${rngTxt(longG, 'gbMedResid')} (width ${f1(meanW(longG, 'gbMedResid'))}), in target on ${hits(longG, 'gbMedResid')} of ${longG.length}.`);
    const mb = miss(longG, 'gbMedShift'); const mc = miss(longG, 'gbMedResid'); const wb = meanW(longG, 'gbMedShift'); const wc = meanW(longG, 'gbMedResid');
    if (mb !== null && mc !== null && wb !== null && wc !== null) {
      const better = Math.abs(mb - mc) < 0.01 ? (wb <= wc ? 'b' : 'c') : (mb < mc ? 'b' : 'c');
      if (Math.abs(mb - mc) < 0.01) L.push(`- On Eedi long tests both fixes land about as close to 80% (average miss ${(100 * mb).toFixed(1)} and ${(100 * mc).toFixed(1)} points of coverage); ${better === 'b' ? 'the shared shift gives' : 'residual quantiles give'} narrower ranges on average (${f1(Math.min(wb, wc))} against ${f1(Math.max(wb, wc))} points). The shared shift sizes each student's range to the model's own uncertainty; residual quantiles give every student of a length the same width.`);
      else L.push(`- Closer to 80% on Eedi long tests: ${better === 'b' ? 'the shared shift' : 'residual quantiles'} (average miss ${(100 * Math.min(mb, mc)).toFixed(1)} points of coverage against ${(100 * Math.max(mb, mc)).toFixed(1)}), with ${better === 'b' ? (wb <= wc ? 'narrower' : 'wider') : (wc <= wb ? 'narrower' : 'wider')} ranges on average (${f1(better === 'b' ? wb : wc)} against ${f1(better === 'b' ? wc : wb)} points). ${better === 'b' ? 'It also widens the range more for students the model is unsure about, which residual quantiles cannot.' : 'The shared shift gives every student a range sized to the model\'s own uncertainty, but here it calibrates worse.'}`);
    }
  }
  const qa = groups.find((g) => g.key === 'quizAll');
  if (qa) { const a = V(qa, 'gbMedInd'); const b = V(qa, 'gbMedShift'); const c = V(qa, 'gbMedResid'); if (a && b && c) L.push(`- Short quizzes (${n0(qa.count)} attempts, median ${m.noiseFloor?.quizLength?.median ?? 'n/a'} questions): with so few possible scores the old percentile range holds well over 80% of its own distribution, while the shared-shift range takes the one nearest 80%. Old range covers ${pc(a.coverage80)} (promises ${pc(a.promised80)}), shared shift ${pc(b.coverage80)} (promises ${pc(b.promised80)}), residual quantiles ${pc(c.coverage80)}. ${Math.abs((b.coverage80 ?? 0) - (b.promised80 ?? 0)) <= 0.03 ? 'Coverage matches the promise, so the shared-shift range is calibrated there too.' : `Coverage is ${(b.coverage80 ?? 0) > (b.promised80 ?? 0) ? 'above' : 'below'} the promise by ${(100 * Math.abs((b.coverage80 ?? 0) - (b.promised80 ?? 0))).toFixed(0)} points.`}`); }
  const dMed = groups.map((g) => (V(g, 'gbMedShift')?.maePct ?? NaN) - (V(g, 'gbMedInd')?.maePct ?? NaN)).filter(Number.isFinite);
  if (dMed.length) L.push(`- Point estimates barely move: the shared-shift median is ${dMed.every((d) => Math.abs(d) < 0.3) ? 'within 0.3 points' : `${f1(Math.min(...dMed))} to ${sgn(Math.max(...dMed), 1)} points`} of the old median's MAE on every test kind; the mean stays the model's mean.`);
  const sq = st.quiz.gb.buckets.filter((b: any) => !b.fromPooled).map((b: any) => b.sigma);
  if (sq.length >= 2) L.push(`- sigma (boosted trees, one sitting) ${sq.every((v: number, i: number) => i === 0 || v <= sq[i - 1] + 0.02) && sq[0] > sq[sq.length - 1] + 0.05 ? 'falls as the student\'s history grows' : 'does not fall steadily with the student\'s history'} (${sq.map((v: number) => f2(v)).join(', ')} from least to most earlier answers); over days it is ${f2(st.window.gb.pooled.sigma)} pooled against ${f2(st.quiz.gb.pooled.sigma)} in one sitting.`);
  if (as) { const g = groups.find((x) => x.key === `assist${as.groups[0]?.minProblems}`); if (g) L.push(`- ASSISTments ${as.groups[0].minProblems}+ problems: old ${cw(g, 'gbMedInd')}, shared shift ${cw(g, 'gbMedShift')}, residual quantiles ${cw(g, 'gbMedResid')}. Long skill-builder assignments are mostly students who struggled (the model predicts ${f1(Math.abs(V(g, 'gbMedInd')?.meanErrorPct ?? 0))} points too ${(V(g, 'gbMedInd')?.meanErrorPct ?? 0) >= 0 ? 'high' : 'low'} on average), so a centred range has to be wide to cover them.`); }
  L.push(`- The live app can use the same range: sigma for the exported live-feature trees is in \`eedi_gbdt_model.json\` (field rangeShift, with the steps), one sitting ${st.quiz.live.buckets.map((b: any) => f2(b.sigma)).join(' / ')} and over days ${st.window.live.buckets.map((b: any) => f2(b.sigma)).join(' / ')} by earlier answers ${hist.join(' / ')}.`);
  L.push('');
}

function report(m: any, testUsed: number): string {
  const L: string[] = [];
  const na = m.nextAnswer; const nq = m.nextQuiz; const ft = m.fit; const nf = m.noiseFloor; const nmi = m.newModels;
  // Models present in the metrics (older metrics files lack the newer models; --report-only still works on them).
  const MS = MODELS.filter((k) => na[k]); const QMS = QUIZ_MODELS.filter((k) => nq[k]);
  const bestOf = <K extends string>(models: K[], v: (k: K) => number | null, higher: boolean) => models.reduce((a, b) => {
    const va = v(a); const vb = v(b);
    if (vb === null) return a; if (va === null) return b;
    return higher ? (vb > va ? b : a) : (vb < va ? b : a);
  });
  const OLD: QModel[] = ['kt', 'ktFit', 'ktFitDiff', 'runningAccuracy', 'questionAccuracy', 'lastQuiz'];
  const NEW: QModel[] = ['lrRich', 'gbdt', 'gbdtMedian', 'quizDirect', 'gbdt2', 'gbdt2Median', 'quizDirect2'].filter((k) => nq[k]) as QModel[];
  const bestAuc = bestOf(MS, (k) => na[k].auc, true);
  const bestLl = bestOf(MS, (k) => na[k].logLoss, false);
  const bestQuiz = bestOf(QMS, (k) => nq[k].maePct, false);
  const bestOldQuiz = bestOf(OLD, (k) => nq[k].maePct, false);
  const bestNewQuiz = bestOf(NEW, (k) => nq[k].maePct, false);
  const baseAuc = bestOf(BASELINES, (k) => na[k].auc, true);
  const baseQuiz = bestOf(BASELINES, (k) => nq[k].maePct, false);
  const n0 = (v: number) => v.toLocaleString('en-US');
  const nfModel = (k: QModel) => nf.models.find((x: { model: string }) => x.model === k);
  const floor = nf.floorPct as number | null;

  L.push('# Eedi offline check of our knowledge-tracing engine', '');
  L.push(`Generated ${m.generatedAt}. Free, CPU only: no neural model, no paid service, no GPU; every model is fitted on training students inside the script (grid search, logistic regression, small boosted trees in plain TypeScript). Script: \`backend/src/scripts/eediSim.ts\` (+ \`eediGbdt.ts\`); raw numbers: \`eedi_sim_metrics.json\`. Run time ${Math.round(m.runtimeSeconds / 60)} min.`, '');

  // ---- Noise floor first.
  L.push('## Noise floor (read this first)', '');
  if (floor !== null) {
    const best = nfModel(bestQuiz); const share = best?.rmsePct ? Math.min(1, (nf.noiseRmsPct / best.rmsePct) ** 2) : null;
    L.push(`- A quiz score is a few right/wrong answers, so it is noisy even when we know each question's true chance. If our per-question probabilities were exactly right, a perfect predictor would still miss the quiz score by **${f1(floor)} points** on average (the noise floor; ${f1(nf.floorIfPredictingMedianPct)} if it predicts the most likely middle score instead of the average).`);
    L.push(`- Best model now: ${MODEL_LABEL[bestQuiz]}, **${f1(nq[bestQuiz].maePct)} points** MAE, so **${f1((nq[bestQuiz].maePct ?? 0) - floor)} points above the floor**. The earlier best (${MODEL_LABEL[bestOldQuiz]}) is ${f1(nq[bestOldQuiz].maePct)}, ${f1((nq[bestOldQuiz].maePct ?? 0) - floor)} above the floor.`);
    if (share !== null) L.push(`- In squared terms, noise is about ${pc(share)} of the best model's error (noise ${f1(nf.noiseRmsPct)} points RMS of ${f1(best.rmsePct)} RMS). The part a better model could still remove is about ${f1(best.fixableRmsPct)} points RMS.`);
    L.push(`- Quiz length: median ${nf.quizLength.median} questions (10th-90th percentile ${nf.quizLength.p10}-${nf.quizLength.p90}, mean ${f1(nf.quizLength.mean)}). Short quizzes are the main reason the floor is high: with the same per-question noise, a ${nf.hypothetical.find((h: { questions: number }) => h.questions === 20)?.questions}-question test would have a floor of ${f1(nf.hypothetical.find((h: { questions: number }) => h.questions === 20)?.floorPct)} points and a 40-question test ${f1(nf.hypothetical.find((h: { questions: number }) => h.questions === 40)?.floorPct)}.`);
    L.push(`- Model-free check (split-half: each attempt's questions split at random into two halves, which share the student and the moment): noise ${f1(nf.splitHalf.noiseRmsPct)} points RMS against the model's ${f1(nf.splitHalf.modelNoiseRmsSameAttemptsPct)}, which implies a floor of about ${f1(nf.splitHalf.impliedFloorPct)} points. Split-half reliability of a quiz score (Spearman-Brown) ${f2(nf.splitHalf.spearmanBrownReliability)}.`);
    if (nf.parallelQuiz.pairs) L.push(`- Parallel quiz check: on ${n0(nf.parallelQuiz.pairs)} attempts that follow another quiz of the same student within 7 days, the previous score misses by ${f1(nf.parallelQuiz.maePrevQuizPct)} points (boosted trees ${f1(nf.parallelQuiz.maeBoostedTreesSamePct)}, direct model ${f1(nf.parallelQuiz.maeDirectSamePct)} on the same attempts); different quizzes differ in difficulty, so this is not a floor.`);
    L.push('', `| Questions per attempt | Attempts | Share | Floor, points | Floor, split-half | Boosted trees MAE | Direct model MAE | ${MODEL_LABEL[bestOldQuiz]} MAE |`, '|---|---|---|---|---|---|---|---|');
    for (const b of nf.byLength) L.push(`| ${b.length} | ${n0(b.attempts)} | ${pc(b.share)} | ${f1(b.floorPct)} | ${f1(b.floorSplitHalfPct)} | ${f1(b.mae.gbdt)} | ${f1(b.mae.quizDirect)} | ${f1(b.mae[bestOldQuiz])} |`);
    L.push('', 'Same per-question noise, other test lengths (each attempt\'s probabilities resampled to that many questions):', '');
    L.push(`| Questions | ${nf.hypothetical.map((h: { questions: number }) => h.questions).join(' | ')} |`, `|---|${nf.hypothetical.map(() => '---').join('|')}|`);
    L.push(`| Floor, points | ${nf.hypothetical.map((h: { floorPct: number | null }) => f1(h.floorPct)).join(' | ')} |`);
    L.push('', `How: per test attempt, S = 100 x share right with independent answers at the boosted trees' per-question probabilities (frozen at the quiz start); floor = E|S - E S|, exact by DP over the number right (Poisson-binomial). With the KT fitted + difficulty probabilities the floor is ${f1(nf.floorWithKtFitDiffProbsPct)}.`, '');
  } else L.push('No quiz attempts scored.', '');

  improvementsSection(L, m);
  rangeFixSection(L, m);
  if (m.longTests) longTestsSection(L, m);

  L.push('## What was run', '');
  L.push(`- Data: public Eedi NeurIPS 2020 Education Challenge, tasks 1-2 (${n0(m.data.answersInFile)} answers).`);
  L.push(`- Split by student, seed ${m.split.seed}: ${n0(m.data.trainStudents)} training students (all fits and baseline 2 only), ${n0(m.data.testStudentsInSplit)} test students${m.data.testStudentCap ? `, of which ${n0(testUsed)} sampled` : ''}. Every number below is on test students.`);
  L.push(`- Scored: ${n0(m.data.testAnswersScored)} test answers; ${n0(m.data.quizAttemptsScored)} quiz attempts (each student's second attempt onward).`);
  L.push(`- Skills: Eedi's ${m.skills.level === 'leaf' ? 'deepest (leaf) subjects' : `level-${m.skills.level} subjects`}; ${m.skills.skillsSeenInTest} skills seen in test. One skill per question.`);
  L.push(`- KT, live defaults: L0 ${m.engine.params.L0}, T ${m.engine.params.T}, S ${m.engine.params.S}, H ${m.engine.params.H} days, guess ${m.engine.guess}. P(correct) = P(L)(1-S) + (1-P(L))G, P(L) decayed to the answer time.`);
  L.push(`- KT, fitted: the same engine functions with per-skill L0, T, S, G fitted on training students (see below).`);
  L.push(`- KT, fitted + difficulty: logit(p) = ${f2(ft.blend.weights.intercept)} + ${f2(ft.blend.weights.ktFitted)} logit(KT fitted) + ${f2(ft.blend.weights.questionAccuracy)} logit(question accuracy) + ${f2(ft.blend.weights.runningAccuracy)} logit(student running accuracy), fitted on ${n0(ft.blend.trainingAnswers)} training answers.`);
  L.push(`- New, rich features (${nmi.features.length}, all from earlier answers only): fitted KT P(L) and P(correct); question accuracy and answer count (training students; on training rows the student's own answers removed); the student's running accuracy overall, per skill, per area and per top-level topic, with counts; last 5/10/20 accuracy; hours since the last answer on the skill and overall; answer streak; whether the student saw the same question before; the quiz's accuracy on training students; quiz length; earlier attempts at the quiz; last, mean and spread of past quiz scores; days since the last quiz; answers and accuracy so far in this attempt.`);
  L.push(`- New, logistic, rich features: plain logistic regression on the standardised features (${n0(nmi.richLogistic.rows)} rows). New, boosted trees: ${nmi.boostedTrees.trees} trees (depth ${nmi.boostedTrees.maxDepth}, learning rate ${nmi.boostedTrees.learningRate}, early stopping), ${n0(nmi.partA.trainRows)} training rows from ${n0(nmi.partA.trainStudents)} training students; ${nmi.boostedTrees.seconds} s on one CPU core.`);
  L.push(`- New, direct quiz-score model: boosted trees that predict the quiz percentage itself (median, and 10th/90th percentile for the range) from quiz-level features (the boosted trees' mean, median and spread for the quiz, the other models' means, past quiz scores and their spread, quiz accuracy on training students, quiz length, earlier attempts). Fitted on ${n0(nmi.partB.fitAttempts)} quiz attempts of ${n0(nmi.partB.students)} other training students (a ${pc(nmi.partB.quizShareOfTrainingStudents)} share kept out of the answer models, so their inputs are out of sample); the 80% range is calibrated on ${n0(nmi.partB.calibrationAttempts)} further attempts (split conformal, ${sgn(nmi.directQuiz.conformalAdjustmentPoints, 1)} points on each side).`);
  L.push('- Quiz (all per-question models): the state at the quiz start predicts every question; point = mean P(correct) (or the median score where stated), 80% range from independent per-question answers.', '');

  L.push('## Next answer', '');
  L.push('| Model | AUC (higher better) | Log-loss (lower better) | Brier (lower better) | Mean predicted |', '|---|---|---|---|---|');
  for (const k of MS) L.push(`| ${MODEL_LABEL[k]} | ${f3(na[k].auc)} | ${f3(na[k].logLoss)} | ${f3(na[k].brier)} | ${pc(na[k].meanP)} |`);
  L.push('', `Actual share right: ${pc(na.kt.accuracy)}.`, '');

  L.push('## Next quiz score', '');
  L.push(`Noise floor: ${f1(floor)} points.`, '');
  L.push('| Model | MAE, points (lower better) | Above the floor | RMSE | Mean error (+ = too high) | 80% range coverage | Mean range width, points |', '|---|---|---|---|---|---|---|');
  for (const k of QMS) {
    const x = nfModel(k);
    L.push(`| ${MODEL_LABEL[k]} | ${f1(nq[k].maePct)} | ${floor === null ? 'n/a' : f1((nq[k].maePct ?? 0) - floor)} | ${f1(x?.rmsePct)} | ${x?.meanErrorPct === null || x?.meanErrorPct === undefined ? 'n/a' : sgn(x.meanErrorPct, 1)} | ${nq[k].coverage80 === null ? 'n/a' : pc(nq[k].coverage80)} | ${f1(nq[k].meanRangeWidthPct)} |`);
  }

  if (m.liveModel) {
    const lm = m.liveModel;
    L.push('', '## Live-feature model (for ENARA)', '');
    L.push(`- Boosted trees on the ${lm.features.length} features ENARA can compute live (${lm.features.join(', ')}). ${lm.trees} trees, depth ${lm.maxDepth} (capped at ${lm.maxRounds} trees, depth ${lm.maxDepth}, to keep the file small), learning rate ${lm.learningRate}; same training rows as the full boosted trees.`);
    L.push(`- Next answer: AUC ${f3(lm.nextAnswer.auc)}, log-loss ${f3(lm.nextAnswer.logLoss)} (full 29-feature boosted trees ${f3(na.gbdt.auc)} / ${f3(na.gbdt.logLoss)}). Quiz MAE ${f1(lm.quizMaePct)} points (full ${f1(nq.gbdt.maePct)}). Built tests: ${Object.entries(lm.builtTestMaePct ?? {}).map(([k, v]) => `${k} questions ${f1(v as number | null)}`).join(', ')}.`);
    if (lm.exported === 'coldStart') L.push(`- Cold-start version: the improved live-feature trees plus ${lm.correctionTrees} correction trees that also read the class inputs (classmates' earlier answers, the student left out; shrink k = ${m.newModels?.coldStart?.shrinkK?.overall} / ${m.newModels?.coldStart?.shrinkK?.topic}). ENARA can keep the class totals live; recipes and classNote in the file.`);
    L.push(`- Uses most (share of split gain${lm.gainShareOf ? `, ${lm.gainShareOf}` : ''}): ${lm.featureGainShare.slice(0, 6).map((x: { feature: string; share: number }) => `${x.feature} ${pc(x.share)}`).join(', ')}.`);
    L.push(`- Exported to \`docs/tutor/${lm.file}\` (${lm.exportedTrees} trees, feature order and how each feature is computed). Check: the JSON, read back and walked as written, gives the same P(correct) as the model in memory on ${n0(lm.exportCheckRows)} test answers (max difference ${lm.exportCheckMaxPDiff.toExponential(1)}).`);
    L.push('- Its KT input uses the Eedi-fitted KT settings; ENARA\'s live settings differ, so that input will be shifted until ENARA fits its own settings (or the model is refitted without it).');
  }

  L.push('', '## What the new models use most', '');
  L.push(`- Boosted trees (share of split gain): ${nmi.boostedTrees.featureGainShare.slice(0, 6).map((x: { feature: string; share: number }) => `${x.feature} ${pc(x.share)}`).join(', ')}.`);
  L.push(`- Direct quiz model: ${nmi.directQuiz.featureGainShare.slice(0, 6).map((x: { feature: string; share: number }) => `${x.feature} ${pc(x.share)}`).join(', ')}.`);

  L.push('', '## Fitted settings', '');
  const d = ft.perSkillDistribution;
  L.push(`- Method: maximum likelihood by grid search (coarse grid, then coordinate sweeps on fine grids) with the engine's own update and forgetting; G <= ${ft.bounds.G[1]}, S <= ${ft.bounds.S[1]}, T ${ft.bounds.T[0]}-${ft.bounds.T[1]}. ${n0(ft.answersUsedForSkillFits)} of ${n0(ft.trainingAnswers)} training answers used (at most ${n0(ft.capPerSkill)} per skill, whole student sequences, students in a seeded order).`);
  L.push(`- Starting half-life H (global, pooled log-loss): ${ft.halfLifeByPooledLogLoss.map((r: { H: number; logLoss: number }) => `${r.H} d ${r.logLoss.toFixed(4)}`).join(', ')}. Chosen: ${ft.H} days${ft.H === 180 ? ' (the engine maximum: forgetting barely helps)' : ''}. The engine still halves H after a wrong answer and doubles it after a right one.`);
  L.push(`- Global: L0 ${ft.global.L0}, T ${ft.global.T}, S ${ft.global.S}, G ${ft.global.G}.`);
  L.push(`- Per skill: ${ft.skillsFitted} skills fitted, ${ft.skillsOnGlobal} on the global values (< ${ft.minAnswersPerSkill} training answers). 10th / median / 90th percentile: L0 ${d.L0.p10} / ${d.L0.median} / ${d.L0.p90}; T ${d.T.p10} / ${d.T.median} / ${d.T.p90}; S ${d.S.p10} / ${d.S.median} / ${d.S.p90}; G ${d.G.p10} / ${d.G.median} / ${d.G.p90}.`);
  L.push(`- At the fit caps: ${ft.atFitBounds.sAtMax} skills with S = ${ft.bounds.S[1]}, ${ft.atFitBounds.gAtMax} with G = ${ft.bounds.G[1]}. Outside the engine's stored bounds (S <= ${ft.outsideEngineBounds.engineS[1]}, G <= ${ft.outsideEngineBounds.engineG[1]}): ${ft.outsideEngineBounds.sAbove} skills on S, ${ft.outsideEngineBounds.gAbove} on G.`);

  L.push('', '## Per top-level topic', '');
  L.push('| Topic | Answers | AUC defaults | AUC fitted + diff. | AUC boosted trees | AUC best baseline | Quiz MAE fitted + diff. | boosted trees | direct model | best baseline |', '|---|---|---|---|---|---|---|---|---|---|');
  for (const t of m.perTopic) {
    const bA = Math.max(...BASELINES.map((k) => t.next[k].auc ?? 0));
    const bQ = t.quiz ? Math.min(...BASELINES.map((k) => t.quiz[k].maePct ?? Infinity)) : null;
    const q = (k: QModel) => (t.quiz ? f1(t.quiz[k].maePct) : 'n/a');
    L.push(`| ${t.name} | ${n0(t.next.kt.n)} | ${f3(t.next.kt.auc)} | ${f3(t.next.ktFitDiff.auc)} | ${f3(t.next.gbdt.auc)} | ${f3(bA)} | ${q('ktFitDiff')} | ${q('gbdt')} | ${q('quizDirect')} | ${bQ === null || !Number.isFinite(bQ) ? 'n/a' : f1(bQ)} |`);
  }
  L.push('', '## Top 20 skills by volume (next answer AUC)', '');
  L.push('| Skill | Answers | Defaults | Fitted | Fitted + diff. | Rich logistic | Boosted trees | Running acc. | Question acc. | Last quiz |', '|---|---|---|---|---|---|---|---|---|---|');
  for (const s of m.perSkillTop20) L.push(`| ${s.name} | ${n0(s.kt.n)} | ${f3(s.kt.auc)} | ${f3(s.ktFit.auc)} | ${f3(s.ktFitDiff.auc)} | ${f3(s.lrRich.auc)} | ${f3(s.gbdt.auc)} | ${f3(s.runningAccuracy.auc)} | ${f3(s.questionAccuracy.auc)} | ${f3(s.lastQuiz.auc)} |`);

  // Plain takeaways, written from the numbers.
  L.push('', '## Plain takeaways', '');
  if (floor !== null) {
    const gapNew = (nq[bestQuiz].maePct ?? 0) - floor; const gapOld = (nq[bestOldQuiz].maePct ?? 0) - floor;
    const closed = gapOld > 0 ? 1 - gapNew / gapOld : 0;
    L.push(`- Quiz scores: best ${MODEL_LABEL[bestQuiz]} at ${f1(nq[bestQuiz].maePct)} points against a noise floor of ${f1(floor)}. The earlier best (${MODEL_LABEL[bestOldQuiz]}) was ${f1(nq[bestOldQuiz].maePct)}: ${gapNew < gapOld ? `the new models close ${pc(closed)} of the gap to the floor` : 'the new models do not close the gap to the floor'} (${f1(gapOld)} -> ${f1(gapNew)} points above it).`);
    L.push(`- ${floor / (nq[bestQuiz].maePct || 1) >= 0.7 ? `Most of the remaining error is noise (${pc(floor / (nq[bestQuiz].maePct || 1))} of the best MAE is the floor): a big further drop needs longer quizzes or reporting a range, not a better model.` : `The floor is ${pc(floor / (nq[bestQuiz].maePct || 1))} of the best MAE, so a better model can still help, but no model can go below ${f1(floor)} points on quizzes this short.`}`);
  }
  L.push(`- Best new quiz model: ${MODEL_LABEL[bestNewQuiz]} (${f1(nq[bestNewQuiz].maePct)} points, 80% range coverage ${nq[bestNewQuiz].coverage80 === null ? 'n/a' : pc(nq[bestNewQuiz].coverage80)}, width ${f1(nq[bestNewQuiz].meanRangeWidthPct)}). Direct model range coverage ${pc(nq.quizDirect.coverage80)} (target 80%).`);
  L.push(`- Next answer: best AUC ${MODEL_LABEL[bestAuc]} ${f3(na[bestAuc].auc)}, best log-loss ${MODEL_LABEL[bestLl]} ${f3(na[bestLl].logLoss)}; earlier best KT fitted + difficulty ${f3(na.ktFitDiff.auc)} / ${f3(na.ktFitDiff.logLoss)}; best baseline ${MODEL_LABEL[baseAuc]} ${f3(na[baseAuc].auc)}.`);
  const dA = (na.ktFit.auc ?? 0) - (na.kt.auc ?? 0); const dQ = (nq.ktFit.maePct ?? 0) - (nq.kt.maePct ?? 0);
  L.push(`- Fitting the KT settings ${dA > 0.005 || dQ < -0.5 ? 'helped' : dA < -0.005 || dQ > 0.5 ? 'made things worse' : 'changed little'}: AUC ${f3(na.kt.auc)} -> ${f3(na.ktFit.auc)} (${sgn(dA, 3)}), quiz MAE ${f1(nq.kt.maePct)} -> ${f1(nq.ktFit.maePct)} points. Best baseline on quiz scores: ${MODEL_LABEL[baseQuiz]}, ${f1(nq[baseQuiz].maePct)}.`);
  if (ft.outsideEngineBounds.sAbove || ft.outsideEngineBounds.gAbove) L.push(`- Shipping the fitted KT settings as they are would need wider engine bounds: ${ft.outsideEngineBounds.sAbove} skills fit S above ${ft.outsideEngineBounds.engineS[1]} and ${ft.outsideEngineBounds.gAbove} fit G above ${ft.outsideEngineBounds.engineG[1]}.`);

  L.push('', '## Limits', '');
  L.push('- The noise floor assumes answers within an attempt are independent given the probabilities, and uses our model\'s probabilities: if they are less sharp than the truth, the true floor is a little lower. The split-half check does not use the model but counts difficulty differences between the halves as noise (leans high) and misses a student\'s good or bad day that hits both halves (leans low).');
  L.push('- All models are fitted on training students and scored on other (test) students. KT settings are fitted on all training students, so the KT input of the blend and of the new models is in-sample for the KT settings on training rows; the direct quiz model is fitted on students the answer models never saw.');
  L.push('- On training rows question and quiz accuracy leave the student out; on test rows they use all training students (slightly more data than in training).');
  L.push(`- Eedi questions are 4-option multiple choice from UK maths; one skill per question (${m.skills.questionsWithSeveralDeepestSubjects} questions list more than one deepest subject; the first is used); no prerequisites, no hints, no tutor turns.`);
  L.push('- A quiz attempt is a run of the same QuizId in the student\'s time order. Within a quiz, next-answer predictions update after each answer; quiz-score predictions use only what was known at the quiz start.');
  L.push(`- Per-question 80% ranges${m.rangeFix ? ' in the tables after "Range fix"' : ''} assume independent answers (the old range); a discrete score makes them a little wider than 80%.${m.rangeFix ? ' The shared-shift range (Range fix) drops that assumption with one normal shift per assessment; real dependence may have more structure (for example a shift that changes within a multi-day test).' : ''}`);
  L.push('- The direct model\'s range is calibrated on held-out training students (split conformal), so its coverage on test students should be near 80%.');
  if (m.longTests) L.push('- Longer built tests mix questions from several quizzes in one topic over up to 14 days, predicted from the state at the first quiz start: the student keeps learning during the window, which counts as model error here (a real long test is taken in one sitting). Students and moments with enough answers in one topic are more engaged than average.');
  L.push('- Grid search finds a good point on the grid, not the exact optimum. Boosted trees use 64 bins per feature and early stopping on held-out training students; no hyper-parameter search.');
  L.push('');
  return L.join('\n');
}

if (require.main === module) {
  main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
}

export { range80, auc, hash32, bucketLogLik, kernelStep, gridFit, logisticIrls, BinMetric, LongRec, logit, sigmoid, clipP, DAY };
export type { Bucket, KState, Fit };
