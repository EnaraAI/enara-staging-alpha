import { test, expect } from '@playwright/test';
import { enaraApi, maintenance } from '../lib/enara';
import { ENARA, secrets } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 52: test analysis and plans (Saudi pack PR 2; LMS_SA_ANALYSIS_SCHOOLS=SA-RIYADH-DEMO, as on lms-test). The maths teacher of
// the Saudi school opens the analysis of the end-of-term test: mastery per objective, missed skills, the five levels (counts and
// percentages). She drafts the remedial plan (no model in this stack: the draft comes from the template), edits and approves it; the
// group's missed objectives reach each learner's "errors to work on" (the tutor's list). The report prints, right to left, with the
// school's name.
const TEACHER = 'noura.alotaibi@riyadh.school.enara.app';
const TEST = 'AS-SA-MATH-1';

test.describe.serial('52 · Saudi pack: test analysis and remedial plans', () => {
  test('the report renders for the Saudi school; a plan is drafted, edited, approved and reaches the learners', async ({ browser }) => {
    test.setTimeout(240_000);
    await maintenance('POST', '/full-seed', { action: 'run-saudi', password: secrets.enaraPassword });
    const login = await enaraApi.post<{ token: string; user: Record<string, unknown> }>('/api/auth/login', '', { email: TEACHER, password: secrets.enaraPassword });
    const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'ar-SA' });
    await context.addInitScript(([t, u]) => { localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', 'admin'); }, [login.token, JSON.stringify(login.user)] as const);
    const page = await context.newPage();
    page.on('pageerror', (e) => console.log('[pageerror saudi analysis]', String(e).slice(0, 400)));

    await page.goto(`${ENARA}/sa/analysis`);
    await expect(page.getByTestId('sa-analysis-list')).toBeVisible({ timeout: 45_000 });
    await page.getByTestId(`sa-open-${TEST}`).click();
    await expect(page).toHaveURL(new RegExp(`/sa/analysis/${TEST}$`));
    const report = page.getByTestId('sa-report');
    await expect(report).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('sa-app')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByTestId('sa-print-head')).toContainText('مدارس الرياض الأهلية (تجريبية)');
    await expect(page.getByTestId('sa-kpi-students')).toHaveText('24');
    for (const key of ['excellent', 'very_good', 'good', 'acceptable', 'weak']) await expect(page.getByTestId(`sa-level-row-${key}`)).toBeVisible();
    await expect(page.getByTestId('sa-levels-table')).toContainText('قابلة للتعديل من المدرسة');
    await expect(page.getByTestId('sa-objectives')).toContainText('جمع الأعداد الصحيحة وطرحها');
    await expect(page.getByTestId('sa-missed')).toBeVisible();
    const api = await enaraApi.get(`/api/sa/analysis/${TEST}`, login.token);
    expect(api.levels.reduce((s: number, l: { count: number }) => s + l.count, 0)).toBe(24);
    await shot(page, 'saudi-52-01-report');

    // The remedial plan: draft (template here), edit, approve.
    const remedial = page.getByTestId('sa-group-remedial');
    if (await page.getByTestId('sa-plan-draft-remedial').isVisible()) {
      await page.getByTestId('sa-plan-draft-remedial').click();
      await expect(page.getByTestId('sa-plan-status-remedial')).toHaveText('مسودة', { timeout: 30_000 });
      await expect(remedial).toContainText('خطة علاجية في مادة الرياضيات');
      await remedial.getByTestId('sa-plan-goals').fill('أن يجمع الطالب الأعداد الصحيحة ويطرحها دون أخطاء\nأن يحل الطالب معادلة ذات خطوة واحدة');
      await remedial.getByTestId('sa-plan-save').click();
      await expect(remedial).toContainText('أن يحل الطالب معادلة ذات خطوة واحدة', { timeout: 30_000 });
      await shot(page, 'saudi-52-02-draft');
      await page.getByTestId('sa-plan-approve-remedial').click();
    }
    await expect(page.getByTestId('sa-plan-status-remedial')).toHaveText('خطة معتمدة', { timeout: 30_000 });

    // Each learner of the group has the plan's missed objectives on their errors to work on, usable by the tutor now.
    const after = await enaraApi.get(`/api/sa/analysis/${TEST}`, login.token);
    const group = after.groups.find((g: { kind: string }) => g.kind === 'remedial');
    expect(group.plan.status).toBe('approved');
    const learner = group.students[0].id;
    const errs = await enaraApi.get(`/api/learning/students/${learner}/errors-to-work-on`, login.token);
    const planned = errs.errors.filter((e: { errorCode: string }) => e.errorCode === 'teacher_plan');
    expect(planned.length).toBeGreaterThan(0);
    expect(planned.every((e: { waitingForRelease: boolean; status: string }) => !e.waitingForRelease && e.status === 'open')).toBe(true);

    // Print: the controls disappear, the header with the school's name stays; the browser makes an A4 PDF.
    await page.emulateMedia({ media: 'print' });
    await expect(page.getByTestId('sa-print')).toBeHidden();
    await expect(page.getByTestId('sa-print-head')).toBeVisible();
    const pdf = await page.pdf({ format: 'A4', printBackground: true });
    expect(pdf.subarray(0, 4).toString('latin1')).toBe('%PDF');
    await shot(page, 'saudi-52-03-print');
    await context.close();
  });
});
