import { test, expect, type Browser, type Page } from '@playwright/test';
import { enaraApi } from '../lib/enara';
import { ENARA, secrets } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 80: the in-platform lock (docs/lms/PLATFORM_LOCK.md; LMS_EXAM_PLATFORM_LOCK_ENABLED on, as on lms-test), in the Saudi
// demo school (exam integrity on there), science 7A:
//   1. The director makes "In-platform lock" the school's default; the teacher's New assignment starts with it (tutor closed);
//      choosing Normal opens the tutor again. The director puts the default back to Normal.
//   2. A learner with the English UI (desktop): Start shows the rules first, in English only; she confirms; copy and the
//      right-click menu are blocked; a blur alone (12 s, heartbeats on) never closes the test; switching tab does: the answers
//      so far are submitted (one saved, one not yet saved), graded right (2 / 4), and the page says what happened.
//   3. The teacher sees "Closed automatically" with the reason on the assignment page and reopens it with one click: the grade is
//      undone (no result, the flag marked reopened, the grade history says so); the learner confirms the rules again and finishes
//      in the same attempt with her earlier answers: 4 / 4.
//   4. A learner with the Arabic UI at phone width: the rules in Arabic only (right to left), the test closes when she leaves the
//      page (1 / 4 graded), the director reopens it from "سلامة الاختبارات" (Arabic, phone), she finishes: 4 / 4.
// Screenshots: the rules, the closed message and the reopen, in English and Arabic, at desktop and phone width.
const D = 'riyadh.school.enara.app';
const TEACHER = `fahad.alshehri@${D}`;
const DIRECTOR = `admin@${D}`;
const EN = { email: `student10@${D}`, id: 'STU-SA-010' };
const AR = { email: `student11@${D}`, id: 'STU-SA-011' };
const CLASS = 'CLS-SA-7A-SCI';
const STAMP = Date.now() % 100000;
const TITLE = `Locked to the page ${STAMP}`;
const TITLES = { en: `${TITLE} (en)`, ar: `اختبار مقفول على الصفحة ${STAMP}` };
const DESKTOP = { width: 1366, height: 900 };
const PHONE = { width: 390, height: 844 };
const PAGE_LINK = 'Exam integrity · سلامة الاختبارات';
const mc = (id: string, text: string, options: string[], correctAnswer: string) => ({ id, type: 'multiple-choice', text, options, correctAnswer, explanation: '', points: 1 });
const QUESTIONS = [
  mc('q1', 'Water boils at sea level at…', ['50 °C', '100 °C', '150 °C'], '100 °C'),
  mc('q2', 'ما الحالة التي يكون عليها الثلج؟', ['سائلة', 'صلبة', 'غازية'], 'صلبة'),
  mc('q3', 'أيّ مما يلي من الثدييات؟', ['القرش', 'الحوت', 'السلمون'], 'الحوت'),
  mc('q4', 'Plants make food by…', ['photosynthesis', 'respiration', 'digestion'], 'photosynthesis'),
];
const RIGHT: Record<string, string> = Object.fromEntries(QUESTIONS.map((q) => [q.id, q.correctAnswer]));
const ARABIC_LETTERS = /[؀-ۿ]/;
const LATIN_LETTERS = /[A-Za-z]/;

type Session = { token: string; user: Record<string, unknown> };
const sessions = new Map<string, Session>();
async function signIn(email: string): Promise<Session> {
  const known = sessions.get(email);
  if (known) return known;
  const r = await enaraApi.post<{ token: string; user: Record<string, unknown> }>('/api/auth/login', '', { email, password: secrets.enaraPassword });
  await enaraApi.post('/api/auth/tour/complete', r.token, {}).catch(() => undefined);
  const s = { token: r.token, user: { ...r.user, tourPending: false } };
  sessions.set(email, s);
  return s;
}
const token = async (email: string) => (await signIn(email)).token;

