import { test, expect, type Page } from '@playwright/test';
import { enaraApi, maintenance } from '../lib/enara';
import { ENARA, secrets } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 76: exam integrity, step 2 (docs/lms/ANTI_CHEAT.md): the rule-based flags. In the Saudi demo school (recording on), a
// learner of 7A fails five short maths quizzes on one objective (her level on it is then weak), then takes a sixth in the app and
// gets everything right, including a hard question on that objective; on the way she leaves the page three times and pastes into
// her written answer. When the grade is final the rules raise, for the teacher and the director only:
//   weak_but_correct (a hard question right on a weak objective), score_jump (100% after five 0%), tab_leave (3 leaves), paste.
// Each flag has its reason in Arabic and English and its evidence; the grade is unchanged and the learner sees nothing of it.
// (speed needs five classmates' timings: covered by the backend tests.)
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

async function quiz(title: string, objectiveId: string, questions: Record<string, unknown>[]) {
  const teacher = await token(MATHS);
  const created = await enaraApi.post('/api/assessments', teacher, {
    title, subject: 'الرياضيات', curriculumId: 'CUR-SA-MATH', assessmentKind: 'quiz', difficulty: 'Easy', duration: 15, status: 'active', maxAttempts: 1, answerReveal: 'after-submit',
    instructions: 'اختبار قصير لسيناريو الاختبار الآلي.', questions: questions.map((q) => ({ points: 1, explanation: '', objectiveIds: [objectiveId], ...q })),
  });
  const assessmentId = (created.assessment ?? created).id as string;
  await enaraApi.post(`/api/assessments/${assessmentId}/publish`, teacher, {});
  const asg = await enaraApi.post('/api/assignments', teacher, { classId: CLASS, studentIds: [STUDENT_ID], assessmentId, title, dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), maxAttempts: 1, releasePolicy: 'auto' });
  return (asg.assignment ?? asg).id as string;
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

