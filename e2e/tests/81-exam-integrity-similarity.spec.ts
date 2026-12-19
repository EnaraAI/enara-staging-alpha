import { readFileSync } from 'fs';
import { join } from 'path';
import { test, expect, type Browser, type Page } from '@playwright/test';
import { enaraApi, maintenance } from '../lib/enara';
import { ENARA, secrets } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 81: exam integrity, track B step 6: semantic_similarity (backend/src/examIntegrity/mishkat/runSimilarity.ts; numbers in
// docs/lms/ANTI_CHEAT_ACCURACY.md). Owner decision: Arabic flags near-identical answers only; the teacher decides per assignment with
// "Alert me when two written answers are nearly identical" (on by default). The embedding service is the E2E stand-in in the same
// container (maintenance/anticheatEmbedMock.ts, docker-compose.yml); the detector and its thresholds are the real ones.
// The maths teacher of 7A (phone width):
//   - with her browser and the exam integrity page in Arabic, New assignment (an English form) still shows the option in English
//     (one language per screen: the option follows the page it is on), ticked; she assigns an Arabic written question with it on;
//     the class's assignment list keeps English dates with Western digits (no "٨:٣٩ ص"), and the assignment's page gives its due
//     time on the school's clock, "Riyadh time" (services/uiFormat.ts; the session carries schoolTimeZone);
//   - in English, the option in English; she unticks it for a second assignment of the same question;
//   - a third assignment (an English written question) is made through the API with the default (on).
// Eight learners of 7A answer each assignment (backend/test/fixtures/similarityClass.texts.json: a class answering on its own, except
// STU-SA-008, who hands in STU-SA-001's answer). The daily job runs. Checks: exactly STU-SA-001 and STU-SA-008 are flagged, high, on
// the two assignments with the option on, the Arabic one worded "near-identical"; nothing on the assignment with it off (not even
// embedded); no answer text in a flag; the learners see nothing; the teacher reads the Arabic flag on the exam integrity page at phone
// width (plain summary first, in an Arabic font, with a full space before the classmate's name; the numbers under "تفاصيل فنية");
// running the job again changes nothing.
const D = 'riyadh.school.enara.app';
const MATHS = `noura.alotaibi@${D}`;
const CLASS = 'CLS-SA-7A-MATH';
const STUDENTS = Array.from({ length: 8 }, (_, i) => ({ id: `STU-SA-${String(i + 1).padStart(3, '0')}`, email: `student${String(i + 1).padStart(2, '0')}@${D}`, key: `s${i + 1}` }));
const SOURCE = STUDENTS[0].id;
const COPIER = STUDENTS[7].id;
const STAMP = Date.now() % 100000;
const T = JSON.parse(readFileSync(join(__dirname, '../../backend/test/fixtures/similarityClass.texts.json'), 'utf8')) as Record<'en' | 'ar', { question: string; modelAnswer: string; answers: Record<string, string> }>;
const TITLES = { arOn: `دورة الماء: إجابة مكتوبة (${STAMP})`, arOff: `دورة الماء: إجابة مكتوبة، بلا تنبيه (${STAMP})`, en: `The water cycle: written answer (${STAMP})` };
const OPTION_EN = 'Alert me when two written answers are nearly identical';
const REASON_AR = 'إجابته المكتوبة عن السؤال 1 شبه مطابقة لإجابة أحد زملاء الصف عن السؤال نفسه.';
const PAGE_LINK = 'Exam integrity · سلامة الاختبارات';
const PHONE = { width: 390, height: 844 };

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

/** The teacher's app at phone width, in one language (the browser's, and the exam integrity language chosen). */
async function teacherPage(browser: Browser, lang: 'ar' | 'en'): Promise<Page> {
  const s = await signIn(MATHS);
  const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: lang === 'ar' ? 'ar-SA' : 'en-US', viewport: PHONE });
  await context.addInitScript(([t, u, l]) => {
    localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', 'admin');
    localStorage.setItem('enara_sa_demo_tour_v1', '{"hidden":true}'); localStorage.setItem('enara_integrity_lang', l);
  }, [s.token, JSON.stringify(s.user), lang] as const);
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('[pageerror similarity]', String(e).slice(0, 400)));
  await page.addLocatorHandler(page.getByRole('button', { name: /Skip tour|تخطّي الجولة/ }), async (b) => { await b.click(); });
  await page.goto(`${ENARA}/`);
  return page;
}
const noSidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

