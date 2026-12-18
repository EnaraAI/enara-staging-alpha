// node --test deploy/lms-test/lib.test.mjs deploy/lms-test/cli.test.mjs  (no dependencies, no network)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  COMMENT_FOOTER, LIVE_BRANCH, PROJECT_NAME, assertSiteUrl, cleanReason, commentBody, healthFailure,
  manifestFlags, resultLine, serverDeployState,
} from './lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const manifest = () => JSON.parse(readFileSync(join(HERE, '..', 'lms-test.flags.json'), 'utf8'));

// Vercel refuses the whole deploy when a function's includeFiles is longer than 256 characters (deploy of PR #204, 30 Nov 2026).
// Libraries reached by a static import/require are traced by Vercel on their own and need no entry here.
test('vercel.json: every functions.*.includeFiles fits Vercel\'s 256-character limit', () => {
  const v = JSON.parse(readFileSync(join(HERE, '..', '..', 'vercel.json'), 'utf8'));
  const entries = Object.entries(v.functions ?? {}).filter(([, f]) => typeof f?.includeFiles === 'string');
  assert.ok(entries.length > 0);
  for (const [name, f] of entries) assert.ok(f.includeFiles.length <= 256, `${name}: includeFiles is ${f.includeFiles.length} characters (Vercel allows 256)`);
});

test('site calls: only https://lms-test.enara.app; test.enara.app is refused', () => {
  assert.equal(assertSiteUrl('https://lms-test.enara.app/ready'), 'https://lms-test.enara.app/ready');
  for (const bad of ['https://test.enara.app/ready', 'https://www.test.enara.app/', 'http://lms-test.enara.app/ready', 'https://lms-test.enara.app.evil.com/', 'https://enara.app/']) {
    assert.throws(() => assertSiteUrl(bad), /refusing/);
  }
});

test('the flags manifest accepts PARENT_* switches (Parents P1) and still refuses secret-looking names', () => {
  const m = manifest();
  const flags = manifestFlags({ ...m, features: [{ name: 'p', flags: { PARENT_SETTINGS_ENABLED: 'true', PARENT_CODE_SIGNUP_ENABLED: 'true' } }] });
  assert.deepEqual(flags, { PARENT_SETTINGS_ENABLED: 'true', PARENT_CODE_SIGNUP_ENABLED: 'true' });
  for (const bad of ['PARENT_TOKEN_SECRET', 'PARENT_GOOGLE_CLIENT_SECRET', 'PARENT_API_KEY', 'PARENT_PASSWORD', 'PARENT_INVITE_URL', 'PARENT_', 'PARENTS_ENABLED', 'parent_settings_enabled']) {
    assert.throws(() => manifestFlags({ ...m, features: [{ name: 'x', flags: { [bad]: 'true' } }] }), /not a feature switch/, bad);
  }
  assert.throws(() => manifestFlags({ ...m, features: [{ name: 'x', flags: { PARENT_SETTINGS_ENABLED: 'a@b.c' } }] }), /short plain string/);
  // The real manifest: the Parents switches are on for lms-test (parent emails since P4, through the safety path).
  const real = manifestFlags(m);
  assert.equal(real.PARENT_SETTINGS_ENABLED, 'true');
  assert.equal(real.PARENT_CODE_SIGNUP_ENABLED, 'true');
  assert.equal(real.PARENT_EMAILS_ENABLED, 'true');
});

