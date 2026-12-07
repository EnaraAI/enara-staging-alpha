// Smart board fix re-test (PR #281, 7 Dec) on the MuseTalk live teacher + smart board proof harness: real lessons on lms-test.enara.app ONLY, through the real
// path: a seed learner signs in (the shared seed password from the GitHub secret SEED_USER_PASSWORD), opens a lesson's
// live AI tutor in Google Chrome, starts the call and speaks a few turns with a synthetic voice (Piper, ./tts.py) through
// a fake microphone. ENARA answers (tutor model -> our voice service -> the live teacher room) and builds the smart board.
// Per lesson it saves: lesson.webm (the teacher's room video + voice, as the page receives them; for the lip-sync check),
// page.webm (the whole page: board + tutor, Playwright's recording) and lesson.json (turn times, when the board's first
// item appeared after each turn, the board's steps, the call's features). test.enara.app is frozen: every URL goes
// through assertSiteUrl (lms-test only). Secrets and tokens are never printed or written.
//
//   node lesson.mjs        plan.json: run, lessons[]
import { readFileSync, writeFileSync, mkdirSync, appendFileSync, renameSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SITE, assertSiteUrl } from '../lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = process.env.LESSON_OUT || join(HERE, 'out');
const plan = JSON.parse(readFileSync(join(HERE, 'plan.json'), 'utf8'));
const PW = process.env.SEED_USER_PASSWORD;
const log = (...a) => console.log(...a);
const summary = (s) => { log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mask = (t) => String(t).replace(/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, '<jwt>').replace(/[A-Za-z0-9+/_=-]{40,}/g, '<long>');
const re = (s) => new RegExp(s, 'i');

async function site(path, init = {}) {
  return fetch(assertSiteUrl(`${SITE}${path}`), { redirect: 'manual', ...init, signal: AbortSignal.timeout(init.timeoutMs ?? 60_000) });
}
const CI_TOKEN = process.env.LMSTEST_MAINTENANCE_TOKEN;
const X11 = process.env.PAGE_X11 === '1' && Boolean(process.env.DISPLAY);
// A seed learner's session: lms-test's own route for automated checks (POST /api/maintenance/test-session, at most 30 min,
// no password; backend/src/maintenance/testSession.ts), else the seed password. The page gets the full user from /api/auth/session.
async function login(email) {
  let token = null; let status = null; let code = null;
  if (CI_TOKEN) {
    const r = await site('/api/maintenance/test-session', { method: 'POST', headers: { Authorization: `Bearer ${CI_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, minutes: 30 }) });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.token) token = j.token; else { status = r.status; code = j.code ?? null; }
  }
  if (!token && PW) {
    const r = await site('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PW }) });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.token) return { token: j.token, user: j.user };
    status = `${status ?? '-'}/${r.status}`; code = `${code ?? '-'}/${j.code ?? '-'}`;
  }
  if (!token) return { status, code };
  const me = await site('/api/auth/session', { headers: { Authorization: `Bearer ${token}` } });
  const mj = await me.json().catch(() => ({}));
  return { token, user: mj.user ?? mj };
}

// ---------- learner speech (Piper)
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
let ttsN = 0;
async function speech(dir, text, voice) {
  const out = join(dir, 'debug', `u${++ttsN}.wav`);
  await startTts()(text, voice, out);
  return readFileSync(out).toString('base64');
}

// ---------- in-page: fake microphone, the recorder of the teacher room, the board watcher (added before the app loads)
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
  // the board, as the learner sees it: when the frame appears and each "step n of m" change (epoch ms)
  window.__board = [];
  let last = '';
  setInterval(() => {
    const f = document.querySelector('[data-testid="smart-board-frame"]');
    const st = document.querySelector('[data-testid="smart-step-no"]');
    const drawing = !!document.querySelector('[data-testid="smart-board-empty"] .animate-pulse');
    const sc = document.querySelector('[data-testid="smart-screen"]');
    const cur = `${f ? 'frame' : drawing ? 'drawing' : 'empty'}|${st ? st.textContent : ''}|${sc ? sc.getAttribute('data-step') : ''}/${sc ? sc.getAttribute('data-parts') : ''}`;
    if (cur !== last) { last = cur; window.__board.push({ t: Date.now(), s: cur }); }
  }, 100);
  let rec = null;
  window.__recStart = () => {
    const box = document.querySelector('[data-testid="live-avatar-room"]');
    const v = box && box.querySelector('video');
    const a = box && box.querySelector('audio');
    if (!v || !v.captureStream || !v.videoWidth) return false;
    const tracks = [...v.captureStream().getVideoTracks(), ...(a && a.captureStream ? a.captureStream().getAudioTracks() : [])];
    rec = new MediaRecorder(new MediaStream(tracks), { mimeType: 'video/webm;codecs=vp8,opus', videoBitsPerSecond: 2_500_000 });
    window.__t0 = performance.now();
    window.__recEpoch = Date.now();
    rec.ondataavailable = async (e) => {
      if (!e.data.size) return;
      const buf = new Uint8Array(await e.data.arrayBuffer());
      let s = '';
      for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      await window.__saveChunk(btoa(s));
    };
    rec.start(1000);
    return { w: v.videoWidth, h: v.videoHeight, audio: !!(a && a.captureStream), epoch: window.__recEpoch };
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
    const retry = page.getByRole('button', { name: /^(Try again|Retry|حاول مرة أخرى|إعادة المحاولة)$/ }).first();
    if (await retry.isVisible().catch(() => false)) { log(`  retry while waiting for ${label}`); await retry.click().catch(() => undefined); await sleep(3000); }
    await sleep(500);
  }
  log(`  ${label}: not found`);
  return false;
}
const snap = (page, dir, name) => page.screenshot({ path: join(dir, 'debug', `${name}.png`) }).catch(() => undefined);

async function openCallScreen(page, L, dir) {
  const n = L.nav;
  await page.goto(`${SITE}/`, { waitUntil: 'networkidle', timeout: 90_000 }).catch(() => undefined);
  const tour = page.getByRole('button', { name: /Skip tour|تخطّ|تخط/ });
  if (await tour.first().waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false)) await tour.first().dispatchEvent('click');
  await snap(page, dir, '1-home');
  await clickOne(page, 'My learning', n.my.flatMap((s) => [page.getByRole('button', { name: re(s) }), page.getByRole('link', { name: re(s) })]));
  await clickOne(page, 'course', n.course.map((s) => page.getByRole('button', { name: re(s) })), 90_000);
  await clickOne(page, 'lesson', n.lesson.map((s) => page.getByRole('button', { name: re(s) })), 60_000);
  await snap(page, dir, '2-lesson');
  if (plan.mode === 'dry') {  // no call screen: opening it wakes the voice and the tutor model (Modal spend)
    return page.getByRole('button', { name: /Live AI Tutor/ }).first().waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false);
  }
  await clickOne(page, 'Live AI Tutor', [page.getByRole('button', { name: /Live AI Tutor/ })], 30_000);
  await clickOne(page, 'face picker: skip', [page.getByRole('button', { name: /Skip for now|تخطّ الآن|تخطي/ })], 4000);
  const ok = await page.getByRole('button', { name: /Start call|ابدأ المكالمة/ }).first().waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false);
  await snap(page, dir, '3-start');
  return ok;
}

async function lesson(browser, L) {
  const dir = join(OUT, L.key);
  mkdirSync(join(dir, 'debug'), { recursive: true });
  mkdirSync(join(dir, 'pagevid'), { recursive: true });
  const result = { key: L.key, email: null, start: null, rec: null, turns: [], board: [], artifact: [], replies: [], errors: [] };
  let auth = null;
  for (const email of [L.learner.email, ...(L.learner.fallback ?? [])]) { auth = await login(email); if (auth.token) { result.email = email.split('@')[0]; break; } result.errors.push(`login ${email.split('@')[0]} ${auth.status} ${auth.code}`); }
  if (!auth?.token) return result;
  await site('/api/auth/tour/complete', { method: 'POST', headers: { Authorization: `Bearer ${auth.token}` } }).catch(() => undefined);
  const context = X11
    ? await browser.newContext({ viewport: null, permissions: ['microphone'] })
    : await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, permissions: ['microphone'],
      recordVideo: { dir: join(dir, 'pagevid'), size: { width: 1440, height: 900 } } });
  await context.addInitScript(([token, user]) => {
    if (window.top !== window) return;
    try { for (const store of [localStorage, sessionStorage]) { store.setItem('enara_token', token); store.setItem('enara_user', JSON.stringify({ ...user, tourPending: false })); store.setItem('enara_ui_role', 'student'); } } catch { /* blocked */ }
  }, [auth.token, auth.user]);
  await context.addInitScript(INIT);
  const page = await context.newPage();
  // The whole page at 30 fps (x11grab of the virtual screen, below the browser's bar).
  let x11 = null;
  if (X11) {
    // The browser's own bar is above the page: the capture starts below it (the page is 1440 x 912 on a 1440 x 1000 screen).
    const ui = await page.evaluate(() => window.outerHeight - window.innerHeight).catch(() => 87);
    result.page_epoch = Date.now() + 150; // ffmpeg's first frame, about
    x11 = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'x11grab', '-framerate', '30', '-video_size', '1440x900', '-draw_mouse', '0', '-i', `${process.env.DISPLAY}.0+0,${Math.max(0, Math.min(100, ui))}`,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '20', '-pix_fmt', 'yuv420p', join(dir, 'page_x11.mkv')], { stdio: ['pipe', 'ignore', 'inherit'] });
    await sleep(500);
  } else result.page_epoch = Date.now();
  if (L.callLanguage) {  // the call's language, as the session request's own field (the page's "auto" leaves it out)
    await page.route('**/api/avatar/session', async (route) => {
      const q = route.request();
      if (q.method() !== 'POST') return route.continue();
      let body = {};
      try { body = JSON.parse(q.postData() || '{}'); } catch { /* not json */ }
      // The proof-lesson marker (CI token + seed learner on lms-test): the server reports the board's model and timing to this call.
      const headers = { ...q.headers(), ...(CI_TOKEN ? { 'x-enara-smart-screen': 'on', 'x-enara-ci-token': CI_TOKEN } : {}) };
      return route.continue({ headers, postData: JSON.stringify({ ...body, preferred_language: L.callLanguage }) });
    });
  }  // Playwright's page video starts about here
  const webm = join(dir, 'lesson.webm');
  writeFileSync(webm, Buffer.alloc(0));
  await page.exposeFunction('__saveChunk', (b64) => { appendFileSync(webm, Buffer.from(b64, 'base64')); return true; });
  page.on('pageerror', (e) => result.errors.length < 30 && result.errors.push(`pageerror ${mask(e.message).slice(0, 200)}`));
  page.on('request', (q) => {
    if (q.method() === 'POST' && /\/api\/avatar\//.test(q.url()) && /"speak":true/.test(q.postData() || '')) {
      result.turns.push({ kind: 'tutor_turn_request', epoch: Date.now() });
    }
  });
  page.on('response', async (r) => {
    const u = r.url();
    if (u.endsWith('/api/avatar/query-stream') && r.request().method() === 'POST') {
      const at = Date.now();
      let body = {};
      try { body = JSON.parse(r.request().postData() || '{}'); } catch { /* not json */ }
      const heard = [...(body.messages || [])].reverse().find((m) => m.role === 'user')?.content ?? null;
      const text = await r.text().catch(() => '');
      const lines = text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } });
      const says = lines.filter((l) => typeof l.say === 'string');
      result.replies.push({ epoch: at, kind: body.kind ?? 'turn', heard: body.kind === 'turn' ? heard : null, sentences: says.length,
        tagged: says.filter((l) => l.board === 'next').length, drawing: lines.some((l) => l.visual === 'drawing'),
        board_pages: lines.filter((l) => typeof l.boardPage === 'string').map((l) => l.boardRev), said: says.map((l) => l.say).slice(0, 12) });
      return;
    }
    if (u.endsWith('/api/avatar/session') && r.request().method() === 'POST') {
      const j = await r.json().catch(() => null);
      result.start = j ? { status: r.status(), speech: j.speech ?? null, features: j.features ?? null, language: j.language ?? j.lang ?? null } : { status: r.status() };
    } else if (/\/api\/avatar\/artifact\//.test(u)) {
      const j = await r.json().catch(() => null);
      if (j && (j.html || j.board) && result.artifact.length < 300) result.artifact.push({ epoch: Date.now(), bytes: j.html ? j.html.length : 0, board: j.board ?? null });
    }
  });
  try {
    if (!(await openCallScreen(page, L, dir)) && !(await openCallScreen(page, L, dir))) { result.errors.push('no Start call button'); return result; }
    if (plan.mode === 'dry') { result.dry = 'reached the lesson page with its Live AI Tutor button (call screen not opened)'; return result; }
    await page.getByRole('button', { name: /Start call|ابدأ المكالمة/ }).first().click();
    log('  call started');
    await page.mouse.move(2, 2).catch(() => undefined); // the pointer off the board (a resting pointer shows tooltips in the recording)
    const inRoom = await page.waitForFunction(() => { const v = document.querySelector('[data-testid="live-avatar-room"] video'); return v && v.videoWidth > 0 && v.currentTime > 0.5; }, null, { timeout: 150_000 }).then(() => true, () => false);
    await snap(page, dir, '4-connected');
    if (!inRoom) { result.errors.push('teacher video did not start'); return result; }
    result.rec = await page.evaluate(() => window.__recStart());
    log(`  recording ${JSON.stringify(result.rec)}`);
    if (!result.rec) { result.errors.push('recorder did not start'); return result; }
    await sleep(L.firstWaitS * 1000);  // the call's own greeting first
    for (const text of L.turns) {
      const t = await page.evaluate(() => window.__now());
      const epoch = Date.now();
      const ms = await page.evaluate((b64) => window.__learnerSay(b64), await speech(dir, text, L.learner.voice));
      result.turns.push({ kind: 'learner', at_s: Math.round(t * 10) / 10, epoch, said: text, ms });
      log(`  said at ${t?.toFixed(1)} s: ${text}`);
      await sleep(L.afterTurnS * 1000);
      await snap(page, dir, `turn${result.turns.filter((x) => x.kind === 'learner').length}`);
    }
  } catch (e) {
    result.errors.push(`harness ${mask(e?.message ?? e).slice(0, 200)}`);
  } finally {
    await page.evaluate(() => window.__recStop()).catch(() => false);
    result.recorded_s = await page.evaluate(() => window.__now()).catch(() => null);
    result.board = await page.evaluate(() => window.__board).catch(() => []);
    await snap(page, dir, '5-end');
    await page.locator('.fixed.inset-0 button').filter({ has: page.locator('svg.lucide-x') }).first().click({ timeout: 5000 }).catch(() => undefined);
    await sleep(2000);
    const vp = X11 ? null : await page.video()?.path().catch(() => null);
    if (x11) { x11.stdin.write('q'); await new Promise((r) => { x11.on('exit', r); setTimeout(r, 10_000); }); }
    await context.close().catch(() => undefined);
    if (vp && existsSync(vp)) renameSync(vp, join(dir, 'page.webm'));
  }
  // time to the first board item after each tutor turn request: the first artifact with a page, and the first "step" shown
  const reqs = result.turns.filter((x) => x.kind === 'tutor_turn_request').map((x) => x.epoch);
  result.board_after_turn = reqs.map((t0, i) => {
    const t1 = reqs[i + 1] ?? Infinity;
    const art = result.artifact.find((a) => a.epoch >= t0 && a.epoch < t1);
    const win = result.board.filter((b) => b.t >= t0 && b.t < t1);
    const frame = win.find((b) => b.s.startsWith('frame|'));
    const step = win.find((b) => b.s.startsWith('frame|') && Number(b.s.split('|')[2]?.split('/')[0]) > 0);
    const counted = []; for (const b of win) { const n = Number(b.s.split('|')[2]?.split('/')[0]); if (b.s.startsWith('frame|') && n > 0 && n !== counted[counted.length - 1]) counted.push(n); }
    const arts = result.artifact.filter((a) => a.epoch >= t0 && a.epoch < t1 + 30000 && a.board);
    const reply = result.replies.find((x) => x.epoch >= t0 && x.epoch < (t1 === Infinity ? Infinity : t1 + 60000));
    return { turn: i + 1, heard: reply?.heard ?? null, tagged: reply?.tagged ?? null, sentences: reply?.sentences ?? null, streamed_pages: reply?.board_pages ?? null,
      first_item_ms: frame ? frame.t - t0 : null, first_step_shown_ms: step ? step.t - t0 : null, steps_counted: counted,
      board_page_ms: art ? art.epoch - t0 : null, model: arts.length ? arts[arts.length - 1].board.model : null, board_log: arts.length ? arts[arts.length - 1].board : null };
  });
  return result;
}

async function main() {
  if (!plan.run) { summary('plan.json run is false: nothing recorded'); return; }
  if (!PW && !CI_TOKEN) throw new Error('neither LMSTEST_MAINTENANCE_TOKEN nor SEED_USER_PASSWORD is set');
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: !X11, channel: 'chrome', args: ['--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', ...(X11 ? ['--window-size=1440,1000', '--window-position=0,0', '--disable-infobars', '--noerrdialogs'] : [])] });
  let fail = 0;
  try {
    for (const L of plan.lessons.filter((x) => x.on !== false)) {
      log(`LESSON ${L.key}`);
      const r = await lesson(browser, L);
      writeFileSync(join(OUT, L.key, 'lesson.json'), JSON.stringify(r, null, 1));
      const bt = (r.board_after_turn || []).filter((x) => x.board_page_ms !== null || x.first_step_shown_ms !== null).map((x) => ({ turn: x.turn, first_item_ms: x.first_item_ms, first_step_shown_ms: x.first_step_shown_ms }));
      summary(`LESSON ${L.key} learner=${r.email ?? '-'} start=${JSON.stringify({ status: r.start?.status, smartScreen: r.start?.features?.smartScreen ?? null, speech: r.start?.speech ?? null })} rec=${JSON.stringify(r.rec)} learner_turns=${r.turns.filter((x) => x.kind === 'learner').length} tutor_turns=${r.turns.filter((x) => x.kind === 'tutor_turn_request').length} recorded_s=${r.recorded_s?.toFixed?.(1)} errors=${JSON.stringify(r.errors)}`);
      for (const b of r.board_after_turn || []) if (b.heard || b.first_item_ms !== null) summary(`TURN ${L.key} ${JSON.stringify({ turn: b.turn, heard: b.heard, tagged: b.tagged, sentences: b.sentences, streamed: b.streamed_pages, first_item_ms: b.first_item_ms, first_step_ms: b.first_step_shown_ms, steps: b.steps_counted, model: b.model, by: b.board_log?.by ?? null, board_question: b.board_log?.question ?? null, kind: b.board_log?.kind ?? null })}`);
      summary(`BOARD ${L.key} ${JSON.stringify(bt)} steps_seen=${JSON.stringify([...new Set(r.board.map((b) => b.s))].slice(0, 12))}`);
      if (!r.rec && !r.dry) fail++;
    }
  } finally { await browser.close().catch(() => undefined); tts?.close?.(); }
  if (fail) process.exitCode = 1;
}

main().catch((e) => { log(`FAILED: ${mask(e?.message ?? e).slice(0, 300)}`); process.exitCode = 1; });
