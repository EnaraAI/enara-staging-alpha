import { test, expect, type Browser, type Page } from '@playwright/test';
import { enaraApi, maintenance } from '../lib/enara';
import { ENARA, secrets } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 85 (switch LMS_MISHKAT_SYSTEM_RUBRIC: on in this stack only, e2e/docker-compose.yml; off on lms-test until the owner's go):
// the grader's marks restated on the school's education-system rubric (backend/src/assessment/grading-engine/systemRubric.ts).
// The Saudi demo school is a Saudi pack school, so its system is the Saudi one: the 4 common criteria, equal weights.
// An Arabic exam with an essay and a short answer with an answer key, both graded by the Mishkat stand-in
// (backend/src/maintenance/mishkat7bMock.ts: every criterion its top level with confidence 0.9, mechanics its lowest with 0.3).
//   1. The essay keeps r3's five traits as its criteria; its systemRubric is the Saudi view of them, by the fixed mapping: content =
//      task, organisation = organisation, language = mean of grammar and vocabulary (half up), mechanics = mechanics, total = the four
//      at equal weight (the stand-in's mechanics is low-confidence, so it is the fallback score). The short answer is marked point by
//      point (the default; sub-switch off): every point found, mark 5 of 5, content 2. The learner never sees any of it.
//   2. The teacher's page shows the school's criteria and the converted marks, in Arabic and in English (the ع/EN toggle), at phone
//      width, no sideways scrolling, no internal codes.
const SCHOOL_EMAIL = (local: string) => `${local}@riyadh.school.enara.app`;
const ADMIN = SCHOOL_EMAIL('admin');
const TEACHER = SCHOOL_EMAIL('noura.alotaibi');
const STUDENT_EMAIL = SCHOOL_EMAIL('student01');
const STUDENT_ID = 'STU-SA-001';
const CLASS = 'CLS-SA-7A-MATH';
const MARK = '[mishkat7b-e2e]';
const RUN = Date.now() % 100000;
const TITLE = `اختبار سلّم المدرسة (${RUN})`;
const PHONE = { width: 390, height: 844 };
const ESSAY = 'أسرتي كبيرة. لي أخوان وأخت واحدة. نأكل العشاء معًا كل مساء، ونتحدث عن يومنا في المدرسة والعمل. أحب أسرتي كثيرًا.';
const SHORT = 'افتتحت قناة السويس عام ١٨٦٩ وهي تصل البحر المتوسط بالبحر الأحمر.';
const TEXT = {
  ar: { title: 'وفق سلّم مدرستك: السعودية', content: 'المحتوى والأفكار', mark: 'الدرجة وفق نموذج الإجابة: 5 من 5', total: (n: number) => `المجموع وفق هذا السلّم: ${n}٪`, level: (x: number) => `${x} من 2` },
  en: { title: 'On your school’s rubric: Saudi Arabia', content: 'Content and ideas', mark: 'Mark against the model answer: 5 of 5', total: (n: number) => `Total on this rubric: ${n}%`, level: (x: number) => `${x} of 2` },
};

type Session = { token: string; user: Record<string, unknown> };
async function signIn(email: string): Promise<Session> {
  const r = await enaraApi.post<{ token: string; user: Record<string, unknown> }>('/api/auth/login', '', { email, password: secrets.enaraPassword });
  await enaraApi.post('/api/auth/tour/complete', r.token, {}).catch(() => undefined);
  return { token: r.token, user: { ...r.user, tourPending: false } };
}

async function teacherPage(browser: Browser, lang: 'ar' | 'en'): Promise<Page> {
  const s = await signIn(ADMIN);
  const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: lang === 'ar' ? 'ar-SA' : 'en-GB', viewport: PHONE });
  await context.addInitScript(([t, u, l]) => {
    localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', 'admin');
    localStorage.setItem('enara_sa_demo_tour_v1', '{"hidden":true}'); localStorage.setItem('enara_grading_lang', l);
  }, [s.token, JSON.stringify(s.user), lang] as const);
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('[pageerror system rubric]', String(e).slice(0, 400)));
  await page.goto(`${ENARA}/`);
  return page;
}

