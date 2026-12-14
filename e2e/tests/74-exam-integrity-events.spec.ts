import { test, expect, type Browser, type Page } from '@playwright/test';
import { enaraApi, login, maintenance } from '../lib/enara';
import { ENARA, secrets } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 74: exam integrity, step 1 (docs/lms/ANTI_CHEAT.md). The Saudi demo school has recording on (LMS_EXAM_INTEGRITY_SCHOOLS,
// docker-compose.yml). A learner of 7A takes two tests in ENARA:
//   1. a class assignment (all questions on one page), Arabic, phone width: she leaves the page (hidden, then back), switches to
//      another window, pastes into a written answer, answers and submits;
//   2. a self-paced test (one question per screen), English, desktop: the same on the second question.
// Checks: the page tells her nothing about it (no notice line: the school's decision); the events are stored with times, counts and lengths
// only (never the pasted text or an answer); the maths teacher and the director see them; the science teacher of the same group,
// the English teacher, the learner, a parent and another school's director do not; one learner cannot write to another's attempt.
const SCHOOL_EMAIL = (local: string) => `${local}@riyadh.school.enara.app`;
const MATHS = SCHOOL_EMAIL('noura.alotaibi');
const SCIENCE = SCHOOL_EMAIL('fahad.alshehri'); // teaches 7A too, but not maths
const ENGLISH = SCHOOL_EMAIL('reem.alharbi'); // teaches only the trial class 7T
const DIRECTOR = SCHOOL_EMAIL('admin');
const STUDENT_EMAIL = SCHOOL_EMAIL('student01');
const STUDENT_ID = 'STU-SA-001';
const TESTER_EMAIL = SCHOOL_EMAIL('tester01'); // another learner (7T)
const PARENT_EMAIL = SCHOOL_EMAIL('parent01'); // student01's father
const PASTED_AR = 'الناتج هو أربعة وعشرون'; // 22 characters; only the length may be stored
const PASTED_EN = 'the answer is twenty-four'; // 25 characters
const STAMP = Date.now() % 100000;

type Session = { token: string; user: Record<string, unknown> };
const sessions = new Map<string, Session>();
async function signIn(email: string): Promise<Session> {
  const known = sessions.get(email);
  if (known) return known;
  const r = await enaraApi.post<{ token: string; user: Record<string, unknown> }>('/api/auth/login', '', { email, password: secrets.enaraPassword });
  // The product tour is not under test: mark it done, or it covers the page.
  await enaraApi.post('/api/auth/tour/complete', r.token, {}).catch(() => undefined);
  const s = { token: r.token, user: { ...r.user, tourPending: false } };
  sessions.set(email, s);
  return s;
}
const token = async (email: string) => (await signIn(email)).token;

async function studentPage(browser: Browser, viewport: { width: number; height: number }, locale: string): Promise<Page> {
  const s = await signIn(STUDENT_EMAIL);
  const context = await browser.newContext({ ignoreHTTPSErrors: true, locale, viewport });
  await context.addInitScript(([t, u]) => {
    localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', 'student'); localStorage.setItem('enara_sa_demo_tour_v1', '{"hidden":true}');
  }, [s.token, JSON.stringify(s.user)] as const);
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('[pageerror exam integrity]', String(e).slice(0, 400)));
  return page;
}

