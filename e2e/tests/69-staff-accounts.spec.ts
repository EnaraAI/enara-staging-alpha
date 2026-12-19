import { test, expect, request, type APIRequestContext } from '@playwright/test';
import { ENARA } from '../lib/env';
import { enaraApi, enaraUiSession, login } from '../lib/enara';
import { shot } from '../lib/state';

// Scenario 69: a school admin makes accounts for teachers and academic managers.
//   1. API: School A's admin creates a teacher with a password; the teacher signs in, can do nothing until
//      choosing their own password, then works; the old session ends.
//   2. UI: the admin creates an academic manager on People (the password is shown once); the academic manager
//      signs in, gets "Choose your own password", saves one and lands on their dashboard.
//   3. UI: the admin gives the academic manager a new password; the old one stops working.
//   4. Limits: no school admin accounts, no accounts by a teacher; accounts stay in the admin's school.
// Synthetic accounts on a reserved domain; disabled at the end.
const RUN = Date.now();
const teacherEmail = `staff-teacher-${RUN}@lms-test.example`;
const amEmail = `staff-am-${RUN}@lms-test.example`;
const st: { teacherId?: string; amId?: string; amPassword?: string } = {};

let ctx: APIRequestContext | undefined;
async function raw(method: string, path: string, token: string, body?: unknown) {
  ctx ??= await request.newContext({ baseURL: ENARA, ignoreHTTPSErrors: true, timeout: 60_000 });
  const r = await ctx.fetch(path, { method, headers: token ? { Authorization: `Bearer ${token}` } : {}, data: body });
  return { status: r.status(), body: await r.json().catch(() => ({})) as any };
}
const signIn = (email: string, password: string) => raw('POST', '/api/auth/login', '', { email, password });

