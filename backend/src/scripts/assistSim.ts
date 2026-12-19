// ASSISTments 2009-2010 skill builder check of the Eedi prediction models on LONGER assessments (docs/tutor/EEDI_SIM_REPORT.md,
// section "Longer tests"). FREE, CPU ONLY: no database, no network, no neural model, no paid service. It reads the public
// skill builder file (skill_builder_data.csv, or the "corrected" copy) from disk and writes assist_sim_metrics.json, which
// eediSim.ts adds to the report (--assist-metrics). Nothing in the app changes.
//
// What it does:
//   - Rows: first attempts only (original = 1: the main problem, not its scaffolding), one row per order_id (the raw file
//     repeats a row once per skill; the first skill is kept). Order inside a student: order_id (the file has no timestamps).
//   - Split by student (seeded hash, as in eediSim.ts). Every fit uses training students only.
//   - Assignment = (student, assignment_id). Kept when it has --min-problems (20) or more first-attempt problems. Its score =
//     share right over those problems. Predicted from the student's earlier answers only: the state is frozen at the
//     assignment's first answer (answers in other assignments that come later are not used).
//   - Models, adapted from eediSim.ts:
//       KT fitted: per-skill BKT settings L0, T, S, G by the same grid search and engine arithmetic (bucketLogLik); skill =
//         skill_id (rows without one share a "no skill" bucket). No timestamps: answers are one minute apart in pseudo-time
//         and H = 180 days, so forgetting is off in practice.
//       KT fitted + difficulty: logit blend of KT fitted, problem accuracy (training students, leave-student-out on training
//         rows) and the student's running accuracy, refitted on ASSISTments training students.
//       Boosted trees on 16 generic features (eediGbdt.ts), mean and median score.
//       Baselines: the student's running accuracy; problem accuracy among training students.
//   - Noise floor: exact E|S - E S| of the assignment score under the boosted trees' per-problem probabilities (Poisson-binomial).
//   - Range fix (eediRange.ts; report section "Range fix"): a seeded 20% of training students is kept out of the answer models;
//     on their assignments with 10+ problems it fits the shared-shift sigma (by history bucket) for the boosted trees and the
//     blend, and residual quantiles around the median by length; test assignments get (a) the old independent range, (b) the
//     shared-shift range and (c) the residual-quantile range.
//   - Improvements (report section "Improvements"): 18 more features per answer (ability-adjusted problem easiness, online
//     ratings overall / per problem set / per skill, decayed accuracies, a difficulty-adjusted residual, PFA wrongs, and the richer
//     columns of earlier answers: hints, first action, bottom hint, attempts, first-response time); a small settings search; the
//     improved trees cross-fitted on 5 folds of all training students (test students get their average); a direct
//     assignment-score model on those training assignments (10+ problems), with and without the length bucket, 80% range by
//     split conformal and, second, by residual quantiles per predicted-score bucket; strugglers' bias and coverage.
//   - Cold start (eediClass.ts): class (student_class_id) and school (school_id) features from the OTHER students' answers with a
//     smaller order_id than the prediction's (checked by brute force), and the student's accuracy shrunk toward the class's; the
//     improved trees (5 folds, 30 s cap each) and the direct models again with them; results by the student's earlier answers.
//
// Usage (from backend/): npx tsx src/scripts/assistSim.ts --data <skill_builder_data.csv> --out <folder>
//          [--seed 2020] [--test-share 0.2] [--min-problems 20] [--gbdt-rounds 300] [--source <text for the report>]

import { createReadStream, mkdirSync, writeFileSync } from 'fs';
import path from 'path';
import { createInterface } from 'readline';
import { fitGbdt, gbdtProb, gbdtRaw, scoreStats, stackGbdt, type Gbdt } from './eediGbdt';
import { DECAY, RATING_K, decayFactor, directPredict, easinessOf, fitDirect, fitEasiness, kOf, ownEasinessSums, tuneGbdt, type DirectModel, type Easiness, type TuneConfig } from './eediBoost';
import { ClassIndex, OwnTally, checkClassIndex, classFeat, fitShrinkK, shrunk, type ClassCount, type ClassEvents, type ClassFeat } from './eediClass';
import { AssessStore, HIST_EDGES, RangeRec, clip100, distSummary, fitSigmaTable, residualQuantiles, shiftDist, sigmaOf, storedMedian } from './eediRange';
import { BinMetric, LongRec, bucketLogLik, gridFit, hash32, kernelStep, logisticIrls, logit, range80, sigmoid, type Bucket, type Fit, type KState } from './eediSim';

interface Opts { data: string; out: string; seed: number; testShare: number; minProblems: number; gbdtRounds: number; source: string }

function parseArgs(argv: string[]): Opts {
  const get = (k: string, d?: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
  const data = get('data');
  if (!data) throw new Error('--data <skill_builder_data.csv> is required');
  return {
    data: path.resolve(data),
    out: path.resolve(get('out', '.')!),
    seed: Number(get('seed', '2020')),
    testShare: Number(get('test-share', '0.2')),
    minProblems: Number(get('min-problems', '20')),
    gbdtRounds: Number(get('gbdt-rounds', '300')),
    source: get('source', 'ASSISTments 2009-2010 skill builder data (public)')!,
  };
}

// ------------------------------------------------------------------------------------------------ csv (quoted fields may span lines)

function splitCsv(line: string): string[] {
  if (!line.includes('"')) return line.split(',');
  const out: string[] = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i += 1; } else if (c === '"') q = false; else cur += c; } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out;
}

async function eachRecord(file: string, fn: (f: string[], col: Record<string, number>) => void): Promise<number> {
  const rl = createInterface({ input: createReadStream(file, { encoding: 'latin1' }), crlfDelay: Infinity });
  let col: Record<string, number> | null = null; let n = 0; let buf = ''; let quotes = 0;
  for await (const raw of rl) {
    buf = buf ? `${buf}\n${raw}` : raw.replace(/^\uFEFF|^\u00ef\u00bb\u00bf/, '');
    for (let i = 0; i < raw.length; i += 1) if (raw.charCodeAt(i) === 34) quotes += 1;
    if (quotes % 2 === 1) continue; // a quoted field goes on to the next line
    const line = buf; buf = ''; quotes = 0;
    if (!line.trim()) continue;
    const f = splitCsv(line);
    if (!col) { col = Object.fromEntries(f.map((h, i) => [h.trim().toLowerCase(), i])); continue; }
    fn(f, col); n += 1;
  }
  return n;
}

// ------------------------------------------------------------------------------------------------ features

const AF = [
  'KT fitted P(correct)', 'KT fitted P(L)', 'problem accuracy (train)', 'problem answers (train)', 'student running accuracy',
  'student answers so far', 'skill accuracy (student)', 'skill answers (student)', 'last 5 accuracy', 'last 10 accuracy',
  'last 20 accuracy', 'answer streak', 'same problem before', 'problem set accuracy (train)', 'problem set answers (student)',
  'problem set accuracy (student)',
] as const;
const NAF = AF.length;
/**
 * Improvement features (report section "Improvements"), from earlier answers only, appended after AF: ability-adjusted problem
 * easiness (training students, leave-student-out), online ratings overall / per problem set / per skill, decayed accuracies, a
 * difficulty-adjusted residual, PFA wrongs, and the richer ASSISTments columns of earlier answers (hints, first action, bottom
 * hint, attempts, first-response time), plus how many assignments the student started and their answers per assignment so far.
 */
const AEXT = [
  'problem easiness (ability-adjusted, train)', 'ability rating (overall)', 'ability rating (problem set)', 'ability rating (skill)',
  'rating expected P(correct)', 'decayed accuracy (10 answers)', 'decayed accuracy (50 answers)', 'difficulty-adjusted residual (30 answers)',
  'skill wrongs (PFA)', 'hints per problem (decayed)', 'share with a hint (decayed)', 'share starting with a hint (decayed)',
  'share reaching the bottom hint (decayed)', 'ln attempts per problem (decayed)', 'ln first-response seconds (decayed)', 'hint share on this skill',
  'assignments started so far', 'answers per started assignment',
] as const;
const NAE = AEXT.length;
const NAX = NAF + NAE;
const AF_ALL = [...AF, ...AEXT] as const;
/**
 * Cold-start features (eediClass.ts; report section "Improvements", cold-start rows), appended after AEXT: from the OTHER students
 * of the student's class (student_class_id) and school (school_id), only their answers with a smaller order_id than the
 * prediction's (order_id is the file's time order): the class's smoothed accuracy overall, in the problem set and on the skill, with
 * the count behind each, the classmates' mean ability rating and how many answered; the school's accuracy overall and on the skill;
 * and the student's own accuracy (overall, and on the skill) shrunk toward the class's, (right + k rate) / (n + k), k fitted on
 * training students.
 */
