import { test, expect, request, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { enaraApi, enaraFrame, enaraUiSession, frameSession, frameToken, login, seedEmail } from '../lib/enara';
import { ENARA, MOODLE, secrets } from '../lib/env';
import { moodleCli, moodleSession } from '../lib/moodle';
import { activityUrl } from '../lib/picker';
import { actAsSeb, configKeyOf, sha256 } from '../lib/seb';
import { readState, saveState, shot } from '../lib/state';

// Scenario 75 (anti-cheating step 7, docs/lms/LOCKED_EXAM_SEB.md; LMS_LOCKED_EXAM_ENABLED on, as on lms-test):
//   0. The director's "Safe Exam Browser is installed on our school's devices": off, teachers are not offered "Locked exam" (and the
//      API refuses one); the director turns it on.
//   1. The teacher picks "Locked exam" in New assignment (teacher pages are English only): the AI tutor closes; the assignment page shows the
//      Config Key, which is the key of the .seb file students get.
//   2. A normal browser is never refused (owner decision, 15 Dec 2026): after trying SEB, the box in the student's UI language only
//      (English, then Arabic: right to left, "Safe Exam Browser" isolated) offers "Continue with the in-platform lock", with the
//      download link and "Open in Safe Exam Browser", at phone width too; the server sends no question before the lock's rules are
//      confirmed; the same student starts a normal assignment.
//   3. "Safe Exam Browser" starts, answers (English and Arabic questions), submits; the grade is right. The stand-in gives
//      SEB's JavaScript API (SHA256(page URL + key)) for a key the scenario computes from the .seb file with its OWN code
//      (lib/seb.ts), so the server's key and this one must agree.
//   4. SEB with other settings is told its settings differ (not to install SEB). SEB's request headers also work.
//   5. Never a lock-out: a student without SEB continues under the in-platform lock (rules, leaving closes it, graded); the
//      teacher sees which mode each student used, reopens the test, and the student finishes it in SEB.
//   6. A student who came from Moodle (no ENARA password): "Open in Safe Exam Browser" in the LMS frame makes a one-time
//      code; SEB, opening the exam page with the code appended, signs them in and lets them start.
//   7. Moodle's own rule: a quiz with "Require the use of Safe Exam Browser" refuses a normal browser, and Moodle's Config
//      Key for it equals what lib/seb.ts computes from Moodle's settings (the same rule ENARA's server follows).
const RUN = Date.now();
const CLASS = 'LT-C-SCI-8A'; // teacher.a2, curriculum LT-CUR-SCI-A
const S1 = { id: 'LT-S-A16', key: 'lt-s-a16' };
const S2 = { id: 'LT-S-A17', key: 'lt-s-a17' };
const TITLE = `E2E locked exam quiz ${RUN}`;
const LOCKED = `E2E locked exam ${RUN}`;
const NORMAL = `E2E normal exam ${RUN}`;
const QUESTIONS = [
  { id: 'q1', type: 'multiple-choice', text: 'Water boils at sea level at…', options: ['50 °C', '100 °C', '150 °C'], correctAnswer: '100 °C', explanation: '', points: 1 },
  { id: 'q2', type: 'multiple-choice', text: 'ما الحالة التي يكون عليها الثلج؟', options: ['سائلة', 'صلبة', 'غازية'], correctAnswer: 'صلبة', explanation: '', points: 1 },
];

/** A student signed in to ENARA's own site (as enaraUiSession does), optionally made to look like SEB before any page loads. */
async function student(browser: Browser, key: string, prepare?: (c: BrowserContext) => Promise<void>): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1366, height: 900 }, deviceScaleFactor: 1 });
  if (prepare) await prepare(context);
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log(`[pageerror enara ${key}]`, String(e).slice(0, 500)));
  await page.addLocatorHandler(page.getByRole('button', { name: /Skip tour|تخطّي الجولة/ }), async (b) => { await b.click(); });
  await page.goto(`${ENARA}/`);
  await page.locator('#si-email').fill(seedEmail(key));
  await page.locator('#si-pass').fill(secrets.enaraPassword);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect.poll(() => page.evaluate(() => !!(sessionStorage.getItem('enara_token') || localStorage.getItem('enara_token'))), { timeout: 30_000 }).toBe(true);
  return { context, page };
}

const ARABIC = /[\u0600-\u06FF]/;
/** The text with the one Latin name an Arabic page may show removed: what is left must have no Latin letter. */
const withoutSebName = (t: string) => t.replace(/Safe Exam Browser/g, '');

/** ENARA's API with any headers (SEB's): status and body, whatever the status. */
async function raw(method: 'POST' | 'PUT', path: string, token: string, headers: Record<string, string> = {}, data: unknown = {}) {
  const ctx = await request.newContext({ baseURL: ENARA, ignoreHTTPSErrors: true });
  const res = await ctx.fetch(path, { method, headers: { Authorization: `Bearer ${token}`, ...headers }, data });
  const out = { status: res.status(), body: await res.json().catch(() => ({})) };
  await ctx.dispose();
  return out;
}

