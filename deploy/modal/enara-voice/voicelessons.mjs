// Three real live-tutor lessons at the same time on lms-test.enara.app ONLY (fusha, Egyptian, English), through the same
// routes the browser uses, after an enara-voice deploy (PLAN_COST_50EGP voice track). test.enara.app is frozen: never called.
// Per lesson: a seed learner's short session (maintenance route), a lesson call, then TURNS turns. Each turn: the learner's
// words (DeepSeek playing a fixed learner, through the maintenance llm-compare route; no Anthropic model), the tutor's reply
// from /api/avatar/query-stream (the real ENARA engine) with its speech inside the reply stream (speak: true), as the browser
// asks for it: {say, s} starts a sentence, {audio, s} carries its PCM, {said} ends it. SPEECH=speak instead cuts the text into
// sentences as an older browser did (SentenceSplitter) and asks each from /api/avatar/speak the moment it exists. The sentences
// play back in real time one after the other; then the learner "speaks" (3 s) before the next turn. Records, per sentence, first
// audio (from the moment the sentence exists), playback stalls and audio seconds, and per turn the reply start (from the request).
// Secrets (LMSTEST_MAINTENANCE_TOKEN) are never printed.   node voicelessons.mjs <out dir>
import { writeFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { SITE, assertSiteUrl } from '../../lms-test/lib.mjs';

const OUT = process.argv[2] || './out';
mkdirSync(OUT, { recursive: true });
const CI_TOKEN = process.env.LMSTEST_MAINTENANCE_TOKEN || process.env.CI_TOKEN;
const TURNS = Number(process.env.LESSON_TURNS || 8);
const INLINE = (process.env.SPEECH || 'inline') !== 'speak';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const summary = (s) => { console.log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n\n`); };
const site = (path, init = {}) => fetch(assertSiteUrl(`${SITE}${path}`), { redirect: 'manual', ...init, signal: AbortSignal.timeout(init.timeoutMs ?? 90_000) });

const LESSONS = [
  { id: 'fusha', email: 'nadine.nasser@school.enara.app', subject: /science|علوم/i, lang: 'arabic',
    first: 'مرحبًا يا أستاذ. هل يمكنك أن تشرح لي درس اليوم ثم تسألني سؤالًا؟',
    persona: 'أنت طالبة عمرها 14 سنة في درس علوم. تكتبين بالعربية الفصحى فقط، بجمل قصيرة، وتخطئين أحيانًا.' },
  { id: 'egyptian', email: 'khaled.nasser@school.enara.app', subject: /العربية|arabic/i, lang: 'arabic',
    first: 'أهلا يا مستر. ممكن تشرحلي الدرس النهارده وبعدين تسألني سؤال؟',
    persona: 'إنت طفل مصري عندك 10 سنين في درس. بتتكلم باللهجة المصرية بس (مش فصحى)، جمل قصيرة، وساعات بتغلط.' },
  { id: 'english', email: 'hassan.shaker@school.enara.app', subject: /english/i, lang: 'english',
    first: 'Hello. Can you explain today\'s lesson and then ask me a question, please?',
    persona: 'You are an adult beginner (CEFR A1), 30 years old, from Egypt. Very short simple sentences, basic mistakes.' },
];
const RULES = {
  arabic: 'تؤدي دور متعلم في مكالمة صوتية مع معلم. اكتب فقط ما تقوله بعد ذلك: جملة أو جملتان قصيرتان، بلا رموز تعبيرية ولا وصف، ولا تذكر أنك ذكاء اصطناعي. أجب عن سؤال المعلم بنفسك.',
  english: 'You role-play a learner in a spoken call with a tutor. Write ONLY what you say next: one or two short sentences, no emojis, no stage directions, never mention being an AI. Answer the tutor yourself, at your level.',
};

class SentenceSplitter { // frontend/services/sentenceSplitter.ts, as the browser cuts the streamed reply
  constructor() { this.buffer = ''; this.emitted = false; }
  push(text) {
    this.buffer += text; const out = [];
    if (!this.emitted) {
      const comma = /^(.{8,}?[,،;:])\s/.exec(this.buffer);
      if (comma && !/[.!?؟\n]/.test(comma[1])) { out.push(comma[1].trim()); this.buffer = this.buffer.slice(comma[0].length); this.emitted = true; }
    }
    const re = /[^.!?؟\n]*[.!?؟\n]+(\s+|$)/g; let last = 0; let m;
    while ((m = re.exec(this.buffer)) && m[0]) {
      const end = m.index + m[0].length;
      if (end === this.buffer.length && !/\s$/.test(m[0])) break;
      const s = this.buffer.slice(last, end).trim(); if (s.length >= 2) out.push(s); last = end;
    }
    this.buffer = this.buffer.slice(last); if (out.length) this.emitted = true;
    if (this.buffer.length > 220) { const cut = this.buffer.lastIndexOf(' ', 200); if (cut > 40) { out.push(this.buffer.slice(0, cut).trim()); this.buffer = this.buffer.slice(cut); } }
    return out;
  }
  flush() { const r = this.buffer.trim(); this.buffer = ''; return r ? [r] : []; }
}
const languageOfText = (t) => (/[؀-ۿ]/.test(t) ? 'arabic' : 'english');

async function deepseek(system, messages) {
  for (let i = 0; i < 3; i++) {
    const r = await site('/api/maintenance/llm-compare', { method: 'POST', headers: { Authorization: `Bearer ${CI_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ system, messages, max_tokens: 120 }) }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (j.ok && String(j.text ?? '').trim()) return String(j.text).trim();
    await sleep(3000 * (i + 1));
  }
  return null;
}