const ACLS = [
  'class accuracy (classmates, earlier)', 'class answers (classmates, earlier)', 'class problem-set accuracy', 'class problem-set answers',
  'class skill accuracy', 'class skill answers', 'class mean ability rating', 'classmates seen', 'school accuracy (schoolmates, earlier)',
  'school answers (schoolmates, earlier)', 'school skill accuracy', 'school skill answers', 'student accuracy shrunk to class', 'student skill accuracy shrunk to class skill',
] as const;
const NAC = ACLS.length;
/** Row width of the feature buffers: 16 old, 18 improvement, 14 cold-start (each model reads its own first columns). */
const NAW = NAX + NAC;
const AF_ALL3 = [...AF_ALL, ...ACLS] as const;
const ADF_FAST = decayFactor(DECAY.fastAnswers); const ADF_SLOW = decayFactor(DECAY.slowAnswers); const ADF_RES = decayFactor(DECAY.residualAnswers); const ADF_H = decayFactor(20);
/** Assignment-level features of the direct assignment-score model. */
const ASG_FEATS = [
  'new trees: mean P(correct)', 'new trees: median score', 'new trees: score spread', 'KT + difficulty blend: mean P(correct)',
  'student running accuracy', 'decayed accuracy (10 answers)', 'decayed accuracy (50 answers)', 'ability rating (overall)', 'ability rating (problem set)',
  'mean ability rating (skill) over problems', 'difficulty-adjusted residual', 'hints per problem (decayed)', 'share starting with a hint (decayed)',
  'ln attempts per problem (decayed)', 'ln first-response seconds (decayed)', 'share reaching the bottom hint (decayed)', 'assignments started so far',
  'answers per started assignment', 'mean problem easiness', 'spread of problem easiness', 'mean problem accuracy (train)', 'share of skills practised',
  'student answers so far (ln)', 'length bucket (10-19 / 20-39 / 40+)',
] as const;
// (The old trees' mean is not an input: those trees saw most training students, so on their assignments it would be in sample.)
const NAS = ASG_FEATS.length;
/** Assignment-level cold-start features (appended after ASG_FEATS for the cold-start direct models). */
const ASG3_EXTRA = [
  'cold-start trees: mean P(correct)', 'cold-start trees: median score', 'cold-start trees: score spread', 'class accuracy', 'class answers', 'class mean ability rating',
  'classmates seen', 'school accuracy', 'school answers', 'student accuracy shrunk to class', 'mean class skill accuracy over problems',
] as const;
const ASG3_FEATS = [...ASG_FEATS, ...ASG3_EXTRA] as const;
const NAS3 = ASG3_FEATS.length;
const lenBucketA = (n: number) => (n >= 40 ? 2 : n >= 20 ? 1 : 0);
/**
 * Inputs of the strictly frozen direct model: the assignment features that do not depend on how many problems it has (the median
 * score and the score spread step with the length, and the spread of easiness over more problems is larger), so the model cannot
 * tell a long assignment from a short one.
 */
const STRICT_IDX = ASG_FEATS.map((_, i) => i).filter((i) => !['new trees: median score', 'new trees: score spread', 'spread of problem easiness', 'length bucket (10-19 / 20-39 / 40+)'].includes(ASG_FEATS[i]));
const STRICT3_IDX = ASG3_FEATS.map((_, i) => i).filter((i) => !['new trees: median score', 'new trees: score spread', 'spread of problem easiness', 'length bucket (10-19 / 20-39 / 40+)', 'cold-start trees: median score', 'cold-start trees: score spread'].includes(ASG3_FEATS[i]));
/** Settings tried by the small search for the improved ASSISTments trees (learning rate 0.1). */
const A_TUNE: TuneConfig[] = [
  { name: 'old settings (depth 6, min leaf 100)', maxDepth: 6, learningRate: 0.1, minLeaf: 100, lambda: 1, bagging: 0.8 },
  { name: 'depth 4, min leaf 200, L2 5', maxDepth: 4, learningRate: 0.1, minLeaf: 200, lambda: 5, bagging: 0.8 },
  { name: 'depth 8, min leaf 300, L2 5', maxDepth: 8, learningRate: 0.1, minLeaf: 300, lambda: 5, bagging: 0.8 },
];
const CROSS_FOLDS = 5;
const MINUTE = 60_000;
/** Share of training students kept out of the answer models for the range fits, and the shortest assignment used there. */
const RANGE_SHARE = 0.2;
const RANGE_MIN = 10;
const H_FIXED = 180;
const DAY_MS = 86_400_000;
const l1p = (v: number) => Math.log1p(Math.max(0, v));
type Prm = { L0: number; T: number; S: number; G: number; H: number };
type Own = { q: Map<number, [number, number]>; seq: Map<number, [number, number]>; ez?: Map<number, [number, number]> };

interface Ctx { paramsOf: (sk: number) => Prm; qRight: Map<number, number>; qTotal: Map<number, number>; seqRight: Map<number, number>; seqTotal: Map<number, number>; g0: number; ez: Easiness;
  /** Cold start: class and school indexes (eediClass.ts) and the shrink weights fitted on training students. */
  cls: { ix: ClassIndex | null; sx: ClassIndex | null; k: number; kSkill: number } }
/** The richer columns of one answer (NaN where the file has none). */
interface Rich { hints: number; attempts: number; ms: number; first: number; bottom: number }

