import { test, expect } from '@playwright/test';
import { enaraApi, maintenance } from '../lib/enara';
import { ENARA, secrets } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 62: the exam generator's rubric and judge (Saudi pack PR 15), with the E2E stand-in model (LMS_E2E_MOCK_AI, never on
// lms-test). The maths teacher asks for two drafts on one official outcome: each is judged and shows its score; the second fails the
// judge (two correct options), is regenerated once, fails again and reaches her flagged, with the judge's reasons. Both are
// «مسودة للمعلم»; she approves one: nothing is approved without her.
const TEACHER = 'noura.alotaibi@riyadh.school.enara.app';

test.describe.serial('62 · Saudi pack: generator rubric and judge', () => {
  test('generate -> judge -> score on the draft; a failed item retried once, then flagged; the teacher approves', async ({ browser }) => {
    test.setTimeout(240_000);
    await maintenance('POST', '/full-seed', { action: 'run-saudi', password: secrets.enaraPassword });
    const teacher = await enaraApi.post<{ token: string; user: Record<string, unknown> }>('/api/auth/login', '', { email: TEACHER, password: secrets.enaraPassword });
    const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'ar-SA' });
    await context.addInitScript(([t, u]) => { localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', 'admin'); }, [teacher.token, JSON.stringify(teacher.user)] as const);
    const page = await context.newPage();
    page.on('pageerror', (e) => console.log('[pageerror saudi judge]', String(e).slice(0, 400)));
    await page.goto(`${ENARA}/sa/nafs`);
    await expect(page.getByTestId('sa-nafs')).toBeVisible({ timeout: 45_000 });
    await page.getByTestId('sa-nafs-outcome').selectOption('9-4-2-2-1');
    await page.getByTestId('sa-nafs-count').selectOption('2');
    const generated = page.waitForResponse((r) => r.url().endsWith('/api/sa/nafs/items/generate') && r.status() === 201, { timeout: 60_000 });
    await page.getByTestId('sa-nafs-generate').click();
    const g = await (await generated).json();
    expect(g.items).toHaveLength(2);
    expect(g.rubric.label).toBe('مستنتج من نماذج التهيئة — ليس معياراً رسمياً');
    expect(g.examples.length).toBeGreaterThanOrEqual(2);
    const [ok, bad] = g.items;
    expect(ok.judge).toMatchObject({ pass: true, flagged: false, attempts: 1 });
    expect(bad.judge).toMatchObject({ pass: false, flagged: true, attempts: 2 });
    expect(bad.judge.reasons.join(' ')).toContain('بديلان صحيحان');

    const okCard = page.getByTestId('sa-nafs-item').filter({ hasText: ok.stem }).first();
    const badCard = page.getByTestId('sa-nafs-item').filter({ hasText: bad.stem }).first();
    await expect(okCard.getByTestId('sa-nafs-judge-score')).toContainText('من 100', { timeout: 30_000 });
    await expect(okCard.getByTestId('sa-nafs-status')).toHaveText('مسودة للمعلم');
    await expect(badCard.getByTestId('sa-nafs-judge-flag')).toBeVisible();
    await expect(badCard.getByTestId('sa-nafs-judge-reasons')).toContainText('بديلان صحيحان');
    await expect(badCard.getByTestId('sa-nafs-judge')).toContainText('المحاولات: 2');
    await shot(page, 'saudi-62-01-judged-drafts');
    await okCard.getByTestId('sa-nafs-approve').click();
    await expect(okCard).toHaveAttribute('data-status', 'approved', { timeout: 30_000 });
    await expect(badCard).toHaveAttribute('data-status', 'draft');
    await shot(page, 'saudi-62-02-approved');
    await context.close();
  });
});
