import { test, expect, type Route } from '@playwright/test';
import { enaraFrame, frameSession } from '../lib/enara';
import { moodleSession } from '../lib/moodle';
import { activityUrl } from '../lib/picker';
import { readState, shot } from '../lib/state';

// Scenario 86 (Calm tutor chat + tutor reactions, owner picks 18 Dec 2026): the learner opens the AI tutor
// activity from scenario 9 inside Moodle and answers. As in scenario 19, the suite has no AI provider, so the
// browser is given MOCK tutor replies (Playwright routes). What the learner sees: a "Thinking…" spark while the
// tutor works, the reply, the tutor's 🎉 on their own message, next-step chips (a tap sends the chip's prompt),
// and with the device's reduce-motion setting no animation at all.

const json = (route: Route, body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

test('learner chat: thinking spark, tutor reaction on the answer, suggestion chips, reduce motion', async ({ browser }) => {
  const s = readState();
  expect(s.activities?.p8Tutor, 'the tutor activity from scenario 9').toBeTruthy();
  const { page, context } = await moodleSession(browser, 'student.test');
  const sent: string[] = [];

  await context.route(/\/api\/lms\/activities\/tutor(\?.*)?$/, (route) => json(route, {
    kind: 'tutor', ready: true, code: null, graded: false, needsMicrophone: true, classId: null, overview: null,
  }));
  await context.route(/\/api\/me\/tutor\/sessions(\/[^/?]+\/messages)?(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    if (!/\/messages(\?|$)/.test(route.request().url())) return json(route, { id: 'e2e-calm-session' });
    const text = String((route.request().postDataJSON() as { text?: string; message?: string })?.text ?? (route.request().postDataJSON() as { message?: string })?.message ?? '');
    sent.push(text);
    const first = sent.length === 1;
    const arabic = /[\u0600-\u06FF]/.test(text);
    await new Promise((r) => setTimeout(r, 1500)); // long enough to see the tutor thinking
    return json(route, {
      userMessage: { role: 'user', text },
      assistantMessage: arabic
        ? { role: 'assistant', text: 'برافو! **الكلوروفيل** هو اللي بيدّي الورق لونه الأخضر.', timestamp: new Date(Date.now() + 2000).toISOString(), meta: { reaction: 'celebrate' } }
        : first
        ? { role: 'assistant', text: 'Exactly right! **Chlorophyll** makes leaves green.', timestamp: new Date().toISOString(), meta: { reaction: 'celebrate' } }
        : { role: 'assistant', text: 'Here is a hint: think about which colour of light the leaf does not use.', timestamp: new Date(Date.now() + 1000).toISOString(), meta: {} },
    });
  });

  await page.goto(activityUrl(s.activities.p8Tutor));
  const f = await enaraFrame(page);
  await frameSession(f);
  const start = f.getByTestId('lms-activity-start');
  await expect(start).toBeVisible({ timeout: 60_000 });
  const input = f.getByTestId('tutor-input');
  await start.scrollIntoViewIfNeeded();
  await start.click();
  if (!(await input.waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false))) {
    await start.focus(); // a click lost to Moodle's moving frame (scenario 9): the keyboard instead
    await page.keyboard.press('Enter');
  }
  await expect(input).toBeVisible({ timeout: 30_000 });
  // Calm Sheet panel (Mohamed's pick, Dec 18): light header, sliding Chat / History switch, no old footer.
  const tabs = f.getByTestId('tutor-panel-tabs');
  await expect(tabs).toBeVisible();
  await expect(tabs).toHaveAttribute('data-tab', 'chat');
  await expect(f.getByTestId('tutor-panel').getByRole('heading', { name: 'ENARA Tutor' })).toBeVisible();
  await expect(f.getByText('Powered by Enara Intelligence')).toHaveCount(0);
  await shot(page, '86-tutor-calm-panel');
  await input.fill('Is it chlorophyll?');
  await input.press('Enter');

  // The tutor is working: the spark and its words, then the reply.
  await expect(f.getByTestId('tutor-thinking')).toBeVisible({ timeout: 10_000 });
  await expect(f.getByTestId('tutor-panel').locator('.tm-sheet-mark')).toHaveAttribute('data-thinking', 'true');
  await shot(page, '86-tutor-calm-thinking');
  const reply = f.getByTestId('tutor-reply').filter({ hasText: 'Exactly right!' }).last();
  await expect(reply).toBeVisible({ timeout: 30_000 });
  await expect(f.getByTestId('tutor-thinking')).toHaveCount(0);
  await expect(reply.locator('strong', { hasText: 'Chlorophyll' })).toBeVisible();

  // The tutor's reaction sits on the learner's own message, with a spoken label.
  const reaction = f.getByTestId('tutor-reaction');
  await expect(reaction).toHaveCount(1);
  await expect(reaction).toHaveAttribute('data-reaction', 'celebrate');
  await expect(reaction).toHaveAttribute('aria-label', 'Tutor reacted: correct');
  await expect(reaction).toHaveText('🎉');
  await shot(page, '86-tutor-calm-reaction');

  // Next-step chips under the reply: a tap sends the chip's prompt as the learner's message.
  const chips = f.getByTestId('tutor-suggestions');
  await expect(chips).toBeVisible();
  // Mohamed asked (Dec 18) to drop the old bottom quick-action bar for students.
  await expect(f.getByTestId('assistant-quick-actions')).toHaveCount(0);
  await expect(f.getByText('Prepare Priority Task')).toHaveCount(0);
  await f.getByTestId('tutor-suggestion-hint').click();
  await expect(f.getByTestId('tutor-reply').filter({ hasText: 'Here is a hint' }).last()).toBeVisible({ timeout: 30_000 });
  expect(sent[1]).toBe('Give me a hint, not the answer.');
  // No reaction came with the second reply, so the first one is still the only one.
  await expect(f.getByTestId('tutor-reaction')).toHaveCount(1);

  // The switch slides to History and back to the chat.
  await tabs.getByRole('tab', { name: 'History' }).click();
  await expect(tabs).toHaveAttribute('data-tab', 'history');
  await tabs.getByRole('tab', { name: 'Chat' }).click();
  await expect(tabs).toHaveAttribute('data-tab', 'chat');
  await expect(f.getByTestId('tutor-input')).toBeVisible();

  // An Arabic question: the thinking words and the reply read right to left.
  await f.getByTestId('tutor-input').fill('هل هو الكلوروفيل؟');
  await f.getByTestId('tutor-input').press('Enter');
  await expect(f.getByTestId('tutor-thinking')).toHaveAttribute('dir', 'rtl', { timeout: 10_000 });
  const arReply = f.getByTestId('tutor-reply').filter({ hasText: 'برافو' }).last();
  await expect(arReply).toBeVisible({ timeout: 30_000 });
  await expect(f.getByTestId('tutor-reaction')).toHaveCount(2);
  // Before the picture, put the chat at its bottom so the Arabic answer and its chips show
  // (the panel's own smooth scroll can still be moving when the picture is taken).
  await page.waitForTimeout(800); // the reply's words finish fading in
  const msgs = f.getByTestId('tutor-panel').locator('.tm-sheet-msgs');
  await expect.poll(() => msgs.evaluate((el) => {
    el.style.scrollBehavior = 'auto';
    el.scrollTop = el.scrollHeight;
    return Math.round(el.scrollHeight - el.scrollTop - el.clientHeight);
  })).toBeLessThanOrEqual(2);
  await expect(arReply).toBeInViewport();
  // A full-page capture resizes the page for a moment and the framed chat jumps back up the list,
  // so this one picture is taken of the window as it stands.
  await shot({ screenshot: (o) => page.screenshot({ ...o, fullPage: false }) }, '86-tutor-calm-arabic');

  // Reduce motion (the device setting): nothing on the chat moves.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const animations = await f.evaluate(() => [...document.querySelectorAll('.tm-enter, .tm-rx, .tm-chip')].map((el) => getComputedStyle(el).animationName));
  expect(animations.length).toBeGreaterThan(0);
  expect(animations.every((name) => name === 'none')).toBe(true);
  await shot(page, '86-tutor-calm-reduce-motion');
  await context.close();
});