class AState {
  kStates = new Map<number, KState>(); right = 0; seen = 0; idx = 0;
  sk = new Map<number, [number, number]>(); seqS = new Map<number, [number, number]>();
  ring = new Uint8Array(32); ringN = 0; streak = 0; seenQ = new Map<number, number>();
  // Improvement state: ratings [value, count], decayed sums [weighted value, weight], assignments started.
  thA = 0; thSet = new Map<number, [number, number]>(); thS = new Map<number, [number, number]>();
  ewF: [number, number] = [0, 0]; ewS: [number, number] = [0, 0]; ewR: [number, number] = [0, 0];
  hH = [0, 0, 0, 0, 0, 0, 0]; // decayed: hints, any hint, hint first, bottom hint, ln attempts, ln seconds, weight
  hW = [0, 0, 0, 0, 0]; // weights for the columns present (hints, first, bottom, attempts, seconds)
  skHint = new Map<number, [number, number]>(); asgStarted = new Set<number>();
  // Cold start: own answers per class / school (left out of their numbers), and the inputs of the shrunk features at the last call.
  otC = new OwnTally(); otS = new OwnTally();
  private cc: ClassCount = { n: 0, r: 0, rat: 0, users: 0 };
  private cfC: ClassFeat = { acc: 0, n: 0, tAcc: 0, tN: 0, sAcc: 0, sN: 0, rating: 0, users: 0 };
  private cfS: ClassFeat = { acc: 0, n: 0, tAcc: 0, tN: 0, sAcc: 0, sN: 0, rating: 0, users: 0 };
  shrinkIn = new Float32Array(6);
  constructor(private c: Ctx, private own: Own | null) {}
  private cAt(ix: ClassIndex | null, ot: OwnTally, out: ClassFeat, key: number, seq: number, sk: number, o0: number): ClassFeat {
    if (!ix || key < 0) { out.acc = this.c.g0; out.n = 0; out.tAcc = this.c.g0; out.tN = 0; out.sAcc = this.c.g0; out.sN = 0; out.rating = 0; out.users = 0; return out; }
    ot.flush(o0); return classFeat(ix, ot, key, seq, sk, o0, this.c.g0, this.cc, out);
  }
  /** Class / school numbers for a problem (skill sk, problem set seq) as at order o0 (strictly earlier answers of other students). */
  classOf(cls: number, seq: number, sk: number, o0: number) { return this.cAt(this.c.cls.ix, this.otC, this.cfC, cls, seq, sk, o0); }
  schoolOf(sch: number, sk: number, o0: number) { return this.cAt(this.c.cls.sx, this.otS, this.cfS, sch, -1, sk, o0); }
  /** Writes the cold-start features (ACLS) at out[o + NAX ...]. */
  clsFeatures(sk: number, seq: number, cls: number, sch: number, o0: number, out: Float32Array, o: number) {
    const c = this.classOf(cls, seq, sk, o0); const cA = c.acc; const cN = c.n; const ctA = c.tAcc; const ctN = c.tN; const csA = c.sAcc; const csN = c.sN; const cR = c.rating; const cU = c.users;
    const h = this.schoolOf(sch, sk, o0);
    const a = this.sk.get(sk); const skR = a?.[0] ?? 0; const skN = a?.[1] ?? 0;
    const si = this.shrinkIn; si[0] = this.right; si[1] = this.seen; si[2] = cA; si[3] = skR; si[4] = skN; si[5] = csA;
    const v = [logit(cA), l1p(cN), logit(ctA), l1p(ctN), logit(csA), l1p(csN), cR, l1p(cU), logit(h.acc), l1p(h.n), logit(h.sAcc), l1p(h.sN), shrunk(this.right, this.seen, cA, this.c.cls.k), shrunk(skR, skN, csA, this.c.cls.kSkill)];
    for (let i = 0; i < NAC; i += 1) out[o + NAX + i] = v[i];
  }
  /** Assignment-level cold-start features (ASG3_EXTRA) as at order o0, from the cold-start trees' per-problem P(right). */
  asg3Features(sks: number[], cls: number, sch: number, o0: number, gb3Ps: number[], out: Float32Array, o: number) {
    const st = scoreStats(gb3Ps); const n = sks.length;
    let sa = 0; for (const k of sks) sa += this.classOf(cls, -1, k, o0).sAcc;
    const c = this.classOf(cls, -1, -1, o0); const cA = c.acc; const cN = c.n; const cR = c.rating; const cU = c.users; const h = this.schoolOf(sch, -1, o0);
    const v = [st.mean, st.median, Math.sqrt(st.variance), 100 * cA, l1p(cN), cR, l1p(cU), 100 * h.acc, l1p(h.n), 100 * sigmoid(shrunk(this.right, this.seen, cA, this.c.cls.k)), (100 * sa) / n];
    for (let i = 0; i < ASG3_EXTRA.length; i += 1) out[o + i] = v[i];
  }
  ease(q: number) { return easinessOf(this.c.ez, q, this.own?.ez); }
  ratingLogit(b: number, sk: number, seq: number) { return this.c.ez.c + b + this.thA + (this.thSet.get(seq)?.[0] ?? 0) + (this.thS.get(sk)?.[0] ?? 0); }
  /** Writes the improvement features (AEXT) at out[o + NAF ...]. */
  extFeatures(q: number, sk: number, seq: number, out: Float32Array, o: number) {
    const g0 = this.c.g0; const b = this.ease(q); const a = this.sk.get(sk); const sh = this.skHint.get(sk);
    const dv = (k: number, w: number, d: number) => (w > 0 ? this.hH[k] / w : d);
    const v = [
      b, this.thA, this.thSet.get(seq)?.[0] ?? 0, this.thS.get(sk)?.[0] ?? 0, this.ratingLogit(b, sk, seq),
      (this.ewF[0] + g0) / (this.ewF[1] + 1), (this.ewS[0] + g0) / (this.ewS[1] + 1), this.ewR[0] / (this.ewR[1] + 1),
      l1p((a?.[1] ?? 0) - (a?.[0] ?? 0)), dv(0, this.hW[0], -1), dv(1, this.hW[0], -1), dv(2, this.hW[1], -1), dv(3, this.hW[2], -1), dv(4, this.hW[3], -1), dv(5, this.hW[4], -1),
      sh ? (sh[0] + 0.5) / (sh[1] + 2) : -1, l1p(this.asgStarted.size), this.asgStarted.size ? this.seen / this.asgStarted.size : 0,
    ];
    for (let i = 0; i < NAE; i += 1) out[o + NAF + i] = v[i];
  }
  /** Assignment-level features (ASG_FEATS) as at the assignment's start; items given by problem, skill and problem set. */
  asgFeatures(qs: number[], sks: number[], seqs: number[], gb2Ps: number[], blPs: number[], out: Float32Array) {
    const g0 = this.c.g0; const n = qs.length; const st = scoreStats(gb2Ps);
    const bs = qs.map((q) => this.ease(q)); const bm = bs.reduce((a, c) => a + c, 0) / n; const bsd = Math.sqrt(bs.reduce((a, c) => a + (c - bm) ** 2, 0) / n);
    const skills = new Set(sks); let pr = 0; for (const k of skills) if (this.sk.has(k)) pr += 1;
    const dv = (k: number, w: number) => (w > 0 ? this.hH[k] / w : -1);
    const v = [
      st.mean, st.median, Math.sqrt(st.variance), (100 * blPs.reduce((a, c) => a + c, 0)) / n, 100 * this.run(),
      (100 * (this.ewF[0] + g0)) / (this.ewF[1] + 1), (100 * (this.ewS[0] + g0)) / (this.ewS[1] + 1), this.thA, this.thSet.get(seqs[0])?.[0] ?? 0,
      sks.reduce((a, k) => a + (this.thS.get(k)?.[0] ?? 0), 0) / n, this.ewR[0] / (this.ewR[1] + 1), dv(0, this.hW[0]), dv(2, this.hW[1]), dv(4, this.hW[3]), dv(5, this.hW[4]), dv(3, this.hW[2]),
      l1p(this.asgStarted.size), this.asgStarted.size ? this.seen / this.asgStarted.size : 0, bm, bsd, qs.reduce((a, q) => a + this.qAcc(q)[0], 0) / n, pr / skills.size, l1p(this.seen), lenBucketA(n),
    ];
    for (let i = 0; i < NAS; i += 1) out[i] = v[i];
  }
  /** Moves the improvement state after an answer (call before update(), which moves the counts). */
  extUpdate(q: number, sk: number, seq: number, asg: number, y: number, r: Rich) {
    const b = this.ease(q); const e = y - 1 / (1 + Math.exp(-this.ratingLogit(b, sk, seq)));
    this.thA += kOf(RATING_K.overall, this.seen) * e;
    const s1 = this.thSet.get(seq) ?? [0, 0]; s1[0] += kOf(RATING_K.topic, s1[1]) * e; s1[1] += 1; this.thSet.set(seq, s1);
    const s2 = this.thS.get(sk) ?? [0, 0]; s2[0] += kOf(RATING_K.skill, s2[1]) * e; s2[1] += 1; this.thS.set(sk, s2);
    this.ewF = [this.ewF[0] * ADF_FAST + y, this.ewF[1] * ADF_FAST + 1]; this.ewS = [this.ewS[0] * ADF_SLOW + y, this.ewS[1] * ADF_SLOW + 1];
    this.ewR = [this.ewR[0] * ADF_RES + (y - 1 / (1 + Math.exp(-(this.c.ez.c + b)))), this.ewR[1] * ADF_RES + 1];
    const f = ADF_H; for (let k = 0; k < 6; k += 1) this.hH[k] *= f; for (let k = 0; k < 5; k += 1) this.hW[k] *= f;
    if (Number.isFinite(r.hints)) { this.hH[0] += r.hints; this.hH[1] += r.hints > 0 ? 1 : 0; this.hW[0] += 1; const h = this.skHint.get(sk) ?? [0, 0]; h[0] += r.hints > 0 ? 1 : 0; h[1] += 1; this.skHint.set(sk, h); }
    if (Number.isFinite(r.first)) { this.hH[2] += r.first === 1 ? 1 : 0; this.hW[1] += 1; }
    if (Number.isFinite(r.bottom)) { this.hH[3] += r.bottom > 0 ? 1 : 0; this.hW[2] += 1; }
    if (Number.isFinite(r.attempts)) { this.hH[4] += l1p(r.attempts); this.hW[3] += 1; }
    if (Number.isFinite(r.ms)) { this.hH[5] += Math.log1p(Math.max(0, Math.min(3.6e6, r.ms)) / 1000); this.hW[4] += 1; }
    this.asgStarted.add(asg);
  }
  t() { return this.idx * MINUTE; }
  kt(sk: number): [number, number] {
    const prm = this.c.paramsOf(sk); const st = this.kStates.get(sk); let pL = prm.L0;
    if (st) { const d = (this.t() - st.last) / DAY_MS; pL = d > 0 ? Math.min(1, Math.max(0, prm.L0 + (st.p - prm.L0) * Math.pow(2, -d / st.h))) : st.p; }
    return [pL, pL * (1 - prm.S) + (1 - pL) * Math.min(prm.G, 1 - prm.S)];
  }
  qAcc(q: number): [number, number] {
    let r = this.c.qRight.get(q) ?? 0; let n = this.c.qTotal.get(q) ?? 0;
    const o = this.own?.q.get(q); if (o) { r -= o[0]; n -= o[1]; }
    return [(r + 5 * this.c.g0) / (n + 5), n];
  }
  seqAcc(s: number): number {
    let r = this.c.seqRight.get(s) ?? 0; let n = this.c.seqTotal.get(s) ?? 0;
    const o = this.own?.seq.get(s); if (o) { r -= o[0]; n -= o[1]; }
    return (r + 5 * this.c.g0) / (n + 5);
  }
  run() { return this.seen ? (this.right + 2 * this.c.g0) / (this.seen + 2) : this.c.g0; }
  features(q: number, sk: number, seq: number, out: Float32Array, o: number) {
    const g0 = this.c.g0; const [pL, pc] = this.kt(sk); const [qa, qn] = this.qAcc(q);
    const sm = (a: [number, number] | undefined) => (a ? (a[0] + 2 * g0) / (a[1] + 2) : g0);
    const recent = (k: number) => { const m = Math.min(k, this.ringN); let r = 0; for (let i = 1; i <= m; i += 1) r += this.ring[(this.ringN - i) & 31]; return (r + g0) / (m + 1); };
    const a = this.sk.get(sk); const b = this.seqS.get(seq); const sq = this.seenQ.get(q);
    const v = [logit(pc), logit(pL), logit(qa), l1p(qn), logit(this.run()), l1p(this.seen), logit(sm(a)), l1p(a?.[1] ?? 0),
      recent(5), recent(10), recent(20), Math.max(-20, Math.min(20, this.streak)), sq === undefined ? -1 : sq, logit(this.seqAcc(seq)), l1p(b?.[1] ?? 0), logit(sm(b))];
    for (let i = 0; i < NAF; i += 1) out[o + i] = v[i];
  }
  /** After an answer; cold start: its class and school, its order_id and the student's overall rating after it (rating pass). */
  update(q: number, sk: number, seq: number, y: number, cls = -1, sch = -1, ord = NaN, rat = 0) {
    this.otC.push(cls, ord, y, seq, sk, rat); this.otS.push(sch, ord, y, -1, sk, rat);
    kernelStep(this.kStates, sk, this.c.paramsOf(sk), this.t(), y);
    this.right += y; this.seen += 1;
    const bump = (m: Map<number, [number, number]>, k: number) => { const a = m.get(k); if (a) { a[0] += y; a[1] += 1; } else m.set(k, [y, 1]); };
    bump(this.sk, sk); bump(this.seqS, seq);
    this.ring[this.ringN & 31] = y; this.ringN += 1;
    this.streak = y ? (this.streak > 0 ? this.streak + 1 : 1) : (this.streak < 0 ? this.streak - 1 : -1);
    this.seenQ.set(q, y); this.idx += 1;
  }
}

