import { test, expect } from '@playwright/test';
import { enaraApi, maintenance } from '../lib/enara';
import { ENARA, secrets } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 54: lesson plans on the Saudi template (Saudi pack PR 4; LMS_SA_LESSONS_SCHOOLS=SA-RIYADH-DEMO, as on lms-test). The school
// admin renames a template field in the settings; the maths teacher prepares a lesson whose objectives come from a table of
// specifications, fills the fields, saves it, and prints it. The page says the template is not an official form.
const TEACHER = 'noura.alotaibi@riyadh.school.enara.app';
const ADMIN = 'admin@riyadh.school.enara.app';

test.describe.serial('54 · Saudi pack: lesson plans on the school template', () => {
  test('template field renamed by the school; a lesson from a spec table is prepared, saved and printed', async ({ browser }) => {
    test.setTimeout(240_000);
    await maintenance('POST', '/full-seed', { action: 'run-saudi', password: secrets.enaraPassword });
    const signIn = (email: string) => enaraApi.post<{ token: string; user: Record<string, unknown> }>('/api/auth/login', '', { email, password: secrets.enaraPassword });
    const admin = await signIn(ADMIN);
    const cfg = await enaraApi.get('/api/sa/config', admin.token);
    const next = JSON.parse(JSON.stringify(cfg.config));
    next.lessonTemplate.find((f: { key: string }) => f.key === 'warmup').label = 'التهيئة للدرس';
    await enaraApi.put('/api/sa/config', admin.token, { config: next });

    const teacher = await signIn(TEACHER);
    const spec = await enaraApi.post('/api/sa/spec', teacher.token, { title: 'جدول الوحدة الأولى', curriculumId: 'CUR-SA-MATH', totalItems: 8, topics: [{ objectiveId: 'CUR-SA-MATH-O2', weight: 1 }, { objectiveId: 'CUR-SA-MATH-O3', weight: 1 }], levels: [{ level: 1, weight: 1 }, { level: 3, weight: 1 }] });

    const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'ar-SA' });
    await context.addInitScript(([t, u]) => { localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', 'admin'); }, [teacher.token, JSON.stringify(teacher.user)] as const);
    const page = await context.newPage();
    page.on('pageerror', (e) => console.log('[pageerror saudi lessons]', String(e).slice(0, 400)));
    await page.goto(`${ENARA}/sa/lessons`);
    await expect(page.getByTestId('sa-lesson-list')).toBeVisible({ timeout: 45_000 });
    await page.getByTestId('sa-lesson-new').click();
    await expect(page.getByTestId('sa-lesson-create')).toContainText('ليس نموذجاً رسمياً');
    await page.getByTestId('sa-lesson-title').fill('جمع الأعداد الصحيحة وضربها');
    await page.getByTestId('sa-lesson-spec').selectOption(spec.id);
    await page.getByTestId('sa-lesson-create-btn').click();
    await expect(page).toHaveURL(/\/sa\/lessons\/lp_[0-9a-f]+$/, { timeout: 30_000 });

    const fields = page.getByTestId('sa-lesson-fields');
    await expect(fields).toContainText('التهيئة للدرس');
    await expect(page.getByTestId('sa-lesson-input-objectives')).toHaveValue(/أن يتمكّن الطالب من جمع الأعداد الصحيحة وطرحها/);
    await expect(page.getByTestId('sa-lesson-spec-link')).toContainText('ضرب الأعداد الصحيحة وقسمتها');
    await page.getByTestId('sa-lesson-input-warmup').fill('سؤال عن درجات الحرارة تحت الصفر في الشتاء');
    await page.getByTestId('sa-lesson-input-strategies').fill('التعلّم التعاوني\nفكّر، زاوج، شارك');
    await page.getByTestId('sa-lesson-input-homework').fill('حل تمارين الصفحة 45');
    await page.getByTestId('sa-lesson-save').click();
    await expect(page.getByTestId('sa-lesson-msg')).toHaveText('حُفظ التحضير (النسخة 1).', { timeout: 30_000 });
    await shot(page, 'saudi-54-01-lesson');

    const id = page.url().split('/').pop()!;
    const saved = await enaraApi.get(`/api/sa/lessons/${id}`, teacher.token);
    expect(saved.lesson).toMatchObject({ status: 'saved', version: 1, specId: spec.id, objectiveIds: ['CUR-SA-MATH-O2', 'CUR-SA-MATH-O3'] });
    expect(saved.lesson.sections.find((s: { key: string }) => s.key === 'strategies').content).toContain('فكّر، زاوج، شارك');

    await page.emulateMedia({ media: 'print' });
    await expect(page.getByTestId('sa-lesson-save')).toBeHidden();
    await expect(fields).toContainText('حل تمارين الصفحة 45');
    const pdf = await page.pdf({ format: 'A4', printBackground: true });
    expect(pdf.subarray(0, 4).toString('latin1')).toBe('%PDF');
    await context.close();
    // Back to the default template, so a later run starts the same.
    await enaraApi.put('/api/sa/config', admin.token, { config: cfg.config });
  });
});
