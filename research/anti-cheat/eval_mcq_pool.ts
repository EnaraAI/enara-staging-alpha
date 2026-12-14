// Pooling study for mcq_copying (the shipped mcqCopying.ts, joint model): does judging a pair of classmates on several short quizzes
// together catch copying that one 10-question quiz cannot, with false alarms still near zero?
//   data      prep_mcq_pool.py: real classes, 8 real quizzes each (8-12 questions), in the order taken.
//   pooled    the first W quizzes put together (W = 1, 2, 3, 4, 6, 8: about 10 to 80 questions); a pair is judged on the questions
//             both answered. Bonferroni over the class's pairs as shipped.
//   innocent  every real pair at every W; "any look" = flagged at some W of 2..8 (the pair re-judged as each quiz arrives).
//   cheating  per class, one pair (a weaker pupil copying a stronger one, and a random pair), copying a share f of the answers
//             (0.5, 0.8, 1.0) on a share s of the 8 quizzes (all, half, a quarter: the pair does not sit together every time).
// Thresholds: research/anti-cheat/thresholds.json (high p <= 1e-4 with 5+ identical wrong answers, medium p <= 1e-3 with 4+).
// Usage (from backend/): npx tsx ../research/anti-cheat/eval_mcq_pool.ts <mcq_pool.json> <out.json>
import { readFileSync, writeFileSync } from 'fs';
import { mcqPairs, type McqExamInput, type McqThresholds } from '../../backend/src/examIntegrity/mishkat/mcqCopying';

const [inFile, outFile] = process.argv.slice(2);
let seed = 4242;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
type Exam = McqExamInput & { id: string; split: string; quizzes: string[][] };
const exams = JSON.parse(readFileSync(inFile, 'utf8')).exams as Exam[];
const T: McqThresholds = { alpha: 1, model: 'joint', levels: [] };
const WS = [1, 2, 3, 4, 6, 8];
const SHARES = [1, 0.5, 0.25];
const FS = [0.5, 0.8, 1.0];
const LEVELS = { high: { maxP: 1e-4, minSame: 5 }, medium: { maxP: 1e-3, minSame: 4 } };
type L = keyof typeof LEVELS;
const hit = (same: number, p: number, l: L) => same >= LEVELS[l].minSame && p <= LEVELS[l].maxP;

const window = (e: Exam, w: number): McqExamInput => ({ ...e, items: e.quizzes.slice(0, w).flat() });
const score = (e: Exam, s: { answers: Record<string, unknown> }) => e.items.filter((q) => String(s.answers[q]) === String(e.correct[q])).length;

