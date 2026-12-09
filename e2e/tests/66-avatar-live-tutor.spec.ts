import { test, expect, type Page } from '@playwright/test';
import { endCall, liveCallSession, openCoursePage, SESSION_ID, startCall } from '../lib/liveCall';
import { ENARA } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 66 (live avatar speaks the real tutor's replies, switch avatarLiveTutor; CONTRACT_AVATAR_LIVE_TUTOR.md and F's answers).
// The avatar gateway is a stand-in in the ENARA container (/__e2e/avatar-gateway, maintenance/avatarLiveMock.ts) that records every
// request. The call's server side is /__e2e/avatar-live, built from the same parts as the live call (the gateway client, the
// per-sentence speech with its room path and fallback, the gesture tags); the "model" is a script and the "TTS" silence. The browser
// runs its real call code: ENARA's own listening (the transcription fake in lib/liveCall.ts) and voice, the visual panel and captions.
// The LiveKit room is the one piece faked in the browser: the page's room module (assets/avatarRoom-*.js) is replaced by a stand-in
// the test drives (the teacher's video and voice arrive, leave, come back). Nothing leaves the stack and nothing is paid.
//
// Covered: "avs" as the lesson opens; ENARA's voice until the teacher's video and voice arrive; each sentence's audio (WAV pieces as it is voiced, over
// one kept-alive connection) and gesture to POST /api/speak in order, seq increasing across replies, then the reply's end alone (final); no audio for those sentences in
// the browser (never two voices); barge-in -> POST /api/interrupt before the next reply; a gateway error -> that reply in ENARA's
// voice; the teacher leaving -> "avs" again for the same room, ENARA's voice meanwhile; "avx:stop" at the call's end; the visual
// panel next to the avatar in English and Arabic; every teacher busy (503 at "avs"): the lesson in ENARA's voice, "avs" again after
// 60 s; and with no avatar room (switch off) nothing reaches the gateway.

interface Line { content?: string; say?: string; s?: number; gesture?: string; audio?: string; said?: number; avatar?: number | string; stopped?: boolean }
interface GwCall { at: number; method: string; path: string; auth: 'ok' | 'missing' | 'wrong'; status: number; port: number | null; body: null | { room?: string; clip?: string; seq?: number; text?: string; gesture?: string; final?: boolean; audio_mime?: string; audio?: { bytes: number; mp3: boolean } } }

// The page's room module, replaced: window.__e2eRoom.teacher(true|false) plays the teacher arriving or leaving.
const FAKE_ROOM = `
export async function joinAvatarRoom(info, box, events) {
  const state = { info, muted: false, disconnected: false, video: null };
  state.teacher = (ready) => {
    if (ready && !state.video) {
      const v = document.createElement('video');
      v.dataset.teacher = 'video';
      v.className = 'absolute inset-0 w-full h-full';
      v.style.background = 'linear-gradient(135deg,#0f766e,#134e4a)';
      const b = box();
      if (b) b.appendChild(v);
      state.video = v;
    }
    if (!ready && state.video) { state.video.remove(); state.video = null; }
    events.onTeacher(ready);
  };
  window.__e2eRoom = state;
  return { setMuted(m) { state.muted = m; }, disconnect() { state.disconnected = true; if (state.video) state.video.remove(); } };
}
`;

const EN_VISUAL = '<div style="font-family:sans-serif;padding:12px"><h3>How plants make food</h3><p>6CO<sub>2</sub> + 6H<sub>2</sub>O → C<sub>6</sub>H<sub>12</sub>O<sub>6</sub> + 6O<sub>2</sub></p><svg width="120" height="80" role="img" aria-label="leaf"><ellipse cx="60" cy="40" rx="50" ry="25" fill="#16a34a"/></svg></div>';
const AR_VISUAL = '<div dir="rtl" style="font-family:sans-serif;padding:12px"><h3>كيف تصنع النباتات غذاءها</h3><p>ماء + ثاني أكسيد الكربون + ضوء ← سكر + أكسجين</p><svg width="120" height="80" role="img" aria-label="ورقة"><ellipse cx="60" cy="40" rx="50" ry="25" fill="#16a34a"/></svg></div>';

