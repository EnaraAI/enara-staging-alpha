// Our voice after the deploy (owner GO, 6 Dec 2026; PLAN_VOICE_LIVE): real live-tutor lessons on lms-test.enara.app ONLY, voice-only
// (speak: true, the browser's own voice path: PCM inline in /api/avatar/query-stream). test.enara.app is frozen: never called.
//   1. Cold-start probe: one short lesson while our voice is cold (its containers stopped by the workflow): every sentence must
//      still be spoken (ElevenLabs when it works; on lms-test, with no ElevenLabs, our voice waited for), never silence.
//   2. Our voice is woken (/warm on the voice endpoint) and the 60 s skip-after-failure passes.
//   3. Three lessons: fusha, Egyptian, English (an opening + 2 learner turns each). Per sentence: text -> first audio; per turn:
//      the learner's turn -> first audio. The tutor's audio is saved as WAV (whole lesson, and its first 30 s).
// Secrets (SEED_USER_PASSWORD, LMSTEST_MAINTENANCE_TOKEN) are never printed or written.
//   node check.mjs     writes $VC_OUT/results.json, $VC_OUT/*.wav
import { writeFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { join } from 'node:path';
import { SITE, assertSiteUrl } from '../lib.mjs';

const OUT = process.env.VC_OUT || './out';
mkdirSync(OUT, { recursive: true });
const PW = process.env.SEED_USER_PASSWORD;
const CI_TOKEN = process.env.LMSTEST_MAINTENANCE_TOKEN;
const VOICE = 'https://enaraai--enara-voice-tts.us-east.modal.run';
const summary = (s) => { console.log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const site = (path, init = {}) => fetch(assertSiteUrl(`${SITE}${path}`), { redirect: 'manual', ...init, signal: AbortSignal.timeout(init.timeoutMs ?? 90_000) });

const LESSONS = [
  { id: 'probe-cold-english', email: 'nadine.soliman@school.enara.app', subject: /english/i, lang: 'english', turns: [] },
  { id: 'fusha', email: 'nadine.nasser@school.enara.app', subject: /science|علوم/i, lang: 'arabic',
    turns: ['مرحبًا يا أستاذ. هل يمكنك أن تشرح لي فكرة هذا الدرس بجمل قصيرة من فضلك؟', 'نعم، فهمت الفكرة. ما السؤال التالي من فضلك؟'] },
  { id: 'egyptian', email: 'khaled.nasser@school.enara.app', subject: /العربية|arabic/i, lang: 'arabic',
    turns: ['أهلا يا أستاذ، ممكن تشرحلي الدرس ده بسرعة؟', 'تمام كده، فهمت. طب إيه السؤال اللي بعده؟'] },
  { id: 'english', email: 'hassan.shaker@school.enara.app', subject: /english/i, lang: 'english',
    turns: ['Hello. Can you explain this lesson to me in short sentences, please?', 'Yes, I understand. What is the next question, please?'] },
];

// A seed learner's short session from the maintenance route (no password used); the password sign-in only as a fallback.
const why = {};
async function login(email) {
  const t = await site('/api/maintenance/test-session', { method: 'POST', headers: { Authorization: `Bearer ${CI_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, minutes: 20 }) });
  const tj = await t.json().catch(() => ({}));
  if (t.ok && tj.token) return tj.token;
  const r = await site('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PW }) });
  const j = await r.json().catch(() => ({}));
  if (r.ok && j.token) return j.token;
  why[email] = `test-session ${t.status} ${tj.code ?? ''}; login ${r.status} ${j.code ?? j.error?.code ?? ''}`;
  return null;
}
const asUser = (token) => (path, init = {}) => site(path, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers ?? {}) } });
async function subjectLesson(get, subject) {
  const list = await (await get('/api/me/courses')).json().catch(() => []);
  const courses = Array.isArray(list) ? list : (list?.courses ?? []);
  const course = courses.find((c) => subject.test(`${c.name ?? ''} ${c.courseName ?? ''} ${c.title ?? ''} ${c.subject ?? ''}`)) ?? courses[0];
  if (!course) return null;
  const courseId = String(course.id ?? course.courseId);
  const tree = await (await get(`/api/me/courses/${encodeURIComponent(courseId)}`)).json().catch(() => null);
  const lessons = (tree?.modules ?? []).flatMap((m) => m.lessons ?? []);
  const lesson = lessons[0];
  return { courseId, lessonId: lesson?.id, lessonTitle: lesson?.title ?? String(course.name ?? course.title ?? ''), subject: String(course.subject ?? '') };
}

function wav(pcm) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

// One turn: read the NDJSON stream as it arrives; per sentence the time its text line came and its first audio line.
async function turn(get, sessionId, messages, kind, lang) {
  const t0 = Date.now();
  const r = await get('/api/avatar/query-stream', { method: 'POST', timeoutMs: 300_000,
    body: JSON.stringify({ session_id: sessionId, messages, speak: true, language: lang, ...(kind ? { kind } : {}) }) });
  const sent = new Map();
  const pcm = [];
  let text = '';
  let buf = '';
  // keep-alive lines (#266) while a sentence waits for a cold voice: how many, and when the first came
  let waits = 0;
  let t_first_wait = null;
  const dec = new TextDecoder();
  const take = (l) => {
    let j; try { j = JSON.parse(l); } catch { return; }
    const now = Date.now() - t0;
    if (j.content) text += j.content;
    if (j.wait === 'voice') { waits++; t_first_wait ??= now; }
    if (j.say !== undefined) sent.set(j.s, { s: j.s, say: j.say, gesture: j.gesture ?? null, t_say: now, t_audio: null, bytes: 0 });
    if (j.audio) {
      const b = Buffer.from(j.audio, 'base64');
      pcm.push(b);
      const x = sent.get(j.s);
      if (x) { if (x.t_audio === null) x.t_audio = now; x.bytes += b.length; }
    }
  };
  if (r.body) {
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) take(l); }
    }
  }
  if (buf.trim()) take(buf.trim());
  const ss = [...sent.values()].map((x) => ({ ...x, say_to_audio_ms: x.t_audio === null ? null : x.t_audio - x.t_say, audio_s: +(x.bytes / 32000).toFixed(2) }));
  const firsts = ss.map((x) => x.t_audio).filter((v) => v !== null);
  return { status: r.status, ms: Date.now() - t0, first_audio_ms: firsts.length ? Math.min(...firsts) : null, waits, t_first_wait, sentences: ss, text, pcm: Buffer.concat(pcm) };
}

async function lesson(L) {
  const token = await login(L.email);
  if (!token) return { id: L.id, error: `login (${why[L.email]})` };
  const get = asUser(token);
  let les = null;
  for (let i = 0; i < 3 && !les; i++) { les = await subjectLesson(get, L.subject).catch(() => null); if (!les) await sleep(5000); }
  if (!les) return { id: L.id, error: 'no course' };
  const t_start = Date.now();
  const start = await get('/api/avatar/session', { method: 'POST', body: JSON.stringify({ course_id: les.courseId, lesson_id: les.lessonId, lesson_title: les.lessonTitle, subject: les.subject, preferred_language: L.lang }) });
  const sj = await start.json().catch(() => ({}));
  if (!start.ok || !sj.session_id) return { id: L.id, error: `start ${start.status} ${sj.code ?? sj.error?.code ?? ''}` };
  const out = { id: L.id, lesson: les.lessonTitle, subject: les.subject, t_start: new Date(t_start).toISOString(), turns: [] };
  const history = [];
  const pcm = [];
  try {
    const op = await turn(get, sj.session_id, [], 'opening', L.lang);
    pcm.push(op.pcm);
    out.turns.push({ n: 0, said: '(opening)', ...op, pcm: undefined });
    history.push({ role: 'assistant', content: op.text || '...' });
    for (const [n, said] of L.turns.entries()) {
      history.push({ role: 'user', content: said });
      const t = await turn(get, sj.session_id, history.slice(-12), null, L.lang);
      pcm.push(t.pcm);
      out.turns.push({ n: n + 1, said, ...t, pcm: undefined });
      history.push({ role: 'assistant', content: t.text || '...' });
    }
  } catch (e) {
    // one broken turn (e.g. a cut stream) ends this lesson only: its audio so far is still saved and the other lessons run
    out.turns.push({ n: out.turns.length, error: String(e?.cause?.message ?? e?.message ?? e) });
  } finally {
    await get(`/api/avatar/session/${encodeURIComponent(sj.session_id)}`, { method: 'DELETE' }).catch(() => undefined);
  }
  out.t_end = new Date().toISOString();
  const all = Buffer.concat(pcm);
  writeFileSync(join(OUT, `${L.id}.wav`), wav(all));
  writeFileSync(join(OUT, `${L.id}_30s.wav`), wav(all.subarray(0, 30 * 32000)));
  out.audio_s = +(all.length / 32000).toFixed(1);
  return out;
}

const pct = (v, p) => { const a = v.filter((x) => x !== null).sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(a.length * p))] : null; };
const res = { site: SITE, lessons: [] };
// ElevenLabs on lms-test right now (GET /api/avatar/voice-check: pass or fail only), as a learner.
{
  const tok = await login(LESSONS[3].email);
  const r = tok ? await asUser(tok)('/api/avatar/voice-check').catch(() => null) : null;
  res.voiceCheck = r ? { status: r.status, ...(await r.json().catch(() => ({}))) } : { error: `login (${why[LESSONS[3].email]})` };
  summary(`VOICE_CHECK ${JSON.stringify(res.voiceCheck)}`);
  if (process.env.VC_ONLY_CHECK === '1') { writeFileSync(join(OUT, 'results.json'), JSON.stringify(res, null, 1)); process.exit(0); }
}
const safeLesson = (L) => lesson(L).catch((e) => ({ id: L.id, error: String(e?.message ?? e) }));
const probe = await safeLesson(LESSONS[0]);
res.lessons.push(probe);
// wake our voice (the same token derivation as the server and .github/workflows/enara-voice.yml), then let the skip window pass
const vtok = createHmac('sha256', CI_TOKEN).update('enara-voice/v1').digest('hex');
const tw = Date.now();
const w = await fetch(`${VOICE}/warm`, { method: 'POST', headers: { Authorization: `Bearer ${vtok}` }, signal: AbortSignal.timeout(600_000) }).catch((e) => ({ ok: false, status: String(e.name) }));
res.warm = { status: w.status, ms: Date.now() - tw, ...(w.ok ? await w.json().catch(() => ({})) : {}) };
await sleep(10_000);
for (const L of LESSONS.slice(1)) res.lessons.push(await safeLesson(L));
writeFileSync(join(OUT, 'results.json'), JSON.stringify(res, null, 1));
for (const L of res.lessons) {
  if (L.error) { summary(`LESSON ${L.id}: ERROR ${L.error}`); continue; }
  const ss = L.turns.flatMap((t) => t.sentences ?? []);
  summary(`LESSON ${L.id} (${L.lesson}): turns ${L.turns.map((t) => t.status ?? `ERR(${t.error})`).join('/')}, sentences ${ss.length}, unvoiced ${ss.filter((x) => x.t_audio === null).length}, ` +
    `turn first audio ms ${L.turns.map((t) => t.first_audio_ms).join('/')}, wait lines ${L.turns.map((t) => t.waits ?? 0).join('/')}, sentence text->audio ms p50 ${pct(ss.map((x) => x.say_to_audio_ms), 0.5)} p95 ${pct(ss.map((x) => x.say_to_audio_ms), 0.95)}, audio ${L.audio_s}s, ${L.t_start} -> ${L.t_end}`);
}
summary(`WARM ${JSON.stringify(res.warm)}`);
