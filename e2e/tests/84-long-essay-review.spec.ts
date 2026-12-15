import { test, expect, type Browser, type Page } from '@playwright/test';
import { enaraApi, login, seedEmail } from '../lib/enara';
import { ENARA, secrets } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 84 (switch LMS_MISHKAT_LONG_ESSAY_REVIEW: on in this stack only, e2e/docker-compose.yml; off on lms-test until the owner's
// go): a long Arabic essay always waits for the teacher (backend/src/assessment/grading-engine/longEssay.ts). An Arabic exam with two
// essays, both graded by the Mishkat stand-in (backend/src/maintenance/mishkat7bMock.ts): one of 250 Arabic words or more, one short.
//   1. The attempt waits for the teacher. The long essay is flagged 'long_essay_review' and still has the graders' scores (the
//      teacher's suggestion); the short one is not flagged for length. The learner sees "with the teacher": no score, no grader's name.
//   2. The teacher's page shows the plain line, in Arabic ("مقال طويل: يحتاج مراجعة المعلم قبل اعتماد الدرجة") and in English
//      ("Long essay: needs teacher review before the grade is released."), at phone width, no sideways scrolling.
//   3. The teacher approves both essays and releases; the learner sees the result.
const STUDENT = 'LT-S-A12';
const CLASS = 'LT-C-ENG-7B';
const RUN = Date.now() % 100000;
const TITLE = `اختبار المقال الطويل (${RUN})`;
const MARK = '[mishkat7b-e2e]';
const LINE_AR = 'مقال طويل: يحتاج مراجعة المعلم قبل اعتماد الدرجة';
const LINE_EN = 'Long essay: needs teacher review before the grade is released.';
const PHONE = { width: 390, height: 844 };
// 17 Arabic words; 16 of them make 272 words (at or above the 250-word threshold), 3 make 51.
const SENTENCE = 'أسرتي كبيرة. لي أخوان وأخت واحدة. نأكل العشاء معًا كل مساء، ونتحدث عن يومنا في المدرسة والعمل.';
const LONG = Array.from({ length: 16 }, () => SENTENCE).join(' ');
const SHORT = Array.from({ length: 3 }, () => SENTENCE).join(' ');

type Session = { token: string; user: Record<string, unknown> };
async function signIn(key: string): Promise<Session> {
  const r = await enaraApi.post<{ token: string; user: Record<string, unknown> }>('/api/auth/login', '', { email: seedEmail(key), password: secrets.enaraPassword });
  await enaraApi.post('/api/auth/tour/complete', r.token, {}).catch(() => undefined);
  return { token: r.token, user: { ...r.user, tourPending: false } };
}

async function teacherPage(browser: Browser, lang: 'ar' | 'en'): Promise<Page> {
  const s = await signIn('admin.a');
  const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: lang === 'ar' ? 'ar-SA' : 'en-GB', viewport: PHONE });
  await context.addInitScript(([t, u, l]) => {
    localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', 'admin');
    localStorage.setItem('enara_sa_demo_tour_v1', '{"hidden":true}'); localStorage.setItem('enara_grading_lang', l);
  }, [s.token, JSON.stringify(s.user), lang] as const);
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('[pageerror long essay]', String(e).slice(0, 400)));
  await page.goto(`${ENARA}/`);
  return page;
}

