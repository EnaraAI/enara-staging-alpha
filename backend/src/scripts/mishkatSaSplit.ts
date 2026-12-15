// Mishkat short answers vs DeepSeek (owner go 15 Dec 2026, 6:16 PM Cairo; LMS track; branch claude/lms-mishkat-sa-train, never merged).
// The question split of the Egyptian social-studies short-answer set (Zenodo 18630360, pinned sha256 ee04db8b...), FIXED before any
// training (PLAN_SA.md):
//   test   questions 3, 6, 16, 17, 22 (run 2's draw, seed 20261215): run 2's 50 answers + 90 more per question (seed 20261218, 18 per
//          teacher-mark bin, shortfall filled at random) = 500 answers. Scored ONCE, at the end.
//   val    4 questions drawn (seed 20261219) from the non-test questions whose model answer has 2 or more points; 100 answers each
//          (20 per bin, same seed stream). Used to choose the checkpoint, the cutoff and K. Never trained on.
//   train  every clean answer of the other 13 questions (the training builder keeps only the certain labels).
// Per-point requests are the served format (mishkatEvalProb.ts requestFor v1/v2/v3, byte for byte) plus two more wordings for
// self-consistency: v4 = v3 with a generic stem, v5 = v1's levels with the point as title and the full model answer as context.
// Output: split.json (row ids, questions, marks, point counts; no text) for the artifact; requests and training answers (text) go to
// a runner-only directory, passed to Modal as call arguments, never committed. Usage: EVAL_EXAMS_CSV=... SA_OUT=DIR SA_PRIVATE=DIR npx tsx
import fs from 'fs';
import path from 'path';
import { cleanRows, drawSample, pointsOf, type Row } from './mishkatEvalExams';
import { requestFor } from './mishkatEvalProb';
import { parseCsv, rng } from './mishkatEvalRun';

export const TEST_SEED = 20261218, VAL_SEED = 20261219;
const TEST_PER_Q = 100, VAL_Q = 4, VAL_PER_Q = 100;
const BINS: [number, number][] = [[0, 1], [1.5, 2.5], [3, 3.5], [4, 4.5], [5, 5]];
const GENERIC_STEM = 'أجب عن السؤال إجابة قصيرة.';
export const VARIANTS = ['v1', 'v2', 'v3', 'v4', 'v5'] as const;
// Many-point round (PLAN_MP.md, 15 Dec 2026, 8:58 PM Cairo): two stricter wordings, r3 only, no training.
//   v6 "this point only": v3 + the other points listed as scored separately; level 0 also covers "only other points or general talk".
//   v7 "specific content": v3 with levels saying that a general remark on the topic does not count.
export const MP_NT_VARIANTS = ['v1', 'v2', 'v3', 'v5', 'v6', 'v7'] as const;   // non-test training questions with 2+ points
export const MP_NEW_VARIANTS = ['v6', 'v7'] as const;                          // dev and test (v1-v5 are cached there)
type Variant = (typeof VARIANTS)[number] | 'v6' | 'v7';
const V6_LEVELS = ['الإجابة لا تذكر هذه النقطة ولا معناها، أو تذكر نقاطًا أخرى فقط أو كلامًا عامًا عن الموضوع', 'الإجابة تذكر هذه النقطة نفسها أو معناها، ولو بكلمات أخرى أو باختصار'];
const V7_LEVELS = ['الإجابة لا تذكر مضمون هذه النقطة تحديدًا، أو تكتفي بكلام عام عن الموضوع', 'الإجابة تذكر مضمون هذه النقطة تحديدًا، ولو بكلمات أخرى أو باختصار'];
const OTHERS = 'نقاط أخرى في الإجابة النموذجية تُقيَّم كلٌّ منها وحدها ولا تُحسب لهذه النقطة: ';
interface Item { set: 'test' | 'val'; row: number; q: string; mark: number; model: string; answer: string; points: string[]; old50: boolean }

const shuffle = <T>(xs: T[], r: () => number): T[] => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

