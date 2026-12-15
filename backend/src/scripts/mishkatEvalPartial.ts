// Mishkat eval run 4 (owner GO, 15 Dec 2026: step 1 of the partial-credit plan; an experiment only, no site or product change). Mishkat r3
// gives all content points or none (run 49522346810). Here each content point is asked about ON ITS OWN, three ways, on the same Egyptian
// short-answer set (Zenodo 10.5281/zenodo.18630360):
//   test   = run 2's 50 answers (questions 3, 6, 16, 17, 22; seed 20261215), the same content points (pointsOf) and mapping;
//   tuning = 10 OTHER questions x 10 answers, drawn with seed 20261216 the same way (2 per teacher-mark bin). Tuning only happens here.
// Methods (EVAL_METHODS, comma list, run in that order, each ONE batch, no retries, no /health or /warm):
//   C  meaning match: our anticheat-embed service (multilingual-e5-small, CPU) embeds each content point and pieces of the answer;
//      the output is each point's best cosine similarity (the threshold is tuned later, on the tuning set only). Tuning + test.
//   B  per-point verdicts from DeepSeek through tutor-relay: ONE direct chat call per answer listing every point, a separate yes/no for
//      each (coordinator, 1:55 PM: cheaper than the engine per point; fixed prompt, nothing tuned). Test only.
//   A  Mishkat r3 per point: the LMS client, the point's criterion alone, the point as the model answer. Test only (nothing to tune;
//      saves GPU time). One cold start: the first call alone with a long timeout, then 4 at a time.
// Spend guard: every method stops once the workspace's spend today reaches $3.70 (SpendGuard). No Anthropic (no key set, no fallback). Data downloaded on the runner only (pinned), never committed; the output holds row ids,
// point numbers, verdicts, similarities and times, never answer text. Keys derived from MAINTENANCE_CI_TOKEN, never printed.
// Run only by .github/workflows/mishkat-eval-run.yml on claude/lms-mishkat-eval-run (never merged). EVAL_DRY=1 only samples.
import fs from 'fs';
import path from 'path';
import { createHmac } from 'crypto';
import { cleanRows, drawSample, pointsOf, SEED, type Row } from './mishkatEvalExams';
import { parseCsv, rng } from './mishkatEvalRun';

export const TUNE_SEED = SEED + 1;
const TUNE_Q = 10, PER_Q = 10;
const BINS: [number, number][] = [[0, 1], [1.5, 2.5], [3, 3.5], [4, 4.5], [5, 5]];
const STEM = 'سؤال من امتحان الدراسات الاجتماعية (التاريخ) للصف الثالث الثانوي. أجب إجابة قصيرة.';   // as run 2
export const RELAY = process.env.EVAL_RELAY ?? 'https://mohamedsaberelkholy--tutor-relay-web.us-east.modal.run/v1';   // override: local tests only
export const MODEL = 'deepseek-ai/DeepSeek-V4.1-Flash-1017';
const EMBED = process.env.EVAL_EMBED ?? 'https://mohamedsaberelkholy--anticheat-embed-web.us-east.modal.run';   // override: local tests only
export const LMS_TEST_V2 = 'wrongAnswer,closing,selfCheck,clarity,hints,strandLog,levelExplicit,esl5,planner2,workOn,sessionMemory,learnerProfile,whatWorks,moodleQuiz,workOnTrusted,oneTaskMethod,spacedReview,ruleOnWrong,switchMove,spellingPattern,l1Lexical,childShort,reviewFirst,childRule,adaptiveSpacing,mixedReview,realChat,kidsAudioVisual,avatarSpeaking,kidsSpeaking,gradeAllSubjects,ragRewrite,ragReuse,groundedRefusal,topicMemory,methodFromEvidence,repairOnce,injectionCheck,assessTypesV1,assessGrading,assessSubjects,assessMedia,assessGen,dsGradeFirst,dsAnswerCheck,dsExamples,dsReplyChecks,dsTuning,dsFast,liveParallelGrade,anamNoRecording,liveMute,liveCaptions,liveTimeUsed,liveExpressive,teach2,kidsPack,loadCaps,avatarSentences,avatarTeach,arabicRegister,avatarLiveTutor,avatarGestures,smartScreen,fushaTashkeel,mainWake,ourVoice,ourListen,ourListenEn,ourListenLangDetect,avatarSources,lessonScope,liveJoinSpeech';