async function lesson(L) {
  const out = { id: L.id, sentences: [], turns: 0, errors: [] };
  const t = await site('/api/maintenance/test-session', { method: 'POST', headers: { Authorization: `Bearer ${CI_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: L.email, minutes: 30 }) });
  const tj = await t.json().catch(() => ({}));
  if (!t.ok || !tj.token) { out.errors.push(`test session ${t.status}`); return out; }
  const get = (path, init = {}) => site(path, { ...init, headers: { Authorization: `Bearer ${tj.token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) } });
  const list = await (await get('/api/me/courses')).json().catch(() => []);
  const courses = Array.isArray(list) ? list : (list?.courses ?? []);
  const course = courses.find((c) => L.subject.test(`${c.name ?? ''} ${c.title ?? ''} ${c.subject ?? ''}`)) ?? courses[0];
  if (!course) { out.errors.push('no course'); return out; }
  const courseId = String(course.id ?? course.courseId);
  const tree = await (await get(`/api/me/courses/${encodeURIComponent(courseId)}`)).json().catch(() => null);
  const lsn = (tree?.modules ?? []).flatMap((m) => m.lessons ?? [])[0];
  const start = await get('/api/avatar/session', { method: 'POST', body: JSON.stringify({ course_id: courseId, lesson_id: lsn?.id, lesson_title: lsn?.title ?? String(course.name ?? ''), subject: String(course.subject ?? ''), preferred_language: L.lang }) });
  const sj = await start.json().catch(() => ({}));
  if (!start.ok || !sj.session_id) { out.errors.push(`call start ${start.status} ${sj.code ?? ''}`); return out; }
  out.lesson = lsn?.title ?? null;
  const t0 = Date.now();
  const history = [];
  const saved = [];
  let seq = 0; // each sentence's place in the lesson, as the browser sends it
  try {
    for (let n = 0; n < TURNS; n++) {
      let said = n === 0 ? L.first : await deepseek(`${RULES[L.lang]}\n${L.persona}`, [{ role: 'user', content: '(The call starts.)' }, ...history.map((h) => ({ role: h.role === 'user' ? 'assistant' : 'user', content: h.content }))]);
      said = (said ?? (L.lang === 'english' ? "I don't know." : 'مش عارف.')).replace(/\s+/g, ' ').slice(0, 240);
      history.push({ role: 'user', content: said });
      const tReq = Date.now();
      const r = await get('/api/avatar/query-stream', { method: 'POST', timeoutMs: 120_000, body: JSON.stringify({ session_id: sj.session_id, messages: history.slice(-12), ...(INLINE ? { speak: true } : {}) }) });
      const inline = INLINE && r.headers.get('x-enara-speech') === 'inline';
      if (INLINE && !inline) out.errors.push(`turn ${n}: no speech in the reply stream (${r.status})`);
      const voiced = new Map(); // inline: sentence number -> its audio as it arrives
      const split = new SentenceSplitter();
      const asks = [];
      let text = ''; let buf = '';
      const ask = (s) => { // the browser asks each sentence's audio at once; the server keeps one at a time per lesson
        const tAsk = Date.now();
        asks.push(get('/api/avatar/speak', { method: 'POST', timeoutMs: 180_000, body: JSON.stringify({ session_id: sj.session_id, text: s, language: languageOfText(s), seq: seq++ }) })
          .then(async (res) => {
            const chunks = []; let first = null; const arr = []; let bytes = 0;
            if (res.body) for await (const c of res.body) { first ??= Date.now() - tAsk; arr.push([Date.now() - tAsk, bytes / 32000]); bytes += c.length; chunks.push(Buffer.from(c)); }
            return { s, status: res.status, tAsk, first, arr, audio_s: bytes / 32000, pcm: Buffer.concat(chunks) };
          }).catch((e) => ({ s, status: 0, error: e.name, tAsk, arr: [], audio_s: 0 })));
      };
      if (r.body) {
        const dec = new TextDecoder();
        for await (const c of r.body) {
          buf += dec.decode(c, { stream: true });
          let i;
          while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i); buf = buf.slice(i + 1);
            let j = {}; try { j = JSON.parse(line); } catch { /* not a JSON line */ }
            if (j.content) { text += j.content; if (!inline) split.push(j.content).forEach(ask); }
            const now = Date.now();
            if (inline && typeof j.say === 'string') voiced.set(j.s, { s: j.say, status: 200, tAsk: now, first: null, arr: [], bytes: 0, chunks: [] });
            const a = inline && typeof j.audio === 'string' ? voiced.get(j.s) : null;
            if (a) { const b = Buffer.from(j.audio, 'base64'); a.first ??= now - a.tAsk; a.arr.push([now - a.tAsk, a.bytes / 32000]); a.bytes += b.length; a.chunks.push(b); }
            if (j.voice === 'unavailable') out.errors.push(`turn ${n}: voice unavailable`);
          }
        }
      }
      if (!inline) split.flush().forEach(ask);
      const spoken = inline
        ? [...voiced.entries()].sort((x, y) => x[0] - y[0]).map(([, x]) => ({ ...x, audio_s: x.bytes / 32000, pcm: Buffer.concat(x.chunks) }))
        : await Promise.all(asks);
      history.push({ role: 'assistant', content: text || '...' });
      out.turns += 1;
      let playEnd = Date.now();
      for (const [k, a] of spoken.entries()) { // played one after the other, in real time
        if (a.status !== 200 || !a.audio_s) { out.errors.push(`speak ${a.status} ${a.error ?? ''}`); continue; }
        const begin = Math.max(playEnd, a.tAsk + a.first);
        let stall = 0;
        for (const [ms, cum] of a.arr) { const need = begin + cum * 1000 + stall; if (a.tAsk + ms > need) stall += a.tAsk + ms - need; }
        playEnd = begin + a.audio_s * 1000 + stall;
        // turn_start_ms: from the learner's words being sent to the reply's first audio (brain, tashkeel, queue and voice).
        out.sentences.push({ turn: n, chars: a.s.length, first_audio_ms: a.first, ...(k === 0 ? { turn_start_ms: a.tAsk + a.first - tReq } : {}),
          audio_s: +a.audio_s.toFixed(2), stall_ms: Math.round(stall), text: a.s.slice(0, 80) });
        if (saved.length < 3) saved.push(a.pcm);
      }
      if (playEnd > Date.now()) await sleep(playEnd - Date.now()); // the learner listens
      await sleep(3000); // then speaks
    }
  } finally {
    await get(`/api/avatar/session/${encodeURIComponent(sj.session_id)}`, { method: 'DELETE' }).catch(() => undefined);
  }
  out.wall_s = +((Date.now() - t0) / 1000).toFixed(1);
  saved.forEach((pcm, k) => {
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16);
    h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32);
    h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
    writeFileSync(join(OUT, `lesson_${L.id}_${k + 1}.wav`), Buffer.concat([h, pcm]));
  });
  return out;
}