async function appPage(browser: Browser, email: string, role: 'admin' | 'student', viewport: { width: number; height: number }, locale = 'ar-SA'): Promise<Page> {
  const s = await signIn(email);
  const phone = viewport.width < 500;
  const context = await browser.newContext({ ignoreHTTPSErrors: true, locale, viewport, ...(phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}) });
  await context.addInitScript(([t, u, r]) => {
    localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', r); localStorage.setItem('enara_sa_demo_tour_v1', '{"hidden":true}');
  }, [s.token, JSON.stringify(s.user), role] as const);
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('[pageerror platform lock]', String(e).slice(0, 400)));
  await page.addLocatorHandler(page.getByRole('button', { name: /Skip tour|تخطّي الجولة/ }), async (b) => { await b.click().catch(() => undefined); });
  await page.goto(`${ENARA}/`);
  return page;
}

/** The page as the browser reports it after a tab switch (as spec 78 does): hidden, then visible again. */
const setVisibility = (page: Page, state: 'hidden' | 'visible') => page.evaluate((s) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => s === 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
}, state);
const noSidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
/** The same screen at the other width too (only where no test is open: a resize could leave full screen). */
async function bothWidths(page: Page, name: string, now: 'desktop' | 'phone') {
  await shot(page, `80-${name}-${now}`);
  const other = now === 'desktop' ? PHONE : DESKTOP;
  const was = page.viewportSize()!;
  await page.setViewportSize(other);
  await page.waitForTimeout(300);
  expect(await noSidewaysScroll(page)).toBeLessThanOrEqual(1);
  await shot(page, `80-${name}-${now === 'desktop' ? 'phone' : 'desktop'}`);
  await page.setViewportSize(was);
}
const choose = (page: Page, q: (typeof QUESTIONS)[number], option: string) =>
  page.locator('fieldset').filter({ hasText: q.text }).getByLabel(option, { exact: true }).check();
async function save(page: Page) {
  const saved = page.waitForResponse((r) => /\/draft$/.test(new URL(r.url()).pathname) && r.request().method() === 'PUT' && r.status() === 200);
  await page.getByRole('button', { name: /^(Save|حفظ)$/ }).click();
  await saved;
}
async function resultOf(studentToken: string, assignmentId: string) {
  const mine = await enaraApi.get(`/api/me/assignments/${assignmentId}`, studentToken);
  const attemptId = mine.attempts[0]?.attemptId as string;
  const path = `/api/me/assignments/${assignmentId}/attempts/${attemptId}/result`;
  await expect.poll(async () => (await enaraApi.get(path, studentToken)).released, { timeout: 90_000 }).toBe(true);
  return enaraApi.get(path, studentToken);
}
const points = (result: any) => Object.fromEntries((result.answers as any[]).map((a) => [a.questionId, a.points]));

