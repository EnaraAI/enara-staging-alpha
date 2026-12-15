// Mishkat eval run 5 (owner GO, 15 Dec 2026: partial credit by Mishkat ALONE, no DeepSeek; PLAN_PARTIAL_CREDIT_2.md step 1, no training).
// The live Mishkat r3 (mishkat-allam, only CALLED, never changed) is asked about each content point on its own, and we keep its probability
// that the point is present: for a 0/1 criterion the service's confidence is the chosen digit's probability renormalised over {0, 1}
// (deploy/modal/mishkat-allam/app.py read_output), so P(1) = confidence when level 1, else 1 - confidence.
// Prompt variants (all on tuning AND test in this one batch; the variant and every cutoff are chosen later on the TUNING set only):
//   v1  as run 4's method A: the point as the criterion title, the template levels, the point as the model answer;
//   v2  a clear wording of the point and of the two levels, the FULL model answer as context;
//   v3  v2's wording, the point alone as the model answer.
// The dataset has no question text, so the stem stays run 2's generic one (no real stem exists to add).
// Data: run 4's samples (test = run 2's 50 answers; tuning = 10 other questions x 10, seed 20261216). One cold start (the first call alone,
// 420 s), then 16 at a time on one container; no retries, no /health or /warm. Any workspace-limit or disabled reply stops everything.
// Output: row ids, point numbers, levels, confidences, times; never answer text. Run only by .github/workflows/mishkat-eval-run.yml.
import fs from 'fs';
import path from 'path';
import { cleanRows, drawSample, pointsOf, type Row } from './mishkatEvalExams';
import { drawTuning } from './mishkatEvalPartial';
import { parseCsv } from './mishkatEvalRun';

const STEM = 'سؤال من امتحان الدراسات الاجتماعية (التاريخ) للصف الثالث الثانوي. أجب إجابة قصيرة.';
const VARIANTS = ['v1', 'v2', 'v3'] as const;
type Variant = (typeof VARIANTS)[number];
interface Item { set: 'test' | 'tune'; row: number; q: string; mark: number; model: string; answer: string; points: string[] }
const scrub = (s: string) => s.replace(/(Bearer\s+\S+|wk-\w+|ws-\w+|[0-9a-fA-F]{40,})/g, '[x]').replace(/\s+/g, ' ').slice(0, 200);

export function requestFor(v: Variant, it: Item, k: number) {
  const p = it.points[k];
  const rubric = v === 'v1'
    ? [{ id: 'point_1', title: p, levels: [{ points: 0, descriptor: 'ناقصة أو خاطئة' }, { points: 1, descriptor: 'مذكورة بشكل صحيح' }] }]
    : [{ id: 'point_1', title: `النقطة: ${p}`, levels: [{ points: 0, descriptor: 'الإجابة لا تذكر هذه النقطة ولا معناها' }, { points: 1, descriptor: 'الإجابة تذكر هذه النقطة أو معناها، ولو بكلمات أخرى أو باختصار' }] }];
  return { lang: 'ar' as const, type: 'short_answer' as const, subject: 'social_studies', grade_level: 12, question: STEM, model_answer: v === 'v2' ? it.model : p, rubric, answer: it.answer };
}