async function createAssessment(teacher: string, title: string, lang: 'ar' | 'en'): Promise<string> {
  const created = await enaraApi.post('/api/assessments', teacher, {
    title, subject: 'العلوم', curriculumId: 'CUR-SA-MATH', assessmentKind: 'quiz', difficulty: 'Easy', duration: 20, status: 'active', maxAttempts: 1, answerReveal: 'after-submit',
    instructions: 'سؤال مكتوب لسيناريو الاختبار الآلي.',
    questions: [{
      id: 'q1', type: 'open-response', text: T[lang].question, modelAnswer: T[lang].modelAnswer, explanation: '',
      rubric: { criteria: [{ id: 'c1', title: lang === 'ar' ? 'الفكرة' : 'Ideas', levels: [{ id: 'l0', label: lang === 'ar' ? 'لم تتحقق' : 'Not yet', points: 0 }, { id: 'l1', label: lang === 'ar' ? 'جزئيًا' : 'Some', points: 2 }, { id: 'l2', label: lang === 'ar' ? 'كاملة' : 'Full', points: 4 }] }] },
    }],
  });
  const assessmentId = (created.assessment ?? created).id as string;
  await enaraApi.post(`/api/assessments/${assessmentId}/publish`, teacher, {});
  return assessmentId;
}

/** The class's assignment list is English: its due dates too, with Western digits, whatever the browser's language. */
async function expectEnglishDates(page: Page) {
  const dues = page.getByTestId('assignment-due');
  await expect(dues).not.toHaveCount(0, { timeout: 30_000 });
  for (const d of await dues.allTextContents()) {
    expect(d, `due date "${d}"`).not.toMatch(/[\u0660-\u0669\u06F0-\u06F9\u0600-\u06FF]/);
    expect(d, `due date "${d}"`).toMatch(/^[A-Z][a-z]{2}\s\d{1,2}(,\s\d{4})?,\s\d{1,2}:\d{2}\s(AM|PM)$/);
  }
}

const ARABIC_DIGITS = /[\u0660-\u0669\u06F0-\u06F9]/;
const flat = (s: string) => s.replace(/[\s\u202f\u00a0]+/g, ' ');
const openAssignment = (page: Page, id: string, title: string) =>
  page.locator(`[data-open="${id}"]`).or(page.getByRole('button', { name: new RegExp(title.replace(/[()]/g, '\\$&')) })).first().click();

/** The assignment's page, with the browser in Arabic: the due time in English, on Riyadh's clock, labelled "Riyadh time"; no
 *  Arabic-Indic digit anywhere on the page. */
