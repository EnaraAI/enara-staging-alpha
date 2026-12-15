// Mishkat partial credit, step 2 (owner GO 15 Dec 2026, PLAN_PARTIAL_CREDIT_2.md): the EVALUATION requests for the offline comparison of r3
// and the new adapter (deploy/lms-test/mishkat-partial/partial_ft.py evaluate). Built with exactly the code the live runs used, so the
// offline prompts match runs 1 and 5 byte for byte:
//   points  run 5's per-point requests (mishkatEvalProb.ts requestFor, variants v1/v2/v3) for the test 50 and the 100 tuning answers;
//   qaes    run 1's request for the same 50 QAES essays (mishkatEvalRun.ts: the language-essay template through rubricForMishkat7b).
// Evaluation only: these files live on the Actions runner and are passed to Modal as call arguments (never stored on a volume, never
// committed). items.json keeps ids and teacher marks only (no text), for the metrics.
import fs from 'fs';
import path from 'path';
import { cleanRows, drawSample as drawExams, pointsOf, type Row } from './mishkatEvalExams';
import { drawTuning } from './mishkatEvalPartial';
import { requestFor } from './mishkatEvalProb';
import { drawSample as drawQaes, parseCsv, TASKS } from './mishkatEvalRun';
import { rubricForMishkat7b } from '../assessment/grading-engine/mishkat7b/merge';
import { rubricFor } from '../assessment/rubrics/templates';

function main() {
  const out = process.env.EVAL_OUT ?? 'partial-eval';
  fs.mkdirSync(out, { recursive: true });
  const rows = cleanRows(parseCsv(fs.readFileSync(process.env.EVAL_EXAMS_CSV ?? 'exams.csv', 'utf8')));
  const test = drawExams(rows), tune = drawTuning(rows, test.questions);
  if (test.picked.slice(0, 10).map((x) => x.row).join(',') !== '641,717,723,733,735,781,782,786,848,868') throw new Error('the test sample differs from run 49522346810');
  const items = [...test.picked.map((x: Row) => ({ ...x, set: 'test' as const })), ...tune.picked.map((x: Row) => ({ ...x, set: 'tune' as const }))].map((x) => ({ ...x, points: pointsOf(x.model) }));
  const pts: string[] = [];
  for (const it of items) it.points.forEach((_, k) => (['v1', 'v2', 'v3'] as const).forEach((v) => pts.push(JSON.stringify({ id: `${it.set}:${it.row}:${k}:${v}`, req: requestFor(v, it, k) }))));
  fs.writeFileSync(path.join(out, 'points.jsonl'), pts.join('\n') + '\n');
  fs.writeFileSync(path.join(out, 'items.json'), JSON.stringify(items.map((it) => ({ set: it.set, row: it.row, q: it.q, mark: it.mark, n: it.points.length })), null, 1));

  const scores = parseCsv(fs.readFileSync(process.env.EVAL_QAES_CSV ?? 'QAES_trait_scores.csv', 'utf8'));
  const texts = parseCsv(fs.readFileSync(process.env.EVAL_TEXT_CSV ?? 'dataset.csv', 'utf8'));
  const textOf = new Map(texts.map((x) => [x.essay_id, x]));
  const { ids } = drawQaes(scores);
  if (ids.slice(0, 5).join(',') !== '3,4,17,19,21') throw new Error('the QAES sample differs from run 49517163828');
  const rubric = rubricForMishkat7b(rubricFor('language', 'essay', 'ar')!.criteria);
  const q = ids.map((id) => { const t = textOf.get(id)!; return JSON.stringify({ id, req: { lang: 'ar', type: 'essay', subject: 'arabic', grade_level: 12, question: TASKS[t.essay_set] ?? '', rubric, answer: t.text } }); });
  fs.writeFileSync(path.join(out, 'qaes.jsonl'), q.join('\n') + '\n');
  console.log(`points: ${items.length} answers, ${pts.length} requests; qaes: ${q.length} essays; rubric ${rubric.map((c) => c.id).join(',')}`);
}

main();
