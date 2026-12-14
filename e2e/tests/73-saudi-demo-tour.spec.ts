import { test, expect, type Browser } from '@playwright/test';
import { enaraApi, maintenance } from '../lib/enara';
import { ENARA, secrets } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 73: the Saudi demo guided tour (docs/saudi/SA_DEMO_TOUR.md; LMS_SA_DEMO_TOUR=true, as on lms-test). Only the two demo
// accounts get it: GET /api/sa-demo-tour says on for admin@ and student01@riyadh and off for a teacher of the same school. The admin
// signs in with a fresh browser: the tour opens by itself on the dashboard, in Arabic, right to left, with a step counter; Next moves
// to step 2, then to the /sa analysis list (another page); Skip closes it and leaves the small «ابدأ الجولة» button. The student's
// first step renders, and fits a phone-width screen. A teacher sees neither the tour nor the button. Read only: nothing is pressed
// on the pages underneath (the tour blocks them while open).
const ADMIN = 'admin@riyadh.school.enara.app';
const STUDENT = 'student01@riyadh.school.enara.app';
const TEACHER = 'noura.alotaibi@riyadh.school.enara.app';

type Login = { token: string; user: Record<string, unknown> };
const signIn = (email: string) => enaraApi.post<Login>('/api/auth/login', '', { email, password: secrets.enaraPassword });

async function signInSeeded(email: string): Promise<Login> {
  try { return await signIn(email); } catch {
    // Run on its own: write the Saudi school first (the same seed scenario 50 runs).
    await maintenance('POST', '/full-seed', { action: 'run-saudi', password: secrets.enaraPassword });
    return signIn(email);
  }
}

async function pageAs(browser: Browser, login: Login, uiRole: 'admin' | 'student', viewport = { width: 1366, height: 900 }) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'ar-SA', viewport });
  await context.addInitScript(([t, u, r]) => {
    localStorage.setItem('enara_token', t);
    localStorage.setItem('enara_user', JSON.stringify({ ...JSON.parse(u), tourPending: false }));
    localStorage.setItem('enara_ui_role', r);
  }, [login.token, JSON.stringify(login.user), uiRole] as const);
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('[pageerror demo tour]', String(e).slice(0, 400)));
  return { context, page };
}

test.describe.serial('73 · Saudi demo guided tour', () => {
  let admin: Login;
  let student: Login;
  let teacher: Login;

  test('the gate: on for the two demo accounts only', async () => {
    test.setTimeout(240_000);
    admin = await signInSeeded(ADMIN);
    student = await signIn(STUDENT);
    teacher = await signIn(TEACHER);
    expect(await enaraApi.get('/api/sa-demo-tour', admin.token)).toEqual({ on: true });
    expect(await enaraApi.get('/api/sa-demo-tour', student.token)).toEqual({ on: true });
    expect(await enaraApi.get('/api/sa-demo-tour', teacher.token)).toEqual({ on: false });
  });

  test('admin: the first step renders on the dashboard; Next advances, also to another page; Skip leaves the restart button', async ({ browser }) => {
    test.setTimeout(240_000);
    const { context, page } = await pageAs(browser, admin, 'admin');
    await page.goto(`${ENARA}/`);

    const tour = page.getByTestId('sa-tour');
    await expect(tour).toBeVisible({ timeout: 60_000 });
    await expect(tour).toHaveAttribute('data-step', 'a-atrisk');
    await expect(tour).toHaveAttribute('dir', 'rtl');
    await expect(page.getByTestId('sa-tour-count')).toHaveText('الخطوة ١ من ١٤');
    await expect(page.getByTestId('sa-tour-text')).toContainText('لوحة المدرسة');
    await expect(page.getByTestId('sa-tour-next')).toBeVisible();
    await expect(page.getByTestId('sa-tour-skip')).toBeVisible();
    await expect(page.getByTestId('sa-tour-back')).toHaveCount(0);
    // The spotlight with its arrow, when the dashboard's weekly card has loaded.
    const spot = await page.getByTestId('sa-tour-spot').waitFor({ timeout: 20_000 }).then(() => true, () => false);
    console.log(`[demo tour] step 1 spotlight: ${spot ? 'on the "Need attention" box' : 'none (bubble centred)'}`);
    if (spot) console.log(`[demo tour] step 1 arrow: ${await page.getByTestId('sa-tour-arrow').count() ? 'shown' : 'none (bubble docked)'}`);
    await shot(page, 'saudi-73-01-admin-step1');

    await page.getByTestId('sa-tour-next').click();
    await expect(tour).toHaveAttribute('data-step', 'a-reteach');
    await expect(page.getByTestId('sa-tour-count')).toHaveText('الخطوة ٢ من ١٤');
    await expect(page.getByTestId('sa-tour-back')).toBeVisible();
    await shot(page, 'saudi-73-02-admin-step2');

    // Step 3 lives on /sa/analysis: Next opens that page and the tour continues there.
    await page.getByTestId('sa-tour-next').click();
    await expect(page).toHaveURL(/\/sa\/analysis$/, { timeout: 60_000 });
    await expect(page.getByTestId('sa-tour')).toHaveAttribute('data-step', 'a-analysis', { timeout: 60_000 });
    await expect(page.getByTestId('sa-tour-count')).toHaveText('الخطوة ٣ من ١٤');
    await expect(page.getByTestId('sa-analysis-list')).toBeVisible({ timeout: 45_000 });
    await shot(page, 'saudi-73-03-admin-step3');

    await page.getByTestId('sa-tour-skip').click();
    await expect(page.getByTestId('sa-tour')).toHaveCount(0);
    await expect(page.getByTestId('sa-tour-restart')).toBeVisible();
    await expect(page.getByTestId('sa-tour-restart')).toHaveText(/ابدأ الجولة/);
    await context.close();
  });

  test('student: the first step renders, also at phone width', async ({ browser }) => {
    test.setTimeout(180_000);
    const { context, page } = await pageAs(browser, student, 'student', { width: 390, height: 844 });
    await page.goto(`${ENARA}/`);
    const tour = page.getByTestId('sa-tour');
    await expect(tour).toBeVisible({ timeout: 60_000 });
    await expect(tour).toHaveAttribute('data-step', 's-resume');
    await expect(page.getByTestId('sa-tour-count')).toHaveText('الخطوة ١ من ٤');
    await page.waitForTimeout(1500);
    const box = await tour.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 844, JSON.stringify(box)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await shot(page, 'saudi-73-04-student-step1-phone');
    await context.close();
  });

  test('another account of the same school: no tour, no button', async ({ browser }) => {
    test.setTimeout(120_000);
    const { context, page } = await pageAs(browser, teacher, 'admin');
    let asked = false;
    page.on('request', (r) => { if (r.url().includes('sa-demo-tour')) asked = true; });
    await page.goto(`${ENARA}/`);
    await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => undefined);
    await page.waitForTimeout(3000);
    await expect(page.getByTestId('sa-tour')).toHaveCount(0);
    await expect(page.getByTestId('sa-tour-restart')).toHaveCount(0);
    expect(asked, 'the tour never asks the server for other accounts').toBe(false);
    await context.close();
  });
});
