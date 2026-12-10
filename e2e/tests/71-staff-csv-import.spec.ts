import { test, expect, request, type APIRequestContext } from '@playwright/test';
import fs from 'fs';
import { ENARA } from '../lib/env';
import { enaraApi, enaraUiSession, login } from '../lib/enara';
import { shot } from '../lib/state';

// Scenario 71: a school admin creates many teachers and academic managers from a CSV file.
//   1. UI: People → "Upload a CSV file". The rows are checked first (nothing created), a bad row says why,
//      then "Create" makes the ready ones and downloads a sign-in details file with each temporary password.
//   2. A created teacher signs in with the password from that file and must choose their own.
//   3. Limits: a teacher cannot import; a second upload of the same file creates nobody.
// Synthetic accounts on a reserved domain; disabled at the end.
const RUN = Date.now();
const t1 = `csv-teacher-${RUN}@lms-test.example`;
const am1 = `csv-am-${RUN}@lms-test.example`;
const CSV = `name,email,role\nCSV Teacher ${RUN},${t1},Teacher\nCSV Manager ${RUN},${am1},Academic Manager\nNo Role ${RUN},csv-x-${RUN}@lms-test.example,Principal\n`;

let ctx: APIRequestContext | undefined;
async function raw(method: string, path: string, token: string, body?: unknown) {
  ctx ??= await request.newContext({ baseURL: ENARA, ignoreHTTPSErrors: true, timeout: 60_000 });
  const r = await ctx.fetch(path, { method, headers: token ? { Authorization: `Bearer ${token}` } : {}, data: body });
  return { status: r.status(), body: await r.json().catch(() => ({})) as any };
}

test.describe.serial('71 · Staff accounts from a CSV file', () => {
  const st: { password?: string } = {};

  test('UI: check the file, create the ready rows, download the sign-in details', async ({ browser }) => {
    const { context, page } = await enaraUiSession(browser, 'admin.a');
    await page.getByRole('button', { name: 'People', exact: true }).first().click();
    await page.getByRole('tab', { name: 'Upload a CSV file' }).click();
    const panel = page.getByRole('region', { name: 'Upload a CSV file' });
    await expect(panel).toBeVisible({ timeout: 30_000 });
    await panel.getByTestId('staff-csv-input').setInputFiles({ name: 'staff.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV) });
    await expect(panel.getByTestId('staff-import-summary')).toContainText('2 of 3 ready to create', { timeout: 30_000 });
    await expect(panel.getByRole('row', { name: /Principal/ })).toContainText('Role must be Teacher or Academic Manager');
    // Nothing was created by the check.
    const before = await enaraApi.get('/api/workspace/users', await login('admin.a'));
    expect(JSON.stringify(before)).not.toContain(t1);
    await shot(page, '71-staff-csv-01-checked');

    const downloading = page.waitForEvent('download');
    await panel.getByRole('button', { name: 'Create 2 accounts' }).click();
    const file = await downloading;
    const text = fs.readFileSync((await file.path())!, 'utf8');
    expect(text).toContain('temporary password');
    const row = text.split(/\r?\n/).find((l) => l.includes(t1))!;
    st.password = row.split(',')[3];
    expect(st.password).toMatch(/^[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}$/);
    expect(text).toContain(am1);
    await expect(panel.getByTestId('staff-import-done')).toContainText('2 accounts created');
    await shot(page, '71-staff-csv-02-created');
    await expect(page.getByRole('row', { name: new RegExp(am1) }).last()).toBeVisible({ timeout: 30_000 });
    await context.close();
  });

  test('a created teacher signs in with the file\'s password and must choose their own', async () => {
    const first = await raw('POST', '/api/auth/login', '', { email: t1, password: st.password });
    expect(first.status).toBe(200);
    expect(first.body.user).toMatchObject({ role: 'teacher', mustChangePassword: true });
  });

  test('limits: teachers cannot import; the same file again creates nobody; clean up', async () => {
    const rows = [{ line: 2, name: 'x', email: t1, role: 'Teacher' }];
    expect((await raw('POST', '/api/workspace/users/import', await login('teacher.a1'), { rows, dryRun: true })).status).toBe(403);
    const admin = await login('admin.a');
    const again = await enaraApi.post('/api/workspace/users/import', admin, { rows });
    expect(again).toMatchObject({ created: 0 });
    expect(again.rows[0].reason).toBe('An account with this email already exists');
    const users = await enaraApi.get('/api/workspace/users', admin);
    for (const u of users.users.filter((x: any) => [t1, am1].includes(x.email))) await enaraApi.put(`/api/workspace/users/${u.id}/status`, admin, { status: 'disabled' });
  });
});
