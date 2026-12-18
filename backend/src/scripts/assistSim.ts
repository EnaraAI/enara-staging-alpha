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
//
// Usage (from backend/): npx tsx src/scripts/assistSim.ts --data <skill_builder_data.csv> --out <folder>
//          [--seed 2020] [--test-share 0.2] [--min-problems 20] [--gbdt-rounds 300] [--source <text for the report>]

import { createReadStream, mkdirSync, writeFileSync } from 'fs';
import path from 'path';
import { createInterface } from 'readline';
import { fitGbdt, gbdtProb, scoreStats } from './eediGbdt';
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
const MINUTE = 60_000;
/** Share of training students kept out of the answer models for the range fits, and the shortest assignment used there. */
const RANGE_SHARE = 0.2;
const RANGE_MIN = 10;
const H_FIXED = 180;
const DAY_MS = 86_400_000;
const l1p = (v: number) => Math.log1p(Math.max(0, v));
type Prm = { L0: number; T: number; S: number; G: number; H: number };
type Own = { q: Map<number, [number, number]>; seq: Map<number, [number, number]> };

interface Ctx { paramsOf: (sk: number) => Prm; qRight: Map<number, number>; qTotal: Map<number, number>; seqRight: Map<number, number>; seqTotal: Map<number, number>; g0: number }

class AState {
  kStates = new Map<number, KState>(); right = 0; seen = 0; idx = 0;
  sk = new Map<number, [number, number]>(); seqS = new Map<number, [number, number]>();
  ring = new Uint8Array(32); ringN = 0; streak = 0; seenQ = new Map<number, number>();
  constructor(private c: Ctx, private own: Own | null) {}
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
  update(q: number, sk: number, seq: number, y: number) {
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

const A_MODELS = ['ktFit', 'ktFitDiff', 'gbdt', 'gbdtMedian', 'runningAccuracy', 'questionAccuracy'] as const;
const A_LABELS: Record<string, string> = {
  ktFit: 'KT fitted per skill (no forgetting)',
  ktFitDiff: 'KT fitted + difficulty (blend refitted here)',
  gbdt: 'Boosted trees (16 generic features)',
  gbdtMedian: 'Boosted trees, median score',
  runningAccuracy: 'Baseline: student running accuracy',
  questionAccuracy: 'Baseline: problem accuracy (train students)',
};

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const t0 = Date.now();
  const log = (m: string) => console.error(`[assistSim ${((Date.now() - t0) / 1000).toFixed(0)}s] ${m}`);

  // Read: first attempts, one row per order_id.
  const ord: number[] = []; const U: number[] = []; const ASG: number[] = []; const Q: number[] = []; const Y: number[] = []; const SK: number[] = []; const SEQ: number[] = [];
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
    ord.push(od); U.push(u); ASG.push(a); Q.push(q); Y.push(num(f[c.correct]) === 1 ? 1 : 0);
    SK.push(Number.isFinite(sk) ? sk : -1); SEQ.push(Number.isFinite(seq) ? seq : -a - 1);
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
  log(`KT fit: global ${JSON.stringify(globalFit)} (pooled log-loss ${(-g.ll / poolRows).toFixed(4)}), ${fitted} of ${skills.length} skills fitted (${((Date.now() - tFit) / 1000).toFixed(0)}s)`);

  // Training rows: features from earlier answers only, problem and problem-set accuracy leave the student out.
  const ctx: Ctx = { paramsOf, qRight, qTotal, seqRight, seqTotal, g0 };
  const isValid = (u: number) => hash32(u, o.seed + 5) < Math.floor(0.1 * 2 ** 32);
  // Range-fit students: kept out of the blend and the boosted trees, so their assignments are out of sample (as test students).
  const isRange = (u: number) => hash32(u, o.seed + 21) < Math.floor(RANGE_SHARE * 2 ** 32);
  const fitU = trainU.filter((u) => !isValid(u) && !isRange(u)); const valU = trainU.filter((u) => isValid(u) && !isRange(u)); const rangeU = trainU.filter(isRange);
  const ownOf = (rs: number[]): Own => {
    const own: Own = { q: new Map(), seq: new Map() };
    for (const i of rs) { const a = own.q.get(Q[i]); if (a) { a[0] += Y[i]; a[1] += 1; } else own.q.set(Q[i], [Y[i], 1]); const b = own.seq.get(SEQ[i]); if (b) { b[0] += Y[i]; b[1] += 1; } else own.seq.set(SEQ[i], [Y[i], 1]); }
    return own;
  };
  const collect = (us: number[]) => {
    let n = 0; for (const u of us) n += byU.get(u)!.length;
    const X = new Float32Array(n * NAF); const y = new Float32Array(n); const b1 = new Float32Array(n); const b2 = new Float32Array(n); const b3 = new Float32Array(n); const yb = new Uint8Array(n);
    let m = 0;
    for (const u of us) {
      const rs = byU.get(u)!;
      const st = new AState(ctx, ownOf(rs));
      for (const i of rs) {
        st.features(Q[i], SK[i], SEQ[i], X, m * NAF);
        y[m] = Y[i]; yb[m] = Y[i];
        b1[m] = X[m * NAF]; b3[m] = X[m * NAF + 4];
        // Blend input: problem accuracy leave-one-out of this answer only (as in eediSim.ts's blend fit).
        const nq = qTotal.get(Q[i]) ?? 0; b2[m] = logit((((qRight.get(Q[i]) ?? 0) - Y[i]) + 5 * g0) / (nq - 1 + 5));
        m += 1; st.update(Q[i], SK[i], SEQ[i], Y[i]);
      }
    }
    return { X, y, n: m, b1, b2, b3, yb };
  };
  const tTr = Date.now();
  const F = collect(fitU); const V = collect(valU);
  const lr = logisticIrls([F.b1, F.b2, F.b3], F.yb, F.n);
  const [w0, w1, w2, w3] = lr.w;
  const blend = (pKt: number, qa: number, run: number) => sigmoid(w0 + w1 * logit(pKt) + w2 * logit(qa) + w3 * logit(run));
  log(`blend on ${F.n} training answers: w = ${lr.w.map((v) => v.toFixed(3)).join(', ')}`);
  const gbOpts = { loss: { kind: 'logloss' as const }, rounds: o.gbdtRounds, learningRate: 0.1, maxDepth: 6, minLeaf: 100, lambda: 1, maxBins: 64, bagging: 0.8, patience: 20, seed: o.seed + 7 };
  const gb = fitGbdt(F.X, F.y, F.n, NAF, { X: V.X, y: V.y, n: V.n }, gbOpts, log);
  log(`boosted trees ${gb.bestRound} trees (${gb.seconds}s); training ${((Date.now() - tTr) / 1000).toFixed(0)}s`);

  // Assignments with minLen or more problems, each predicted from the state frozen at its first answer (later answers in other
  // assignments are not used), then every answer in order (onAnswer: before the update). own: leave the student out of problem
  // and problem-set accuracy (training students).
  type AsgProbs = { gb: number[]; kt: number[]; bl: number[]; q: number[]; run: number; hist: number };
  const scan = (us: number[], minLen: number, own: boolean, onAsg: (items: number[], p: AsgProbs) => void, onAnswer?: (st: AState, i: number) => void) => {
    let all = 0;
    let abuf = new Float32Array(64 * NAF);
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
            if (items.length * NAF > abuf.length) abuf = new Float32Array(items.length * NAF);
            const p: AsgProbs = { gb: [], kt: [], bl: [], q: [], run: st.run(), hist: st.seen };
            items.forEach((j, k) => {
              st.features(Q[j], SK[j], SEQ[j], abuf, k * NAF);
              p.gb.push(gbdtProb(gb, abuf, k * NAF));
              const pk = st.kt(SK[j])[1]; const qa = st.qAcc(Q[j])[0];
              p.kt.push(pk); p.q.push(qa); p.bl.push(blend(pk, qa, p.run));
            });
            onAsg(items, p);
          }
        }
        onAnswer?.(st, i);
        st.update(Q[i], SK[i], SEQ[i], Y[i]);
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

