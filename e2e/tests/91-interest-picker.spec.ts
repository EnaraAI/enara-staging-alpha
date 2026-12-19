import { test, expect, type Browser } from '@playwright/test';
import { enaraApi, login, seedEmail } from '../lib/enara';
import { ENARA, secrets } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 91: the learner picks their interests (owner go, 19 Dec 2026; docs/lms/INTEREST_PICKER.md; ENARA_ENGINE_V2 has
// learnerProfile, as on lms-test). A new learner's product tour opens with Welcome, then a grid of icon cards: the learner picks
// 3 to 5 from the fixed list (no free text); Save stays off below 3, a 6th card cannot be added, "Not now" moves on without
// saving. The picks are saved to the learner's own profile, the record a parent or a school admin edits and the tutor's brief
// reads. Shown in the learner's screen language: Arabic (fusha, right to left) at phone width, then English from the account
// menu's "My interests", where the learner changes them later. A school admin sees them; a teacher cannot write them; another
// learner cannot touch them.

type Login = { token: string; user: Record<string, unknown> };
const KEY = 'lt-s-a18'; // 14 years old, School A, no other scenario uses this learner
const ME = '/api/learning/students/me/profile';
const signIn = (key: string) => enaraApi.post<Login>('/api/auth/login', '', { email: seedEmail(key), password: secrets.enaraPassword });

async function learnerPage(browser: Browser, l: Login, viewport: { width: number; height: number }) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport });
  await context.addInitScript(([t, u]) => {
    localStorage.setItem('enara_token', t);
    localStorage.setItem('enara_user', JSON.stringify({ ...JSON.parse(u), tourPending: true }));
    localStorage.setItem('enara_ui_role', 'student');
  }, [l.token, JSON.stringify(l.user)] as const);
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('[pageerror interest picker]', String(e).slice(0, 400)));
  return { context, page };
}

