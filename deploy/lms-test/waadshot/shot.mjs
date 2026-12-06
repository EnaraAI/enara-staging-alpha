// Waad Academy demo school (seed waad-v1, owner 6 Dec 2026): sign in as one account per role with the shared seed password
// (the GitHub secret SEED_USER_PASSWORD; never printed or written) and screenshot each role's home with the school's logo, on a
// desktop and a phone. Read-only. lms-test.enara.app only (assertSiteUrl); test.enara.app is frozen and never called.
import { writeFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { SITE, assertSiteUrl } from '../lib.mjs';

const OUT = process.env.SHOT_OUT || 'out';
const PW = process.env.SEED_USER_PASSWORD;
const D = 'waad.school.enara.app';
const ACCOUNTS = [
  { label: 'admin', email: `admin@${D}`, ui: 'admin', path: '/' },
  { label: 'manager', email: `hala.baeshen@${D}`, ui: 'academic-manager', path: '/' },
  { label: 'teacher', email: `lama.alghamdi@${D}`, ui: 'admin', path: '/' },
  { label: 'student', email: `student01@${D}`, ui: 'student', path: '/' },
  { label: 'student-kids', email: `student23@${D}`, ui: 'student', path: '/' },
  { label: 'parent', email: `parent01@${D}`, ui: 'parent', path: '/parents' },
  { label: 'admin-saudi-tools', email: `admin@${D}`, ui: 'admin', path: '/sa' },
];
mkdirSync(OUT, { recursive: true });
const summary = (s) => { console.log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n`); };
const mask = (t) => String(t).replace(/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, '<jwt>').replace(/[A-Za-z0-9+/_=-]{40,}/g, '<long>');

async function login(email) {
  const r = await fetch(assertSiteUrl(`${SITE}/api/auth/login`), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PW }), signal: AbortSignal.timeout(30_000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || typeof j.token !== 'string') return { status: r.status };
  if (process.env.GITHUB_ACTIONS) process.stdout.write(`::add-mask::${j.token}\n`);
  return { token: j.token, user: j.user };
}

async function main() {
  if (!PW) throw new Error('SEED_USER_PASSWORD is not set');
  const results = [];
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  for (const a of ACCOUNTS) {
    const s = await login(a.email);
    const res = { label: a.label, email: a.email, login: s.token ? 'ok' : `HTTP ${s.status}`, role: s.user?.role ?? null, brand: null, logo: {}, notes: [] };
    results.push(res);
    if (!s.token) continue;
    const b = await fetch(assertSiteUrl(`${SITE}/api/school-brand`), { headers: { Authorization: `Bearer ${s.token}` } });
    const bj = await b.json().catch(() => ({}));
    res.brand = { status: b.status, school: bj.school?.name ?? null, hasLogo: typeof bj.logoDataUrl === 'string' };
    for (const [vp, viewport] of [['desktop', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
      const context = await browser.newContext({ viewport, deviceScaleFactor: 2, locale: 'ar-SA', ...(vp === 'phone' ? { isMobile: true, hasTouch: true } : {}) });
      await context.addInitScript(([t, u, ui]) => {
        try { for (const st of [localStorage, sessionStorage]) { st.setItem('enara_token', t); st.setItem('enara_user', JSON.stringify({ ...u, tourPending: false })); st.setItem('enara_ui_role', ui); } localStorage.setItem('enara_tour_done', '1'); } catch { /* blocked */ }
      }, [s.token, s.user, a.ui]);
      const page = await context.newPage();
      page.on('pageerror', (e) => res.notes.length < 6 && res.notes.push(`pageerror ${mask(e.message).slice(0, 140)}`));
      await page.goto(`${SITE}${a.path}`, { waitUntil: 'networkidle', timeout: 90_000 }).catch(() => undefined);
      const logo = page.locator('[data-testid="school-logo"], img.sa-logo').first();
      res.logo[vp] = await logo.waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false);
      await page.waitForTimeout(2500);
      await page.screenshot({ path: join(OUT, `${a.label}-${vp}.png`), fullPage: false });
      await context.close();
    }
  }
  await browser.close();
  writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2));
  summary('## Waad Academy demo: role homes');
  for (const r of results) summary(`- ${r.label} (${r.email}): login ${r.login}, role ${r.role}, brand ${JSON.stringify(r.brand)}, logo ${JSON.stringify(r.logo)}${r.notes.length ? `, notes: ${r.notes.join(' | ')}` : ''}`);
}
main().catch((e) => { console.error(mask(e.message)); process.exit(1); });