// innocent[split][w][level] = [flagged, pairs]; anyLook[split][level]
const inn: Record<string, Record<number, Record<L, [number, number]>>> = {};
const any: Record<string, Record<L, [number, number]>> = {};
const cheats: { id: number; split: string; mode: string; s: number; f: number; w: number; copiedQuizzes: number; same: number; p: number }[] = [];
let done = 0;
let caseId = 0;
for (const e of exams) {
  const I = (inn[e.split] ??= {});
  const A = (any[e.split] ??= { high: [0, 0], medium: [0, 0] });
  const flaggedAny: Record<L, Set<string>> = { high: new Set(), medium: new Set() };
  const pairsSeen = new Set<string>();
  for (const w of WS) {
    const R = (I[w] ??= { high: [0, 0], medium: [0, 0] });
    for (const p of mcqPairs(window(e, w), T)) {
      const k = `${p.a}|${p.b}`;
      if (w >= 2) pairsSeen.add(k);
      for (const l of ['high', 'medium'] as L[]) {
        R[l][1]++;
        if (hit(p.sameWrong, p.pAdj, l)) { R[l][0]++; if (w >= 2) flaggedAny[l].add(k); }
      }
    }
  }
  for (const l of ['high', 'medium'] as L[]) { A[l][0] += flaggedAny[l].size; A[l][1] += pairsSeen.size; }

  const ranked = [...e.students].sort((x, y) => score(e, x) - score(e, y));
  const half = Math.floor(ranked.length / 2);
  for (const mode of ['weak_copies_strong', 'random']) {
    let C, S;
    if (mode === 'weak_copies_strong') { C = ranked[Math.floor(rnd() * half)]; S = ranked[half + Math.floor(rnd() * (ranked.length - half))]; }
    else { C = e.students[Math.floor(rnd() * e.students.length)]; do { S = e.students[Math.floor(rnd() * e.students.length)]; } while (S === C); }
    for (const s of SHARES) {
      const f = FS[Math.floor(rnd() * FS.length)];
      const id = caseId++;
      const nq = Math.max(1, Math.round(s * e.quizzes.length));
      const order = e.quizzes.map((_, i) => i).sort(() => rnd() - 0.5);
      const copiedQ = new Set(order.slice(0, nq));
      const newC = { id: `${C.id}#copy`, answers: { ...C.answers } };
      e.quizzes.forEach((qs, i) => {
        if (!copiedQ.has(i)) return;
        for (const q of qs) if (S.answers[q] != null && rnd() < f) newC.answers[q] = S.answers[q];
      });
      const ex2: Exam = { ...e, students: e.students.map((x) => (x === C ? newC : x)) };
      for (const w of WS) {
        const p = mcqPairs(window(ex2, w), T).find((x) => (x.a === newC.id && x.b === S!.id) || (x.b === newC.id && x.a === S!.id));
        if (!p) continue;
        cheats.push({ id, split: e.split, mode, s, f, w, copiedQuizzes: [...copiedQ].filter((i) => i < w).length, same: p.sameWrong, p: p.pAdj });
      }
    }
  }
  if (++done % 250 === 0) console.log(done, 'classes');
}

const out: Record<string, unknown> = { classes: exams.length, innocent: inn, anyLook: any, caught: {} as Record<string, unknown> };
const caught = out.caught as Record<string, unknown>;
for (const l of ['high', 'medium'] as L[]) {
  const tab: Record<string, Record<string, [number, number]>> = {};
  for (const c of cheats) {
    if (c.mode !== 'weak_copies_strong') continue;
    const k = `share ${c.s} of quizzes`;
    const r = ((tab[k] ??= {})[`W${c.w}`] ??= [0, 0]);
    r[1]++; if (hit(c.same, c.p, l)) r[0]++;
  }
  // any look (W 2..8), per cheat case: the case is identified by its order in the list (6 W rows per case)
  const anyTab: Record<string, [number, number]> = {};
  const byCase = new Map<number, typeof cheats>();
  for (const c of cheats) byCase.set(c.id, [...(byCase.get(c.id) ?? []), c]);
  for (const rows of byCase.values()) {
    if (rows[0].mode !== 'weak_copies_strong') continue;
    const r = (anyTab[`share ${rows[0].s}`] ??= [0, 0]);
    r[1]++; if (rows.some((c) => c.w >= 2 && hit(c.same, c.p, l))) r[0]++;
  }
  // by copied quizzes within the window (how many of the pooled quizzes the pair actually copied on)
  const byCopied: Record<string, [number, number]> = {};
  for (const c of cheats) {
    if (c.mode !== 'weak_copies_strong' || c.w < 2) continue;
    const r = (byCopied[`W${c.w} copied on ${c.copiedQuizzes}`] ??= [0, 0]); r[1]++; if (hit(c.same, c.p, l)) r[0]++;
  }
  const randomPair: Record<string, [number, number]> = {};
  for (const c of cheats) {
    if (c.mode !== 'random' || c.s !== 1) continue;
    const r = (randomPair[`W${c.w}`] ??= [0, 0]); r[1]++; if (hit(c.same, c.p, l)) r[0]++;
  }
  caught[l] = { weakCopiesStrong: tab, anyLook: anyTab, byCopiedQuizzes: byCopied, randomPairAllQuizzes: randomPair };
}
writeFileSync(outFile, JSON.stringify(out, null, 1));
console.log(JSON.stringify({ innocent: inn, anyLook: any }, null, 0));
for (const l of ['high', 'medium']) console.log(l, JSON.stringify((caught[l] as Record<string, unknown>).weakCopiesStrong), JSON.stringify((caught[l] as Record<string, unknown>).anyLook));
