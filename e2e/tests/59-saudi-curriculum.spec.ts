import { test, expect } from '@playwright/test';
import { enaraApi, maintenance } from '../lib/enara';
import { ENARA, secrets } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 59: the school's textbook structure (Saudi pack PR 11; LMS_SA_CURRICULUM_SCHOOLS=SA-RIYADH-DEMO, as on lms-test). The demo
// school's grade 7 books are there (confirmed, labelled as a demonstration). The maths teacher pastes a table of contents for grade 8,
// extracts it without AI (no model in this stack), links a lesson, saves and confirms it. Codes are shown as ENARA codes, not official.
const TEACHER = 'noura.alotaibi@riyadh.school.enara.app';

test.describe.serial('59 · Saudi pack: curriculum structure', () => {
  test('the seeded books; a table of contents -> units and lessons -> saved -> confirmed', async ({ browser }) => {
    test.setTimeout(240_000);
    await maintenance('POST', '/full-seed', { action: 'run-saudi', password: secrets.enaraPassword });
    const teacher = await enaraApi.post<{ token: string; user: Record<string, unknown> }>('/api/auth/login', '', { email: TEACHER, password: secrets.enaraPassword });
    const list = await enaraApi.get('/api/sa/curriculum', teacher.token);
    expect(list.books.filter((b: { grade: number; semester: number; status: string }) => b.grade === 7 && b.semester === 1 && b.status === 'confirmed').length).toBe(3);
    expect(list.books.filter((b: { grade: number; semester: number; status: string }) => b.grade === 7 && b.semester === 2 && b.status === 'confirmed').length).toBe(1); // v13: the trial class's English book
    expect(list.codeNote).toContain('ليست رموزاً رسمية');

    const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'ar-SA' });
    await context.addInitScript(([t, u]) => { localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', 'admin'); }, [teacher.token, JSON.stringify(teacher.user)] as const);
    const page = await context.newPage();
    page.on('pageerror', (e) => console.log('[pageerror saudi curriculum]', String(e).slice(0, 400)));
    await page.goto(`${ENARA}/sa/curriculum`);
    await expect(page.getByTestId('sa-curriculum')).toBeVisible({ timeout: 45_000 });
    await expect(page.getByTestId('sa-book-row')).toHaveCount(list.books.length);
    await expect(page.getByTestId('sa-code-note')).toContainText('ENARA');
    await shot(page, 'saudi-59-01-books');

    await page.getByTestId('sa-book-new').click();
    await page.getByTestId('sa-book-subject').fill('الرياضيات');
    await page.locator('select').nth(0).selectOption('8');
    await page.locator('select').nth(1).selectOption('2');
    await page.locator('select').nth(2).selectOption('CUR-SA-MATH');
    await page.getByTestId('sa-toc-text').fill('الوحدة الأولى: النسبة والتناسب\nالتهيئة 8\nالنسبة 10\nالتناسب 14 - 17\nالوحدة الثانية: الهندسة\nالزوايا 20');
    await page.getByTestId('sa-toc-parse').click();
    await expect(page.getByTestId('sa-book-unit')).toHaveCount(2, { timeout: 30_000 });
    await page.getByLabel('درس ENARA').first().selectOption('CUR-SA-MATH-L1');
    const saved = page.waitForResponse((r) => r.url().endsWith('/api/sa/curriculum') && r.request().method() === 'POST' && r.status() === 201, { timeout: 30_000 });
    await page.getByTestId('sa-book-save').click();
    const book = await (await saved).json();
    expect(book.units[0].lessons.map((l: { title: string; pageFrom: number; pageTo: number }) => [l.title, l.pageFrom, l.pageTo])).toEqual([['التهيئة', 8, 9], ['النسبة', 10, 13], ['التناسب', 14, 17]]);
    expect(book.units[0].lessons[0]).toMatchObject({ code: 'ENR-SA.MATH.G8.S2.U1.L1', lessonIds: ['CUR-SA-MATH-L1'] });
    await expect(page.getByTestId('sa-book-status')).toHaveText('مسودة');
    await page.getByTestId('sa-book-confirm').click();
    await expect(page.getByTestId('sa-book-status')).toHaveText('معتمد', { timeout: 30_000 });
    await shot(page, 'saudi-59-02-confirmed');
    await context.close();
  });
});
