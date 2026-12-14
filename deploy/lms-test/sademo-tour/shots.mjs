// Saudi demo guided tour (docs/saudi/SA_DEMO_TOUR.md): screenshots on lms-test.enara.app ONLY, after the deploy. The first 3 leader
// steps and the first student step at laptop width (1440x900), plus one phone-width shot (390x844, leader step 1); deviceScaleFactor 2.
// Sign-in is the normal POST /api/auth/login with the shared seed password (GitHub secret SEED_USER_PASSWORD, never printed), the
// same credential path the E2E suite uses (a password from the environment, never in the code). Read only: the browser may send
// GET requests only; every other request is refused and logged. test.enara.app is frozen: every URL goes through assertSiteUrl.
// Screenshots go to a run artifact (1-day retention), never git.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { SITE, assertSiteUrl } from '../lib.mjs';

const OUT = process.env.TOUR_OUT || 'tour-out';
const PW = process.env.SEED_USER_PASSWORD;
if (!PW) throw new Error('SEED_USER_PASSWORD is not set');
mkdirSync(OUT, { recursive: true });
const ADMIN = 'admin@riyadh.school.enara.app';
const STUDENT = 'student01@riyadh.school.enara.app';
const LAPTOP = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const log = [];
const note = (s) => { console.log(s); log.push(s); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function login(email) {
  const r = await fetch(assertSiteUrl(`${SITE}/api/auth/login`), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PW }), signal: AbortSignal.timeout(60_000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.token) throw new Error(`sign-in failed for ${email}: HTTP ${r.status}`);
  const gate = await fetch(assertSiteUrl(`${SITE}/api/sa-demo-tour`), { headers: { Authorization: `Bearer ${j.token}` } }).then((x) => x.json()).catch(() => null);
  note(`${email}: signed in; gate ${JSON.stringify(gate)}`);
  return j;
}

async function contextFor(browser, opts, auth, uiRole) {
  const ctx = await browser.newContext({ ...opts, locale: 'ar-SA', timezoneId: 'Asia/Riyadh' });
  await ctx.addInitScript(([token, user, role]) => {
    if (window.top !== window) return;
    try { localStorage.setItem('enara_token', token); localStorage.setItem('enara_user', JSON.stringify({ ...user, tourPending: false })); localStorage.setItem('enara_ui_role', role); } catch { /* blocked */ }
  }, [auth.token, auth.user, uiRole]);
  await ctx.route('**/*', (route) => {
    const req = route.request();
    const u = new URL(req.url());
    if (u.host === 'test.enara.app' || u.host === 'www.test.enara.app') return route.abort();
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method())) return route.continue();
    note(`  refused ${req.method()} ${u.host === 'lms-test.enara.app' ? u.pathname : u.host}`);
    return route.abort();
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => note(`  pageerror ${String(e).slice(0, 160)}`));
  return { ctx, page };
}

async function waitStep(page, id) {
  await page.getByTestId('sa-tour').waitFor({ timeout: 60_000 });
  for (let k = 0; k < 120; k++) { if ((await page.getByTestId('sa-tour').getAttribute('data-step').catch(() => null)) === id) break; await sleep(500); }
  // The spotlight appears once the step's element has loaded (up to 12 s); then let the layout settle.
  await page.getByTestId('sa-tour-spot').waitFor({ timeout: 15_000 }).catch(() => undefined);
  await sleep(1500);
  const step = await page.getByTestId('sa-tour').getAttribute('data-step');
  const count = await page.getByTestId('sa-tour-count').textContent();
  const spot = await page.getByTestId('sa-tour-spot').count();
  const arrow = await page.getByTestId('sa-tour-arrow').count();
  return { step, count, spot: !!spot, arrow: !!arrow };
}
async function shot(page, name, want) {
  const s = await waitStep(page, want);
  await page.screenshot({ path: join(OUT, `${name}.png`) });
  note(`${name}.png: step ${s.step} (${s.count}); spotlight ${s.spot ? 'yes' : 'no'}; arrow ${s.arrow ? 'yes' : 'no'}${s.step !== want ? ` (WANTED ${want})` : ''}`);
}

const browser = await chromium.launch();
try {
  const admin = await login(ADMIN);
  const student = await login(STUDENT);
  {
    const { ctx, page } = await contextFor(browser, LAPTOP, admin, 'admin');
    await page.goto(assertSiteUrl(`${SITE}/`), { waitUntil: 'networkidle', timeout: 90_000 }).catch(() => undefined);
    await shot(page, 'laptop_admin_step1', 'a-atrisk');
    await page.getByTestId('sa-tour-next').click();
    await shot(page, 'laptop_admin_step2', 'a-reteach');
    await page.getByTestId('sa-tour-next').click();
    await page.waitForURL(/\/sa\/analysis$/, { timeout: 60_000 }).catch(() => undefined);
    await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => undefined);
    await shot(page, 'laptop_admin_step3', 'a-analysis');
    await ctx.close();
  }
  {
    const { ctx, page } = await contextFor(browser, LAPTOP, student, 'student');
    await page.goto(assertSiteUrl(`${SITE}/`), { waitUntil: 'networkidle', timeout: 90_000 }).catch(() => undefined);
    await shot(page, 'laptop_student_step1', 's-resume');
    await ctx.close();
  }
  {
    const { ctx, page } = await contextFor(browser, PHONE, admin, 'admin');
    await page.goto(assertSiteUrl(`${SITE}/`), { waitUntil: 'networkidle', timeout: 90_000 }).catch(() => undefined);
    await shot(page, 'phone_admin_step1', 'a-atrisk');
    const sw = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
    note(`phone: page width ${sw[0]} for a ${sw[1]} px screen`);
    await ctx.close();
  }
} finally {
  await browser.close();
  writeFileSync(join(OUT, 'log.txt'), `${log.join('\n')}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, `${log.join('\n\n')}\n`, { flag: 'a' });
}
