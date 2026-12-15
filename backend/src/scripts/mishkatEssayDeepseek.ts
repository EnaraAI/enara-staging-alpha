// Essay exam, Mishkat vs DeepSeek (owner go, 15 Dec 2026, 6:04 PM UTC; LMS track; branch claude/lms-mishkat-sa-train, never merged): DeepSeek
// marks LAILA's 200 re-check essays ONCE, on exactly the requests r3 was scored on (the stage-1 batch, group laila_test: the LMS Arabic
// essay rubric, 5 traits, levels 0-2). r3 is not called (its scores are reused from run 49600196559). Nothing from here trains Mishkat.
// No Anthropic: no Anthropic key is set and no fallback is allowed.
//   D     a direct per-trait prompt: one DeepSeek chat call per essay through tutor-relay with the rubric's own level descriptions,
//         JSON levels only, temperature 0, reasoning off (B_FORMS). An essay with NO reply (network error, timeout, 502/503/504) is
//         retried once; a judged essay never is.
//   v3b   the live engine (gradeOpenAnswer: two runs, combined; lms-test's ENARA_ENGINE_V2 without the Mishkat switches), exactly as the
//         QAES re-run (mishkatEvalV3b.ts): language essay, the LMS template's criteria; engine points 0-2 per trait. Seeded random order,
//         so a run stopped by the engine's own spend bound is still a random subset.
// A spend guard reads Modal's bill before each method and every 25 essays and stops at EVAL_SPEND_STOP_USD. Output: essay ids and levels
// only, never text. Usage: EVAL_ESSAYS=laila_test.jsonl EVAL_OUT=DIR MAINTENANCE_CI_TOKEN=... npx tsx src/scripts/mishkatEssayDeepseek.ts
import { createHmac } from 'crypto';
import fs from 'fs';
import path from 'path';
import { B_FORMS, LMS_TEST_V2, MODEL, RELAY, SpendGuard } from './mishkatEvalPartial';
import { rng } from './mishkatEvalRun';

interface Essay { id: string; question: string; answer: string; rubric: { id: string; title: string; levels: { points: number; descriptor: string }[] }[] }
const TRAITS = ['task_completion', 'grammar_accuracy', 'vocabulary_range', 'organisation', 'mechanics'];
const scrub = (s: string) => s.replace(/(Bearer\s+\S+|wk-\w+|ws-\w+|[0-9a-fA-F]{40,})/g, '[x]').replace(/\s+/g, ' ').slice(0, 200);
const LIMIT_RE = /disabled|spend limit|billing|quota|workspace.*limit/i;
const D_SYSTEM = 'أنت مصحح لامتحان تعبير كتابي باللغة العربية. ستصلك معايير التصحيح، ولكل معيار مستويات مرقمة بوصفها، ثم موضوع التعبير ونص الطالب. '
  + 'لكل معيار على حدة اختر رقم المستوى الذي يطابق وصفه النص، معتمدًا على أوصاف المستويات فقط، ولا تنقل حكم معيار إلى غيره. '
  + 'أجب بـ JSON فقط بهذا الشكل: {"task_completion":0,"grammar_accuracy":0,"vocabulary_range":0,"organisation":0,"mechanics":0} ولا تكتب أي شيء آخر.';

