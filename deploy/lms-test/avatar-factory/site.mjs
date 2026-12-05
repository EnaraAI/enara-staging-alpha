// ONE-OFF check of the Avatar characters page on lms-test.enara.app ONLY (test.enara.app is frozen: never called).
// Seed accounts sign in with the shared seed password (GitHub secret SEED_USER_PASSWORD, never printed). Reads only:
// nothing is uploaded, published or retried, so no factory build runs. Prints roles and status codes, never emails or
// tokens. Screenshots (en, ar, teacher menu) go to $OUT.
import { chromium } from 'playwright';
import fs from 'fs';

const SITE = 'https://lms-test.enara.app';
const PW = process.env.SEED_USER_PASSWORD;
const OUT = process.env.OUT || 'site-out';
const ADMINS = ['ahmed.anwar@school.enara.app', 'admin@riyadh.school.enara.app', 'taha.abdelaziz@school.enara.app']; // school admins (full seed, Saudi seed)
const ENARA_ADMIN = 'mariam.shawky@school.enara.app'; // platform admin (full seed)
const PARENTS = ['mostafa.badawi@school.enara.app', 'mona.haddad@school.enara.app', 'ghada.kim@school.enara.app']; // sign in by password
if (!PW) throw new Error('SEED_USER_PASSWORD is not set');
fs.mkdirSync(OUT, { recursive: true });
const log = (...a) => console.log(...a);
let failed = false;
const check = (ok, what) => { log(`${ok ? 'PASS' : 'FAIL'} ${what}`); if (!ok) failed = true; };

async function call(path, token, init = {}) {
  const r = await fetch(SITE + path, { ...init, headers: { ...(init.headers || {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, signal: AbortSignal.timeout(60_000) });
  let body = null; try { body = await r.json(); } catch { /* not JSON */ }
  return { status: r.status, body };
}
async function login(email) {
  const r = await call('/api/auth/login', null, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PW }) });
  return { token: r.body?.token, role: r.body?.user?.role, status: r.status };
}

const ROUTES = [
  ['GET', '/api/admin/avatar-characters'],
  ['GET', '/api/admin/avatar-characters/voices'],
  ['GET', '/api/admin/avatar-characters/x1'],
  ['GET', '/api/admin/avatar-characters/x1/files/start_frame.png'],
  ['POST', '/api/admin/avatar-characters'],
  ['POST', '/api/admin/avatar-characters/x1/publish'],
  ['POST', '/api/admin/avatar-characters/x1/unpublish'],
  ['POST', '/api/admin/avatar-characters/x1/retry'],
];

// 1. No session: 401 everywhere.
for (const [m, p] of ROUTES) { const r = await call(p, null, { method: m }); check(r.status === 401, `no session ${m} ${p} -> ${r.status}`); }

// 2. Admin: the list and the factory's voices through lms-test (end to end). A factory auth error (an old warm
//    factory container with the previous key) is retried once after 5 minutes.
let admin = { status: 0 }; let ADMIN = '';
for (const [i, email] of ADMINS.entries()) { admin = await login(email); log(`admin candidate ${i + 1} sign-in -> ${admin.status} ${admin.role ?? ''}`); if (admin.token) { ADMIN = email; break; } }
check(Boolean(admin.token), `admin sign-in (role ${admin.role ?? '-'}) -> ${admin.status}`);
if (!admin.token) process.exit(1);
let voices = await call('/api/admin/avatar-characters/voices', admin.token);
if (voices.status !== 200 && voices.body?.error?.code === 'AVATAR_FACTORY_AUTH') {
  log(`voices -> ${voices.status} AVATAR_FACTORY_AUTH: waiting 5 min for old factory containers to idle out, then once more`);
  await new Promise((r) => setTimeout(r, 300_000));
  voices = await call('/api/admin/avatar-characters/voices', admin.token);
}
check(voices.status === 200, `admin GET /voices (lms-test -> factory GET /voices) -> ${voices.status} ${voices.body?.error?.code ?? ''} voices=${Array.isArray(voices.body?.voices) ? voices.body.voices.length : '-'}`);
const list = await call('/api/admin/avatar-characters', admin.token);
const ea = await login(ENARA_ADMIN);
if (ea.token) { const r = await call('/api/admin/avatar-characters', ea.token); check(r.status === 200, `enara-admin (role ${ea.role}) GET list -> ${r.status}`); }
else log(`enara-admin sign-in -> ${ea.status} (not checked)`);
check(list.status === 200, `admin GET list -> ${list.status} ${list.body?.error?.code ?? ''} characters=${Array.isArray(list.body?.characters) ? list.body.characters.length : '-'}`);
const missing = await call('/api/admin/avatar-characters/does-not-exist-e2e', admin.token);
log(`admin GET unknown id -> ${missing.status} ${missing.body?.error?.code ?? ''}`);