if (!CI_TOKEN) { summary('LESSONS FAILED: no maintenance token in the environment'); process.exit(1); }
const started = new Date();
const vc = await (async () => {
  const t = await site('/api/maintenance/test-session', { method: 'POST', headers: { Authorization: `Bearer ${CI_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: LESSONS[0].email, minutes: 5 }) });
  const tj = await t.json().catch(() => ({}));
  // The lesson page wakes the voice when it opens (POST /api/avatar/warm, #266); a student starts the call a little later.
  await site('/api/avatar/warm', { method: 'POST', headers: { Authorization: `Bearer ${tj.token}` } }).catch(() => undefined);
  const r = await site('/api/avatar/voice-check', { headers: { Authorization: `Bearer ${tj.token}` } }).catch(() => null);
  return r ? r.json().catch(() => ({})) : {};
})();
await sleep(Number(process.env.PAGE_TO_CALL_MS || 20_000));
const res = await Promise.all(LESSONS.map((L, i) => sleep(i * 4000).then(() => lesson(L))));
const pct = (v, p) => { const a = v.filter((x) => x != null).sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(a.length * p))] : null; };
const all = res.flatMap((r) => r.sentences);
const report = {
  site: SITE, speech: INLINE ? 'inline' : 'speak', started: started.toISOString(), ended: new Date().toISOString(), voiceCheck: vc,
  lessons: res.map((r) => ({ id: r.id, lesson: r.lesson, turns: r.turns, wall_s: r.wall_s, sentences: r.sentences.length, errors: r.errors,
    first_audio_ms_p50: pct(r.sentences.map((x) => x.first_audio_ms), 0.5), first_audio_ms_p95: pct(r.sentences.map((x) => x.first_audio_ms), 0.95),
    turn_start_ms_p50: pct(r.sentences.map((x) => x.turn_start_ms), 0.5), turn_start_ms_p95: pct(r.sentences.map((x) => x.turn_start_ms), 0.95),
    stalled: r.sentences.filter((x) => x.stall_ms > 50).length, audio_s: +r.sentences.reduce((a, x) => a + x.audio_s, 0).toFixed(1) })),
  lesson_hours: +(res.reduce((a, r) => a + (r.wall_s || 0), 0) / 3600).toFixed(4),
  first_audio_ms_p95: pct(all.map((x) => x.first_audio_ms), 0.95), turn_start_ms_p95: pct(all.map((x) => x.turn_start_ms), 0.95), stalled: all.filter((x) => x.stall_ms > 50).length, sentences: all.length,
};
writeFileSync(join(OUT, 'voicelessons.json'), JSON.stringify({ ...report, detail: res }, null, 1));
for (const l of report.lessons) summary(`LESSON ${l.id}: ${l.turns} turns, ${l.sentences} sentences, ${l.wall_s} s, first audio p50 ${l.first_audio_ms_p50} ms / p95 ${l.first_audio_ms_p95} ms, reply start p50 ${l.turn_start_ms_p50} ms / p95 ${l.turn_start_ms_p95} ms, stalls ${l.stalled}, errors ${l.errors.length}`);
summary(`LESSONS (${report.speech}): ${report.lesson_hours} lesson-hours, ${report.sentences} sentences, reply start p95 ${report.turn_start_ms_p95} ms, first audio p95 ${report.first_audio_ms_p95} ms, stalls ${report.stalled}; ElevenLabs on lms-test: ${JSON.stringify(vc.tts ?? vc)}`);
const ok = res.every((r) => r.turns >= Math.min(3, TURNS) && r.sentences.length > 0);
process.exit(ok ? 0 : 1);
