// avatarLiveTutor on lms-test (owner go, 5 Dec 2026): ONE short real live lesson (under 3 minutes, one GPU card briefly).
// A seed learner gets a 15-minute session from the maintenance test-session route (no password; the token is masked at once
// and never printed or saved), opens the real live call in
// Google Chrome and checks:
//   1. the call has an avatar room and the teacher arrives (its start, "avs", went through: the teacher only joins after it);
//   2. the teacher's video and audio tracks play in the call;
//   3. no double voice: a reply sent to the room carries no audio for the browser (and asked for the room);
//   4. the call's end stops the teacher ("avx:stop"): watched from the room afterwards with the call's own viewer token. Re-run 5 Dec (token synced; KSA seed in place).
// 2-3 screenshots are saved. lms-test.enara.app only (assertSiteUrl); test.enara.app is frozen. Tokens are never printed.
import { writeFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SITE, assertSiteUrl } from '../lib.mjs';
import { INIT, openCallScreen, speech, tts } from '../expressive/shots.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = process.env.EXPR_OUT || join(HERE, 'out');
const LIMIT_MS = 170_000; // the call is ended by then, whatever happened
// Seed learners, in order of preference: the full seed, the lms-test seed (lms-test.example), the Saudi school.
const LEARNERS = ['farida.fahmy@school.enara.app', 'noha.kim@school.enara.app', 'lt-s-a03@lms-test.example', 'lt-s-a06@lms-test.example', 'lt-s-a01@lms-test.example', 'lt-s-b01@lms-test.example', 'student01@riyadh.school.enara.app', 'student02@riyadh.school.enara.app'];
mkdirSync(join(OUT, 'shots'), { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const summary = (s) => { console.log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n`); };
const mask = (t) => String(t).replace(/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, '<jwt>').replace(/[A-Za-z0-9+/_=-]{40,}/g, '<long>');

// A short-lived session for one seed learner (POST /api/maintenance/test-session). The token is masked in the run's log before
// anything else happens; only the status and refusal code of a failure are kept.
async function testSession(email) {
  const r = await fetch(assertSiteUrl(`${SITE}/api/maintenance/test-session`), {
    method: 'POST', headers: { Authorization: `Bearer ${process.env.LMSTEST_MAINTENANCE_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, minutes: 15 }), signal: AbortSignal.timeout(30_000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || typeof j.token !== 'string') return { status: r.status, code: j.code ?? null };
  if (process.env.GITHUB_ACTIONS) process.stdout.write(`::add-mask::${j.token}\n`);
  const me = await fetch(assertSiteUrl(`${SITE}/api/auth/session`), { headers: { Authorization: `Bearer ${j.token}` }, signal: AbortSignal.timeout(30_000) });
  const body = await me.json().catch(() => ({}));
  return me.ok ? { token: j.token, user: body.user ?? body } : { status: me.status, code: 'SESSION_READ_FAILED' };
}

// Any seed school: My learning -> the first English course -> its Live AI Tutor (no lesson needed).
async function openSimple(page) {
  const click = async (loc, timeout = 60_000) => { const el = loc.first(); if (!(await el.waitFor({ state: 'visible', timeout }).then(() => true, () => false))) return false; await el.click(); return true; };
  await page.goto(`${SITE}/`, { waitUntil: 'networkidle', timeout: 90_000 }).catch(() => undefined);
  const tour = page.getByRole('button', { name: /Skip tour|تخطّ/ });
  if (await tour.first().waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false)) await tour.first().dispatchEvent('click');
  if (!(await click(page.getByRole('button', { name: 'My learning', exact: true })))) return false;
  if (!(await click(page.getByRole('button', { name: /English/ }), 90_000))) return false;
  if (!(await click(page.getByRole('button', { name: /Live AI Tutor/ })))) return false;
  await click(page.getByRole('button', { name: /Skip for now/ }), 4000);
  return page.getByRole('button', { name: 'Start call' }).waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false);
}