test('ENARA_ENGINE_V2 may be a longer comma list of switch names, but nothing else', () => {
  const m = (v) => ({ project: { name: 'enara-lms-test', id: 'prj_tuRpwEJLz1dEQOj6RSEk2xUpqtIn', target: 'production' }, features: [{ name: 'x', flags: { ENARA_ENGINE_V2: v } }] });
  assert.equal(manifestFlags(m('a'.repeat(30) + ',b'.repeat(30))).ENARA_ENGINE_V2.length, 90);
  assert.ok(manifestFlags(m(Array.from({ length: 30 }, (_, i) => `switchName${i}`).join(','))).ENARA_ENGINE_V2.length > 200);
  assert.throws(() => manifestFlags(m('a, b')), /short plain string/);
  assert.throws(() => manifestFlags(m('a:b')), /short plain string/);
  assert.ok(manifestFlags(m('x'.repeat(401))).ENARA_ENGINE_V2.length === 401); // raised to 1000 (21 Nov: the tutor switch list passed 400)
  assert.ok(manifestFlags(m('x'.repeat(1001))).ENARA_ENGINE_V2.length === 1001); // raised to 1500 (18 Dec: the list reached 81 names)
  assert.throws(() => manifestFlags(m('x'.repeat(1501))), /short plain string/);
  assert.ok(manifestFlags(m(Array.from({ length: 120 }, (_, i) => `n${i}`).join(','))).ENARA_ENGINE_V2.split(',').length === 120);
  assert.throws(() => manifestFlags(m(Array.from({ length: 121 }, (_, i) => `n${i}`).join(','))), /short plain string/);
  assert.throws(() => manifestFlags({ ...m('a'), features: [{ name: 'y', flags: { LMS_X_ENABLED: 'a'.repeat(201) } }] }), /short plain string/);
});

test('the flags manifest accepts exactly ENARA_ENGINE_V2 (tutor engine, comma list) and no other ENARA_* name', () => {
  const m = manifest();
  const list = 'wrongAnswer,closing,selfCheck,clarity,hints,strandLog,levelExplicit,esl5,graderV2,planner2';
  assert.deepEqual(manifestFlags({ ...m, features: [{ name: 't', flags: { ENARA_ENGINE_V2: list } }] }), { ENARA_ENGINE_V2: list });
  for (const bad of ['ENARA_SECRET', 'ENARA_API_KEY', 'ENARA_ENGINE_V2_TOKEN', 'ENARA_ENGINE_V3', 'ENARA_EC_CHECK', 'ENARA_JWT_SECRET', 'ENARA_DB_URI', 'enara_engine_v2', 'ENARA_']) {
    assert.throws(() => manifestFlags({ ...m, features: [{ name: 'x', flags: { [bad]: 'true' } }] }), /not a feature switch/, bad);
  }
  assert.throws(() => manifestFlags({ ...m, features: [{ name: 'x', flags: { ENARA_ENGINE_V2: 'planner2; rm -rf /' } }] }), /short plain string/);
  assert.throws(() => manifestFlags({ ...m, features: [{ name: 'x', flags: { ENARA_ENGINE_V2: 'a b' } }] }), /short plain string/);
  // The real manifest: ESL5 setting + planner2c on lms-test; the kids pack stays off.
  // Owner decision (20 Nov): without graderV2, so LMS assignment auto-grading on lms-test stays as it is; learner memory phases 1-4 (workOn, sessionMemory, learnerProfile, whatWorks) on lms-test only.
  // Owner "You build it" (20 Nov): errors from Moodle quizzes (moodleQuiz); a school must still save a read-only token and switch it on.
  const real = manifestFlags(m).ENARA_ENGINE_V2;
  // Owner "go" for LIT_REVIEW_GAP_PLAN (20 Nov): workOnTrusted,oneTaskMethod on after its PR passed E2E.
  // Owner "go" for LIT_REVIEW_GAP_PLAN (20 Nov): spacedReview on after its PR passed E2E.
  // Owner "go" for LIT_REVIEW_GAP_PLAN (20 Nov): ruleOnWrong on after its PR passed E2E.
  // Owner "go" for LIT_REVIEW_GAP_PLAN (20 Nov): switchMove,spellingPattern,l1Lexical,childShort,reviewFirst,childRule,adaptiveSpacing,mixedReview,realChat,kidsAudioVisual,avatarSpeaking,kidsSpeaking,modelFallback,gradeAllSubjects,ragRewrite,ragReuse,groundedRefusal,topicMemory,methodFromEvidence,repairOnce,injectionCheck on after its PR passed E2E.
  // Brought up to date with the manifest (30 Nov 2026): modelFallback off (owner, 23 Nov, ae8910d02); assess*, mishkatSplit,
  // anamNoRecording and live* switched on by their own PRs after E2E.
  assert.equal(real, 'wrongAnswer,closing,selfCheck,clarity,hints,strandLog,levelExplicit,esl5,planner2,workOn,sessionMemory,learnerProfile,whatWorks,moodleQuiz,workOnTrusted,oneTaskMethod,spacedReview,ruleOnWrong,switchMove,spellingPattern,l1Lexical,childShort,reviewFirst,childRule,adaptiveSpacing,mixedReview,realChat,kidsAudioVisual,avatarSpeaking,kidsSpeaking,gradeAllSubjects,ragRewrite,ragReuse,groundedRefusal,topicMemory,methodFromEvidence,repairOnce,injectionCheck,assessTypesV1,assessGrading,assessSubjects,assessMedia,assessGen,dsGradeFirst,dsAnswerCheck,dsExamples,dsReplyChecks,dsTuning,dsFast,liveParallelGrade,mishkatSplit,mishkat7b,anamNoRecording,liveMute,liveCaptions,liveTimeUsed,liveExpressive,teach2,kidsPack,loadCaps,avatarSentences,avatarTeach,arabicRegister,avatarLiveTutor,avatarGestures,smartScreen,fushaTashkeel,mainWake,ourVoice,ourListen,ourListenEn,ourListenLangDetect,avatarSources,lessonScope,liveJoinSpeech,tutorReactions,panelContext,methodBandit,outcomeMap,selfEvolve,prediction');
  // Owner (5 Dec 2026): the teaching systems are installed in full on the tutor chat and the live avatar: teach2, kidsPack, loadCaps,
  // avatarSentences, avatarTeach and arabicRegister on. graderV2 (not validated) and "all" stay off.
  for (const off of ['all', 'graderV2']) assert.ok(!real.split(',').includes(off), off);
});