test.describe.serial('69 · School admin makes teacher and academic manager accounts', () => {
  test('API: a teacher account with a generated password must choose its own before anything works', async () => {
    const admin = await login('admin.a');
    const made = await enaraApi.post('/api/workspace/users', admin, { name: `Teacher ${RUN}`, email: teacherEmail, role: 'teacher' });
    expect(made.user).toMatchObject({ email: teacherEmail, role: 'teacher', status: 'active' });
    expect(made.password).toMatch(/^[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}$/);
    st.teacherId = made.user.id;
    const users = await enaraApi.get('/api/workspace/users', admin);
    expect(JSON.stringify(users)).not.toContain(made.password);

    const first = await signIn(teacherEmail, made.password);
    expect(first.status).toBe(200);
    expect(first.body.user).toMatchObject({ role: 'teacher', mustChangePassword: true });
    const blocked = await raw('GET', '/api/curriculums', first.body.token);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
    const changed = await raw('POST', '/api/auth/password/change', first.body.token, { currentPassword: made.password, newPassword: `own-pass-${RUN}` });
    expect(changed.status).toBe(200);
    expect((await raw('GET', '/api/curriculums', changed.body.token)).status).toBe(200);
    expect((await raw('GET', '/api/auth/session', first.body.token)).status).toBe(401);
    expect((await signIn(teacherEmail, made.password)).status).toBe(401);
  });

  test('UI: the admin creates an academic manager; they sign in and choose their own password', async ({ browser }) => {
    const { context, page } = await enaraUiSession(browser, 'admin.a');
    await page.getByRole('button', { name: 'People', exact: true }).first().click();
    const form = page.getByRole('form', { name: 'Create an account' });
    await expect(form).toBeVisible({ timeout: 30_000 });
    await form.getByLabel('Name').fill(`Academic manager ${RUN}`);
    await form.getByLabel('Email').fill(amEmail);
    await form.getByLabel('Role').selectOption('academic_manager');
    await form.getByRole('button', { name: 'Create account' }).click();
    const box = page.getByRole('status', { name: 'Sign-in details' });
    await expect(box).toBeVisible({ timeout: 30_000 });
    await expect(box).toContainText(amEmail);
    // The confirmation is a short light note at the top centre, under the header.
    const note = page.getByRole('region', { name: 'Notifications' }).locator('[data-note="success"]');
    await expect(note).toContainText('Account created');
    // The note slides down 12px as it appears, so wait for it to settle before measuring.
    await expect.poll(async () => (await note.boundingBox())?.y ?? 0, { timeout: 5_000 }).toBeGreaterThanOrEqual(76);
    const nb = await note.boundingBox();
    expect(nb).not.toBeNull();
    expect(Math.abs(nb!.x + nb!.width / 2 - 1366 / 2)).toBeLessThan(40);
    st.amPassword = (await box.getByTestId('temporary-password').innerText()).trim();
    expect(st.amPassword).toMatch(/^[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}$/);
    await shot(page, '69-staff-01-created');
    await expect(page.getByRole('row', { name: new RegExp(amEmail) })).toBeVisible({ timeout: 30_000 });
    await context.close();

    const am = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1366, height: 900 }, deviceScaleFactor: 1 });
    const p = await am.newPage();
    await p.addLocatorHandler(p.getByRole('button', { name: /Skip tour|تخطّي الجولة/ }), async (b) => { await b.click(); });
    await p.goto(`${ENARA}/`);
    await p.locator('#si-email').fill(amEmail);
    await p.locator('#si-pass').fill(st.amPassword);
    await p.getByRole('button', { name: 'Continue' }).click();
    const change = p.getByRole('form', { name: 'Choose your own password' });
    await expect(change).toBeVisible({ timeout: 30_000 });
    await shot(p, '69-staff-02-choose-password');
    await change.getByLabel('Temporary password').fill(st.amPassword);
    await change.getByLabel('New password').fill(`am-own-pass-${RUN}`);
    await change.getByLabel('Type it again').fill(`am-own-pass-${RUN}`);
    await change.getByRole('button', { name: 'Save and continue' }).click();
    await expect(change).toHaveCount(0, { timeout: 30_000 });
    await expect.poll(() => p.evaluate(() => JSON.parse(localStorage.getItem('enara_user') || '{}').mustChangePassword ?? false)).toBe(false);
    await shot(p, '69-staff-03-dashboard');
    await am.close();
    expect((await signIn(amEmail, `am-own-pass-${RUN}`)).body.user?.mustChangePassword).toBeUndefined();
    st.amId = (await enaraApi.get('/api/workspace/users', await login('admin.a'))).users.find((u: { email: string }) => u.email === amEmail)?.id;
    expect(st.amId).toBeTruthy();
  });

  test('UI: the admin gives the academic manager a new password; the old one stops working', async ({ browser }) => {
    const { context, page } = await enaraUiSession(browser, 'admin.a');
    await page.getByRole('button', { name: 'People', exact: true }).first().click();
    const row = page.getByRole('row', { name: new RegExp(amEmail) });
    await expect(row).toBeVisible({ timeout: 30_000 });
    page.once('dialog', (d) => d.accept());
    await row.getByRole('button', { name: 'New password' }).click();
    const box = page.getByRole('status', { name: 'Sign-in details' });
    await expect(box).toContainText('New password', { timeout: 30_000 });
    const temp = (await box.getByTestId('temporary-password').innerText()).trim();
    await shot(page, '69-staff-04-new-password');
    await context.close();
    expect((await signIn(amEmail, `am-own-pass-${RUN}`)).status).toBe(401);
    const next = await signIn(amEmail, temp);
    expect(next.status).toBe(200);
    expect(next.body.user.mustChangePassword).toBe(true);
  });

  test('limits: no school admin accounts, nothing from a teacher, always the admin\'s own school', async () => {
    const admin = await login('admin.a');
    const asAdmin = await raw('POST', '/api/workspace/users', admin, { email: `staff-x-${RUN}@lms-test.example`, role: 'admin' });
    expect(asAdmin.status).toBe(400);
    expect(asAdmin.body.error.code).toBe('INVALID_ROLE');
    expect((await raw('POST', '/api/workspace/users', await login('teacher.a1'), { email: `staff-y-${RUN}@lms-test.example`, role: 'teacher' })).status).toBe(403);
    const other = await raw('POST', '/api/workspace/users?institutionId=LT-SCHOOL-B', admin, { email: `staff-z-${RUN}@lms-test.example`, role: 'teacher', institutionId: 'LT-SCHOOL-B' });
    expect(other.status).toBe(201);
    expect((await signIn(`staff-z-${RUN}@lms-test.example`, other.body.password)).body.user.institutionId).not.toBe('LT-SCHOOL-B');
    // School B's admin does not see or reset School A's accounts.
    expect((await raw('POST', `/api/workspace/users/${st.teacherId}/password`, await login('admin.b'), {})).status).toBe(404);
    for (const id of [st.teacherId, st.amId, other.body.user.id]) if (id) await enaraApi.put(`/api/workspace/users/${id}/status`, admin, { status: 'disabled' });
  });
});