/** n answers from a pool, spread over the teacher-mark bins (n / 5 each), shortfall filled at random. */
function binned(pool: Row[], n: number, r: () => number): Row[] {
  const take: Row[] = [];
  for (const [lo, hi] of BINS) take.push(...shuffle(pool.filter((x) => x.mark >= lo && x.mark <= hi), r).slice(0, n / BINS.length));
  take.push(...shuffle(pool.filter((x) => !take.includes(x)), r).slice(0, n - take.length));
  return take;
}

export function saSplit(rows: Row[]) {
  const run2 = drawSample(rows);
  if (run2.picked.slice(0, 10).map((x) => x.row).join(',') !== '641,717,723,733,735,781,782,786,848,868') throw new Error('the test sample differs from run 49522346810');
  if (run2.questions.join(',') !== '3,6,16,17,22') throw new Error('unexpected test questions');
  const tr = rng(TEST_SEED), test: (Row & { old50: boolean })[] = [];
  for (const q of run2.questions) {
    const old = run2.picked.filter((x) => x.q === q);
    const more = binned(rows.filter((x) => x.q === q && !old.includes(x)), TEST_PER_Q - old.length, tr);
    test.push(...[...old.map((x) => ({ ...x, old50: true })), ...more.map((x) => ({ ...x, old50: false }))].sort((a, b) => a.row - b.row));
  }
  const vr = rng(VAL_SEED);
  const modelOf = new Map(rows.map((x) => [x.q, x.model]));
  const multi = [...modelOf.keys()].filter((q) => !run2.questions.includes(q) && pointsOf(modelOf.get(q)!).length >= 2).sort((a, b) => Number(a) - Number(b));
  const valQs = shuffle(multi, vr).slice(0, VAL_Q).sort((a, b) => Number(a) - Number(b));
  const val: (Row & { old50: boolean })[] = [];
  for (const q of valQs) val.push(...binned(rows.filter((x) => x.q === q), VAL_PER_Q, vr).sort((a, b) => a.row - b.row).map((x) => ({ ...x, old50: false })));
  const trainQs = [...modelOf.keys()].filter((q) => !run2.questions.includes(q) && !valQs.includes(q)).sort((a, b) => Number(a) - Number(b));
  const train = rows.filter((x) => trainQs.includes(x.q));
  return { testQs: run2.questions, valQs, trainQs, test, val, train };
}

export function saRequest(v: Variant, it: Item, k: number) {
  if (v === 'v1' || v === 'v2' || v === 'v3') return requestFor(v, { ...it, set: 'test' }, k);
  if (v === 'v6' || v === 'v7') {
    const base = requestFor('v3', { ...it, set: 'test' }, k), lv = v === 'v6' ? V6_LEVELS : V7_LEVELS;
    const others = it.points.filter((_, j) => j !== k);
    return { ...base, question: v === 'v6' && others.length ? `${base.question}\n${OTHERS}${others.join('، ')}` : base.question,
      rubric: base.rubric.map((c) => ({ ...c, levels: c.levels.map((l, i) => ({ ...l, descriptor: lv[i] })) })) };
  }
  const base = requestFor(v === 'v4' ? 'v3' : 'v1', { ...it, set: 'test' }, k);
  if (v === 'v4') return { ...base, question: GENERIC_STEM };
  return { ...base, rubric: base.rubric.map((c) => ({ ...c, title: `النقطة: ${it.points[k]}` })), model_answer: it.model };
}