test('the flags manifest: the current lms-test set, switches only', () => {
  const flags = manifestFlags(manifest());
  for (const k of ['LMS_LTI_ENABLED', 'LMS_GRADE_PASSBACK_ENABLED', 'LMS_ROSTER_SYNC_ENABLED', 'LMS_DEEP_LINKING_ENABLED', 'GRADE_LEDGER_ENABLED', 'MAINTENANCE_ENDPOINTS_ENABLED']) assert.equal(flags[k], 'true', k);
  // Every switch is 'true' except the tutor engine's comma list (ENARA_ENGINE_V2), the tutor provider, knowledge tracing (KT_ENGINE, KT_METHODS)
  // and the Saudi pack's per-school lists (LMS_SA_*_SCHOOLS).
  assert.ok(Object.entries(flags).every(([k, v]) => k === 'ENARA_ENGINE_V2' || k.startsWith('TUTOR_LLM_') || k.startsWith('KT_ENGINE') || k === 'KT_METHODS' || /^LMS_SA_[A-Z]+_SCHOOLS$/.test(k) || k === 'LMS_EXAM_INTEGRITY_SCHOOLS' || k === 'AI_UNPAUSED_SCHOOLS' || k === 'MONGO_MAX_POOL_SIZE' || k === 'AVATAR_FACTORY_URL' || k === 'AVATAR_GATEWAY_URL' || k === 'AVATAR_GATEWAY_USD_PER_HOUR' || k === 'ENARA_VOICE_URL' || k === 'ENARA_VOICE_USD_PER_HOUR' || k === 'ENARA_LISTEN_URL' || k === 'MISHKAT7B_ENDPOINT' || k === 'MISHKAT_EMBED_ENDPOINT' || v === 'true'));
  // Knowledge tracing: on for every lms-test school (owner, 18 Dec 2026; rollback: shadow).
  assert.equal(flags.KT_ENGINE, 'on');
  // Saudi pack: on for the Saudi school only; the value must be a list of school ids.
  assert.equal(flags.LMS_SA_PACK_SCHOOLS, 'SA-RIYADH-DEMO,SA-JEDDAH-WAAD');
  assert.throws(() => manifestFlags({ ...manifest(), features: [{ name: 'x', flags: { LMS_SA_PACK_SCHOOLS: 'true:x' } }] }), /short plain string/);
  assert.throws(() => manifestFlags({ ...manifest(), features: [{ name: 'x', flags: { LMS_SA_PACK_SCHOOLS: '' } }] }), /short plain string/);
  // Exam integrity (docs/lms/ANTI_CHEAT.md): on for the Saudi demo school only; a list of school ids, nothing else.
  assert.equal(flags.LMS_EXAM_INTEGRITY_SCHOOLS, 'SA-RIYADH-DEMO');
  for (const bad of ['', 'true:x', 'a b', 'a,,b']) assert.throws(() => manifestFlags({ ...manifest(), features: [{ name: 'x', flags: { LMS_EXAM_INTEGRITY_SCHOOLS: bad } }] }), /short plain string/);
  const m = manifest();
  for (const bad of ['LMS_KEK', 'MAINTENANCE_TOKEN', 'MAINTENANCE_CI_TOKEN', 'LMS_TOOL_BASE_URL', 'MONGODB_URI', 'JWT_SECRET', 'VERCEL_TOKEN', 'MOODLE_TEST_WS_TOKEN', 'lms_lti_enabled']) {
    assert.throws(() => manifestFlags({ ...m, features: [{ name: 'x', flags: { [bad]: 'true' } }] }), /not a feature switch/, bad);
  }
  assert.throws(() => manifestFlags({ ...m, features: [{ name: 'x', flags: { LMS_X_ENABLED: 'true; rm -rf /' } }] }), /short plain string/);
  assert.throws(() => manifestFlags({ ...m, features: [{ name: 'a', flags: { LMS_X_ENABLED: 'true' } }, { name: 'b', flags: { LMS_X_ENABLED: 'false' } }] }), /"a" wants true, "b" wants false/);
  assert.throws(() => manifestFlags({ ...m, project: { ...m.project, id: 'prj_other' } }), /not for enara-lms-test/);
  assert.throws(() => manifestFlags({ ...m, project: { ...m.project, target: 'preview' } }), /production/);
});

