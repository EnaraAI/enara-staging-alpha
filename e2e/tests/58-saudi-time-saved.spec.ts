import { test, expect, request } from '@playwright/test';
import { enaraApi, maintenance } from '../lib/enara';
import { ENARA, secrets } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 58: time saved (Saudi pack PR 8; LMS_SA_TIMESAVED_SCHOOLS=SA-RIYADH-DEMO, as on lms-test). The maths teacher prepares and
// saves a lesson: the time from opening it to saving it is recorded (capped). She answers the monthly question. The school admin's
// dashboard shows the task against the school's manual-time estimate (labelled as an estimate) and exports the case study as CSV.
const TEACHER = 'noura.alotaibi@riyadh.school.enara.app';
const ADMIN = 'admin@riyadh.school.enara.app';

test.describe.serial('58 · Saudi pack: time saved', () => {
  test('a saved lesson is timed; the monthly question; the admin\'s dashboard and CSV', async ({ browser }) => {
    test.setTimeout(240_000);
    await maintenance('POST', '/full-seed', { action: 'run-saudi', password: secrets.enaraPassword });
    const signIn = (email: string) => enaraApi.post<{ token: string; user: Record<string, unknown> }>('/api/auth/login', '', { email, password: secrets.enaraPassword });
    const teacher = await signIn(TEACHER);
    const admin = await signIn(ADMIN);
    const before = await enaraApi.get('/api/sa/time/dashboard?month=all', admin.token);
    const lesson = await enaraApi.post('/api/sa/lessons', teacher.token, { curriculumId: 'CUR-SA-MATH', title: 'ترتيب الأعداد الصحيحة', lessonId: 'CUR-SA-MATH-L2' });

    const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'ar-SA' });
    await context.addInitScript(([t, u]) => { localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', 'admin'); localStorage.setItem('enara_sa_demo_tour_v1', '{"hidden":true}'); }, [teacher.token, JSON.stringify(teacher.user)] as const);
    const page = await context.newPage();
    page.on('pageerror', (e) => console.log('[pageerror saudi time]', String(e).slice(0, 400)));
    const started = page.waitForResponse((r) => r.url().includes('/sa/time/start') && r.status() === 201, { timeout: 45_000 });
    await page.goto(`${ENARA}/sa/lessons/${lesson.id}`);
    await started;
    await page.getByTestId('sa-lesson-input-warmup').fill('نشاط ترتيب درجات حرارة مدن المملكة في الشتاء');
    const done = page.waitForResponse((r) => /\/sa\/time\/[^/]+\/done/.test(r.url()) && r.status() === 200, { timeout: 30_000 });
    await page.getByTestId('sa-lesson-save').click();
    const rec = await (await done).json();
    expect(rec).toMatchObject({ baseline: 45 });
    expect(rec.minutes).toBeGreaterThanOrEqual(1);

    await page.goto(`${ENARA}/sa/time`);
    await expect(page.getByTestId('sa-time')).toBeVisible({ timeout: 45_000 });
    const survey = page.getByTestId('sa-time-survey');
    if (await survey.isVisible()) { await page.getByTestId('sa-survey-1to2').click(); await expect(survey).toHaveCount(0, { timeout: 30_000 }); }
    await shot(page, 'saudi-58-01-teacher');
    await context.close();

    const after = await enaraApi.get('/api/sa/time/dashboard?month=all', admin.token);
    expect(after.totals.done).toBe(before.totals.done + 1);
    expect(after.tasks.find((t: { task: string }) => t.task === 'lesson_plan').baseline).toBe(45);
    expect(after.note).toContain('تقديرات');
    expect(after.survey.answers).toBeGreaterThanOrEqual(1);
    const api = await request.newContext({ baseURL: ENARA, ignoreHTTPSErrors: true });
    const csv = await api.get('/api/sa/time/export.csv?month=all', { headers: { Authorization: `Bearer ${admin.token}` } });
    expect(csv.status()).toBe(200);
    const text = await csv.text();
    expect(text).toContain('تحضير درس');
    expect(text).toContain('نورة العتيبي');
    await api.dispose();

    const ac = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'ar-SA' });
    await ac.addInitScript(([t, u]) => { localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', 'admin'); localStorage.setItem('enara_sa_demo_tour_v1', '{"hidden":true}'); }, [admin.token, JSON.stringify(admin.user)] as const);
    const ap = await ac.newPage();
    await ap.goto(`${ENARA}/sa/time`);
    await expect(ap.getByTestId('sa-time-tasks')).toContainText('تحضير درس', { timeout: 45_000 });
    await expect(ap.getByTestId('sa-time-csv')).toBeVisible();
    await shot(ap, 'saudi-58-02-dashboard');
    await ap.emulateMedia({ media: 'print' });
    const pdf = await ap.pdf({ format: 'A4', printBackground: true });
    expect(pdf.subarray(0, 4).toString('latin1')).toBe('%PDF');
    await ac.close();
  });
});
