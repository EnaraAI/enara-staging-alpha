import { test, expect, type Page } from '@playwright/test';
import { endCall, liveCallSession, openCoursePage, SESSION_ID, startCall, type LiveCall } from '../lib/liveCall';
import { ENARA } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 67 (the smart screen, switch smartScreen). The board takes the Visual Aid's place next to the live tutor, for every
// subject; the tutor's drawing is built up part by part as the tutor speaks. The reply stream is the stand-in /__e2e/avatar-live/
// board-stream (backend maintenance/avatarLiveMock.ts): the REAL board tags (LiveBoard: removed, one reveal per tagged sentence or
// "look at the board") and the REAL per-sentence speech lines; only the graphics generator is mocked (a fixed spec drawn by the REAL
// board page). The browser runs its real call code (ENARA's voice, captions, the board in its sandboxed frame). Nothing is paid.
//
// Covered: the reveal follows the sentence order (each part appears as its sentence starts, no tag ever shown); a typed answer
// reaches the tutor like speech; English and Arabic (right to left, "انظر إلى السبورة" reveals); the phone layout (small tutor on
// top, board below, no sideways scroll); the student stepping back and zooming; and with the switch off, today's Visual Aid panel.

interface Line { say?: string; s?: number; board?: string; visual?: string; content?: string; boardPage?: string; boardRev?: number }

const VISUAL = '<div style="font-family:sans-serif;padding:12px"><h3>How plants make food</h3><p>water + carbon dioxide + light → sugar + oxygen</p></div>';