test('KSA server marker: deployed when it serves the commit or a newer head containing it; failed at once on a rollback of it', () => {
  const want = 'a'.repeat(40);
  const newer = 'b'.repeat(40);
  const older = 'c'.repeat(40);
  const covers = (c) => c === newer;
  const m = (extra) => ({ project: PROJECT_NAME, branch: LIVE_BRANCH, ...extra });
  assert.equal(serverDeployState(null, want, covers).state, 'waiting');
  assert.deepEqual(serverDeployState(m({ commit: want }), want, covers), { state: 'deployed', detail: want });
  assert.deepEqual(serverDeployState(m({ commit: newer }), want, covers), { state: 'deployed', detail: newer });
  assert.equal(serverDeployState(m({ commit: older, attempt: { commit: want, result: 'deploying' } }), want, covers).state, 'waiting');
  assert.equal(serverDeployState(m({ commit: older, attempt: { commit: older, result: 'failed' } }), want, covers).state, 'waiting'); // an older failure is not this one
  const rb = serverDeployState(m({ commit: older, attempt: { commit: want, result: 'rolled_back' } }), want, covers);
  assert.equal(rb.state, 'failed');
  assert.match(rb.detail, /rolled back on the server/);
  assert.equal(serverDeployState(m({ commit: older, attempt: { commit: newer, result: 'failed' } }), want, covers).state, 'failed');
  assert.equal(serverDeployState(m({ commit: 'not-a-sha', attempt: { commit: 'x', result: 'failed' } }), want, () => true).state, 'waiting');
  assert.throws(() => serverDeployState({ project: 'enara-staging-alpha', branch: 'main', commit: want }, want, covers), /not enara-lms-test@lms-test-live/);
});

