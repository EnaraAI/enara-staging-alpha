import { test, expect } from '@playwright/test';
import { enaraApi, maintenance } from '../lib/enara';
import { ENARA, secrets } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 60: NAFS-style practice (Saudi pack PR 12; LMS_SA_NAFS_SCHOOLS=SA-RIYADH-DEMO, as on lms-test). The maths teacher sees the
// disclaimer «تدريب على نمط نافس — ليست أسئلة رسمية»; AI drafting answers with a notice (no model in this stack); she writes an item by
// hand on the official framework (grade 9, algebra), the free checks pass, she approves it and builds a practice test from approved
// items only. The readiness report shows 7A by domain from the seeded, released practice test.
const TEACHER = 'noura.alotaibi@riyadh.school.enara.app';
const DISCLAIMER = 'تدريب على نمط نافس — ليست أسئلة رسمية';

test.describe.serial('60 · Saudi pack: NAFS-style practice', () => {
  test('disclaimer; a hand-written item is checked, approved and used in a practice test; readiness by domain', async ({ browser }) => {
    test.setTimeout(240_000);
    await maintenance('POST', '/full-seed', { action: 'run-saudi', password: secrets.enaraPassword });
    const teacher = await enaraApi.post<{ token: string; user: Record<string, unknown> }>('/api/auth/login', '', { email: TEACHER, password: secrets.enaraPassword });

    const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'ar-SA' });
    await context.addInitScript(([t, u]) => { localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', 'admin'); }, [teacher.token, JSON.stringify(teacher.user)] as const);
    const page = await context.newPage();
    page.on('pageerror', (e) => console.log('[pageerror saudi nafs]', String(e).slice(0, 400)));
    await page.goto(`${ENARA}/sa/nafs`);
    await expect(page.getByTestId('sa-nafs')).toBeVisible({ timeout: 45_000 });
    await expect(page.getByTestId('sa-nafs-disclaimer')).toHaveCount(0); // 13b: no notice boxes

    // AI drafting: the E2E stand-in model (PR 15) answers; the message says how many drafts were added (scenario 62 covers the judge).
    // PR 13: the official 2026 outcomes; an item targets one outcome.
    await page.getByTestId('sa-nafs-outcome').selectOption('9-4-2-2-1');
    await expect(page.getByTestId('sa-nafs-outcome-text')).toContainText('9-4-2-2-1');
    await expect(page.getByTestId('sa-nafs-source')).toContainText('149');
    await page.getByTestId('sa-nafs-generate').click();
    await expect(page.getByTestId('sa-nafs-msg')).toBeVisible({ timeout: 60_000 });

    // A hand-written item: checked, approved.
    await page.getByTestId('sa-nafs-write').click();
    const stem = `إذا كانت ع = ${Date.now() % 7 + 2}، فما قيمة العبارة 4ع − 3؟`;
    await page.getByTestId('sa-nafs-stem').fill(stem);
    const k = Number(stem.match(/ع = (\d)/)![1]);
    const right = 4 * k - 3;
    for (const [i, v] of [right, right + 4, 4 * k + 3, k - 3].entries()) await page.getByTestId(`sa-nafs-option-${i}`).fill(String(v));
    await page.getByTestId('sa-nafs-save').click();
    const item = page.getByTestId('sa-nafs-item').filter({ hasText: stem }).first(); // newest first (a re-run may have written the same stem)
    await expect(item).toHaveAttribute('data-status', 'draft', { timeout: 30_000 });
    await item.getByTestId('sa-nafs-approve').click();
    await expect(item).toHaveAttribute('data-status', 'approved', { timeout: 30_000 });
    await item.getByTestId('sa-nafs-pick').check();
    const built = page.waitForResponse((r) => r.url().endsWith('/api/sa/nafs/practice') && r.status() === 201, { timeout: 30_000 });
    await page.getByTestId('sa-nafs-practice').click();
    const t = await (await built).json();
    expect(t.title.startsWith(DISCLAIMER)).toBe(true);
    await shot(page, 'saudi-60-01-bank');

    // PR 13: the official practice forms, copied as a separate read-only source with title, year and URL; and the links.
    const official = page.getByTestId('sa-nafs-official-bank');
    await expect(official).toContainText('نماذج تهيئة رسمية — هيئة تقويم التعليم والتدريب');
    expect(await page.getByTestId('sa-nafs-official-item').count()).toBeGreaterThan(5);
    await expect(page.getByTestId('sa-nafs-official-item').first()).toContainText('2026');
    await expect(page.getByTestId('sa-nafs-official-forms').locator('a')).toHaveCount(13);
    await page.getByTestId('sa-nafs-tab-catalogue').click();
    await expect(page.getByTestId('sa-nafs-quirks')).toHaveCount(0); // 13b: the quirks box is gone; the printed headings stay
    await expect(page.getByTestId('sa-nafs-catalogue')).toContainText('الفهم القرائي');
    await expect(page.getByTestId('sa-nafs-catalogue')).toContainText('الإحصاء والاحتمالات');
    await expect(page.getByTestId('sa-nafs-catalogue')).toContainText('مشتق من عدد النواتج');
    await expect(page.getByTestId('sa-nafs-share').first()).not.toContainText('ليس وزناً رسمياً');
    await expect(page.getByTestId('sa-nafs-form-note').first()).toContainText('مستنتج من النماذج');
    await shot(page, 'saudi-60-03-catalogue');

    // Readiness by domain (the seeded practice test of 7A).
    await page.getByTestId('sa-nafs-tab-readiness').click();
    await expect(page.getByTestId('sa-nafs-class')).toContainText('الأعداد والعمليات عليها', { timeout: 30_000 });
    await expect(page.getByTestId('sa-nafs-students').locator('tbody tr')).toHaveCount(12);
    await shot(page, 'saudi-60-02-readiness');
    await context.close();

    const r = await enaraApi.get('/api/sa/nafs/readiness?classId=CLS-SA-7A-MATH', teacher.token);
    expect(r.disclaimer).toBe(DISCLAIMER);
    expect(r.domains.length).toBe(4);
    expect(new Set(r.rows.map((x: { kind: string }) => x.kind))).toEqual(new Set(['branch', 'subBranch', 'outcome']));
  });
});