async function main() {
  const out = process.env.EVAL_OUT ?? 'mishkat-eval';
  fs.mkdirSync(out, { recursive: true });
  const rows = cleanRows(parseCsv(fs.readFileSync(process.env.EVAL_EXAMS_CSV ?? 'dataset.csv', 'utf8')));
  const test = drawSample(rows), tune = drawTuning(rows, test.questions);
  if (test.picked.slice(0, 10).map((x) => x.row).join(',') !== '641,717,723,733,735,781,782,786,848,868') throw new Error('the test sample differs from run 49522346810');
  const items: Item[] = [...test.picked.map((x: Row) => ({ ...x, set: 'test' as const })), ...tune.picked.map((x: Row) => ({ ...x, set: 'tune' as const }))].map((x) => ({ ...x, points: pointsOf(x.model) }));
  const jobs = items.flatMap((it) => it.points.flatMap((_, k) => VARIANTS.map((v) => ({ it, k, v }))));
  console.log(`items ${items.length}; calls ${jobs.length} (${VARIANTS.length} variants)`);
  if (process.env.EVAL_DRY === '1') { console.log(JSON.stringify(requestFor('v2', items[0], 0)).slice(0, 600)); return; }

  const { gradeWithMishkat7b, mishkat7bConfig } = await import('../assessment/grading-engine/mishkat7b/client');
  if (!mishkat7bConfig()) throw new Error('Mishkat is not configured');
  const res = new Map<string, { v: Variant; k: number; level: number | null; conf: number | null; p1: number | null; ms: number; err?: string }[]>();
  let stop = '';
  const s0 = Date.now(), cap = 25 * 60_000;
  const one = async (j: (typeof jobs)[number], timeoutMs: number) => {
    const key = `${j.it.set}:${j.it.row}`;
    if (!res.has(key)) res.set(key, []);
    if (stop || Date.now() - s0 > cap) { res.get(key)!.push({ v: j.v, k: j.k, level: null, conf: null, p1: null, ms: 0, err: stop ? 'skipped_stop' : 'skipped_cap' }); return; }
    let detail = '';
    const fetchImpl: typeof fetch = async (u, init) => {
      try { const r = await fetch(u, init); if (!r.ok) detail = `HTTP ${r.status}: ${scrub(await r.clone().text().catch(() => ''))}`; return r; } catch (e) { detail = `fetch ${e instanceof Error ? e.name : 'error'}`; throw e; }
    };
    const st = Date.now();
    const m = await gradeWithMishkat7b(requestFor(j.v, j.it, j.k), { timeoutMs, fetchImpl });
    const c = m.status === 'ok' ? m.criteria.find((x) => x.id === 'point_1') : undefined;
    const level = c?.level ?? null, conf = typeof c?.confidence === 'number' ? c.confidence : null;
    const p1 = level === null || conf === null ? null : Math.round((level >= 1 ? conf : 1 - conf) * 1000) / 1000;
    res.get(key)!.push({ v: j.v, k: j.k, level, conf, p1, ms: Date.now() - st, ...(m.status === 'ok' ? {} : { err: `${m.reason} ${detail}`.trim() }) });
    if (m.status !== 'ok') {
      console.log(`${key} p${j.k + 1} ${j.v}: unavailable ${m.reason} ${detail}`);
      if (/disabled|limit|billing|quota|HTTP 402|HTTP 429/i.test(detail)) { stop = detail; console.log(`STOP: workspace limit or disabled reply: ${detail}`); }
    }
  };
  const queue = [...jobs];
  await one(queue.shift()!, 420_000);
  const firstSec = Math.round((Date.now() - s0) / 1000);
  const worker = async () => { for (let j = queue.shift(); j; j = queue.shift()) await one(j, 120_000); };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(16, Number(process.env.EVAL_CONCURRENCY ?? 16))) }, worker));
  const results = items.map((it) => ({ set: it.set, row: it.row, q: it.q, mark: it.mark, n: it.points.length, calls: (res.get(`${it.set}:${it.row}`) ?? []).sort((a, b) => a.k - b.k || a.v.localeCompare(b.v)) }));
  const flat = results.flatMap((r) => r.calls);
  const summary = { calls: jobs.length, ok: flat.filter((c) => c.p1 !== null).length, failed: flat.filter((c) => c.p1 === null).length, stoppedBy: stop || null, firstCallSec: firstSec, totalSec: Math.round((Date.now() - s0) / 1000), startedUtc: new Date(s0).toISOString(), endedUtc: new Date().toISOString() };
  fs.writeFileSync(path.join(out, 'results5P.json'), JSON.stringify({ summary, results }, null, 1));
  console.log(`summary: ${JSON.stringify(summary)}`);
}

if (require.main === module) main().catch((e) => { console.error(`failed: ${e instanceof Error ? e.message : String(e)}`); process.exit(1); });
