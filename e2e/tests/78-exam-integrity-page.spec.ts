import { test, expect, type Browser, type Page } from '@playwright/test';
import { enaraApi, maintenance } from '../lib/enara';
import { ENARA, secrets } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 78: exam integrity, step 3 (docs/lms/ANTI_CHEAT.md "The exam integrity page"). In the Saudi demo school (recording on),
// a learner of 7A takes a maths quiz in the app, leaves the page three times and pastes into her written answer: the rules raise
// tab_leave and paste. Then:
//   the maths teacher opens "سلامة الاختبارات" from the menu (Arabic, right to left): her classes only; filters by the test; opens
//     the paste flag (reason, evidence, the question by number) and marks it "طبيعي"; the list follows; the page also works in
//     English;
//   the director opens it at phone width: the whole school; marks the other flag "يحتاج متابعة"; no sideways scrolling;
//   the science teacher of the same class sees neither flag; the learner and a parent are refused, and the learner's app has no link.
const D = 'riyadh.school.enara.app';
const MATHS = `noura.alotaibi@${D}`;
const DIRECTOR = `admin@${D}`;
const SCIENCE = `fahad.alshehri@${D}`;
const STUDENT_EMAIL = `student02@${D}`;
const PARENT_EMAIL = `parent01@${D}`;
const STUDENT_ID = 'STU-SA-002';
const CLASS = 'CLS-SA-7A-MATH';
const STAMP = Date.now() % 100000;
const TITLE = `اختبار سلامة الصفحة (${STAMP})`;
const PASTED = 'الناتج أربعة وعشرون بلا شك'; // 26 characters
const PAGE_LINK = 'Exam integrity · سلامة الاختبارات';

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
  const context = await browser.newContext({ ignoreHTTPSErrors: true, locale, viewport });
  await context.addInitScript(([t, u, r]) => {
    localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', r); localStorage.setItem('enara_sa_demo_tour_v1', '{"hidden":true}');
  }, [s.token, JSON.stringify(s.user), role] as const);
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('[pageerror exam integrity page]', String(e).slice(0, 400)));
  await page.goto(`${ENARA}/`);
  return page;
}

