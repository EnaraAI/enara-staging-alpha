// Accuracy of semantic_similarity (backend/src/examIntegrity/mishkat/similarity.ts, the shipped code) on real written answers.
//   innocent: every pair of answers in the classes built by prep_written.py (real students writing on their own);
//   copying:  each DeepSeek copy (gen_cheats.mjs) takes the copier's place in the class; the (classmate, copy) pair should be raised,
//             and the copy's pairs with everyone else are innocent "third party" pairs (they must not be raised either).
// Writes every pair's features; sweep_score.py then picks thresholds on "dev" questions and reports them on "test" questions.
// Usage (from backend/): npx tsx ../research/anti-cheat/eval_written.ts <written.json> <jobs.json> <copies.json|-> <emb prefix> <out.json> [<thresholds.json>]
// With a thresholds file ({"ar": SimilarityThresholds, "en": ...}, e.g. thresholds.json next to this script) every row also gets the
// level the shipped code gives it ("" when none), for the final numbers (summary_written.py).
import { createHash } from 'crypto';
import { readFileSync, writeFileSync } from 'fs';
import { comparePairs, sharedMaterial, type PairResult, type SimAnswer, type SimilarityThresholds } from '../../backend/src/examIntegrity/mishkat/similarity';

const [wFile, jobsFile, copiesFile, embPrefix, outFile, thrFile] = process.argv.slice(2);
const idx = JSON.parse(readFileSync(`${embPrefix}.json`, 'utf8')) as { dim: number; keys: string[] };
const buf = readFileSync(`${embPrefix}.f32`);
const M = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
const row = new Map(idx.keys.map((k, i) => [k, i]));
const vec = (t: string) => {
  const i = row.get(createHash('sha1').update(t, 'utf8').digest('hex'));
  return i === undefined ? null : M.subarray(i * idx.dim, (i + 1) * idx.dim);
};
const THR = thrFile ? (JSON.parse(readFileSync(thrFile, 'utf8')).semantic_similarity as Record<string, SimilarityThresholds>) : null;
const thr = (lang: string): SimilarityThresholds => THR?.[lang] ?? { rareWeight: 0.25, bands: [] };
type Cls = { id: string; lang: string; source: string; kind: string; split: string; question: string; reference: string | null; sourceText: string | null; answers: { id: string; student: string; text: string }[] };
const classes = (JSON.parse(readFileSync(wFile, 'utf8')).classes as Cls[]);
const byId = new Map(classes.map((c) => [c.id, c]));
type Row = (string | number)[];
const cols = (c: Cls, p: PairResult): Row => [c.id, c.lang, c.kind, c.split, +p.cos.toFixed(4), +p.excess.toFixed(4), +p.lex.toFixed(3), Math.min(...p.words), p.a, p.b, +p.rare.toFixed(4), +p.rareExcess.toFixed(4), +p.margin.toFixed(4), +p.score.toFixed(4), p.strength ?? ''];
const innocent: Row[] = [];
let missing = 0;
const toSim = (c: Cls) => c.answers.map((a) => { const v = vec(a.text); if (!v) missing++; return v ? { id: a.id, studentId: a.student, text: a.text, vec: v } : null; }).filter((x): x is SimAnswer => !!x);
const sharedOf = new Map<string, ReturnType<typeof sharedMaterial>>();
for (const c of classes) {
  const shared = sharedMaterial([c.question, c.reference, c.sourceText]);
  sharedOf.set(c.id, shared);
  for (const p of comparePairs(toSim(c), shared, thr(c.lang))) innocent.push(cols(c, p));
}
console.log(`innocent pairs ${innocent.length} (answers without an embedding: ${missing})`);

const positives: Row[] = []; const third: Row[] = [];
if (copiesFile !== '-') {
  const jobs = new Map((JSON.parse(readFileSync(jobsFile, 'utf8')).jobs as { id: string; classId: string; sourceAnswerId: string; copierAnswerId: string }[]).map((j) => [j.id, j]));
  const copies = JSON.parse(readFileSync(copiesFile, 'utf8')).copies as { jobId: string; level: string; text: string }[];
  for (const cp of copies) {
    const j = jobs.get(cp.jobId); if (!j) continue;
    const c = byId.get(j.classId); if (!c) continue;
    const v = vec(cp.text); if (!v) { missing++; continue; }
    const copier = c.answers.find((a) => a.id === j.copierAnswerId)!;
    const copyId = `${j.copierAnswerId}#${cp.level}`;
    const answers = toSim({ ...c, answers: c.answers.filter((a) => a.id !== j.copierAnswerId) });
    answers.push({ id: copyId, studentId: copier.student, text: cp.text, vec: v });
    for (const p of comparePairs(answers, sharedOf.get(c.id)!, thr(c.lang), { only: (x, y) => x.id === copyId || y.id === copyId })) {
      if (p.a === j.sourceAnswerId || p.b === j.sourceAnswerId) positives.push([...cols(c, p), cp.level, cp.jobId]); else third.push(cols(c, p));
    }
  }
  console.log(`copy pairs ${positives.length}, third-party pairs ${third.length}`);
}
writeFileSync(outFile, JSON.stringify({ embedding: embPrefix.split('/').pop(), columns: ['cls', 'lang', 'kind', 'split', 'cos', 'excess', 'lex', 'minWords', 'a', 'b', 'rare', 'rareExcess', 'margin', 'score', 'strength'], positiveColumns: ['level', 'job'],
  innocent, third, positives }));
console.log('written', outFile);