async function expectRiyadhDue(page: Page, a: { id: string; title: string; dueAt: string }) {
  await openAssignment(page, a.id, a.title);
  await expect(page.getByText(/Riyadh time/).first()).toBeVisible({ timeout: 30_000 });
  const riyadh = (o: Intl.DateTimeFormatOptions) => flat(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Riyadh', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, ...o }).format(new Date(a.dueAt)));
  const body = flat(await page.locator('body').innerText());
  expect(body).not.toMatch(ARABIC_DIGITS);
  expect(body.includes(riyadh({ year: 'numeric' })) || body.includes(riyadh({})), `due ${riyadh({ year: 'numeric' })} on the page`).toBe(true);
  expect(await noSidewaysScroll(page)).toBeLessThanOrEqual(1);
  await shot(page, '81-06-assignment-riyadh-time-arabic-browser-phone');
}

/** New assignment in the teacher's app (browser in `lang`): the option's block, in English like the form, ticked by default; untick
 *  it when asked; Assign. */
async function assignInApp(page: Page, assessmentTitle: string, title: string, lang: 'ar' | 'en', untick: boolean) {
  await page.goto(`${ENARA}/?page=class-assignments&class=${CLASS}`);
  await page.getByRole('button', { name: 'New assignment' }).click({ timeout: 45_000 });
  const dialog = page.getByRole('dialog', { name: 'New assignment' });
  await dialog.locator('label', { hasText: /^Class/ }).locator('select').selectOption(CLASS);
  await dialog.locator('label', { hasText: /^Assessment \(published\)/ }).locator('select').selectOption({ label: `${assessmentTitle} (v1)` });
  await dialog.locator('label', { hasText: /^Title/ }).locator('input').fill(title);
  const field = dialog.getByTestId('similarity-alerts-field');
  // One language per screen: the form is English, so the option is too, even with the browser and the integrity page in Arabic.
  await expect(field).toHaveAttribute('dir', 'ltr');
  await expect(field).toHaveAttribute('lang', 'en');
  await expect(field).toContainText(OPTION_EN);
  expect(/[؀-ۿ]/.test((await field.textContent()) ?? '')).toBe(false);
  const box = field.getByTestId('similarity-alerts-checkbox');
  await expect(box).toBeChecked();
  if (untick) { await box.uncheck(); await expect(box).not.toBeChecked(); }
  await field.scrollIntoViewIfNeeded();
  expect(await noSidewaysScroll(page)).toBeLessThanOrEqual(1);
  await shot(page, lang === 'ar' ? '81-01-teacher-option-arabic-browser-phone' : '81-02-teacher-option-en-phone');
  await dialog.getByRole('button', { name: 'Assign', exact: true }).click();
  await expect(dialog).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByText(title, { exact: true }).first()).toBeVisible({ timeout: 30_000 });
  await expectEnglishDates(page);
  expect(await noSidewaysScroll(page)).toBeLessThanOrEqual(1);
  if (lang === 'ar') await shot(page, '81-05-class-dates-arabic-browser-phone');
}

const job = () => enaraApi.post('/api/exam-integrity-jobs/mishkat', secrets.maintenanceToken, {});
const simFlags = () => enaraApi.get(`/api/exam-integrity-jobs/mishkat/flags?classId=${CLASS}`, secrets.maintenanceToken)
  .then((r: any) => (r.flags as any[]).filter((f) => f.type === 'semantic_similarity'));

