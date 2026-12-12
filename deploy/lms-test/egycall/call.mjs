// Owner, 12 Dec 2026 ("جرب أنت الأفاتار واتكلم معاه مصري"): ONE real call on lms-test with a learner who speaks Egyptian Arabic
// (real student clips from the STT set, CLIPS dir) and one English sentence with a pause in its middle. Next to the recording it
// writes call.json: per turn what the tutor was sent as heard (the query-stream request), the tutor's reply, whether a board came,
// and whether the "getting ready" notice was on screen. Copied from ../musetalk/lesson.mjs:
// MuseTalk live teacher (7 Dec owner GO, docs/lms/PLAN_MUSETALK_LIVE.md): ONE real lesson on lms-test.enara.app ONLY,
// through the real path: a seed learner signs in (the shared seed password from the GitHub secret SEED_USER_PASSWORD),
// opens a lesson's live AI tutor in Google Chrome, starts the call and speaks a few turns with a synthetic voice
// (Piper, ../expressive/tts.py) through a fake microphone. ENARA answers (tutor model -> our voice service -> the live
// teacher room); the teacher's video and voice, as the learner's page receives them, are recorded to lesson.webm
// (MediaRecorder on the room's own <video> and <audio>, saved in 1 s pieces). test.enara.app is frozen: every URL goes
// through assertSiteUrl (lms-test only). Secrets and tokens are never printed or written.
//
//   node lesson.mjs        plan.json: learner, turns, seconds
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
mkdirSync(join(OUT, 'debug'), { recursive: true });
const log = (...a) => console.log(...a);
const summary = (s) => { log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mask = (t) => String(t).replace(/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, '<jwt>').replace(/[A-Za-z0-9+/_=-]{40,}/g, '<long>');

async function site(path, init = {}) {
  return fetch(assertSiteUrl(`${SITE}${path}`), { redirect: 'manual', ...init, signal: AbortSignal.timeout(init.timeoutMs ?? 60_000) });
}
async function login(email) {
  const r = await site('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PW }) });
  const j = await r.json().catch(() => ({}));
  return r.ok && j.token ? { token: j.token, user: j.user } : { status: r.status, code: j.code ?? j.error?.code ?? null };
}

// ---------- learner speech (Piper)
let tts;
function startTts() {
  if (tts) return tts;
  const proc = spawn('python', [join(HERE, '..', 'expressive', 'tts.py'), process.env.PIPER_VOICES], { stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = [];
  createInterface({ input: proc.stdout }).on('line', (l) => waiting.shift()?.(l));
  tts = (text, voice, out) => new Promise((resolve) => { waiting.push(resolve); proc.stdin.write(`${JSON.stringify({ text, voice, out })}\n`); });
  tts.close = () => proc.stdin.end();
  return tts;
}
let ttsN = 0;
async function speech(text, voice) {
  const out = join(OUT, 'debug', `u${++ttsN}.wav`);
  await startTts()(text, voice, out);
  return readFileSync(out).toString('base64');
}
const CLIPS = process.env.CLIPS || join(HERE, 'clips');
let clipList = null;
function clipsOf(set) {
  clipList ??= JSON.parse(readFileSync(join(CLIPS, 'manifest.json'), 'utf8'));
  return clipList.filter((c) => c.set === set);
}

// ---------- in-page fake microphone and the recorder of the teacher room (added before the app loads)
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
    await new Promise((r) => { src.onended = r; src.start(); });
    return Math.round(buf.duration * 1000);
  };
  window.__says = [];
  let rec = null;
  window.__recStart = () => {
    const box = document.querySelector('[data-testid="live-avatar-room"]');
    const v = box && box.querySelector('video');
    const a = box && box.querySelector('audio');
    if (!v || !v.captureStream || !v.videoWidth) return false;
    const tracks = [...v.captureStream().getVideoTracks(), ...(a && a.captureStream ? a.captureStream().getAudioTracks() : [])];
    rec = new MediaRecorder(new MediaStream(tracks), { mimeType: 'video/webm;codecs=vp8,opus', videoBitsPerSecond: 2_500_000 });
    window.__t0 = performance.now();
    rec.ondataavailable = async (e) => {
      if (!e.data.size) return;
      const buf = new Uint8Array(await e.data.arrayBuffer());
      let s = '';
      for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      await window.__saveChunk(btoa(s));
    };
    rec.start(1000);
    return { w: v.videoWidth, h: v.videoHeight, audio: !!(a && a.captureStream) };
  };
  window.__recStop = () => new Promise((resolve) => { if (!rec) return resolve(false); rec.onstop = () => setTimeout(() => resolve(true), 1500); rec.stop(); rec = null; });
  window.__now = () => (window.__t0 ? (performance.now() - window.__t0) / 1000 : null);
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
const snap = (page, name) => page.screenshot({ path: join(OUT, 'debug', `${name}.png`) }).catch(() => undefined);

async function openCallScreen(page, subject) {
  const LESSON_PREF = { english: [/routine/i, /family/i, /greeting/i], maths: [/equation/i, /fraction/i, /decimal/i] }[subject];
  const COURSE = { english: /English\s*[–-]/, maths: /Math\w*\s*[–-]/ }[subject];
  await page.goto(`${SITE}/`, { waitUntil: 'networkidle', timeout: 90_000 }).catch(() => undefined);
  const tour = page.getByRole('button', { name: /Skip tour|تخطّ/ });
  if (await tour.first().waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false)) await tour.first().dispatchEvent('click');
  await snap(page, '1-home');
  await clickOne(page, 'My learning', [page.getByRole('button', { name: 'My learning', exact: true }), page.getByRole('link', { name: 'My learning' })]);
  await clickOne(page, `${subject} course`, [page.getByRole('button', { name: COURSE })], 90_000);
  await clickOne(page, 'lesson', LESSON_PREF.map((re) => page.getByRole('button', { name: re })), 60_000);
  await snap(page, '2-lesson');
  await clickOne(page, 'Live AI Tutor', [page.getByRole('button', { name: /Live AI Tutor/ })], 30_000);
  await clickOne(page, 'face picker: skip', [page.getByRole('button', { name: /Skip for now/ })], 4000);
  const ok = await page.getByRole('button', { name: 'Start call' }).waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false);
  await snap(page, '3-start');
  return ok;
}

async function lesson(browser) {
  const L = plan.learner;
  const result = { email: null, start: null, rec: null, turns: [], says: [], errors: [] };
  let auth = null;
  for (const email of [L.email, ...(L.fallback ?? [])]) { auth = await login(email); if (auth.token) { result.email = email.split('@')[0]; break; } result.errors.push(`login ${email.split('@')[0]} ${auth.status} ${auth.code}`); }
  if (!auth?.token) return result;
  await site('/api/auth/tour/complete', { method: 'POST', headers: { Authorization: `Bearer ${auth.token}` } }).catch(() => undefined);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, permissions: ['microphone'] });
  await context.addInitScript(([token, user]) => {
    if (window.top !== window) return;
    try { for (const store of [localStorage, sessionStorage]) { store.setItem('enara_token', token); store.setItem('enara_user', JSON.stringify({ ...user, tourPending: false })); store.setItem('enara_ui_role', 'student'); } } catch { /* blocked */ }
  }, [auth.token, auth.user]);
  await context.addInitScript(INIT);
  const page = await context.newPage();
  const webm = join(OUT, 'lesson.webm');
  writeFileSync(webm, Buffer.alloc(0));
  await page.exposeFunction('__saveChunk', (b64) => { appendFileSync(webm, Buffer.from(b64, 'base64')); return true; });
  page.on('pageerror', (e) => result.errors.length < 30 && result.errors.push(`pageerror ${mask(e.message).slice(0, 200)}`));
  // What the page could not reach (hosts only, nothing secret): console errors, failed requests, websockets.
  result.net = [];
  const note = (x) => { if (result.net.length < 80) result.net.push(x); };
  const host = (u) => { try { const x = new URL(u); return `${x.protocol}//${x.host}${x.pathname.slice(0, 40)}`; } catch { return '?'; } };
  page.on('console', (m) => { if (m.type() === 'error' || /\[AVATAR\]|listen|room/i.test(m.text())) note(`console ${m.type()} ${mask(m.text()).slice(0, 220)}`); });
  page.on('requestfailed', (q) => note(`failed ${host(q.url())} ${q.failure()?.errorText ?? ''}`));
  page.on('response', (r) => { if (r.status() >= 400 && /\/api\/avatar\//.test(r.url())) note(`http ${r.status()} ${host(r.url())}`); });
  page.on('websocket', (ws) => {
    const h = host(ws.url());
    const t0 = Date.now();
    let got = 0;
    note(`ws open ${h}`);
    ws.on('framereceived', (f) => { if (got++ < 3 && typeof f.payload === 'string') note(`ws ${h} <- ${mask(f.payload).slice(0, 120)}`); });
    ws.on('close', () => note(`ws close ${h} after ${Math.round((Date.now() - t0) / 1000)} s, ${got} frames in`));
    ws.on('socketerror', (e) => note(`ws error ${h} ${String(e).slice(0, 120)}`));
  });
  const calls = [];
  page.on('request', (q) => {
    if (!q.url().endsWith('/api/avatar/query-stream')) return;
    let body = {};
    try { body = JSON.parse(q.postData() || '{}'); } catch { /* not JSON */ }
    const last = (body.messages || []).filter((m) => m.role === 'user').pop();
    const c = { at_s: null, kind: body.kind, heard: body.kind === 'turn' ? last?.content ?? null : null, reply: '', board: false, waits: 0, status: null, cut: false };
    calls.push(c);
    q.__c = c;
    page.evaluate(() => window.__now()).then((t) => { c.at_s = t == null ? null : Math.round(t * 10) / 10; }).catch(() => undefined);
    q.response().then(async (r) => {
      c.status = r?.status() ?? null;
      const text = await r.text();
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        let d; try { d = JSON.parse(line); } catch { continue; }
        if (typeof d.content === 'string') c.reply += d.content;
        if (typeof d.boardPage === 'string' || d.visual === 'drawing') c.board = true;
        if (d.wait === 'voice') c.waits += 1;
      }
    }).catch(() => { c.cut = true; });
  });
  result.calls = calls;
  // The "getting ready" notice: sampled twice a second for the whole call.
  result.notice = [];
  let sampling = true;
  (async () => {
    let on = false;
    while (sampling) {
      const now = await page.getByTestId('teacher-preparing').isVisible().catch(() => false);
      if (now !== on) { on = now; result.notice.push({ at_s: await page.evaluate(() => window.__now()).catch(() => null), shown: on }); }
      await sleep(500);
    }
  })();
  result.stopSampling = () => { sampling = false; };
  page.on('response', async (r) => {
    if (r.url().endsWith('/api/avatar/session') && r.request().method() === 'POST') {
      const j = await r.json().catch(() => null);
      result.start = j ? { status: r.status(), speech: j.speech ?? null, room: !!(j.avatar_room || j.room) } : { status: r.status() };
    }
  });
  try {
    if (!(await openCallScreen(page, L.subject)) && !(await openCallScreen(page, L.subject))) { result.errors.push('no Start call button'); return result; }
    const startBtn = page.getByRole('button', { name: 'Start call' });
    await startBtn.click({ timeout: 10_000 }).catch(async (e) => {
      log(`  Start call: plain click failed: ${mask(e?.message ?? e).slice(0, 900)}`);
      await snap(page, '3b-start-blocked');
      await startBtn.dispatchEvent('click');
    });
    log('  call started');
    // The teacher's room: its video is playing (a cold card needs about a minute).
    const inRoom = await page.waitForFunction(() => { const v = document.querySelector('[data-testid="live-avatar-room"] video'); return v && v.videoWidth > 0 && v.currentTime > 0.5; }, null, { timeout: 150_000 }).then(() => true, () => false);
    await snap(page, '4-connected');
    // No teacher video: the call goes on with the voice (the hearing is what this run checks); nothing is recorded then.
    if (!inRoom) result.errors.push('teacher video did not start');
    result.rec = inRoom ? await page.evaluate(() => window.__recStart()) : null;
    log(`  recording ${JSON.stringify(result.rec)}`);
    if (!result.rec) await page.evaluate(() => { window.__t0 = performance.now(); });
    await sleep(plan.firstWaitS * 1000);  // the call's own greeting first
    await snap(page, '4b-greeting');
    let n = 0;
    const used = {};
    for (const turn of plan.turns) {
      const t = await page.evaluate(() => window.__now());
      let said; let ms = 0;
      if (turn.clip) {
        const c = clipsOf(turn.clip)[used[turn.clip] = (used[turn.clip] ?? -1) + 1];
        if (!c) { result.errors.push(`no ${turn.clip} clip`); continue; }
        said = c.ref;
        ms = await page.evaluate((b64) => window.__learnerSay(b64), readFileSync(join(CLIPS, `${c.id}.wav`)).toString('base64'));
      } else {
        said = turn.parts.join(' | ');
        for (let i = 0; i < turn.parts.length; i++) {
          if (i) await sleep(turn.pauseMs);
          ms += await page.evaluate((b64) => window.__learnerSay(b64), await speech(turn.parts[i], L.voice));
        }
      }
      result.turns.push({ at_s: Math.round(t * 10) / 10, kind: turn.clip ?? 'english, with a pause', said, ms });
      log(`  said at ${t?.toFixed(1)} s (${turn.clip ?? 'tts'})`);
      await sleep(plan.afterTurnS * 1000);
      await snap(page, `turn-${++n}`);
    }
  } catch (e) {
    result.errors.push(`harness ${mask(e?.message ?? e).slice(0, 200)}`);
  } finally {
    result.stopSampling?.(); delete result.stopSampling;
    result.captions = await page.locator('[data-testid="live-caption-line"]').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-who')}: ${e.textContent}`)).catch(() => []);
    await page.evaluate(() => window.__recStop()).catch(() => false);
    result.recorded_s = await page.evaluate(() => window.__now()).catch(() => null);
    await snap(page, '5-end');
    await page.locator('.fixed.inset-0 button').filter({ has: page.locator('svg.lucide-x') }).first().click({ timeout: 5000 }).catch(() => undefined);
    await sleep(2000);
    await context.close().catch(() => undefined);
  }
  return result;
}

async function main() {
  if (!plan.run) { summary('plan.json run is false: nothing recorded'); return; }
  if (!PW) throw new Error('SEED_USER_PASSWORD is not set');
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true, channel: 'chrome', args: ['--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  let r;
  try { r = await lesson(browser); } finally { await browser.close().catch(() => undefined); tts?.close?.(); }
  writeFileSync(join(OUT, 'call.json'), JSON.stringify(r, null, 1));
  log('CALL_JSON ' + JSON.stringify(r));
  summary(`LESSON learner=${r.email ?? '-'} start=${JSON.stringify(r.start)} rec=${JSON.stringify(r.rec)} turns=${r.turns.length} recorded_s=${r.recorded_s?.toFixed?.(1)} errors=${JSON.stringify(r.errors)}`);
  if (!r.calls?.some((c) => c.kind === 'turn')) process.exitCode = 1;
}

main().catch((e) => { log(`FAILED: ${mask(e?.message ?? e).slice(0, 300)}`); process.exitCode = 1; });
