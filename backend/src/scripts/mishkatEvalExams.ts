// Mishkat eval run 2 (owner request, 15 Dec 2026): the LIVE Mishkat7B r3 marks real teacher-marked exam answers it never saw in training:
// the Egyptian secondary-school social-studies short-answer set (Zenodo 10.5281/zenodo.18630360, CC BY 4.0; 22 questions, each with the
// teacher's model answer, student answers and a 0-5 mark = mean of two teachers). 5 questions drawn with a fixed seed, 10 answers each
// spread over the mark range. Marked through the LMS path for a written humanities item: the item's model answer, its content points as
// checklist criteria (rubrics/templates.ts humanities short answer: point_1..n + accuracy + clarity), rubricForMishkat7b, the mishkat7b
// client. Run only by .github/workflows/mishkat-eval-run.yml on branch claude/lms-mishkat-eval-run (never merged). Data downloaded on the
// runner, never committed; the output holds row ids and Mishkat's levels only. One batch, no /warm or /health, no retries, a hard cap. EVAL_DRY=1 only samples.
import fs from 'fs';
import path from 'path';
import { gradeWithMishkat7b, mishkat7bConfig, type Mishkat7bResult } from '../assessment/grading-engine/mishkat7b/client';
import { rubricForMishkat7b } from '../assessment/grading-engine/mishkat7b/merge';
import { rubricFor } from '../assessment/rubrics/templates';
import { parseCsv, rng } from './mishkatEvalRun';

export const SEED = 20261215;
const QUESTIONS = 5, PER_Q = 10;
// Teacher mark bins (0-5, half points) used to spread each question's 10 answers: 2 per bin, shortfall filled at random.
const BINS: [number, number][] = [[0, 1], [1.5, 2.5], [3, 3.5], [4, 4.5], [5, 5]];
const CALL_TIMEOUT_MS = 120_000, FIRST_TIMEOUT_MS = 420_000, SCORING_CAP_MS = 15 * 60_000;
// The dataset publishes no question text: the stem says what the item is, and the teacher's model answer goes as the model answer.
const STEM = 'سؤال من امتحان الدراسات الاجتماعية (التاريخ) للصف الثالث الثانوي. أجب إجابة قصيرة.';

const shuffle = <T>(xs: T[], r: () => number): T[] => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

/** The model answer's content points: split on commas (Arabic or Latin); a piece under 2 words joins the previous point. */
export function pointsOf(model: string): string[] {
  const out: string[] = [];
  for (const raw of model.replace(/[.。]\s*$/, '').split(/\s*[,،]\s*/)) {
    const p = raw.trim().replace(/^و\s+/, '');
    if (!p) continue;
    if (out.length && p.split(/\s+/).length < 2) out[out.length - 1] += ` ${p}`; else out.push(p);
  }
  return out.length ? out : [model.trim()];
}

export interface Row { row: number; q: string; model: string; answer: string; mark: number }
/** Valid rows (non-empty answer, mark 0-5), one per distinct answer text per question; texts given different marks are dropped. */
export function cleanRows(all: Record<string, string>[]): Row[] {
  const byKey = new Map<string, Row[]>();
  all.forEach((x, i) => {
    const mark = Number(x.degree), answer = (x.StudentAnswer ?? '').trim();
    if (!answer || x.degree === '' || !Number.isFinite(mark) || mark < 0 || mark > 5) return;
    const k = `${x.id}\u0000${answer}`;
    byKey.set(k, [...(byKey.get(k) ?? []), { row: i + 2, q: x.id, model: x.TeacherAnswer.trim(), answer, mark }]);   // row: CSV line number
  });
  return [...byKey.values()].filter((g) => new Set(g.map((r) => r.mark)).size === 1).map((g) => g[0]);
}

export function drawSample(rows: Row[], seed = SEED): { questions: string[]; picked: Row[] } {
  const r = rng(seed);
  const qs = [...new Set(rows.map((x) => x.q))].sort((a, b) => Number(a) - Number(b));
  const questions = shuffle(qs, r).slice(0, QUESTIONS).sort((a, b) => Number(a) - Number(b));
  const picked: Row[] = [];
  for (const q of questions) {
    const pool = rows.filter((x) => x.q === q), take: Row[] = [];
    for (const [lo, hi] of BINS) take.push(...shuffle(pool.filter((x) => x.mark >= lo && x.mark <= hi), r).slice(0, PER_Q / BINS.length));
    take.push(...shuffle(pool.filter((x) => !take.includes(x)), r).slice(0, PER_Q - take.length));
    picked.push(...take.sort((a, b) => a.row - b.row));
  }
  return { questions, picked };
}