test('result line and PR comment', () => {
  assert.equal(resultLine({ title: 'LMS phase 5: rubrics', outcome: 'passed' }), 'LMS phase 5: rubrics: deployed to lms-test — passed');
  assert.equal(resultLine({ title: 'X', outcome: 'rolled_back', reason: 'health check failed at grade_received (no_score_at_mock)' }), 'X: deployed to lms-test — rolled back (health check failed at grade_received (no_score_at_mock))');
  assert.match(resultLine({ title: 'X', outcome: 'not_deployed', reason: 'merge failed' }), /^X: not deployed to lms-test \(merge failed\)$/);
  assert.match(resultLine({ title: 'X', outcome: 'rollback_failed', reason: 'r' }), /automatic rollback failed/);
  assert.doesNotMatch(resultLine({ title: 'a\nb', outcome: 'passed' }), /\n/);
  assert.equal(cleanReason(`Bearer ${'t'.repeat(40)} and ${'a1'.repeat(20)}`), 'Bearer *** and ***');
  const body = commentBody({ line: 'L', details: ['d1'] });
  assert.ok(body.endsWith('\n\n---\n_Generated by [Claude Code](https://claude.ai/code)_'));
  assert.ok(body.endsWith(COMMENT_FOOTER));
  assert.equal(healthFailure({ ok: false, steps: [{ name: 'ready', ok: true }, { name: 'lti_launch', ok: false, code: 'http_401_invalid_signature' }] }), 'health check failed at lti_launch (http_401_invalid_signature)');
  assert.equal(healthFailure({ ok: true, steps: [] }), null);
  assert.equal(healthFailure(null), 'health check gave no answer');
});

test('tutor provider switch: exact names and values only; the API key can never be set from the manifest', () => {
  const m = (flags) => ({ project: { name: 'enara-lms-test', id: 'prj_tuRpwEJLz1dEQOj6RSEk2xUpqtIn', target: 'production' }, features: [{ name: 'x', flags }] });
  const ok = { TUTOR_LLM_PROVIDER: 'deepseek', TUTOR_LLM_MODEL: 'deepseek-ai/DeepSeek-V4.1-Flash', TUTOR_LLM_ENDPOINT: 'https://enaraai--ep-deepseek-v4-1-flash-1017-server.us-west.modal.direct/v1', TUTOR_LLM_PRICE_IN: '0.07', TUTOR_LLM_PRICE_OUT: '0.28' };
  assert.deepEqual(manifestFlags(m(ok)), ok);
  assert.throws(() => manifestFlags(m({ TUTOR_LLM_PROVIDER: 'openai' })), /short plain string/);
  assert.throws(() => manifestFlags(m({ TUTOR_LLM_ENDPOINT: 'https://evil.example.com/v1' })), /short plain string/);
  assert.throws(() => manifestFlags(m({ TUTOR_LLM_API_KEY: 'x' })), /not a feature switch/);
});

test('AVATAR_FACTORY_URL takes only the ENARA Modal avatar-factory address; its token can never be set from the manifest', () => {
  const m = (flags) => ({ project: { name: 'enara-lms-test', id: 'prj_tuRpwEJLz1dEQOj6RSEk2xUpqtIn', target: 'production' }, features: [{ name: 'avatar', flags }] });
  for (const v of ['https://enaraai--avatar-factory-web.modal.run', 'https://enaraai--avatar-factory-api.us-east.modal.run']) assert.equal(manifestFlags(m({ AVATAR_FACTORY_URL: v })).AVATAR_FACTORY_URL, v);
  for (const bad of ['', 'http://enaraai--avatar-factory-web.modal.run', 'https://evil.example.com', 'https://enaraai--tutor-gemma-serve.modal.run', 'https://enaraai--avatar-factory-web.modal.run/x', 'https://enaraai--avatar-factory-web.modal.run.evil.com', 'https://enaraai--avatar-factory-api.evil.com.modal.run.x', 'https://enaraai--avatar-factory-api.a.b.modal.run']) assert.throws(() => manifestFlags(m({ AVATAR_FACTORY_URL: bad })), /short plain string/);
  assert.throws(() => manifestFlags(m({ AVATAR_FACTORY_TOKEN: 'x' })), /not a feature switch/);
});

