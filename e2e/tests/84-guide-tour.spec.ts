import { test, expect, type Browser, type Page } from '@playwright/test';
import { enaraApi, maintenance } from '../lib/enara';
import { ENARA, secrets } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 84: the guide accounts' tour (docs/lms/GUIDE_TOUR.md; LMS_GUIDE_TOUR=true, as on lms-test). The three guide accounts of
// the full-seed school (guide.student@, guide.teacher@, guide.admin@school.enara.app) are written by the guide seed (run-guide; this
// stack has no full seed, so school: true writes that school first). GET /api/guide-tour says on for the three and off for another
// account of the same school. Each role signs in with a fresh browser: the tour opens by itself in Egyptian Arabic, right to left,
// with a step counter; Next moves across to another page of the menu (the app's own navigation); the ع / EN button switches the
// same step to English, left to right (one language on screen); Back returns. The teacher's first step fits a phone-width screen.
// Another account sees neither the tour nor its button, and never asks the server. Nothing is pressed on the pages underneath (the
// tour blocks them while open), so nothing is written and no paid action runs.
const EMAIL = { student: 'guide.student@school.enara.app', teacher: 'guide.teacher@school.enara.app', admin: 'guide.admin@school.enara.app' } as const;
type Role = keyof typeof EMAIL;
const OTHER_TEACHER = 'shahd.morsy@school.enara.app';

type Login = { token: string; user: Record<string, unknown> };
const signIn = (email: string) => enaraApi.post<Login>('/api/auth/login', '', { email, password: secrets.enaraPassword });

async function pageAs(browser: Browser, login: Login, uiRole: 'admin' | 'student', viewport = { width: 1366, height: 900 }) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'ar-EG', viewport });
  await context.addInitScript(([t, u, r]) => {
    localStorage.setItem('enara_token', t);
    localStorage.setItem('enara_user', JSON.stringify({ ...JSON.parse(u), tourPending: false }));
    localStorage.setItem('enara_ui_role', r);
  }, [login.token, JSON.stringify(login.user), uiRole] as const);
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('[pageerror guide tour]', String(e).slice(0, 400)));
  return { context, page };
}

const bodyPage = (page: Page) => page.evaluate(() => document.body.getAttribute('data-enara-page'));

// Where Next first lands on another page: the steps before it are on the role's home page.
const CROSS: Record<Role, { first: string; home: string; nexts: number; to: string; toPage: string; ar: RegExp; en: RegExp }> = {
  student: { first: 's-welcome', home: 'dashboard', nexts: 2, to: 's-courses', toPage: 'courses', ar: /دروسي/, en: /My learning/ },
  teacher: { first: 't-welcome', home: 'teaching', nexts: 2, to: 't-class-insights', toPage: 'class-insights', ar: /تقارير الفصل/, en: /Class insights/ },
  admin: { first: 'a-welcome', home: 'dashboard', nexts: 3, to: 'a-people', toPage: 'people', ar: /الحسابات/, en: /Accounts/ },
};