async function leavePage(page: Page, ms: number) {
  const setVisibility = (state: 'hidden' | 'visible') => page.evaluate((s) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => s === 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
  await setVisibility('hidden');
  await page.waitForTimeout(ms);
  await setVisibility('visible');
}

const noSidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.describe.serial('78 · exam integrity page: the teacher and the director review flags; nobody else sees them', () => {
  const st: { assessmentId?: string; attemptId?: string; studentName?: string; teacherName?: string } = {};

  test('setup: a learner of 7A leaves the page and pastes in a maths quiz; the rules raise tab_leave and paste', async ({ browser }) => {
    test.setTimeout(300_000);
    await maintenance('POST', '/full-seed', { action: 'run-saudi', password: secrets.enaraPassword });
    const teacher = await token(MATHS);
    const created = await enaraApi.post('/api/assessments', teacher, {
      title: TITLE, subject: 'الرياضيات', curriculumId: 'CUR-SA-MATH', assessmentKind: 'quiz', difficulty: 'Easy', duration: 15, status: 'active', maxAttempts: 1, answerReveal: 'after-submit',
      instructions: 'اختبار قصير لسيناريو الاختبار الآلي.',
      questions: [
        { id: 'q1', type: 'multiple-choice', text: 'كم يساوي ٣ × ٤؟', options: ['12', '7', '34', '9'], correctAnswer: '12', points: 1, explanation: '' },
        { id: 'q2', type: 'short-answer', text: 'اكتب ناتج ٨ × ٣ بالأرقام.', correctAnswer: '24', points: 1, explanation: '' },
      ],
    });
    st.assessmentId = (created.assessment ?? created).id as string;
    await enaraApi.post(`/api/assessments/${st.assessmentId}/publish`, teacher, {});
    await enaraApi.post('/api/assignments', teacher, { classId: CLASS, studentIds: [STUDENT_ID], assessmentId: st.assessmentId, title: TITLE, dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), maxAttempts: 1, releasePolicy: 'auto' });

    const sp = await appPage(browser, STUDENT_EMAIL, 'student', { width: 390, height: 844 });
    await sp.getByRole('button', { name: 'Assignments' }).first().click({ timeout: 45_000 });
    await sp.getByRole('button', { name: TITLE }).first().click({ timeout: 30_000 });
    const startedP = sp.waitForResponse((r) => /\/api\/me\/assignments\/[^/]+\/attempts$/.test(r.url()) && r.request().method() === 'POST');
    await sp.getByRole('button', { name: 'ابدأ', exact: true }).click();
    st.attemptId = (await (await startedP).json()).attempt.id as string;
    await expect(sp.locator('fieldset[data-integrity-q="q2"] textarea')).toBeVisible({ timeout: 30_000 });
    await sp.locator('fieldset[data-integrity-q="q1"]').getByText('12', { exact: true }).click();
    const box = sp.locator('fieldset[data-integrity-q="q2"] textarea');
    await box.click();
    await box.evaluate((el, t) => { const dt = new DataTransfer(); dt.setData('text/plain', t); el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }, PASTED);
    await box.fill('24');
    for (let i = 0; i < 3; i++) await leavePage(sp, 2500);
    await sp.getByRole('button', { name: 'تسليم', exact: true }).first().click();
    const closed = sp.waitForResponse((r) => r.url().endsWith('/api/me/exam-integrity/events') && (r.request().postData() ?? '').includes('"attempt_closed"'), { timeout: 30_000 });
    await sp.getByRole('dialog').getByRole('button', { name: 'تسليم', exact: true }).click();
    expect((await closed).status()).toBe(200);
    await expect(sp.getByRole('heading', { name: 'تسليمك' })).toBeVisible({ timeout: 60_000 });
    // The learner's app has no link to the page.
    await expect(sp.getByText(/سلامة الاختبارات|Exam integrity/)).toHaveCount(0);
    await sp.context().close();

    let list: any;
    await expect.poll(async () => {
      list = await enaraApi.get(`/api/exam-integrity/flags?assessmentId=${encodeURIComponent(st.assessmentId!)}`, teacher);
      return (list.flags as any[]).map((f) => f.type).sort().join(',');
    }, { timeout: 90_000 }).toBe('paste,tab_leave');
    expect(list.scope).toBe('classes');
    st.studentName = list.flags[0].studentName as string;
    expect(st.studentName).toMatch(/[ء-ي]/);
    expect(list.flags.every((f: any) => f.attemptId === st.attemptId && f.classId === CLASS && f.status === 'new')).toBe(true);
    st.teacherName = String((await signIn(MATHS)).user.name ?? '');
  });

  test('the maths teacher: from the menu, Arabic and right to left; filters by the test; opens the paste flag and marks it "طبيعي"', async ({ browser }) => {
    test.setTimeout(180_000);
    const page = await appPage(browser, MATHS, 'admin', { width: 1366, height: 900 });
    await page.getByRole('button', { name: PAGE_LINK }).first().click({ timeout: 45_000 });
    const root = page.getByTestId('integrity-page');
    await expect(root).toBeVisible({ timeout: 30_000 });
    await expect(root).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { name: 'سلامة الاختبارات' })).toBeVisible();
    await expect(page.getByTestId('integrity-scope')).toHaveText('فصولك');
    await expect(page.getByText('التنبيهات أدلّةٌ تنظر فيها، وليست حكمًا؛ فالنظام لا يعاقب أحدًا. ولا يراها الطلاب ولا أولياء الأمور.')).toBeVisible();

    await page.getByTestId('integrity-filter-test').selectOption(st.assessmentId!);
    const rows = page.getByTestId('integrity-flag');
    await expect(rows).toHaveCount(2, { timeout: 30_000 });
    for (const row of await rows.all()) {
      await expect(row).toContainText(st.studentName!);
      await expect(row).toContainText(TITLE);
      await expect(row.getByTestId('integrity-flag-status')).toHaveText('جديد');
    }
    const paste = page.locator('[data-testid="integrity-flag"][data-type="paste"]');
    await expect(paste).toContainText('لصق نص');
    await expect(paste).toContainText('خفيف');
    await expect(paste).toContainText(`لصق نصًّا في إجابةٍ مكتوبة واحدة (عدد الأحرف الملصقة ${PASTED.length}).`);
    await expect(page.locator('[data-testid="integrity-flag"][data-type="tab_leave"]')).toContainText('الخروج من صفحة الاختبار');
    await shot(page, 'integrity-78-01-teacher-list-ar');

    await paste.click();
    const detail = page.getByTestId('integrity-detail');
    await expect(detail).toBeVisible();
    await expect(page.getByTestId('integrity-reason')).toHaveText(`لصق نصًّا في إجابةٍ مكتوبة واحدة (عدد الأحرف الملصقة ${PASTED.length}).`);
    await expect(page.getByTestId('integrity-reviewed')).toHaveText('لم يُنظر فيه بعد.');
    // The evidence: the question by its number (never the pasted text), and what the page recorded.
    const facts = page.getByTestId('integrity-rule-facts');
    await expect(facts).toContainText('السؤال 2');
    await expect(facts).toContainText(`عدد الأحرف الملصقة: ${PASTED.length}`);
    await expect(page.getByTestId('integrity-facts')).toContainText('مرات الابتعاد عن الصفحة');
    await expect(page.getByTestId('integrity-periods').locator('li')).toHaveCount(3);
    await expect(detail).not.toContainText(PASTED);
    await expect(page.getByTestId('integrity-other-flag')).toHaveCount(1);
    await expect(page.getByTestId('integrity-other-flag')).toContainText('الخروج من صفحة الاختبار');

    const reviewed = page.waitForResponse((r) => /\/api\/exam-integrity\/flags\/[^/]+\/review$/.test(r.url()));
    await page.getByLabel('ملاحظة (اختيارية)').fill('كتبت الإجابة في ملف قبل الاختبار.');
    await page.getByTestId('integrity-normal').click();
    expect((await reviewed).status()).toBe(200);
    await expect(page.getByTestId('integrity-detail-status')).toHaveText('طبيعي');
    await expect(page.getByTestId('integrity-normal')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('integrity-reviewed')).toContainText(`طبيعي، بقرار ${st.teacherName}`);
    await expect(page.getByTestId('integrity-reviewed')).toContainText('كتبت الإجابة في ملف قبل الاختبار.');
    await shot(page, 'integrity-78-02-teacher-detail-ar');

    // Back to the list: the flag says "طبيعي"; "جديد" no longer lists it.
    await page.getByRole('button', { name: 'كل التنبيهات' }).click();
    await page.getByTestId('integrity-filter-test').selectOption(st.assessmentId!);
    await expect(page.locator('[data-testid="integrity-flag"][data-type="paste"] [data-testid="integrity-flag-status"]')).toHaveText('طبيعي', { timeout: 30_000 });
    await page.getByTestId('integrity-status-new').click();
    await expect(page.getByTestId('integrity-flag')).toHaveCount(1);
    await expect(page.locator('[data-testid="integrity-flag"][data-type="tab_leave"]')).toBeVisible();

    // The same page in English, left to right.
    await page.getByTestId('integrity-lang').click();
    await expect(page.getByTestId('integrity-page')).toHaveAttribute('dir', 'ltr');
    await expect(page.getByRole('heading', { name: 'Exam integrity' })).toBeVisible();
    await expect(page.getByTestId('integrity-scope')).toHaveText('Your classes');
    await page.getByTestId('integrity-status-normal').click();
    await expect(page.locator('[data-testid="integrity-flag"][data-type="paste"]')).toContainText('Pasted text into 1 written answer (26 characters pasted).');
    await page.locator('[data-testid="integrity-flag"][data-type="paste"]').click();
    await expect(page.getByTestId('integrity-normal')).toHaveText('Normal');
    await expect(page.getByTestId('integrity-followup')).toHaveText('Needs follow-up');
    await expect(page.getByTestId('integrity-rule-facts')).toContainText('Question 2');
    await shot(page, 'integrity-78-03-teacher-detail-en');
    await page.getByTestId('integrity-lang').click(); // back to Arabic for the next visits in this browser
    await page.context().close();
  });

  test('the director at phone width: the whole school; marks the other flag "يحتاج متابعة"; no sideways scrolling', async ({ browser }) => {
    test.setTimeout(180_000);
    const page = await appPage(browser, DIRECTOR, 'admin', { width: 390, height: 844 });
    await page.getByRole('button', { name: 'Menu' }).click({ timeout: 45_000 });
    await page.getByRole('button', { name: PAGE_LINK }).first().click();
    await expect(page.getByTestId('integrity-page')).toHaveAttribute('dir', 'rtl', { timeout: 30_000 });
    await expect(page.getByTestId('integrity-scope')).toHaveText('المدرسة كلها');
    await page.getByTestId('integrity-filter-test').selectOption(st.assessmentId!);
    await expect(page.getByTestId('integrity-flag')).toHaveCount(2, { timeout: 30_000 });
    expect(await noSidewaysScroll(page)).toBeLessThanOrEqual(1);
    await shot(page, 'integrity-78-04-director-list-phone');

    await page.locator('[data-testid="integrity-flag"][data-type="tab_leave"]').click();
    await expect(page.getByTestId('integrity-reason')).toContainText('ابتعد عن صفحة الاختبار');
    await expect(page.getByTestId('integrity-facts')).toBeVisible();
    await page.getByTestId('integrity-followup').click();
    await expect(page.getByTestId('integrity-detail-status')).toHaveText('يحتاج متابعة');
    expect(await noSidewaysScroll(page)).toBeLessThanOrEqual(1);
    await shot(page, 'integrity-78-05-director-detail-phone');
    await page.context().close();

    const director = await token(DIRECTOR);
    const after = await enaraApi.get(`/api/exam-integrity/flags?assessmentId=${encodeURIComponent(st.assessmentId!)}`, director);
    expect(Object.fromEntries((after.flags as any[]).map((f) => [f.type, f.status]))).toEqual({ paste: 'normal', tab_leave: 'needs_followup' });
    expect(after.scope).toBe('school');
  });

  test('who else: the science teacher of the same class sees neither flag and cannot review them; the learner and a parent are refused', async () => {
    const science = await token(SCIENCE);
    const theirs = await enaraApi.get(`/api/exam-integrity/flags?assessmentId=${encodeURIComponent(st.assessmentId!)}`, science);
    expect(theirs.flags).toEqual([]);
    const any = (await enaraApi.get(`/api/exam-integrity/flags?assessmentId=${encodeURIComponent(st.assessmentId!)}`, await token(DIRECTOR))).flags[0];
    await expect(enaraApi.post(`/api/exam-integrity/flags/${any.id}/review`, science, { status: 'normal' })).rejects.toThrow(/-> 404/);
    for (const who of [STUDENT_EMAIL, PARENT_EMAIL]) {
      await expect(enaraApi.get('/api/exam-integrity/flags', await token(who))).rejects.toThrow(/-> 403/);
      await expect(enaraApi.get('/api/exam-integrity/status', await token(who))).rejects.toThrow(/-> 403/);
      await expect(enaraApi.post(`/api/exam-integrity/flags/${any.id}/review`, await token(who), { status: 'normal' })).rejects.toThrow(/-> 403/);
    }
  });
});
