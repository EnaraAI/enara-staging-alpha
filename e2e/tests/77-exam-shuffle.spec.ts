import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { enaraApi, enaraUiSession, login, seedEmail } from '../lib/enara';
import { ENARA, secrets } from '../lib/env';
import { readState, saveState, shot } from '../lib/state';

// Scenario 77 (anti-cheating step 6, docs/lms/EXAM_SHUFFLE.md; LMS_EXAM_SHUFFLE_ENABLED on, as on lms-test):
//   1. The teacher's New assignment has "A different order for each student", ticked by default for written answers; the
//      assignment page says so.
//   2. Two students see the questions and the choices in different orders. "True / False" and "All of the above" / "كل ما
//      سبق" keep their place.
//   3. Reload and resume on another device: the same order, and the saved answers are still chosen.
//   4. Grading is right whatever the order, in English and Arabic: one student answers all right (6 / 6), the other only
//      the Arabic questions right (2 / 6), with the Arabic UI.
const RUN = Date.now();
const CLASS = 'LT-C-SCI-8A'; // teacher.a2, curriculum LT-CUR-SCI-A
const A = { id: 'LT-S-A16', key: 'lt-s-a16' };
const B = { id: 'LT-S-A17', key: 'lt-s-a17' };
const TITLE = `E2E shuffle quiz ${RUN}`;
const ASSIGNMENT = `E2E different order ${RUN}`;
const mc = (id: string, text: string, options: string[], correctAnswer: string) => ({ id, type: 'multiple-choice', text, options, correctAnswer, explanation: '', points: 1 });
const QUESTIONS = [
  mc('q1', 'Water boils at sea level at…', ['50 °C', '100 °C', '150 °C', '200 °C'], '100 °C'),
  mc('q2', 'ما الحالة التي يكون عليها الثلج؟', ['سائلة', 'صلبة', 'غازية', 'بلازما'], 'صلبة'),
  mc('q3', 'Which is a mammal?', ['Shark', 'Whale', 'Trout', 'All of the above'], 'Whale'),
  mc('q4', 'أيّ مما يلي من الثدييات؟', ['القرش', 'الحوت', 'السلمون', 'كل ما سبق'], 'الحوت'),
  { id: 'q5', type: 'true-false', text: 'The Sun is a star.', options: ['True', 'False'], correctAnswer: 'True', explanation: '', points: 1 },
  mc('q6', 'Plants make food by…', ['photosynthesis', 'respiration', 'digestion', 'evaporation'], 'photosynthesis'),
];
const RIGHT: Record<string, string> = Object.fromEntries(QUESTIONS.map((q) => [q.text, q.correctAnswer]));
// Student B: the two Arabic questions right, the four others wrong.
const B_PICKS: Record<string, string> = {
  [QUESTIONS[0].text]: '50 °C', [QUESTIONS[1].text]: 'صلبة', [QUESTIONS[2].text]: 'All of the above',
  [QUESTIONS[3].text]: 'الحوت', [QUESTIONS[4].text]: 'False', [QUESTIONS[5].text]: 'digestion',
};

async function student(browser: Browser, key: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1366, height: 900 }, deviceScaleFactor: 1 });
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

/** The questions as the page shows them, in order: the question text and its choices. */
async function shown(page: Page): Promise<{ text: string; options: string[] }[]> {
  return page.locator('fieldset').evaluateAll((sets) => sets.map((f) => ({
    text: (f.querySelector('p.font-semibold')?.textContent ?? '').replace(/^\s*\d+\.\s*/, '').trim(),
    options: [...f.querySelectorAll('label span')].map((s) => (s.textContent ?? '').trim()),
  })));
}
/** Opens the assignment and starts (or continues) it. The page follows the student's language (Arabic for student B). */
async function openExam(page: Page, id: string) {
  await page.goto(`${ENARA}/?exam=${id}`);
  await expect(page.getByRole('heading', { name: ASSIGNMENT })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: /^(Start|Continue|ابدأ|متابعة)$/ }).click();
  await expect(page.getByText(/\d+ of 6 answered|أُجيب عن \d+ من 6/)).toBeVisible({ timeout: 30_000 });
}
const choose = (page: Page, questionText: string, option: string) =>
  page.locator('fieldset').filter({ hasText: questionText }).getByLabel(option, { exact: true }).check();