test.describe.serial('81 · exam integrity: nearly identical written answers (semantic_similarity), the teacher\'s option', () => {
  const st: { assessments: Record<string, string>; assignments: Record<string, string> } = { assessments: {}, assignments: {} };

  test('setup: three written-answer assessments for 7A', async () => {
    test.setTimeout(420_000);
    await maintenance('POST', '/full-seed', { action: 'run-saudi', password: secrets.enaraPassword });
    const teacher = await token(MATHS);
    st.assessments.arOn = await createAssessment(teacher, TITLES.arOn, 'ar');
    st.assessments.arOff = await createAssessment(teacher, TITLES.arOff, 'ar');
    st.assessments.en = await createAssessment(teacher, TITLES.en, 'en');
  });

  test('the teacher at phone width: the option in English on the English form (even in an Arabic browser), ticked by default; unticked for the second assignment', async ({ browser }) => {
    test.setTimeout(240_000);
    const ar = await teacherPage(browser, 'ar');
    await assignInApp(ar, TITLES.arOn, TITLES.arOn, 'ar', false);
    const made1 = ((await enaraApi.get(`/api/assignments?classId=${CLASS}`, await token(MATHS))).assignments as any[]).find((a) => a.title === TITLES.arOn);
    await expectRiyadhDue(ar, made1);
    await ar.context().close();
    const en = await teacherPage(browser, 'en');
    await assignInApp(en, TITLES.arOff, TITLES.arOff, 'en', true);

    const teacher = await token(MATHS);
    const list = (await enaraApi.get(`/api/assignments?classId=${CLASS}`, teacher)).assignments as any[];
    const on = list.find((a) => a.title === TITLES.arOn);
    const off = list.find((a) => a.title === TITLES.arOff);
    expect(on).toMatchObject({ similarityAlerts: true });
    expect(off).toMatchObject({ similarityAlerts: false });
    st.assignments.arOn = on.id;
    st.assignments.arOff = off.id;
    // The assignment's page says it is off, in English, with a button to turn it on.
    // Spark design: the row's "Open" button (data-open); classic design: the row itself is a button named by the title.
    await openAssignment(en, off.id, TITLES.arOff);
    const panel = en.getByTestId('similarity-alerts-panel');
    await expect(panel).toHaveAttribute('data-on', 'false', { timeout: 30_000 });
    await expect(panel).toContainText('Alerts for nearly identical written answers: off');
    await expect(panel.getByTestId('similarity-alerts-toggle')).toHaveText('Turn on');
    await en.context().close();

    // The third assignment through the API, with the default.
    const made = await enaraApi.post('/api/assignments', teacher, { classId: CLASS, studentIds: STUDENTS.map((s) => s.id), assessmentId: st.assessments.en, title: TITLES.en, dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), maxAttempts: 1, releasePolicy: 'manual' });
    expect(made).toMatchObject({ similarityAlerts: true });
    st.assignments.en = made.id;
  });

  test('eight learners answer each assignment; STU-SA-008 hands in STU-SA-001\'s answer', async () => {
    test.setTimeout(300_000);
    for (const [k, lang] of [['arOn', 'ar'], ['arOff', 'ar'], ['en', 'en']] as const) {
      for (const s of STUDENTS) {
        const learner = await token(s.email);
        const started = await enaraApi.post(`/api/me/assignments/${st.assignments[k]}/attempts`, learner, {});
        await enaraApi.post(`/api/me/assignments/${st.assignments[k]}/attempts/${started.attempt.id}/submit`, learner, { answers: { q1: T[lang].answers[s.key] } });
      }
    }
  });

  test('the daily job flags exactly the copying pair, high, on the two assignments with the option on; nothing where it is off', async () => {
    test.setTimeout(180_000);
    const run = await job();
    expect(run.mcq_copying.failed).toBe(0);
    expect(run.semantic_similarity.notConfigured).toBeUndefined();
    expect(run.semantic_similarity).toMatchObject({ failed: 0, raised: 4 });
    expect(run.semantic_similarity.skipped.alerts_off).toBeGreaterThanOrEqual(1);
    const list = await simFlags();
    expect(list.map((f) => `${f.assignmentId}:${f.studentId}`).sort()).toEqual([
      `${st.assignments.arOn}:${SOURCE}`, `${st.assignments.arOn}:${COPIER}`, `${st.assignments.en}:${SOURCE}`, `${st.assignments.en}:${COPIER}`,
    ].sort());
    for (const f of list) {
      expect(f).toMatchObject({ source: 'mishkat', strength: 'high', route: 'flag_teacher', status: 'new', detectorVersion: 'sim-e5s-v1' });
      expect(f.evidence.partnerStudentId).toBe(f.studentId === SOURCE ? COPIER : SOURCE);
      expect(typeof f.evidence.partnerName).toBe('string');
      expect(f.evidence.pairs[0]).toMatchObject({ questionNumber: 1, strength: 'high', classAnswers: 8 });
      const json = JSON.stringify(f);
      for (const lang of ['ar', 'en'] as const) for (const text of Object.values(T[lang].answers)) expect(json).not.toContain(text.slice(0, 40));
      for (const s of STUDENTS) { expect(f.reason.ar).not.toContain(s.id); expect(f.reason.en).not.toContain(s.id); }
    }
    const ar = list.find((f) => f.assignmentId === st.assignments.arOn)!;
    expect(ar.reason).toEqual({ ar: REASON_AR, en: 'The written answer to question 1 is near-identical to a classmate\'s answer to the same question.' });
    expect(ar.evidence.pairs[0].lang).toBe('ar');
    const en = list.find((f) => f.assignmentId === st.assignments.en)!;
    expect(en.reason.en).toBe('The written answer to question 1 is much closer in meaning to a classmate\'s answer to the same question than answers in this class usually are to each other.');
  });

  test('the learners see nothing', async () => {
    for (const s of [STUDENTS[0], STUDENTS[7]]) {
      const learner = await token(s.email);
      const mine = JSON.stringify(await enaraApi.get('/api/me/assignments', learner));
      expect(mine).not.toMatch(/similarity|semantic|near-identical|مطابق/);
    }
  });

  test('the teacher at phone width reads the Arabic flag: plain summary first, the numbers under "تفاصيل فنية"', async ({ browser }) => {
    test.setTimeout(180_000);
    const page = await teacherPage(browser, 'ar');
    await page.getByRole('button', { name: 'Menu' }).click({ timeout: 45_000 });
    await page.getByRole('button', { name: PAGE_LINK }).first().click();
    await expect(page.getByTestId('integrity-page')).toHaveAttribute('dir', 'rtl', { timeout: 30_000 });
    await page.getByTestId('integrity-filter-test').selectOption(st.assessments.arOn);
    const rows = page.locator('[data-testid="integrity-flag"][data-type="semantic_similarity"]');
    await expect(rows).toHaveCount(2, { timeout: 30_000 });
    await expect(rows.first()).toContainText('إجابتان مكتوبتان متطابقتان تقريبًا');
    await expect(rows.first()).toContainText(REASON_AR);
    await expect(rows.first()).toContainText('قوي');
    expect(await noSidewaysScroll(page)).toBeLessThanOrEqual(1);

    await rows.first().click();
    await expect(page.getByTestId('integrity-reason')).toHaveText(REASON_AR);
    await expect(page.getByTestId('integrity-sim-summary')).toHaveText(/^السؤال 1: إجابته وإجابة .+ شبه متطابقتين، ونادرًا ما تتقارب إجابتان كُتبت كلٌّ منهما على حدة إلى هذا الحد\.$/);
    const facts = page.getByTestId('integrity-rule-facts').first();
    await expect(facts).toContainText('اطّلع على الإجابتين قبل أن تقرّر');
    await expect(facts).toContainText('لغة الإجابتين');
    await expect(facts).toContainText('العربية');
    await expect(facts).toContainText('عدد الإجابات التي قورنت في الصف');
    // The numbers wait under "تفاصيل فنية", closed.
    const tech = page.getByTestId('integrity-tech');
    await expect(tech.getByText('درجة التقارب')).toBeHidden();
    // In Arabic the page uses an Arabic font, and the space before the classmate's name (isolated in <bdi>) is a full space, as
    // wide as the one after "السؤال 1:" (it used to all but vanish: "وإجابةراكان").
    await page.evaluate(async () => { await document.fonts.load("16px 'IBM Plex Sans Arabic'", 'إجابة'); await document.fonts.ready; });
    expect(await page.getByTestId('integrity-page').evaluate((el) => getComputedStyle(el).fontFamily)).toContain('IBM Plex Sans Arabic');
    const gap = await page.getByTestId('integrity-sim-summary').evaluate((p) => {
      const bdi = p.querySelector('bdi');
      const before = bdi?.previousSibling;
      if (!bdi || !before || before.nodeType !== Node.TEXT_NODE) return null;
      const text = before.textContent ?? '';
      const width = (i: number) => { const r = document.createRange(); r.setStart(before, i); r.setEnd(before, i + 1); return r.getBoundingClientRect().width; };
      return { endsWithSpace: text.endsWith(' '), boundary: width(text.length - 1), normal: width(text.indexOf(' ')), font: document.fonts.check("16px 'IBM Plex Sans Arabic'", 'إ') };
    });
    console.log('[similarity] space before the name', JSON.stringify(gap));
    expect(gap).not.toBeNull();
    expect(gap!.endsWithSpace).toBe(true);
    expect(gap!.font).toBe(true);
    expect(gap!.normal).toBeGreaterThan(2);
    expect(gap!.boundary).toBeGreaterThanOrEqual(gap!.normal * 0.9);
    await page.getByTestId('integrity-reason').scrollIntoViewIfNeeded();
    expect(await noSidewaysScroll(page)).toBeLessThanOrEqual(1);
    await shot(page, '81-03-integrity-flag-ar-phone');
    await tech.getByText('تفاصيل فنية').click();
    await expect(tech).toContainText('درجة التقارب');
    await expect(tech).toContainText('التنبيه من 0.29');
    await expect(tech).toContainText('تشابه المعنى (جيب التمام)');
    await tech.scrollIntoViewIfNeeded();
    expect(await noSidewaysScroll(page)).toBeLessThanOrEqual(1);
    await shot(page, '81-04-integrity-flag-ar-phone-details');
    await page.context().close();
  });

  test('running the job again changes nothing (one flag per attempt, updated in place)', async () => {
    const before = await simFlags();
    const run = await job();
    expect(run.semantic_similarity.failed).toBe(0);
    const after = await simFlags();
    expect(after.map((f) => `${f.attemptId}:${f.strength}`).sort()).toEqual(before.map((f) => `${f.attemptId}:${f.strength}`).sort());
  });
});