test.describe.serial('91 · learner interest picker', () => {
  let l: Login;

  test.beforeAll(async () => {
    l = await signIn(KEY);
    // A fresh start: no interests yet, screen language Arabic.
    await enaraApi.put(ME, l.token, { interests: [] });
    await enaraApi.put('/api/me/ui-language', l.token, { language: 'ar' });
  });

  test.afterAll(async () => {
    await enaraApi.put('/api/me/ui-language', l.token, { language: 'en' }).catch(() => undefined);
    await enaraApi.post('/api/auth/tour/complete', l.token, {}).catch(() => undefined);
  });

  test('the learner sees the fixed list only, and only their own interests', async () => {
    const p = await enaraApi.get<{ interests: string[]; options: { interests: string[] } }>(ME, l.token);
    expect(p.interests).toEqual([]);
    expect(p.options.interests).toEqual(expect.arrayContaining(['animals', 'football', 'space', 'games', 'science', 'music']));
    expect(Object.keys(p).sort()).toEqual(['interests', 'options']); // no first language or accommodations for the learner
    // Free text and more than 5 are refused.
    await enaraApi.put(ME, l.token, { interests: ['dinosaurs'] }, [400]);
    await enaraApi.put(ME, l.token, { interests: ['animals', 'football', 'space', 'games', 'science', 'music'] }, [400]);
  });

  test('tour at phone width, in Arabic: pick 3 to 5, save, the tour goes on', async ({ browser }) => {
    const { context, page } = await learnerPage(browser, l, { width: 390, height: 844 });
    await page.goto(`${ENARA}/`);
    await expect(page.getByRole('heading', { name: 'Welcome to ENARA' })).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: /Next/ }).click();

    const card = page.getByTestId('tour-interests');
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute('dir', 'rtl');
    await expect(card.getByRole('heading', { name: 'ما الذي تحبه؟' })).toBeVisible();
    await expect(card.getByTestId('interest-option')).toHaveCount(16);
    await expect(card.getByTestId('interest-option').filter({ hasText: 'الفضاء' })).toBeVisible();
    const save = card.getByTestId('interests-save');
    await expect(save).toBeDisabled();
    await expect(card.getByRole('button', { name: 'تخطّي الجولة' })).toBeVisible();
    await shot(page, '91-interests-tour-ar-empty');

    const pick = (code: string) => card.locator(`[data-testid="interest-option"][data-code="${code}"]`);
    for (const c of ['football', 'space']) await pick(c).click();
    await expect(save).toBeDisabled(); // 2 is not enough
    await expect(card.getByTestId('interests-count')).toContainText('اختر ١ أخرى');
    for (const c of ['games', 'science', 'animals']) await pick(c).click();
    await expect(save).toBeEnabled();
    await expect(pick('space')).toHaveAttribute('aria-pressed', 'true');
    // A 6th cannot be added; tapping a chosen one removes it.
    await expect(pick('music')).toHaveAttribute('aria-disabled', 'true');
    await pick('music').click({ force: true }); // a tap on a greyed card adds nothing
    await expect(pick('music')).toHaveAttribute('aria-pressed', 'false');
    await expect(card.getByTestId('interests-count')).toContainText('اخترت ٥ من ٥');
    await page.waitForTimeout(400); // let the chips' colour fade finish before the picture
    await shot(page, '91-interests-tour-ar');
    await pick('animals').click();
    await expect(pick('animals')).toHaveAttribute('aria-pressed', 'false');

    await save.click();
    await expect(card).toHaveCount(0);
    await expect(page.locator('#tour-title')).toHaveText('Home'); // the next step of the tour
    await expect.poll(async () => (await enaraApi.get<{ interests: string[] }>(ME, l.token)).interests.sort()).toEqual(['football', 'games', 'science', 'space']);
    await page.getByRole('button', { name: /Skip tour|تخطّي الجولة/ }).click();
    await context.close();
  });

  test('"Not now" moves on without saving', async ({ browser }) => {
    const { context, page } = await learnerPage(browser, l, { width: 1366, height: 900 });
    await page.goto(`${ENARA}/`);
    await expect(page.getByRole('heading', { name: 'Welcome to ENARA' })).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: /Next/ }).click();
    const card = page.getByTestId('tour-interests');
    // Replaying the tour shows the learner's saved picks.
    await expect(card.locator('[data-code="space"]')).toHaveAttribute('aria-pressed', 'true');
    await card.locator('[data-code="space"]').click();
    await card.getByTestId('interests-not-now').click();
    await expect(card).toHaveCount(0);
    await expect(page.locator('#tour-title')).toHaveText('Home');
    expect((await enaraApi.get<{ interests: string[] }>(ME, l.token)).interests.sort()).toEqual(['football', 'games', 'science', 'space']);
    await page.getByRole('button', { name: /Skip tour|تخطّي الجولة/ }).click();
    await context.close();
  });

  test('later, from the account menu, in English: change and save', async ({ browser }) => {
    await enaraApi.post('/api/auth/tour/complete', l.token, {});
    const { context, page } = await learnerPage(browser, l, { width: 390, height: 844 });
    await context.addInitScript(() => {
      const u = localStorage.getItem('enara_user');
      if (u) localStorage.setItem('enara_user', JSON.stringify({ ...JSON.parse(u), tourPending: false }));
    });
    await page.goto(`${ENARA}/`);
    await page.locator('[data-tour="guide-account"]').click();
    await page.getByTestId('menu-interests').click();
    const dlg = page.getByTestId('interests-dialog');
    await expect(dlg).toBeVisible();
    await expect(dlg).toHaveAttribute('dir', 'rtl');
    await dlg.getByTestId('interests-lang').click();
    await expect(dlg).toHaveAttribute('dir', 'ltr');
    await expect(dlg.getByRole('heading', { name: 'What do you like?' })).toBeVisible();
    await expect(dlg.locator('[data-code="football"]')).toHaveAttribute('aria-pressed', 'true');
    await dlg.locator('[data-code="games"]').click();
    await dlg.locator('[data-code="music"]').click();
    await dlg.locator('[data-code="reading"]').click();
    await expect(dlg.getByTestId('interests-count')).toContainText('5 of 5 chosen');
    // Every chosen chip shows its icon and a check; the one taken off (Games) shows neither blue nor a check.
    await expect(dlg.locator('[aria-pressed="true"] [data-testid="interest-check"]')).toHaveCount(5);
    await expect(dlg.locator('[data-code="games"]')).toHaveAttribute('aria-pressed', 'false');
    await expect(dlg.locator('[data-code="games"] [data-testid="interest-check"]')).toHaveCount(0);
    await page.waitForTimeout(400); // let the chips' colour fade finish before the picture
    await shot(page, '91-interests-menu-en');
    await dlg.getByTestId('interests-save').click();
    await expect(dlg).toHaveCount(0);
    expect((await enaraApi.get<{ interests: string[] }>(ME, l.token)).interests.sort()).toEqual(['football', 'music', 'reading', 'science', 'space']);
    // The language button saved the learner's screen language.
    expect((await enaraApi.get<{ uiLanguage: string }>('/api/me', l.token)).uiLanguage).toBe('en');
    await context.close();
  });

  test('the school admin sees them; a teacher cannot write them; another learner cannot touch them', async () => {
    const admin = await login('admin.a');
    const p = await enaraApi.get<{ interests: string[] }>('/api/learning/students/LT-S-A18/profile', admin);
    expect(p.interests.sort()).toEqual(['football', 'music', 'reading', 'science', 'space']);
    await enaraApi.put('/api/learning/students/LT-S-A18/profile', await login('teacher.a2'), { interests: ['cars'] }, [403, 404]);
    const other = await signIn('lt-s-a17');
    await enaraApi.put('/api/learning/students/LT-S-A18/profile', other.token, { interests: ['cars'] }, [403, 404]);
    expect((await enaraApi.get<{ interests: string[] }>(ME, l.token)).interests).not.toContain('cars');
  });
});
