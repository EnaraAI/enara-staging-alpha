import { test, expect } from '@playwright/test';
import { enaraApi, maintenance } from '../lib/enara';
import { ENARA, secrets } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 57: the teacher performance file (Saudi pack PR 7; LMS_SA_PORTFOLIO_SCHOOLS=SA-RIYADH-DEMO, as on lms-test). The maths teacher
// prepares and saves a lesson (its strategies) and notes a learner; her file shows that evidence under the right elements. She adds
// a PLC record with a PDF, then prints the file by element. The school admin reads her file, read-only.
const TEACHER = 'noura.alotaibi@riyadh.school.enara.app';
const ADMIN = 'admin@riyadh.school.enara.app';

test.describe.serial('57 · Saudi pack: teacher performance file', () => {
  test('evidence gathered from ENARA, a PLC record added, printed by element; the admin reads it', async ({ browser }) => {
    test.setTimeout(240_000);
    await maintenance('POST', '/full-seed', { action: 'run-saudi', password: secrets.enaraPassword });
    const signIn = (email: string) => enaraApi.post<{ token: string; user: Record<string, unknown> }>('/api/auth/login', '', { email, password: secrets.enaraPassword });
    const teacher = await signIn(TEACHER);
    const lesson = await enaraApi.post('/api/sa/lessons', teacher.token, { curriculumId: 'CUR-SA-MATH', title: 'قسمة الأعداد الصحيحة', lessonId: 'CUR-SA-MATH-L4' });
    await enaraApi.put(`/api/sa/lessons/${lesson.id}`, teacher.token, { sections: [{ key: 'strategies', content: 'التعلّم بالأقران\nالعصف الذهني' }] });
    await enaraApi.post(`/api/sa/lessons/${lesson.id}/save`, teacher.token, {});

    const open = async (u: { token: string; user: Record<string, unknown> }) => {
      const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'ar-SA' });
      await context.addInitScript(([t, uu]) => { localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', uu); localStorage.setItem('enara_ui_role', 'admin'); localStorage.setItem('enara_sa_demo_tour_v1', '{"hidden":true}'); }, [u.token, JSON.stringify(u.user)] as const);
      const page = await context.newPage();
      page.on('pageerror', (e) => console.log('[pageerror saudi portfolio]', String(e).slice(0, 400)));
      await page.goto(`${ENARA}/sa/portfolio`);
      return { context, page };
    };
    const t = await open(teacher);
    await expect(t.page.getByTestId('sa-portfolio')).toBeVisible({ timeout: 45_000 });
    await expect(t.page.getByTestId('sa-pf-e6')).toContainText('تحضير درس: قسمة الأعداد الصحيحة');
    await expect(t.page.getByTestId('sa-pf-e4')).toContainText('التعلّم بالأقران');
    await expect(t.page.getByTestId('sa-pf-e9')).toContainText('ملاحظات سلوك مسجّلة'); // the school's behaviour notes (seed)
    await expect(t.page.getByTestId('sa-portfolio')).toContainText('الإصدار الثاني 2026م'); // elements official (PR 10)
    await expect(t.page.getByTestId('sa-portfolio')).toContainText('الشواهد: غير موثّقة رسمياً');

    await t.page.getByTestId('sa-pf-add-e2').click();
    await t.page.getByTestId('sa-pf-title-e2').fill('مجتمع تعلّم مهني: التعلّم النشط في الرياضيات');
    await t.page.getByTestId('sa-pf-file-e2').setInputFiles({ name: 'محضر-المجتمع.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% PLC record\n%%EOF\n') });
    await t.page.getByTestId('sa-pf-save-e2').click();
    await expect(t.page.getByTestId('sa-pf-e2')).toContainText('مجتمع تعلّم مهني: التعلّم النشط في الرياضيات', { timeout: 30_000 });
    await expect(t.page.getByTestId('sa-pf-e2')).toContainText('محضر-المجتمع.pdf');
    await shot(t.page, 'saudi-57-01-file');
    await t.page.emulateMedia({ media: 'print' });
    await expect(t.page.getByTestId('sa-pf-print')).toBeHidden();
    const pdf = await t.page.pdf({ format: 'A4', printBackground: true });
    expect(pdf.subarray(0, 4).toString('latin1')).toBe('%PDF');
    await t.context.close();

    const admin = await signIn(ADMIN);
    const teachers = await enaraApi.get('/api/sa/portfolio/teachers', admin.token);
    const nora = teachers.teachers.find((x: { name: string }) => x.name === 'نورة العتيبي');
    const file = await enaraApi.get(`/api/sa/portfolio?teacherId=${nora.id}`, admin.token);
    expect(file).toMatchObject({ readOnly: true, teacher: { name: 'نورة العتيبي' } });
    expect(file.elements.find((e: { key: string }) => e.key === 'e2').items[0].file.name).toBe('محضر-المجتمع.pdf');
  });
});