async function methodD(essays: Essay[], key: string, guard: SpendGuard) {
  let form = 0, prompt = 0, completion = 0, retried = 0, stop = '', done = 0;
  const results: Record<string, unknown>[] = [], s0 = Date.now(), queue = [...essays];
  const call = async (user: string) => {
    for (;;) {
      const f = form;
      const r = await fetch(`${RELAY}/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(120_000),
        body: JSON.stringify({ model: MODEL, max_tokens: 200, temperature: 0, messages: [{ role: 'system', content: D_SYSTEM }, { role: 'user', content: user }], ...B_FORMS[f] }) });
      if (r.status === 400 && f < B_FORMS.length - 1) { if (form === f) form++; continue; }
      return r;
    }
  };
  const one = async (e: Essay) => {
    const crit = e.rubric.map((c) => `${c.id} (${c.title}):\n${[...c.levels].sort((a, b) => a.points - b.points).map((l) => `  ${l.points}: ${l.descriptor}`).join('\n')}`).join('\n');
    const user = `معايير التصحيح:\n${crit}\n\nموضوع التعبير:\n${e.question}\n\nنص الطالب:\n${e.answer}`;
    const st = Date.now();
    let r: Response | null = null, err = '';
    for (let attempt = 0; attempt < 2 && !r; attempt++) {
      if (attempt) retried++;
      try { const x = await call(user); if ([502, 503, 504].includes(x.status) && attempt === 0) { err = `HTTP ${x.status}`; continue; } r = x; } catch (ex) { err = `fetch ${ex instanceof Error ? ex.name : 'error'}`; }
    }
    if (!r) { results.push({ id: e.id, status: 'failed', ms: Date.now() - st, err }); return; }
    if (!r.ok) {
      const body = scrub(await r.text().catch(() => ''));
      if (LIMIT_RE.test(body) || r.status === 402) { stop = `HTTP ${r.status}: ${body}`; console.log(`STOP: workspace limit or disabled reply: ${stop}`); }
      results.push({ id: e.id, status: 'failed', ms: Date.now() - st, err: `HTTP ${r.status}: ${body}` }); return;
    }
    const j = (await r.json()) as { choices?: { message?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
    prompt += j.usage?.prompt_tokens ?? 0; completion += j.usage?.completion_tokens ?? 0;
    const txt = j.choices?.[0]?.message?.content ?? '';
    const levels: Record<string, number | null> = {};
    try {
      const o = JSON.parse(txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1)) as Record<string, unknown>;
      for (const t of TRAITS) { const v = Number(o[t]); levels[t] = Number.isInteger(v) && v >= 0 && v <= 2 ? v : null; }
    } catch { for (const t of TRAITS) levels[t] = null; }
    results.push({ id: e.id, status: TRAITS.every((t) => levels[t] !== null) ? 'ok' : 'unreadable', ms: Date.now() - st, levels, usage: j.usage });
  };
  const worker = async () => {
    for (let e = queue.shift(); e; e = queue.shift()) {
      if (guard.stopped || stop) { results.push({ id: e.id, status: 'skipped_stop' }); continue; }
      await one(e);
      if (++done % 25 === 0) await guard.check(`D after ${done} essays`);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  const summary = { essays: essays.length, ok: results.filter((r) => r.status === 'ok').length, retriedNoReply: retried, promptTokens: prompt, completionTokens: completion,
    reasoningForm: Object.keys(B_FORMS[form])[0] ?? 'default', totalSec: Math.round((Date.now() - s0) / 1000), stoppedBySpendGuard: guard.stopped, stoppedByLimitReply: stop || null };
  console.log(`D: ${JSON.stringify(summary)}`);
  return { summary, results };
}

async function methodV3b(essays: Essay[], guard: SpendGuard) {
  const { setAiCallGuard } = await import('../services/aiJson');
  const { deepseekReady } = await import('../services/llmProvider');
  const { gradeOpenAnswer } = await import('../assessment/grading-engine/open');
  const { rubricFor } = await import('../assessment/rubrics/templates');
  if (!deepseekReady()) throw new Error('the relay is not configured');
  const bound = Number(process.env.EVAL_V3B_BOUND_USD ?? 3);
  let calls = 0, estUsd = 0, refused = 0, done = 0, stop = '';
  setAiCallGuard({
    reserve: () => { if (estUsd >= bound || guard.stopped || stop) { refused++; throw new Error('spend bound reached'); } calls++; return String(calls); },
    settle: (_t, cost) => { estUsd += cost ?? 0; },
  });
  const rubric = rubricFor('language', 'essay', 'ar')!;
  const maxByCriterion = Object.fromEntries(rubric.criteria.map((c) => [c.id, c.maxPoints]));
  const r = rng(20261222);
  const queue = [...essays].map((x) => ({ x, k: r() })).sort((a, b) => a.k - b.k).map((o) => o.x);
  const results: Record<string, unknown>[] = [], s0 = Date.now();
  const worker = async () => {
    for (let e = queue.shift(); e; e = queue.shift()) {
      if (estUsd >= bound || guard.stopped || stop) { results.push({ id: e.id, status: 'skipped_bound' }); continue; }
      const st = Date.now();
      try {
        const g = await gradeOpenAnswer({
          attempt: { id: `laila-${e.id}` }, item: { questionId: `laila-${e.question.slice(0, 24)}`, stem: e.question, type: 'essay', domain: 'language', language: 'ar' },
          answer: e.answer, uiLanguage: 'ar', maxByCriterion, modelReady: true, options: { store: false, allowFallback: false },
        });
        const ok = g.grader !== 'none' && g.criterionScores.length > 0;
        const errs = (g.runs ?? []).map((x) => (x.error ? String(x.error).slice(0, 160) : '')).filter(Boolean);
        if (errs.some((x) => LIMIT_RE.test(x))) { stop = errs.join(' | '); console.log(`STOP: workspace limit or disabled reply: ${scrub(stop)}`); }
        results.push({ id: e.id, status: ok ? 'ok' : 'failed', ms: Date.now() - st, grader: g.grader, max: maxByCriterion,
          points: Object.fromEntries(g.criterionScores.map((c) => [c.criterionId, c.points])), errors: errs.map(scrub) });
      } catch (ex) { results.push({ id: e.id, status: 'failed', ms: Date.now() - st, error: scrub(ex instanceof Error ? ex.message : 'error') }); }
      if (++done % 25 === 0) await guard.check(`v3b after ${done} essays (engine estimate $${estUsd.toFixed(3)})`);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  setAiCallGuard(null);
  const summary = { essays: essays.length, ok: results.filter((x) => x.status === 'ok').length, skipped: results.filter((x) => x.status === 'skipped_bound').length,
    modelCalls: calls, refusedCalls: refused, engineEstUsd: Math.round(estUsd * 10000) / 10000, boundUsd: bound, stoppedBySpendGuard: guard.stopped, stoppedByLimitReply: stop ? scrub(stop) : null,
    totalSec: Math.round((Date.now() - s0) / 1000) };
  console.log(`v3b: ${JSON.stringify(summary)}`);
  return { summary, results };
}

async function main() {
  const out = process.env.EVAL_OUT ?? 'essay-deepseek';
  fs.mkdirSync(out, { recursive: true });
  const essays: Essay[] = fs.readFileSync(process.env.EVAL_ESSAYS ?? 'laila_test.jsonl', 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .map((d: { id: string; req: Essay }) => ({ id: d.id, question: d.req.question, answer: d.req.answer, rubric: d.req.rubric }));
  if (essays.length !== 200 || essays.some((e) => e.rubric.map((c) => c.id).join(',') !== TRAITS.join(','))) throw new Error('expected the 200 LAILA essays with the 5-trait rubric');
  console.log(`essays: ${essays.length}`);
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
  for (const m of (process.env.EVAL_METHODS ?? 'D,v3b').split(',').map((s) => s.trim()).filter(Boolean)) {
    const st = new Date().toISOString();
    await guard.check(`before ${m}`);
    if (guard.stopped) { console.log(`${m}: not started (spend guard)`); fs.writeFileSync(path.join(out, `essay-${m}.json`), JSON.stringify({ method: m, notStarted: 'spend guard', guard: guard.reads }, null, 1)); break; }
    const r = m === 'D' ? await methodD(essays, key, guard) : m === 'v3b' ? await methodV3b(essays, guard) : null;
    if (r) fs.writeFileSync(path.join(out, `essay-${m}.json`), JSON.stringify({ method: m, startedUtc: st, endedUtc: new Date().toISOString(), ...r, guard: guard.reads }, null, 1));
    if (guard.stopped || (r?.summary as { stoppedByLimitReply?: string | null } | undefined)?.stoppedByLimitReply) { console.log(`stopping after ${m}`); break; }
  }
  await mongoose.disconnect(); await mongo.stop();
}

main().catch((e) => { console.error(`failed: ${e instanceof Error ? e.message : String(e)}`); process.exit(1); });
