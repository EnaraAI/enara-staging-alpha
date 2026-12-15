// Mishkat short answers vs DeepSeek (owner go 15 Dec 2026, 6:16 PM Cairo; PLAN_SA.md step 3): the DeepSeek baselines, ONCE each, on the
// SAME 500 test answers (mishkatSaSplit.ts). Nothing from here is ever used to train Mishkat. No Anthropic: no Anthropic key is set and
// no fallback is allowed. Mishkat is never called.
//   B     run 4's method B, byte for byte (mishkatEvalPartial.ts B_SYSTEM, B_FORMS): one DeepSeek chat call per answer through tutor-relay
//         listing the model answer's points, a yes/no per point, temperature 0. An answer with NO reply (network error, timeout, HTTP
//         502/503/504) is retried once; a judged answer never is.
//   v3b   the live engine (gradeOpenAnswer: two runs, combined; lms-test's ENARA_ENGINE_V2 without the Mishkat switches) on the item as
//         the LMS holds it: humanities short answer, the model answer as solution, its points as the checklist (point_1..n + accuracy +
//         clarity). Answers go in a seeded random order, so a run stopped by the engine's own spend bound is still a random subset.
// A spend guard reads Modal's bill (today, whole workspace) before each method and every 25 answers, and stops at EVAL_SPEND_STOP_USD.
// The relay key is derived from MAINTENANCE_CI_TOKEN ("tutor-llm/v1") and never printed. Output: row ids, per-point yes/no, criterion
// points, usage; never answer text. Run only by .github/workflows/mishkat-sa-train.yml on claude/lms-mishkat-sa-train (never merged).
import { createHmac } from 'crypto';
import fs from 'fs';
import path from 'path';
import { cleanRows, pointsOf } from './mishkatEvalExams';
import { B_FORMS, B_SYSTEM, LMS_TEST_V2, MODEL, RELAY, SpendGuard } from './mishkatEvalPartial';
import { parseCsv, rng } from './mishkatEvalRun';
import { saSplit } from './mishkatSaSplit';

const STEM = 'سؤال من امتحان الدراسات الاجتماعية (التاريخ) للصف الثالث الثانوي. أجب إجابة قصيرة.';
interface Item { row: number; q: string; mark: number; model: string; answer: string; points: string[]; old50: boolean }
const scrub = (s: string) => s.replace(/(Bearer\s+\S+|wk-\w+|ws-\w+|[0-9a-fA-F]{40,})/g, '[x]').replace(/\s+/g, ' ').slice(0, 200);
const LIMIT_RE = /disabled|spend limit|billing|quota|workspace.*limit/i;

