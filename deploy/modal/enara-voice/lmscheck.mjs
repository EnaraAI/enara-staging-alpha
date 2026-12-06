// One short fusha sentence on lms-test.enara.app ONLY, through the live tutor's own speech route (POST /api/avatar/speak, the
// path every tutor sentence takes), after an enara-voice deploy (PLAN_VOICE_SNAPSHOT). test.enara.app is frozen: never called.
// A seed learner's short session from the maintenance route; a lesson call is started, one sentence spoken, the call ended.
// Passes when the sentence comes back as audio. That it is our voice: ElevenLabs' status on lms-test (/api/avatar/voice-check)
// and enara-voice's own request log line, which the workflow prints next to this.
// Secrets (LMSTEST_MAINTENANCE_TOKEN) are never printed.   node lmscheck.mjs <out dir>
import { writeFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { SITE, assertSiteUrl } from '../../lms-test/lib.mjs';

const OUT = process.argv[2] || './out';
mkdirSync(OUT, { recursive: true });
const CI_TOKEN = process.env.LMSTEST_MAINTENANCE_TOKEN || process.env.CI_TOKEN;
const LEARNER = 'nadine.nasser@school.enara.app'; // seed learner (the fusha lesson of the lms-test voice check)
const SENTENCE = 'أَحْسَنْتَ يَا بَطَلُ، إِجَابَتُكَ صَحِيحَةٌ.';
const summary = (s) => { console.log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n\n`); };
const site = (path, init = {}) => fetch(assertSiteUrl(`${SITE}${path}`), { redirect: 'manual', ...init, signal: AbortSignal.timeout(init.timeoutMs ?? 90_000) });

function fail(why) { summary(`LMSCHECK FAILED: ${why}`); process.exit(1); }
if (!CI_TOKEN) fail('no maintenance token in the environment');

const t = await site('/api/maintenance/test-session', { method: 'POST', headers: { Authorization: `Bearer ${CI_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: LEARNER, minutes: 10 }) });
const tj = await t.json().catch(() => ({}));
if (!t.ok || !tj.token) fail(`test session ${t.status} ${tj.code ?? ''}`);
const get = (path, init = {}) => site(path, { ...init, headers: { Authorization: `Bearer ${tj.token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) } });

const vc = await get('/api/avatar/voice-check').then(async (r) => ({ status: r.status, ...(await r.json().catch(() => ({}))) })).catch((e) => ({ error: e.name }));
const list = await (await get('/api/me/courses')).json().catch(() => []);
const courses = Array.isArray(list) ? list : (list?.courses ?? []);
const course = courses.find((c) => /science|علوم/i.test(`${c.name ?? ''} ${c.title ?? ''} ${c.subject ?? ''}`)) ?? courses[0];
if (!course) fail('the seed learner has no course');
const courseId = String(course.id ?? course.courseId);
const tree = await (await get(`/api/me/courses/${encodeURIComponent(courseId)}`)).json().catch(() => null);
const lesson = (tree?.modules ?? []).flatMap((m) => m.lessons ?? [])[0];
const start = await get('/api/avatar/session', { method: 'POST', body: JSON.stringify({ course_id: courseId, lesson_id: lesson?.id, lesson_title: lesson?.title ?? String(course.name ?? ''), subject: String(course.subject ?? ''), preferred_language: 'arabic' }) });
const sj = await start.json().catch(() => ({}));
if (!start.ok || !sj.session_id) fail(`lesson call start ${start.status} ${sj.code ?? sj.error?.code ?? ''}`);

const res = { site: SITE, voiceCheck: vc, sentence: SENTENCE, at: new Date().toISOString() };
try {
  const t0 = Date.now();
  const r = await get('/api/avatar/speak', { method: 'POST', timeoutMs: 180_000, body: JSON.stringify({ session_id: sj.session_id, text: SENTENCE, language: 'arabic' }) });
  let first = null;
  const parts = [];
  if (r.body) for await (const c of r.body) { first ??= Date.now() - t0; parts.push(Buffer.from(c)); }
  const pcm = Buffer.concat(parts);
  Object.assign(res, { status: r.status, type: r.headers.get('content-type'), first_audio_ms: first, total_ms: Date.now() - t0, audio_s: +(pcm.length / 32000).toFixed(2) });
  if (r.ok && pcm.length) {
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16);
    h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32);
    h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
    writeFileSync(join(OUT, 'lmscheck_fusha.wav'), Buffer.concat([h, pcm]));
  }
} finally {
  await get(`/api/avatar/session/${encodeURIComponent(sj.session_id)}`, { method: 'DELETE' }).catch(() => undefined);
}
writeFileSync(join(OUT, 'lmscheck.json'), JSON.stringify(res, null, 1));
const ok = res.status === 200 && res.audio_s >= 0.5;
summary(`LMSCHECK ${ok ? 'OK' : 'FAILED'}: one fusha sentence on lms-test via /api/avatar/speak: status ${res.status}, first audio ${res.first_audio_ms} ms, ` +
  `audio ${res.audio_s} s; ElevenLabs on lms-test: ${JSON.stringify(vc.tts ?? vc)}`);
process.exit(ok ? 0 : 1);