const shuffle = <T>(xs: T[], r: () => number): T[] => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

/** The tuning sample: 10 of the questions NOT in the test, then 2 answers per teacher-mark bin each (shortfall filled at random). */
export function drawTuning(rows: Row[], testQs: string[], seed = TUNE_SEED): { questions: string[]; picked: Row[] } {
  const r = rng(seed);
  const qs = [...new Set(rows.map((x) => x.q))].filter((q) => !testQs.includes(q)).sort((a, b) => Number(a) - Number(b));
  const questions = shuffle(qs, r).slice(0, TUNE_Q).sort((a, b) => Number(a) - Number(b));
  const picked: Row[] = [];
  for (const q of questions) {
    const pool = rows.filter((x) => x.q === q), take: Row[] = [];
    for (const [lo, hi] of BINS) take.push(...shuffle(pool.filter((x) => x.mark >= lo && x.mark <= hi), r).slice(0, PER_Q / BINS.length));
    take.push(...shuffle(pool.filter((x) => !take.includes(x)), r).slice(0, PER_Q - take.length));
    picked.push(...take.sort((a, b) => a.row - b.row));
  }
  return { questions, picked };
}

/** Pieces of an answer for meaning match: the whole answer, its punctuation-split parts, and 8-word windows (stride 4); at most 40. */
export function segmentsOf(answer: string): string[] {
  const words = answer.split(/\s+/).filter(Boolean);
  const parts = answer.split(/[.،,؛;:!?؟\n]+/).map((s) => s.trim()).filter((s) => s.split(/\s+/).length >= 2);
  const wins: string[] = [];
  for (let i = 0; i + 8 < words.length + 4 && i < words.length; i += 4) wins.push(words.slice(i, i + 8).join(' '));
  return [...new Set([answer.trim(), ...parts, ...wins])].slice(0, 40);
}

interface Item { set: 'test' | 'tune'; row: number; q: string; mark: number; points: string[]; model: string; answer: string }
const dot = (a: Float32Array, b: Float32Array) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const scrub = (s: string) => s.replace(/(Bearer\s+\S+|wk-\w+|ws-\w+|[0-9a-fA-F]{40,})/g, '[x]').replace(/\s+/g, ' ').slice(0, 200);

/** C: one request per 128 texts, sequential; the first waits up to 120 s for the cold start. No retry. */
async function methodC(items: Item[], key: string) {
  const texts: string[] = [], idx = new Map<string, number>();
  const add = (t: string) => { if (!idx.has(t)) { idx.set(t, texts.length); texts.push(t.slice(0, 4000)); } return idx.get(t)!; };
  const plan = items.map((it) => ({ it, pts: it.points.map(add), segs: segmentsOf(it.answer).map(add) }));
  const vecs: Float32Array[] = [], t0 = Date.now(), calls: { n: number; ms: number; status: number | string }[] = [];
  for (let i = 0; i < texts.length; i += 128) {
    const batch = texts.slice(i, i + 128), st = Date.now();
    try {
      const r = await fetch(`${EMBED}/embed`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ texts: batch }), signal: AbortSignal.timeout(i === 0 ? 120_000 : 60_000) });
      if (r.status !== 200) { calls.push({ n: batch.length, ms: Date.now() - st, status: `HTTP ${r.status}: ${scrub(await r.text().catch(() => ''))}` }); break; }
      const j = (await r.json()) as { dim: number; count: number; vectors: string };
      const buf = Buffer.from(j.vectors, 'base64');
      for (let k = 0; k < j.count; k++) { const v = new Float32Array(j.dim); for (let d = 0; d < j.dim; d++) v[d] = buf.readFloatLE((k * j.dim + d) * 4); vecs.push(v); }
      calls.push({ n: batch.length, ms: Date.now() - st, status: 200 });
    } catch (e) { calls.push({ n: batch.length, ms: Date.now() - st, status: `fetch ${e instanceof Error ? e.name : 'error'}` }); break; }
  }
  const done = vecs.length === texts.length;
  const results = plan.map(({ it, pts, segs }) => ({
    set: it.set, row: it.row, q: it.q, status: done ? 'ok' : 'failed',
    sims: done ? pts.map((p) => ({ max: Math.round(Math.max(...segs.map((s) => dot(vecs[p], vecs[s]))) * 10000) / 10000, whole: Math.round(dot(vecs[p], vecs[segs[0]]) * 10000) / 10000 })) : [],
    segments: segs.length,
  }));
  const summary = { texts: texts.length, requests: calls, ok: done, totalMs: Date.now() - t0, msPerAnswer: Math.round((Date.now() - t0) / items.length) };
  console.log(`C: ${JSON.stringify(summary)}`);
  return { summary, results };
}