async function main() {
  const out = process.env.EVAL_OUT ?? 'mishkat-eval';
  fs.mkdirSync(out, { recursive: true });
  const rows = cleanRows(parseCsv(fs.readFileSync(process.env.EVAL_EXAMS_CSV ?? 'dataset.csv', 'utf8')));
  const { questions, picked } = drawSample(rows);
  const rubricOf = new Map(questions.map((q) => {
    const model = picked.find((x) => x.q === q)!.model;
    const tmpl = rubricFor('humanities', 'short_answer', 'ar', { points: pointsOf(model) })!;
    return [q, rubricForMishkat7b(tmpl.criteria)];
  }));
  fs.writeFileSync(path.join(out, 'sample2.json'), JSON.stringify({ seed: SEED, questions, rows: picked.map((x) => ({ row: x.row, q: x.q, mark: x.mark })),
    rubrics: Object.fromEntries([...rubricOf].map(([q, rb]) => [q, rb.map((c) => ({ id: c.id, max: Math.max(...c.levels.map((l) => l.points)) }))])) }, null, 1));
  console.log(`data: ${rows.length} clean answers; seed ${SEED}; questions ${questions.join(',')}; answers ${picked.length}`);
  for (const q of questions) console.log(`q${q}: ${rubricOf.get(q)!.map((c) => c.id).join(' ')} | marks ${picked.filter((x) => x.q === q).map((x) => x.mark).join(',')}`);
  if (process.env.EVAL_DRY === '1') return;

  if (!mishkat7bConfig()) throw new Error('Mishkat is not configured');
  // No /warm and no /health (owner, 15 Dec): the first answer goes alone with a long timeout and rides the cold start; the rest follow
  // back to back. Each call goes through the LMS client; a fetch wrapper only records, on a failed call, the HTTP status and the first
  // 200 characters of the reply (e.g. a disabled Modal workspace), never the request.
  const conc = Math.max(1, Math.min(8, Number(process.env.EVAL_CONCURRENCY ?? 4)));
  const queue = [...picked], results: Record<string, unknown>[] = [], s0 = Date.now();
  const one = async (x: Row, timeoutMs: number) => {
    if (Date.now() - s0 > SCORING_CAP_MS) { results.push({ row: x.row, q: x.q, status: 'skipped_cap' }); return; }
    const st = Date.now();
    let detail = '';
    const fetchImpl: typeof fetch = async (u, init) => {
      try {
        const res = await fetch(u, init);
        if (!res.ok) detail = `HTTP ${res.status}: ${(await res.clone().text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200)}`;
        return res;
      } catch (e) { detail = `fetch: ${e instanceof Error ? `${e.name} ${String((e as { cause?: { code?: string } }).cause?.code ?? '')}` : 'error'}`; throw e; }
    };
    const m: Mishkat7bResult = await gradeWithMishkat7b({ lang: 'ar', type: 'short_answer', subject: 'social_studies', grade_level: 12, question: STEM, model_answer: x.model, rubric: rubricOf.get(x.q)!, answer: x.answer }, { timeoutMs, fetchImpl });
    const ms = Date.now() - st;
    if (m.status === 'ok') {
      results.push({ row: x.row, q: x.q, status: 'ok', version: m.version, ms, serverMs: m.serverMs, startedSec: Math.round((st - s0) / 1000), criteria: m.criteria });
      console.log(`row ${x.row} q${x.q}: ok ${ms} ms ${m.criteria.map((c) => `${c.id}=${c.level}@${c.confidence}`).join(' ')}`);
    } else {
      results.push({ row: x.row, q: x.q, status: 'unavailable', reason: m.reason, detail, ms, startedSec: Math.round((st - s0) / 1000) });
      console.log(`row ${x.row} q${x.q}: unavailable (${m.reason}) ${ms} ms ${detail}`);
    }
  };
  await one(queue.shift()!, FIRST_TIMEOUT_MS);
  const firstSec = Math.round((Date.now() - s0) / 1000);
  const worker = async () => { for (let x = queue.shift(); x; x = queue.shift()) await one(x, CALL_TIMEOUT_MS); };
  await Promise.all(Array.from({ length: conc }, worker));
  const ok = results.filter((r) => r.status === 'ok').length;
  const version = (results.find((r) => r.status === 'ok') as { version?: string } | undefined)?.version;
  const summary = { seed: SEED, questions, n: picked.length, ok, failed: results.length - ok, concurrency: conc, firstAnswerSec: firstSec, version, scoringSec: Math.round((Date.now() - s0) / 1000), startedUtc: new Date(s0).toISOString(), endedUtc: new Date().toISOString() };
  fs.writeFileSync(path.join(out, 'results2.json'), JSON.stringify({ summary, results: results.sort((a, b) => Number(a.row) - Number(b.row)) }, null, 1));
  console.log(`summary: ${JSON.stringify(summary)}`);
}

if (require.main === module) main().catch((e) => { console.error(`failed: ${e instanceof Error ? e.message : String(e)}`); process.exit(1); });