// 3. Other roles of the admin's school: 403 on every route (read-only for POSTs: they are refused before any work).
const users = (await call('/api/workspace/users', admin.token)).body?.users ?? [];
const roles = ['teacher', 'academic_manager', 'student', 'parent'];
const others = {};
for (const role of roles) {
  const pool = role === 'parent' ? PARENTS.map((email) => ({ email })) : users.filter((x) => x.role === role && x.status !== 'disabled').slice(0, 3);
  for (const u of pool) {
    const s = await login(u.email);
    if (s.token) { others[role] = { ...s, email: u.email }; break; }
  }
}
for (const role of roles) {
  const s = others[role];
  if (!s) { log(`SKIP ${role}: no seed account of this role signs in with the seed password in the admin's school`); continue; }
  for (const [m, p] of ROUTES) { const r = await call(p, s.token, { method: m }); check(r.status === 403, `${role} ${m} ${p} -> ${r.status} ${r.body?.error?.code ?? ''}`); }
}

// 4. The page: admin (en, ar), and a teacher has no menu item.
const browser = await chromium.launch();
async function signIn(email, tab) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  await page.addLocatorHandler(page.getByRole('button', { name: 'Skip tour' }), async (b) => { await b.click(); });
  await page.goto(`${SITE}/`);
  await page.getByRole('tab', { name: tab, exact: true }).click();
  await page.locator('#si-email').fill(email);
  await page.locator('#si-pass').fill(PW);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForFunction(() => !!(sessionStorage.getItem('enara_token') || localStorage.getItem('enara_token')), null, { timeout: 45_000 });
  return { ctx, page };
}
try {
  const { ctx, page } = await signIn(ADMIN, 'School staff');
  await page.getByRole('button', { name: 'Avatar characters', exact: true }).first().click({ timeout: 45_000 });
  await page.getByTestId('avatar-characters').waitFor({ timeout: 30_000 });
  await page.waitForTimeout(2500);
  const form = await page.getByTestId('avatar-upload-form').count();
  const notConfigured = await page.getByTestId('avatar-not-configured').count();
  const voiceOptions = await page.getByTestId('avatar-voice').locator('option').count().catch(() => 0);
  check(form === 1 && notConfigured === 0, `admin page loads: upload form ${form}, not-configured notice ${notConfigured}, voice options ${voiceOptions}`);
  await page.screenshot({ path: `${OUT}/lms-test-01-admin-en.png`, fullPage: true });
  await page.getByTestId('lms-lang-ar').click();
  await page.waitForTimeout(800);
  check(await page.getByTestId('avatar-characters').evaluate((el) => getComputedStyle(el).direction === 'rtl' || el.closest('[dir=rtl]') !== null), 'admin page in Arabic is right-to-left');
  await page.screenshot({ path: `${OUT}/lms-test-02-admin-ar.png`, fullPage: true });
  await page.getByTestId('lms-lang-en').click();
  await ctx.close();
} catch (e) { check(false, `admin page: ${String(e).split('\n')[0].slice(0, 200)}`); }
if (others.teacher) {
  try {
    const t = await signIn(others.teacher.email, 'School staff');
    await t.page.waitForTimeout(6000);
    const items = await t.page.getByRole('button', { name: 'Avatar characters', exact: true }).count();
    check(items === 0, `teacher sees the menu item: ${items}`);
    await t.page.screenshot({ path: `${OUT}/lms-test-03-teacher-no-item.png` });
    await t.ctx.close();
  } catch (e) { log(`teacher page: ${String(e).split('\n')[0].slice(0, 200)}`); }
}
await browser.close();
log(failed ? 'RESULT: FAIL' : 'RESULT: PASS');
process.exit(failed ? 1 : 0);