// The page goes to the background (another app or tab) and comes back after `ms`.
async function leavePage(page: Page, ms: number) {
  const setVisibility = (state: 'hidden' | 'visible') => page.evaluate((s) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => s === 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
  // Going to the background sends what is waiting at once (the page may never come back).
  const sent = page.waitForResponse((r) => r.url().endsWith('/api/me/exam-integrity/events') && r.request().method() === 'POST', { timeout: 15_000 });
  await setVisibility('hidden');
  const res = await sent;
  expect(res.status()).toBe(200);
  expect((await res.json()).enabled).toBe(true);
  await page.waitForTimeout(ms);
  await setVisibility('visible');
}
// Another window takes the focus (the page stays visible), for `ms`.
async function blurWindow(page: Page, ms: number) {
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.waitForTimeout(ms);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
}
// A paste into an answer box (the browser's own paste event, with its clipboard text).
async function pasteInto(page: Page, selector: string, text: string) {
  await page.locator(selector).evaluate((el, t) => {
    const dt = new DataTransfer(); dt.setData('text/plain', t);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, text);
}

// The student is told nothing about the recording (no notice line, in either language).
async function noNotice(page: Page) {
  await expect(page.getByTestId('exam-integrity-notice')).toHaveCount(0);
  await expect(page.getByText(/الكاميرا|الميكروفون|عدالة الاختبار|camera|microphone|keep tests fair/i)).toHaveCount(0);
}

// The page's last batch (it carries attempt_closed) is sent right after the submit; the browser is closed only once it landed (a real
// browser keeps a keepalive request going after the page closes, a closed test context does not).
const lastBatch = (page: Page) => page.waitForResponse((r) => r.url().endsWith('/api/me/exam-integrity/events') && (r.request().postData() ?? '').includes('"attempt_closed"'), { timeout: 30_000 });

const evidence = (attemptId: string, email: string) => token(email).then((t) => enaraApi.get(`/api/exam-integrity/attempts/${attemptId}`, t));
// Recording is done once the closing event is stored (the last batch goes after the submit).
async function closedEvidence(attemptId: string) {
  let view: any;
  await expect.poll(async () => { view = await evidence(attemptId, DIRECTOR); return view.events.some((e: any) => e.type === 'attempt_closed'); }, { timeout: 60_000 }).toBe(true);
  return view;
}
const types = (view: any) => view.events.map((e: any) => e.type) as string[];
const nothingStored = (view: any, ...texts: string[]) => {
  const raw = JSON.stringify(view);
  for (const t of texts) expect(raw).not.toContain(t);
  for (const e of view.events) for (const k of Object.keys(e)) expect(['type', 'at', 'seq', 'pageId', 'questionId', 'awayMs', 'textLength', 'answerLength', 'deviceHash', 'ua', 'framed']).toContain(k);
};

test.describe.serial('74 · exam integrity: events from ENARA tests, seen only by the teacher and the director', () => {
  const st: { assignmentAttempt?: string; selfAttempt?: string } = {};

  test('a class assignment, Arabic, phone width: leaving, another window and a paste are recorded; no text kept', async ({ browser }) => {
    test.setTimeout(300_000);
    await maintenance('POST', '/full-seed', { action: 'run-saudi', password: secrets.enaraPassword });
    const teacher = await token(MATHS);
    const title = `اختبار قصير: الضرب (${STAMP})`;
    const created = await enaraApi.post('/api/assessments', teacher, {
      title, subject: 'الرياضيات', curriculumId: 'CUR-SA-MATH', assessmentKind: 'quiz', difficulty: 'Easy', duration: 15, status: 'active', maxAttempts: 1, answerReveal: 'after-submit',
      instructions: 'اختبار قصير لسيناريو الاختبار الآلي.',
      questions: [
        { id: 'q1', type: 'multiple-choice', text: 'كم يساوي ٣ × ٤؟', options: ['12', '7', '34', '9'], correctAnswer: '12', points: 1, explanation: '' },
        { id: 'q2', type: 'short-answer', text: 'اكتب ناتج ٨ × ٣ بالأرقام.', correctAnswer: '24', points: 1, explanation: '' },
      ],
    });
    const assessmentId = (created.assessment ?? created).id as string;
    await enaraApi.post(`/api/assessments/${assessmentId}/publish`, teacher, {});
    await enaraApi.post('/api/assignments', teacher, { classId: 'CLS-SA-7A-MATH', studentIds: [STUDENT_ID], assessmentId, title, dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), maxAttempts: 1, releasePolicy: 'auto' });

    const sp = await studentPage(browser, { width: 390, height: 844 }, 'ar-SA');
    await sp.goto(`${ENARA}/`);
    await sp.getByRole('button', { name: 'Assignments' }).first().click({ timeout: 45_000 });
    // The list row: status and due date in Arabic, in the school's clock (Riyadh), Arabic month names, no English.
    const row = sp.getByRole('button', { name: title }).first();
    await expect(row).toBeVisible({ timeout: 30_000 });
    await expect(row).toContainText('لم يبدأ');
    const rowDue = (await row.innerText()).split('\n').find((l) => l.startsWith('موعد التسليم')) ?? '';
    expect(rowDue).toMatch(/^موعد التسليم \d{1,2} (يناير|فبراير|مارس|أبريل|مايو|يونيو|يوليو|أغسطس|سبتمبر|أكتوبر|نوفمبر|ديسمبر) \d{4}(، | في )\d{1,2}:\d{2} (ص|م)$/);
    expect(await row.innerText()).not.toMatch(/[A-Za-z]/);
    await row.click();
    // Her screen language is Arabic: the assignment page is in Arabic, right to left.
    await expect(sp.getByRole('button', { name: 'كل الواجبات' })).toBeVisible({ timeout: 30_000 });
    const dueLine = sp.getByText(/موعد التسليم .* · سؤالان · درجتان · محاولة واحدة/);
    await expect(dueLine).toBeVisible();
    // The assignment was saved without a time zone (UTC): the page still says the date in the school's clock, in Arabic.
    await expect(dueLine).toContainText('(توقيت الرياض)');
    expect(await dueLine.innerText()).not.toMatch(/[A-Za-z]/);
    await expect(sp.getByText('لم يبدأ', { exact: true })).toBeVisible();
    const started = sp.waitForResponse((r) => /\/api\/me\/assignments\/[^/]+\/attempts$/.test(r.url()) && r.request().method() === 'POST');
    await sp.getByRole('button', { name: 'ابدأ', exact: true }).click();
    const start = await (await started).json();
    expect(start.integrity).toEqual({ enabled: true });
    st.assignmentAttempt = start.attempt.id as string;

    // Recording is on, and the page says nothing about it (the school's decision: no notice line); still inside the phone width.
    await expect(sp.locator('fieldset[data-integrity-q="q2"] textarea')).toBeVisible({ timeout: 30_000 });
    await noNotice(sp);
    expect(await sp.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    // The page's own words in Arabic: the counter, the points, the buttons; none of the English ones.
    const work = sp.getByTestId('assignment-work');
    await expect(work).toHaveAttribute('dir', 'rtl');
    await expect(sp.getByTestId('assignment-progress')).toHaveText('أُجيب عن 0 من 2 · لم يُحفظ بعد');
    await expect(work.getByText('درجة واحدة')).toHaveCount(2);
    await expect(sp.getByRole('button', { name: 'حفظ', exact: true })).toBeVisible();
    await expect(sp.getByRole('button', { name: 'تسليم', exact: true })).toBeVisible();
    await expect(work.getByText(/answered|not saved|^Save$|^Submit$|\bpts?\b/)).toHaveCount(0);
    await shot(sp, 'integrity-74-01-assignment-ar-phone');

    const qs = sp.locator('fieldset');
    await qs.nth(0).getByText('12', { exact: true }).click();
    const box = 'fieldset[data-integrity-q="q2"] textarea';
    await sp.locator(box).click();
    await pasteInto(sp, box, PASTED_AR);
    await sp.locator(box).fill('24');
    await leavePage(sp, 1500);
    await blurWindow(sp, 800);
    await expect(sp.getByTestId('assignment-progress')).toContainText('أُجيب عن 2 من 2');
    await sp.getByRole('button', { name: 'تسليم', exact: true }).first().click();
    const dialog = sp.getByRole('dialog');
    await expect(dialog).toHaveAttribute('dir', 'rtl');
    await expect(dialog.getByRole('heading', { name: 'هل تريد تسليم إجاباتك؟' })).toBeVisible();
    await expect(dialog).toContainText('أُجيب عن 2 من 2 من الأسئلة. لا يمكن تغيير الإجابات بعد التسليم.');
    await expect(dialog.getByRole('button', { name: 'متابعة الحل' })).toBeVisible();
    await shot(sp, 'integrity-74-01b-assignment-ar-confirm');
    const closed = lastBatch(sp);
    await dialog.getByRole('button', { name: 'تسليم', exact: true }).click();
    expect((await closed).status()).toBe(200);
    await expect(sp.getByRole('dialog')).toHaveCount(0, { timeout: 30_000 });
    // The result, in Arabic.
    await expect(sp.getByRole('heading', { name: 'تسليمك' })).toBeVisible({ timeout: 30_000 });
    await expect(sp.getByText('2 من 2 درجة')).toBeVisible({ timeout: 60_000 });
    await expect(sp.getByText('إجابتك:').first()).toBeVisible();
    await shot(sp, 'integrity-74-01c-assignment-ar-result');
    await sp.context().close();

    const view = await closedEvidence(st.assignmentAttempt);
    expect(view.attempt).toMatchObject({ id: st.assignmentAttempt, studentId: STUDENT_ID, classId: 'CLS-SA-7A-MATH', status: 'submitted' });
    const t = types(view);
    for (const want of ['attempt_opened', 'question_opened', 'question_answered', 'paste', 'page_hidden', 'page_visible', 'window_blur', 'window_focus', 'attempt_closed']) expect(t).toContain(want);
    expect(t[0]).toBe('attempt_opened');
    expect(t[t.length - 1]).toBe('attempt_closed');
    const paste = view.events.find((e: any) => e.type === 'paste');
    expect(paste).toMatchObject({ questionId: 'q2', textLength: PASTED_AR.length });
    expect(view.events.find((e: any) => e.type === 'page_visible').awayMs).toBeGreaterThanOrEqual(1400);
    expect(view.events.find((e: any) => e.type === 'question_answered' && e.questionId === 'q2').answerLength).toBe(2);
    expect(view.events.find((e: any) => e.type === 'question_answered' && e.questionId === 'q1').answerLength ?? null).toBeNull();
    expect(new Set(view.events.map((e: any) => e.deviceHash)).size).toBe(1);
    nothingStored(view, PASTED_AR);
    const s = view.summary;
    expect(s).toMatchObject({ leaves: 2, hiddenLeaves: 1, blurLeaves: 1, pastes: 1, pasteChars: PASTED_AR.length, pages: 1, devices: 1 });
    expect(s.awayMs).toBeGreaterThanOrEqual(2100);
    const q2 = s.questions.find((q: any) => q.questionId === 'q2');
    expect(q2).toMatchObject({ pastes: 1, pasteChars: PASTED_AR.length, answerLength: 2, leaves: 2 });
    expect(q2.firstOpenedAt).toBeTruthy();
    expect(s.questions.find((q: any) => q.questionId === 'q1').firstAnsweredAt).toBeTruthy();
  });

  test('a self-paced test, English, desktop: one question per screen, the same evidence', async ({ browser }) => {
    test.setTimeout(240_000);
    // Self-paced tests are set by the school (teachers give tests through assignments): the director, on the maths curriculum.
    const title = `E2E integrity self-paced ${STAMP}`;
    const created = await enaraApi.post('/api/assessments', await token(DIRECTOR), {
      title, subject: 'Maths', curriculumId: 'CUR-SA-MATH', studentId: STUDENT_ID, assessmentKind: 'quiz', difficulty: 'Easy', duration: 15, status: 'active', lifecycle: 'published',
      maxAttempts: 1, answerReveal: 'after-submit', dueDate: new Date(Date.now() + 3 * 3_600_000).toISOString(), instructions: 'Fake e2e items.',
      questions: [
        { id: 'q1', type: 'multiple-choice', text: 'What is 3 × 4?', options: ['12', '7', '34', '9'], correctAnswer: '12', points: 1, explanation: '' },
        { id: 'q2', type: 'short-answer', text: 'Write 8 × 3 in digits.', correctAnswer: '24', points: 1, explanation: '' },
      ],
    });
    expect((created.assessment ?? created).id).toBeTruthy();
    const student = await token(STUDENT_EMAIL);
    await enaraApi.put('/api/me/ui-language', student, { language: 'en' });
    try {
      const sp = await studentPage(browser, { width: 1366, height: 900 }, 'en-US');
      await sp.goto(`${ENARA}/`);
      const item = sp.getByText(title, { exact: true }).first().locator('xpath=ancestor::*[.//button][1]');
      await item.getByRole('button', { name: /^Start( assessment)?$/ }).click({ timeout: 45_000 });
      const started = sp.waitForResponse((r) => /\/api\/me\/assessments\/[^/]+\/attempts$/.test(r.url()) && r.request().method() === 'POST');
      await sp.getByRole('button', { name: /Start Assessment/ }).click();
      const start = await (await started).json();
      expect(start.integrity).toEqual({ enabled: true });
      st.selfAttempt = start.attempt.id as string;

      await expect(sp.locator('[data-integrity-q="q1"] button', { hasText: '12' })).toBeVisible({ timeout: 30_000 });
      await noNotice(sp);
      await expect(sp.getByText('Question 1 of 2')).toBeVisible(); // English screens keep their words
      await expect(sp.getByText(/AI Proctored|being monitored/)).toHaveCount(0);
      await shot(sp, 'integrity-74-02-self-paced-en');
      await sp.locator('[data-integrity-q="q1"] button', { hasText: '12' }).click();
      await sp.locator('button:has(svg.lucide-chevron-right)').click();
      const box = '[data-integrity-q="q2"] textarea';
      await expect(sp.locator(box)).toBeVisible();
      await pasteInto(sp, box, PASTED_EN);
      await sp.locator(box).fill('24');
      await blurWindow(sp, 700);
      await leavePage(sp, 1200);
      const closed = lastBatch(sp);
      await sp.getByRole('button', { name: /Submit/ }).click();
      expect((await closed).status()).toBe(200);
      await expect(sp.getByText('Assessment Completed!')).toBeVisible({ timeout: 60_000 });
      await expect(sp.getByText('YOUR SCORE')).toBeVisible(); // English screens keep their words
      await sp.context().close();
    } finally {
      await enaraApi.put('/api/me/ui-language', student, { language: 'ar' });
    }

    const view = await closedEvidence(st.selfAttempt!);
    expect(view.attempt).toMatchObject({ id: st.selfAttempt, studentId: STUDENT_ID, assignmentId: null, classId: null, status: 'submitted' });
    const opened = view.events.filter((e: any) => e.type === 'question_opened').map((e: any) => e.questionId);
    expect(opened.slice(0, 2)).toEqual(['q1', 'q2']);
    expect(view.events.find((e: any) => e.type === 'paste')).toMatchObject({ questionId: 'q2', textLength: PASTED_EN.length });
    expect(view.events.find((e: any) => e.type === 'window_focus')).toMatchObject({ questionId: 'q2' });
    expect(view.events.find((e: any) => e.type === 'window_focus').awayMs).toBeGreaterThanOrEqual(600);
    nothingStored(view, PASTED_EN);
    expect(view.summary).toMatchObject({ leaves: 2, hiddenLeaves: 1, blurLeaves: 1, pastes: 1, pasteChars: PASTED_EN.length });
    const q1 = view.summary.questions.find((q: any) => q.questionId === 'q1');
    expect(q1.viewToAnswerMs).toBeGreaterThanOrEqual(0);
    expect(view.summary.questions.find((q: any) => q.questionId === 'q2')).toMatchObject({ leaves: 2, pastes: 1, answerLength: 2 });
  });

  test('a self-paced test, Arabic, phone width: the start screen, the question screens and the result are in Arabic, right to left', async ({ browser }) => {
    test.setTimeout(240_000);
    const title = `اختبار ذاتي: الضرب (${STAMP})`;
    await enaraApi.post('/api/assessments', await token(DIRECTOR), {
      title, subject: 'الرياضيات', curriculumId: 'CUR-SA-MATH', studentId: STUDENT_ID, assessmentKind: 'quiz', difficulty: 'Easy', duration: 15, status: 'active', lifecycle: 'published',
      maxAttempts: 1, answerReveal: 'after-submit', dueDate: new Date(Date.now() + 3 * 3_600_000).toISOString(), instructions: 'أسئلة تجريبية للاختبار الآلي.',
      questions: [
        { id: 'q1', type: 'multiple-choice', text: 'كم يساوي ٣ × ٤؟', options: ['12', '7', '34', '9'], correctAnswer: '12', points: 1, explanation: '' },
        { id: 'q2', type: 'short-answer', text: 'اكتب ناتج ٨ × ٣ بالأرقام.', correctAnswer: '24', points: 1, explanation: '' },
      ],
    });
    const sp = await studentPage(browser, { width: 390, height: 844 }, 'ar-SA');
    await sp.goto(`${ENARA}/`);
    const item = sp.getByText(title, { exact: true }).first().locator('xpath=ancestor::*[.//button][1]');
    await item.getByRole('button').first().click({ timeout: 45_000 });
    // The start screen.
    const startBtn = sp.getByRole('button', { name: /ابدأ الاختبار/ });
    await expect(startBtn).toBeVisible({ timeout: 30_000 });
    await expect(sp.getByText('15 دقيقة', { exact: true })).toBeVisible();
    await expect(sp.getByText('سؤالان', { exact: true })).toBeVisible();
    await expect(sp.getByText('التعليمات')).toBeVisible();
    await expect(sp.getByRole('button', { name: 'إلغاء والرجوع' })).toBeVisible();
    await expect(sp.locator('[dir="rtl"]').filter({ has: startBtn })).not.toHaveCount(0);
    await shot(sp, 'integrity-74-03-self-paced-ar-start');
    const started = sp.waitForResponse((r) => /\/api\/me\/assessments\/[^/]+\/attempts$/.test(r.url()) && r.request().method() === 'POST');
    await startBtn.click();
    expect((await (await started).json()).integrity).toEqual({ enabled: true });
    // The question screens: Arabic labels, no notice and no "proctored" box.
    await expect(sp.getByText('السؤال 1 من 2')).toBeVisible({ timeout: 30_000 });
    await expect(sp.getByText('اختيار من متعدد')).toBeVisible();
    await expect(sp.getByRole('button', { name: 'الخروج من الاختبار' })).toBeVisible();
    await noNotice(sp);
    await expect(sp.getByText(/Proctored|monitored|Question \d of|Complete$/)).toHaveCount(0);
    expect(await sp.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await shot(sp, 'integrity-74-04-self-paced-ar-question');
    await sp.locator('[data-integrity-q="q1"] button', { hasText: '12' }).click();
    await sp.locator('button:has(svg.lucide-chevron-right)').click();
    await expect(sp.getByText('السؤال 2 من 2')).toBeVisible();
    await sp.getByPlaceholder('اكتب إجابتك هنا...').fill('24');
    const closed = lastBatch(sp);
    await sp.getByRole('button', { name: 'تسليم', exact: true }).click();
    expect((await closed).status()).toBe(200);
    // The result.
    await expect(sp.getByRole('heading', { name: 'اكتمل الاختبار!' })).toBeVisible({ timeout: 60_000 });
    await expect(sp.getByText('درجتك')).toBeVisible();
    await expect(sp.getByText(/^\d من 2 صحيحة$/)).toBeVisible(); // the count itself is the grader's business, not this scenario's
    await expect(sp.getByRole('button', { name: 'عرض الملاحظات المفصّلة' })).toBeVisible();
    await shot(sp, 'integrity-74-05-self-paced-ar-result');
    await sp.getByRole('button', { name: 'عرض الملاحظات المفصّلة' }).click();
    await expect(sp.getByText(/^(صحيحة|خاطئة)$/)).toHaveCount(2);
    await expect(sp.getByRole('button', { name: 'إنهاء والعودة إلى الصفحة الرئيسية' })).toBeVisible();
    await sp.context().close();
  });

  test('who sees it: the maths teacher and the director; not the other teachers, the learner, a parent or another school', async () => {
    const a = st.assignmentAttempt!; const s = st.selfAttempt!;
    expect(a && s).toBeTruthy();
    for (const id of [a, s]) {
      expect((await evidence(id, MATHS)).attempt.id).toBe(id);
      expect((await evidence(id, DIRECTOR)).attempt.id).toBe(id);
      await expect(evidence(id, SCIENCE)).rejects.toThrow(/-> 404/);
      await expect(evidence(id, ENGLISH)).rejects.toThrow(/-> 404/);
      await expect(evidence(id, STUDENT_EMAIL)).rejects.toThrow(/-> 403/);
      await expect(evidence(id, PARENT_EMAIL)).rejects.toThrow(/-> 403/);
      await expect(enaraApi.get(`/api/exam-integrity/attempts/${id}`, await login('admin.a'))).rejects.toThrow(/-> 404/);
    }
    expect(await enaraApi.get('/api/exam-integrity/status', await token(DIRECTOR))).toMatchObject({ enabled: true, scope: 'school' });
    const mine = await enaraApi.get('/api/exam-integrity/status', await token(MATHS));
    expect(mine).toMatchObject({ enabled: true, scope: 'classes' });
    expect(mine.classes).toBeGreaterThan(0);
    await expect(enaraApi.get('/api/exam-integrity/status', await token(STUDENT_EMAIL))).rejects.toThrow(/-> 403/);
    await expect(enaraApi.get('/api/exam-integrity/status', await token(PARENT_EMAIL))).rejects.toThrow(/-> 403/);
    // Another school (recording off there): nothing to see.
    await expect(enaraApi.get('/api/exam-integrity/status', await login('admin.a'))).rejects.toThrow(/-> 404/);
    // Another learner cannot write to her attempt; a bad batch is refused in plain words.
    const batch = { attemptId: a, device: 'e2e-device-0001', pageId: 'e2e-page-0001', sentAt: Date.now(), events: [{ type: 'paste', at: Date.now(), seq: 0, textLength: 5 }] };
    await expect(enaraApi.post('/api/me/exam-integrity/events', await token(TESTER_EMAIL), batch)).rejects.toThrow(/-> 404/);
    await expect(enaraApi.post('/api/me/exam-integrity/events', await token(STUDENT_EMAIL), { ...batch, events: [{ type: 'screenshot', at: Date.now(), seq: 0 }] })).rejects.toThrow(/-> 400/);
    await expect(enaraApi.post('/api/me/exam-integrity/events', await token(MATHS), batch)).rejects.toThrow(/-> 403/);
  });
});