test('ENARA_LISTEN_URL takes only the ENARA Modal enara-listen https address; it never carries a token', () => {
  const m = (flags) => ({ project: { name: 'enara-lms-test', id: 'prj_tuRpwEJLz1dEQOj6RSEk2xUpqtIn', target: 'production' }, features: [{ name: 'x', flags }] });
  assert.equal(manifestFlags(m({ ENARA_LISTEN_URL: 'https://enaraai--enara-listen-listen-web.modal.run' })).ENARA_LISTEN_URL, 'https://enaraai--enara-listen-listen-web.modal.run');
  for (const bad of ['', 'http://enaraai--enara-listen-listen-web.modal.run', 'https://enaraai--enara-listen-listen-web.modal.run/', 'https://enaraai--enara-listen-listen-web.modal.run/ws?t=x', 'https://enaraai--enara-voice-tts.modal.run', 'https://evil.example.com', 'https://enaraai--enara-listen.modal.run.evil.com']) assert.throws(() => manifestFlags(m({ ENARA_LISTEN_URL: bad })), /short plain string/, bad);
});

test('AVATAR_GATEWAY_URL takes only the avatar gateway\'s https sslip.io address; it never carries a token', () => {
  const m = (flags) => ({ project: { name: 'enara-lms-test', id: 'prj_tuRpwEJLz1dEQOj6RSEk2xUpqtIn', target: 'production' }, features: [{ name: 'avatar', flags }] });
  assert.equal(manifestFlags(m({ AVATAR_GATEWAY_URL: 'https://avatar.84-13-140-120.sslip.io' })).AVATAR_GATEWAY_URL, 'https://avatar.84-13-140-120.sslip.io');
  for (const bad of ['', 'http://avatar.84-13-140-120.sslip.io', 'https://avatar.84-13-140-120.sslip.io/', 'https://avatar.84-13-140-120.sslip.io/api', 'https://avatar.84-13-140-120.sslip.io.evil.com', 'https://live.84-13-140-120.sslip.io', 'https://avatar.84-13-140-999.sslip.io', 'https://evil.example.com', 'https://u:p@avatar.84-13-140-120.sslip.io']) assert.throws(() => manifestFlags(m({ AVATAR_GATEWAY_URL: bad })), /short plain string/, bad);
  assert.throws(() => manifestFlags(m({ AVATAR_GATEWAY_TOKEN: 'x' })), /not a feature switch/);
});

test('ENARA_VOICE_URL takes only the ENARA enara-voice Modal address; ENARA_VOICE_USD_PER_HOUR a plain positive rate', () => {
  const m = (flags) => ({ project: { id: 'prj_tuRpwEJLz1dEQOj6RSEk2xUpqtIn', name: 'enara-lms-test', target: 'production' }, features: [{ name: 'x', flags }] });
  for (const v of ['https://enaraai--enara-voice-tts.modal.run', 'https://enaraai--enara-voice-tts.us-east.modal.run']) assert.equal(manifestFlags(m({ ENARA_VOICE_URL: v })).ENARA_VOICE_URL, v);
  for (const bad of ['http://enaraai--enara-voice-tts.modal.run', 'https://evil--enara-voice-tts.modal.run', 'https://enaraai--enara-voice-tts.modal.run/x', 'https://user:pw@enaraai--enara-voice-tts.modal.run', 'https://enaraai--avatar-factory-api.modal.run']) assert.throws(() => manifestFlags(m({ ENARA_VOICE_URL: bad })), /short plain string/, bad);
  for (const v of ['1.0', '0.35', '2']) assert.equal(manifestFlags(m({ ENARA_VOICE_USD_PER_HOUR: v })).ENARA_VOICE_USD_PER_HOUR, v);
  for (const bad of ['0', '-1', '100', 'x']) assert.throws(() => manifestFlags(m({ ENARA_VOICE_USD_PER_HOUR: bad })), /short plain string/, bad);
  assert.throws(() => manifestFlags(m({ ENARA_VOICE_TOKEN: 'x' })), /not a feature switch/);
});

