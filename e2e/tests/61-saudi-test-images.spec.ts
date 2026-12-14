import path from 'path';
import { test, expect } from '@playwright/test';
import { enaraApi, maintenance } from '../lib/enara';
import { ENARA, E2E_DIR, secrets } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 61: images in ENARA tests (Saudi pack PR 14). The maths teacher builds a practice test from one image-only official item
// (an official practice form's printed crop, read-only) and one of her own items with an image she uploads (alt text in فصحى). She
// publishes and assigns it to one learner of 7A. The learner sees both images above the options, opens one larger, answers both and
// submits: the score is 2 of 2 (scoring unchanged).
const TEACHER = 'noura.alotaibi@riyadh.school.enara.app';
const STUDENT_EMAIL = 'student01@riyadh.school.enara.app';
const STUDENT_ID = 'STU-SA-001';
const OFFICIAL = 'etec-zhpbzrhn-04'; // G9 form A, item 4: a figure item (key ج)
const FIXTURE = path.join(E2E_DIR, '..', 'frontend', 'public', 'nafs-forms', 'zhpbzrhn', '04.png');

test.describe.serial('61 · Saudi pack: images in tests', () => {
  test('teacher: an image-only official item and her own item with an uploaded image; a learner sees both, answers, scores 2/2', async ({ browser }) => {
    test.setTimeout(300_000);
    await maintenance('POST', '/full-seed', { action: 'run-saudi', password: secrets.enaraPassword });
    // The product tour is not under test: mark it done (as "Skip tour" would), or it opens 1.2 s after
    // the page and covers the answers. The Saudi seed can leave these accounts with the tour pending.
    const signIn = async (email: string) => {
      const r = await enaraApi.post<{ token: string; user: Record<string, unknown> }>('/api/auth/login', '', { email, password: secrets.enaraPassword });
      await enaraApi.post('/api/auth/tour/complete', r.token, {}).catch(() => undefined);
      return { ...r, user: { ...r.user, tourPending: false } };
    };
    const teacher = await signIn(TEACHER);
    const stem = `ما محيط المستطيل المرسوم في الصورة بالسنتيمتر؟ (${Date.now() % 100000})`;

    const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'ar-SA', viewport: { width: 390, height: 844 } });
    await context.addInitScript(([t, u]) => { localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', 'admin'); localStorage.setItem('enara_sa_demo_tour_v1', '{"hidden":true}'); }, [teacher.token, JSON.stringify(teacher.user)] as const);
    const page = await context.newPage();
    page.on('pageerror', (e) => console.log('[pageerror saudi images]', String(e).slice(0, 400)));
    await page.goto(`${ENARA}/sa/nafs`);
    await expect(page.getByTestId('sa-nafs')).toBeVisible({ timeout: 45_000 });

    // Her own item, then its image (png, alt text), then approval (the upload sends it back to draft).
    await page.getByTestId('sa-nafs-outcome').selectOption('9-4-3-3-2');
    await page.getByTestId('sa-nafs-write').click();
    await page.getByTestId('sa-nafs-stem').fill(stem);
    for (const [i, v] of ['20', '24', '12', '48'].entries()) await page.getByTestId(`sa-nafs-option-${i}`).fill(v);
    // The key: 2 × (8 + 4) = 24, option ب (the editor starts on أ; the teacher sets the key herself).
    await page.getByRole('radio', { name: 'الإجابة الصحيحة ب' }).check();
    await page.getByTestId('sa-nafs-save').click();
    const mine = page.getByTestId('sa-nafs-item').filter({ hasText: stem }).first();
    await expect(mine).toHaveAttribute('data-status', 'draft', { timeout: 30_000 });
    await expect(mine).toContainText('24 ✔'); // the key she set
    await mine.getByTestId('sa-nafs-edit').click();
    await page.getByTestId('sa-nafs-image-file').setInputFiles(FIXTURE);
    await page.getByTestId('sa-nafs-image-alt').fill('مستطيل طوله 8 سم وعرضه 4 سم');
    const uploaded = page.waitForResponse((r) => /\/api\/sa\/nafs\/items\/[^/]+\/image$/.test(r.url()) && r.request().method() === 'POST', { timeout: 30_000 });
    await page.getByTestId('sa-nafs-image-upload').click();
    expect((await uploaded).status()).toBe(200);
    await expect(mine.getByTestId('sa-nafs-item-image')).toBeVisible({ timeout: 30_000 });
    await mine.getByTestId('sa-nafs-approve').click();
    await expect(mine).toHaveAttribute('data-status', 'approved', { timeout: 30_000 });
    await mine.getByTestId('sa-nafs-pick').check();

    // The official image-only item (read-only source, separate from the bank).
    const official = page.getByTestId('sa-nafs-official-item').filter({ has: page.locator(`img[src$="/nafs-forms/zhpbzrhn/04.png"]`) }).first();
    await expect(official.getByTestId('sa-nafs-official-image-only')).toBeVisible({ timeout: 30_000 });
    await official.getByTestId('sa-nafs-official-pick').check();
    await shot(page, 'saudi-61-01-teacher-picks');
    const built = page.waitForResponse((r) => r.url().endsWith('/api/sa/nafs/practice') && r.status() === 201, { timeout: 30_000 });
    await page.getByTestId('sa-nafs-practice').click();
    const t = await (await built).json();
    expect(t).toMatchObject({ questions: 2, official: 1 });
    await context.close();

    // Publish and assign it (the teacher's own class), as in the normal test flow.
    await enaraApi.post(`/api/assessments/${t.assessmentId}/publish`, teacher.token, {});
    const asg = await enaraApi.post('/api/assignments', teacher.token, { classId: 'CLS-SA-7A-MATH', studentIds: [STUDENT_ID], assessmentId: t.assessmentId, title: t.title, dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), maxAttempts: 1, releasePolicy: 'auto' });
    const assignmentId = (asg.assignment ?? asg).id as string;

    // The learner, on a phone-width screen.
    const student = await signIn(STUDENT_EMAIL);
    const sc = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'ar-SA', viewport: { width: 390, height: 844 } });
    await sc.addInitScript(([tk, u]) => { localStorage.setItem('enara_token', tk); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', 'student'); localStorage.setItem('enara_sa_demo_tour_v1', '{"hidden":true}'); }, [student.token, JSON.stringify(student.user)] as const);
    const sp = await sc.newPage();
    sp.on('pageerror', (e) => console.log('[pageerror saudi images student]', String(e).slice(0, 400)));
    await sp.goto(`${ENARA}/`);
    await sp.getByRole('button', { name: 'Assignments' }).first().click({ timeout: 45_000 });
    await sp.getByRole('button', { name: t.title }).first().click({ timeout: 30_000 });
    await sp.getByRole('button', { name: 'ابدأ', exact: true }).click(); // her screen language is Arabic
    const img1 = sp.getByTestId('q-image-1'); const img2 = sp.getByTestId('q-image-2');
    await expect(img1).toBeVisible({ timeout: 30_000 });
    await expect(img2).toBeVisible();
    for (const img of [img1, img2]) {
      const box = await img.boundingBox();
      expect(box!.width).toBeLessThanOrEqual(390); // fits the phone width
      expect(await img.locator('img').evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true); // the image loaded
    }
    await shot(sp, 'saudi-61-02-student-images');
    await img2.click();
    await expect(sp.getByTestId('q-image-2-zoom')).toBeVisible();
    await shot(sp, 'saudi-61-03-student-zoom');
    await sp.getByRole('button', { name: 'إغلاق' }).click();
    await expect(sp.getByTestId('q-image-2-zoom')).toHaveCount(0);

    // Answers: the official item's key is its form's own letter (ج); her item: 24 (2 × (8 + 4)).
    const qs = sp.locator('fieldset');
    const officialIndex = (await qs.nth(0).innerText()).includes(stem) ? 1 : 0;
    await qs.nth(officialIndex).getByText('ج', { exact: true }).click();
    await qs.nth(1 - officialIndex).getByText('24', { exact: true }).click();
    await sp.getByRole('button', { name: 'تسليم', exact: true }).first().click();
    await sp.getByRole('dialog').getByRole('button', { name: 'تسليم', exact: true }).click();
    await sc.close();

    let mineView: any;
    await expect.poll(async () => { mineView = await enaraApi.get(`/api/me/assignments/${assignmentId}`, student.token); return mineView.attempts?.[0]?.score ?? null; }, { timeout: 90_000 }).toBe(100);
    expect(mineView.attempts).toHaveLength(1);
  });
});