async function smartCall(page: Page, call: LiveCall) {
  const replies: { kind: string; lines: Line[]; user: string }[] = [];
  const { context } = call;
  expect((await page.request.post(`${ENARA}/__e2e/avatar-live/board-reset`)).status()).toBe(204);
  await context.route(/\/api\/avatar\/query-stream$/, async (route) => {
    const body = route.request().postDataJSON() as { kind?: string; messages?: { role: string; content: string }[] };
    call.queries.push({ kind: body.kind ?? 'turn', messages: body.messages ?? [], at: Date.now() });
    const res = await route.fetch({ url: `${ENARA}/__e2e/avatar-live/board-stream` });
    const text = await res.text();
    expect(res.status(), text.slice(0, 200)).toBe(200);
    const user = [...(body.messages ?? [])].reverse().find((m) => m.role === 'user')?.content ?? '';
    replies.push({ kind: body.kind ?? 'turn', user, lines: text.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line) });
    return route.fulfill({ response: res, body: text });
  });
  await context.route(new RegExp(`/api/avatar/artifact/${SESSION_ID}$`), async (route) => {
    const res = await route.fetch({ url: `${ENARA}/__e2e/avatar-live/board-artifact` });
    return route.fulfill({ response: res });
  });
  // Every change of the board's shown step, with the tutor's caption at that moment (this page is already open: started here too).
  const watchSteps = () => {
    const w = window as unknown as { __steps: { step: number; parts: number; caption: string }[] };
    w.__steps = [];
    new MutationObserver(() => {
      const board = document.querySelector('[data-testid="smart-screen"]');
      if (!board) return;
      const step = Number(board.getAttribute('data-step'));
      const parts = Number(board.getAttribute('data-parts'));
      const last = w.__steps[w.__steps.length - 1];
      if (last && last.step === step && last.parts === parts) return;
      const lines = [...document.querySelectorAll('[data-who="tutor"] [data-testid="live-caption-text"]')];
      w.__steps.push({ step, parts, caption: lines.length ? (lines[lines.length - 1].textContent ?? '') : '' });
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-step', 'data-parts'], childList: true });
  };
  await context.addInitScript(watchSteps);
  await page.evaluate(watchSteps);
  return replies;
}
const steps = (page: Page) => page.evaluate(() => (window as unknown as { __steps: { step: number; parts: number; caption: string }[] }).__steps);
const said = (r: { lines: Line[] }) => r.lines.filter((l) => typeof l.say === 'string');
const turnDone = (page: Page) => expect(page.getByText('Listening…').first()).toBeVisible({ timeout: 60_000 });
async function captionsOn(page: Page) {
  const toggle = page.getByTestId('live-captions-toggle');
  await expect(toggle).toBeVisible({ timeout: 30_000 });
  if ((await toggle.getAttribute('data-state')) !== 'on') await toggle.click();
}

test.describe.serial('67 · Smart screen: the board builds up with the tutor\'s speech (smartScreen)', () => {
  test('English and Arabic: each part appears as its sentence starts; a typed answer; stepping back and zooming', async ({ browser }) => {
    test.setTimeout(6 * 60_000);
    const call = await liveCallSession(browser, { features: { captions: true, smartScreen: true } });
    const { page } = call;
    const replies = await smartCall(page, call);
    await openCoursePage(call);
    await startCall(call);
    await captionsOn(page);
    const screen = page.getByTestId('smart-screen');
    await expect(screen).toBeVisible({ timeout: 30_000 });
    // The board is where the Visual Aid was: left of the tutor on a desktop; the Visual Aid panel never opens.
    const [sb, tb] = [await screen.boundingBox(), await page.getByTestId('live-avatar-frame').boundingBox()];
    expect(sb!.x + sb!.width).toBeLessThanOrEqual(tb!.x + 1);
    await expect(screen.getByRole('heading', { name: 'Smart Board' })).toBeVisible();
    await expect(screen.getByRole('img', { name: /Enara/ })).toBeVisible();
    await turnDone(page);

    // English: the water cycle. The drawing's four parts appear one by one, each as its tagged sentence starts.
    await call.learnerSays('How does rain form?');
    await expect(screen).toHaveAttribute('data-parts', '4', { timeout: 30_000 });
    await turnDone(page);
    const en = replies[replies.length - 1];
    expect(en.lines[0]).toEqual({ visual: 'drawing' });
    // The first sentence is cut at its comma (the voice starts sooner): two untagged pieces before the first part.
    expect(said(en).map((l) => l.board ?? null)).toEqual([null, null, 'next', 'next', 'next', 'next', null]);
    for (const l of en.lines) expect(JSON.stringify(l)).not.toMatch(/\[\s*b\s*:|b:next/);
    const enTagged = said(en).filter((l) => l.board === 'next').map((l) => l.say!);
    const enSteps = (await steps(page)).filter((s) => s.parts === 4 && s.step > 0);
    expect(enSteps.map((s) => s.step)).toEqual([1, 2, 3, 4]);
    enSteps.forEach((s, i) => expect(s.caption, `part ${s.step} with its sentence`).toContain(enTagged[i]));
    await expect(screen).toHaveAttribute('data-step', '4');
    // Owner, 12 Dec 2026: no step count (and no "Board" line) under the board's name.
    await expect(page.getByTestId('smart-step-no')).toHaveCount(0);
    await expect(screen).not.toContainText('Step 4 of 4');
    const frame = page.frameLocator('[data-testid="smart-board-frame"]');
    await expect(frame.getByText('Rain falls back down')).toBeVisible();
    // The captions never show a tag.
    await expect(page.getByTestId('live-captions')).not.toContainText('[b:');
    await shot(page, '67-smart-screen-en');

    // The student steps back (the earlier part is the focus; later ones hidden), zooms, then returns to now.
    await page.getByTestId('smart-prev').click();
    await expect(screen).toHaveAttribute('data-step', '3');
    await expect(frame.locator('[data-step="3"]')).toHaveClass(/\bnow\b/);
    await expect(frame.locator('[data-step="4"]')).not.toHaveClass(/\bon\b/);
    await page.getByTestId('smart-zoom').click();
    await expect(page.getByTestId('smart-zoom')).toHaveAttribute('data-state', 'on');
    await expect(frame.locator('body')).toHaveClass(/\bzoom\b/);
    await page.getByTestId('smart-now').click();
    await expect(screen).toHaveAttribute('data-step', '4');

    // A typed answer goes to the tutor like something said.
    const before = call.queries.length;
    await page.getByTestId('smart-answer').fill('The sun heats the sea');
    await page.getByTestId('smart-send').click();
    await expect.poll(() => call.queries.length, { timeout: 30_000 }).toBeGreaterThan(before);
    const typed = call.queries[before];
    expect(typed.kind).toBe('turn');
    expect(typed.messages[typed.messages.length - 1]).toEqual({ role: 'user', content: 'The sun heats the sea' });
    await expect(page.getByTestId('live-captions').locator('[data-who="learner"]').last()).toContainText('The sun heats the sea');
    await expect(page.getByTestId('live-captions').locator('[data-who="tutor"]').last()).toContainText('The sun heats the water first.', { timeout: 30_000 });
    await turnDone(page);
    // The drawing stays on the board after the answer.
    await expect(screen).toHaveAttribute('data-step', '4');

    // Arabic (fusha): a timeline, right to left. "انظر إلى السبورة" reveals the next part even without a tag.
    await call.learnerSays('حدثني عن الحملة الفرنسية على مصر', 'ar');
    await expect(screen).toHaveAttribute('data-parts', '3', { timeout: 30_000 });
    await turnDone(page);
    const ar = replies[replies.length - 1];
    expect(said(ar).map((l) => l.board ?? null)).toEqual([null, null, 'next', 'next', 'next', null]);
    expect(said(ar)[3].say).toBe('انظر إلى السبورة لترى العام التالي.');
    const arTagged = said(ar).filter((l) => l.board === 'next').map((l) => l.say!);
    const arSteps = (await steps(page)).filter((s) => s.parts === 3 && s.step > 0);
    expect(arSteps.map((s) => s.step)).toEqual([1, 2, 3]);
    arSteps.forEach((s, i) => expect(s.caption).toContain(arTagged[i]));
    await expect(screen).toHaveAttribute('data-lang', 'ar');
    await expect(screen.getByRole('heading', { name: 'السبورة الذكية' })).toBeVisible();
    await expect(screen).toHaveAttribute('data-step', '3');
    await expect(page.getByTestId('smart-step-no')).toHaveCount(0);
    await expect(frame.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(frame.getByText('خروج الحملة من مصر')).toBeVisible();
    await shot(page, '67-smart-screen-ar');
    await endCall(call);
    await call.context.close();
  });

  // 7 Dec 2026 (real lessons): the real tutor wrote no board tags, so the board showed nothing while it talked and then jumped to
  // "Step 5 of 5". Now: with no tags, the board counts up one part per new sentence (after the reply's first one), never jumping; the
  // drawing streams onto the board on the reply (its title, then 2 parts, then 3) without the board's frame reloading.
  test('no board tags: the board still counts up 1, 2, 3 with the sentences; the streamed drawing never reloads the board', async ({ browser }) => {
    test.setTimeout(4 * 60_000);
    const call = await liveCallSession(browser, { features: { captions: true, smartScreen: true } });
    const { page } = call;
    const replies = await smartCall(page, call);
    await openCoursePage(call);
    await startCall(call);
    await captionsOn(page);
    const screen = page.getByTestId('smart-screen');
    await expect(screen).toBeVisible({ timeout: 30_000 });
    await turnDone(page);
    await call.learnerSays('How do plants make food?');
    // The title arrives first, on the reply: the board is there before the tutor's first sentence ends.
    const frame = page.frameLocator('[data-testid="smart-board-frame"]');
    await expect(frame.getByText('How plants make food')).toBeVisible({ timeout: 30_000 });
    await frame.locator('body').evaluate(() => { (window as unknown as { __same: number }).__same = 1; });
    await expect(screen).toHaveAttribute('data-parts', '3', { timeout: 30_000 });
    await turnDone(page);
    const r = replies[replies.length - 1];
    // No tags anywhere: the tutor wrote none, and none was shown.
    expect(said(r).every((l) => l.board === undefined)).toBe(true);
    for (const l of r.lines) expect(JSON.stringify(l.say ?? l.content ?? '')).not.toMatch(/\[\s*b\s*:|b:next/);
    // The drawing came on the reply as versions of one board (the third, with all 3 parts, through the polling).
    const pages = r.lines.filter((l) => typeof l.boardPage === 'string');
    expect(pages.map((l) => l.boardRev)).toEqual([1, 2]);
    expect(new Set(pages.map((l) => /enara-board-id" content="([^"]+)"/.exec(l.boardPage!)?.[1])).size).toBe(1);
    // 1, 2, 3, each as its sentence starts (the second, third and fourth sentence), never a jump.
    const sentences = said(r).map((l) => l.say!);
    const counted = (await steps(page)).filter((s) => s.parts === 3 && s.step > 0);
    expect(counted.map((s) => s.step)).toEqual([1, 2, 3]);
    counted.forEach((s, i) => expect(s.caption, `part ${s.step} with its sentence`).toContain(sentences[i + 1]));
    await expect(page.getByTestId('smart-screen')).toHaveAttribute('data-step', '3');
    await expect(frame.getByText('Sugar made')).toBeVisible();
    // The same frame all along (the newer versions went into it; it never reloaded).
    expect(await frame.locator('body').evaluate(() => (window as unknown as { __same?: number }).__same)).toBe(1);
    // No floating "Smart Board" tooltip over the drawing: the frame is named for screen readers only (re-test, 7 Dec 2026).
    await expect(page.getByTestId('smart-board-frame')).not.toHaveAttribute('title', /.*/);
    await expect(page.getByTestId('smart-board-frame')).toHaveAttribute('aria-label', 'Smart Board');
    await shot(page, '67-smart-screen-no-tags');
    await endCall(call);
    await call.context.close();
  });

  test('phone: a small tutor on top, the board below, nothing scrolls sideways', async ({ browser }) => {
    test.setTimeout(4 * 60_000);
    const call = await liveCallSession(browser, { features: { captions: true, smartScreen: true } });
    const { page } = call;
    await smartCall(page, call);
    await openCoursePage(call);
    // The phone size from the course page on (the desktop navigation reaches the course; the call is what this checks). On a
    // phone the tutor panel is folded away until the learner taps "Tutor".
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Tutor', exact: true }).click();
    await startCall(call);
    const screen = page.getByTestId('smart-screen');
    await expect(screen).toBeVisible({ timeout: 30_000 });
    await turnDone(page);
    await call.learnerSays('How does rain form?');
    await expect(screen).toHaveAttribute('data-parts', '4', { timeout: 30_000 });
    await turnDone(page);
    const [sb, tb] = [await screen.boundingBox(), await page.getByTestId('live-avatar-frame').boundingBox()];
    expect(tb!.y + tb!.height).toBeLessThanOrEqual(sb!.y + 1);
    expect(tb!.height).toBeLessThan(sb!.height);
    expect(sb!.x).toBeGreaterThanOrEqual(0);
    expect(sb!.x + sb!.width).toBeLessThanOrEqual(390 + 0.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await expect(screen.getByRole('img', { name: /Enara/ })).toBeVisible();
    await expect(page.getByTestId('smart-answer')).toBeVisible();
    await expect(page.frameLocator('[data-testid="smart-board-frame"]').getByText('Rain falls back down')).toBeVisible();
    await shot(page, '67-smart-screen-phone');

    // Owner's phone test, 12 Dec 2026 (P3): in a partner demo the demo bar sat on the answer box and Send. During a call it is a
    // small tab on the side; it opens at the top; after the call the full bar is back at the bottom.
    await call.context.route(/\/api\/demo\/heartbeat$/, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
    await page.evaluate(() => {
      for (const k of Object.keys(localStorage)) { const v = localStorage.getItem(k); if (v !== null) sessionStorage.setItem(k, v); }
      sessionStorage.setItem('enara_demo', '1');
      window.dispatchEvent(new Event('enara-demo-changed'));
    });
    const tab = page.getByTestId('demo-bar-tab');
    await expect(tab).toBeVisible();
    await expect(page.getByTestId('demo-bar')).toHaveCount(0);
    const apart = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) =>
      a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
    const tabBox = (await tab.boundingBox())!;
    expect(tabBox.width).toBeLessThanOrEqual(32);
    for (const id of ['smart-answer', 'smart-send']) expect(apart(tabBox, (await page.getByTestId(id).boundingBox())!), `the demo tab is clear of ${id}`).toBe(true);
    await tab.click();
    const bar = page.getByTestId('demo-bar');
    await expect(bar).toBeVisible();
    const barBox = (await bar.boundingBox())!;
    for (const id of ['smart-answer', 'smart-send']) expect(apart(barBox, (await page.getByTestId(id).boundingBox())!), `the opened demo bar is clear of ${id}`).toBe(true);
    await page.getByTestId('demo-bar-fold').click();
    await expect(tab).toBeVisible();
    await shot(page, '67-smart-screen-phone-demo');
    await endCall(call);
    await expect(page.getByTestId('demo-bar')).toBeVisible();
    await expect(page.getByTestId('demo-bar-tab')).toHaveCount(0);
    await call.context.close();
  });

  test('switch off: today\'s Visual Aid panel, no board', async ({ browser }) => {
    test.setTimeout(4 * 60_000);
    const call = await liveCallSession(browser, { features: { captions: true } });
    const { page } = call;
    await openCoursePage(call);
    await startCall(call);
    call.artifactHtml = VISUAL;
    const panel = page.getByTestId('visual-aid-panel');
    await expect(panel).toBeVisible({ timeout: 30_000 });
    await expect(panel.frameLocator('iframe').first().getByText('How plants make food')).toBeVisible({ timeout: 30_000 });
    await expect(panel.locator('iframe').first()).toHaveAttribute('sandbox', '');
    await expect(page.getByTestId('smart-screen')).toHaveCount(0);
    await endCall(call);
    await call.context.close();
  });
});