/** The .seb file students download (no sign-in). */
async function sebFile(assignmentId: string): Promise<string> {
  const ctx = await request.newContext({ baseURL: ENARA, ignoreHTTPSErrors: true });
  const res = await ctx.get(`/api/seb/config/${assignmentId}.seb`);
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toMatch(/^application\/seb/);
  const text = await res.text();
  await ctx.dispose();
  return text;
}

/** The page as the browser reports it after a tab switch (as specs 78 and 80 do). */
const setVisibility = (page: Page, state: 'hidden' | 'visible') => page.evaluate((v) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => v === 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
}, state);
const PHONE = { width: 390, height: 844 };

test.describe.serial('75 · locked exams (Safe Exam Browser): SEB first, the in-platform lock without it (never a lock-out); Moodle quiz rule', () => {
  test('setup: two students in Science 8A, a published quiz (English and Arabic questions), a normal assignment of another quiz', async () => {
    const admin = await login('admin.a');
    for (const s of [S1, S2]) await enaraApi.post(`/api/multi-class/students/${s.id}/enrollments`, admin, { scope: 'class', targetId: CLASS }, [200, 201, 409]);
    const teacher = await login('teacher.a2');
    const quiz = async (title: string) => {
      const a = await enaraApi.post('/api/assessments', teacher, {
        title, subject: 'Science', curriculumId: 'LT-CUR-SCI-A', assessmentKind: 'unit_test', difficulty: 'Easy', duration: 10,
        status: 'active', lifecycle: 'published', maxAttempts: 1, answerReveal: 'after-submit', questions: QUESTIONS,
      });
      return (a.assessment ?? a).id as string;
    };
    const assessmentId = await quiz(TITLE);
    // Its own quiz: one open attempt per quiz at a time (OTHER_ATTEMPT_OPEN), and the student leaves this one open.
    const normal = await enaraApi.post('/api/assignments', teacher, { classId: CLASS, assessmentId: await quiz(`${TITLE} (normal)`), title: NORMAL, dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), maxAttempts: 1 });
    expect(normal.lockedExam).toBeUndefined();
    saveState({ locked: { assessmentId, normalId: normal.id } });
  });

  test('the director\'s "Safe Exam Browser is installed": off, teachers are not offered "Locked exam"; the director turns it on', async ({ browser }) => {
    const director = await login('admin.a');
    const teacherToken = await login('teacher.a2');
    expect((await enaraApi.put('/api/assignments/exam-settings', director, { sebInstalled: false })).sebInstalled).toBe(false);
    const s = readState();
    // Off: the API refuses a new locked exam, and New assignment does not offer it.
    await expect(enaraApi.post('/api/assignments', teacherToken, { classId: CLASS, assessmentId: s.locked.assessmentId, title: `${LOCKED} (refused)`, dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), lockedExam: { enabled: true } })).rejects.toThrow(/-> 409/);
    const t = await enaraUiSession(browser, 'teacher.a2');
    await t.page.goto(`${ENARA}/?page=class-assignments&class=${CLASS}`);
    await expect(t.page.getByRole('heading', { name: 'Class assignments' })).toBeVisible();
    const skip = t.page.getByRole('button', { name: /Skip tour|تخطّي الجولة/ });
    if (await skip.waitFor({ state: 'visible', timeout: 4_000 }).then(() => true, () => false)) await skip.click().catch(() => undefined);
    await t.page.getByRole('button', { name: 'New assignment' }).click();
    const dialog = t.page.getByRole('dialog', { name: 'New assignment' });
    await expect(dialog.getByTestId('exam-mode-platform_lock')).toBeVisible();
    await expect(dialog.getByTestId('exam-mode-locked_exam')).toHaveCount(0);
    await dialog.getByTestId('exam-mode-field').scrollIntoViewIfNeeded();
    await shot(t.page, '75-teacher-no-locked-exam-option');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await t.context.close();
    // The director turns it on (Class assignments, English like the other staff pages), at desktop and phone width.
    const d = await enaraUiSession(browser, 'admin.a');
    await d.page.goto(`${ENARA}/?page=class-assignments&class=${CLASS}`);
    const box = d.page.getByTestId('school-seb-installed');
    await expect(box).toContainText('Safe Exam Browser is installed on our school\'s devices', { timeout: 45_000 });
    expect(await box.innerText()).not.toMatch(ARABIC);
    await expect(box.getByRole('checkbox')).not.toBeChecked();
    const saved = d.page.waitForResponse((r) => r.url().endsWith('/api/assignments/exam-settings') && r.request().method() === 'PUT');
    await box.getByRole('checkbox').click(); // ticked once the server saved it
    expect((await saved).status()).toBe(200);
    await expect(box.getByRole('checkbox')).toBeChecked();
    await shot(d.page, '75-director-seb-installed-desktop');
    await d.page.setViewportSize(PHONE);
    await box.scrollIntoViewIfNeeded();
    expect(await d.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await shot(d.page, '75-director-seb-installed-phone');
    await d.context.close();
    const settings = await enaraApi.get('/api/assignments/exam-settings', teacherToken);
    expect(settings).toMatchObject({ sebInstalled: true, canChange: false });
    expect(settings.modes).toContain('locked_exam');
  });

  test('the teacher picks "Locked exam" in New assignment; the AI tutor closes; the page shows the Config Key of the .seb file', async ({ browser }) => {
    const s = readState();
    const { page, context } = await enaraUiSession(browser, 'teacher.a2');
    await page.goto(`${ENARA}/?page=class-assignments&class=${CLASS}`);
    await expect(page.getByRole('heading', { name: 'Class assignments' })).toBeVisible();
    // A new account's first-visit tour opens 1.2 s after the page: closed first, or it would wait under the dialog.
    const skip = page.getByRole('button', { name: /Skip tour|تخطّي الجولة/ });
    if (await skip.waitFor({ state: 'visible', timeout: 4_000 }).then(() => true, () => false)) await skip.click().catch(() => { /* the handler closed it */ });
    await expect(skip).toHaveCount(0);
    await page.getByRole('button', { name: 'New assignment' }).click();
    const dialog = page.getByRole('dialog', { name: 'New assignment' });
    await dialog.locator('label', { hasText: /^Class/ }).locator('select').selectOption(CLASS);
    await dialog.locator('label', { hasText: /^Assessment \(published\)/ }).locator('select').selectOption({ label: `${TITLE} (v1)` });
    await dialog.locator('label', { hasText: /^Title/ }).locator('input').fill(LOCKED);
    // "Exam mode": Normal, In-platform lock, or Locked exam (Safe Exam Browser).
    const field = dialog.getByTestId('exam-mode-locked_exam');
    await expect(field).toContainText('Locked exam');
    expect(await dialog.getByTestId('exam-mode-field').innerText()).not.toMatch(ARABIC); // one language: the teacher pages are English
    await field.getByRole('radio').check();
    const tutor = dialog.locator('label', { hasText: /^AI tutor while open/ }).locator('select');
    await expect(tutor).toBeDisabled();
    await expect(tutor).toHaveValue('blocked');
    await field.scrollIntoViewIfNeeded();
    await shot(page, '75-teacher-locked-exam-option');
    await dialog.getByRole('button', { name: 'Assign', exact: true }).click();
    await expect(dialog).toHaveCount(0);

    const teacher = await login('teacher.a2');
    const list = (await enaraApi.get(`/api/assignments?classId=${CLASS}`, teacher)).assignments as any[];
    const created = list.find((x) => x.title === LOCKED);
    expect(created).toMatchObject({ lockedExam: { enabled: true, configKeys: [], browserExamKeys: [], allowedStudentIds: [] }, tutorPolicy: 'blocked' });
    await page.getByRole('button', { name: new RegExp(LOCKED) }).first().click();
    const panel = page.getByTestId('locked-exam-panel');
    await expect(panel).toContainText('Locked exam: on');
    expect(await panel.innerText()).not.toMatch(ARABIC);
    const shownKey = (await panel.getByTestId('locked-exam-config-key').innerText()).trim();
    expect(shownKey).toMatch(/^[0-9a-f]{64}$/);
    // The key the teacher sees is the key of the .seb file students get (computed here with the scenario's own code).
    expect(configKeyOf(await sebFile(created.id))).toBe(shownKey);
    await panel.scrollIntoViewIfNeeded();
    await shot(page, '75-teacher-locked-exam-panel');
    saveState({ locked: { ...s.locked, lockedId: created.id } });
    await context.close();
  });

  test('a normal browser is never refused: the box offers the in-platform lock, in the student\'s language only (English, then Arabic), at phone width too; a normal assignment starts', async ({ browser }) => {
    const s = readState();
    const t1 = await login(S1.key);
    const setLang = (language: 'ar' | 'en') => enaraApi.put('/api/me/ui-language', t1, { language });
    await setLang('en');
    const { page, context } = await student(browser, S1.key);
    try {
      await page.goto(`${ENARA}/?exam=${s.locked.lockedId}`);
      await expect(page.getByRole('heading', { name: LOCKED })).toBeVisible({ timeout: 30_000 });
      // First it opens Safe Exam Browser by itself (no click): the page follows the sebs:// link with this exam's settings.
      // There is no SEB here, so nothing happens and after a few seconds the usual box shows.
      const opening = page.getByTestId('seb-auto-opening');
      await expect(opening).toHaveText(/Opening Safe Exam Browser/);
      await expect(opening).toHaveAttribute('lang', 'en');
      expect(await opening.innerText()).not.toMatch(ARABIC);
      await expect.poll(() => page.evaluate(() => document.documentElement.dataset.sebAutoOpen ?? '')).toBe(`sebs://${new URL(ENARA).host}/api/seb/config/${s.locked.lockedId}.seb`);
      await shot(page, '75-student-locked-exam-opening-en');
      const notice = page.getByTestId('locked-exam-notice');
      await expect(notice).toBeVisible();
      await expect(opening).toHaveCount(0);
      // English UI: English only.
      await expect(notice).toHaveAttribute('lang', 'en');
      await expect(notice).toHaveAttribute('dir', 'ltr');
      await expect(notice.getByTestId('locked-exam-message')).toContainText('This exam is meant for Safe Exam Browser. If it is not installed on this device, press "Continue with the in-platform lock"');
      await expect(notice.getByTestId('seb-fallback-continue')).toHaveText('Continue with the in-platform lock');
      await expect(notice.getByTestId('locked-exam-help')).toHaveCount(0); // no more "ask your teacher" dead end
      await expect(notice.getByTestId('open-in-seb')).toHaveText('Open in Safe Exam Browser');
      await expect(notice.getByTestId('download-seb')).toHaveText('Download Safe Exam Browser');
      expect(await notice.innerText()).not.toMatch(ARABIC);
      await expect(notice.getByTestId('download-seb')).toHaveAttribute('href', 'https://safeexambrowser.org/download_en.html');
      await expect(notice.getByTestId('open-in-seb')).toHaveAttribute('href', `sebs://${new URL(ENARA).host}/api/seb/config/${s.locked.lockedId}.seb`);
      await expect(page.getByRole('button', { name: /^(Start|Continue)$/ })).toHaveCount(0); // no plain start
      await shot(page, '75-student-locked-exam-fallback-en');
      // Arabic UI: fusha only, right to left; the one Latin name ("Safe Exam Browser", for the app store) is isolated left to
      // right, so its brackets and the full stop follow the Arabic.
      await setLang('ar');
      await page.reload();
      // A reload in the same tab does not try again (once per exam per tab every two minutes): the box shows at once.
      await expect(notice).toHaveAttribute('lang', 'ar', { timeout: 30_000 });
      await expect(page.getByTestId('seb-auto-opening')).toHaveCount(0);
      await expect(notice).toHaveAttribute('dir', 'rtl');
      await expect(notice.getByTestId('locked-exam-message')).toContainText('هذا الامتحان مُعَدّ لمتصفح الامتحانات الآمن');
      await expect(notice.getByTestId('locked-exam-message')).toContainText('«المتابعة بالقفل داخل المنصة»');
      await expect(notice.getByTestId('open-in-seb')).toHaveText('افتح في متصفح الامتحانات الآمن');
      await expect(notice.getByTestId('download-seb')).toHaveText('حمّل متصفح الامتحانات الآمن');
      await expect(notice.getByTestId('seb-fallback-continue')).toHaveText('المتابعة بالقفل داخل المنصة');
      await expect(notice.getByTestId('locked-exam-help')).toHaveCount(0);
      expect(withoutSebName(await notice.innerText())).not.toMatch(/[A-Za-z]/);
      await expect(notice.getByTestId('locked-exam-message').locator('bdi[dir="ltr"]')).toHaveText('Safe Exam Browser');
      await shot(page, '75-student-locked-exam-fallback-ar');
      // A new tab tries again, in Arabic.
      const tab = await context.newPage();
      await tab.goto(`${ENARA}/?exam=${s.locked.lockedId}`);
      await expect(tab.getByTestId('seb-auto-opening')).toHaveText(/جارٍ فتح متصفح الامتحانات الآمن/, { timeout: 30_000 });
      await expect(tab.getByTestId('seb-auto-opening')).toHaveAttribute('dir', 'rtl');
      expect(await tab.getByTestId('seb-auto-opening').innerText()).not.toMatch(/[A-Za-z]/);
      await shot(tab, '75-student-locked-exam-opening-ar');
      await expect(tab.getByTestId('locked-exam-notice')).toHaveAttribute('lang', 'ar');
      await tab.close();
      // The server itself: without SEB, no plain start: no question before the in-platform lock's rules are confirmed.
      const plain = await raw('POST', `/api/me/assignments/${s.locked.lockedId}/attempts`, t1);
      expect(plain.status).toBe(409);
      expect(plain.body.error).toMatchObject({ code: 'PLATFORM_LOCK_CONFIRM' });
      const status = await enaraApi.get(`/api/me/assignments/${s.locked.lockedId}`, t1);
      expect(status).toMatchObject({ openAttemptId: null, lockedExam: { required: true, allowed: false, reason: 'seb_missing', fallback: 'platform_lock' }, platformLock: { enabled: true } });
      // Phone width, both languages: the box fits without sideways scrolling.
      await page.setViewportSize({ width: 390, height: 844 });
      for (const lang of ['ar', 'en'] as const) {
        await setLang(lang);
        await page.goto(`${ENARA}/?exam=${s.locked.lockedId}`);
        await expect(page.getByTestId('locked-exam-notice')).toHaveAttribute('lang', lang, { timeout: 30_000 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
        // Every line of the box wraps inside it (nothing runs past its edge).
        expect(await page.getByTestId('locked-exam-notice').evaluate((box) => [box, ...box.querySelectorAll('*')].every((el) => el.scrollWidth <= el.clientWidth + 1 || el.clientWidth === 0))).toBe(true);
        await shot(page, `75-student-locked-exam-fallback-phone-${lang}`);
      }
      // The normal assignment, same browser: Start, as before. In a new tab: the tab that followed the sebs:// link still
      // holds the browser's own "Open …?" question (Chrome asks before it opens an app; a student answers it, the test
      // robot cannot, and until it is answered that tab takes no clicks).
      const normal = await context.newPage();
      await normal.addLocatorHandler(normal.getByRole('button', { name: /Skip tour|تخطّي الجولة/ }), async (b) => { await b.click(); });
      await normal.goto(`${ENARA}/?exam=${s.locked.normalId}`);
      await expect(normal.getByRole('heading', { name: NORMAL })).toBeVisible({ timeout: 30_000 });
      await expect(normal.getByTestId('locked-exam-notice')).toHaveCount(0);
      await expect(normal.getByTestId('seb-auto-opening')).toHaveCount(0);
      expect(await normal.evaluate(() => document.documentElement.dataset.sebAutoOpen ?? null)).toBeNull();
      await normal.getByRole('button', { name: 'Start', exact: true }).click();
      await expect(normal.getByText('0 of 2 answered')).toBeVisible({ timeout: 30_000 });
    } finally {
      await setLang('en').catch(() => undefined);
      await context.close();
    }
  });

  test('in Safe Exam Browser with this exam\'s settings: start, answer the English and Arabic questions, submit; the grade is right', async ({ browser }) => {
    const s = readState();
    const key = configKeyOf(await sebFile(s.locked.lockedId));
    const { page, context } = await student(browser, S1.key, (c) => actAsSeb(c, key));
    await page.goto(`${ENARA}/?exam=${s.locked.lockedId}`);
    await expect(page.getByRole('heading', { name: LOCKED })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('locked-exam-ok')).toBeVisible();
    await expect(page.getByTestId('locked-exam-notice')).toHaveCount(0);
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await expect(page.getByText('0 of 2 answered')).toBeVisible({ timeout: 30_000 });
    await page.locator('fieldset').filter({ hasText: QUESTIONS[0].text }).getByLabel('100 °C', { exact: true }).check();
    await page.locator('fieldset').filter({ hasText: QUESTIONS[1].text }).getByLabel('صلبة', { exact: true }).check();
    await expect(page.getByText('2 of 2 answered')).toBeVisible();
    await shot(page, '75-student-in-seb-answering');
    await page.getByRole('button', { name: 'Submit', exact: true }).first().click();
    const confirm = page.getByRole('dialog');
    await confirm.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(confirm).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Your submission' })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('quit-seb')).toHaveAttribute('href', `${ENARA}/?seb_quit=1`);
    const t1 = await login(S1.key);
    const mine = await enaraApi.get(`/api/me/assignments/${s.locked.lockedId}`, t1);
    const attemptId = mine.attempts[0].attemptId as string;
    const resultPath = `/api/me/assignments/${s.locked.lockedId}/attempts/${attemptId}/result`;
    await expect.poll(async () => (await enaraApi.get(resultPath, t1)).released, { timeout: 90_000 }).toBe(true);
    expect(await enaraApi.get(resultPath, t1)).toMatchObject({ totalPoints: 2, maxPoints: 2 });
    await context.close();
  });

  test('SEB with other settings is told so (no "install"), with the in-platform lock offered; SEB\'s request headers work', async ({ browser }) => {
    const s = readState();
    const key = configKeyOf(await sebFile(s.locked.lockedId));
    const { page, context } = await student(browser, S2.key, (c) => actAsSeb(c, 'f'.repeat(64)));
    await page.goto(`${ENARA}/?exam=${s.locked.lockedId}`);
    const notice = page.getByTestId('locked-exam-notice');
    await expect(notice).toBeVisible({ timeout: 30_000 });
    await expect(notice.getByTestId('locked-exam-message')).toContainText('settings that are not this exam');
    expect(await notice.innerText()).not.toMatch(ARABIC);
    await expect(notice.getByTestId('download-seb')).toHaveCount(0);
    await expect(notice.getByTestId('open-in-seb')).toBeVisible();
    await expect(notice.getByTestId('seb-fallback-continue')).toBeVisible();
    // Already in SEB (with other settings): it never tries to open SEB again by itself.
    await expect(page.getByTestId('seb-auto-opening')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.dataset.sebAutoOpen ?? null)).toBeNull();
    await context.close();

    const t2 = await login(S2.key);
    const start = `/api/me/assignments/${s.locked.lockedId}/attempts`;
    // SEB's own header: X-SafeExamBrowser-ConfigKeyHash = SHA256(absolute request URL + Config Key). Another key: not SEB mode.
    expect((await raw('POST', start, t2, { 'X-SafeExamBrowser-ConfigKeyHash': sha256(`${ENARA}${start}` + 'f'.repeat(64)) })).body.error?.code).toBe('PLATFORM_LOCK_CONFIRM');
    const read = `/api/me/assignments/${s.locked.lockedId}`;
    const ctx = await request.newContext({ baseURL: ENARA, ignoreHTTPSErrors: true });
    const viaHeaders = await (await ctx.get(read, { headers: { Authorization: `Bearer ${t2}`, 'X-SafeExamBrowser-ConfigKeyHash': sha256(`${ENARA}${read}` + key) } })).json();
    await ctx.dispose();
    expect(viaHeaders.lockedExam).toMatchObject({ required: true, allowed: true, via: 'headers' });
    expect(viaHeaders.openAttemptId).toBeNull(); // nothing started
  });

  test('without SEB: "Continue with the in-platform lock", the rules (Arabic and English, phone), leaving closes and submits it (graded); the teacher sees the mode, reopens it, and the student finishes in SEB', async ({ browser }) => {
    test.setTimeout(300_000);
    const s = readState();
    const t2 = await login(S2.key);
    const setLang = (language: 'ar' | 'en') => enaraApi.put('/api/me/ui-language', t2, { language });
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: PHONE, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    // SEB was tried in this tab already (as the earlier test shows): a student answers the browser's "Open …?" question, which a
    // test robot cannot, and until then the tab takes no clicks. So the page starts as after that try: the box at once.
    await context.addInitScript((id) => { sessionStorage.setItem(`enara_seb_auto_${id}`, String(Date.now())); }, s.locked.lockedId);
    const page = await context.newPage();
    page.on('pageerror', (e) => console.log('[pageerror enara fallback]', String(e).slice(0, 500)));
    await page.addLocatorHandler(page.getByRole('button', { name: /Skip tour|تخطّي الجولة/ }), async (b) => { await b.click(); });
    try {
      await page.goto(`${ENARA}/`);
      await page.locator('#si-email').fill(seedEmail(S2.key));
      await page.locator('#si-pass').fill(secrets.enaraPassword);
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect.poll(() => page.evaluate(() => !!(sessionStorage.getItem('enara_token') || localStorage.getItem('enara_token'))), { timeout: 30_000 }).toBe(true);
      // English UI at phone width: the box (after SEB was tried), then the rules.
      await setLang('en');
      await page.goto(`${ENARA}/?exam=${s.locked.lockedId}`);
      const notice = page.getByTestId('locked-exam-notice');
      await expect(notice).toBeVisible({ timeout: 30_000 });
      await notice.getByTestId('seb-fallback-continue').click();
      const warning = page.getByTestId('platform-lock-warning');
      await expect(warning).toHaveAttribute('dir', 'ltr');
      await expect(warning).toContainText('Before you start: this test is locked to this page');
      expect(await warning.innerText()).not.toMatch(ARABIC);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
      await shot(page, '75-fallback-warning-en-phone');
      await page.getByTestId('platform-lock-cancel').click();
      await expect(notice).toBeVisible(); // back to the box
      // Arabic UI.
      await setLang('ar');
      const ar = page;
      await ar.reload();
      const box = ar.getByTestId('locked-exam-notice');
      await expect(box).toHaveAttribute('lang', 'ar', { timeout: 30_000 });
      await box.getByTestId('seb-fallback-continue').click();
      const rules = ar.getByTestId('platform-lock-warning');
      await expect(rules).toHaveAttribute('dir', 'rtl');
      await expect(rules).toContainText('قبل أن تبدأ: هذا الاختبار مقفول على هذه الصفحة');
      expect(await rules.innerText()).not.toMatch(/[A-Za-z]/);
      await shot(ar, '75-fallback-warning-ar-phone');
      const started = ar.waitForResponse((r) => /\/api\/me\/assignments\/[^/]+\/attempts$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST');
      await ar.getByTestId('platform-lock-confirm').click();
      const sr = await started;
      expect(sr.status()).toBe(201);
      const attemptId = (await sr.json()).attempt.id as string;
      await expect(ar.getByTestId('platform-lock-on')).toBeVisible({ timeout: 30_000 });
      await ar.locator('fieldset').filter({ hasText: QUESTIONS[0].text }).getByLabel('100 °C', { exact: true }).check();
      const saved = ar.waitForResponse((r) => /\/draft$/.test(new URL(r.url()).pathname) && r.status() === 200);
      await ar.getByRole('button', { name: 'حفظ', exact: true }).click();
      await saved;
      const left = ar.waitForResponse((r) => r.url().endsWith(`/attempts/${attemptId}/leave`));
      await setVisibility(ar, 'hidden');
      expect(await (await left).json()).toEqual({ closed: true, why: 'page_hidden' });
      await setVisibility(ar, 'visible');
      await expect(ar.getByTestId('platform-lock-closed')).toBeVisible({ timeout: 30_000 });
      await expect(ar.getByTestId('platform-lock-closed-why')).toHaveText('غادرت صفحة الاختبار.');
      await shot(ar, '75-fallback-closed-ar-phone');
      // Graded: q1 right, q2 not answered.
      const resultPath = `/api/me/assignments/${s.locked.lockedId}/attempts/${attemptId}/result`;
      await expect.poll(async () => (await enaraApi.get(resultPath, t2)).released, { timeout: 90_000 }).toBe(true);
      expect(await enaraApi.get(resultPath, t2)).toMatchObject({ totalPoints: 1, maxPoints: 2 });

      // The teacher: the mode each student used (S1 in SEB, S2 under the in-platform lock), and Reopen.
      const t = await enaraUiSession(browser, 'teacher.a2');
      await t.page.goto(`${ENARA}/?page=class-assignments&class=${CLASS}`);
      await t.page.getByRole('button', { name: new RegExp(LOCKED) }).first().click({ timeout: 45_000 });
      const roster = (await enaraApi.get(`/api/assignments/${s.locked.lockedId}`, await login('teacher.a2'))).roster as any[];
      const nameOf = (id: string) => roster.find((r) => r.studentId === id)?.name as string;
      const row1 = t.page.locator('tr', { hasText: nameOf(S1.id) });
      const row2 = t.page.locator('tr', { hasText: nameOf(S2.id) });
      await expect(row1.getByTestId('roster-exam-mode')).toHaveText('Taken in: Safe Exam Browser', { timeout: 30_000 });
      await expect(row2.getByTestId('roster-exam-mode')).toHaveText('Taken in: In-platform lock');
      await expect(row2.getByTestId('roster-auto-closed')).toContainText('Closed automatically: the student left the test page');
      await row2.scrollIntoViewIfNeeded();
      await shot(t.page, '75-teacher-mode-column-desktop');
      await t.page.setViewportSize(PHONE);
      await row2.scrollIntoViewIfNeeded();
      await shot(t.page, '75-teacher-mode-column-phone');
      await t.page.setViewportSize({ width: 1366, height: 900 });
      const reopened = t.page.waitForResponse((r) => r.url().endsWith(`/attempts/${attemptId}/reopen`));
      await row2.getByTestId('roster-reopen').click();
      expect((await reopened).status()).toBe(200);
      await t.context.close();
    } finally {
      await setLang('en').catch(() => undefined);
      await context.close();
    }
    // The student finishes the same attempt in Safe Exam Browser: no lock there; the teacher sees both modes, in order.
    const key = configKeyOf(await sebFile(s.locked.lockedId));
    const seb = await student(browser, S2.key, (c) => actAsSeb(c, key));
    await seb.page.goto(`${ENARA}/?exam=${s.locked.lockedId}`);
    await expect(seb.page.getByTestId('locked-exam-ok')).toBeVisible({ timeout: 30_000 });
    await seb.page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(seb.page.locator('fieldset').filter({ hasText: QUESTIONS[0].text }).getByLabel('100 °C', { exact: true })).toBeChecked({ timeout: 30_000 });
    await expect(seb.page.getByTestId('platform-lock-on')).toHaveCount(0);
    await seb.page.locator('fieldset').filter({ hasText: QUESTIONS[1].text }).getByLabel('صلبة', { exact: true }).check();
    await seb.page.getByRole('button', { name: 'Submit', exact: true }).first().click();
    await seb.page.getByRole('dialog').getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(seb.page.getByRole('heading', { name: 'Your submission' })).toBeVisible({ timeout: 60_000 });
    await seb.context.close();
    const row = ((await enaraApi.get(`/api/assignments/${s.locked.lockedId}`, await login('teacher.a2'))).roster as any[]).find((r) => r.studentId === S2.id);
    expect(row.examModes).toEqual(['platform_lock', 'seb']);
    const mine = await enaraApi.get(`/api/me/assignments/${s.locked.lockedId}`, t2);
    const path = `/api/me/assignments/${s.locked.lockedId}/attempts/${mine.attempts[0].attemptId}/result`;
    await expect.poll(async () => (await enaraApi.get(path, t2)).released, { timeout: 90_000 }).toBe(true);
    expect(await enaraApi.get(path, t2)).toMatchObject({ totalPoints: 2, maxPoints: 2 });
  });

  test('a student who came from Moodle (no ENARA password): "Open in Safe Exam Browser" carries a one-time code that signs them in inside SEB', async ({ browser }) => {
    const s = readState();
    // The Moodle student, launched from the course link (scenario 2): an LMS session in the frame.
    const moodle = await moodleSession(browser, 'student.test');
    await moodle.page.goto(activityUrl(s.activities.courseLink));
    const frame = await enaraFrame(moodle.page);
    const session = await frameSession(frame);
    expect(session.role).toBe('student');
    const classId = session.lms?.classId as string;
    expect(classId, JSON.stringify(session.lms)).toBeTruthy();
    // A locked exam in that class (the school admin assigns it).
    const admin = await login('admin.a');
    const quiz = await enaraApi.post('/api/assessments', admin, {
      title: `${TITLE} (LMS)`, subject: 'Maths', assessmentKind: 'quiz', difficulty: 'Easy', duration: 10, status: 'active', lifecycle: 'published',
      maxAttempts: 1, answerReveal: 'after-submit', questions: QUESTIONS,
    });
    const lms = await enaraApi.post('/api/assignments', admin, { classId, assessmentId: (quiz.assessment ?? quiz).id, title: `${LOCKED} (LMS)`, dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), maxAttempts: 1, lockedExam: { enabled: true } });
    expect(lms.lockedExam).toMatchObject({ enabled: true });
    // In the LMS frame (a normal browser): the box; "Open in Safe Exam Browser" asks for a one-time code for this exam.
    await frame.goto(`${ENARA}/?exam=${lms.id}`);
    await expect(frame.getByTestId('locked-exam-notice')).toBeVisible({ timeout: 30_000 });
    // On a computer it does not open SEB by itself for a student who came from the LMS (SEB there cannot take the one-time
    // code, so it would open on a sign-in page they cannot use); the box shows at once.
    await expect(frame.getByTestId('seb-auto-opening')).toHaveCount(0);
    expect(await frame.evaluate(() => document.documentElement.dataset.sebAutoOpen ?? null)).toBeNull();
    const minted = moodle.page.waitForResponse((r) => new URL(r.url()).pathname === '/api/lms/launch/handoff' && r.request().method() === 'POST');
    await frame.getByTestId('open-in-seb').click();
    const res = await minted;
    expect(res.status()).toBe(200);
    expect(res.request().postDataJSON()).toMatchObject({ assignmentId: lms.id });
    const code = /#hc=([A-Za-z0-9_-]{43})/.exec((await res.json()).url)?.[1];
    expect(code).toBeTruthy();
    await moodle.context.close();

    // SEB opens its start URL with the code appended (startURLAppendQueryParameter): signed in, the exam opens, Start works.
    const key = configKeyOf(await sebFile(lms.id));
    const seb = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1024, height: 768 }, deviceScaleFactor: 1 });
    await actAsSeb(seb, key);
    const page = await seb.newPage();
    await page.addLocatorHandler(page.getByRole('button', { name: /Skip tour|تخطّي الجولة/ }), async (b) => { await b.click(); });
    await page.goto(`${ENARA}/?exam=${lms.id}&hc=${code}`);
    await expect(page.getByRole('heading', { name: `${LOCKED} (LMS)` })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('locked-exam-ok')).toBeVisible();
    expect(new URL(page.url()).search).toBe(`?exam=${lms.id}`); // the code is gone from the address, the exam page stays
    await shot(page, '75-lms-student-signed-in-inside-seb');
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await expect(page.getByText('0 of 2 answered')).toBeVisible({ timeout: 30_000 });
    // The code worked once: the same address again (a reload before the app removed it) asks to go back to the LMS.
    const again = await seb.newPage();
    await again.goto(`${ENARA}/?exam=${lms.id}&hc=${code}`);
    await expect(again.getByTestId('seb-code-expired')).toHaveAttribute('lang', 'en', { timeout: 30_000 });
    await expect(again.getByText('Open in Safe Exam Browser" again')).toBeVisible();
    // The link carries the student's language (ul=): an Arabic student is told in Arabic only.
    await again.goto(`${ENARA}/?exam=${lms.id}&hc=${code}&ul=ar`);
    const expiredAr = again.getByTestId('seb-code-expired');
    await expect(expiredAr).toHaveAttribute('dir', 'rtl', { timeout: 30_000 });
    await expect(expiredAr).toContainText('انتهت صلاحية الرابط');
    expect(await expiredAr.innerText()).not.toMatch(/[A-Za-z]/);
    await seb.close();
    // SEB may instead join the code with a second '?': read the same way (a fresh code, made as the button does).
    const token = await (async () => {
      const m = await moodleSession(browser, 'student.test');
      await m.page.goto(activityUrl(s.activities.courseLink));
      const t = await frameToken(await enaraFrame(m.page));
      await m.context.close();
      return t;
    })();
    const second = /#hc=([A-Za-z0-9_-]{43})/.exec((await enaraApi.post('/api/lms/launch/handoff', token, { assignmentId: lms.id })).url)?.[1];
    const seb2 = await browser.newContext({ ignoreHTTPSErrors: true });
    await actAsSeb(seb2, key);
    const p2 = await seb2.newPage();
    await p2.addLocatorHandler(p2.getByRole('button', { name: /Skip tour|تخطّي الجولة/ }), async (b) => { await b.click(); });
    await p2.goto(`${ENARA}/?exam=${lms.id}?hc=${second}`);
    await expect(p2.getByRole('heading', { name: `${LOCKED} (LMS)` })).toBeVisible({ timeout: 30_000 });
    await expect(p2.getByTestId('locked-exam-ok')).toBeVisible();
    await seb2.close();
  });

  test('Moodle: a quiz with "Require the use of Safe Exam Browser" refuses a normal browser; Moodle\'s Config Key = lib/seb.ts on its settings', async ({ browser }) => {
    const r = moodleCli('quiz-seb', { course: 'ENARATEST', name: `E2E SEB quiz ${RUN}` });
    expect(r.error, JSON.stringify(r).slice(0, 500)).toBeUndefined();
    expect(r.plugin).toBeTruthy();
    expect(r.requiresafeexambrowser).toBe(1);
    expect(r.config).toContain('<key>startURL</key>');
    expect(configKeyOf(r.config)).toBe(r.configKey);
    const { page, context } = await moodleSession(browser, 'student.test');
    await page.goto(`${MOODLE}/mod/quiz/view.php?id=${r.cmid}`);
    await expect(page.getByText('This quiz has been configured so that students may only attempt it using the Safe Exam Browser.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Launch Safe Exam Browser' })).toHaveAttribute('href', /^sebs?:\/\//);
    await expect(page.getByRole('button', { name: 'Download Safe Exam Browser' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Attempt quiz' })).toHaveCount(0);
    await shot(page, '75-moodle-quiz-requires-seb');
    await context.close();
  });
});