  // Test students: next answer, and assignments with min-problems or more.
  const next = Object.fromEntries(A_MODELS.filter((m) => m !== 'gbdtMedian').map((m) => [m, new BinMetric()])) as Record<string, BinMetric>;
  const rec = new LongRec(); const rrec = new RangeRec(); let noHistory = 0;
  const buf = new Float32Array(NAF);
  const assignmentsAll = scan(testU, o.minProblems, false, (items, p) => {
    if (!p.hist) noHistory += 1;
    const sG = scoreStats(p.gb);
    const mean = (x: number[]) => (100 * x.reduce((s2, v) => s2 + v, 0)) / x.length;
    const actual = (100 * rightOf(items)) / items.length;
    rec.add(items.length, sG.mad, sG.madFromMedian, actual,
      { ktFit: mean(p.kt), ktFitDiff: mean(p.bl), gbdt: sG.mean, gbdtMedian: sG.median, runningAccuracy: 100 * p.run, questionAccuracy: mean(p.q) },
      { ktFit: range80(p.kt), ktFitDiff: range80(p.bl), gbdt: range80(p.gb), gbdtMedian: range80(p.gb), questionAccuracy: range80(p.q) });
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
    });
  }, (st, i) => {
    st.features(Q[i], SK[i], SEQ[i], buf, 0);
    const pk = st.kt(SK[i])[1]; const qa = st.qAcc(Q[i])[0]; const run = st.run();
    next.ktFit.add(pk, Y[i]); next.ktFitDiff.add(blend(pk, qa, run), Y[i]); next.gbdt.add(gbdtProb(gb, buf, 0), Y[i]);
    next.runningAccuracy.add(run, Y[i]); next.questionAccuracy.add(qa, Y[i]);
  });
  const idxMin = (min: number) => rec.len.map((n, i) => (n >= min ? i : -1)).filter((i) => i >= 0);
  const assignments = [o.minProblems, 2 * o.minProblems].map((min) => ({ minProblems: min, ...rec.summary(idxMin(min)) }));
  const rangeFix = {
    rangeStudents: rangeU.length, rangeShareOfTrainingStudents: RANGE_SHARE, fitAssignments: store.size, fitMinProblems: RANGE_MIN,
    sigma, residual,
    groups: [o.minProblems, 2 * o.minProblems].map((min) => ({ minProblems: min, ...rrec.summary(idxMin(min)) })),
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