test('AVATAR_GATEWAY_USD_PER_HOUR takes a plain positive rate only', () => {
  const m = (flags) => ({ project: { name: 'enara-lms-test', id: 'prj_tuRpwEJLz1dEQOj6RSEk2xUpqtIn', target: 'production' }, features: [{ name: 'avatar rate', flags }] });
  for (const v of ['2.69', '0.91', '1', '99.9999']) assert.equal(manifestFlags(m({ AVATAR_GATEWAY_USD_PER_HOUR: v })).AVATAR_GATEWAY_USD_PER_HOUR, v);
  for (const bad of ['', '0', '0.0', '-1', '100', '2.69.1', '1e3', ' 2.69', '2,69', 'x']) assert.throws(() => manifestFlags(m({ AVATAR_GATEWAY_USD_PER_HOUR: bad })), /short plain string/, bad);
});

test('AI_UNPAUSED_SCHOOLS takes school ids, each with an optional daily cap in USD, nothing else', () => {
  const m = (flags) => ({ project: { name: 'enara-lms-test', id: 'prj_tuRpwEJLz1dEQOj6RSEk2xUpqtIn', target: 'production' }, features: [{ name: 'sa', flags }] });
  for (const v of ['SA-RIYADH-DEMO', 'SA-RIYADH-DEMO:5', 'SA-RIYADH-DEMO:2.5,LT-SCHOOL-A']) assert.equal(manifestFlags(m({ AI_UNPAUSED_SCHOOLS: v })).AI_UNPAUSED_SCHOOLS, v);
  for (const bad of ['', 'a b', 'SA:5:6', 'SA:-1', 'SA:1000', 'SA:5.123', 'a,,b', 'SA:x']) assert.throws(() => manifestFlags(m({ AI_UNPAUSED_SCHOOLS: bad })), /short plain string/);
});

test('MONGO_MAX_POOL_SIZE takes a whole number from 1 to 100, nothing else; the connection string is never a flag', () => {
  const m = (flags) => ({ project: { name: 'enara-lms-test', id: 'prj_tuRpwEJLz1dEQOj6RSEk2xUpqtIn', target: 'production' }, features: [{ name: 'pool', flags }] });
  for (const v of ['1', '25', '100']) assert.equal(manifestFlags(m({ MONGO_MAX_POOL_SIZE: v })).MONGO_MAX_POOL_SIZE, v);
  for (const bad of ['', '0', '101', '025', '2.5', '25 ', 'x']) assert.throws(() => manifestFlags(m({ MONGO_MAX_POOL_SIZE: bad })), /short plain string/);
  assert.throws(() => manifestFlags(m({ MONGODB_URI: 'x' })), /not a feature switch/);
});

test('a test-only stand-in (a name with MOCK) can never be set on lms-test', () => {
  const m = (flags) => ({ project: { name: 'enara-lms-test', id: 'prj_tuRpwEJLz1dEQOj6RSEk2xUpqtIn', target: 'production' }, features: [{ name: 'x', flags }] });
  assert.throws(() => manifestFlags(m({ LMS_E2E_MOCK_AI: 'true' })), /not a feature switch/);
});

