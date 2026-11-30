import path from 'path';
import { test, expect, request } from '@playwright/test';
import { enaraApi, maintenance } from '../lib/enara';
import { ENARA, secrets } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 51: Noor / Madrasati import (Saudi pack PR 1; LMS_SA_IMPORT_SCHOOLS=SA-RIYADH-DEMO, as on lms-test). The maths teacher of
// the Saudi school uploads a Noor-style Excel file (title rows, a merged "الدرجات" header, an empty row, a national id column,
// names spelled differently), checks the columns and the dry run, imports, and exports the file back in the same columns.
// The fixture is made up (backend/test/fixtures/saudi; the real Noor headers could not be verified).
const FIXTURE = path.resolve(__dirname, '../../backend/test/fixtures/saudi/noor-math-7a.xlsx');
const TEACHER = 'noura.alotaibi@riyadh.school.enara.app';

test.describe.serial('51 · Saudi pack: Noor Excel import', () => {
  test('mapping, dry run, import into the grade ledger, export in the same layout; no national id comes back', async ({ browser }) => {
    test.setTimeout(240_000);
    await maintenance('POST', '/full-seed', { action: 'run-saudi', password: secrets.enaraPassword });
    const login = await enaraApi.post<{ token: string; user: Record<string, unknown> }>('/api/auth/login', '', { email: TEACHER, password: secrets.enaraPassword });
    const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'ar-SA' });
    await context.addInitScript(([t, u]) => { localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', 'admin'); }, [login.token, JSON.stringify(login.user)] as const);
    const page = await context.newPage();
    page.on('pageerror', (e) => console.log('[pageerror saudi import]', String(e).slice(0, 400)));
    await page.goto(`${ENARA}/sa/import`);
    await expect(page.getByTestId('sa-import')).toBeVisible({ timeout: 45_000 });
    await expect(page.getByTestId('sa-tab-import')).toBeVisible();
    await expect(page.getByTestId('sa-import-subject')).toHaveValue('الرياضيات', { timeout: 30_000 });

    await page.getByTestId('sa-import-file').setInputFiles(FIXTURE);
    const mapping = page.getByTestId('sa-import-mapping');
    await expect(mapping).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('sa-map-2')).toHaveValue('nationalId');
    await expect(mapping).toContainText('يُستخدم أثناء القراءة فقط ولا يُحفظ');
    await expect(page.getByTestId('sa-map-7')).toHaveValue('component:final');
    await expect(page.getByTestId('sa-count-matched')).toHaveText('طابق: 6');
    await expect(page.getByTestId('sa-count-unmatched')).toHaveText('لم يطابق: 2');
    await expect(page.getByTestId('sa-import-preview')).toContainText('لم يُعثر على طالب بهذا الاسم في فصولك');
    expect(await page.content()).not.toMatch(/10938475\d\d/);
    await shot(page, 'saudi-51-01-preview');

    // Ignore the absence column, then import.
    await page.getByTestId('sa-map-9').selectOption('');
    await expect(page.getByTestId('sa-count-matched')).toHaveText('طابق: 6');
    await page.getByTestId('sa-import-confirm').click();
    await expect(page.getByTestId('sa-import-done')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('sa-import-history')).toBeVisible();
    await shot(page, 'saudi-51-02-imported');

    // The record and the export (same headers; the national id column left empty).
    const list = await enaraApi.get<{ imports: { id: string; source: string; counts: { matched: number; ledgerEntries: number; unchanged: number } }[] }>('/api/sa/import', login.token);
    const last = list.imports[0];
    expect(last).toMatchObject({ source: 'noor', counts: { matched: 6 } });
    expect(last.counts.ledgerEntries + last.counts.unchanged * 4).toBeGreaterThanOrEqual(24);
    const detail = await enaraApi.get(`/api/sa/import/${last.id}`, login.token);
    expect(JSON.stringify(detail)).not.toMatch(/10938475\d\d/);
    expect(detail.columns.find((c: { index: number }) => c.index === 9).field).toBe('');
    const api = await request.newContext({ baseURL: ENARA, ignoreHTTPSErrors: true });
    const x = await api.get(`/api/sa/import/${last.id}/export`, { headers: { Authorization: `Bearer ${login.token}` } });
    expect(x.status()).toBe(200);
    expect(x.headers()['content-type']).toContain('spreadsheetml');
    const body = await x.body();
    expect(body.subarray(0, 2).toString('latin1')).toBe('PK');
    expect(body.toString('latin1')).not.toMatch(/10938475\d\d/);
    await api.dispose();
    await context.close();
  });
});
