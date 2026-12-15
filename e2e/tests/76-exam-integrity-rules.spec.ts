import { test, expect, type Page } from '@playwright/test';
import { enaraApi, maintenance } from '../lib/enara';
import { ENARA, secrets } from '../lib/env';
import { shot } from '../lib/state';
import { SA_MATHS, TYPED, assignQuiz, failQuizzes, freshObjective, typeRightAnswers } from '../lib/integrity';

// Scenario 76: exam integrity, steps 2 and 2b (docs/lms/ANTI_CHEAT.md): the rule-based flags. In the Saudi demo school (recording
// on), a learner of 7A fails five short maths quizzes on one objective (her level on it is then weak), then takes a sixth in the app
// with ten typed answers on that objective and gets everything right; on the way she leaves the page three times and pastes into a
// written answer. When the grade is final the rules raise, for the teacher and the director only:
//   unexpected_correct (10 of 10 typed answers right where about 1 was expected from her level): a medium flag;
//   score_jump (100% after five 0%), tab_leave (3 leaves) and paste: context only (signal_only), shown with the flag, never alone.
// Each has its reason in Arabic and English and its evidence; the grade is unchanged and the learner sees nothing of it.
// Step 8: two typed questions on the objective from a test she never took go to her review queue as practice ("تدريب"); she
// answers both wrong in "Quick review" (Arabic, her screen language, at phone width) and the flag says "both wrong" (evidence only
// at this level).
// (speed needs five classmates' timings, and the review level 30 questions: covered by the backend tests.)
const D = 'riyadh.school.enara.app';
const MATHS = `noura.alotaibi@${D}`;
const DIRECTOR = `admin@${D}`;
const SCIENCE = `fahad.alshehri@${D}`;
const STUDENT_EMAIL = `student01@${D}`;
const PARENT_EMAIL = `parent01@${D}`;
const STUDENT_ID = 'STU-SA-001';
const CLASS = 'CLS-SA-7A-MATH';
const STAMP = Date.now() % 100000;
const PASTED = 'الناتج أربعة وعشرون بلا شك'; // 26 characters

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

// Step 8: typed questions on the objective in a test she never took; two of them become the confirmation questions.
const CONFIRM_QS = [
  { id: 'c1', type: 'short-answer', text: 'اكتب ناتج 13 × 3 بالأرقام.', correctAnswer: '39' },
  { id: 'c2', type: 'short-answer', text: 'اكتب ناتج 14 × 2 بالأرقام.', correctAnswer: '28' },
  { id: 'c3', type: 'short-answer', text: 'اكتب ناتج 15 × 4 بالأرقام.', correctAnswer: '60' },
];

