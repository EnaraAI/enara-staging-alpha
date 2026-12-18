// Eedi offline check of OUR knowledge-tracing engine (docs/tutor/EEDI_SIM_REPORT.md). FREE, CPU ONLY: no database, no network,
// no model, no training, no tuning. It reads the public Eedi NeurIPS 2020 Education Challenge files (tasks 1-2) from a folder
// and replays real students' answers, in time order, through the live engine functions (services/kt/engine.ts) with the live
// defaults (services/kt/params.ts, config.ts). Nothing in the app changes.
//
// What it measures, on held-out students (split by student, fixed seed):
//   (a) next answer: P(correct) before each answer = P(L)(1-S) + (1-P(L))G, P(L) decayed to the answer time, G = 1/4 (Eedi
//       questions have 4 options; the mcq format rule) capped at 1-S, as ktService predicts a review. AUC, log-loss, Brier.
//   (b) next quiz score: for each quiz attempt after the student's first, the KT state frozen at the attempt's first answer
//       predicts every question in it: point = mean P(correct); 80% range = 10th-90th percentile of the number right under
//       independent Bernoulli answers (Poisson-binomial). MAE in percentage points and range coverage.
// Baselines: (1) the student's running accuracy so far, (2) the question's accuracy among TRAINING students only, (3) the
// student's last quiz score.
//
// Skills: each question's deepest subject in Eedi's tree (level 3 = leaf in the public files) or --skill-level 2. Top-level
// topic: the question's level-1 subject. Eedi has no prerequisite links, so T and L0 are not prerequisite-scaled.
//
// Usage (from backend/): npx tsx src/scripts/eediSim.ts --data <folder with the Eedi csv files> [--out ../docs/tutor]
//          [--seed 2020] [--test-share 0.2] [--max-test-students 0 (all)] [--skill-level leaf|3|2]
// Files used (found anywhere under --data): train_task_1_2.csv, answer_metadata_task_1_2.csv,
// question_metadata_task_1_2.csv, subject_metadata.csv.
// Writes <out>/EEDI_SIM_REPORT.md and <out>/eedi_sim_metrics.json.

import { createReadStream, mkdirSync, readdirSync, statSync, writeFileSync } from 'fs';
import path from 'path';
import { createInterface } from 'readline';
import { applyEvidence, guessEffective, masteryNow, type SkillState } from '../services/kt/engine';
import { guessFor, resolveParams, KT_PARAM_VERSION } from '../services/kt/params';
import { ktTuning, ruleFor } from '../services/kt/config';
import { ITEM_FORMAT_SEED } from '../data/kt/itemFormats';

// ------------------------------------------------------------------------------------------------ options

interface Opts { data: string; out: string; seed: number; testShare: number; maxTest: number; skillLevel: 'leaf' | '3' | '2' }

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

// ------------------------------------------------------------------------------------------------ main

