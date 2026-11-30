import { test, expect } from '@playwright/test';
import { enaraApi, maintenance } from '../lib/enara';
import { ENARA, secrets } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 53: table of specifications (Saudi pack PR 3; LMS_SA_SPEC_SCHOOLS=SA-RIYADH-DEMO, as on lms-test). The maths teacher of the
// Saudi school makes a table (the subject's objectives x the six Bloom levels, with weights), saves it, and builds the test from it:
// the generator fills each cell from the school's own questions (no model in this stack), shows the coverage and warns about what is
// missing. The test is saved as a draft; the table prints.
const TEACHER = 'noura.alotaibi@riyadh.school.enara.app';

test.describe.serial('53 · Saudi pack: a test built from a table of specifications', () => {
  test('table -> save -> build -> draft test with coverage; printable', async ({ browser }) => {
    test.setTimeout(240_000);
    await maintenance('POST', '/full-seed', { action: 'run-saudi', password: secrets.enaraPassword });
    const login = await enaraApi.post<{ token: string; user: Record<string, unknown> }>('/api/auth/login', '', { email: TEACHER, password: secrets.enaraPassword });
    const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'ar-SA' });
    await context.addInitScript(([t, u]) => { localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', 'admin'); }, [login.token, JSON.stringify(login.user)] as const);
    const page = await context.newPage();
    page.on('pageerror', (e) => console.log('[pageerror saudi spec]', String(e).slice(0, 400)));

    await page.goto(`${ENARA}/sa/spec`);
    await expect(page.getByTestId('sa-spec-list')).toBeVisible({ timeout: 45_000 });
    await page.getByTestId('sa-spec-new').click();
    await expect(page.getByTestId('sa-spec-table')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('sa-spec-table')).toContainText('تذكر');
    await expect(page.getByTestId('sa-spec-table')).toContainText('تقويم');
    await page.getByTestId('sa-spec-title').fill('اختبار الفترة الثانية: الأعداد الصحيحة');
    await page.getByTestId('sa-spec-total-input').fill('16');
    await expect(page.getByTestId('sa-spec-total')).toHaveText('16', { timeout: 30_000 });
    await page.getByTestId('sa-topic-weight-0').fill('2'); // the first objective counts twice
    await expect(page.getByTestId('sa-spec-total')).toHaveText('16');
    await shot(page, 'saudi-53-01-table');
    await page.getByTestId('sa-spec-save').click();
    await expect(page).toHaveURL(/\/sa\/spec\/sas_[0-9a-f]+$/, { timeout: 30_000 });
    const specId = page.url().split('/').pop()!;

    await page.getByTestId('sa-spec-build').click();
    await expect(page.getByTestId('sa-spec-result')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('sa-spec-coverage')).toContainText('التغطية');
    const d = await enaraApi.get(`/api/sa/spec/${specId}`, login.token);
    expect(d.spec.build.total).toBe(16);
    expect(d.test.lifecycle).toBe('draft');
    expect(d.test.questions.length).toBe(d.spec.build.filled);
    expect(d.spec.topics[0].weight).toBe(2);
    // Each question sits in a cell of the table, never more than the cell asks for.
    d.spec.topics.forEach((t: { objectiveId: string }, i: number) => d.spec.levels.forEach((l: { level: number }, j: number) => {
      const n = d.test.questions.filter((q: { objectiveId: string; level: number }) => q.objectiveId === t.objectiveId && q.level === l.level).length;
      expect(n).toBeLessThanOrEqual(d.table.cells[i][j].items);
    }));
    if (d.spec.build.coveragePct < 100) await expect(page.getByTestId('sa-spec-warning')).toContainText('تنبيه التغطية');
    await shot(page, 'saudi-53-02-built');

    await page.emulateMedia({ media: 'print' });
    await expect(page.getByTestId('sa-spec-build')).toBeHidden();
    await expect(page.getByTestId('sa-spec-table')).toBeVisible();
    const pdf = await page.pdf({ format: 'A4', printBackground: true });
    expect(pdf.subarray(0, 4).toString('latin1')).toBe('%PDF');
    await context.close();
  });
});
