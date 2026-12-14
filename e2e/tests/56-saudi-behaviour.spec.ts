import { test, expect } from '@playwright/test';
import { enaraApi, maintenance } from '../lib/enara';
import { ENARA, secrets } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 56: behaviour notes (Saudi pack PR 6; LMS_SA_BEHAVIOUR_SCHOOLS=SA-RIYADH-DEMO, as on lms-test). The maths teacher notes a
// learner from the fixed list; a comment about family is refused. The principal (school admin) sees the periodic report (academic +
// behaviour) for the whole school and prints it; the learner's parent report now shows behaviour.
const TEACHER = 'noura.alotaibi@riyadh.school.enara.app';
const ADMIN = 'admin@riyadh.school.enara.app';
const LEARNER = 'STU-SA-003';

test.describe.serial('56 · Saudi pack: behaviour notes and the periodic report', () => {
  test('a note from the list; a family comment refused; the principal\'s report; behaviour in the parent report', async ({ browser }) => {
    test.setTimeout(240_000);
    await maintenance('POST', '/full-seed', { action: 'run-saudi', password: secrets.enaraPassword });
    const signIn = (email: string) => enaraApi.post<{ token: string; user: Record<string, unknown> }>('/api/auth/login', '', { email, password: secrets.enaraPassword });
    const teacher = await signIn(TEACHER);
    const open = async (u: { token: string; user: Record<string, unknown> }, path: string) => {
      const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'ar-SA' });
      await context.addInitScript(([t, uu]) => { localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', uu); localStorage.setItem('enara_ui_role', 'admin'); localStorage.setItem('enara_sa_demo_tour_v1', '{"hidden":true}'); }, [u.token, JSON.stringify(u.user)] as const);
      const page = await context.newPage();
      page.on('pageerror', (e) => console.log('[pageerror saudi behaviour]', String(e).slice(0, 400)));
      await page.goto(`${ENARA}${path}`);
      return { context, page };
    };
    const before = await enaraApi.get(`/api/sa/behaviour/students/${LEARNER}`, teacher.token);

    const t = await open(teacher, '/sa/behaviour');
    await expect(t.page.getByTestId('sa-behaviour')).toBeVisible({ timeout: 45_000 });
    await t.page.getByTestId('sa-beh-student').selectOption(LEARNER);
    await t.page.getByTestId('sa-beh-comment').fill('مشكلة في الأسرة');
    await t.page.getByTestId('sa-beh-participation').click();
    await expect(t.page.getByTestId('sa-beh-msg')).toContainText('الصحة أو الأسرة');
    await t.page.getByTestId('sa-beh-comment').fill('حل مسألة التحدي أمام زملائه');
    await t.page.getByTestId('sa-beh-participation').click();
    await expect(t.page.getByTestId('sa-beh-msg')).toHaveText('سُجّلت: مشاركة فاعلة في الحصة');
    await expect(t.page.getByTestId('sa-beh-history')).toContainText('حل مسألة التحدي أمام زملائه');
    await shot(t.page, 'saudi-56-01-note');
    const after = await enaraApi.get(`/api/sa/behaviour/students/${LEARNER}`, teacher.token);
    expect(after.mark.positive).toBe(before.mark.positive + 1);
    await t.context.close();

    const admin = await signIn(ADMIN);
    const a = await open(admin, '/sa/behaviour');
    await a.page.getByTestId('sa-beh-tab-report').click();
    const table = a.page.getByTestId('sa-beh-table');
    await expect(table).toBeVisible({ timeout: 30_000 });
    await expect(table.locator('tbody tr')).toHaveCount(33); // with v13's test learner
    await expect(a.page.getByTestId('sa-beh-report')).toContainText('رسمي جزئياً'); // 80 + 20 official (PR 10); points per note ENARA's
    await shot(a.page, 'saudi-56-02-report');
    await a.page.emulateMedia({ media: 'print' });
    await expect(a.page.getByTestId('sa-beh-print')).toBeHidden();
    const pdf = await a.page.pdf({ format: 'A4', printBackground: true });
    expect(pdf.subarray(0, 4).toString('latin1')).toBe('%PDF');
    await a.context.close();

    // The parent report now carries behaviour.
    const r = await enaraApi.get(`/api/sa/parent-report/${LEARNER}`, teacher.token);
    expect(r.report.behaviour).toMatchObject({ positive: after.mark.positive, max: 100 });
    expect(r.report.behaviour.highlights).toContain('مشاركة فاعلة في الحصة');
  });
});
