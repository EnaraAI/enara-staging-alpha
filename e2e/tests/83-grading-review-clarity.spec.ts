import { test, expect, type Browser, type Page } from '@playwright/test';
import { enaraApi, login, seedEmail } from '../lib/enara';
import { ENARA, secrets } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 83 (owner, 15 Dec 2026): the teacher's per-criterion view and the learner's result read plainly, in the right language.
// An Arabic exam is graded by the Mishkat stand-in (backend/src/maintenance/mishkat7bMock.ts; the E2E stack has no v3b, so the answer
// waits for the teacher). At phone width, with the grading page in Arabic:
//   the teacher sees, per criterion, the title, "الدرجة: X من Y" and "السبب: …" with the Arabic reason isolated in its own
//   right-to-left run, the small "صحّحه مشكاة" line, and none of the old jargon ("v3b", "Mishkat:", "not shown", "0 (0)");
//   no sideways scrolling.
// The teacher approves the levels with Arabic feedback and releases; the learner (screen language Arabic) sees the score and the
// feedback, no grader's name and no "waiting for your teacher" line; no sideways scrolling.
const STUDENT = 'LT-S-A12';
const CLASS = 'LT-C-ENG-7B';
const RUN = Date.now() % 100000;
const TITLE = `اختبار وضوح التصحيح (${RUN})`;
const REASON = 'تحقّق هذا المعيار في الإجابة (بديل الاختبار). (المصدر: النص)';
const FEEDBACK = 'أحسنت، إجابتك واضحة ومدعومة بالنص.';
const JARGON = /v3b|Mishkat:|not shown|final score by|scored by|\b0 \(0\)|mishkat@|mishkat_/i;
const PHONE = { width: 390, height: 844 };

type Session = { token: string; user: Record<string, unknown> };
async function signIn(key: string): Promise<Session> {
  const r = await enaraApi.post<{ token: string; user: Record<string, unknown> }>('/api/auth/login', '', { email: seedEmail(key), password: secrets.enaraPassword });
  await enaraApi.post('/api/auth/tour/complete', r.token, {}).catch(() => undefined);
  return { token: r.token, user: { ...r.user, tourPending: false } };
}

async function appPage(browser: Browser, key: string, role: 'admin' | 'student'): Promise<Page> {
  const s = await signIn(key);
  const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'ar-SA', viewport: PHONE });
  await context.addInitScript(([t, u, r]) => {
    localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', r);
    localStorage.setItem('enara_sa_demo_tour_v1', '{"hidden":true}'); localStorage.setItem('enara_grading_lang', 'ar');
  }, [s.token, JSON.stringify(s.user), role] as const);
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('[pageerror grading clarity]', String(e).slice(0, 400)));
  await page.goto(`${ENARA}/`);
  return page;
}

const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const visibleText = (page: Page) => page.evaluate(() => document.body.innerText);