const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.describe.serial('85 · marks on the school\'s rubric (switch LMS_MISHKAT_SYSTEM_RUBRIC; Saudi demo school)', () => {
  const st: { assignmentId?: string; attemptId?: string; percent?: number; content?: number } = {};

  test('setup: the essay and the short answer carry the Saudi view of the grader\'s marks; the learner sees none of it', async () => {
    test.setTimeout(420_000);
    await maintenance('POST', '/full-seed', { action: 'run-saudi', password: secrets.enaraPassword });
    const teacher = (await signIn(TEACHER)).token;
    const created = await enaraApi.post('/api/assessments', teacher, {
      title: TITLE, subject: 'اللغة العربية', assessmentKind: 'quiz', difficulty: 'Easy', duration: 20, status: 'active', lifecycle: 'published', maxAttempts: 1, answerReveal: 'after-submit',
      questions: [
        { id: 'q1', type: 'engine', text: `اكتب فقرة عن أسرتك. ${MARK}`, engine: { type: 'essay', domain: 'language', language: 'ar' } },
        { id: 'q2', type: 'engine', text: `ما أهمية قناة السويس؟ ${MARK}`, engine: { type: 'short_answer', domain: 'humanities', language: 'ar',
          answer_key: { solution: 'افتتحت عام ١٨٦٩، وتصل البحر المتوسط بالبحر الأحمر.', required_points: ['افتتحت عام ١٨٦٩', 'تصل البحر المتوسط بالبحر الأحمر'] } } },
      ],
    });
    const assessment = created.assessment ?? created;
    expect(assessment.questions[0].rubric.criteria.map((c: { id: string }) => c.id)).toEqual(['task_completion', 'grammar_accuracy', 'vocabulary_range', 'organisation', 'mechanics']);
    await enaraApi.post(`/api/assessments/${assessment.id}/publish`, teacher, {}).catch(() => undefined);
    const asg = await enaraApi.post('/api/assignments', teacher, { classId: CLASS, studentIds: [STUDENT_ID], assessmentId: assessment.id, title: TITLE, dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), maxAttempts: 1, releasePolicy: 'auto' });
    st.assignmentId = (asg.assignment ?? asg).id;
    const student = (await signIn(STUDENT_EMAIL)).token;
    const started = await enaraApi.post(`/api/me/assignments/${st.assignmentId}/attempts`, student, {});
    st.attemptId = started.attempt.id;
    await enaraApi.post(`/api/me/assignments/${st.assignmentId}/attempts/${st.attemptId}/submit`, student, { answers: { q1: ESSAY, q2: SHORT } });

    const admin = (await signIn(ADMIN)).token;
    let review: any;
    await expect.poll(async () => { review = await enaraApi.get(`/api/grading/attempts/${st.attemptId}`, admin); return review.attempt.gradingStatus; }, { timeout: 90_000 }).toMatch(/^(needs_review|finalized|released)$/);
    const essay = review.items.find((i: any) => i.question.id === 'q1').answer;
    const short = review.items.find((i: any) => i.question.id === 'q2').answer;
    // Mishkat keeps r3's own traits as the essay's criteria (unchanged); the view is added beside them.
    expect(essay.criteria.map((c: { code: string }) => c.code)).toEqual(['task_completion', 'grammar_accuracy', 'vocabulary_range', 'organisation', 'mechanics']);
    const pt = Object.fromEntries(essay.criteria.map((c: { code: string; points: number }) => [c.code, c.points])) as Record<string, number>;
    const common = { content: pt.task_completion, organisation: pt.organisation, language: Math.floor((pt.grammar_accuracy + pt.vocabulary_range) / 2 + 0.5), mechanics: pt.mechanics };
    st.percent = Math.round((100 * (common.content + common.organisation + common.language + common.mechanics)) / 8);
    st.content = common.content;
    expect(essay.systemRubric).toMatchObject({
      system: 'sa', kind: 'essay', common, percent: st.percent,
      criteria: (['content', 'organisation', 'language', 'mechanics'] as const).map((code) => ({ code, level: common[code], max: 2, weight: 1 })),
    });
    // The short answer: point by point (the default), every point found -> 5 of 5 -> content 2.
    expect(short.criteria.filter((c: { code: string }) => c.code.startsWith('point_')).map((c: { points: number }) => c.points)).toEqual([1, 1]);
    expect(short.systemRubric).toMatchObject({ system: 'sa', kind: 'short_answer', method: 'points', mark: 5, markMax: 5, common: { content: 2 }, percent: 100 });

    // The learner sees none of it.
    const mine = await enaraApi.get(`/api/me/assignments/${st.assignmentId}`, student);
    expect(JSON.stringify(mine)).not.toMatch(/systemRubric|cast_|answer_key|mishkat|مشكاة/i);
  });

  for (const lang of ['ar', 'en'] as const) {
    test(`the teacher's page (${lang === 'ar' ? 'Arabic' : 'English'}, phone width) shows the school's criteria and the converted marks`, async ({ browser }) => {
      test.setTimeout(180_000);
      const page = await teacherPage(browser, lang);
      await page.getByRole('button', { name: 'Menu' }).click({ timeout: 45_000 });
      await page.getByRole('button', { name: 'Grading', exact: true }).first().click();
      await page.locator(`button[data-open="${st.attemptId}"]`).first().click({ timeout: 45_000 });
      const view = page.getByTestId('submission-review');
      await expect(view).toHaveAttribute('lang', lang, { timeout: 30_000 });
      const boxes = page.getByTestId('system-rubric');
      await expect(boxes).toHaveCount(2);
      const T = TEXT[lang];
      const essay = boxes.nth(0);
      await expect(essay.getByTestId('system-rubric-title')).toHaveText(T.title);
      await expect(essay.getByTestId('system-criterion')).toHaveCount(4);
      await expect(essay.locator('[data-criterion="content"]')).toContainText(T.content);
      await expect(essay.locator('[data-criterion="content"]')).toContainText(T.level(st.content!));
      await expect(essay.getByTestId('system-rubric-total')).toHaveText(T.total(st.percent!));
      await expect(boxes.nth(1).getByTestId('system-rubric-mark')).toHaveText(T.mark);
      await expect(page.getByText(/systemRubric|cast_|answer_key/)).toHaveCount(0); // never the codes
      expect(await sideways(page)).toBeLessThanOrEqual(1);
      await shot(page, `grading-85-0${lang === 'ar' ? 1 : 2}-system-rubric-${lang}`);
      await page.context().close();
    });
  }
});