// ------------------------------------------------------------------------------------------------ main

const A_MODELS = ['ktFit', 'ktFitDiff', 'gbdt', 'gbdtMedian', 'gbdt2', 'gbdt2Median', 'asgDirect', 'asgDirectNoKind', 'gbdt3', 'gbdt3Median', 'asgDirect3', 'asgDirectNoKind3', 'runningAccuracy', 'questionAccuracy'] as const;
/** Student history groups (answers before the assignment / answer) for the cold-start rows. */
const A_HIST: [number, number, string][] = [[0, 19, '0-19'], [20, 99, '20-99'], [100, 1e9, '100+']];
/** P(right) from several boosted-tree models: sigmoid of their mean margin. */
const avgProb = (ms: Gbdt[], x: Float32Array, o: number) => { let z = 0; for (const m of ms) { let s2 = m.base; for (let t = 0; t < m.feat.length; t += 1) { const f = m.feat[t]; let k = 0; while (f[k] >= 0) k = x[o + f[k]] <= m.thr[t][k] ? m.left[t][k] : m.right[t][k]; s2 += m.value[t][k]; } z += s2; } return 1 / (1 + Math.exp(-z / ms.length)); };
const A_LABELS: Record<string, string> = {
  ktFit: 'KT fitted per skill (no forgetting)',
  ktFitDiff: 'KT fitted + difficulty (blend refitted here)',
  gbdt: 'Boosted trees (16 generic features)',
  gbdtMedian: 'Boosted trees, median score',
  gbdt2: 'Improved: boosted trees (ratings, hints, tuned; 5-fold average)',
  gbdt2Median: 'Improved: boosted trees, median score',
  asgDirect: 'Improved: direct assignment-score model (fitted on 10+ assignments, told the length bucket, like the old residual range)',
  asgDirectNoKind: 'Improved: direct assignment-score model, strictly frozen (fitted on all assignments, not told the length)',
  gbdt3: 'Cold start: boosted trees (+ class and school features; 5-fold average)',
  gbdt3Median: 'Cold start: boosted trees, median score',
  asgDirect3: 'Cold start: direct assignment-score model (10+ assignments, told the length bucket)',
  asgDirectNoKind3: 'Cold start: direct assignment-score model, strictly frozen',
  runningAccuracy: 'Baseline: student running accuracy',
  questionAccuracy: 'Baseline: problem accuracy (train students)',
};

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const t0 = Date.now();
  const log = (m: string) => console.error(`[assistSim ${((Date.now() - t0) / 1000).toFixed(0)}s] ${m}`);

  // Read: first attempts, one row per order_id.
  const ord: number[] = []; const U: number[] = []; const ASG: number[] = []; const Q: number[] = []; const Y: number[] = []; const SK: number[] = []; const SEQ: number[] = [];
  // Richer columns (improvement features), NaN where the file has none; problem ids mapped to dense indices.
  const HC: number[] = []; const AC: number[] = []; const MSR: number[] = []; const FA: number[] = []; const BH: number[] = [];
  const CLS: number[] = []; const SCH: number[] = []; // cold start: student_class_id and school_id (-1 when missing)
  const qDense = new Map<number, number>(); const dq = (q: number) => { let d = qDense.get(q); if (d === undefined) { d = qDense.size; qDense.set(q, d); } return d; };
  const richCols = new Set<string>();
  const seenOrder = new Set<number>(); let dup = 0; let notOriginal = 0; let bad = 0;
  const num = (v: string | undefined) => { if (v === undefined) return NaN; const t = v.trim(); return t === '' || t.toLowerCase() === 'na' || t.toLowerCase() === 'nan' ? NaN : Number(t); };
  const rows = await eachRecord(o.data, (f, c) => {
    for (const k of ['order_id', 'assignment_id', 'user_id', 'problem_id', 'original', 'correct']) if (!(k in c)) throw new Error(`column ${k} missing`);
    if (num(f[c.original]) !== 1) { notOriginal += 1; return; }
    const od = num(f[c.order_id]); const u = num(f[c.user_id]); const a = num(f[c.assignment_id]); const q = num(f[c.problem_id]);
    if (![od, u, a, q].every(Number.isFinite)) { bad += 1; return; }
    if (seenOrder.has(od)) { dup += 1; return; }
    seenOrder.add(od);
    const sk = 'skill_id' in c ? num(f[c.skill_id]) : NaN;
    const seq = 'sequence_id' in c ? num(f[c.sequence_id]) : NaN;
    ord.push(od); U.push(u); ASG.push(a); Q.push(dq(q)); Y.push(num(f[c.correct]) === 1 ? 1 : 0);
    const col = (k: string) => { if (!(k in c)) return NaN; const v = num(f[c[k]]); if (Number.isFinite(v)) richCols.add(k); return v; };
    HC.push(col('hint_count')); AC.push(col('attempt_count')); MSR.push(col('ms_first_response')); FA.push(col('first_action')); BH.push(col('bottom_hint'));
    SK.push(Number.isFinite(sk) ? sk : -1); SEQ.push(Number.isFinite(seq) ? seq : -a - 1);
    const cl = 'student_class_id' in c ? num(f[c.student_class_id]) : NaN; const sc = 'school_id' in c ? num(f[c.school_id]) : NaN;
    CLS.push(Number.isFinite(cl) && cl >= 0 ? cl : -1); SCH.push(Number.isFinite(sc) && sc >= 0 ? sc : -1);
  });
  seenOrder.clear();
  const N = ord.length;
  log(`rows read ${rows}; first-attempt rows kept ${N} (dropped: ${notOriginal} not original, ${dup} repeated order_id (one row per skill), ${bad} without ids)`);
  if (N < 1000) throw new Error(`too few rows (${N})`);

  // Students, rows in order_id order; split by student.
  const byU = new Map<number, number[]>();
  for (let i = 0; i < N; i += 1) { const l = byU.get(U[i]); if (l) l.push(i); else byU.set(U[i], [i]); }
  for (const l of byU.values()) l.sort((a, b) => ord[a] - ord[b]);
  const cut = Math.floor(o.testShare * 2 ** 32);
  const isTest = (u: number) => hash32(u, o.seed) < cut;
  const trainU = [...byU.keys()].filter((u) => !isTest(u)).sort((a, b) => hash32(a, o.seed + 2) - hash32(b, o.seed + 2));
  const testU = [...byU.keys()].filter(isTest);
  const qRight = new Map<number, number>(); const qTotal = new Map<number, number>(); const seqRight = new Map<number, number>(); const seqTotal = new Map<number, number>();
  let tr = 0; let tn = 0;
  for (const u of trainU) for (const i of byU.get(u)!) {
    qRight.set(Q[i], (qRight.get(Q[i]) ?? 0) + Y[i]); qTotal.set(Q[i], (qTotal.get(Q[i]) ?? 0) + 1);
    seqRight.set(SEQ[i], (seqRight.get(SEQ[i]) ?? 0) + Y[i]); seqTotal.set(SEQ[i], (seqTotal.get(SEQ[i]) ?? 0) + 1);
    tr += Y[i]; tn += 1;
  }
  const g0 = tr / tn;
  log(`students ${byU.size}: ${trainU.length} training, ${testU.length} test; training answers ${tn}, share right ${g0.toFixed(3)}`);

  // KT fit per skill (whole student sequences, capped), engine arithmetic, pseudo-time one minute per answer.
  const tFit = Date.now();
  const CAP = 60_000; const MIN_ANSWERS = 500;
  const bT = new Map<number, number[]>(); const bF = new Map<number, number[]>(); const allCount = new Map<number, number>();
  for (const u of trainU) {
    const firstSeen = new Set<number>(); const take = new Map<number, boolean>();
    byU.get(u)!.forEach((i, k) => {
      const s = SK[i]; allCount.set(s, (allCount.get(s) ?? 0) + 1);
      let first = false;
      if (!firstSeen.has(s)) { firstSeen.add(s); first = true; take.set(s, (bT.get(s)?.length ?? 0) < CAP); }
      if (!take.get(s)) return;
      if (!bT.has(s)) { bT.set(s, []); bF.set(s, []); }
      bT.get(s)!.push(k * MINUTE); bF.get(s)!.push(Y[i] | (first ? 2 : 0));
    });
  }
  const skills = [...bT.keys()].sort((a, b) => a - b);
  const buckets = new Map<number, Bucket>(skills.map((s) => [s, { t: Float64Array.from(bT.get(s)!), f: Uint8Array.from(bF.get(s)!), n: bT.get(s)!.length }]));
  bT.clear(); bF.clear();
  const poolN = new Map(skills.map((s) => { const b = buckets.get(s)!; let m = Math.min(b.n, 2000); while (m < b.n && !(b.f[m] & 2)) m += 1; return [s, m]; }));
  const poolRows = [...poolN.values()].reduce((a, b) => a + b, 0);
  const g = gridFit((p: Fit) => { let s2 = 0; for (const s of skills) s2 += bucketLogLik(buckets.get(s)!, poolN.get(s)!, p, H_FIXED); return s2; }, [], 4);
  const globalFit = g.fit;
  const perSkill = new Map<number, Fit>(); let fitted = 0;
  for (const s of skills) {
    const b = buckets.get(s)!;
    if ((allCount.get(s) ?? 0) < MIN_ANSWERS) continue;
    perSkill.set(s, gridFit((p: Fit) => bucketLogLik(b, b.n, p, H_FIXED), [globalFit], 3).fit); fitted += 1;
  }
  buckets.clear();
  const paramsOf = (s: number): Prm => ({ ...(perSkill.get(s) ?? globalFit), H: H_FIXED });
  // Ability-adjusted problem easiness (improvement features), training students only.
  const groupOf = new Map(trainU.map((u, k) => [u, k]));
  const ez = fitEasiness(qDense.size, trainU.map((u) => byU.get(u)!), Q, Y, g0);
  const richOf = (i: number): Rich => ({ hints: HC[i], attempts: AC[i], ms: MSR[i], first: FA[i], bottom: BH[i] });
  log(`KT fit: global ${JSON.stringify(globalFit)} (pooled log-loss ${(-g.ll / poolRows).toFixed(4)}), ${fitted} of ${skills.length} skills fitted (${((Date.now() - tFit) / 1000).toFixed(0)}s)`);

  // Training rows: features from earlier answers only, problem and problem-set accuracy leave the student out.
  const ctx: Ctx = { paramsOf, qRight, qTotal, seqRight, seqTotal, g0, ez, cls: { ix: null, sx: null, k: 10, kSkill: 10 } };
  // Cold start (eediClass.ts): an overall rating per student over every student's answers in order_id order (training students
  // with their own answers left out of the problem easiness), then class and school indexes over every answer (order_id = time).
  const tCls = Date.now();
  const RAT = new Float32Array(N);
  const clsInfo = ((): Record<string, unknown> => {
    const evC = { key: new Int32Array(N), t: new Float64Array(N), y: new Uint8Array(N), user: new Int32Array(N), topic: new Int32Array(N), skill: new Int32Array(N), ratDelta: new Float32Array(N), first: new Uint8Array(N) };
    const evS = { key: new Int32Array(N), ratDelta: new Float32Array(N), first: new Uint8Array(N) };
    let e = 0;
    for (const [u, rs] of byU) {
      const gi = groupOf.get(u); const oe = gi !== undefined ? ownEasinessSums(ez, gi, rs, Q, Y) : null;
      let th = 0; let n = 0; const lastC = new Map<number, number>(); const lastS = new Map<number, number>();
      for (const i of rs) {
        th += kOf(RATING_K.overall, n) * (Y[i] - sigmoid(ez.c + easinessOf(ez, Q[i], oe) + th)); n += 1; RAT[i] = th;
        const pc = CLS[i] >= 0 ? lastC.get(CLS[i]) : undefined; if (CLS[i] >= 0) lastC.set(CLS[i], th);
        const ps = SCH[i] >= 0 ? lastS.get(SCH[i]) : undefined; if (SCH[i] >= 0) lastS.set(SCH[i], th);
        evC.key[e] = CLS[i]; evC.t[e] = ord[i]; evC.y[e] = Y[i]; evC.user[e] = u; evC.topic[e] = SEQ[i]; evC.skill[e] = SK[i]; evC.ratDelta[e] = th - (pc ?? 0); evC.first[e] = CLS[i] >= 0 && pc === undefined ? 1 : 0;
        evS.key[e] = SCH[i]; evS.ratDelta[e] = th - (ps ?? 0); evS.first[e] = SCH[i] >= 0 && ps === undefined ? 1 : 0; e += 1;
      }
    }
    const C: ClassEvents = { n: e, ...evC }; const S: ClassEvents = { ...C, key: evS.key, topic: new Int32Array(e).fill(-1), ratDelta: evS.ratDelta, first: evS.first };
    const has = (k: Int32Array) => { let m = 0; for (let i = 0; i < e; i += 1) if (k[i] >= 0) m += 1; return m; };
    const nC = has(evC.key); const nS = has(evS.key);
    const out: Record<string, unknown> = { answers: e, answersWithClass: nC, answersWithSchool: nS };
    if (nC) { const ix = new ClassIndex(C); ctx.cls.ix = ix; out.classes = ix.classes; out.classLeakCheck = checkClassIndex(ix, C, 2000, o.seed + 77); }
    if (nS) { const sx = new ClassIndex(S); ctx.cls.sx = sx; out.schools = sx.classes; out.schoolLeakCheck = checkClassIndex(sx, S, 2000, o.seed + 78); }
    out.used = Boolean(nC || nS); out.seconds = Math.round((Date.now() - tCls) / 1000);
    return out;
  })();
  log(`cold start: ${JSON.stringify(clsInfo)}`);
  const isValid = (u: number) => hash32(u, o.seed + 5) < Math.floor(0.1 * 2 ** 32);
  // Range-fit students: kept out of the blend and the boosted trees, so their assignments are out of sample (as test students).
  const isRange = (u: number) => hash32(u, o.seed + 21) < Math.floor(RANGE_SHARE * 2 ** 32);
  const fitU = trainU.filter((u) => !isValid(u) && !isRange(u)); const valU = trainU.filter((u) => isValid(u) && !isRange(u)); const rangeU = trainU.filter(isRange);
  const ownOf = (rs: number[]): Own => {
    const own: Own = { q: new Map(), seq: new Map() };
    for (const i of rs) { const a = own.q.get(Q[i]); if (a) { a[0] += Y[i]; a[1] += 1; } else own.q.set(Q[i], [Y[i], 1]); const b = own.seq.get(SEQ[i]); if (b) { b[0] += Y[i]; b[1] += 1; } else own.seq.set(SEQ[i], [Y[i], 1]); }
    const gi = rs.length ? groupOf.get(U[rs[0]]) : undefined;
    if (gi !== undefined) own.ez = ownEasinessSums(ez, gi, rs, Q, Y);
    return own;
  };
  const collect = (us: number[]) => {
    let n = 0; for (const u of us) n += byU.get(u)!.length;
    const X = new Float32Array(n * NAW); const y = new Float32Array(n); const b1 = new Float32Array(n); const b2 = new Float32Array(n); const b3 = new Float32Array(n); const yb = new Uint8Array(n); const sh = new Float32Array(n * 6);
    let m = 0;
    for (const u of us) {
      const rs = byU.get(u)!;
      const st = new AState(ctx, ownOf(rs));
      for (const i of rs) {
        st.features(Q[i], SK[i], SEQ[i], X, m * NAW); st.extFeatures(Q[i], SK[i], SEQ[i], X, m * NAW); st.clsFeatures(SK[i], SEQ[i], CLS[i], SCH[i], ord[i], X, m * NAW); sh.set(st.shrinkIn, m * 6);
        y[m] = Y[i]; yb[m] = Y[i];
        b1[m] = X[m * NAW]; b3[m] = X[m * NAW + 4];
        // Blend input: problem accuracy leave-one-out of this answer only (as in eediSim.ts's blend fit).
        const nq = qTotal.get(Q[i]) ?? 0; b2[m] = logit((((qRight.get(Q[i]) ?? 0) - Y[i]) + 5 * g0) / (nq - 1 + 5));
        m += 1; st.extUpdate(Q[i], SK[i], SEQ[i], ASG[i], Y[i], richOf(i)); st.update(Q[i], SK[i], SEQ[i], Y[i], CLS[i], SCH[i], ord[i], RAT[i]);
      }
    }
    return { X, y, n: m, b1, b2, b3, yb, sh };
  };
  // Cold start: k of the two shrunk features by log-loss on the answer-model training rows; rewrites those columns.
  const fitK = (d: { sh: Float32Array; n: number; y: Float32Array; X: Float32Array }) => {
    const col = (a: number) => { const v = new Float32Array(d.n); for (let i = 0; i < d.n; i += 1) v[i] = d.sh[i * 6 + a]; return v; };
    return { all: fitShrinkK(col(0), col(1), col(2), d.y, d.n), skill: fitShrinkK(col(3), col(4), col(5), d.y, d.n) };
  };
  const patchK = (d: { sh: Float32Array; n: number; X: Float32Array }) => { for (let i = 0; i < d.n; i += 1) { const b = i * 6; d.X[i * NAW + NAX + 12] = shrunk(d.sh[b], d.sh[b + 1], d.sh[b + 2], ctx.cls.k); d.X[i * NAW + NAX + 13] = shrunk(d.sh[b + 3], d.sh[b + 4], d.sh[b + 5], ctx.cls.kSkill); } };
  const tTr = Date.now();
  const F = collect(fitU); const V = collect(valU);
  const kFit = fitK(F); ctx.cls.k = kFit.all.k; ctx.cls.kSkill = kFit.skill.k; patchK(F); patchK(V);
  log(`cold start: shrink k = ${ctx.cls.k} (overall), ${ctx.cls.kSkill} (skill)`);
  const lr = logisticIrls([F.b1, F.b2, F.b3], F.yb, F.n);
  const [w0, w1, w2, w3] = lr.w;
  const blend = (pKt: number, qa: number, run: number) => sigmoid(w0 + w1 * logit(pKt) + w2 * logit(qa) + w3 * logit(run));
  log(`blend on ${F.n} training answers: w = ${lr.w.map((v) => v.toFixed(3)).join(', ')}`);
  const gbOpts = { loss: { kind: 'logloss' as const }, rounds: o.gbdtRounds, learningRate: 0.1, maxDepth: 6, minLeaf: 100, lambda: 1, maxBins: 64, bagging: 0.8, patience: 20, seed: o.seed + 7, stride: NAW };
  const gb = fitGbdt(F.X, F.y, F.n, NAF, { X: V.X, y: V.y, n: V.n }, gbOpts, log);
  log(`boosted trees ${gb.bestRound} trees (${gb.seconds}s); training ${((Date.now() - tTr) / 1000).toFixed(0)}s`);

  // Assignments with minLen or more problems, each predicted from the state frozen at its first answer (later answers in other
  // assignments are not used), then every answer in order (onAnswer: before the update). own: leave the student out of problem
  // and problem-set accuracy (training students).
  // gb2s: improved trees (cross-fitted fold models); when given, their per-problem P(right) (the average logit over the models)
  // and the assignment features (ASG_FEATS) come with each assignment.
  // gb3s: cold-start trees (class features); when given, their per-problem P(right) and the assignment features with the class
  // extras (ASG3_FEATS) come too.
  type AsgProbs = { gb: number[]; kt: number[]; bl: number[]; q: number[]; gb2: number[]; gb3: number[]; feats: Float32Array | null; feats3: Float32Array | null; run: number; hist: number };
  const scan = (us: number[], minLen: number, own: boolean, onAsg: (items: number[], p: AsgProbs) => void, onAnswer?: (st: AState, i: number, x: Float32Array) => void, gb2s: Gbdt[] = [], gb3s: Gbdt[] = []) => {
    let all = 0;
    let abuf = new Float32Array(64 * NAW); const xb = new Float32Array(NAW);
    for (const u of us) {
      const rs = byU.get(u)!;
      const byA = new Map<number, number[]>(); for (const i of rs) { const l = byA.get(ASG[i]); if (l) l.push(i); else byA.set(ASG[i], [i]); }
      all += byA.size;
      const st = new AState(ctx, own ? ownOf(rs) : null); const started = new Set<number>();
      for (const i of rs) {
        const a = ASG[i];
        if (!started.has(a)) {
          started.add(a);
          const items = byA.get(a)!;
          if (items.length >= minLen) {
            if (items.length * NAW > abuf.length) abuf = new Float32Array(items.length * NAW);
            const p: AsgProbs = { gb: [], kt: [], bl: [], q: [], gb2: [], gb3: [], feats: null, feats3: null, run: st.run(), hist: st.seen };
            const o0 = ord[items[0]];
            items.forEach((j, k) => {
              st.features(Q[j], SK[j], SEQ[j], abuf, k * NAW); st.extFeatures(Q[j], SK[j], SEQ[j], abuf, k * NAW); st.clsFeatures(SK[j], SEQ[j], CLS[items[0]], SCH[items[0]], o0, abuf, k * NAW);
              p.gb.push(gbdtProb(gb, abuf, k * NAW));
              if (gb2s.length) p.gb2.push(avgProb(gb2s, abuf, k * NAW));
              if (gb3s.length) p.gb3.push(avgProb(gb3s, abuf, k * NAW));
              const pk = st.kt(SK[j])[1]; const qa = st.qAcc(Q[j])[0];
              p.kt.push(pk); p.q.push(qa); p.bl.push(blend(pk, qa, p.run));
            });
            if (gb2s.length) { p.feats = new Float32Array(NAS); st.asgFeatures(items.map((j) => Q[j]), items.map((j) => SK[j]), items.map((j) => SEQ[j]), p.gb2, p.bl, p.feats); }
            if (gb3s.length && p.feats) { p.feats3 = new Float32Array(NAS3); p.feats3.set(p.feats); st.asg3Features(items.map((j) => SK[j]), CLS[items[0]], SCH[items[0]], o0, p.gb3, p.feats3, NAS); }
            onAsg(items, p);
          }
        }
        if (onAnswer) { st.features(Q[i], SK[i], SEQ[i], xb, 0); st.extFeatures(Q[i], SK[i], SEQ[i], xb, 0); st.clsFeatures(SK[i], SEQ[i], CLS[i], SCH[i], ord[i], xb, 0); onAnswer(st, i, xb); }
        st.extUpdate(Q[i], SK[i], SEQ[i], ASG[i], Y[i], richOf(i));
        st.update(Q[i], SK[i], SEQ[i], Y[i], CLS[i], SCH[i], ord[i], RAT[i]);
      }
    }
    return all;
  };
  const rightOf = (items: number[]) => items.reduce((s2, j) => s2 + Y[j], 0);

  // Range fits on the range students (see eediRange.ts).
  const tRange = Date.now();
  const store = new AssessStore(['gb', 'blend']);
  scan(rangeU, RANGE_MIN, true, (items, p) => store.add(p.hist, rightOf(items), { gb: p.gb, blend: p.bl }, items.length));
  const allIdx = store.len.map((_, i) => i);
  const sigma = { gb: fitSigmaTable(store, 'gb', 'assignment', allIdx, 50), blend: fitSigmaTable(store, 'blend', 'assignment', allIdx, 50) };
  const res = store.len.map((n, i) => ({ n, r: (100 * store.right[i]) / n - storedMedian(store, 'gb', i) }));
  const RB: [number, number, string][] = [[o.minProblems, 2 * o.minProblems - 1, `${o.minProblems}-${2 * o.minProblems - 1}`], [2 * o.minProblems, 1e9, `${2 * o.minProblems}+`]];
  const residual = RB.map(([lo, hi, label]) => {
    const r = residualQuantiles(res.filter((x) => x.n >= lo && x.n <= hi).map((x) => x.r));
    return r.count >= 50 ? { label, min: lo, max: hi, ...r, fallback: false } : { label, min: lo, max: hi, ...residualQuantiles(res.map((x) => x.r)), bucketCount: r.count, fallback: true };
  });
  log(`range fit on ${rangeU.length} range students, ${store.size} assignments with ${RANGE_MIN}+ problems: sigma gb ${sigma.gb.buckets.map((b) => b.sigma).join('/')} (pooled ${sigma.gb.pooled.sigma}), blend ${sigma.blend.buckets.map((b) => b.sigma).join('/')} by history ${HIST_EDGES.join('/')}; residual ${residual.map((r) => `${r.label} [${r.lo.toFixed(1)}, ${r.hi.toFixed(1)}]`).join(', ')} (${((Date.now() - tRange) / 1000).toFixed(0)}s)`);

  // Improvements (report section "Improvements"): the improved trees on the improvement features (a small settings search on the
  // answer-model students), cross-fitted on 5 folds of all training students so that every training assignment gets inputs from
  // trees that never saw its student; a direct assignment-score model (median, and 10th/90th percentile with a conformal step
  // by length bucket) fitted on those training assignments with 10+ problems; and a second range from residual quantiles by
  // predicted-score bucket. Test students get the average of the 5 fold models.
  const tImp = Date.now();
  const tBase = { loss: { kind: 'logloss' as const }, rounds: 400, maxBins: 64, patience: 20, seed: o.seed + 31, maxSeconds: 30 };
  const tuneOldA = tuneGbdt(F, V, NAF, NAW, [A_TUNE[0]], tBase, `old ${NAF} features`, log);
  const tuneNewA = tuneGbdt(F, V, NAX, NAW, A_TUNE, tBase, `with the ${NAE} improvement features`, log);
  const bestA = [...tuneNewA].sort((a, b) => a.validLoss - b.validLoss)[0];
  const gb2Opts = { loss: { kind: 'logloss' as const }, rounds: 400, learningRate: bestA.learningRate, maxDepth: bestA.maxDepth, minLeaf: bestA.minLeaf, lambda: bestA.lambda, maxBins: 64, bagging: bestA.bagging, patience: 20, seed: o.seed + 17, maxSeconds: 40, stride: NAW };
  const foldOf = (u: number) => hash32(u, o.seed + 33) % CROSS_FOLDS;
  const folds: Gbdt[] = []; const folds3: Gbdt[] = []; const corr3: Gbdt[] = [];
  const AX: number[] = []; const AY: number[] = []; const AU: number[] = []; const AG: number[] = [];
  const AX3: number[] = []; const BX3: number[] = []; // cold start: the same assignments with the class extras
  // Every training assignment, any length (for the strictly frozen model, which does not know the assignment will be long).
  const BX: number[] = []; const BY: number[] = []; const BU: number[] = [];
  for (let k = 0; k < CROSS_FOLDS; k += 1) {
    const inK = trainU.filter((u) => foldOf(u) === k); const rest = trainU.filter((u) => foldOf(u) !== k);
    const Fk = collect(rest.filter((u) => !isValid(u))); const Vk = collect(rest.filter(isValid));
    const mk = fitGbdt(Fk.X, Fk.y, Fk.n, NAX, { X: Vk.X, y: Vk.y, n: Vk.n }, { ...gb2Opts, seed: o.seed + 17 + k }, () => {});
    folds.push(mk);
    // Cold-start trees on the same fold: correction trees on all features (class and school included) from mk's scores, stacked on
    // mk (at most 150 trees, time cap 30 s each), so a change against mk comes from the class features.
    const mg = (X: Float32Array, n: number) => { const z = new Float64Array(n); for (let i = 0; i < n; i += 1) z[i] = gbdtRaw(mk, X, i * NAW); return z; };
    const mk3c = fitGbdt(Fk.X, Fk.y, Fk.n, NAW, { X: Vk.X, y: Vk.y, n: Vk.n }, { ...gb2Opts, rounds: 150, seed: o.seed + 57 + k, maxSeconds: 30, init: { train: mg(Fk.X, Fk.n), valid: mg(Vk.X, Vk.n) } }, () => {});
    folds3.push(stackGbdt(mk, mk3c)); corr3.push(mk3c);
    scan(inK, 1, true, (items, p) => {
      const y = (100 * rightOf(items)) / items.length;
      for (const f of STRICT_IDX) BX.push(p.feats![f]); BY.push(y); BU.push(U[items[0]]);
      for (const f of STRICT3_IDX) BX3.push(p.feats3![f]);
      if (items.length < RANGE_MIN) return;
      for (let f = 0; f < NAS; f += 1) AX.push(p.feats![f]); AY.push(y); AU.push(U[items[0]]); AG.push(lenBucketA(items.length));
      for (let f = 0; f < NAS3; f += 1) AX3.push(p.feats3![f]);
    }, undefined, [mk], [folds3[k]]);
  }
  const pa = Uint8Array.from(AU, (u) => { const h = hash32(u, o.seed + 9) / 2 ** 32; return h < 0.7 ? 0 : h < 0.8 ? 1 : 2; });
  const AXf = Float32Array.from(AX);
  const dm: DirectModel = fitDirect(AXf, Float32Array.from(AY), AY.length, NAS, pa, Int32Array.from(AG), ASG_FEATS, { seed: o.seed + 40, maxDepth: 3, minLeaf: 30, learningRate: 0.05, minGroup: 100 }, log);
  // Strictly frozen version: a skill builder's length is known only at its end (it stops at mastery), and a model fitted on long
  // assignments learns that they belong to students who struggled. This one is fitted on every training assignment (any length)
  // and is not told the length; its conformal step is pooled.
  const NK = STRICT_IDX.length; const strictX = (x: Float32Array) => Float32Array.from(STRICT_IDX, (f) => x[f]);
  const paB = Uint8Array.from(BU, (u) => { const h = hash32(u, o.seed + 9) / 2 ** 32; return h < 0.7 ? 0 : h < 0.8 ? 1 : 2; });
  const dmK: DirectModel = fitDirect(Float32Array.from(BX), Float32Array.from(BY), BY.length, NK, paB, new Int32Array(BY.length), STRICT_IDX.map((f) => ASG_FEATS[f]), { seed: o.seed + 45, maxDepth: 4, minLeaf: 50, learningRate: 0.05, minGroup: 100 }, log);
  // Cold-start direct models: the same split and settings, with the class extras.
  const AX3f = Float32Array.from(AX3);
  const dm3: DirectModel = fitDirect(AX3f, Float32Array.from(AY), AY.length, NAS3, pa, Int32Array.from(AG), ASG3_FEATS, { seed: o.seed + 60, maxDepth: 3, minLeaf: 30, learningRate: 0.05, minGroup: 100 }, log);
  const NK3 = STRICT3_IDX.length; const strict3X = (x: Float32Array) => Float32Array.from(STRICT3_IDX, (f) => x[f]);
  const dmK3: DirectModel = fitDirect(Float32Array.from(BX3), Float32Array.from(BY), BY.length, NK3, paB, new Int32Array(BY.length), STRICT3_IDX.map((f) => ASG3_FEATS[f]), { seed: o.seed + 65, maxDepth: 4, minLeaf: 50, learningRate: 0.05, minGroup: 100 }, log);
  const PB = [35, 60]; const pBucket = (v: number) => (v < PB[0] ? 0 : v < PB[1] ? 1 : 2);
  const calRes: number[][] = [[], [], []]; const allRes: number[] = [];
  for (let i = 0; i < AY.length; i += 1) { if (pa[i] !== 2) continue; const pt = directPredict(dm, AXf, i * NAS, AG[i]).point; calRes[pBucket(pt)].push(AY[i] - pt); allRes.push(AY[i] - pt); }
  const residB = calRes.map((rs, b) => ({ bucket: b, predicted: b === 0 ? `< ${PB[0]}` : b === 1 ? `${PB[0]}-${PB[1]}` : `${PB[1]}+`, ...(rs.length >= 60 ? { ...residualQuantiles(rs), fallback: false } : { ...residualQuantiles(allRes), bucketCount: rs.length, fallback: true }) }));
  const impSeconds = Math.round((Date.now() - tImp) / 1000);
  log(`improved: best settings ${bestA.name}; ${folds.map((m) => m.bestRound).join('/')} trees in the ${CROSS_FOLDS} fold models; ${AY.length} training assignments with ${RANGE_MIN}+ problems for the direct model; residual by predicted score ${residB.map((r) => `${r.predicted} [${r.lo.toFixed(1)}, ${r.hi.toFixed(1)}]`).join(', ')} (${impSeconds}s)`);

  // Test students: next answer, and assignments with min-problems or more.
  const NEXT_KEYS = A_MODELS.filter((m) => !['gbdtMedian', 'gbdt2Median', 'asgDirect', 'asgDirectNoKind', 'gbdt3Median', 'asgDirect3', 'asgDirectNoKind3'].includes(m));
  const next = Object.fromEntries(NEXT_KEYS.map((m) => [m, new BinMetric()])) as Record<string, BinMetric>;
  // Cold start: next-answer metrics by the student's earlier answers, and each test assignment's history.
  const nextH = A_HIST.map(() => Object.fromEntries(['gbdt2', 'gbdt3', 'runningAccuracy'].map((m) => [m, new BinMetric()])) as Record<string, BinMetric>);
  const histOf: number[] = []; const hIdx = (h: number) => A_HIST.findIndex(([lo, hi]) => h >= lo && h <= hi);
  const rec = new LongRec(); const rrec = new RangeRec(); let noHistory = 0; const runBefore: number[] = [];
  const assignmentsAll = scan(testU, o.minProblems, false, (items, p) => {
    if (!p.hist) noHistory += 1;
    const sG = scoreStats(p.gb); const sG2 = scoreStats(p.gb2);
    const mean = (x: number[]) => (100 * x.reduce((s2, v) => s2 + v, 0)) / x.length;
    const actual = (100 * rightOf(items)) / items.length;
    const d = directPredict(dm, p.feats!, 0, lenBucketA(items.length)); const dK = directPredict(dmK, strictX(p.feats!), 0, 0);
    const d3 = directPredict(dm3, p.feats3!, 0, lenBucketA(items.length)); const dK3 = directPredict(dmK3, strict3X(p.feats3!), 0, 0); const sG3 = scoreStats(p.gb3);
    histOf.push(p.hist);
    const rb = residB[pBucket(d.point)];
    runBefore.push(p.run);
    rec.add(items.length, sG.mad, sG.madFromMedian, actual,
      { ktFit: mean(p.kt), ktFitDiff: mean(p.bl), gbdt: sG.mean, gbdtMedian: sG.median, gbdt2: sG2.mean, gbdt2Median: sG2.median, asgDirect: d.point, asgDirectNoKind: dK.point, gbdt3: sG3.mean, gbdt3Median: sG3.median, asgDirect3: d3.point, asgDirectNoKind3: dK3.point, runningAccuracy: 100 * p.run, questionAccuracy: mean(p.q) },
      { ktFit: range80(p.kt), ktFitDiff: range80(p.bl), gbdt: range80(p.gb), gbdtMedian: range80(p.gb), gbdt2: range80(p.gb2), gbdt2Median: range80(p.gb2), asgDirect: d.range, asgDirectNoKind: dK.range, gbdt3: range80(p.gb3), gbdt3Median: range80(p.gb3), asgDirect3: d3.range, asgDirectNoKind3: dK3.range, questionAccuracy: range80(p.q) }, NaN, NaN, sG2.mad);
    // (a) the old range rule, (b) the range whose mass is nearest 80% (see eediRange.ts distSummary).
    const D = (ps: number[], sg: number | null) => { const z = Float64Array.from(ps, logit); return distSummary(shiftDist(z, 0, z.length, sg ?? 0), sg === null ? 'tails' : 'nearest'); };
    const gI = D(p.gb, null); const gS = D(p.gb, sigmaOf(sigma.gb, p.hist)); const bI = D(p.bl, null); const bS = D(p.bl, sigmaOf(sigma.blend, p.hist));
    const rq = residual[items.length >= RB[1][0] ? 1 : 0];
    rrec.add(items.length, sG.mad, actual, {
      gbMedInd: { point: gI.median, range: [gI.lo, gI.hi], mass: gI.mass }, gbMedShift: { point: gS.median, range: [gS.lo, gS.hi], mass: gS.mass },
      gbMedResid: { point: gI.median, range: clip100([gI.median + rq.lo, gI.median + rq.hi]) },
      gbMeanInd: { point: gI.mean, range: [gI.lo, gI.hi], mass: gI.mass }, gbMeanShift: { point: gS.mean, range: [gS.lo, gS.hi], mass: gS.mass },
      blendInd: { point: bI.mean, range: [bI.lo, bI.hi], mass: bI.mass }, blendShift: { point: bS.mean, range: [bS.lo, bS.hi], mass: bS.mass },
      running: { point: 100 * p.run },
      directQ: { point: d.point, range: d.range },
      directNoKind: { point: dK.point, range: dK.range },
      directQ3: { point: d3.point, range: d3.range },
      directNoKind3: { point: dK3.point, range: dK3.range },
      directResid: { point: d.point, range: clip100([d.point + rb.lo, d.point + rb.hi]) },
      gb2Med: { point: sG2.median },
    });
  }, (st, i, x) => {
    const pk = st.kt(SK[i])[1]; const qa = st.qAcc(Q[i])[0]; const run = st.run();
    next.ktFit.add(pk, Y[i]); next.ktFitDiff.add(blend(pk, qa, run), Y[i]); next.gbdt.add(gbdtProb(gb, x, 0), Y[i]);
    const p2 = avgProb(folds, x, 0); const p3 = avgProb(folds3, x, 0);
    next.gbdt2.add(p2, Y[i]); next.gbdt3.add(p3, Y[i]);
    next.runningAccuracy.add(run, Y[i]); next.questionAccuracy.add(qa, Y[i]);
    const h = hIdx(st.seen); if (h >= 0) { nextH[h].gbdt2.add(p2, Y[i]); nextH[h].gbdt3.add(p3, Y[i]); nextH[h].runningAccuracy.add(run, Y[i]); }
  }, folds, folds3);
  const idxMin = (min: number) => rec.len.map((n, i) => (n >= min ? i : -1)).filter((i) => i >= 0);
  const assignments = [o.minProblems, 2 * o.minProblems].map((min) => ({ minProblems: min, ...rec.summary(idxMin(min)) }));
  const coldStart = {
    how: 'history = the student\'s answers before the assignment (or before the answer). Before = the improved models (no class features); after = the same models refitted with the class and school features (other students\' answers with a smaller order_id than the assignment\'s first answer, the student left out).',
    classInfo: clsInfo, shrinkK: { overall: ctx.cls.k, skill: ctx.cls.kSkill, logLossByK: { overall: kFit.all.logLoss, skill: kFit.skill.logLoss } },
    assignments: A_HIST.map(([lo, hi, label]) => ({ history: label, min: lo, max: hi, minProblems: o.minProblems, ...rec.summary(idxMin(o.minProblems).filter((i) => histOf[i] >= lo && histOf[i] <= hi)) })),
    nextAnswer: A_HIST.map(([lo, hi, label], k) => ({ history: label, min: lo, max: hi, models: Object.fromEntries(Object.entries(nextH[k]).map(([m, b]) => [m, b.result()])) })),
    trees: folds3.map((m) => m.bestRound), correctionTrees: corr3.map((m) => m.bestRound),
    featureGainShare: (() => { const g = new Array(NAW).fill(0); for (const m of corr3) m.gainByFeature.forEach((v, i) => { g[i] += v; }); const t = g.reduce((a, b) => a + b, 0) || 1; return g.map((v, i) => ({ feature: AF_ALL3[i], share: v / t })).sort((a, b) => b.share - a.share).slice(0, 15); })(),
    direct: dm3.info, directNoKind: dmK3.info,
  };
  log(`cold start by history (20+ problems, strictly frozen direct model before -> after): ${coldStart.assignments.map((h) => `${h.history} n=${h.count} ${h.models.asgDirectNoKind?.maePct?.toFixed(1)} -> ${h.models.asgDirectNoKind3?.maePct?.toFixed(1)}`).join('; ')}`);
  const rangeFix = {
    rangeStudents: rangeU.length, rangeShareOfTrainingStudents: RANGE_SHARE, fitAssignments: store.size, fitMinProblems: RANGE_MIN,
    sigma, residual,
    groups: [o.minProblems, 2 * o.minProblems].map((min) => ({ minProblems: min, ...rrec.summary(idxMin(min)) })),
    // Students who struggled: by the result (score under 40: conditioned on the outcome, so every centred model is too high
    // there) and by history (running accuracy before the assignment under 60%: known at the start).
    strugglers: [
      { key: 'scoreBelow40', label: `${o.minProblems}+ problems, real score under 40`, ...rrec.summary(idxMin(o.minProblems).filter((i) => rrec.actual[i] < 40)) },
      { key: 'historyBelow60', label: `${o.minProblems}+ problems, running accuracy before it under 60%`, ...rrec.summary(idxMin(o.minProblems).filter((i) => runBefore[i] < 0.6)) },
    ],
    note: `a seeded ${Math.round(100 * RANGE_SHARE)}% of training students is kept out of the blend and the boosted trees for the range fits (their assignments with ${RANGE_MIN}+ problems, frozen at the start as for test students); residual quantiles by length (${residual.map((r) => r.label).join(', ')}), pooled over all ${RANGE_MIN}+ assignments where a length has fewer than 50.`,
  };
  log(`test assignments with ${o.minProblems}+ problems: ${rec.len.length} of ${assignmentsAll}; floor ${assignments[0].floorPct?.toFixed(2)}`);
  const imp = gb.gainByFeature.reduce((a, b) => a + b, 0) || 1;
  const metrics = {
    generatedAt: new Date().toISOString(), source: o.source,
    data: { recordsRead: rows, firstAttemptRows: N, droppedNotOriginal: notOriginal, droppedRepeatedOrderId: dup, droppedNoIds: bad, students: byU.size, trainStudents: trainU.length, trainStudentsForModels: fitU.length + valU.length, rangeFitStudents: rangeU.length, testStudents: testU.length, trainShareRight: g0, testAssignments: assignmentsAll, keptTestAssignments: rec.len.length, keptWithoutEarlierAnswers: noHistory },
    split: { seed: o.seed, testShare: o.testShare, by: 'student (seeded hash of user_id)' },
    minProblems: o.minProblems,
    kt: { used: true, skills: skills.length, skillsFitted: fitted, minAnswersPerSkill: MIN_ANSWERS, capPerSkill: CAP, global: globalFit, H: H_FIXED, timing: 'no timestamps in the file: one minute of pseudo-time per answer, so forgetting is off in practice' },
    blend: { intercept: w0, ktFitted: w1, problemAccuracy: w2, runningAccuracy: w3, trainingAnswers: F.n },
    boostedTrees: { trees: gb.bestRound, ...gbOpts, loss: 'logloss', trainRows: F.n, earlyStopRows: V.n, seconds: gb.seconds, features: AF, featureGainShare: AF.map((f, i) => ({ feature: f, share: gb.gainByFeature[i] / imp })).sort((a, b) => b.share - a.share) },
    nextAnswer: Object.fromEntries(Object.entries(next).map(([k, v]) => [k, v.result()])),
    assignments,
    rangeFix,
    labels: A_LABELS,
    coldStart,
    improved: {
      richColumnsFound: [...richCols].sort(), features: AF_ALL, assignmentFeatures: ASG_FEATS,
      tuning: { oldFeatures: tuneOldA, newFeatures: tuneNewA, best: bestA.name },
      folds: CROSS_FOLDS, foldTrees: folds.map((m) => m.bestRound), trainingAssignments: AY.length,
      direct: dm.info, directNoKind: { ...dmK.info, trainingAssignmentsAnyLength: BY.length }, residualByPredicted: residB, seconds: impSeconds,
      featureGainShare: (() => { const g = new Array(NAX).fill(0); for (const m of folds) m.gainByFeature.forEach((v, i) => { g[i] += v; }); const t = g.reduce((a, b) => a + b, 0) || 1; return g.map((v, i) => ({ feature: AF_ALL[i], share: v / t })).sort((a, b) => b.share - a.share).slice(0, 12); })(),
    },
    modelsNote: `adapted from the Eedi models, all fitted on ASSISTments training students (the blend and the boosted trees on ${fitU.length + valU.length} of them; ${rangeU.length} kept out for the range fix): KT per skill (skill_id; ${fitted} of ${skills.length} skills fitted, the rest on the global fit; no timestamps, so no forgetting), the KT + difficulty blend refitted here, boosted trees on ${NAF} generic features (${AF.join(', ')}), and two baselines. No quiz-structure, time-gap or past-quiz features: the file has no timestamps and skill builders are not fixed quizzes.`,
    runtimeSeconds: Math.round((Date.now() - t0) / 1000),
  };
  mkdirSync(o.out, { recursive: true });
  writeFileSync(path.join(o.out, 'assist_sim_metrics.json'), `${JSON.stringify(metrics, null, 2)}\n`);
  log(`wrote ${path.join(o.out, 'assist_sim_metrics.json')}`);
}

if (require.main === module) {
  main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
}
