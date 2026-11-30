import { test, expect } from '@playwright/test';
import { enaraApi, maintenance } from '../lib/enara';
import { ENARA, secrets } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 55: the parent report (Saudi pack PR 5; LMS_SA_PARENTS_SCHOOLS=SA-RIYADH-DEMO, as on lms-test). The maths teacher opens a
// learner's report (strengths, support, home suggestions, results, attendance, behaviour), reviews the WhatsApp message and presses
// "إرسال عبر واتساب": WhatsApp opens (here intercepted) with the message and a signed link; ENARA sends nothing. The parent opens the
// link with no sign-in and can print it.
const TEACHER = 'noura.alotaibi@riyadh.school.enara.app';
const LEARNER = 'STU-SA-001';

test.describe.serial('55 · Saudi pack: parent report and WhatsApp share', () => {
  test('report, reviewed message, WhatsApp link with a signed report link, the parent\'s page', async ({ browser }) => {
    test.setTimeout(240_000);
    await maintenance('POST', '/full-seed', { action: 'run-saudi', password: secrets.enaraPassword });
    const teacher = await enaraApi.post<{ token: string; user: Record<string, unknown> }>('/api/auth/login', '', { email: TEACHER, password: secrets.enaraPassword });
    const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'ar-SA' });
    // WhatsApp is not reachable from the test stack: answer its link locally and record it.
    await context.route(/https:\/\/wa\.me\//, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<p>wa</p>' }));
    await context.addInitScript(([t, u]) => { localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', 'admin'); }, [teacher.token, JSON.stringify(teacher.user)] as const);
    const page = await context.newPage();
    page.on('pageerror', (e) => console.log('[pageerror saudi parent report]', String(e).slice(0, 400)));
    await page.goto(`${ENARA}/sa/parents`);
    await expect(page.getByTestId('sa-parent-list')).toBeVisible({ timeout: 45_000 });
    await page.getByTestId(`sa-open-report-${LEARNER}`).click();
    const report = page.getByTestId('sa-parent-report');
    await expect(report).toBeVisible({ timeout: 30_000 });
    await expect(report).toContainText('مدارس الرياض الأهلية (تجريبية)');
    await expect(page.getByTestId('sa-pr-strengths')).toBeVisible();
    await expect(page.getByTestId('sa-pr-attendance')).toContainText('أيام الدراسة');
    // Behaviour notes are on for the Saudi school since PR 6 (LMS_SA_BEHAVIOUR_SCHOOLS), so the report shows the behaviour section.
    await expect(page.getByTestId('sa-pr-behaviour')).toContainText('درجة السلوك');
    await expect(page.getByTestId('sa-pr-message')).toHaveValue(/^السلام عليكم/);
    await shot(page, 'saudi-55-01-report');

    await page.getByTestId('sa-pr-message').fill('السلام عليكم، ولي أمر الطالب راكان المحترم، هذا تقرير مستوى ابنكم: {link}');
    const popup = page.waitForEvent('popup');
    await page.getByTestId('sa-pr-whatsapp').click();
    const wa = await popup;
    await expect.poll(() => wa.url(), { timeout: 30_000 }).toMatch(/^https:\/\/wa\.me\/\?text=/);
    const text = decodeURIComponent(wa.url().split('text=')[1]);
    expect(text).toContain('هذا تقرير مستوى ابنكم');
    const link = /https:\/\/\S+\/sa\/r\/\S+/.exec(text)![0];
    await expect(page.getByTestId('sa-pr-shared')).toContainText('/sa/r/');

    // The parent: no sign-in, the same report; printable.
    const parent = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'ar-SA' });
    const pp = await parent.newPage();
    await pp.goto(link.replace(/^https:\/\/[^/]+/, ENARA));
    await expect(pp.getByTestId('sa-parent-report')).toContainText('نقاط القوة', { timeout: 45_000 });
    await shot(pp, 'saudi-55-02-parent');
    await pp.emulateMedia({ media: 'print' });
    const pdf = await pp.pdf({ format: 'A4', printBackground: true });
    expect(pdf.subarray(0, 4).toString('latin1')).toBe('%PDF');
    await pp.goto(`${ENARA}/sa/r/aaaaaaaaaaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb`);
    await expect(pp.getByTestId('sa-pr-expired')).toBeVisible({ timeout: 30_000 });
    await parent.close();
    await context.close();
  });
});
