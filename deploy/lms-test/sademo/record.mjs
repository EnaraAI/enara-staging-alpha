// Saudi demo (14 Dec 2026, owner-approved): ONE real live lesson on lms-test.enara.app ONLY, recorded for the 1:00 PM demo.
// The trial learner tester01@riyadh signs in with the shared seed password (GitHub secret SEED_USER_PASSWORD, never printed),
// opens "English – الأول المتوسط (تجريبي)", Unit 9, the Live AI Tutor, starts the call, and speaks the scripted turns with a
// synthetic Piper voice through a fake microphone. Recorded: the WHOLE page (Chrome screencast, 1440x900, every frame with its
// time) and the teacher room's own video + audio (MediaRecorder); finish.py makes the mp4. Up to plan.takes takes: a take whose
// teacher video comes late or whose board never draws is recorded again. test.enara.app is frozen: every URL goes through
// assertSiteUrl (lms-test only). Tokens are never printed or written.
import { readFileSync, writeFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SITE, assertSiteUrl } from '../lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = process.env.LESSON_OUT || join(HERE, 'out');
const plan = JSON.parse(readFileSync(join(HERE, 'plan.json'), 'utf8'));
const PW = process.env.SEED_USER_PASSWORD;
mkdirSync(OUT, { recursive: true });
const log = (...a) => console.log(...a);
const summary = (s) => { log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n\n`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mask = (t) => String(t).replace(/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, '<jwt>').replace(/[A-Za-z0-9+/_=-]{40,}/g, '<long>');
const site = (path, init = {}) => fetch(assertSiteUrl(`${SITE}${path}`), { redirect: 'manual', ...init, signal: AbortSignal.timeout(init.timeoutMs ?? 60_000) });

async function login(email) {
  const r = await site('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PW }) });
  const j = await r.json().catch(() => ({}));
  return r.ok && j.token ? { token: j.token, user: j.user } : { status: r.status, code: j.code ?? j.error?.code ?? null };
}

let tts;
function startTts() {
  if (tts) return tts;
  const proc = spawn('python', [join(HERE, 'tts.py'), process.env.PIPER_VOICES], { stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = [];
  createInterface({ input: proc.stdout }).on('line', (l) => waiting.shift()?.(l));
  tts = (text, voice, out) => new Promise((resolve) => { waiting.push(resolve); proc.stdin.write(`${JSON.stringify({ text, voice, out })}\n`); });
  tts.close = () => proc.stdin.end();
  return tts;
}

// In-page fake microphone, the teacher room's recorder and its audio level (added before the app loads).
const INIT = () => {
  if (window.top !== window) return;
  const ctx = new AudioContext({ sampleRate: 48000 });
  const dest = ctx.createMediaStreamDestination();
  const noise = ctx.createBufferSource();
  const nb = ctx.createBuffer(1, 96000, 48000);
  const nd = nb.getChannelData(0);
  for (let i = 0; i < nd.length; i++) nd[i] = (Math.random() * 2 - 1) * 0.0005;
  noise.buffer = nb; noise.loop = true; noise.connect(dest); noise.start();
  const md = navigator.mediaDevices;
  md.getUserMedia = async (c) => {
    if (c && c.video) throw new DOMException('no camera', 'NotFoundError');
    await ctx.resume();
    return new MediaStream(dest.stream.getAudioTracks().map((t) => t.clone()));
  };
  md.enumerateDevices = async () => [{ deviceId: 'fake-mic', kind: 'audioinput', label: 'Synthetic learner', groupId: 'g', toJSON() { return this; } }];
  window.__learnerSay = async (b64) => {
    await ctx.resume();
    const bin = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
    const buf = await ctx.decodeAudioData(bin.buffer);
    const src = ctx.createBufferSource();
    src.buffer = buf; src.connect(dest);
    const start = Date.now();
    await new Promise((r) => { src.onended = r; src.start(); });
    return { start, ms: Math.round(buf.duration * 1000) };
  };
  let rec = null;
  window.__lastLoud = 0;
  window.__recStart = () => {
    const box = document.querySelector('[data-testid="live-avatar-room"]');
    const v = box && box.querySelector('video');
    const a = box && box.querySelector('audio');
    if (!v || !v.captureStream || !v.videoWidth) return false;
    const at = a && a.captureStream ? a.captureStream().getAudioTracks() : [];
    const tracks = [...v.captureStream().getVideoTracks(), ...at];
    if (at.length) {  // the teacher's loudness, to wait for the end of each reply
      const an = ctx.createAnalyser(); an.fftSize = 2048;
      ctx.createMediaStreamSource(new MediaStream(at)).connect(an);
      const d = new Float32Array(2048);
      setInterval(() => { an.getFloatTimeDomainData(d); let s = 0; for (const x of d) s += x * x; if (Math.sqrt(s / d.length) > 0.01) window.__lastLoud = Date.now(); }, 100);
    }
    rec = new MediaRecorder(new MediaStream(tracks), { mimeType: 'video/webm;codecs=vp8,opus', videoBitsPerSecond: 3_000_000 });
    rec.ondataavailable = async (e) => {
      if (!e.data.size) return;
      const buf = new Uint8Array(await e.data.arrayBuffer());
      let s = '';
      for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      await window.__saveChunk(btoa(s));
    };
    const t0 = Date.now();
    rec.start(1000);
    return { t0, w: v.videoWidth, h: v.videoHeight, audio: at.length > 0 };
  };
  window.__recStop = () => new Promise((resolve) => { if (!rec) return resolve(false); rec.onstop = () => setTimeout(() => resolve(true), 1500); rec.stop(); rec = null; });
};

async function clickOne(page, label, locators, timeout = 20_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    for (const l of locators) {
      const el = l.first();
      if (await el.isVisible().catch(() => false) && await el.isEnabled().catch(() => false)) { await el.click(); log(`  click ${label}`); await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined); return true; }
    }
    const retry = page.getByRole('button', { name: /^(Try again|Retry)$/ }).first();
    if (await retry.isVisible().catch(() => false)) { log(`  retry while waiting for ${label}`); await retry.click().catch(() => undefined); await sleep(3000); }
    await sleep(500);
  }
  log(`  ${label}: not found`);
  return false;
}

async function openCallScreen(page, dbg) {
  await page.goto(`${SITE}/`, { waitUntil: 'networkidle', timeout: 90_000 }).catch(() => undefined);
  const tour = page.getByRole('button', { name: /Skip tour|تخطّ/ });
  if (await tour.first().waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false)) await tour.first().dispatchEvent('click');
  await page.screenshot({ path: join(dbg, '1-home.png') }).catch(() => undefined);
  await clickOne(page, 'My learning', [page.getByRole('button', { name: /^(My learning|تعلّمي|تعلمي)$/ }), page.getByRole('link', { name: /My learning|تعلّمي|تعلمي/ })]);
  await clickOne(page, 'course', [page.getByRole('button', { name: new RegExp(plan.course) }), page.getByText(new RegExp(plan.course))], 90_000);
  await clickOne(page, 'lesson', [page.getByRole('button', { name: new RegExp(plan.lesson) }), page.getByText(new RegExp(plan.lesson))], 60_000);
  await page.screenshot({ path: join(dbg, '2-lesson.png') }).catch(() => undefined);
  await clickOne(page, 'Live AI Tutor', [page.getByRole('button', { name: /Live AI Tutor|المعلم الحي|المدرس الحي/ })], 30_000);
  await clickOne(page, 'face picker: skip', [page.getByRole('button', { name: /Skip for now|تخطّ/ })], 4000);
  const ok = await page.getByRole('button', { name: /Start call|ابدأ المكالمة/ }).first().waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false);
  await page.screenshot({ path: join(dbg, '3-start.png') }).catch(() => undefined);
  return ok;
}

async function take(browser, auth, n) {
  const dir = join(OUT, `take${n}`); const frames = join(dir, 'frames'); const dbg = join(dir, 'debug');
  mkdirSync(frames, { recursive: true }); mkdirSync(dbg, { recursive: true });
  const r = { take: n, start: null, rec: null, callClickAt: null, roomAt: null, turns: [], replies: [], errors: [], frames: 0 };
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, permissions: ['microphone'], locale: 'en-US' });
  await context.addInitScript(([token, user]) => {
    if (window.top !== window) return;
    try { for (const store of [localStorage, sessionStorage]) { store.setItem('enara_token', token); store.setItem('enara_user', JSON.stringify({ ...user, tourPending: false })); store.setItem('enara_ui_role', 'student'); } } catch { /* blocked */ }
  }, [auth.token, auth.user]);
  await context.addInitScript(INIT);
  const page = await context.newPage();
  const webm = join(dir, 'teacher.webm');
  writeFileSync(webm, Buffer.alloc(0));
  await page.exposeFunction('__saveChunk', (b64) => { appendFileSync(webm, Buffer.from(b64, 'base64')); return true; });
  page.on('pageerror', (e) => r.errors.length < 30 && r.errors.push(`pageerror ${mask(e.message).slice(0, 160)}`));
  let streams = 0; let lastStreamEnd = 0;
  page.on('request', (q) => { if (q.url().includes('/api/avatar/query-stream')) streams++; });
  page.on('response', async (res) => {
    const u = res.url();
    if (u.endsWith('/api/avatar/session') && res.request().method() === 'POST') {
      const j = await res.json().catch(() => null);
      r.start = j ? { status: res.status(), room: !!j.avatar_room, provider: j.provider ?? null, code: j.code ?? null } : { status: res.status() };
    }
    if (u.includes('/api/avatar/query-stream')) {
      const body = await res.text().catch(() => '');
      lastStreamEnd = Date.now();
      r.replies.push({ at: Date.now(), status: res.status(), board: /"board"\s*:|"boardPage"|"visual"\s*:/.test(body), chars: (body.match(/"content"\s*:\s*"([^"]*)"/g) ?? []).join('').length });
    }
  });
  // The whole page, every frame with its time (written as it comes; acked at once).
  const cdp = await context.newCDPSession(page);
  const index = [];
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    const f = `f${String(index.length).padStart(6, '0')}.jpg`;
    writeFileSync(join(frames, f), Buffer.from(data, 'base64'));
    index.push([f, metadata.timestamp]);
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => undefined);
  });
  try {
    if (!(await openCallScreen(page, dbg)) && !(await openCallScreen(page, dbg))) { r.errors.push('no Start call button'); return r; }
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 88, maxWidth: 1440, maxHeight: 900, everyNthFrame: 1 });
    r.callClickAt = Date.now();
    await page.getByRole('button', { name: /Start call|ابدأ المكالمة/ }).first().click();
    log(`  take ${n}: call started`);
    const inRoom = await page.waitForFunction(() => { const v = document.querySelector('[data-testid="live-avatar-room"] video'); return v && v.videoWidth > 0 && v.currentTime > 0.5; }, null, { timeout: 150_000, polling: 250 }).then(() => true, () => false);
    r.roomAt = Date.now();
    await page.screenshot({ path: join(dbg, '4-connected.png') }).catch(() => undefined);
    if (!inRoom) { r.errors.push('teacher video did not start'); return r; }
    r.rec = await page.evaluate(() => window.__recStart());
    log(`  take ${n}: teacher on screen after ${((r.roomAt - r.callClickAt) / 1000).toFixed(1)} s; recording ${JSON.stringify(r.rec)}`);
    // The call's own greeting: until it has been spoken and the teacher is quiet.
    await waitReplyDone(page, 0, () => streams, () => lastStreamEnd, plan.firstWaitMaxS);
    for (const t of plan.turns) {
      const b64 = await speechB64(t.text, t.voice, join(dbg, `u${r.turns.length + 1}.wav`));
      const before = streams;
      const said = await page.evaluate((x) => window.__learnerSay(x), b64);
      r.turns.push({ said: t.text, voice: t.voice, wav: `u${r.turns.length + 1}.wav`, start: said.start, ms: said.ms });
      log(`  take ${n}: said "${t.text}"`);
      await waitReplyDone(page, before, () => streams, () => lastStreamEnd, plan.turnWaitMaxS);
    }
    await sleep(1500);
  } catch (e) {
    r.errors.push(`harness ${mask(e?.message ?? e).slice(0, 200)}`);
  } finally {
    await page.evaluate(() => window.__recStop()).catch(() => false);
    await cdp.send('Page.stopScreencast').catch(() => undefined);
    r.endAt = Date.now();
    await page.screenshot({ path: join(dbg, '5-end.png') }).catch(() => undefined);
    await page.locator('.fixed.inset-0 button').filter({ has: page.locator('svg.lucide-x') }).first().click({ timeout: 5000 }).catch(() => undefined);
    await sleep(2000);
    await context.close().catch(() => undefined);
    writeFileSync(join(dir, 'frames.json'), JSON.stringify(index));
    r.frames = index.length;
    writeFileSync(join(dir, 'take.json'), JSON.stringify(r, null, 1));
  }
  return r;
}

let ttsN = 0;
async function speechB64(text, voice, out) {
  ttsN++;
  await startTts()(text, voice, out);
  return readFileSync(out).toString('base64');
}

// A reply is done when its stream has ended and the teacher has been quiet for 2.5 s (at most maxS seconds).
async function waitReplyDone(page, before, streams, lastEnd, maxS) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxS * 1000) {
    await sleep(500);
    if (streams() <= before || lastEnd() < t0) continue;
    const lastLoud = await page.evaluate(() => window.__lastLoud).catch(() => 0);
    if (Date.now() - Math.max(lastEnd(), lastLoud) > 2500) return true;
  }
  return false;
}

async function main() {
  if (!plan.run) { summary('plan.json run is false: nothing recorded'); return; }
  if (!PW) throw new Error('SEED_USER_PASSWORD is not set');
  const auth = await login(plan.learner);
  if (!auth.token) { summary(`LESSON login ${plan.learner.split('@')[0]} refused: ${auth.status} ${auth.code}`); process.exitCode = 1; return; }
  await site('/api/auth/tour/complete', { method: 'POST', headers: { Authorization: `Bearer ${auth.token}` } }).catch(() => undefined);
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true, channel: 'chrome', args: ['--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--window-size=1440,900'] });
  const takes = [];
  try {
    for (let n = 1; n <= plan.takes; n++) {
      const r = await take(browser, auth, n);
      const late = r.roomAt && r.callClickAt ? (r.roomAt - r.callClickAt) / 1000 : null;
      const board = r.replies.some((x) => x.board);
      r.verdict = { teacherOnScreenS: late, board, turns: r.turns.length, replies: r.replies.length, good: Boolean(r.rec) && late !== null && late <= plan.lateS && board && r.turns.length === plan.turns.length };
      takes.push(r);
      summary(`TAKE ${n}: start ${JSON.stringify(r.start)}, teacher on screen after ${late?.toFixed?.(1)} s, board ${board}, turns ${r.turns.length}, replies ${r.replies.length} (${r.replies.map((x) => `${x.status}${x.board ? '+board' : ''}`).join(' ')}), frames ${r.frames}, errors ${JSON.stringify(r.errors)}`);
      if (r.verdict.good) break;
    }
  } finally { await browser.close().catch(() => undefined); tts?.close?.(); }
  const best = takes.find((t) => t.verdict.good) ?? takes.filter((t) => t.rec).sort((a, b) => b.turns.length - a.turns.length)[0];
  writeFileSync(join(OUT, 'takes.json'), JSON.stringify({ best: best?.take ?? null, takes: takes.map((t) => ({ take: t.take, verdict: t.verdict })) }, null, 1));
  summary(`LESSON best take ${best?.take ?? '-'}`);
  if (!best) process.exitCode = 1;
}

main().catch((e) => { log(`FAILED: ${mask(e?.message ?? e).slice(0, 300)}`); process.exitCode = 1; });