const MODELS = ['kt', 'runningAccuracy', 'questionAccuracy', 'lastQuiz'] as const;
type Model = (typeof MODELS)[number];
const MODEL_LABEL: Record<Model, string> = {
  kt: 'Our KT engine',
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

  // Pass 2: time and quiz of each kept answer.
  let maxA = 0; for (const a of tA) if (a > maxA) maxA = a;
  const pos = new Int32Array(maxA + 1).fill(-1);
  for (let i = 0; i < tA.length; i += 1) if (keepStudent(tU[i])) pos[tA[i]] = i;
  const tTime = new Float64Array(tA.length).fill(NaN);
  const tQuiz = new Int32Array(tA.length).fill(-1);
  await eachRow(fAns, (r, c) => {
    need(c, ['AnswerId', 'DateAnswered', 'QuizId'], fAns);
    const a = Number(r[c.AnswerId]);
    if (a > maxA || a < 0) return;
    const i = pos[a];
    if (i < 0) return;
    const d = r[c.DateAnswered].trim().replace(' ', 'T');
    tTime[i] = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(d) ? d : `${d}Z`);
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
        const preds: Record<Model, number> = {
          kt: (100 * ktPs.reduce((a, b) => a + b, 0)) / items.length,
          runningAccuracy: 100 * run,
          questionAccuracy: (100 * qPs.reduce((a, b) => a + b, 0)) / items.length,
          lastQuiz: lastQuiz ?? 100 * run,
        };
        const topicCount = new Map<number, number>();
        for (const i of items) { const t = qTopic.get(tQ[i]); if (t !== undefined) topicCount.set(t, (topicCount.get(t) ?? 0) + 1); }
        const topic = [...topicCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
        for (const m of MODELS) {
          const rng = m === 'kt' ? range80(ktPs) : m === 'questionAccuracy' ? range80(qPs) : undefined;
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
        const run = seen ? (right + 2 * globalAcc) / (seen + 2) : globalAcc;
        const preds: Record<Model, number> = {
          kt: pCorrect(st ? masteryNow(st, at) : params.L0),
          runningAccuracy: run,
          questionAccuracy: qAcc(q),
          lastQuiz: lastQuiz !== null ? clipP(lastQuiz / 100) : run,
        };
        for (const m of MODELS) recP[m].push(preds[m]);
        recY.push(y); recSkill.push(skill); recTopic.push(qTopic.get(q) ?? -1);
        const r = applyEvidence(st, params, { at, score: y, confidence: 1, support: 0, formatGuess, errorCause: 'concept', freeResponse: false }, [], { rule, sticky: tuning.sticky });
        states.set(skill, r.state);
        right += y; seen += 1; quizRight += y;
      }
      lastQuiz = (100 * quizRight) / items.length;
      attemptNo += 1;
      s = e + 1;
    }
    if (usedForQuiz) quizStudents += 1;
  }
  log(`replayed; quiz attempts scored ${attempts}`);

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
    data: { answersInFile: allRows, trainStudents: trainStudents.size, testStudentsInSplit: testStudents.size, testStudentsUsed: byStudent.size, testStudentCap: o.maxTest || null, testAnswersScored: recY.length, testAnswersDroppedUnmappedQuestion: unmapped, testAnswersDroppedNoTime: noTime, quizAttemptsScored: attempts, studentsWithQuizScored: quizStudents, trainGlobalAccuracy: globalAcc },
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
const f1 = (v: number | null | undefined) => (v === null || v === undefined ? 'n/a' : v.toFixed(1));
const pc = (v: number | null | undefined) => (v === null || v === undefined ? 'n/a' : `${(100 * v).toFixed(0)}%`);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function report(m: any, testUsed: number): string {
  const L: string[] = [];
  const na = m.nextAnswer; const nq = m.nextQuiz;
  const best = (key: 'auc' | 'logLoss') => MODELS.reduce((a, b) => {
    const va = na[a][key]; const vb = na[b][key];
    if (vb === null) return a; if (va === null) return b;
    return key === 'auc' ? (vb > va ? b : a) : (vb < va ? b : a);
  });
  const bestQuiz = MODELS.reduce((a, b) => (nq[b].maePct !== null && (nq[a].maePct === null || nq[b].maePct < nq[a].maePct) ? b : a));
  L.push('# Eedi offline check of our knowledge-tracing engine', '');
  L.push(`Generated ${m.generatedAt}. Free, CPU only: no model, no training, no tuning. Script: \`backend/src/scripts/eediSim.ts\`; raw numbers: \`eedi_sim_metrics.json\`.`, '');
  L.push('## What was run', '');
  L.push(`- Data: public Eedi NeurIPS 2020 Education Challenge, tasks 1-2 (${m.data.answersInFile.toLocaleString('en-US')} answers).`);
  L.push(`- Split by student, seed ${m.split.seed}: ${m.data.trainStudents.toLocaleString('en-US')} training students (used only for baseline 2), ${m.data.testStudentsInSplit.toLocaleString('en-US')} test students${m.data.testStudentCap ? `, of which ${testUsed.toLocaleString('en-US')} sampled` : ''}.`);
  L.push(`- Scored: ${m.data.testAnswersScored.toLocaleString('en-US')} test answers; ${m.data.quizAttemptsScored.toLocaleString('en-US')} quiz attempts (each student's second attempt onward).`);
  L.push(`- Skills: Eedi's ${m.skills.level === 'leaf' ? 'deepest (leaf) subjects' : `level-${m.skills.level} subjects`}; ${m.skills.skillsSeenInTest} skills seen in test. One skill per question.`);
  L.push(`- Engine: the live KT functions with live defaults (L0 ${m.engine.params.L0}, T ${m.engine.params.T}, S ${m.engine.params.S}, H ${m.engine.params.H} days, guess ${m.engine.guess}). P(correct) = P(L)(1-S) + (1-P(L))G, P(L) decayed to the answer time.`);
  L.push('- Quiz: the state at the quiz start predicts every question; point = mean P(correct), 80% range from independent per-question answers.', '');
  L.push('## Next answer (test students)', '');
  L.push('| Model | AUC (higher better) | Log-loss (lower better) | Brier (lower better) | Mean predicted |', '|---|---|---|---|---|');
  for (const k of MODELS) L.push(`| ${MODEL_LABEL[k]} | ${f3(na[k].auc)} | ${f3(na[k].logLoss)} | ${f3(na[k].brier)} | ${pc(na[k].meanP)} |`);
  L.push('', `Actual share right: ${pc(na.kt.accuracy)}.`, '');
  L.push('## Next quiz score (test students)', '');
  L.push('| Model | MAE, points (lower better) | 80% range coverage | Mean range width, points |', '|---|---|---|---|');
  for (const k of MODELS) L.push(`| ${MODEL_LABEL[k]} | ${f1(nq[k].maePct)} | ${nq[k].coverage80 === null ? 'n/a' : pc(nq[k].coverage80)} | ${f1(nq[k].meanRangeWidthPct)} |`);
  L.push('', '## Per top-level topic', '');
  L.push('| Topic | Answers | AUC ours | AUC best baseline | Quiz MAE ours | Quiz MAE best baseline |', '|---|---|---|---|---|---|');
  for (const t of m.perTopic) {
    const baseA = Math.max(...(['runningAccuracy', 'questionAccuracy', 'lastQuiz'] as Model[]).map((k) => t.next[k].auc ?? 0));
    const baseQ = t.quiz ? Math.min(...(['runningAccuracy', 'questionAccuracy', 'lastQuiz'] as Model[]).map((k) => t.quiz[k].maePct ?? Infinity)) : null;
    L.push(`| ${t.name} | ${t.next.kt.n.toLocaleString('en-US')} | ${f3(t.next.kt.auc)} | ${f3(baseA)} | ${t.quiz ? f1(t.quiz.kt.maePct) : 'n/a'} | ${baseQ === null || !Number.isFinite(baseQ) ? 'n/a' : f1(baseQ)} |`);
  }
  L.push('', '## Top 20 skills by volume (next answer AUC)', '');
  L.push('| Skill | Answers | Ours | Running acc. | Question acc. | Last quiz |', '|---|---|---|---|---|---|');
  for (const s of m.perSkillTop20) L.push(`| ${s.name} | ${s.kt.n.toLocaleString('en-US')} | ${f3(s.kt.auc)} | ${f3(s.runningAccuracy.auc)} | ${f3(s.questionAccuracy.auc)} | ${f3(s.lastQuiz.auc)} |`);
  L.push('', '## Plain takeaways', '');
  L.push(`- Best next-answer ranking (AUC): ${MODEL_LABEL[best('auc')]}. Best calibrated (log-loss): ${MODEL_LABEL[best('logLoss')]}. Ours: AUC ${f3(na.kt.auc)}, log-loss ${f3(na.kt.logLoss)}.`);
  L.push(`- Best quiz-score guess: ${MODEL_LABEL[bestQuiz]} (MAE ${f1(nq[bestQuiz].maePct)} points). Ours: ${f1(nq.kt.maePct)} points; our 80% range held the real score ${pc(nq.kt.coverage80)} of the time (target 80%).`);
  L.push(`- Our engine predicts ${pc(na.kt.meanP)} right on average against ${pc(na.kt.accuracy)} actual: ${Math.abs((na.kt.meanP ?? 0) - (na.kt.accuracy ?? 0)) < 0.03 ? 'close on average' : (na.kt.meanP ?? 0) < (na.kt.accuracy ?? 0) ? 'it underrates students on average' : 'it overrates students on average'}. Our engine knows nothing about how hard each question is; baseline 2 knows only that.`);
  L.push('', '## Limits', '');
  L.push('- Defaults only, nothing fitted to Eedi: this checks the engine as it ships, not what BKT could do with fitted parameters.');
  L.push(`- Eedi questions are 4-option multiple choice from UK maths; one skill per question (${m.skills.questionsWithSeveralDeepestSubjects} questions list more than one deepest subject; the first is used); no prerequisites, no hints, no tutor turns.`);
  L.push('- A quiz attempt is a run of the same QuizId in the student\'s time order. Within a quiz, our next-answer predictions update after each answer; the quiz-score prediction does not.');
  L.push('- The 80% range assumes answers are independent given the skill states; a discrete score makes the range a little wider than 80%.');
  L.push('- Baselines 1 and 3 are smoothed toward the training average for the first answers (prior weight 2); baseline 2 toward it with weight 5.');
  L.push('');
  return L.join('\n');
}

if (require.main === module) {
  main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
}

export { range80, auc, hash32 };