function main() {
  const out = process.env.SA_OUT ?? 'sa-out', priv = process.env.SA_PRIVATE ?? 'sa-private';
  fs.mkdirSync(out, { recursive: true }); fs.mkdirSync(priv, { recursive: true });
  const rows = cleanRows(parseCsv(fs.readFileSync(process.env.EVAL_EXAMS_CSV ?? 'exams.csv', 'utf8')));
  const s = saSplit(rows);
  const overlap = s.train.filter((x) => s.testQs.includes(x.q) || s.valQs.includes(x.q)).length;
  if (overlap) throw new Error('a test or validation question is in the training answers');
  const items: Item[] = [...s.test.map((x) => ({ ...x, set: 'test' as const })), ...s.val.map((x) => ({ ...x, set: 'val' as const }))].map((x) => ({ ...x, points: pointsOf(x.model) }));
  for (const set of ['test', 'val'] as const) {
    const lines: string[] = [];
    for (const it of items.filter((x) => x.set === set)) it.points.forEach((_, k) => VARIANTS.forEach((v) => lines.push(JSON.stringify({ id: `${set}:${it.row}:${k}:${v}`, req: saRequest(v, it, k) }))));
    fs.writeFileSync(path.join(priv, `points-${set}.jsonl`), lines.join('\n') + '\n');
    console.log(`${set}: ${items.filter((x) => x.set === set).length} answers, ${lines.length} point requests (${VARIANTS.length} wordings)`);
  }
  // Many-point round: r3 point requests for the non-test training questions with 2+ points (all answers, MP_NT_VARIANTS), and the
  // new wordings v6/v7 for dev and test (test requests are only sent after mp_choice.json is committed, and only the chosen wording).
  const ntItems: Item[] = s.train.map((x) => ({ ...x, set: 'val' as const, points: pointsOf(x.model), old50: false })).filter((x) => x.points.length >= 2);
  const mpLines = (its: Item[], set: string, vs: readonly Variant[]) => its.flatMap((it) => it.points.flatMap((_, k) => vs.map((v) => JSON.stringify({ id: `${set}:${it.row}:${k}:${v}`, req: saRequest(v, it, k) }))));
  const nt = mpLines(ntItems, 'nt', MP_NT_VARIANTS);
  fs.writeFileSync(path.join(priv, 'points-ntmp.jsonl'), nt.join('\n') + '\n');
  for (const set of ['val', 'test'] as const) fs.writeFileSync(path.join(priv, `points-${set}x.jsonl`), mpLines(items.filter((x) => x.set === set), set, MP_NEW_VARIANTS).join('\n') + '\n');
  fs.writeFileSync(path.join(out, 'mp-split.json'), JSON.stringify({ questions: [...new Set(ntItems.map((x) => x.q))], items: ntItems.map((x) => ({ set: 'nt', row: x.row, q: x.q, mark: x.mark, n: x.points.length })) }, null, 1));
  console.log(`many-point: non-test ${ntItems.length} answers, ${nt.length} requests; questions ${[...new Set(ntItems.map((x) => x.q))].join(',')}`);
  // Training requests: every wording of every point of every training answer (the builder picks; labels come only from the mark).
  const tl: string[] = [];
  for (const x of s.train) { const it: Item = { ...x, set: 'val', points: pointsOf(x.model), old50: false }; it.points.forEach((_, k) => VARIANTS.forEach((v) => tl.push(JSON.stringify({ row: x.row, q: x.q, mark: x.mark, k, n: it.points.length, v, req: saRequest(v, it, k) })))); }
  fs.writeFileSync(path.join(priv, 'train-points.jsonl'), tl.join('\n') + '\n');
  console.log(`train: ${s.train.length} answers, ${tl.length} point requests (all wordings)`);
  const bins = (xs: { mark: number }[]) => BINS.map(([lo, hi]) => xs.filter((x) => x.mark >= lo && x.mark <= hi).length);
  const split = {
    seeds: { run2: 20261215, test: TEST_SEED, val: VAL_SEED }, testQuestions: s.testQs, valQuestions: s.valQs, trainQuestions: s.trainQs, cleanAnswers: rows.length,
    test: { n: s.test.length, old50: s.test.filter((x) => x.old50).length, bins: bins(s.test), byQ: Object.fromEntries(s.testQs.map((q) => [q, s.test.filter((x) => x.q === q).length])) },
    val: { n: s.val.length, bins: bins(s.val) },
    train: { n: s.train.length, mark0: s.train.filter((x) => x.mark === 0).length, mark5: s.train.filter((x) => x.mark === 5).length, middle: s.train.filter((x) => x.mark > 0 && x.mark < 5).length },
    items: items.map((it) => ({ set: it.set, row: it.row, q: it.q, mark: it.mark, n: it.points.length, old50: it.old50 })),
  };
  fs.writeFileSync(path.join(out, 'split.json'), JSON.stringify(split, null, 1));
  console.log(JSON.stringify({ ...split, items: split.items.length }));
}

if (require.main === module) main();
