import { test, expect, request, type Page } from '@playwright/test';
import { enaraApi, enaraUiSession, login, seedEmail } from '../lib/enara';
import { ENARA, secrets } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 64: Avatar characters / شخصيات الأفاتار (CONTRACT_AVATAR_FACTORY.md). The factory is the E2E stand-in in the ENARA
// container (maintenance/avatarFactoryMock.ts; AVATAR_FACTORY_URL points at it): nothing leaves the stack, nothing is paid. A build
// moves one step every 1.5 seconds; every step picture is the uploaded photo.
//   1. API: admins only on every route. No session 401; teacher, student and parent 403; school admin and ENARA admin 200.
//   2. School admin, "Avatar characters": uploads a photo, a name, a language and a voice; sees the steps run one by one with their
//      pictures, the preview video and the character open to teachers by itself; closes and reopens it; the page in Arabic (RTL).
//   3. A build that stops at a step: the reason and its picture, publishing blocked, Retry finishes it.
//   4. Factory not configured: the page says so, in English and in Arabic.
//   5. Teacher, student and parent never see the menu item; the ENARA admin does.
const RUN = Date.now();
const BASE = '/api/admin/avatar-characters';
const PHOTO = { name: 'face.png', mimeType: 'image/png', buffer: Buffer.from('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', 'base64') };
const ROUTES: [string, string][] = [
  ['GET', BASE], ['GET', `${BASE}/voices`], ['GET', `${BASE}/x1`], ['GET', `${BASE}/x1/files/photo_check.png`],
  ['POST', BASE], ['POST', `${BASE}/x1/publish`], ['POST', `${BASE}/x1/unpublish`], ['POST', `${BASE}/x1/retry`],
];
const STEPS = ['photo_check', 'start_frame', 'face_live', 'gestures', 'logo', 'preview'];
const STUDENT = 'lt-s-a03';
const st: { parent?: string; parentUser?: unknown } = {};

async function statusOf(token: string | undefined, method: string, path: string): Promise<number> {
  const ctx = await request.newContext({ baseURL: ENARA, ignoreHTTPSErrors: true });
  const headers = token ? { Authorization: `Bearer ${token}` } : undefined;
  const res = method === 'GET' ? await ctx.get(path, { headers })
    : path === BASE ? await ctx.post(path, { headers, multipart: { photo: PHOTO, name: 'Nope', lang: 'ar', voice_id: 'e2e-man-ar' } })
      : await ctx.post(path, { headers, data: {} });
  const s = res.status();
  await ctx.dispose();
  return s;
}

async function parentToken(): Promise<string> {
  if (st.parent) return st.parent;
  // Parent access on for School A (as scenario 10 sets it), then a parent of a School A learner, by a code.
  await enaraApi.put('/api/parents-admin/schools/LT-SCHOOL-A/access', await login('enara.admin'), { access: 'free' });
  const code = (await enaraApi.post(`/api/students/${STUDENT.toUpperCase()}/parent-codes`, await login('admin.a'), {})).code as string;
  const started = await enaraApi.post('/api/parents/start', '', { code });
  st.parent = started.token as string;
  st.parentUser = started.user;
  return st.parent!;
}

async function openPage(page: Page) {
  await page.getByRole('button', { name: 'Avatar characters', exact: true }).first().click();
  await expect(page.getByTestId('avatar-characters')).toBeVisible({ timeout: 30_000 });
}

/** Upload through the form; returns the new character's id (the page opens it). */
async function uploadCharacter(page: Page, name: string, lang: 'ar' | 'en' | 'both', voice: string): Promise<string> {
  const form = page.getByTestId('avatar-upload-form');
  await expect(form).toBeVisible({ timeout: 30_000 });
  await form.getByTestId('avatar-photo').setInputFiles(PHOTO);
  await form.getByTestId('avatar-name').fill(name);
  await form.getByTestId('avatar-lang').selectOption(lang);
  await expect(form.getByTestId('avatar-voice').locator(`option[value="${voice}"]`)).toHaveCount(1);
  await form.getByTestId('avatar-voice').selectOption(voice);
  await form.getByTestId('avatar-submit').click();
  const detail = page.getByTestId('avatar-detail');
  await expect(detail).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('avatar-note')).toContainText('The build has started');
  await expect(detail.getByRole('heading', { name })).toBeVisible();
  return (await detail.getAttribute('data-id'))!;
}