async function methodB(items: Item[], key: string, guard: SpendGuard) {
  let form = 0, prompt = 0, completion = 0, retried = 0, stop = '';
  const results: Record<string, unknown>[] = [], s0 = Date.now(), queue = [...items];
  let done = 0;
  const call = async (user: string) => {
    for (;;) {
      const f = form;
      const r = await fetch(`${RELAY}/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(120_000),
        body: JSON.stringify({ model: MODEL, max_tokens: 400, temperature: 0, messages: [{ role: 'system', content: B_SYSTEM }, { role: 'user', content: user }], ...B_FORMS[f] }) });
      if (r.status === 400 && f < B_FORMS.length - 1) { if (form === f) form++; continue; }
      return r;
    }
  };
  const one = async (it: Item) => {
    const user = `نقاط الإجابة النموذجية:\n${it.points.map((p, i) => `${i + 1}. ${p}`).join('\n')}\n\nإجابة الطالب:\n${it.answer}`;
    const st = Date.now();
    let r: Response | null = null, err = '';
    for (let attempt = 0; attempt < 2 && !r; attempt++) {
      if (attempt) retried++;
      try {
        const x = await call(user);
        if ([502, 503, 504].includes(x.status) && attempt === 0) { err = `HTTP ${x.status}`; continue; }
        r = x;
      } catch (e) { err = `fetch ${e instanceof Error ? e.name : 'error'}`; }
    }
    if (!r) { results.push({ row: it.row, q: it.q, status: 'failed', ms: Date.now() - st, err }); return; }
    if (!r.ok) {
      const body = scrub(await r.text().catch(() => ''));
      if (LIMIT_RE.test(body) || r.status === 402) { stop = `HTTP ${r.status}: ${body}`; console.log(`STOP: workspace limit or disabled reply: ${stop}`); }
      results.push({ row: it.row, q: it.q, status: 'failed', ms: Date.now() - st, err: `HTTP ${r.status}: ${body}` }); return;
    }
    const j = (await r.json()) as { choices?: { message?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
    prompt += j.usage?.prompt_tokens ?? 0; completion += j.usage?.completion_tokens ?? 0;
    const txt = j.choices?.[0]?.message?.content ?? '';
    let v: (number | null)[] = it.points.map(() => null);
    try {
      const o = JSON.parse(txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1)) as { points?: { n?: number; present?: boolean }[] };
      v = it.points.map((_, i) => { const x = o.points?.find((y) => Number(y.n) === i + 1); return typeof x?.present === 'boolean' ? (x.present ? 1 : 0) : null; });
    } catch { /* unreadable: nulls */ }
    results.push({ row: it.row, q: it.q, status: v.every((x) => x !== null) ? 'ok' : 'unreadable', ms: Date.now() - st, points: v, usage: j.usage });
  };
  const worker = async () => {
    for (let it = queue.shift(); it; it = queue.shift()) {
      if (guard.stopped || stop) { results.push({ row: it.row, q: it.q, status: 'skipped_stop' }); continue; }
      await one(it);
      if (++done % 25 === 0) await guard.check(`B after ${done} answers`);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  const summary = { answers: items.length, ok: results.filter((r) => r.status === 'ok').length, retriedNoReply: retried, promptTokens: prompt, completionTokens: completion,
    reasoningForm: Object.keys(B_FORMS[form])[0] ?? 'default', totalSec: Math.round((Date.now() - s0) / 1000), stoppedBySpendGuard: guard.stopped, stoppedByLimitReply: stop || null };
  console.log(`B: ${JSON.stringify(summary)}`);
  return { summary, results: results.sort((x, y) => Number(x.row) - Number(y.row)) };
}

async function methodV3b(items: Item[], guard: SpendGuard) {
  const { setAiCallGuard } = await import('../services/aiJson');
  const { deepseekReady } = await import('../services/llmProvider');
  const { gradeOpenAnswer } = await import('../assessment/grading-engine/open');
  const { rubricFor } = await import('../assessment/rubrics/templates');
  if (!deepseekReady()) throw new Error('the relay is not configured');
  const bound = Number(process.env.EVAL_V3B_BOUND_USD ?? 2);   // the engine's own estimate at list prices (run 3: real spend was about a quarter)
  let calls = 0, estUsd = 0, refused = 0, done = 0, stop = '';
  setAiCallGuard({
    reserve: () => { if (estUsd >= bound || guard.stopped || stop) { refused++; throw new Error('spend bound reached'); } calls++; return String(calls); },
    settle: (_t, cost) => { estUsd += cost ?? 0; },
  });
  const r = rng(20261221);
  const queue = [...items].map((x) => ({ x, k: r() })).sort((a, b) => a.k - b.k).map((o) => o.x);
  const results: Record<string, unknown>[] = [], s0 = Date.now();
  const worker = async () => {
    for (let it = queue.shift(); it; it = queue.shift()) {
      if (estUsd >= bound || guard.stopped || stop) { results.push({ row: it.row, q: it.q, status: 'skipped_bound' }); continue; }
      const rubric = rubricFor('humanities', 'short_answer', 'ar', { points: it.points })!;
      const maxByCriterion = Object.fromEntries(rubric.criteria.map((c) => [c.id, c.maxPoints]));
      const st = Date.now();
      try {
        const g = await gradeOpenAnswer({
          attempt: { id: `sa-${it.row}` }, item: { questionId: `exams-q${it.q}`, stem: STEM, type: 'short_answer', domain: 'humanities', language: 'ar', solution: it.model, points: it.points },
          answer: it.answer, uiLanguage: 'ar', maxByCriterion, modelReady: true, options: { store: false, allowFallback: false },
        });
        const ok = g.grader !== 'none' && g.criterionScores.length > 0;
        const errs = (g.runs ?? []).map((x) => (x.error ? String(x.error).slice(0, 160) : '')).filter(Boolean);
        if (errs.some((e) => LIMIT_RE.test(e))) { stop = errs.join(' | '); console.log(`STOP: workspace limit or disabled reply: ${scrub(stop)}`); }
        results.push({ row: it.row, q: it.q, status: ok ? 'ok' : 'failed', ms: Date.now() - st, grader: g.grader, max: maxByCriterion,
          points: Object.fromEntries(g.criterionScores.map((c) => [c.criterionId, c.points])), flagged: g.flagged, errors: errs.map(scrub) });
      } catch (e) { results.push({ row: it.row, q: it.q, status: 'failed', ms: Date.now() - st, error: scrub(e instanceof Error ? e.message : 'error') }); }
      if (++done % 25 === 0) await guard.check(`v3b after ${done} answers (engine estimate $${estUsd.toFixed(3)})`);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  setAiCallGuard(null);
  const summary = { answers: items.length, ok: results.filter((x) => x.status === 'ok').length, skipped: results.filter((x) => x.status === 'skipped_bound').length,
    modelCalls: calls, refusedCalls: refused, engineEstUsd: Math.round(estUsd * 10000) / 10000, boundUsd: bound, stoppedBySpendGuard: guard.stopped, stoppedByLimitReply: stop ? scrub(stop) : null,
    totalSec: Math.round((Date.now() - s0) / 1000) };
  console.log(`v3b: ${JSON.stringify(summary)}`);
  return { summary, results: results.sort((x, y) => Number(x.row) - Number(y.row)) };
}

async function main() {
  const out = process.env.EVAL_OUT ?? 'sa-deepseek';
  fs.mkdirSync(out, { recursive: true });
  const rows = cleanRows(parseCsv(fs.readFileSync(process.env.EVAL_EXAMS_CSV ?? 'exams.csv', 'utf8')));
  const items: Item[] = saSplit(rows).test.map((x) => ({ ...x, points: pointsOf(x.model) }));
  console.log(`test answers: ${items.length} (old 50: ${items.filter((x) => x.old50).length})`);
  if (process.env.EVAL_DRY === '1') return;
  const ci = (process.env.MAINTENANCE_CI_TOKEN ?? '').trim();
  if (ci.length < 32) throw new Error('MAINTENANCE_CI_TOKEN is not set');
  for (const k of ['ANTHROPIC_API_KEY', 'MODEL_FALLBACK_API_KEY', 'TUTOR_LLM_FALLBACK_ENDPOINT', 'TUTOR_LLM_FALLBACK_MODEL', 'TUTOR_LLM_FALLBACK_API_KEY', 'MISHKAT7B_ENDPOINT', 'MISHKAT7B_TOKEN']) delete process.env[k];
  const key = createHmac('sha256', ci).update('tutor-llm/v1').digest('hex');
  Object.assign(process.env, {
    TUTOR_LLM_PROVIDER: 'own', TUTOR_LLM_ENDPOINT: RELAY, TUTOR_LLM_MODEL: MODEL, ENARA_ENGINE_V2: LMS_TEST_V2,
    NODE_ENV: 'test', JWT_SECRET: 'eval-jwt-secret-32-characters-minimum-xx', INGEST_HMAC_SECRET: 'eval-hmac-secret-32-characters-minimum-xx', CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
  });
  const { MongoMemoryServer } = await import('mongodb-memory-server');
  const mongoose = (await import('mongoose')).default;
  const mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri();
  await mongoose.connect(mongo.getUri());
  const guard = new SpendGuard();
  for (const m of (process.env.EVAL_METHODS ?? 'B,v3b').split(',').map((s) => s.trim()).filter(Boolean)) {
    const st = new Date().toISOString();
    await guard.check(`before ${m}`);
    if (guard.stopped) { console.log(`${m}: not started (spend guard)`); fs.writeFileSync(path.join(out, `results-${m}.json`), JSON.stringify({ method: m, notStarted: 'spend guard', guard: guard.reads }, null, 1)); break; }
    const r = m === 'B' ? await methodB(items, key, guard) : m === 'v3b' ? await methodV3b(items, guard) : null;
    if (r) fs.writeFileSync(path.join(out, `results-${m}.json`), JSON.stringify({ method: m, startedUtc: st, endedUtc: new Date().toISOString(), ...r, guard: guard.reads }, null, 1));
    if (guard.stopped || (r?.summary as { stoppedByLimitReply?: string | null } | undefined)?.stoppedByLimitReply) { console.log(`stopping after ${m}`); break; }
  }
  await mongoose.disconnect(); await mongo.stop();
}

main().catch((e) => { console.error(`failed: ${e instanceof Error ? e.message : String(e)}`); process.exit(1); });
