// Accuracy of mcq_copying (backend/src/examIntegrity/mishkat/mcqCopying.ts, the shipped code) on real classes.
//   innocent: every pair of real classmates in the Eedi exams (prep_mcq.py), and the lms-test demo schools' seeded results;
//   cheating: in each exam one weaker student copies a share f of their answers from a stronger classmate (and one random pair),
//             f in {0.3, 0.5, 0.8, 1.0}. Only the copied items change; everything else is the real class.
// Thresholds are chosen on the "dev" quizzes and reported on the "test" quizzes (different quizzes).
// Usage (from backend/): npx tsx ../research/anti-cheat/eval_mcq.ts <mcq_eedi.json> <out.json>
import { readFileSync, writeFileSync } from 'fs';
import { mcqPairs, type McqExamInput, type McqThresholds } from '../../backend/src/examIntegrity/mishkat/mcqCopying';
import { seedExams } from './seed_exams';

const [inFile, outFile] = process.argv.slice(2);
let seed = 12345;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
type Exam = McqExamInput & { id: string; split: string };
const exams = (JSON.parse(readFileSync(inFile, 'utf8')).exams as Exam[]);
const ALPHA = Number(process.env.AC_ALPHA ?? 1);
const MODEL = (process.env.AC_MODEL ?? 'esa') as 'esa' | 'joint';
const ALL: McqThresholds = { alpha: ALPHA, model: MODEL, levels: [] };
const FRACTIONS = [0.3, 0.5, 0.8, 1.0];

interface PairRow { split: string; same: number; lp: number } // lp: log10 of the adjusted p
const innocentPairs: PairRow[] = [];
// per innocent student-exam: the pairs they are in (index range into innocentPairs is not contiguous, so keep their rows)
const studentRows: { split: string; rows: { same: number; lp: number }[] }[] = [];
const cheats: { split: string; f: number; mode: string; same: number; lp: number; sourceWrongCopied: number }[] = [];
const lp = (p: number) => Math.log10(Math.max(p, 1e-300));

function score(e: McqExamInput, s: { answers: Record<string, unknown> }) { return e.items.filter((q) => String(s.answers[q]) === String(e.correct[q])).length; }

for (const e of exams) {
  const pairs = mcqPairs(e, ALL);
  const per = new Map<string, { same: number; lp: number }[]>();
  for (const p of pairs) {
    const row = { same: p.sameWrong, lp: lp(p.pAdj) };
    innocentPairs.push({ split: e.split, ...row });
    for (const id of [p.a, p.b]) per.set(id, [...(per.get(id) ?? []), row]);
  }
  for (const rows of per.values()) studentRows.push({ split: e.split, rows });
  // cheating cases
  const ranked = [...e.students].sort((x, y) => score(e, x) - score(e, y));
  const half = Math.floor(ranked.length / 2);
  for (const mode of ['weak_copies_strong', 'random']) {
    const f = FRACTIONS[Math.floor(rnd() * FRACTIONS.length)];
    let C, S;
    if (mode === 'weak_copies_strong') { C = ranked[Math.floor(rnd() * half)]; S = ranked[half + Math.floor(rnd() * (ranked.length - half))]; }
    else { C = e.students[Math.floor(rnd() * e.students.length)]; do { S = e.students[Math.floor(rnd() * e.students.length)]; } while (S === C); }
    const copied = e.items.filter(() => rnd() < f);
    const newC = { id: `${C.id}#copy`, answers: { ...C.answers } };
    let sourceWrongCopied = 0;
    for (const q of copied) { newC.answers[q] = S.answers[q]; if (S.answers[q] != null && String(S.answers[q]) !== String(e.correct[q])) sourceWrongCopied++; }
    const ex2 = { ...e, students: e.students.map((s) => (s === C ? newC : s)) };
    const p = mcqPairs(ex2, ALL).find((x) => (x.a === newC.id && x.b === S.id) || (x.b === newC.id && x.a === S.id))!;
    cheats.push({ split: e.split, f, mode, same: p.sameWrong, lp: lp(p.pAdj), sourceWrongCopied });
  }
}

// demo schools (lms-test seed): innocent only
const seedRows: { exam: string; lang: string; same: number; lp: number }[] = [];
for (const e of seedExams()) for (const p of mcqPairs(e, ALL)) seedRows.push({ exam: e.id, lang: e.lang, same: p.sameWrong, lp: lp(p.pAdj) });

// sweep
const grid: { minSame: number; maxLp: number }[] = [];
for (const minSame of [2, 3, 4, 5, 6]) for (const maxLp of [-1, -2, -3, -4, -5, -6]) grid.push({ minSame, maxLp });
const hit = (r: { same: number; lp: number }, g: { minSame: number; maxLp: number }) => r.same >= g.minSame && r.lp <= g.maxLp;
const sweep = grid.map((g) => {
  const res: Record<string, unknown> = { ...g };
  for (const split of ['dev', 'test']) {
    const ip = innocentPairs.filter((r) => r.split === split);
    const st = studentRows.filter((r) => r.split === split);
    const ch = cheats.filter((r) => r.split === split);
    res[split] = {
      pairs: ip.length, pairFlags: ip.filter((r) => hit(r, g)).length,
      students: st.length, studentFlags: st.filter((s) => s.rows.some((r) => hit(r, g))).length,
      cheats: ch.length, detected: ch.filter((r) => hit(r, g)).length,
      byF: Object.fromEntries(FRACTIONS.map((f) => { const c = ch.filter((r) => r.f === f); return [f, [c.filter((r) => hit(r, g)).length, c.length]]; })),
      byMode: Object.fromEntries(['weak_copies_strong', 'random'].map((m) => { const c = ch.filter((r) => r.mode === m); return [m, [c.filter((r) => hit(r, g)).length, c.length]]; })),
      copyable: (() => { const c = ch.filter((r) => r.sourceWrongCopied >= 3); return [c.filter((r) => hit(r, g)).length, c.length]; })(),
    };
  }
  res.seed = { pairs: seedRows.length, flags: seedRows.filter((r) => hit(r, g)).length };
  return res;
});
writeFileSync(outFile, JSON.stringify({ alpha: ALPHA, model: MODEL, exams: exams.length, seedExams: new Set(seedRows.map((r) => r.exam)).size, seedPairs: seedRows.length, sweep }, null, 1));
for (const s of sweep) {
  const d = s.dev as Record<string, number>, t = s.test as Record<string, number>;
  console.log(`minSame ${s.minSame} p<=1e${s.maxLp}: dev students ${d.studentFlags}/${d.students} detect ${d.detected}/${d.cheats} | test students ${t.studentFlags}/${t.students} detect ${t.detected}/${t.cheats} | seed ${(s.seed as Record<string, number>).flags}`);
}