test.describe.serial('76 · exam integrity: rule-based flags (unexpected_correct, with context) for the teacher and the director', () => {
  const st: { attemptId?: string; assignmentId?: string } = {};

  test('five failed quizzes, then 10 of 10 typed answers right with leaves and a paste: one flag, three context signals; the grade is unchanged', async ({ browser }) => {
    test.setTimeout(480_000);
    await maintenance('POST', '/full-seed', { action: 'run-saudi', password: secrets.enaraPassword });
    const objectiveId = await freshObjective(await token(DIRECTOR), `E2E-EI-${STAMP}`, 'ضرب الأعداد (سيناريو آلي)');
    const student = await token(STUDENT_EMAIL);
    await failQuizzes(await token(MATHS), student, { classId: CLASS, studentId: STUDENT_ID, objectiveId, stamp: STAMP });
    // A published practice test on the objective that she is never given: the source of the confirmation questions (step 8).
    const practice = await enaraApi.post<any>('/api/assessments', await token(MATHS), {
      title: `تمرين إضافي على الضرب (${STAMP})`, ...SA_MATHS, assessmentKind: 'quiz', difficulty: 'Easy', duration: 10, status: 'active', maxAttempts: 1, answerReveal: 'after-submit',
      instructions: 'أسئلة إضافية لسيناريو الاختبار الآلي.', questions: CONFIRM_QS.map((q) => ({ points: 1, explanation: '', objectiveIds: [objectiveId], difficulty: 2, ...q })),
    });
    await enaraApi.post(`/api/assessments/${(practice.assessment ?? practice).id}/publish`, await token(MATHS), {});

    // The sixth, in the app: ten typed answers on the objective, and an easy multiple-choice question.
    const title = `اختبار الوحدة: الضرب (${STAMP})`;
    st.assignmentId = (await assignQuiz(await token(MATHS), {
      title, classId: CLASS, studentId: STUDENT_ID, objectiveId,
      questions: [...TYPED, { id: 'q11', type: 'multiple-choice', text: 'كم يساوي ٢ × ٥؟', options: ['10', '7', '25', '3'], correctAnswer: '10', difficulty: 1 }],
    })).assignmentId;
    const s = await signIn(STUDENT_EMAIL);
    const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'ar-SA', viewport: { width: 390, height: 844 } });
    await context.addInitScript(([t, u]) => { localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', 'student'); localStorage.setItem('enara_sa_demo_tour_v1', '{"hidden":true}'); }, [s.token, JSON.stringify(s.user)] as const);
    const sp = await context.newPage();
    sp.on('pageerror', (e) => console.log('[pageerror exam integrity rules]', String(e).slice(0, 400)));
    await sp.goto(`${ENARA}/`);
    await sp.getByRole('button', { name: 'Assignments' }).first().click({ timeout: 45_000 });
    await sp.getByRole('button', { name: title }).first().click({ timeout: 30_000 });
    const startedP = sp.waitForResponse((r) => /\/api\/me\/assignments\/[^/]+\/attempts$/.test(r.url()) && r.request().method() === 'POST');
    await sp.getByRole('button', { name: 'ابدأ', exact: true }).click(); // her screen language is Arabic
    st.attemptId = (await (await startedP).json()).attempt.id as string;
    await expect(sp.locator('fieldset[data-integrity-q="q11"]')).toBeVisible({ timeout: 30_000 });
    await expect(sp.getByTestId('exam-integrity-notice')).toHaveCount(0);
    expect(await sp.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const box = sp.locator('fieldset[data-integrity-q="q2"] textarea');
    await box.click();
    await box.evaluate((el, t) => { const dt = new DataTransfer(); dt.setData('text/plain', t); el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }, PASTED);
    await typeRightAnswers(sp);
    for (let i = 0; i < 3; i++) await leavePage(sp, 2500);
    await sp.locator('fieldset[data-integrity-q="q11"]').getByText('10', { exact: true }).click();
    await sp.getByRole('button', { name: 'تسليم', exact: true }).first().click();
    const closed = sp.waitForResponse((r) => r.url().endsWith('/api/me/exam-integrity/events') && (r.request().postData() ?? '').includes('"attempt_closed"'), { timeout: 30_000 });
    await sp.getByRole('dialog').getByRole('button', { name: 'تسليم', exact: true }).click();
    expect((await closed).status()).toBe(200);
    await expect(sp.getByRole('dialog')).toHaveCount(0, { timeout: 30_000 });

    // The grade is the grade: 100%, released as usual.
    let result: any;
    await expect.poll(async () => { result = await enaraApi.get(`/api/me/assignments/${st.assignmentId}/attempts/${st.attemptId}/result`, student); return result.released; }, { timeout: 90_000 }).toBe(true);
    expect(result.score).toBe(100);
    // The learner sees nothing about flags, on the page or in her result.
    for (const word of ['unexpected_correct', 'score_jump', 'tab_leave', 'integrity']) expect(JSON.stringify(result).toLowerCase()).not.toContain(word);
    // Her result on the page, in Arabic, with the grade as given and nothing else.
    await expect(sp.getByRole('heading', { name: 'تسليمك' })).toBeVisible({ timeout: 60_000 });
    await expect(sp.getByText('11 من 11 درجة')).toBeVisible({ timeout: 60_000 });
    await expect(sp.getByText(/unexpected_correct|score_jump|tab_leave|غش|cheat|نزاهة|سلامة الاختبار|integrity|غير متوقع/i)).toHaveCount(0);
    await shot(sp, 'integrity-76-01-learner-result');
    await context.close();

    // The flag and its context, as the maths teacher.
    let view: any;
    await expect.poll(async () => {
      view = await enaraApi.get(`/api/exam-integrity/attempts/${st.attemptId}`, await token(MATHS));
      return `${(view.flags as any[]).map((f) => f.type).sort().join(',')} | ${(view.context as any[]).map((f) => f.type).sort().join(',')}`;
    }, { timeout: 90_000 }).toBe('unexpected_correct | paste,score_jump,tab_leave');
    const uc = view.flags[0];
    expect(uc).toMatchObject({ source: 'rules', route: 'flag_teacher', strength: 'medium', status: 'new', detectorVersion: 'rules-v2' });
    expect(uc.evidence).toMatchObject({ level: 'flag', items: 10, right: 10, model: 'unexpected-correct-v1', confirm: { questions: 2, objectiveId } });
    expect(uc.evidence.z).toBeGreaterThan(6.13);
    expect(uc.evidence.questions.map((q: any) => q.questionId).sort()).toEqual(TYPED.map((q) => q.id).sort()); // q11 (multiple choice) is not counted
    expect(uc.evidence.questions[0]).toMatchObject({ right: true, objectiveId, levelSource: expect.stringMatching(/^kt_(ledger|replay)$/), classmates: 0, classmatesRightRate: 0.6 });
    expect(uc.evidence.questions[0].level).toBeLessThan(0.2);
    expect(uc.reason.ar).toMatch(/^أجاب إجابةً صحيحة عن 10 من 10 أسئلةٍ مكتوبة، والمتوقع بحسب مستواه قبل الاختبار (نحو سؤالٍ واحد|أقل من سؤالٍ واحد)\.$/);
    expect(uc.reason.en).toMatch(/^Answered 10 of 10 written-answer questions correctly; from their level before this test, (about 1|fewer than 1) was expected\.$/);
    const by = Object.fromEntries((view.context as any[]).map((f) => [f.type, f]));
    for (const f of view.context) {
      expect(f).toMatchObject({ source: 'rules', route: 'signal_only', detectorVersion: 'rules-v2' });
      expect(f.reason.ar).toMatch(/[ء-ي]/);
      expect(f.reason.en.length).toBeGreaterThan(20);
    }
    expect(by.score_jump).toMatchObject({ strength: 'high', evidence: { score: 100, priorMean: 0 } });
    expect(by.score_jump.reason.ar).toBe('حصل على 100٪ في هذا الاختبار، ومتوسطه في آخر 5 اختبارات في المادة نفسها 0٪.');
    expect(by.tab_leave).toMatchObject({ strength: 'low', evidence: { leaves: 3 } });
    expect(by.paste).toMatchObject({ strength: 'low', evidence: { pasteChars: PASTED.length } });
    expect(JSON.stringify(view)).not.toContain(PASTED);
    // The page lists the flag only, never a context signal on its own.
    const list = await enaraApi.get(`/api/exam-integrity/flags?assessmentId=${encodeURIComponent(view.attempt.assessmentId)}`, await token(MATHS));
    expect((list.flags as any[]).map((f) => f.type)).toEqual(['unexpected_correct']);
  });

  test('step 8: two confirmation questions in her review queue like any review (nothing says why); both wrong: the flag says so, and stays as it was', async ({ browser }) => {
    test.setTimeout(180_000);
    const teacher = await token(MATHS);
    const student = await token(STUDENT_EMAIL);
    let uc: any;
    await expect.poll(async () => {
      uc = ((await enaraApi.get(`/api/exam-integrity/attempts/${st.attemptId}`, teacher)).flags as any[]).find((f) => f.type === 'unexpected_correct');
      return uc?.confirmation?.state;
    }, { timeout: 60_000 }).toBe('sent');
    expect(uc.confirmation.items).toHaveLength(2);
    expect(uc.confirmation.items.every((i: any) => i.from === 'test')).toBe(true);
    const due = await enaraApi.get<{ items: any[] }>('/api/me/reviews', student);
    const mine = due.items.filter((i) => CONFIRM_QS.some((q) => q.text === i.question));
    expect(mine).toHaveLength(2);
    expect(JSON.stringify(due)).not.toMatch(/integrity|confirm|flag|غش|سلامة|تأكيد/i);
    expect(mine.every((i) => i.kind === 'practice')).toBe(true);
    // First in her queue; the home page's next step says practice, not "questions you missed before".
    expect(CONFIRM_QS.some((q) => q.text === due.items[0].question) && CONFIRM_QS.some((q) => q.text === due.items[1].question)).toBe(true);
    const step = ((await enaraApi.get<{ steps: any[] }>('/api/me/next-steps', student)).steps).find((x) => x.kind === 'review');
    expect(step.detail).toMatch(/^Short practice questions/);

    // In the app, at phone width: "Quick review" in her screen language (Arabic, right to left); she answers both wrong.
    const learner = await signIn(STUDENT_EMAIL);
    const sctx = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'ar-SA', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    await sctx.addInitScript(([tk, u]) => { localStorage.setItem('enara_token', tk); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', 'student'); localStorage.setItem('enara_sa_demo_tour_v1', '{"hidden":true}'); }, [learner.token, JSON.stringify(learner.user)] as const);
    const sp = await sctx.newPage();
    await sp.goto(`${ENARA}/`);
    await sp.getByRole('button', { name: /Start review/ }).first().click({ timeout: 45_000 });
    const box = sp.getByTestId('quick-review');
    const panel = box.locator('> div');
    await expect(panel).toHaveAttribute('dir', 'rtl', { timeout: 30_000 });
    await expect(panel).toHaveAttribute('lang', 'ar');
    await expect(box.getByRole('heading', { name: 'مراجعة سريعة' })).toBeVisible();
    for (let n = 1; n <= 2; n++) {
      await expect(box.getByTestId('quick-review-position')).toContainText(`السؤال ${n} من ${due.items.length}`);
      await expect(box.getByTestId('quick-review-practice')).toHaveText('تدريب');
      await expect(box.getByTestId('quick-review-position')).not.toContainText(/فاتك|أخطأت|سلامة|تأكيد|غش/);
      const question = (await box.getByTestId('quick-review-question').innerText()).trim();
      expect(CONFIRM_QS.map((q) => q.text)).toContain(question);
      await box.getByPlaceholder('إجابتك').fill('0');
      const check = box.getByRole('button', { name: 'تحقّق', exact: true });
      const cb = await check.boundingBox();
      expect(cb && cb.x >= 0 && cb.x + cb.width <= 390).toBe(true);
      if (n === 1) await shot(sp, 'integrity-76-02-practice-ar-phone');
      await check.click();
      // Asked once: "not right", with the answer, and no "it comes back tomorrow".
      await expect(box.getByRole('status')).toContainText('إجابة غير صحيحة.');
      await expect(box.getByRole('status')).toContainText('الإجابة: ');
      await expect(box.getByRole('status')).not.toContainText('غدًا');
      if (n === 1) await shot(sp, 'integrity-76-02b-practice-wrong-ar-phone');
      if (n === 1 || due.items.length > 2) await box.getByRole('button', { name: n < due.items.length ? 'السؤال التالي' : 'إنهاء' }).click();
    }
    if (due.items.length === 2) {
      await box.getByRole('button', { name: 'إنهاء' }).click();
      await expect(box.getByTestId('quick-review-done')).toContainText('0/2');
      await expect(box.getByTestId('quick-review-done')).toContainText('انتهيت لهذا اليوم.');
      await expect(box.getByTestId('quick-review-done')).not.toContainText('غدًا');
      await shot(sp, 'integrity-76-02c-practice-done-ar-phone');
    }
    expect(await sp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await sctx.close();
    await expect.poll(async () => (((await enaraApi.get(`/api/exam-integrity/attempts/${st.attemptId}`, teacher)).flags as any[]).find((f) => f.type === 'unexpected_correct'))?.confirmation?.state, { timeout: 30_000 }).toBe('both_wrong');
    const after = ((await enaraApi.get(`/api/exam-integrity/attempts/${st.attemptId}`, teacher)).flags as any[]).find((f) => f.type === 'unexpected_correct');
    expect(after).toMatchObject({ route: 'flag_teacher', strength: 'medium', confirmation: { bothWrong: true, right: 0 } });
    // Asked once: they never come back.
    expect(((await enaraApi.get<{ items: any[] }>('/api/me/reviews', student)).items).filter((i) => CONFIRM_QS.some((q) => q.text === i.question))).toHaveLength(0);
    // The teacher sees the result beside the flag, in Arabic.
    const s = await signIn(MATHS);
    const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'ar-SA', viewport: { width: 1366, height: 900 } });
    await context.addInitScript(([t, u]) => {
      localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', 'admin'); localStorage.setItem('enara_sa_demo_tour_v1', '{"hidden":true}');
    }, [s.token, JSON.stringify(s.user)] as const);
    const page = await context.newPage();
    await page.goto(`${ENARA}/`);
    await page.getByRole('button', { name: 'Exam integrity · سلامة الاختبارات' }).first().click({ timeout: 45_000 });
    await page.getByTestId('integrity-filter-test').selectOption((await enaraApi.get<any>(`/api/exam-integrity/attempts/${st.attemptId}`, teacher)).attempt.assessmentId);
    await page.locator('[data-testid="integrity-flag"][data-type="unexpected_correct"]').first().click({ timeout: 30_000 });
    const result = page.getByTestId('integrity-confirmation-result');
    await expect(result).toHaveText('أخطأ في الاثنين', { timeout: 30_000 });
    await expect(result).toHaveAttribute('data-state', 'both_wrong');
    await expect(page.getByTestId('integrity-confirmation')).toContainText('طُرح عليه سؤالان قصيران في «');
    await expect(page.getByTestId('integrity-shown-because')).toHaveCount(0); // flag level: evidence only
    await shot(page, 'integrity-76-03-confirmation-both-wrong-ar');
    await context.close();
  });

  test('who sees the flags: the teacher and the director; not another teacher, the learner or a parent', async () => {
    const id = st.attemptId!;
    const seen = await enaraApi.get(`/api/exam-integrity/attempts/${id}`, await token(DIRECTOR));
    expect(seen.flags).toHaveLength(1);
    expect(seen.context).toHaveLength(3);
    await expect(enaraApi.get(`/api/exam-integrity/attempts/${id}`, await token(SCIENCE))).rejects.toThrow(/-> 404/);
    await expect(enaraApi.get(`/api/exam-integrity/attempts/${id}`, await token(STUDENT_EMAIL))).rejects.toThrow(/-> 403/);
    await expect(enaraApi.get(`/api/exam-integrity/attempts/${id}`, await token(PARENT_EMAIL))).rejects.toThrow(/-> 403/);
  });
});
