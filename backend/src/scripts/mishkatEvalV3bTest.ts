// QAES test run (owner goal, 15 Dec 2026, LMS track; plan: scripts/mishkat-qaesds/PLAN_QAES_DS.md on claude/lms-mishkat-qaes-vs-ds):
// v3b, the real ENARA engine, marks the 145 held-back QAES essays ONCE, exactly as mishkatEvalV3b.ts (run 3b) marked the 50: gradeOpenAnswer
// (two runs combined, same prompts, checks and flags), DeepSeek V4.1 Flash through our tutor-relay, the same Arabic stems. These marks are
// only the number to beat: nothing from them is used to fit or choose anything for Mishkat. No Anthropic (no key set, no fallback);
// Mishkat is never called (no rubric for it, its endpoint unset). Nothing stored. One batch, no retries, no /health. A call guard stops
// at a spend bound (list-price estimate; the real rate was about a quarter of it in run 3b). If the relay reports a spend limit or a
// disabled workspace, every worker stops at once. Output: essay ids and v3b's criterion points only, never essay text.
import fs from 'fs';
import path from 'path';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { drawSample, parseCsv, SEED, TASKS } from './mishkatEvalRun';

const RELAY = 'https://mohamedsaberelkholy--tutor-relay-web.us-east.modal.run/v1';
const MODEL = 'deepseek-ai/DeepSeek-V4.1-Flash-1017';
// lms-test's ENARA_ENGINE_V2 (deploy/lms-test.flags.json) without the two Mishkat switches: v3b alone.
const LMS_TEST_V2 = 'wrongAnswer,closing,selfCheck,clarity,hints,strandLog,levelExplicit,esl5,planner2,workOn,sessionMemory,learnerProfile,whatWorks,moodleQuiz,workOnTrusted,oneTaskMethod,spacedReview,ruleOnWrong,switchMove,spellingPattern,l1Lexical,childShort,reviewFirst,childRule,adaptiveSpacing,mixedReview,realChat,kidsAudioVisual,avatarSpeaking,kidsSpeaking,gradeAllSubjects,ragRewrite,ragReuse,groundedRefusal,topicMemory,methodFromEvidence,repairOnce,injectionCheck,assessTypesV1,assessGrading,assessSubjects,assessMedia,assessGen,dsGradeFirst,dsAnswerCheck,dsExamples,dsReplyChecks,dsTuning,dsFast,liveParallelGrade,anamNoRecording,liveMute,liveCaptions,liveTimeUsed,liveExpressive,teach2,kidsPack,loadCaps,avatarSentences,avatarTeach,arabicRegister,avatarLiveTutor,avatarGestures,smartScreen,fushaTashkeel,mainWake,ourVoice,ourListen,ourListenEn,ourListenLangDetect,avatarSources,lessonScope,liveJoinSpeech';
const SPEND_BOUND_USD = Number(process.env.EVAL_SPEND_BOUND_USD ?? 3); // upper-bound estimate at the default prices ($1 / $4 per M tokens)
const SCORING_CAP_MS = 40 * 60_000;