test.describe.serial('84 · guide accounts tour', () => {
  const login = {} as Record<Role, Login>;

  test('the guide accounts are written once and sign in; the gate is on for them only', async () => {
    test.setTimeout(300_000);
    const out = await maintenance('POST', '/full-seed', { action: 'run-guide', password: secrets.enaraPassword, school: true });
    expect(out).toMatchObject({ batch: 'guide-v1', school: 'SCH-NVIS', teacherClasses: 3 });
    console.log(`[guide tour] seed: ${out.total} records (school written now: ${out.schoolWritten}); student history copied from ${out.copiedFrom}`);
    // A second run changes nothing (idempotent) and never rewrites the school.
    expect(await maintenance('POST', '/full-seed', { action: 'run-guide', password: secrets.enaraPassword, school: true })).toMatchObject({ total: out.total, schoolWritten: 0 });
    for (const r of Object.keys(EMAIL) as Role[]) {
      login[r] = await signIn(EMAIL[r]);
      expect(await enaraApi.get('/api/guide-tour', login[r].token), r).toEqual({ on: true });
    }
    const other = await signIn(OTHER_TEACHER);
    expect(await enaraApi.get('/api/guide-tour', other.token)).toEqual({ on: false });
    (login as Record<string, Login>).other = other;
  });

  for (const role of Object.keys(EMAIL) as Role[]) {
    test(`${role}: the first step renders in Arabic; Next crosses to another page; ع / EN switches to English`, async ({ browser }) => {
      test.setTimeout(240_000);
      const c = CROSS[role];
      const { context, page } = await pageAs(browser, login[role], role === 'student' ? 'student' : 'admin');
      await page.goto(`${ENARA}/`);

      const tour = page.getByTestId('guide-tour');
      await expect(tour).toBeVisible({ timeout: 60_000 });
      await expect(tour).toHaveAttribute('data-step', c.first);
      await expect(tour).toHaveAttribute('dir', 'rtl');
      await expect(tour).toHaveAttribute('lang', 'ar');
      await expect(page.getByTestId('guide-tour-count')).toHaveText(/^الخطوة ١ من [٠-٩]+$/);
      await expect(page.getByTestId('guide-tour-text')).toContainText('أهلاً بيك في إنارة');
      await expect(page.getByTestId('guide-tour-lang')).toHaveText('EN');
      await expect(page.getByTestId('guide-tour-back')).toHaveCount(0);
      await shot(page, `guide-84-${role}-01-welcome-ar`);

      for (let k = 0; k < c.nexts; k++) {
        await page.getByTestId('guide-tour-next').click();
        await expect(tour).not.toHaveAttribute('data-step', c.first);
      }
      // Still on the home page until the step that lives on another page.
      await expect.poll(() => bodyPage(page), { timeout: 30_000 }).toBe(c.home);
      await page.getByTestId('guide-tour-next').click();
      await expect(tour).toHaveAttribute('data-step', c.to, { timeout: 30_000 });
      await expect.poll(() => bodyPage(page), { timeout: 30_000 }).toBe(c.toPage);
      await expect(page.getByTestId('guide-tour-text')).toContainText(c.ar);
      const spot = await page.getByTestId('guide-tour-spot').waitFor({ timeout: 20_000 }).then(() => true, () => false);
      console.log(`[guide tour] ${role} on ${c.toPage}: ${spot ? 'spotlight on the page' : 'bubble over the page (no spotlight)'}`);
      await shot(page, `guide-84-${role}-02-${c.toPage}-ar`);

      // English: the same step, left to right, one language on screen.
      await page.getByTestId('guide-tour-lang').click();
      await expect(tour).toHaveAttribute('data-lang', 'en');
      await expect(tour).toHaveAttribute('dir', 'ltr');
      await expect(tour).toHaveAttribute('data-step', c.to);
      await expect(page.getByTestId('guide-tour-text')).toContainText(c.en);
      expect(/[؀-ۿ]/.test(await page.getByTestId('guide-tour-text').innerText()), 'no Arabic in the English bubble').toBe(false);
      await expect(page.getByTestId('guide-tour-count')).toHaveText(new RegExp(`^Step ${c.nexts + 2} of \\d+$`));
      await expect(page.getByTestId('guide-tour-lang')).toHaveText('ع');
      await shot(page, `guide-84-${role}-03-${c.toPage}-en`);

      // Back returns to the step before; then Arabic again.
      await page.getByTestId('guide-tour-back').click();
      await expect(tour).not.toHaveAttribute('data-step', c.to);
      await page.getByTestId('guide-tour-lang').click();
      await expect(tour).toHaveAttribute('data-lang', 'ar');

      // Skip leaves the small restart button; it starts the tour again from the first step.
      await page.getByTestId('guide-tour-skip').click();
      await expect(page.getByTestId('guide-tour')).toHaveCount(0);
      await expect(page.getByTestId('guide-tour-restart')).toHaveText(/ابدأ الجولة/);
      await page.getByTestId('guide-tour-restart').click();
      await expect(page.getByTestId('guide-tour')).toHaveAttribute('data-step', c.first);
      await context.close();
    });
  }

  test('teacher at phone width: the first step fits the screen', async ({ browser }) => {
    test.setTimeout(180_000);
    const { context, page } = await pageAs(browser, login.teacher, 'admin', { width: 390, height: 844 });
    await page.goto(`${ENARA}/`);
    const tour = page.getByTestId('guide-tour');
    await expect(tour).toBeVisible({ timeout: 60_000 });
    await expect(tour).toHaveAttribute('data-step', 't-welcome');
    await page.waitForTimeout(1500);
    const box = await tour.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 844, JSON.stringify(box)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await shot(page, 'guide-84-teacher-04-phone');
    // Next on a phone: the menu is closed, so the bubble sits over the page; it still fits.
    await page.getByTestId('guide-tour-next').click();
    await expect(tour).toHaveAttribute('data-step', 't-menu');
    await page.waitForTimeout(800);
    const box2 = await tour.boundingBox();
    expect(box2 && box2.x >= 0 && box2.x + box2.width <= 390, JSON.stringify(box2)).toBe(true);
    await context.close();
  });

  test('another account of the same school: no tour, no button, no request', async ({ browser }) => {
    test.setTimeout(120_000);
    const { context, page } = await pageAs(browser, (login as Record<string, Login>).other, 'admin');
    let asked = false;
    page.on('request', (r) => { if (r.url().includes('/api/guide-tour')) asked = true; });
    await page.goto(`${ENARA}/`);
    await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => undefined);
    await page.waitForTimeout(3000);
    await expect(page.getByTestId('guide-tour')).toHaveCount(0);
    await expect(page.getByTestId('guide-tour-restart')).toHaveCount(0);
    expect(asked, 'the tour never asks the server for other accounts').toBe(false);
    await context.close();
  });

  test('a scenario that hides the tour (enara_guide_tour_v1 {"hidden":true}) is never interrupted', async ({ browser }) => {
    test.setTimeout(120_000);
    const { context, page } = await pageAs(browser, login.admin, 'admin');
    await context.addInitScript(() => localStorage.setItem('enara_guide_tour_v1', JSON.stringify({ hidden: true })));
    await page.goto(`${ENARA}/`);
    await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => undefined);
    await page.waitForTimeout(3000);
    await expect(page.getByTestId('guide-tour')).toHaveCount(0);
    await expect(page.getByTestId('guide-tour-restart')).toHaveCount(0);
    await context.close();
  });
});