const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.describe.serial('84 · a long Arabic essay waits for the teacher (switch LMS_MISHKAT_LONG_ESSAY_REVIEW)', () => {
  const st: { assignmentId?: string; attemptId?: string } = {};

  test('setup: the long essay is flagged long_essay_review with the graders\' scores as a suggestion; the learner sees no score', async () => {
    const admin = await login('admin.a');
    const a = await enaraApi.post('/api/assessments', admin, {
      title: TITLE, subject: 'Arabic', assessmentKind: 'quiz', difficulty: 'Easy', duration: 30, status: 'active', lifecycle: 'published', maxAttempts: 1, answerReveal: 'after-submit',
      questions: [
        { id: 'q1', type: 'engine', text: `اكتب مقالًا طويلًا عن أسرتك. ${MARK}`, engine: { type: 'essay', domain: 'language', language: 'ar' } },
        { id: 'q2', type: 'engine', text: `اكتب فقرة قصيرة عن أسرتك. ${MARK}`, engine: { type: 'essay', domain: 'language', language: 'ar' } },
      ],
    });
    const assessment = a.assessment ?? a;
    await enaraApi.post(`/api/multi-class/students/${STUDENT}/enrollments`, admin, { scope: 'class', targetId: CLASS }, [200, 201, 409]);
    const asg = await enaraApi.post('/api/assignments', admin, { classId: CLASS, studentIds: [STUDENT], assessmentId: assessment.id, title: TITLE, dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), maxAttempts: 1, releasePolicy: 'auto' });
    st.assignmentId = (asg.assignment ?? asg).id;
    const student = await login(STUDENT.toLowerCase());
    const started = await enaraApi.post(`/api/me/assignments/${st.assignmentId}/attempts`, student, {});
    st.attemptId = started.attempt.id;
    await enaraApi.post(`/api/me/assignments/${st.assignmentId}/attempts/${st.attemptId}/submit`, student, { answers: { q1: LONG, q2: SHORT } });

    let review: any;
    await expect.poll(async () => { review = await enaraApi.get(`/api/grading/attempts/${st.attemptId}`, admin); return review.attempt.gradingStatus; }, { timeout: 60_000 }).toBe('needs_review');
    const long = review.items.find((i: any) => i.question.id === 'q1').answer;
    const short = review.items.find((i: any) => i.question.id === 'q2').answer;
    expect(long).toMatchObject({ flagged: true, needsReview: true });
    expect(long.flagReasons).toContain('long_essay_review');
    // The grade is still computed: the graders' scores are there for the teacher.
    expect(long.criteria.length).toBeGreaterThan(0);
    expect(typeof long.points).toBe('number');
    expect(short.flagReasons ?? []).not.toContain('long_essay_review');
    expect(review.attempt.releasedAt).toBeFalsy();

    // The learner: "with the teacher", no score, no grader's name.
    const mine = await enaraApi.get(`/api/me/assignments/${st.assignmentId}`, student);
    const result = (mine.attempts ?? []).find((t: { attemptId: string }) => t.attemptId === st.attemptId);
    expect(result).toMatchObject({ released: false, processing: 'with_teacher' });
    expect(JSON.stringify(result)).not.toMatch(/"score":\s*\d|long_essay|mishkat|مشكاة|v3b/i);
  });

  for (const lang of ['ar', 'en'] as const) {
    test(`the teacher's page (${lang === 'ar' ? 'Arabic' : 'English'}, phone width) shows the plain long-essay line`, async ({ browser }) => {
      test.setTimeout(180_000);
      const page = await teacherPage(browser, lang);
      await page.getByRole('button', { name: 'Menu' }).click({ timeout: 45_000 });
      await page.getByRole('button', { name: 'Grading', exact: true }).first().click();
      await page.locator(`button[data-open="${st.attemptId}"]`).first().click({ timeout: 45_000 });
      const view = page.getByTestId('submission-review');
      await expect(view).toHaveAttribute('lang', lang, { timeout: 30_000 });
      const line = page.getByTestId('long-essay-flag');
      await expect(line).toHaveCount(1); // the long essay only
      await expect(line).toHaveText(lang === 'ar' ? LINE_AR : LINE_EN);
      await expect(page.getByText(/long_essay_review|long essay review/i)).toHaveCount(0); // never the code
      expect(await sideways(page)).toBeLessThanOrEqual(1);
      await shot(page, `grading-84-0${lang === 'ar' ? 1 : 2}-teacher-long-essay-${lang}`);
      await page.context().close();
    });
  }

  test('the teacher approves both essays and releases; the learner sees the result', async () => {
    const admin = await login('admin.a');
    const review = await enaraApi.get(`/api/grading/attempts/${st.attemptId}`, admin);
    for (const qid of ['q1', 'q2']) {
      const answer = review.items.find((i: any) => i.question.id === qid).answer;
      const criterionScores = (answer.criterionScores as { criterionId: string; levelId: string }[]).map(({ criterionId, levelId }) => ({ criterionId, levelId }));
      const scored = await enaraApi.put(`/api/grading/attempts/${st.attemptId}/answers/${qid}`, admin, { criterionScores, feedback: 'أحسنت، أفكارك مرتبة وواضحة.' });
      expect(scored.answer).toMatchObject({ flagged: false, grader: 'teacher' });
    }
    await enaraApi.post(`/api/grading/attempts/${st.attemptId}/finalize`, admin, {});
    const after = await enaraApi.get(`/api/grading/attempts/${st.attemptId}`, admin);
    if (after.attempt.gradingStatus !== 'released') await enaraApi.post(`/api/grading/attempts/${st.attemptId}/release`, admin, {});
    expect((await enaraApi.get(`/api/grading/attempts/${st.attemptId}`, admin)).attempt.gradingStatus).toBe('released');

    const student = await login(STUDENT.toLowerCase());
    const mine = await enaraApi.get(`/api/me/assignments/${st.assignmentId}`, student);
    const result = (mine.attempts ?? []).find((t: { attemptId: string }) => t.attemptId === st.attemptId);
    expect(result.released).toBe(true);
    expect(JSON.stringify(result).replaceAll(MARK, '')).not.toMatch(/long_essay|mishkat|مشكاة|v3b/i);
  });
});