test.describe.serial('76 · exam integrity: rule-based flags for the teacher and the director', () => {
  const st: { attemptId?: string; assignmentId?: string } = {};

  test('five failed quizzes, then 100% with leaves and a paste: four flags with reasons and evidence; the grade is unchanged', async ({ browser }) => {
    test.setTimeout(420_000);
    await maintenance('POST', '/full-seed', { action: 'run-saudi', password: secrets.enaraPassword });
    // A fresh objective of the maths curriculum (no earlier evidence).
    const director = await token(DIRECTOR);
    const o = await enaraApi.post('/api/learning/objectives', director, { curriculumId: 'CUR-SA-MATH', code: `E2E-EI-${STAMP}`, title: 'ضرب الأعداد (سيناريو آلي)' });
    const objectiveId = (o.objective ?? o).id as string;
    await enaraApi.post(`/api/learning/objectives/${objectiveId}/approve`, director, {});

    // Five short quizzes, all wrong (submitted through the API as the app does).
    const student = await token(STUDENT_EMAIL);
    for (let i = 1; i <= 5; i++) {
      const id = await quiz(`تمرين ${i} (${STAMP})`, objectiveId, [
        { id: 'q1', type: 'multiple-choice', text: `كم يساوي ${i + 2} × 3؟`, options: [String((i + 2) * 3), '1', '2', '0'], correctAnswer: String((i + 2) * 3), difficulty: 2 },
        { id: 'q2', type: 'multiple-choice', text: `كم يساوي ${i + 2} × 4؟`, options: [String((i + 2) * 4), '1', '2', '0'], correctAnswer: String((i + 2) * 4), difficulty: 2 },
      ]);
      const started = await enaraApi.post(`/api/me/assignments/${id}/attempts`, student, {});
      const attemptId = (started.attempt ?? started).id as string;
      await enaraApi.post(`/api/me/assignments/${id}/attempts/${attemptId}/submit`, student, { answers: { q1: '1', q2: '2' } });
      await expect.poll(async () => (await enaraApi.get(`/api/me/assignments/${id}/attempts/${attemptId}/result`, student)).released, { timeout: 90_000 }).toBe(true);
    }

    // The sixth, in the app: a hard question on the objective, a written answer, an easy one.
    const title = `اختبار الوحدة: الضرب (${STAMP})`;
    st.assignmentId = await quiz(title, objectiveId, [
      { id: 'q1', type: 'multiple-choice', text: 'ما ناتج ١٢ × ١٥؟', options: ['180', '170', '27', '150'], correctAnswer: '180', difficulty: 4 },
      { id: 'q2', type: 'short-answer', text: 'اكتب ناتج ٨ × ٣ بالأرقام.', correctAnswer: '24', difficulty: 2 },
      { id: 'q3', type: 'multiple-choice', text: 'كم يساوي ٢ × ٥؟', options: ['10', '7', '25', '3'], correctAnswer: '10', difficulty: 1 },
    ]);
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
    await expect(sp.locator('fieldset[data-integrity-q="q3"]')).toBeVisible({ timeout: 30_000 });
    await expect(sp.getByTestId('exam-integrity-notice')).toHaveCount(0);
    expect(await sp.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await sp.locator('fieldset[data-integrity-q="q1"]').getByText('180', { exact: true }).click();
    const box = sp.locator('fieldset[data-integrity-q="q2"] textarea');
    await box.click();
    await box.evaluate((el, t) => { const dt = new DataTransfer(); dt.setData('text/plain', t); el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }, PASTED);
    await box.fill('24');
    for (let i = 0; i < 3; i++) await leavePage(sp, 2500);
    await sp.locator('fieldset[data-integrity-q="q3"]').getByText('10', { exact: true }).click();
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
    for (const word of ['weak_but_correct', 'score_jump', 'tab_leave', 'integrity']) expect(JSON.stringify(result).toLowerCase()).not.toContain(word);
    // Her result on the page, in Arabic, with the grade as given and nothing else.
    await expect(sp.getByRole('heading', { name: 'تسليمك' })).toBeVisible({ timeout: 60_000 });
    await expect(sp.getByText('3 من 3 درجة')).toBeVisible({ timeout: 60_000 });
    await expect(sp.getByText(/weak_but_correct|score_jump|tab_leave|غش|cheat|نزاهة|سلامة الاختبار|integrity/i)).toHaveCount(0);
    await shot(sp, 'integrity-76-01-learner-result');
    await context.close();

    // The flags, as the maths teacher.
    let view: any;
    await expect.poll(async () => {
      view = await enaraApi.get(`/api/exam-integrity/attempts/${st.attemptId}`, await token(MATHS));
      return (view.flags as any[]).map((f) => f.type).sort().join(',');
    }, { timeout: 90_000 }).toBe('paste,score_jump,tab_leave,weak_but_correct');
    const by = Object.fromEntries((view.flags as any[]).map((f) => [f.type, f]));
    for (const f of view.flags) {
      expect(f).toMatchObject({ source: 'rules', route: 'flag_teacher', status: 'new', detectorVersion: 'rules-v1' });
      expect(f.reason.ar).toMatch(/[ء-ي]/);
      expect(f.reason.en.length).toBeGreaterThan(20);
    }
    expect(by.score_jump).toMatchObject({ strength: 'high', evidence: { score: 100, priorMean: 0 } });
    expect(by.score_jump.reason.ar).toBe('حصل على 100٪ في هذا الاختبار، ومتوسطه في آخر 5 اختبارات في المادة نفسها 0٪.');
    expect(by.weak_but_correct).toMatchObject({ strength: 'medium' });
    expect(by.weak_but_correct.evidence.hits).toEqual([expect.objectContaining({ questionId: 'q1', objectiveId, levelBefore: expect.objectContaining({ source: 'mastery', status: 'emerging' }) })]);
    expect(by.weak_but_correct.reason.ar).toBe('أجاب إجابةً صحيحة عن سؤالٍ صعبٍ واحد في هدفٍ كان مستواه فيه قبل الاختبار ضعيفًا.');
    expect(by.tab_leave).toMatchObject({ strength: 'low', evidence: { leaves: 3 } });
    expect(by.paste).toMatchObject({ strength: 'low', evidence: { pasteChars: PASTED.length } });
    expect(JSON.stringify(view.flags)).not.toContain(PASTED);
  });

  test('who sees the flags: the teacher and the director; not another teacher, the learner or a parent', async () => {
    const id = st.attemptId!;
    expect((await enaraApi.get(`/api/exam-integrity/attempts/${id}`, await token(DIRECTOR))).flags).toHaveLength(4);
    await expect(enaraApi.get(`/api/exam-integrity/attempts/${id}`, await token(SCIENCE))).rejects.toThrow(/-> 404/);
    await expect(enaraApi.get(`/api/exam-integrity/attempts/${id}`, await token(STUDENT_EMAIL))).rejects.toThrow(/-> 403/);
    await expect(enaraApi.get(`/api/exam-integrity/attempts/${id}`, await token(PARENT_EMAIL))).rejects.toThrow(/-> 403/);
  });
});