test.describe.serial('80 · in-platform lock: rules first, leaving closes and submits, the teacher reopens (English and Arabic, phone)', () => {
  const st: { assessmentId?: string; en?: string; ar?: string; enAttempt?: string; arAttempt?: string; teacherName?: string; enName?: string; arName?: string } = {};

  test('setup: a published science quiz (English and Arabic questions) set to two learners of 7A with the in-platform lock', async () => {
    const teacher = await token(TEACHER);
    const created = await enaraApi.post('/api/assessments', teacher, {
      title: TITLE, subject: 'العلوم', curriculumId: 'CUR-SA-SCI', assessmentKind: 'quiz', difficulty: 'Easy', duration: 20, status: 'active', maxAttempts: 1,
      answerReveal: 'after-submit', questions: QUESTIONS,
    });
    st.assessmentId = (created.assessment ?? created).id as string;
    await enaraApi.post(`/api/assessments/${st.assessmentId}/publish`, teacher, {});
    for (const [who, key] of [[EN, 'en'], [AR, 'ar']] as const) {
      const asg = await enaraApi.post('/api/assignments', teacher, {
        classId: CLASS, studentIds: [who.id], assessmentId: st.assessmentId, title: TITLES[key], dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
        maxAttempts: 1, releasePolicy: 'auto', answerReveal: 'after-submit', timeLimitMinutes: 30, platformLock: { enabled: true },
      });
      const a = asg.assignment ?? asg;
      expect(a).toMatchObject({ platformLock: { enabled: true }, tutorPolicy: 'blocked' });
      st[key] = a.id as string;
    }
    st.teacherName = String((await signIn(TEACHER)).user.name ?? '');
    st.enName = String((await signIn(EN.email)).user.name ?? '');
    st.arName = String((await signIn(AR.email)).user.name ?? '');
    await enaraApi.put('/api/me/ui-language', await token(EN.email), { language: 'en' });
    await enaraApi.put('/api/me/ui-language', await token(AR.email), { language: 'ar' });
  });

  test('the director sets the school default; New assignment starts with "In-platform lock" (tutor closed); Normal opens it again', async ({ browser }) => {
    test.setTimeout(180_000);
    const director = await token(DIRECTOR);
    try {
      const dp = await appPage(browser, DIRECTOR, 'admin', DESKTOP, 'en-US');
      await dp.goto(`${ENARA}/?page=class-assignments&class=${CLASS}`);
      const def = dp.getByTestId('school-exam-default');
      await expect(def).toBeVisible({ timeout: 45_000 });
      const savedDefault = dp.waitForResponse((r) => r.url().endsWith('/api/assignments/exam-settings') && r.request().method() === 'PUT');
      await def.locator('select').selectOption('platform_lock');
      expect((await savedDefault).status()).toBe(200);
      await shot(dp, '80-director-school-default');
      await dp.context().close();

      const page = await appPage(browser, TEACHER, 'admin', DESKTOP, 'en-US');
      await page.goto(`${ENARA}/?page=class-assignments&class=${CLASS}`);
      await page.getByRole('button', { name: 'New assignment' }).first().click({ timeout: 45_000 });
      const dialog = page.getByRole('dialog', { name: 'New assignment' });
      const mode = dialog.getByTestId('exam-mode-field');
      await expect(mode).toBeVisible();
      expect(await mode.innerText()).not.toMatch(ARABIC_LETTERS); // teacher pages are English
      await expect(dialog.getByTestId('exam-mode-platform_lock').getByRole('radio')).toBeChecked({ timeout: 15_000 });
      // "Locked exam (Safe Exam Browser)" is not offered: this school's director has not said SEB is installed on its devices.
      await expect(dialog.getByTestId('exam-mode-locked_exam')).toHaveCount(0);
      const tutor = dialog.locator('label', { hasText: /^AI tutor while open/ }).locator('select');
      await expect(tutor).toBeDisabled();
      await expect(tutor).toHaveValue('blocked');
      await mode.scrollIntoViewIfNeeded();
      await shot(page, '80-teacher-exam-mode');
      await dialog.getByTestId('exam-mode-normal').getByRole('radio').check();
      await expect(tutor).toBeEnabled();
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      // The assignment page says the lock is on.
      await page.locator(`[data-open="${st.en}"]`).or(page.getByRole('button', { name: TITLES.en })).first().click();
      await expect(page.getByTestId('platform-lock-panel')).toContainText('In-platform lock: on');
      await page.context().close();
    } finally {
      await enaraApi.put('/api/assignments/exam-settings', director, { defaultMode: 'normal' });
    }
    expect((await enaraApi.get('/api/assignments/exam-settings', await token(TEACHER))).defaultMode).toBe('normal');
  });

  test('English UI (desktop): the rules first; blur alone never closes it; switching tab closes it and submits the answers so far (2 / 4)', async ({ browser }) => {
    test.setTimeout(240_000);
    const student = await token(EN.email);
    const page = await appPage(browser, EN.email, 'student', DESKTOP, 'en-US');
    await page.goto(`${ENARA}/?exam=${st.en}`);
    await expect(page.getByRole('heading', { name: TITLES.en })).toBeVisible({ timeout: 45_000 });
    await page.getByTestId('assignment-start').click();
    const warning = page.getByTestId('platform-lock-warning');
    await expect(warning).toBeVisible();
    await expect(warning).toHaveAttribute('dir', 'ltr');
    await expect(warning).toContainText('Before you start: this test is locked to this page');
    await expect(warning).toContainText('If you open another tab or app, leave this page, or leave full screen, the test closes at once and your answers so far are submitted.');
    expect(await warning.innerText()).not.toMatch(ARABIC_LETTERS);
    // Nothing started before the rules are confirmed.
    expect((await enaraApi.get(`/api/me/assignments/${st.en}`, student)).openAttemptId).toBeNull();
    await bothWidths(page, 'warning-en', 'desktop');
    await page.getByTestId('platform-lock-cancel').click();
    await expect(warning).toHaveCount(0);
    await page.getByTestId('assignment-start').click();
    const started = page.waitForResponse((r) => /\/api\/me\/assignments\/[^/]+\/attempts$/.test(r.url()) && r.request().method() === 'POST');
    await page.getByTestId('platform-lock-confirm').click();
    const startedRes = await started;
    expect(startedRes.status()).toBe(201);
    st.enAttempt = (await startedRes.json()).attempt.id as string;
    await expect(page.getByTestId('platform-lock-on')).toContainText('This test is locked to this page');
    console.log('[80] full screen in this browser:', await page.evaluate(() => !!document.fullscreenElement));
    // Copy and the right-click menu are blocked while it is open.
    const blocked = await page.evaluate(() => ['copy', 'paste', 'contextmenu'].map((type) => {
      const e = new Event(type, { bubbles: true, cancelable: true });
      document.querySelector('fieldset')!.dispatchEvent(e);
      return e.defaultPrevented;
    }));
    expect(blocked).toEqual([true, true, true]);

    await choose(page, QUESTIONS[0], RIGHT.q1);
    await save(page);
    await choose(page, QUESTIONS[1], RIGHT.q2); // not saved yet: the close sends it

    // A blur alone (another window takes the focus) never closes the test; the heartbeats keep it open.
    await page.evaluate(() => { window.dispatchEvent(new Event('blur')); document.dispatchEvent(new Event('blur')); });
    const beat = page.waitForResponse((r) => r.url().endsWith(`/attempts/${st.enAttempt}/heartbeat`) && r.status() === 200, { timeout: 15_000 });
    await beat;
    await page.waitForTimeout(12_000);
    await expect(page.getByTestId('assignment-work')).toBeVisible();
    expect((await enaraApi.get(`/api/me/assignments/${st.en}`, student)).openAttemptId).toBe(st.enAttempt);

    // Switching tab: the test closes at once.
    const left = page.waitForResponse((r) => r.url().endsWith(`/attempts/${st.enAttempt}/leave`));
    await setVisibility(page, 'hidden');
    const leftRes = await left;
    expect(leftRes.status()).toBe(200);
    expect(await leftRes.json()).toEqual({ closed: true, why: 'page_hidden' });
    await setVisibility(page, 'visible');
    const closed = page.getByTestId('platform-lock-closed');
    await expect(closed).toBeVisible({ timeout: 30_000 });
    await expect(closed).toContainText('This test was closed');
    await expect(closed).toContainText('The test closed automatically because you left the page. Your answers up to that moment were submitted.');
    await expect(page.getByTestId('platform-lock-closed-why')).toHaveText('You left the test page.');
    await expect(page.getByTestId('platform-lock-closed-at')).toHaveText(/^Closed at .+ (AM|PM)$/);
    expect(await closed.innerText()).not.toMatch(ARABIC_LETTERS);
    await expect(page.getByTestId('assignment-start')).toHaveCount(0);
    await bothWidths(page, 'closed-en', 'desktop');
    await page.context().close();

    // Graded right, the unsaved answer included: q1 and q2 right, 2 / 4.
    const result = await resultOf(student, st.en!);
    expect(result).toMatchObject({ totalPoints: 2, maxPoints: 4 });
    expect(points(result)).toEqual({ q1: 1, q2: 1, q3: 0, q4: 0 });
    // No new attempt until the teacher reopens this one.
    await expect(enaraApi.post(`/api/me/assignments/${st.en}/attempts`, student, { platformLockAccepted: true })).rejects.toThrow(/-> 409/);
  });

  test('the teacher reopens it from the assignment page; the grade is undone; the learner finishes the same attempt: 4 / 4', async ({ browser }) => {
    test.setTimeout(240_000);
    const teacher = await token(TEACHER);
    const flagsOf = async () => (await enaraApi.get(`/api/exam-integrity/flags?assessmentId=${encodeURIComponent(st.assessmentId!)}`, teacher)).flags as any[];
    await expect.poll(async () => (await flagsOf()).filter((f) => f.attemptId === st.enAttempt).map((f) => `${f.type}:${f.strength}`).join(','), { timeout: 60_000 }).toBe('auto_closed:high');
    expect((await flagsOf()).find((f) => f.attemptId === st.enAttempt)).toMatchObject({ source: 'platform_lock', reason: { ar: 'أُغلق الاختبار تلقائيًا بسبب مغادرة الصفحة.' }, lock: { reopenable: true, reopened: null } });

    const page = await appPage(browser, TEACHER, 'admin', DESKTOP, 'en-US');
    await page.goto(`${ENARA}/?page=class-assignments&class=${CLASS}`);
    await page.locator(`[data-open="${st.en}"]`).or(page.getByRole('button', { name: TITLES.en })).first().click({ timeout: 45_000 });
    const row = page.locator('tr', { hasText: st.enName! });
    const closedLine = row.getByTestId('roster-auto-closed');
    await expect(closedLine).toContainText('Closed automatically: the student left the test page', { timeout: 30_000 });
    // The mode the server recorded for her attempt.
    await expect(row.getByTestId('roster-exam-mode')).toHaveText('Taken in: In-platform lock');
    await closedLine.scrollIntoViewIfNeeded();
    await bothWidths(page, 'teacher-reopen-en', 'desktop');
    const reopened = page.waitForResponse((r) => r.url().endsWith(`/attempts/${st.enAttempt}/reopen`));
    await row.getByTestId('roster-reopen').click();
    expect((await reopened).status()).toBe(200);
    await expect(row.getByTestId('roster-reopened')).toContainText(`Reopened by ${st.teacherName}`, { timeout: 30_000 });
    await shot(page, '80-teacher-reopened-en-desktop');
    await page.context().close();

    // Undone: no result, the flag says reopened, the grade history has the reopen.
    const student = await token(EN.email);
    const mine = await enaraApi.get(`/api/me/assignments/${st.en}`, student);
    expect(mine).toMatchObject({ canStart: true, openAttemptId: st.enAttempt, attempts: [], platformLock: { closed: null } });
    expect((await flagsOf()).find((f) => f.attemptId === st.enAttempt).lock).toMatchObject({ reopenable: false, reopened: { byName: st.teacherName } });
    const history = await enaraApi.get(`/api/assignments/${st.en}/students/${EN.id}/grade-history`, teacher).catch(() => null);
    if (history) expect(JSON.stringify(history)).toContain('reopened');

    // The learner continues: the rules again, the same attempt, her two answers still chosen; she finishes.
    const sp = await appPage(browser, EN.email, 'student', DESKTOP, 'en-US');
    await sp.goto(`${ENARA}/?exam=${st.en}`);
    await sp.getByTestId('assignment-start').click({ timeout: 45_000 });
    await expect(sp.getByTestId('platform-lock-confirm')).toHaveText('I understand, continue the test');
    const resumed = sp.waitForResponse((r) => /\/api\/me\/assignments\/[^/]+\/attempts$/.test(r.url()) && r.request().method() === 'POST');
    await sp.getByTestId('platform-lock-confirm').click();
    expect((await (await resumed).json()).attempt.id).toBe(st.enAttempt);
    await expect(sp.locator('fieldset').filter({ hasText: QUESTIONS[0].text }).getByLabel(RIGHT.q1, { exact: true })).toBeChecked({ timeout: 30_000 });
    await expect(sp.locator('fieldset').filter({ hasText: QUESTIONS[1].text }).getByLabel(RIGHT.q2, { exact: true })).toBeChecked();
    await choose(sp, QUESTIONS[2], RIGHT.q3);
    await choose(sp, QUESTIONS[3], RIGHT.q4);
    await sp.getByRole('button', { name: 'Submit', exact: true }).first().click();
    await sp.getByRole('dialog').getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(sp.getByRole('heading', { name: 'Your submission' })).toBeVisible({ timeout: 60_000 });
    await expect(sp.getByTestId('platform-lock-closed')).toHaveCount(0);
    await sp.context().close();
    const result = await resultOf(student, st.en!);
    expect(result).toMatchObject({ totalPoints: 4, maxPoints: 4 });
  });

  test('Arabic UI at phone width: the rules in Arabic only; leaving the page closes it (1 / 4); the closed message in Arabic', async ({ browser }) => {
    test.setTimeout(240_000);
    const student = await token(AR.email);
    const page = await appPage(browser, AR.email, 'student', PHONE);
    await page.goto(`${ENARA}/?exam=${st.ar}`);
    await expect(page.getByRole('heading', { name: TITLES.ar })).toBeVisible({ timeout: 45_000 });
    await page.getByTestId('assignment-start').click();
    const warning = page.getByTestId('platform-lock-warning');
    await expect(warning).toBeVisible();
    await expect(warning).toHaveAttribute('dir', 'rtl');
    await expect(warning).toContainText('قبل أن تبدأ: هذا الاختبار مقفول على هذه الصفحة');
    await expect(warning).toContainText('تُسلَّم إجاباتك حتى تلك اللحظة');
    expect(await warning.innerText()).not.toMatch(LATIN_LETTERS);
    expect(await noSidewaysScroll(page)).toBeLessThanOrEqual(1);
    await bothWidths(page, 'warning-ar', 'phone');
    const started = page.waitForResponse((r) => /\/api\/me\/assignments\/[^/]+\/attempts$/.test(r.url()) && r.request().method() === 'POST');
    await page.getByTestId('platform-lock-confirm').click();
    st.arAttempt = (await (await started).json()).attempt.id as string;
    await expect(page.getByTestId('platform-lock-on')).toContainText('الاختبار مقفول على هذه الصفحة');
    expect(await noSidewaysScroll(page)).toBeLessThanOrEqual(1);
    await choose(page, QUESTIONS[0], '50 °C'); // wrong
    await choose(page, QUESTIONS[2], RIGHT.q3); // right
    await save(page);
    const left = page.waitForResponse((r) => r.url().endsWith(`/attempts/${st.arAttempt}/leave`));
    await setVisibility(page, 'hidden');
    expect(await (await left).json()).toEqual({ closed: true, why: 'page_hidden' });
    await setVisibility(page, 'visible');
    const closed = page.getByTestId('platform-lock-closed');
    await expect(closed).toBeVisible({ timeout: 30_000 });
    await expect(closed).toHaveAttribute('dir', 'rtl');
    await expect(closed).toContainText('أُغلق هذا الاختبار');
    await expect(closed).toContainText('أُغلق الاختبار تلقائيًا بسبب مغادرة الصفحة. سُلِّمت إجاباتك حتى تلك اللحظة.');
    await expect(page.getByTestId('platform-lock-closed-why')).toHaveText('غادرت صفحة الاختبار.');
    await expect(page.getByTestId('platform-lock-closed-at')).toContainText('وقت الإغلاق:');
    expect(await closed.innerText()).not.toMatch(LATIN_LETTERS);
    expect(await noSidewaysScroll(page)).toBeLessThanOrEqual(1);
    await bothWidths(page, 'closed-ar', 'phone');
    await page.context().close();
    const result = await resultOf(student, st.ar!);
    expect(result).toMatchObject({ totalPoints: 1, maxPoints: 4 });
    expect(points(result)).toEqual({ q1: 0, q2: 0, q3: 1, q4: 0 });
  });

  test('the director reopens it from "سلامة الاختبارات" (Arabic, phone); the learner finishes the same attempt: 4 / 4', async ({ browser }) => {
    test.setTimeout(240_000);
    const page = await appPage(browser, DIRECTOR, 'admin', PHONE);
    await page.getByRole('button', { name: 'Menu' }).click({ timeout: 45_000 });
    await page.getByRole('button', { name: PAGE_LINK }).first().click();
    await expect(page.getByTestId('integrity-page')).toHaveAttribute('dir', 'rtl', { timeout: 30_000 });
    await page.getByTestId('integrity-filter-test').selectOption(st.assessmentId!);
    // This run's test only (the list can show other flags for a moment before the filter applies).
    const row = page.locator('[data-testid="integrity-flag"][data-type="auto_closed"]', { hasText: st.arName! }).filter({ hasText: TITLES.ar });
    await expect(row).toContainText('أُغلق الاختبار تلقائيًا', { timeout: 30_000 });
    await row.click();
    await expect(page.getByTestId('integrity-reason')).toHaveText('أُغلق الاختبار تلقائيًا بسبب مغادرة الصفحة.');
    const reopen = page.getByTestId('integrity-reopen');
    await expect(reopen).toHaveText('إعادة فتح');
    expect(await noSidewaysScroll(page)).toBeLessThanOrEqual(1);
    await reopen.scrollIntoViewIfNeeded();
    await bothWidths(page, 'director-reopen-ar', 'phone');
    // The same in English (the page's own language switch), then back to Arabic.
    await page.getByTestId('integrity-lang').click();
    await expect(page.getByTestId('integrity-reopen')).toHaveText('Reopen');
    await bothWidths(page, 'director-reopen-en', 'phone');
    await page.getByTestId('integrity-lang').click();
    const reopened = page.waitForResponse((r) => r.url().endsWith(`/attempts/${st.arAttempt}/reopen`));
    await page.getByTestId('integrity-reopen').click();
    expect((await reopened).status()).toBe(200);
    await expect(page.getByTestId('integrity-reopened')).toContainText('أُعيد فتحه', { timeout: 30_000 });
    await shot(page, '80-director-reopened-ar-phone');
    await page.context().close();

    const student = await token(AR.email);
    expect(await enaraApi.get(`/api/me/assignments/${st.ar}`, student)).toMatchObject({ canStart: true, openAttemptId: st.arAttempt, attempts: [] });
    const sp = await appPage(browser, AR.email, 'student', PHONE);
    await sp.goto(`${ENARA}/?exam=${st.ar}`);
    await sp.getByTestId('assignment-start').click({ timeout: 45_000 });
    await expect(sp.getByTestId('platform-lock-confirm')).toHaveText('فهمت، تابع الاختبار');
    await sp.getByTestId('platform-lock-confirm').click();
    await expect(sp.locator('fieldset').filter({ hasText: QUESTIONS[2].text }).getByLabel(RIGHT.q3, { exact: true })).toBeChecked({ timeout: 30_000 });
    // Leaving full screen closes it too (where the browser gave full screen, as Chrome does here); the teacher reopens it a second time.
    if (await sp.evaluate(() => !!document.fullscreenElement)) {
      const left = sp.waitForResponse((r) => r.url().endsWith(`/attempts/${st.arAttempt}/leave`));
      await sp.evaluate(() => document.exitFullscreen());
      expect(await (await left).json()).toEqual({ closed: true, why: 'fullscreen_exit' });
      await expect(sp.getByTestId('platform-lock-closed-why')).toHaveText('خرجت من وضع ملء الشاشة.', { timeout: 30_000 });
      await shot(sp, '80-closed-fullscreen-ar-phone');
      const again = await enaraApi.post(`/api/assignments/${st.ar}/attempts/${st.arAttempt}/reopen`, await token(TEACHER), {});
      expect(again.attempt).toMatchObject({ id: st.arAttempt, status: 'in-progress' });
      await sp.reload();
      await sp.getByTestId('assignment-start').click({ timeout: 45_000 });
      await sp.getByTestId('platform-lock-confirm').click();
      await expect(sp.locator('fieldset').filter({ hasText: QUESTIONS[2].text }).getByLabel(RIGHT.q3, { exact: true })).toBeChecked({ timeout: 30_000 });
    } else {
      console.log('[80] no full screen in this browser: the full-screen rule is not checked here');
    }
    for (const q of QUESTIONS) await choose(sp, q, RIGHT[q.id]);
    await sp.getByRole('button', { name: 'تسليم', exact: true }).first().click();
    await sp.getByRole('dialog').getByRole('button', { name: 'تسليم', exact: true }).click();
    await expect(sp.getByRole('heading', { name: 'تسليمك' })).toBeVisible({ timeout: 60_000 });
    await sp.context().close();
    const result = await resultOf(student, st.ar!);
    expect(result).toMatchObject({ totalPoints: 4, maxPoints: 4 });
  });
});