/** "Save", and the server has the answers (PUT …/draft answered 200). */
async function save(page: Page) {
  const saved = page.waitForResponse((r) => /\/draft$/.test(new URL(r.url()).pathname) && r.request().method() === 'PUT' && r.status() === 200);
  await page.getByRole('button', { name: /^(Save|حفظ)$/ }).click();
  await saved;
}
const chosen = (page: Page, questionText: string, option: string) =>
  page.locator('fieldset').filter({ hasText: questionText }).getByLabel(option, { exact: true });

function checkKeptPlaces(order: { text: string; options: string[] }[]) {
  const by = (t: string) => order.find((q) => q.text === t)!;
  expect(by(QUESTIONS[4].text).options).toEqual(['True', 'False']);
  expect(by(QUESTIONS[2].text).options.at(-1)).toBe('All of the above');
  expect(by(QUESTIONS[3].text).options.at(-1)).toBe('كل ما سبق');
  // Same questions and the same choices, never a different set.
  expect(order.map((q) => q.text).sort()).toEqual(QUESTIONS.map((q) => q.text).sort());
  for (const q of order) expect([...q.options].sort()).toEqual([...QUESTIONS.find((x) => x.text === q.text)!.options].sort());
}

test.describe.serial('77 · a different order for each student: grading unchanged (English and Arabic), same order on reload and resume', () => {
  test('setup: two students in Science 8A and a published quiz (English and Arabic questions)', async () => {
    const admin = await login('admin.a');
    for (const s of [A, B]) await enaraApi.post(`/api/multi-class/students/${s.id}/enrollments`, admin, { scope: 'class', targetId: CLASS }, [200, 201, 409]);
    const teacher = await login('teacher.a2');
    const a = await enaraApi.post('/api/assessments', teacher, {
      title: TITLE, subject: 'Science', curriculumId: 'LT-CUR-SCI-A', assessmentKind: 'quiz', difficulty: 'Easy', duration: 10,
      status: 'active', lifecycle: 'published', maxAttempts: 1, answerReveal: 'after-submit', questions: QUESTIONS,
    });
    saveState({ shuffle: { assessmentId: (a.assessment ?? a).id } });
  });

  test('the teacher: "A different order for each student" is ticked by default in New assignment; the page says so', async ({ browser }) => {
    const s = readState();
    const { page, context } = await enaraUiSession(browser, 'teacher.a2');
    await page.goto(`${ENARA}/?page=class-assignments&class=${CLASS}`);
    await expect(page.getByRole('heading', { name: 'Class assignments' })).toBeVisible();
    const skip = page.getByRole('button', { name: /Skip tour|تخطّي الجولة/ });
    if (await skip.waitFor({ state: 'visible', timeout: 4_000 }).then(() => true, () => false)) await skip.click().catch(() => { /* the handler closed it */ });
    await expect(skip).toHaveCount(0);
    await page.getByRole('button', { name: 'New assignment' }).click();
    const dialog = page.getByRole('dialog', { name: 'New assignment' });
    await dialog.locator('label', { hasText: /^Class/ }).locator('select').selectOption(CLASS);
    await dialog.locator('label', { hasText: /^Assessment \(published\)/ }).locator('select').selectOption({ label: `${TITLE} (v1)` });
    await dialog.locator('label', { hasText: /^Title/ }).locator('input').fill(ASSIGNMENT);
    const field = dialog.getByTestId('shuffle-order-field');
    await expect(field).toContainText('A different order for each student');
    await expect(field.getByRole('checkbox')).toBeChecked();
    // Written answers only: a conversation exam does not offer it.
    const format = dialog.locator('label', { hasText: /^How students answer/ }).locator('select');
    await format.selectOption('conversation');
    await expect(field).toHaveCount(0);
    await format.selectOption('written');
    await expect(dialog.getByTestId('shuffle-order-field').getByRole('checkbox')).toBeChecked();
    await dialog.getByTestId('shuffle-order-field').scrollIntoViewIfNeeded();
    await shot(page, '77-teacher-shuffle-option');
    await dialog.getByRole('button', { name: 'Assign', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const teacher = await login('teacher.a2');
    const created = ((await enaraApi.get(`/api/assignments?classId=${CLASS}`, teacher)).assignments as any[]).find((x) => x.title === ASSIGNMENT);
    expect(created).toMatchObject({ shuffleOrder: true });
    await page.getByRole('button', { name: new RegExp(ASSIGNMENT) }).first().click();
    await expect(page.getByTestId('shuffle-order-panel')).toContainText('Question order: different for each student');
    await page.getByTestId('shuffle-order-panel').scrollIntoViewIfNeeded();
    await shot(page, '77-teacher-shuffle-panel');
    saveState({ shuffle: { ...s.shuffle, id: created.id } });
    await context.close();
  });

  test('student A (English UI): its own order; half answered and saved; reload: same order and answers; all right: 6 / 6', async ({ browser }) => {
    const s = readState();
    const tA = await login(A.key);
    await enaraApi.put('/api/me/ui-language', tA, { language: 'en' });
    const { page, context } = await student(browser, A.key);
    await openExam(page, s.shuffle.id);
    const order = await shown(page);
    checkKeptPlaces(order);
    for (const q of order.slice(0, 3)) await choose(page, q.text, RIGHT[q.text]);
    await save(page);
    await shot(page, '77-student-a-order');
    await page.reload();
    await openExam(page, s.shuffle.id);
    expect(await shown(page)).toEqual(order);
    for (const q of order.slice(0, 3)) await expect(chosen(page, q.text, RIGHT[q.text])).toBeChecked();
    for (const q of order.slice(3)) await choose(page, q.text, RIGHT[q.text]);
    await expect(page.getByText('6 of 6 answered')).toBeVisible();
    await page.getByRole('button', { name: 'Submit', exact: true }).first().click();
    await page.getByRole('dialog').getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Your submission' })).toBeVisible({ timeout: 60_000 });
    const mine = await enaraApi.get(`/api/me/assignments/${s.shuffle.id}`, tA);
    const resultPath = `/api/me/assignments/${s.shuffle.id}/attempts/${mine.attempts[0].attemptId}/result`;
    await expect.poll(async () => (await enaraApi.get(resultPath, tA)).released, { timeout: 90_000 }).toBe(true);
    expect(await enaraApi.get(resultPath, tA)).toMatchObject({ totalPoints: 6, maxPoints: 6 });
    saveState({ shuffle: { ...s.shuffle, orderA: order } });
    await context.close();
  });

  test('student B (Arabic UI): another order; resumes on a second device with the same order and answers; Arabic right only: 2 / 6', async ({ browser }) => {
    const s = readState();
    const tB = await login(B.key);
    await enaraApi.put('/api/me/ui-language', tB, { language: 'ar' });
    try {
      const first = await student(browser, B.key);
      await openExam(first.page, s.shuffle.id);
      const order = await shown(first.page);
      checkKeptPlaces(order);
      // Another attempt, another order (6 questions and their choices: the same order by chance is far below one in a million).
      expect(order).not.toEqual(s.shuffle.orderA);
      for (const q of order.slice(0, 2)) await choose(first.page, q.text, B_PICKS[q.text]);
      await save(first.page);
      await shot(first.page, '77-student-b-order-ar');
      await first.context.close();
      // A second device (a new sign-in): the same order, the saved answers still chosen.
      const second = await student(browser, B.key);
      await openExam(second.page, s.shuffle.id);
      expect(await shown(second.page)).toEqual(order);
      for (const q of order.slice(0, 2)) await expect(chosen(second.page, q.text, B_PICKS[q.text])).toBeChecked();
      for (const q of order.slice(2)) await choose(second.page, q.text, B_PICKS[q.text]);
      // The Arabic UI: the student's test page is in Arabic (anti-cheating step 2).
      await second.page.getByRole('button', { name: 'تسليم', exact: true }).first().click();
      await second.page.getByRole('dialog').getByRole('button', { name: 'تسليم', exact: true }).click();
      await expect(second.page.getByRole('heading', { name: 'تسليمك' })).toBeVisible({ timeout: 60_000 });
      const mine = await enaraApi.get(`/api/me/assignments/${s.shuffle.id}`, tB);
      const resultPath = `/api/me/assignments/${s.shuffle.id}/attempts/${mine.attempts[0].attemptId}/result`;
      await expect.poll(async () => (await enaraApi.get(resultPath, tB)).released, { timeout: 90_000 }).toBe(true);
      const result = await enaraApi.get(resultPath, tB);
      expect(result).toMatchObject({ totalPoints: 2, maxPoints: 6 });
      // Exactly the two Arabic questions were right.
      const right = (result.answers as any[]).filter((x) => x.points === 1).map((x) => x.questionId).sort();
      expect(right).toEqual(['q2', 'q4']);
      await second.context.close();
    } finally {
      await enaraApi.put('/api/me/ui-language', tB, { language: 'en' }).catch(() => undefined);
    }
  });
});