async function main() {
  if (!process.env.LMSTEST_MAINTENANCE_TOKEN) throw new Error('LMSTEST_MAINTENANCE_TOKEN is not set');
  const result = { checks: {}, notes: [], replies: [] };
  let auth = null;
  for (const email of LEARNERS) {
    auth = await testSession(email);
    if (auth.token) { result.learner = email.split('@')[0]; break; }
    result.notes.push(`session ${email.split('@')[0]} ${auth.status} ${auth.code}`);
  }
  if (!auth?.token) throw new Error(`no learner could sign in: ${result.notes.join('; ')}`);
  await fetch(assertSiteUrl(`${SITE}/api/auth/tour/complete`), { method: 'POST', headers: { Authorization: `Bearer ${auth.token}` } }).catch(() => undefined);

  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true, channel: 'chrome', args: ['--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['microphone'] });
  await context.addInitScript(([token, user]) => {
    if (window.top !== window) return;
    try { for (const s of [localStorage, sessionStorage]) { s.setItem('enara_token', token); s.setItem('enara_user', JSON.stringify({ ...user, tourPending: false })); s.setItem('enara_ui_role', 'student'); } } catch { /* blocked */ }
  }, [auth.token, auth.user]);
  await context.addInitScript(INIT);
  const page = await context.newPage();
  page.on('pageerror', (e) => result.notes.length < 20 && result.notes.push(`pageerror ${mask(e.message).slice(0, 160)}`));

  let room = null; // { url, token }: kept in memory only, for the after-call check
  page.on('response', async (r) => {
    const u = r.url();
    if (u.endsWith('/api/avatar/session') && r.request().method() === 'POST') {
      const j = await r.json().catch(() => null);
      room = j?.avatar_room ?? null;
      result.session = { status: r.status(), provider: j?.provider ?? null, speech: j?.speech ?? null, room: !!room, roomHost: room ? new URL(room.url).host : null };
    }
    if (u.endsWith('/api/avatar/query-stream')) {
      const body = r.request().postDataJSON?.() ?? {};
      const lines = (await r.text().catch(() => '')).split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } });
      result.replies.push({
        at: Date.now(), kind: body.kind ?? 'turn', toRoom: body.avatar === true,
        sentences: lines.filter((l) => typeof l.say === 'string').length,
        roomSentences: lines.filter((l) => typeof l.avatar === 'number').length,
        audioLines: lines.filter((l) => typeof l.audio === 'string').length,
        fallback: lines.some((l) => l.avatar === 'fallback'),
        text: lines.filter((l) => typeof l.say === 'string').map((l) => l.say).join(' ').slice(0, 200),
      });
    }
  });

  let t0 = 0;
  const left = () => LIMIT_MS - (Date.now() - t0);
  const shot = (name) => page.screenshot({ path: join(OUT, 'shots', `${name}.png`) }).catch(() => undefined);
  try {
    if (!(await openCallScreen(page, 'live-tutor', 'standard', 'english')) && !(await openSimple(page))) throw new Error('no Start call button');
    await page.getByRole('button', { name: 'Start call' }).click();
    t0 = Date.now();
    const toggle = page.getByTestId('live-captions-toggle');
    if (await toggle.waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false) && (await toggle.getAttribute('data-state')) !== 'on') await toggle.click().catch(() => undefined);
    await sleep(6000);
    await shot('1-call-open-local-voice');

    // 1 + 2: the teacher arrives (cold GPU about 43 s): video and audio tracks in the call.
    const here = await page.locator('[data-testid="live-avatar-room"][data-teacher="here"]').waitFor({ state: 'attached', timeout: Math.min(110_000, left()) }).then(() => true, () => false);
    result.checks.teacherArrived = here ? `${Math.round((Date.now() - t0) / 1000)} s after Start call` : false;
    const media = await page.evaluate(() => {
      const box = document.querySelector('[data-testid="live-avatar-room"]');
      const v = box?.querySelector('video[data-teacher="video"]');
      const a = box?.querySelector('audio[data-teacher="audio"]');
      return { video: v ? { w: v.videoWidth, h: v.videoHeight, playing: !v.paused && v.currentTime > 0 } : null, audio: a ? { playing: !a.paused, muted: a.muted } : null };
    });
    result.checks.tracks = media;
    if (here) {
      await sleep(2500);
      await shot('2-teacher-here');
    }

    // 3: one learner turn while the teacher is here: the reply goes to the room, the browser gets no audio for it.
    if (here && left() > 45_000) {
      await page.getByText('Listening…').first().waitFor({ state: 'visible', timeout: Math.min(30_000, left()) }).catch(() => undefined);
      const before = result.replies.length;
      const asked = page.waitForRequest((q) => q.url().endsWith('/api/avatar/query-stream') && (q.postDataJSON()?.kind ?? 'turn') === 'turn', { timeout: Math.min(40_000, left()) }).then(() => true, () => false);
      const b64 = await speech('Hello. Can you explain this lesson to me in two short sentences, please?', 'adult');
      await page.evaluate((x) => window.__learnerSay(x), b64);
      if (await asked) {
        await sleep(7000);
        await shot('3-teacher-speaking');
      }
      const until = Date.now() + Math.min(30_000, Math.max(0, left() - 10_000));
      while (Date.now() < until && !result.replies.slice(before).some((r) => r.kind === 'turn')) await sleep(1000);
      const turn = result.replies.slice(before).find((r) => r.kind === 'turn');
      result.checks.roomReply = turn ? { toRoom: turn.toRoom, sentences: turn.sentences, roomSentences: turn.roomSentences, audioLines: turn.audioLines, fallback: turn.fallback } : 'no reply captured';
      // Let it finish speaking (bounded by the 3-minute cap).
      await page.getByText('Listening…').first().waitFor({ state: 'visible', timeout: Math.max(1000, Math.min(30_000, left() - 15_000)) }).catch(() => undefined);
    }
  } catch (e) {
    result.notes.push(`harness ${mask(e?.message ?? e).slice(0, 200)}`);
  } finally {
    // End the call the way the learner would (close): the server sends "avx:stop" for the room.
    await page.locator('.fixed.inset-0 button').filter({ has: page.locator('svg.lucide-x') }).first().click({ timeout: 5000 }).catch(() => undefined);
    result.callSeconds = t0 ? Math.round((Date.now() - t0) / 1000) : 0;
    await sleep(2000);
  }

  // 4: after the end, is the teacher still in the room? (the call's own viewer token, subscribe-only; nothing is sent)
  if (room) {
    const watcher = await context.newPage();
    await watcher.goto('about:blank');
    await watcher.addScriptTag({ url: 'https://cdn.jsdelivr.net/npm/livekit-client@2.23.0/dist/livekit-client.umd.min.js' }).catch(() => undefined);
    result.checks.afterEnd = await watcher.evaluate(async ({ url, token }) => {
      const LK = window.LivekitClient;
      if (!LK) return { error: 'livekit not loaded' };
      const r = new LK.Room();
      try { await r.connect(url, token, { autoSubscribe: false }); } catch (e) { return { joined: false, error: String(e?.message ?? e).slice(0, 120) }; }
      const seen = [];
      const t = Date.now();
      let teacher = false;
      while (Date.now() - t < 20_000) {
        teacher = [...r.remoteParticipants.values()].some((p) => p.identity === 'teacher');
        seen.push(teacher);
        if (!teacher) break;
        await new Promise((res) => setTimeout(res, 1000));
      }
      await r.disconnect();
      return { joined: true, teacherAfterEnd: teacher, secondsWatched: Math.round((Date.now() - t) / 1000) };
    }, room).catch((e) => ({ error: mask(e?.message ?? e).slice(0, 160) }));
    await watcher.close().catch(() => undefined);
  }
  await context.close().catch(() => undefined);
  await browser.close().catch(() => undefined);
  tts?.close?.();

  const c = result.checks;
  const pass = {
    avs: !!c.teacherArrived,
    tracks: !!(c.tracks?.video?.w && c.tracks?.audio),
    noDoubleVoice: typeof c.roomReply === 'object' && c.roomReply.toRoom && c.roomReply.audioLines === 0 && c.roomReply.roomSentences > 0,
    stop: c.afterEnd?.joined === true && c.afterEnd.teacherAfterEnd === false,
  };
  result.pass = pass;
  result.room = room ? { host: new URL(room.url).host } : null;
  writeFileSync(join(OUT, 'results.json'), JSON.stringify(result, null, 1));
  summary(`LIVE_TUTOR_CHECK ${JSON.stringify({ learner: result.learner, session: result.session, callSeconds: result.callSeconds, pass, checks: c, notes: result.notes })}`);
  for (const r of result.replies) summary(`REPLY ${JSON.stringify({ ...r, at: undefined })}`);
}

main().catch((e) => { console.log(`FAILED: ${mask(e?.message ?? e).slice(0, 300)}`); process.exitCode = 1; });