// B (coordinator, 1:55 PM): ONE direct DeepSeek chat call per test answer through tutor-relay (no engine), a short Arabic prompt listing
// every content point and asking for a separate yes/no per point. Fixed prompt, nothing tuned. Reasoning off the way the engine's adapter
// does it (reasoning_effort none; on HTTP 400 the next form, as llmProvider does). No retry of a judgement.
export const B_SYSTEM = 'أنت مصحح لامتحان تاريخ للصف الثالث الثانوي. ستصلك نقاط الإجابة النموذجية مرقمة، ثم إجابة الطالب. '
  + 'لكل نقطة على حدة: هل ذكر الطالب معناها، ولو بكلمات مختلفة أو بشكل مختصر؟ احكم على كل نقطة وحدها، ولا تنقل حكم نقطة إلى غيرها. '
  + 'أجب بـ JSON فقط بهذا الشكل: {"points":[{"n":1,"present":true},{"n":2,"present":false}]} ولا تكتب أي شيء آخر.';
export const B_FORMS: Record<string, unknown>[] = [{ reasoning_effort: 'none' }, { chat_template_kwargs: { thinking: false, enable_thinking: false } }, {}];
async function methodB(items: Item[], key: string, guard: SpendGuard) {
  let form = 0, prompt = 0, completion = 0;
  const results: Record<string, unknown>[] = [], s0 = Date.now(), queue = [...items];
  let done = 0;
  const one = async (it: Item) => {
    const user = `نقاط الإجابة النموذجية:\n${it.points.map((p, i) => `${i + 1}. ${p}`).join('\n')}\n\nإجابة الطالب:\n${it.answer}`;
    const st = Date.now();
    try {
      let r: Response;
      for (;;) {
        const f = form;
        r = await fetch(`${RELAY}/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(120_000),
          body: JSON.stringify({ model: MODEL, max_tokens: 400, temperature: 0, messages: [{ role: 'system', content: B_SYSTEM }, { role: 'user', content: user }], ...B_FORMS[f] }) });
        if (r.status === 400 && f < B_FORMS.length - 1) { if (form === f) form++; continue; }
        break;
      }
      if (!r.ok) { results.push({ set: it.set, row: it.row, q: it.q, status: 'failed', ms: Date.now() - st, err: `HTTP ${r.status}: ${scrub(await r.text().catch(() => ''))}` }); return; }
      const j = (await r.json()) as { choices?: { message?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
      prompt += j.usage?.prompt_tokens ?? 0; completion += j.usage?.completion_tokens ?? 0;
      const txt = j.choices?.[0]?.message?.content ?? '';
      let v: (number | null)[] = it.points.map(() => null);
      try {
        const o = JSON.parse(txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1)) as { points?: { n?: number; present?: boolean }[] };
        v = it.points.map((_, i) => { const x = o.points?.find((y) => Number(y.n) === i + 1); return typeof x?.present === 'boolean' ? (x.present ? 1 : 0) : null; });
      } catch { /* unreadable: nulls */ }
      results.push({ set: it.set, row: it.row, q: it.q, status: v.every((x) => x !== null) ? 'ok' : 'unreadable', ms: Date.now() - st, points: v, usage: j.usage });
    } catch (e) { results.push({ set: it.set, row: it.row, q: it.q, status: 'failed', ms: Date.now() - st, err: `fetch ${e instanceof Error ? e.name : 'error'}` }); }
  };
  const worker = async () => {
    for (let it = queue.shift(); it; it = queue.shift()) {
      if (guard.stopped) { results.push({ set: it.set, row: it.row, q: it.q, status: 'skipped_spend_guard' }); continue; }
      await one(it);
      if (++done % 15 === 0) await guard.check(`B after ${done} answers`);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  const summary = { answers: items.length, ok: results.filter((r) => r.status === 'ok').length, promptTokens: prompt, completionTokens: completion, reasoningForm: Object.keys(B_FORMS[form])[0] ?? 'default', totalSec: Math.round((Date.now() - s0) / 1000), stoppedBySpendGuard: guard.stopped };
  console.log(`B: ${JSON.stringify(summary)}`);
  return { summary, results: results.sort((x, y) => Number(x.row) - Number(y.row)) };
}

// Spend guard (coordinator, 1:55 PM: the live tutor on lms-test goes down when the workspace hits its limit): stop a method once the
// workspace's spend today reaches $3.70. The check is Modal's billing report (read at most every 15 answers), plus, while A runs, the GPU
// time A has used so far at the L40S rate, counted as not yet billed (the report lags). A failed read stops too.
const SPEND_STOP_USD = Number(process.env.EVAL_SPEND_STOP_USD ?? 3.7), L40S_USD_PER_SEC = 1.95 / 3600;
export class SpendGuard {
  stopped = false; reads: { at: string; billed: number | null; estUnbilled: number; why: string }[] = []; gpuSince: number | null = null;
  async check(why: string) {
    const { execFileSync } = await import('child_process');
    let billed: number | null = null;
    try {
      const raw = execFileSync('modal', ['billing', 'report', '--for', 'today', '--json'], { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'ignore'] });
      const d = JSON.parse(raw) as unknown;
      const rows = (Array.isArray(d) ? d : ((d as { data?: unknown[]; rows?: unknown[] }).data ?? (d as { rows?: unknown[] }).rows ?? [])) as { cost?: string | number }[];
      billed = rows.reduce((n, r) => n + Number(r.cost ?? 0), 0);
    } catch { billed = null; }
    const est = this.gpuSince ? (Date.now() - this.gpuSince) / 1000 * L40S_USD_PER_SEC : 0;
    this.reads.push({ at: new Date().toISOString(), billed: billed === null ? null : Math.round(billed * 10000) / 10000, estUnbilled: Math.round(est * 10000) / 10000, why });
    if (billed === null || billed + est >= SPEND_STOP_USD) this.stopped = true;
    console.log(`spend guard (${why}): billed today ${billed === null ? 'unreadable' : `$${billed.toFixed(4)}`} + A's GPU so far $${est.toFixed(4)} -> ${this.stopped ? 'STOP' : 'go on'}`);
  }
}

/** A: every (test answer, point) through the LMS Mishkat client, the point's criterion alone. */
async function methodA(items: Item[], guard: SpendGuard) {
  const { gradeWithMishkat7b, mishkat7bConfig } = await import('../assessment/grading-engine/mishkat7b/client');
  const { rubricForMishkat7b } = await import('../assessment/grading-engine/mishkat7b/merge');
  const { rubricFor } = await import('../assessment/rubrics/templates');
  if (!mishkat7bConfig()) throw new Error('Mishkat is not configured');
  const jobs = items.flatMap((it) => it.points.map((p, k) => ({ it, p, k })));
  const out = new Map<number, { k: number; level: number | null; conf?: number; ms: number; err?: string }[]>();
  const s0 = Date.now(), cap = 20 * 60_000;
  guard.gpuSince = s0;
  const left = new Map(items.map((it) => [it.row, it.points.length]));
  let answersDone = 0;
  const one = async (j: (typeof jobs)[number], timeoutMs: number) => {
    if (!out.has(j.it.row)) out.set(j.it.row, []);
    if (Date.now() - s0 > cap) { out.get(j.it.row)!.push({ k: j.k, level: null, ms: 0, err: 'skipped_cap' }); return; }
    if (guard.stopped) { out.get(j.it.row)!.push({ k: j.k, level: null, ms: 0, err: 'skipped_spend_guard' }); return; }
    const crit = rubricForMishkat7b(rubricFor('humanities', 'short_answer', 'ar', { points: [j.p] })!.criteria).filter((c) => c.id === 'point_1');
    let detail = '';
    const fetchImpl: typeof fetch = async (u, init) => {
      try { const res = await fetch(u, init); if (!res.ok) detail = `HTTP ${res.status}: ${scrub(await res.clone().text().catch(() => ''))}`; return res; } catch (e) { detail = `fetch ${e instanceof Error ? e.name : 'error'}`; throw e; }
    };
    const st = Date.now();
    const m = await gradeWithMishkat7b({ lang: 'ar', type: 'short_answer', subject: 'social_studies', grade_level: 12, question: STEM, model_answer: j.p, rubric: crit, answer: j.it.answer }, { timeoutMs, fetchImpl });
    const c = m.status === 'ok' ? m.criteria.find((x) => x.id === 'point_1') : undefined;
    out.get(j.it.row)!.push({ k: j.k, level: c?.level ?? null, conf: c?.confidence, ms: Date.now() - st, ...(m.status === 'ok' ? {} : { err: `${m.reason} ${detail}`.trim() }) });
    if (m.status !== 'ok') console.log(`A row ${j.it.row} p${j.k + 1}: unavailable ${m.reason} ${detail}`);
    left.set(j.it.row, left.get(j.it.row)! - 1);
    if (left.get(j.it.row) === 0 && ++answersDone % 15 === 0) await guard.check(`A after ${answersDone} answers`);
  };
  const queue = [...jobs];
  await one(queue.shift()!, 420_000);
  const firstSec = Math.round((Date.now() - s0) / 1000);
  const worker = async () => { for (let j = queue.shift(); j; j = queue.shift()) await one(j, 120_000); };
  await Promise.all(Array.from({ length: 4 }, worker));
  const results = items.map((it) => { const v = (out.get(it.row) ?? []).sort((a, b) => a.k - b.k); return { set: it.set, row: it.row, q: it.q, status: v.length === it.points.length && v.every((x) => x.level !== null) ? 'ok' : 'failed', points: v }; });
  guard.gpuSince = null;
  const summary = { pairs: jobs.length, okAnswers: results.filter((r) => r.status === 'ok').length, stoppedBySpendGuard: guard.stopped, failedCalls: [...out.values()].flat().filter((x) => x.level === null).length, firstCallSec: firstSec, totalSec: Math.round((Date.now() - s0) / 1000) };
  console.log(`A: ${JSON.stringify(summary)}`);
  return { summary, results };
}

async function main() {
  const out = process.env.EVAL_OUT ?? 'mishkat-eval';
  fs.mkdirSync(out, { recursive: true });
  const rows = cleanRows(parseCsv(fs.readFileSync(process.env.EVAL_EXAMS_CSV ?? 'dataset.csv', 'utf8')));
  const test = drawSample(rows), tune = drawTuning(rows, test.questions);
  const expect = '641,717,723,733,735,781,782,786,848,868';
  if (test.picked.slice(0, 10).map((x) => x.row).join(',') !== expect) throw new Error('the test sample differs from run 49522346810');
  const items: Item[] = [...test.picked.map((x) => ({ ...x, set: 'test' as const })), ...tune.picked.map((x) => ({ ...x, set: 'tune' as const }))].map((x) => ({ ...x, points: pointsOf(x.model) }));
  fs.writeFileSync(path.join(out, 'sample4.json'), JSON.stringify({ seed: SEED, tuneSeed: TUNE_SEED, testQuestions: test.questions, tuneQuestions: tune.questions,
    rows: items.map((x) => ({ set: x.set, row: x.row, q: x.q, mark: x.mark, points: x.points.length })) }, null, 1));
  const pc = (s: string) => items.filter((x) => x.set === s).reduce((n, x) => n + x.points.length, 0);
  console.log(`data: ${rows.length} clean answers; test q ${test.questions.join(',')} (${test.picked.length} answers, ${pc('test')} pairs); tuning q ${tune.questions.join(',')} (${tune.picked.length} answers, ${pc('tune')} pairs)`);
  for (const q of tune.questions) console.log(`tune q${q}: ${pointsOf(tune.picked.find((x) => x.q === q)!.model).length} points | marks ${tune.picked.filter((x) => x.q === q).map((x) => x.mark).join(',')}`);
  if (process.env.EVAL_DRY === '1') return;

  const ci = (process.env.MAINTENANCE_CI_TOKEN ?? '').trim();
  if (ci.length < 32) throw new Error('MAINTENANCE_CI_TOKEN is not set');
  for (const k of ['ANTHROPIC_API_KEY', 'MODEL_FALLBACK_API_KEY', 'TUTOR_LLM_FALLBACK_ENDPOINT', 'TUTOR_LLM_FALLBACK_MODEL', 'TUTOR_LLM_FALLBACK_API_KEY']) delete process.env[k];
  Object.assign(process.env, {
    TUTOR_LLM_PROVIDER: 'own', TUTOR_LLM_ENDPOINT: RELAY, TUTOR_LLM_MODEL: MODEL, ENARA_ENGINE_V2: LMS_TEST_V2,
    NODE_ENV: 'test', JWT_SECRET: 'eval-jwt-secret-32-characters-minimum-xx', INGEST_HMAC_SECRET: 'eval-hmac-secret-32-characters-minimum-xx', CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
  });
  const methods = (process.env.EVAL_METHODS ?? 'C,B,A').split(',').map((s) => s.trim()).filter(Boolean);
  const { MongoMemoryServer } = await import('mongodb-memory-server');
  const mongoose = (await import('mongoose')).default;
  const mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri();
  await mongoose.connect(mongo.getUri());
  const guard = new SpendGuard();
  for (const m of methods) {
    const st = new Date().toISOString();
    guard.stopped = false;
    await guard.check(`before ${m}`);
    if (guard.stopped) { console.log(`${m}: not started (spend guard)`); fs.writeFileSync(path.join(out, `results4${m}.json`), JSON.stringify({ method: m, notStarted: 'spend guard', guard: guard.reads }, null, 1)); break; }
    const r = m === 'C' ? await methodC(items, createHmac('sha256', ci).update('anticheat-embed/v1').digest('hex'))
      : m === 'B' ? await methodB(items.filter((x) => x.set === 'test'), createHmac('sha256', ci).update('tutor-llm/v1').digest('hex'), guard)
      : m === 'A' ? await methodA(items.filter((x) => x.set === 'test'), guard)
      : null;
    if (r) fs.writeFileSync(path.join(out, `results4${m}.json`), JSON.stringify({ method: m, startedUtc: st, endedUtc: new Date().toISOString(), ...r, guard: guard.reads }, null, 1));
    if (guard.stopped) { console.log(`stopping after ${m}: spend guard`); break; }
  }
  await mongoose.disconnect(); await mongo.stop();
}

if (require.main === module) main().catch((e) => { console.error(`failed: ${e instanceof Error ? e.message : String(e)}`); process.exit(1); });