test.describe.serial('83 · grading review reads plainly: Arabic reasons, "الدرجة: X من Y", no jargon (teacher and learner, phone width)', () => {
  const st: { assignmentId?: string; attemptId?: string; uiLanguage?: string } = {};

  test.afterAll(async () => {
    // The account keeps the language it chose: back to what it had (English if none) for the scenarios after this one.
    const student = await login(STUDENT.toLowerCase());
    await enaraApi.put('/api/me/ui-language', student, { language: st.uiLanguage === 'ar' ? 'ar' : 'en' }).catch(() => undefined);
  });

  test('setup: an Arabic exam graded by the Mishkat stand-in waits for the teacher', async () => {
    const admin = await login('admin.a');
    const a = await enaraApi.post('/api/assessments', admin, {
      title: TITLE, subject: 'Social Studies', assessmentKind: 'quiz', difficulty: 'Easy', duration: 15, status: 'active', lifecycle: 'published', maxAttempts: 1, answerReveal: 'after-submit',
      questions: [{ id: 'q1', type: 'engine', text: 'اكتب فقرة عن أهمية قناة السويس معتمدًا على النص. [mishkat7b-e2e]', engine: { type: 'essay', domain: 'humanities', language: 'ar',
        source: 'افتتحت قناة السويس عام ١٨٦٩، وهي تصل البحر المتوسط بالبحر الأحمر، وقد أممتها مصر عام ١٩٥٦.', answer_key: { required_points: ['افتتحت عام ١٨٦٩', 'تصل البحر المتوسط بالبحر الأحمر', 'أممت عام ١٩٥٦'] } } }],
    });
    const assessment = a.assessment ?? a;
    await enaraApi.post(`/api/multi-class/students/${STUDENT}/enrollments`, admin, { scope: 'class', targetId: CLASS }, [200, 201, 409]);
    const asg = await enaraApi.post('/api/assignments', admin, { classId: CLASS, studentIds: [STUDENT], assessmentId: assessment.id, title: TITLE, dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), maxAttempts: 1, releasePolicy: 'auto' });
    st.assignmentId = (asg.assignment ?? asg).id;
    const student = await login(STUDENT.toLowerCase());
    st.uiLanguage = (await enaraApi.get('/api/me', student)).uiLanguage;
    await enaraApi.put('/api/me/ui-language', student, { language: 'ar' });
    const started = await enaraApi.post(`/api/me/assignments/${st.assignmentId}/attempts`, student, {});
    st.attemptId = started.attempt.id;
    await enaraApi.post(`/api/me/assignments/${st.assignmentId}/attempts/${st.attemptId}/submit`, student, { answers: { q1: 'افتتحت قناة السويس عام ١٨٦٩ وهي تصل البحر المتوسط بالبحر الأحمر، وأممتها مصر عام ١٩٥٦، ولذلك هي مهمة للتجارة.' } });
    let review: any;
    await expect.poll(async () => { review = await enaraApi.get(`/api/grading/attempts/${st.attemptId}`, admin); return review.attempt.gradingStatus; }, { timeout: 60_000 }).toBe('needs_review');
    const answer = review.items[0].answer;
    expect(answer.criteria.length).toBeGreaterThan(0);
    for (const c of answer.criteria) expect(c).toMatchObject({ scoredBy: 'mishkat', reason: REASON });
    // While it waits, the learner's placeholder lines are in Arabic (their screen language).
    expect(answer).toMatchObject({ feedback: 'سيراجع معلمك هذه الإجابة.', scoreExplanation: 'بانتظار معلمك.' });
  });

  test('the teacher at phone width (page in Arabic): title, "الدرجة: X من Y", "السبب: …" in Arabic; no jargon; no sideways scrolling', async ({ browser }) => {
    test.setTimeout(180_000);
    const admin = await login('admin.a');
    const review = await enaraApi.get(`/api/grading/attempts/${st.attemptId}`, admin);
    const criteria = review.items[0].answer.criteria as { code: string; points: number; max: number }[];

    const page = await appPage(browser, 'admin.a', 'admin');
    await page.getByRole('button', { name: 'Menu' }).click({ timeout: 45_000 });
    await page.getByRole('button', { name: 'Grading', exact: true }).first().click();
    await page.locator(`button[data-open="${st.attemptId}"]`).first().click({ timeout: 45_000 });
    const view = page.getByTestId('submission-review');
    await expect(view).toHaveAttribute('dir', 'rtl', { timeout: 30_000 });
    await expect(view).toHaveAttribute('lang', 'ar');
    const rows = page.getByTestId('criterion-row');
    await expect(rows).toHaveCount(criteria.length, { timeout: 30_000 });
    for (const c of criteria) {
      const row = page.locator(`[data-testid="criterion-row"][data-criterion="${c.code}"]`);
      await expect(row.getByTestId('criterion-title')).toHaveAttribute('dir', 'auto');
      await expect(row.getByTestId('criterion-score')).toHaveText(`الدرجة: ${c.points} من ${c.max}`);
      const reason = row.getByTestId('criterion-reason');
      await expect(reason).toHaveText(`السبب: ${REASON}`); // the label first, then the reason
      await expect(reason.locator('span').first()).toHaveText('السبب:');
      await expect(reason.locator('bdi')).toHaveText(REASON);
      // The Arabic reason is its own right-to-left run, so its brackets and full stop sit in the right order.
      expect(await reason.locator('bdi').evaluate((el) => getComputedStyle(el).direction)).toBe('rtl');
      await expect(row.getByTestId('criterion-technical')).toHaveCount(0); // one grader only: nothing to compare
    }
    await expect(page.getByTestId('graded-by')).toHaveText('صحّحه مشكاة');
    // The floating assistant button is not shown here, so nothing sits over the scores and reasons on a phone.
    await expect(page.locator('[data-tour="assistant"]')).toHaveCount(0);
    await page.getByTestId('how-graded').scrollIntoViewIfNeeded();
    // Anything fixed or sticky below the top bar that overlaps the criterion scores and reasons on screen (both in screen coordinates).
    const overlaps = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="how-graded"]')!.getBoundingClientRect();
      return [...document.querySelectorAll<HTMLElement>('body *')].filter((el) => {
        const st = getComputedStyle(el);
        if (!(st.position === 'fixed' || st.position === 'sticky') || st.visibility === 'hidden' || st.display === 'none') return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.top > 120 && r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top;
      }).map((el) => `${el.tagName}.${String(el.className).slice(0, 60)}`);
    });
    expect(overlaps, 'nothing floating sits over the criterion scores and reasons').toEqual([]);
    await page.evaluate(() => window.scrollTo(0, 0)); // the full-page picture from the top
    expect(await visibleText(page)).not.toMatch(JARGON);
    expect(await sideways(page)).toBeLessThanOrEqual(1);
    await shot(page, 'grading-83-01-teacher-phone-ar');
    await page.context().close();
  });

  test('the teacher approves with Arabic feedback and releases; the learner at phone width sees the score and feedback, no grader\'s name', async ({ browser }) => {
    test.setTimeout(180_000);
    const admin = await login('admin.a');
    const review = await enaraApi.get(`/api/grading/attempts/${st.attemptId}`, admin);
    const criterionScores = (review.items[0].answer.criterionScores as { criterionId: string; levelId: string }[]).map(({ criterionId, levelId }) => ({ criterionId, levelId }));
    const scored = await enaraApi.put(`/api/grading/attempts/${st.attemptId}/answers/q1`, admin, { criterionScores, feedback: FEEDBACK });
    expect(scored.answer).toMatchObject({ feedback: FEEDBACK, scoreExplanation: '' }); // the waiting line is gone
    await enaraApi.post(`/api/grading/attempts/${st.attemptId}/finalize`, admin, {});
    const after = await enaraApi.get(`/api/grading/attempts/${st.attemptId}`, admin);
    if (after.attempt.gradingStatus !== 'released') await enaraApi.post(`/api/grading/attempts/${st.attemptId}/release`, admin, {});
    const done = (await enaraApi.get(`/api/grading/attempts/${st.attemptId}`, admin)).attempt;
    expect(done.gradingStatus).toBe('released');

    const student = await login(STUDENT.toLowerCase());
    const mine = await enaraApi.get(`/api/me/assignments/${st.assignmentId}`, student);
    const result = (mine.attempts ?? []).find((t: { attemptId: string }) => t.attemptId === st.attemptId);
    expect(result.released).toBe(true);
    for (const c of result.answers[0].criterionScores) expect(Object.keys(c).sort()).toEqual(['criterionId', 'levelId', 'points']); // no grader, no reason
    const MARK = '[mishkat7b-e2e]'; // the stand-in's marker in the question text itself, not a grader's name
    expect(JSON.stringify(result).replaceAll(MARK, '')).not.toMatch(/mishkat|مشكاة|v3b/i);

    const page = await appPage(browser, STUDENT.toLowerCase(), 'student');
    await page.getByRole('button', { name: 'Assignments' }).first().click({ timeout: 45_000 });
    await page.getByRole('button', { name: TITLE }).first().click({ timeout: 30_000 });
    await expect(page.getByText(`${done.totalPoints} من ${done.maxPoints} درجة`).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(FEEDBACK).first()).toBeVisible();
    const text = (await visibleText(page)).replaceAll(MARK, '');
    expect(text).not.toMatch(/mishkat|مشكاة|v3b|not shown|بانتظار معلمك|Waiting for your teacher/i);
    expect(text).toContain('إجابتك');
    expect(await sideways(page)).toBeLessThanOrEqual(1);
    await shot(page, 'grading-83-02-student-phone-ar');
    await page.context().close();
  });
});
