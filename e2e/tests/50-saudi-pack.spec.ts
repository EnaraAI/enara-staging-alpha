import { test, expect, request } from '@playwright/test';
import { enaraApi, login, maintenance } from '../lib/enara';
import { ENARA, secrets } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 50: the Saudi pack loads (docs/saudi/SAUDI_PACK.md; LMS_SA_PACK_SCHOOLS=SA-RIYADH-DEMO, as on lms-test). The Saudi school
// is written by the maintenance seed; its admin opens /sa, sees the school's settings in Arabic, right to left, with the editable
// defaults (two semesters, 40/20/40, five classification levels), and saves a change. Other schools get 404.
const SCHOOL = 'مدارس الرياض الأهلية (تجريبية)';
const ADMIN = 'admin@riyadh.school.enara.app';
const TEACHER = 'noura.alotaibi@riyadh.school.enara.app';

async function signIn(email: string) {
  return enaraApi.post<{ token: string; user: Record<string, unknown> }>('/api/auth/login', '', { email, password: secrets.enaraPassword });
}

test.describe.serial('50 · Saudi pack: the Saudi school and its settings', () => {
  test('the seed writes the school; only it has the pack', async () => {
    test.setTimeout(120_000);
    const out = await maintenance('POST', '/full-seed', { action: 'run-saudi', password: secrets.enaraPassword });
    expect(out).toMatchObject({ school: 'SA-RIYADH-DEMO' });
    expect(out.batch).toMatch(/^saudi-v\d+$/); // the current Saudi batch (bumped when the demo data changes)
    expect(out.counts.students).toBe(33); // 32 learners and v13's test learner (trial class 7T)
    expect(JSON.stringify(out)).not.toContain(secrets.enaraPassword);
    expect(await maintenance('POST', '/full-seed', { action: 'ensure-saudi' })).toMatchObject({ ran: false });

    const admin = await signIn(ADMIN);
    const st = await enaraApi.get('/api/sa/status', admin.token);
    expect(st).toMatchObject({ school: { id: 'SA-RIYADH-DEMO', name: SCHOOL }, features: { pack: true } });
    const teacher = await signIn(TEACHER);
    const cfg = await enaraApi.get('/api/sa/config', teacher.token);
    expect(cfg).toMatchObject({ canEdit: false, config: { country: 'SA', passMark: 50 } });
    expect(cfg.config.semesters).toHaveLength(2);

    // Another school's admin: the pack does not exist for them.
    const other = await request.newContext({ baseURL: ENARA, ignoreHTTPSErrors: true });
    expect((await other.get('/api/sa/status', { headers: { Authorization: `Bearer ${await login('admin.a')}` } })).status()).toBe(404);
    await other.dispose();
  });

  test('the admin opens /sa: Arabic, right to left, editable defaults; a change is saved', async ({ browser }) => {
    test.setTimeout(180_000);
    const admin = await signIn(ADMIN);
    const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'ar-SA' });
    await context.addInitScript(([t, u]) => { localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', 'admin'); localStorage.setItem('enara_sa_demo_tour_v1', '{"hidden":true}'); }, [admin.token, JSON.stringify(admin.user)] as const);
    const page = await context.newPage();
    page.on('pageerror', (e) => console.log('[pageerror saudi]', String(e).slice(0, 400)));
    await page.goto(`${ENARA}/sa/settings`);

    const app = page.getByTestId('sa-app');
    await expect(app).toHaveAttribute('dir', 'rtl', { timeout: 45_000 });
    await expect(page.getByTestId('sa-school-name')).toHaveText(SCHOOL);
    await expect(page.getByTestId('sa-settings')).toBeVisible();
    await expect(page.getByTestId('sa-semester-0')).toHaveValue('الفصل الدراسي الأول');
    await expect(page.getByTestId('sa-semester-1')).toHaveValue('الفصل الدراسي الثاني');
    await expect(page.getByTestId('sa-sum-math_science')).toHaveText('100');
    const levels = page.getByTestId('sa-levels');
    await expect(levels).toContainText('قابلة للتعديل من المدرسة');
    for (const [key, min] of [['excellent', '90'], ['very_good', '80'], ['good', '70'], ['acceptable', '50'], ['weak', '0']]) await expect(page.getByTestId(`sa-level-min-${key}`)).toHaveValue(min);
    // PR 10: the source and edition beside each value; «غير موثّق رسمياً» only where not official; the two contradictions quoted.
    await expect(page.getByTestId('sa-source-markDistribution')).toHaveAttribute('data-status', 'official');
    await expect(page.getByTestId('sa-source-markDistribution')).toContainText('دليل توزيع درجات المواد الدراسية');
    await expect(page.getByTestId('sa-source-markDistribution')).not.toContainText('غير موثّق رسمياً');
    await expect(page.getByTestId('sa-source-portfolioElements')).toContainText('الإصدار الثاني 2026م');
    await expect(page.getByTestId('sa-source-noorColumns')).toContainText('غير موثّق رسمياً');
    await expect(page.getByTestId('sa-source-portfolioEvidence')).toContainText('غير موثّق رسمياً');
    await expect(page.getByTestId('sa-contradiction-primaryMasteryLevels')).toContainText('2-2-12');
    await expect(page.getByTestId('sa-contradiction-behaviour')).toContainText('يُحرم طالب المرحلة الثانوية من الانتقال إلى الفصل التالي');
    await expect(page.getByTestId('sa-secondary-bands')).toContainText('ممتاز مرتفع');
    await shot(page, 'saudi-50-01-settings');

    await page.getByTestId('sa-level-min-good').fill('75');
    await page.getByTestId('sa-settings-save').click();
    await expect(page.getByTestId('sa-settings-msg')).toHaveText('تم حفظ الإعدادات.');
    const saved = await enaraApi.get('/api/sa/config', admin.token);
    expect(saved.config.classificationLevels.map((l: { min: number }) => l.min)).toEqual([90, 80, 75, 50, 0]);

    // A distribution that does not add up to 100 is refused with an Arabic message.
    const bad = JSON.parse(JSON.stringify(saved.config)); bad.markDistribution[0].components[0].weight = 10;
    const ctx = await request.newContext({ baseURL: ENARA, ignoreHTTPSErrors: true });
    const r = await ctx.put('/api/sa/config', { headers: { Authorization: `Bearer ${admin.token}` }, data: { config: bad } });
    expect(r.status()).toBe(400);
    expect(await r.text()).toContain('100');
    // Back to the defaults, so a later run starts the same.
    const back = await ctx.put('/api/sa/config', { headers: { Authorization: `Bearer ${admin.token}` }, data: { config: saved.defaults } });
    expect(back.status()).toBe(200);
    await ctx.dispose();
    await context.close();
  });
});