async function main() {
  const out = process.env.EVAL_OUT ?? 'mishkat-eval';
  fs.mkdirSync(out, { recursive: true });
  if (!process.env.MAINTENANCE_CI_TOKEN && !process.env.EVAL_LOCAL_KEY) throw new Error('MAINTENANCE_CI_TOKEN is not set');
  for (const k of ['ANTHROPIC_API_KEY', 'MODEL_FALLBACK_API_KEY', 'TUTOR_LLM_FALLBACK_ENDPOINT', 'TUTOR_LLM_FALLBACK_MODEL', 'TUTOR_LLM_FALLBACK_API_KEY', 'MISHKAT7B_ENDPOINT', 'MISHKAT7B_TOKEN']) delete process.env[k];
  Object.assign(process.env, {
    TUTOR_LLM_PROVIDER: 'own', TUTOR_LLM_ENDPOINT: process.env.EVAL_RELAY ?? RELAY, TUTOR_LLM_MODEL: MODEL, ENARA_ENGINE_V2: LMS_TEST_V2,
    NODE_ENV: 'test', JWT_SECRET: 'eval-jwt-secret-32-characters-minimum-xx', INGEST_HMAC_SECRET: 'eval-hmac-secret-32-characters-minimum-xx', CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
    ...(process.env.EVAL_LOCAL_KEY ? { TUTOR_LLM_API_KEY: process.env.EVAL_LOCAL_KEY } : {}),
  });

  const scores = parseCsv(fs.readFileSync(process.env.EVAL_QAES_CSV ?? 'QAES_trait_scores.csv', 'utf8'));
  const texts = parseCsv(fs.readFileSync(process.env.EVAL_TEXT_CSV ?? 'dataset.csv', 'utf8'));
  const textOf = new Map(texts.map((x) => [x.essay_id, x]));
  const { ids: dev } = drawSample(scores);
  const expect = '3,4,17,19,21,24,27,31,39,45,49,51,58,60,61,65,70,72,76,90,92,96,103,106,107,108,109,110,115,116,118,121,124,128,133,137,138,144,149,159,166,184,187,188,194,196,197,199,211,220';
  if (dev.join(',') !== expect) throw new Error('the dev sample differs from run 49517163828');
  const ids = scores.map((x) => x.essay_id).filter((id) => !dev.includes(id)).sort((a, b) => Number(a) - Number(b));
  if (ids.length !== 145 || ids.some((id) => !textOf.has(id))) throw new Error(`expected 145 held-back essays with texts, got ${ids.length}`);
  console.log(`test: the ${ids.length} QAES essays outside the dev 50 (seed ${SEED})`);

  // Run 3 lost the relay's error text (only a code was kept). Every model HTTP call now goes through a recorder: for a failed call, the
  // HTTP status and the first 200 characters of the reply (credential-looking text removed), or the exception name and cause code.
  // Never the request. Counts per status, and the first 5 examples.
  const fails: Record<string, number> = {}, failSamples: string[] = [];
  let stopReason = '';
  const scrub = (s: string) => s.replace(/(Bearer\s+\S+|wk-\w+|ws-\w+|[0-9a-fA-F]{40,})/g, '[x]').replace(/\s+/g, ' ').slice(0, 200);
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (u: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const note = (k: string, d: string) => {
      fails[k] = (fails[k] ?? 0) + 1; if (failSamples.length < 5) failSamples.push(`${k}: ${d}`);
      if (/limit|disabled|billing|quota|credit/i.test(d) && !stopReason) { stopReason = `${k}: ${d}`; console.log(`STOP: ${stopReason}`); }
    };
    try {
      const res = await realFetch(u, init);
      if (!res.ok) note(`HTTP ${res.status}`, scrub(await res.clone().text().catch(() => '')));
      return res;
    } catch (e) {
      note(`fetch ${e instanceof Error ? e.name : 'error'}`, scrub(String((e as { cause?: { code?: string } })?.cause?.code ?? (e instanceof Error ? e.message : ''))));
      throw e;
    }
  }) as typeof fetch;

  const mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri();
  await mongoose.connect(mongo.getUri());
  const { setAiCallGuard } = await import('../services/aiJson');
  const { deepseekReady } = await import('../services/llmProvider');
  const { gradeOpenAnswer } = await import('../assessment/grading-engine/open');
  const { rubricFor } = await import('../assessment/rubrics/templates');
  if (!deepseekReady()) throw new Error('the relay is not configured');
  // Every model HTTP call passes reserve(): counted, and refused past the spend bound (under a guard the gateway makes one attempt and
  // never falls back). v3b's own second try on an unusable reply is part of the engine and is counted too.
  let calls = 0, estUsd = 0, refused = 0;
  setAiCallGuard({
    reserve: () => { if (estUsd >= SPEND_BOUND_USD) { refused++; throw new Error('spend bound reached'); } calls++; return String(calls); },
    settle: (_t, cost) => { estUsd += cost ?? 0; },
  });
  const rubric = rubricFor('language', 'essay', 'ar')!;
  const maxByCriterion = Object.fromEntries(rubric.criteria.map((c) => [c.id, c.maxPoints]));
  const conc = Math.max(1, Math.min(8, Number(process.env.EVAL_CONCURRENCY ?? 4)));
  const queue = [...ids], results: Record<string, unknown>[] = [], s0 = Date.now();
  const worker = async () => {
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      if (Date.now() - s0 > SCORING_CAP_MS) { results.push({ id, status: 'skipped_cap' }); continue; }
      if (stopReason) { results.push({ id, status: 'skipped_stop' }); continue; }
      if (results.length >= 8 && !results.some((r) => r.status === 'ok')) { stopReason = stopReason || 'first 8 essays all failed'; results.push({ id, status: 'skipped_stop' }); continue; }
      const t = textOf.get(id)!, st = Date.now();
      try {
        const g = await gradeOpenAnswer({
          attempt: { id: `qaes-${id}` }, item: { questionId: `qaes-${t.essay_set}`, stem: TASKS[t.essay_set], type: 'essay', domain: 'language', language: 'ar' } as never,
          answer: t.text, uiLanguage: 'ar', maxByCriterion, modelReady: true, options: { store: false, allowFallback: false },
        });
        const ms = Date.now() - st;
        const runs = (g.runs ?? []).map((r) => ({ status: r.status, error: r.error ? String(r.error).slice(0, 160) : undefined, model: r.modelName, points: Object.fromEntries(r.criterionScores.map((c) => [c.criterionId, c.points])) }));
        const ok = g.grader !== 'none' && g.criterionScores.length > 0;
        results.push({ id, status: ok ? 'ok' : 'failed', ms, grader: g.grader, points: Object.fromEntries(g.criterionScores.map((c) => [c.criterionId, c.points])), flagged: g.flagged, flagReasons: g.flagReasons, confidence: g.confidence, runs });
        console.log(`essay ${id}: ${ok ? 'ok' : 'failed'} ${ms} ms ${g.criterionScores.map((c) => `${c.criterionId}=${c.points}`).join(' ')} ${ok ? '' : runs.map((r) => r.error ?? r.status).join(' | ')}`);
      } catch (e) {
        results.push({ id, status: 'failed', ms: Date.now() - st, error: e instanceof Error ? e.message.slice(0, 200) : 'error' });
        console.log(`essay ${id}: failed ${e instanceof Error ? e.message.slice(0, 200) : 'error'}`);
      }
    }
  };
  await Promise.all(Array.from({ length: conc }, worker));
  setAiCallGuard(null);
  const ok = results.filter((r) => r.status === 'ok').length;
  const summary = { set: 'qaes-test-145', seed: SEED, n: ids.length, stopReason, ok, failed: results.length - ok, modelCalls: calls, refusedCalls: refused, estUsdUpperBound: Math.round(estUsd * 10000) / 10000, httpFailures: fails, httpFailureSamples: failSamples, model: MODEL, concurrency: conc, scoringSec: Math.round((Date.now() - s0) / 1000), startedUtc: new Date(s0).toISOString(), endedUtc: new Date().toISOString() };
  fs.writeFileSync(path.join(out, 'results_test.json'), JSON.stringify({ summary, results: results.sort((a, b) => Number(a.id) - Number(b.id)) }, null, 1));
  console.log(`summary: ${JSON.stringify(summary)}`);
  await mongoose.disconnect(); await mongo.stop();
}

main().catch((e) => { console.error(`failed: ${e instanceof Error ? e.message : String(e)}`); process.exit(1); });