const gwCalls = async (page: Page): Promise<GwCall[]> => ((await (await page.request.get(`${ENARA}/__e2e/avatar-gateway/calls`)).json()) as { calls: GwCall[] }).calls;
const pieces = (calls: GwCall[]) => calls.filter((c) => c.path === '/api/speak' && c.body && typeof c.body.seq === 'number');
// A reply's sentences (each with its text); the reply's end is its own piece after them (final, no text: 9 Dec latency fix).
const sentences = (calls: GwCall[]) => pieces(calls).filter((c) => c.body!.text);
const ends = (calls: GwCall[]) => pieces(calls).filter((c) => c.body!.final);
const clips = (calls: GwCall[]) => calls.filter((c) => c.path === '/api/speak' && c.body?.clip);
const gwMode = (page: Page, mode: 'ok' | 'error' | 'slow', durationS = 0.5) => page.request.post(`${ENARA}/__e2e/avatar-gateway/mode`, { data: { mode, duration_s: durationS } });

test.describe.serial('66 · Live tutor: the avatar room speaks the tutor\'s replies (avatarLiveTutor)', () => {
  test('lesson open, the teacher arriving, replies in order to the room, barge-in, fallback, the teacher leaving, the end', async ({ browser }) => {
    test.setTimeout(8 * 60_000);
    const call = await liveCallSession(browser, { features: { captions: true } });
    const { page, context } = call;
    expect((await page.request.post(`${ENARA}/__e2e/avatar-gateway/reset`)).status()).toBe(200);
    const replies: { kind: string; avatar: boolean; at: number; lines: Line[] }[] = [];
    const browserToServer: string[] = [];
    let browserSpeak = 0;
    page.on('request', (r) => { if (/\/api\/avatar\/speak$/.test(r.url())) browserSpeak += 1; });

    // The room module, the call start, the reply stream and the room controls: the stand-ins (registered last, so they win).
    await context.route(/\/assets\/avatarRoom-[^/]+\.js$/, (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_ROOM }));
    await context.route(/\/api\/avatar\/session$/, async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      const res = await route.fetch({ url: `${ENARA}/__e2e/avatar-live/session` });
      const json = await res.json();
      expect(res.status(), JSON.stringify(json)).toBe(200);
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...json, features: call.features }) });
    });
    await context.route(new RegExp(`/api/avatar/session/${SESSION_ID}(/interrupt|/avatar-teacher)?$`), async (route) => {
      const m = /(\/interrupt|\/avatar-teacher)?$/.exec(new URL(route.request().url()).pathname)![1] ?? '';
      if (!m && route.request().method() !== 'DELETE') return route.fallback();
      browserToServer.push(`${route.request().method()} ${m || '/'}`);
      const res = await route.fetch({ url: `${ENARA}/__e2e/avatar-live/session/${SESSION_ID}${m}` });
      return route.fulfill({ status: res.status(), body: '' });
    });
    await context.route(/\/api\/avatar\/query-stream$/, async (route) => {
      const body = route.request().postDataJSON() as { kind?: string; avatar?: boolean; messages?: { role: string; content: string }[] };
      call.queries.push({ kind: body.kind ?? 'turn', messages: body.messages ?? [], at: Date.now() });
      const res = await route.fetch({ url: `${ENARA}/__e2e/avatar-live/query-stream` });
      const text = await res.text();
      expect(res.status(), text.slice(0, 200)).toBe(200);
      replies.push({ kind: body.kind ?? 'turn', avatar: body.avatar === true, at: Date.now(), lines: text.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line) });
      return route.fulfill({ response: res, body: text });
    });
    const said = (r: { lines: Line[] }) => r.lines.filter((l) => typeof l.say === 'string');
    const audioLines = (r: { lines: Line[] }) => r.lines.filter((l) => typeof l.audio === 'string');
    // The next reply of a kind (the tutor's own nudges after a quiet 22 s may come in between: they are skipped here).
    let seen = 0;
    const nextReply = async (kind: 'opening' | 'turn' = 'turn') => {
      await expect.poll(() => replies.slice(seen).some((r) => r.kind === kind), { timeout: 30_000 }).toBe(true);
      const i = replies.findIndex((r, j) => j >= seen && r.kind === kind);
      seen = i + 1;
      return replies[i];
    };
    const turnDone = () => expect(page.getByText('Listening…').first()).toBeVisible({ timeout: 30_000 });

    await openCoursePage(call);
    const t0 = Date.now();
    await startCall(call);
    const opening = await nextReply('opening');

    // As the lesson opens: a room is joined and the teacher brought in ("avs", the bearer sent), before the first reply.
    let calls = await gwCalls(page);
    expect(calls.slice(0, 2).map((c) => [c.method, c.path, c.body?.clip ?? null])).toEqual([['GET', '/api/join', null], ['POST', '/api/speak', 'avs']]);
    const room = calls[1].body!.room!;
    expect(room).toMatch(/^av-[0-9a-f]{12}$/);
    expect(calls[1].auth).toBe('ok');
    expect(calls[1].at).toBeGreaterThanOrEqual(t0);
    expect(calls[1].at).toBeLessThanOrEqual(opening.at);
    // The teacher's video has not arrived: ENARA's own voice opens the call (audio in the reply), nothing to the room.
    expect(opening.avatar).toBe(false);
    expect(audioLines(opening).length).toBeGreaterThan(0);
    expect(sentences(calls)).toEqual([]);
    await expect(page.getByText(/video is on its way/)).toBeVisible({ timeout: 30_000 });
    const toggle = page.getByTestId('live-captions-toggle');
    await expect(toggle).toBeVisible({ timeout: 30_000 });
    if ((await toggle.getAttribute('data-state')) !== 'on') await toggle.click();
    const captions = page.getByTestId('live-captions');
    const tutorCaption = captions.locator('[data-who="tutor"]');
    await expect(tutorCaption.last()).toContainText('Are you ready?', { timeout: 30_000 });
    await turnDone();

    // The teacher's video and voice arrive: the room shows it in place of the voice card; the visual panel stays next to it.
    await expect.poll(() => page.evaluate(() => !!(window as unknown as { __e2eRoom?: unknown }).__e2eRoom), { timeout: 30_000 }).toBe(true);
    expect(await page.evaluate(() => (window as unknown as { __e2eRoom: { info: unknown } }).__e2eRoom.info)).toEqual({ url: 'wss://live.e2e.invalid', token: 'e2e-viewer-token' });
    await page.evaluate(() => (window as unknown as { __e2eRoom: { teacher(r: boolean): void } }).__e2eRoom.teacher(true));
    const roomBox = page.getByTestId('live-avatar-room');
    await expect(roomBox).toHaveAttribute('data-teacher', 'here');
    await expect(roomBox.locator('video[data-teacher="video"]')).toBeVisible();
    await expect(page.getByText(/video is on its way/)).toBeHidden();
    call.artifactHtml = EN_VISUAL;

    // English reply: every sentence to the room, in order, with its audio and gesture; none of its audio in the browser.
    await call.learnerSays('Can you show me how plants make food?');
    const en = await nextReply();
    expect(en.avatar).toBe(true);
    await expect.poll(async () => sentences(await gwCalls(page)).length, { timeout: 30_000 }).toBe(4);
    calls = await gwCalls(page);
    const enSent = sentences(calls);
    expect(enSent.map((c) => c.body!.seq)).toEqual([0, 1, 2, 3]);
    expect(enSent.map((c) => c.body!.text)).toEqual(said(en).map((l) => l.say));
    expect(enSent.map((c) => c.body!.text)).toEqual(['Look at the picture of the leaf on the screen.', 'First, the roots take in water.', 'Second, the leaves take in sunlight.', 'What do plants make?']);
    expect(enSent.map((c) => c.body!.gesture)).toEqual(said(en).map((l) => l.gesture));
    expect(enSent.map((c) => c.body!.final ?? false)).toEqual([false, false, false, false]);
    // No sentence waited for the next one: the reply's end goes alone after the last sentence (seq 4, final).
    await expect.poll(async () => ends(await gwCalls(page)).map((c) => c.body!.seq), { timeout: 30_000 }).toEqual([4]);
    for (const c of enSent) {
      expect(c.auth).toBe('ok');
      expect(c.status).toBe(200);
      expect(c.body!.room).toBe(room);
      // 9 Dec 2026 (streaming): the room gets the voice's PCM in WAV pieces as it is made; 0.25 s of TTS is one piece.
      expect(c.body!.audio_mime).toBe('audio/wav');
      expect(c.body!.audio).toEqual({ bytes: 8044, mp3: false });
    }
    // One kept-alive connection to the gateway for the reply's sentences.
    expect(new Set(enSent.map((c) => c.port)).size).toBe(1);
    expect(audioLines(en)).toEqual([]);
    expect(said(en).map((l) => l.avatar)).toEqual([0.5, 0.5, 0.5, 0.5]);
    await expect(tutorCaption.last()).toContainText('What do plants make?', { timeout: 30_000 });
    // The visual panel (equation and picture) next to the avatar: both visible, side by side.
    const panel = page.getByTestId('visual-aid-panel');
    await expect(panel).toBeVisible({ timeout: 30_000 });
    await expect(panel.frameLocator('iframe').first().getByText('How plants make food')).toBeVisible({ timeout: 30_000 });
    await expect(roomBox.locator('video')).toBeVisible();
    const [pb, vb] = [await panel.boundingBox(), await page.getByTestId('live-avatar-frame').boundingBox()];
    expect(pb && vb && (pb.x >= vb.x + vb.width - 1 || pb.y >= vb.y + vb.height - 1 || vb.x >= pb.x + pb.width - 1)).toBeTruthy();
    await shot(page, '66-avatar-room-en');
    await turnDone();

    // Arabic reply: the numbers go on (never reused), final on its last sentence; the Arabic visual next to the avatar.
    call.artifactHtml = AR_VISUAL;
    await call.learnerSays('اشرح لي كيف تصنع النباتات غذاءها', 'ar');
    const ar = await nextReply();
    expect(ar.avatar).toBe(true);
    await expect.poll(async () => sentences(await gwCalls(page)).length, { timeout: 30_000 }).toBe(4 + said(ar).length);
    const arSent = sentences(await gwCalls(page)).slice(4);
    expect(arSent.map((c) => c.body!.seq)).toEqual(said(ar).map((_, i) => 5 + i));
    expect(arSent.map((c) => c.body!.final ?? false)).toEqual(said(ar).map(() => false));
    await expect.poll(async () => ends(await gwCalls(page)).map((c) => c.body!.seq), { timeout: 30_000 }).toEqual([4, 5 + said(ar).length]);
    expect(arSent.map((c) => c.body!.text)).toEqual(said(ar).map((l) => l.say));
    expect(audioLines(ar)).toEqual([]);
    await expect(tutorCaption.last()).toContainText('ماذا تصنع النباتات؟', { timeout: 30_000 });
    await expect(panel.frameLocator('iframe').first().getByText('كيف تصنع النباتات غذاءها')).toBeVisible({ timeout: 30_000 });
    await expect(roomBox.locator('video')).toBeVisible();
    await shot(page, '66-avatar-room-ar');
    await turnDone();

    // Barge-in: while the room speaks a long reply (5 s a sentence), the learner talks over it: the room is interrupted
    // (POST /api/interrupt, bearer) before the next reply's first sentence goes out.
    await gwMode(page, 'ok', 5);
    await call.learnerSays('Tell me about photosynthesis please.');
    const long = await nextReply();
    expect(long.avatar).toBe(true);
    await expect(tutorCaption.last()).toContainText('Photosynthesis happens in the leaves.', { timeout: 30_000 });
    await gwMode(page, 'ok', 0.5);
    await call.learnerSays('Wait, I have a question.');
    const after = await nextReply();
    expect(browserToServer).toContain('POST /interrupt');
    await expect.poll(async () => (await gwCalls(page)).filter((c) => c.path === '/api/interrupt').length, { timeout: 30_000 }).toBe(1);
    calls = await gwCalls(page);
    const interrupt = calls.findIndex((c) => c.path === '/api/interrupt');
    expect(calls[interrupt].auth).toBe('ok');
    expect(calls[interrupt].body).toEqual({ room });
    await expect.poll(async () => sentences(await gwCalls(page)).length, { timeout: 30_000 }).toBe(4 + said(ar).length + said(long).length + said(after).length);
    calls = await gwCalls(page);
    const afterFirst = calls.findIndex((c) => c.body?.text === said(after)[0].say);
    expect(afterFirst).toBeGreaterThan(interrupt);
    // The reply's end follows its last sentence (as its own piece).
    const lastAfter = sentences(calls).at(-1)!.body!.seq!;
    await expect.poll(async () => ends(await gwCalls(page)).some((c) => c.body!.seq! > lastAfter), { timeout: 30_000 }).toBe(true);
    calls = await gwCalls(page);
    const seqs = pieces(calls).map((c) => c.body!.seq!);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
    await turnDone();

    // The gateway fails: that reply is spoken by ENARA's voice (its audio in the reply), logged; nothing more to the room for it.
    const before = sentences(await gwCalls(page)).length;
    await gwMode(page, 'error');
    await call.learnerSays('Can you explain plants again?');
    const failed = await nextReply();
    expect(failed.avatar).toBe(true);
    expect(failed.lines.filter((l) => l.avatar === 'fallback')).toEqual([{ avatar: 'fallback' }]);
    expect(said(failed).every((l) => !('avatar' in l))).toBe(true);
    expect(new Set(audioLines(failed).map((l) => l.s))).toEqual(new Set(said(failed).map((l) => l.s)));
    calls = await gwCalls(page);
    expect(sentences(calls).slice(before).map((c) => c.status)).toEqual([500]);
    await expect(tutorCaption.last()).toContainText('What do plants make?', { timeout: 30_000 });
    await gwMode(page, 'ok');
    await turnDone();

    // The teacher leaves (idle, or its 10-minute limit): the browser asks for it back ("avs" again, same room); meanwhile the
    // replies are ENARA's own voice; when it is back, the room speaks again.
    await page.evaluate(() => (window as unknown as { __e2eRoom: { teacher(r: boolean): void } }).__e2eRoom.teacher(false));
    await expect(page.getByText(/video is on its way/)).toBeVisible();
    // (A start goes out at most every 60 s: in a real lesson the teacher leaves 120 s or more after the last command, so it is asked
    // back at once; this test is quicker than that, so it can take until the browser's next 60-second ask.)
    await expect.poll(async () => clips(await gwCalls(page)).map((c) => c.body!.clip), { timeout: 90_000, intervals: [2000] }).toEqual(['avs', 'avs']);
    expect(clips(await gwCalls(page)).map((c) => c.body!.room)).toEqual([room, room]);
    expect(browserToServer).toContain('POST /avatar-teacher');
    const whileAway = sentences(await gwCalls(page)).length;
    await call.learnerSays('Tell me about plants once more.');
    const away = await nextReply();
    expect(away.avatar).toBe(false);
    expect(audioLines(away).length).toBeGreaterThan(0);
    await turnDone();
    expect(sentences(await gwCalls(page)).length).toBe(whileAway);
    await page.evaluate(() => (window as unknown as { __e2eRoom: { teacher(r: boolean): void } }).__e2eRoom.teacher(true));
    await expect(roomBox).toHaveAttribute('data-teacher', 'here');
    await call.learnerSays('One more question about plants.');
    const back = await nextReply();
    expect(back.avatar).toBe(true);
    await expect.poll(async () => sentences(await gwCalls(page)).length, { timeout: 30_000 }).toBe(whileAway + said(back).length);
    expect(sentences(await gwCalls(page)).slice(whileAway).map((c) => c.body!.seq)).toEqual(said(back).map((_, i) => Math.max(...seqs) + 2 + i));
    await turnDone();

    // Never two voices: the browser asked for no speech of its own for the room's sentences (no /speak request at all here).
    expect(browserSpeak).toBe(0);

    // The call ends: "avx:stop" for the room (its GPU freed), and the page leaves the room.
    await endCall(call);
    await expect.poll(async () => clips(await gwCalls(page)).map((c) => c.body!.clip), { timeout: 30_000 }).toEqual(['avs', 'avs', 'avx:stop']);
    expect(clips(await gwCalls(page)).at(-1)!.body!.room).toBe(room);
    expect(await page.evaluate(() => (window as unknown as { __e2eRoom: { disconnected: boolean } }).__e2eRoom.disconnected)).toBe(true);
    await call.context.close();
  });

  test('every teacher busy (503 at "avs"): the lesson runs in ENARA\'s voice, nothing breaks; "avs" is tried again after 60 s and the room takes over', async ({ browser }) => {
    test.setTimeout(6 * 60_000);
    const call = await liveCallSession(browser, { features: { captions: true } });
    const { page, context } = call;
    expect((await page.request.post(`${ENARA}/__e2e/avatar-gateway/reset`)).status()).toBe(200);
    expect((await page.request.post(`${ENARA}/__e2e/avatar-gateway/mode`, { data: { avs: 'busy' } })).status()).toBe(200);
    const replies: { kind: string; avatar: boolean; lines: Line[] }[] = [];
    await context.route(/\/assets\/avatarRoom-[^/]+\.js$/, (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_ROOM }));
    await context.route(/\/api\/avatar\/session$/, async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      const res = await route.fetch({ url: `${ENARA}/__e2e/avatar-live/session` });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...(await res.json()), features: call.features }) });
    });
    await context.route(new RegExp(`/api/avatar/session/${SESSION_ID}(/interrupt|/avatar-teacher)?$`), async (route) => {
      const m = /(\/interrupt|\/avatar-teacher)?$/.exec(new URL(route.request().url()).pathname)![1] ?? '';
      if (!m && route.request().method() !== 'DELETE') return route.fallback();
      const res = await route.fetch({ url: `${ENARA}/__e2e/avatar-live/session/${SESSION_ID}${m}` });
      return route.fulfill({ status: res.status(), body: '' });
    });
    await context.route(/\/api\/avatar\/query-stream$/, async (route) => {
      const body = route.request().postDataJSON() as { kind?: string; avatar?: boolean; messages?: { role: string; content: string }[] };
      call.queries.push({ kind: body.kind ?? 'turn', messages: body.messages ?? [], at: Date.now() });
      const res = await route.fetch({ url: `${ENARA}/__e2e/avatar-live/query-stream` });
      const text = await res.text();
      replies.push({ kind: body.kind ?? 'turn', avatar: body.avatar === true, lines: text.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line) });
      return route.fulfill({ response: res, body: text });
    });
    const turnDone = () => expect(page.getByText('Listening…').first()).toBeVisible({ timeout: 30_000 });

    await openCoursePage(call);
    await startCall(call);
    await expect.poll(async () => clips(await gwCalls(page)).map((c) => [c.body!.clip, c.status]), { timeout: 30_000 }).toEqual([['avs', 503]]);
    const firstAvs = clips(await gwCalls(page))[0];
    // The lesson goes on: the opening and a reply in ENARA's own voice, captions as usual, nothing sent to the room.
    // (The tutor's own nudges after a quiet 22 s may come in between: only the student's turns are counted here.)
    const turns = () => replies.filter((r) => r.kind !== 'nudge');
    await expect.poll(() => turns().length, { timeout: 30_000 }).toBeGreaterThan(0);
    expect(turns()[0].avatar).toBe(false);
    expect(turns()[0].lines.filter((l) => typeof l.audio === 'string').length).toBeGreaterThan(0);
    await expect(page.getByText(/video is on its way/)).toBeVisible({ timeout: 30_000 });
    const toggle = page.getByTestId('live-captions-toggle');
    await expect(toggle).toBeVisible({ timeout: 30_000 });
    if ((await toggle.getAttribute('data-state')) !== 'on') await toggle.click();
    await turnDone();
    await call.learnerSays('Can you show me how plants make food?');
    await expect.poll(() => turns().length, { timeout: 30_000 }).toBeGreaterThan(1);
    expect(turns()[1].avatar).toBe(false);
    expect(turns()[1].lines.filter((l) => typeof l.audio === 'string').length).toBeGreaterThan(0);
    await expect(page.getByTestId('live-captions').locator('[data-who="tutor"]').last()).toContainText('What do plants make?', { timeout: 30_000 });
    await turnDone();
    expect(sentences(await gwCalls(page))).toEqual([]);
    await expect(page.getByText(/The AI tutor is temporarily unavailable|Could not start the AI tutor/)).toHaveCount(0);

    // A seat frees up: the next start (no sooner than 60 s after the first) brings the teacher in, and the room takes over.
    expect((await page.request.post(`${ENARA}/__e2e/avatar-gateway/mode`, { data: { avs: 'ok' } })).status()).toBe(200);
    await expect.poll(async () => clips(await gwCalls(page)).map((c) => [c.body!.clip, c.status]), { timeout: 90_000, intervals: [2000] }).toEqual([['avs', 503], ['avs', 200]]);
    const secondAvs = clips(await gwCalls(page))[1];
    expect(secondAvs.at - firstAvs.at).toBeGreaterThanOrEqual(59_000);
    expect(secondAvs.body!.room).toBe(firstAvs.body!.room);
    await page.evaluate(() => (window as unknown as { __e2eRoom: { teacher(r: boolean): void } }).__e2eRoom.teacher(true));
    await expect(page.getByTestId('live-avatar-room')).toHaveAttribute('data-teacher', 'here');
    await call.learnerSays('Tell me more about plants please.');
    await expect.poll(() => turns().length, { timeout: 30_000 }).toBeGreaterThan(2);
    expect(turns()[2].avatar).toBe(true);
    await expect.poll(async () => sentences(await gwCalls(page)).map((c) => c.body!.seq), { timeout: 30_000 }).toEqual([0, 1, 2, 3]);
    expect(turns()[2].lines.filter((l) => typeof l.audio === 'string')).toEqual([]);
    // Any nudge while the teacher was away was ENARA's own voice too.
    expect(replies.filter((r) => r.kind === 'nudge' && r.avatar)).toEqual([]);
    await turnDone();
    await endCall(call);
    await expect.poll(async () => clips(await gwCalls(page)).map((c) => c.body!.clip), { timeout: 30_000 }).toEqual(['avs', 'avs', 'avx:stop']);
    await call.context.close();
  });

  test('no avatar room (the switch off): the call as today, nothing reaches the gateway and LiveKit is never loaded', async ({ browser }) => {
    test.setTimeout(4 * 60_000);
    const call = await liveCallSession(browser, { features: { captions: true } });
    const { page, context } = call;
    expect((await page.request.post(`${ENARA}/__e2e/avatar-gateway/reset`)).status()).toBe(200);
    let roomModule = 0;
    await context.route(/\/assets\/avatarRoom-[^/]+\.js$/, (route) => { roomModule += 1; return route.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_ROOM }); });
    await openCoursePage(call);
    await startCall(call);
    await expect(page.getByText(/talking without a face/)).toBeVisible({ timeout: 30_000 });
    await call.learnerSays('Hello, my name is Sara.');
    await expect.poll(() => call.queries.length, { timeout: 30_000 }).toBeGreaterThan(1);
    await expect(page.getByText('Listening…').first()).toBeVisible({ timeout: 30_000 });
    await endCall(call);
    expect(roomModule).toBe(0);
    await expect(page.getByTestId('live-avatar-room')).toHaveCount(0);
    expect(await gwCalls(page)).toEqual([]);
    await call.context.close();
  });
});
