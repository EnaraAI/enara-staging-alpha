import { test, expect, type Route } from '@playwright/test';
import { enaraFrame, frameSession } from '../lib/enara';
import { moodleSession } from '../lib/moodle';
import { activityUrl } from '../lib/picker';
import { readState, shot } from '../lib/state';

// Scenario 87 (panelContext, owner GO 18 Dec 2026, docs/tutor/PANEL_LESSON_PLAN.md): the floating tutor panel
// teaches from the course the learner is in. Inside the Moodle tutor activity the panel sends the session's ENARA
// class as panelCourseId when it opens a tutor session, shows the course on a small line under the header, and a
// tap on "General" drops the course for a free chat. As in scenarios 19 and 86 the suite has no AI provider, so
// the tutor's replies are MOCK routes; the server's course look-up and teaching brief are covered by
// backend/test/panelContext.test.ts.

const json = (route: Route, body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

test('panel context: course line under the header, General drops it', async ({ browser }) => {
  const s = readState();
  expect(s.activities?.p8Tutor, 'the tutor activity from scenario 9').toBeTruthy();
  const { page, context } = await moodleSession(browser, 'student.test');
  const sessions: Array<Record<string, unknown>> = [];

  await context.route(/\/api\/lms\/activities\/tutor(\?.*)?$/, (route) => json(route, {
    kind: 'tutor', ready: true, code: null, graded: false, needsMicrophone: true, classId: null, overview: null,
  }));
  await context.route(/\/api\/me\/tutor\/sessions(\/[^/?]+\/messages)?(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    if (!/\/messages(\?|$)/.test(route.request().url())) {
      const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
      sessions.push(body);
      return json(route, body.panelCourseId
        ? { id: `e2e-panel-${sessions.length}`, panelContext: { courseTitle: 'ENARA E2E Science' } }
        : { id: `e2e-general-${sessions.length}` });
    }
    const text = String((route.request().postDataJSON() as { text?: string })?.text ?? '');
    return json(route, {
      userMessage: { role: 'user', text },
      assistantMessage: { role: 'assistant', text: sessions.length === 1 ? 'Let us start with your course.' : 'Sure, ask me anything.', timestamp: new Date().toISOString(), meta: {} },
    });
  });

  await page.goto(activityUrl(s.activities.p8Tutor));
  const f = await enaraFrame(page);
  await frameSession(f);
  const classId = await f.evaluate(() => { try { return JSON.parse(sessionStorage.getItem('enara_lms') || '{}').classId ?? null; } catch { return null; } });
  expect(classId, 'the LMS session carries the course class (scenario 5)').toBeTruthy();
  const start = f.getByTestId('lms-activity-start');
  await expect(start).toBeVisible({ timeout: 60_000 });
  const input = f.getByTestId('tutor-input');
  await start.scrollIntoViewIfNeeded();
  await start.click();
  if (!(await input.waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false))) {
    await start.focus();
    await page.keyboard.press('Enter');
  }
  await expect(input).toBeVisible({ timeout: 30_000 });

  // First message: the session asks for the class as the panel's course, and the course line shows.
  await input.fill('What should I practise?');
  await input.press('Enter');
  await expect(f.getByTestId('tutor-reply').filter({ hasText: 'Let us start with your course.' }).last()).toBeVisible({ timeout: 30_000 });
  expect(sessions[0]?.panelCourseId).toBe(classId);
  const line = f.getByTestId('tutor-panel-context');
  await expect(line).toBeVisible();
  await expect(line).toContainText('ENARA E2E Science');
  await shot(page, '87-tutor-panel-context');

  // "General": the line goes, and the next message opens a session with no course.
  await line.getByRole('button', { name: 'Chat about anything instead' }).click();
  await expect(f.getByTestId('tutor-panel-context')).toHaveCount(0);
  await f.getByTestId('tutor-input').fill('Can we talk about space?');
  await f.getByTestId('tutor-input').press('Enter');
  await expect(f.getByTestId('tutor-reply').filter({ hasText: 'Sure, ask me anything.' }).last()).toBeVisible({ timeout: 30_000 });
  expect(sessions.length).toBe(2);
  expect(sessions[1]?.panelCourseId).toBeUndefined();
  await shot(page, '87-tutor-panel-general');
  await context.close();
});