const stepState = (page: Page, key: string) => page.getByTestId(`avatar-step-${key}`);

test.describe.serial('64 · Avatar characters (admin only, factory stand-in)', () => {
  test('API: no session 401; teacher, student and parent 403 on every route; admins 200', async () => {
    const teacher = await login('teacher.a1');
    const student = await login(STUDENT);
    const parent = await parentToken();
    for (const [m, p] of ROUTES) {
      expect(await statusOf(undefined, m, p), `anonymous ${m} ${p}`).toBe(401);
      for (const [who, tok] of [['teacher', teacher], ['student', student], ['parent', parent]] as const) expect(await statusOf(tok, m, p), `${who} ${m} ${p}`).toBe(403);
    }
    for (const admin of ['admin.a', 'enara.admin']) {
      const tok = await login(admin);
      expect(Array.isArray((await enaraApi.get(BASE, tok)).characters)).toBe(true);
      const v = (await enaraApi.get(`${BASE}/voices`, tok)).voices as { voice_id: string }[];
      expect(v.map((x) => x.voice_id)).toContain('e2e-woman-ar');
      expect(await statusOf(tok, 'GET', `${BASE}/does-not-exist`)).toBe(404);
    }
    // The file type is checked by its bytes on the server: a GIF named .png is refused before the factory is called.
    const ctx = await request.newContext({ baseURL: ENARA, ignoreHTTPSErrors: true });
    const gif = await ctx.post(BASE, { headers: { Authorization: `Bearer ${await login('admin.a')}` }, multipart: { photo: { name: 'x.png', mimeType: 'image/png', buffer: Buffer.from('GIF89a-not-a-photo') }, name: 'Gif', lang: 'ar', voice_id: 'e2e-man-ar' } });
    expect(gif.status()).toBe(400);
    expect((await gif.json()).error.code).toBe('PHOTO_TYPE');
    await ctx.dispose();
  });

  test('school admin uploads; the steps run with their pictures; preview; open to teachers; close and reopen; Arabic', async ({ browser }) => {
    test.setTimeout(180_000);
    const { context, page } = await enaraUiSession(browser, 'admin.a', 'School staff');
    await openPage(page);
    await shot(page, 'avatar-64-01-page-en');
    const name = `Huda ${RUN}`;
    const id = await uploadCharacter(page, name, 'ar', 'e2e-woman-ar');
    // Steps run one after the other (the page asks every few seconds while it builds).
    await expect(page.getByTestId('avatar-live')).toBeVisible();
    await expect(stepState(page, 'photo_check')).toHaveAttribute('data-state', 'ok', { timeout: 30_000 });
    await expect(page.getByTestId('avatar-step-image-photo_check')).toBeVisible({ timeout: 15_000 });
    await shot(page, 'avatar-64-02-building-en');
    for (const key of STEPS) await expect(stepState(page, key), key).toHaveAttribute('data-state', 'ok', { timeout: 40_000 });
    for (const key of STEPS.slice(0, 5)) await expect(page.getByTestId(`avatar-step-image-${key}`), key).toBeVisible({ timeout: 15_000 });
    // Every check passed: ready, open to teachers by itself, the preview video plays from memory (blob), polling stopped.
    await expect(page.getByTestId('avatar-detail').getByTestId('avatar-state')).toHaveAttribute('data-state', 'ready', { timeout: 15_000 });
    const toggle = page.getByTestId('avatar-publish-toggle');
    await expect(toggle).toBeChecked({ timeout: 15_000 });
    const video = page.getByTestId('avatar-preview');
    await expect(video).toBeVisible({ timeout: 15_000 });
    expect(await video.getAttribute('src')).toMatch(/^blob:/);
    await expect(page.getByTestId('avatar-live')).toHaveCount(0);
    await shot(page, 'avatar-64-03-ready-en');
    // A step picture opens full size (lightbox) and closes again; the preview is shown large.
    expect((await video.boundingBox())!.width).toBeGreaterThan(300);
    await page.getByTestId('avatar-step-open-start_frame').click();
    await expect(page.getByTestId('avatar-lightbox-image')).toBeVisible();
    await shot(page, 'avatar-64-03b-picture-full-size');
    await page.getByTestId('avatar-lightbox-close').click();
    await expect(page.getByTestId('avatar-lightbox')).toHaveCount(0);

    // Close it to teachers, then open it again (the switch); the API agrees each time.
    const admin = await login('admin.a');
    const published = async () => ((await enaraApi.get(BASE, admin)).characters as { id: string; published: boolean }[]).find((c) => c.id === id)?.published;
    await toggle.uncheck();
    await expect(page.getByTestId('avatar-note')).toContainText('Closed');
    await expect(toggle).not.toBeChecked();
    expect(await published()).toBe(false);
    await toggle.check();
    await expect(page.getByTestId('avatar-note')).toContainText('Now open to teachers');
    await expect(toggle).toBeChecked();
    expect(await published()).toBe(true);

    // The same page in Arabic: right to left, Arabic step names.
    await page.getByTestId('lms-lang-ar').click();
    const root = page.getByTestId('avatar-characters');
    await expect(root).toHaveAttribute('dir', 'rtl');
    await expect(root).toContainText('شخصيات الأفاتار');
    await expect(stepState(page, 'gestures')).toContainText('مكتبة الحركات');
    await expect(root).toContainText('مفتوحة للمعلمين');
    await shot(page, 'avatar-64-04-ready-ar');
    await page.getByRole('button', { name: 'كل الشخصيات' }).click();
    await expect(page.getByTestId('avatar-char-row').filter({ hasText: name })).toBeVisible();
    await expect(page.getByTestId('avatar-upload-form')).toContainText('شخصية جديدة');
    await shot(page, 'avatar-64-05-list-ar');
    await page.getByTestId('lms-lang-en').click();
    await expect(root).toHaveAttribute('dir', 'ltr');
    await context.close();
  });

  test('a build that stops at a step: reason and picture shown, publishing blocked, Retry finishes it', async ({ browser }) => {
    test.setTimeout(180_000);
    const { context, page } = await enaraUiSession(browser, 'admin.a', 'School staff');
    await openPage(page);
    const id = await uploadCharacter(page, `Omar [fail] ${RUN}`, 'both', 'e2e-girl-both');
    await expect(stepState(page, 'gestures')).toHaveAttribute('data-state', 'failed', { timeout: 40_000 });
    await expect(page.getByTestId('avatar-step-message-gestures')).toContainText('Hand check failed');
    await expect(page.getByTestId('avatar-step-image-gestures')).toBeVisible({ timeout: 15_000 });
    for (const key of ['logo', 'preview']) await expect(stepState(page, key)).toHaveAttribute('data-state', 'pending');
    await expect(page.getByTestId('avatar-detail').getByTestId('avatar-state')).toHaveAttribute('data-state', 'failed');
    await expect(page.getByTestId('avatar-publish-toggle')).toBeDisabled();
    // The server refuses publishing too (the factory's rule, passed on).
    expect(await statusOf(await login('admin.a'), 'POST', `${BASE}/${id}/publish`)).toBe(409);
    await shot(page, 'avatar-64-06-failed-en');
    await page.getByTestId('avatar-retry').click();
    await expect(page.getByTestId('avatar-note')).toContainText('Retrying');
    for (const key of STEPS) await expect(stepState(page, key), key).toHaveAttribute('data-state', 'ok', { timeout: 40_000 });
    await expect(page.getByTestId('avatar-publish-toggle')).toBeChecked({ timeout: 15_000 });
    await expect(page.getByTestId('avatar-retry')).toHaveCount(0);
    await context.close();
  });

  test('factory not configured: the page says so in English and Arabic', async ({ browser }) => {
    const { context, page } = await enaraUiSession(browser, 'admin.a', 'School staff');
    // As on a server without AVATAR_FACTORY_URL / AVATAR_FACTORY_TOKEN: every route answers 503 AVATAR_FACTORY_UNAVAILABLE.
    await page.route(/\/api\/admin\/avatar-characters/, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'AVATAR_FACTORY_UNAVAILABLE', message: 'Avatar factory not configured', reason: 'not_configured' }, message: 'Avatar factory not configured' }) }));
    await openPage(page);
    const off = page.getByTestId('avatar-not-configured');
    await expect(off).toContainText('The avatar factory is not connected yet.');
    await expect(page.getByTestId('avatar-upload-form')).toHaveCount(0);
    await shot(page, 'avatar-64-07-not-configured-en');
    await page.getByTestId('lms-lang-ar').click();
    await expect(off).toContainText('مصنع الأفاتار غير متصل بعد.');
    await expect(page.getByTestId('avatar-characters')).toHaveAttribute('dir', 'rtl');
    await shot(page, 'avatar-64-08-not-configured-ar');
    await context.close();
  });

  test('teacher, student and parent never see the menu item; the ENARA admin does', async ({ browser }) => {
    test.setTimeout(180_000);
    // Teacher: the staff portal without the item.
    const teacher = await enaraUiSession(browser, 'teacher.a1', 'School staff');
    await expect(teacher.page.getByRole('button', { name: 'Teaching Dashboard', exact: true }).first()).toBeVisible({ timeout: 30_000 });
    await expect(teacher.page.getByRole('button', { name: 'Avatar characters', exact: true })).toHaveCount(0);
    await expect(teacher.page.getByText('شخصيات الأفاتار')).toHaveCount(0);
    await teacher.context.close();

    // Student: their own portal, no item.
    const sctx = await browser.newContext({ ignoreHTTPSErrors: true });
    const sp = await sctx.newPage();
    await sp.addLocatorHandler(sp.getByRole('button', { name: 'Skip tour' }), async (b) => { await b.click(); });
    await sp.goto(`${ENARA}/`);
    await sp.getByRole('tab', { name: 'Student', exact: true }).click();
    await sp.locator('#si-email').fill(seedEmail(STUDENT));
    await sp.locator('#si-pass').fill(secrets.enaraPassword);
    await sp.getByRole('button', { name: 'Continue' }).click();
    await expect.poll(() => sp.evaluate(() => !!(sessionStorage.getItem('enara_token') || localStorage.getItem('enara_token'))), { timeout: 30_000 }).toBe(true);
    await sp.waitForLoadState('networkidle').catch(() => undefined);
    await expect(sp.locator('body')).not.toBeEmpty();
    await expect(sp.getByText('Avatar characters')).toHaveCount(0);
    await expect(sp.getByTestId('avatar-characters')).toHaveCount(0);
    await sctx.close();

    // Parent: the parents area, no item.
    const parent = await parentToken();
    const pctx = await browser.newContext({ ignoreHTTPSErrors: true });
    const pp = await pctx.newPage();
    await pp.goto(`${ENARA}/parents`);
    await pp.evaluate(([t, u]) => { localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', 'parent'); }, [parent, JSON.stringify(st.parentUser ?? { role: 'parent' })] as const);
    await pp.reload();
    await pp.waitForLoadState('networkidle').catch(() => undefined);
    await expect(pp.locator('body')).not.toBeEmpty();
    await expect(pp.getByText('Avatar characters')).toHaveCount(0);
    await expect(pp.getByTestId('avatar-characters')).toHaveCount(0);
    await pctx.close();

    // ENARA admin: the item is there and the page lists the characters made above.
    const ea = await enaraUiSession(browser, 'enara.admin');
    await openPage(ea.page);
    await expect(ea.page.getByTestId('avatar-char-row').filter({ hasText: `Huda ${RUN}` })).toBeVisible({ timeout: 30_000 });
    await ea.context.close();
  });
});
