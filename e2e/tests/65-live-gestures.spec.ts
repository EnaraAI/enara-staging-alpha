import { test, expect } from '@playwright/test';
import { endCall, liveCallSession, openCoursePage, startCall } from '../lib/liveCall';
import { ENARA } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 65 (live avatar body gestures, switch avatarGestures): the tutor model writes a gesture tag before each sentence
// ([g:explain]); no tag ever reaches the student. The call's replies come from ENARA's own server: the E2E stand-in
// /__e2e/live-gestures (maintenance/liveGesturesMock.ts) plays a scripted "model" whose tags are cut mid-way across chunks
// (plus an unknown tag and a missing one) through the same code as the live call: the tags are removed from the stream, the
// sentences are spoken inline with their final gesture. The browser's real call code shows captions and speaks; the test
// checks every caption, the page text and every line the server sent, in English and in Arabic, and the gesture of each
// sentence (the code rules: question, enumeration with no repeat, board only when the student asked for a picture, praise).
// Voice-only call with every provider faked (lib/liveCall.ts), nothing paid.
const TAG = /\[\s*g\s*:|\bg:(listen|explain|emphasis|count|point|ask|praise|encourage|dance)\b|\[g\b/i;

interface Line { content?: string; say?: string; s?: number; gesture?: string; audio?: string; said?: number }

test.describe.serial('65 · Live tutor: body gesture tags never reach the student (avatarGestures)', () => {
  test('English and Arabic replies: captions, page text and every sent line are clean; each spoken sentence has its gesture', async ({ browser }) => {
    test.setTimeout(6 * 60_000);
    const call = await liveCallSession(browser, { features: { captions: true } });
    const { page, context } = call;
    const replies: { kind: string; lines: Line[] }[] = [];
    const speakBodies: string[] = [];
    // The tutor's replies: ENARA's server, through the stand-in (registered last, so it wins over lib/liveCall.ts's fake).
    await context.route(/\/api\/avatar\/query-stream$/, async (route) => {
      const body = route.request().postDataJSON() as { kind?: string; messages?: { role: string; content: string }[] };
      call.queries.push({ kind: body.kind ?? 'turn', messages: body.messages ?? [], at: Date.now() });
      const res = await route.fetch({ url: `${ENARA}/__e2e/live-gestures/query-stream` });
      const text = await res.text();
      expect(res.status(), text.slice(0, 200)).toBe(200);
      replies.push({ kind: body.kind ?? 'turn', lines: text.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line) });
      return route.fulfill({ response: res, body: text });
    });
    page.on('request', (r) => { if (/\/api\/avatar\/speak$/.test(r.url())) speakBodies.push(r.postData() ?? ''); });
    const pageClean = async () => expect(await page.locator('body').innerText()).not.toMatch(TAG);

    await openCoursePage(call);
    await startCall(call);
    await expect(page.getByText(/talking without a face/)).toBeVisible({ timeout: 30_000 }); // voice-only call
    const toggle = page.getByTestId('live-captions-toggle');
    await expect(toggle).toBeVisible({ timeout: 30_000 });
    if ((await toggle.getAttribute('data-state')) !== 'on') await toggle.click();
    const box = page.getByTestId('live-captions');
    const tutor = box.locator('[data-who="tutor"]');

    // The opening.
    await expect(tutor.last()).toContainText('Are you ready to start?', { timeout: 30_000 });
    await pageClean();
    const said = (kind: string, i = -1) => replies.filter((r) => r.kind === kind).at(i)!.lines.filter((l) => typeof l.say === 'string');
    expect(said('opening').map((l) => [l.say, l.gesture])).toEqual([
      ['Hello!', 'explain'],
      ['Today we learn how plants make their food.', 'explain'],
      ['Are you ready to start?', 'ask'],
    ]);

    // English: the student asks for a picture, so "point" may stay.
    await call.learnerSays('Can you show me a picture of how plants make food?');
    await expect(tutor.last()).toContainText('What do plants make?', { timeout: 30_000 });
    // (A long tutor line shows its last words only: its first sentence is checked in the lines the server sent, below.)
    await expect(box).toContainText('Plants also need air.');
    await expect(box).toContainText('Well done for asking such a good question!');
    expect(await box.innerText()).not.toMatch(TAG);
    await pageClean();
    await expect(page.getByTestId('live-avatar-frame')).toHaveAttribute('data-gesture-sent', /^ask@/);
    await shot(page, '65-live-gestures-en');
    expect(said('turn').map((l) => [l.say, l.gesture])).toEqual([
      ['Look at the picture of the leaf on the screen.', 'point'],
      ['First, the roots take in water.', 'count'],
      ['Second, the leaves take in sunlight.', 'explain'], // no count right after count
      ['Well done for asking such a good question!', 'praise'],
      ['Plants also need air.', 'explain'], // unknown tag
      ['They make sugar from all three.', 'explain'], // no tag
      ['What do plants make?', 'ask'],
    ]);

    // Arabic.
    await call.learnerSays('اشرح لي كيف تصنع النباتات غذاءها', 'ar');
    await expect(tutor.last()).toContainText('ماذا تصنع النباتات؟', { timeout: 30_000 });
    await expect(box).toContainText('حاول مرة أخرى.');
    expect(await box.innerText()).not.toMatch(TAG);
    await pageClean();
    await shot(page, '65-live-gestures-ar');
    expect(said('turn').map((l) => l.gesture)).toEqual(['praise', 'count', 'encourage', 'ask']);

    // Every line the server sent: the text shown, the sentences spoken (and the browser's own speech requests, if any).
    for (const r of replies) {
      for (const l of r.lines) {
        expect(l.content ?? '').not.toMatch(TAG);
        expect(l.say ?? '').not.toMatch(TAG);
        if (typeof l.say === 'string') expect(['listen', 'explain', 'emphasis', 'count', 'point', 'ask', 'praise', 'encourage']).toContain(l.gesture);
      }
    }
    for (const b of speakBodies) expect(b).not.toMatch(TAG);
    // What the call remembers and sends back as history: clean too.
    const history = call.queries.at(-1)!.messages.map((m) => m.content).join(' ');
    expect(history).toContain('What do plants make?');
    expect(history).not.toMatch(TAG);

    await endCall(call);
    await pageClean();
    await call.context.close();
  });
});