test('knowledge tracing: KT_ENGINE takes off | shadow | on and KT_ENGINE_ON_SCHOOLS a list of school ids, nothing else', () => {
  const m = (flags) => ({ project: { name: 'enara-lms-test', id: 'prj_tuRpwEJLz1dEQOj6RSEk2xUpqtIn', target: 'production' }, features: [{ name: 'kt', flags }] });
  for (const v of ['off', 'shadow', 'on']) assert.equal(manifestFlags(m({ KT_ENGINE: v })).KT_ENGINE, v);
  assert.equal(manifestFlags(m({ KT_ENGINE_ON_SCHOOLS: 'LT-SCHOOL-A,school_2' })).KT_ENGINE_ON_SCHOOLS, 'LT-SCHOOL-A,school_2');
  for (const bad of ['ON', 'true', 'shadow,on', '']) assert.throws(() => manifestFlags(m({ KT_ENGINE: bad })), /short plain string/);
  for (const bad of ['a b', 'a;b', 'x'.repeat(65), 'a,,b']) assert.throws(() => manifestFlags(m({ KT_ENGINE_ON_SCHOOLS: bad })), /short plain string/);
  assert.throws(() => manifestFlags(m({ KT_ENGINE_KEY: 'on' })), /not a feature switch/);
  assert.equal(manifestFlags(m({ KT_METHODS: 'retrievalFirst,fadeByMastery' })).KT_METHODS, 'retrievalFirst,fadeByMastery');
  for (const bad of ['retrievalfirst', 'retrievalFirst,', 'retrievalFirst,loadCaps', 'true', '']) assert.throws(() => manifestFlags(m({ KT_METHODS: bad })), /short plain string/);
});

test('Modal move (8 Dec 2026): the second workspace is allowed for voice, listening, the tutor and Mishkat7B; no other workspace or path', () => {
  const m = (flags) => ({ project: { name: 'enara-lms-test', id: 'prj_tuRpwEJLz1dEQOj6RSEk2xUpqtIn', target: 'production' }, features: [{ name: 'x', flags }] });
  const ok = {
    ENARA_VOICE_URL: 'https://mohamedsaberelkholy--enara-voice-tts.us-east.modal.run',
    ENARA_LISTEN_URL: 'https://mohamedsaberelkholy--enara-listen-listen-web.us-east.modal.run',
    TUTOR_LLM_ENDPOINT: 'https://mohamedsaberelkholy--tutor-relay-web.us-east.modal.run/v1',
    MISHKAT7B_ENDPOINT: 'https://mohamedsaberelkholy--mishkat-allam-mishkat-web.us-east.modal.run',
    MISHKAT_EMBED_ENDPOINT: 'https://mohamedsaberelkholy--anticheat-embed-web.us-east.modal.run',
  };
  for (const [k, v] of Object.entries(ok)) assert.equal(manifestFlags(m({ [k]: v }))[k], v, k);
  assert.equal(manifestFlags(m({ MISHKAT7B_ENDPOINT: 'https://enaraai--mishkat-allam-mishkat-web.us-east.modal.run' })).MISHKAT7B_ENDPOINT, 'https://enaraai--mishkat-allam-mishkat-web.us-east.modal.run');
  for (const bad of ['https://evil--mishkat-allam-mishkat-web.us-east.modal.run', 'http://mohamedsaberelkholy--mishkat-allam-mishkat-web.us-east.modal.run', 'https://mohamedsaberelkholy--mishkat-allam-mishkat-web.us-east.modal.run/grade', 'https://mohamedsaberelkholy--enara-voice-tts.us-east.modal.run'])
    assert.throws(() => manifestFlags(m({ MISHKAT7B_ENDPOINT: bad })), /short plain string/, bad);
  for (const bad of ['https://evil--anticheat-embed-web.us-east.modal.run', 'https://mohamedsaberelkholy--anticheat-embed-web.us-east.modal.run/embed', 'https://mohamedsaberelkholy--anticheat-embed-other.modal.run'])
    assert.throws(() => manifestFlags(m({ MISHKAT_EMBED_ENDPOINT: bad })), /short plain string/, bad);
  for (const bad of ['https://evilmohamedsaberelkholy--enara-voice-tts.modal.run', 'https://mohamedsaberelkholy-x--enara-voice-tts.modal.run'])
    assert.throws(() => manifestFlags(m({ ENARA_VOICE_URL: bad })), /short plain string/, bad);
  assert.throws(() => manifestFlags(m({ TUTOR_LLM_ENDPOINT: 'https://evil--tutor-relay-web.us-east.modal.run/v1' })));
});
