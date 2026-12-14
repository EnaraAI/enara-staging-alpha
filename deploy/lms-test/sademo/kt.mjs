// Saudi demo rehearsal (owner, 14 Dec 2026): a DRY walk through the demo path on lms-test.enara.app ONLY, screenshots on a
// laptop (1440x900) and a phone (iPhone 13). Read only: the browser may send GET requests only (plus the import dry-run preview,
// which saves nothing); every other request is refused in the browser and logged, so nothing is imported, drafted, shared or
// started (no live call, no AI). Sign-in is the normal /api/auth/login with the shared seed password (GitHub secret, never printed).
// test.enara.app is frozen: every URL goes through assertSiteUrl. Screenshots go to a run artifact (1-day retention), never git.
import { mkdirSync, writeFileSync, readFileSync, existsSync, appendFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';
import { SITE, assertSiteUrl } from '../lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..', '..');
const OUT = process.env.SADEMO_OUT || join(HERE, 'out');
const PW = process.env.SEED_USER_PASSWORD;
if (!PW) throw new Error('SEED_USER_PASSWORD is not set');

const DOMAIN = 'riyadh.school.enara.app';
const ADMIN = `admin@${DOMAIN}`;
const CANDIDATES = ['tester01', 'student01', 'student02', 'student03', 'student04', 'student05', 'student06'];
const VIEWPORTS = {
  laptop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  phone: { ...devices['iPhone 13'], defaultBrowserType: undefined },
};
const results = [];
const log = (...a) => console.log(...a);
const summary = (s) => { log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const save = () => writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 1));

async function site(path, init = {}) {
  return fetch(assertSiteUrl(`${SITE}${path}`), { redirect: 'manual', ...init, signal: AbortSignal.timeout(60_000) });
}
async function login(email) {
  const r = await site('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PW }) });
  const j = await r.json().catch(() => ({}));
  return r.ok && j.token ? { token: j.token, user: j.user } : { status: r.status, code: j.code ?? j.error?.code ?? null };
}
async function get(token, path) {
  try {
    const r = await site(path, { headers: { Authorization: `Bearer ${token}` } });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch (e) { return { status: 0, body: null, err: String(e.message || e).slice(0, 80) }; }
}
const len = (x) => (Array.isArray(x) ? x.length : x && typeof x === 'object' ? (Object.values(x).find(Array.isArray)?.length ?? Object.keys(x).length) : 0);

// ---------- read-only data check of each student candidate (GET only)
async function studentData(name, adminToken, parentList) {
  const email = `${name}@${DOMAIN}`;
  const a = await login(email);
  if (!a.token) return { name, login: `${a.status} ${a.code}` };
  const t = a.token;
  const [courses, assignments, results_, plan, assessments, km] = await Promise.all([
    get(t, '/api/me/courses'), get(t, '/api/me/assignments'), get(t, '/api/me/results'), get(t, '/api/me/study-plan'),
    get(t, '/api/me/assessments'), get(t, '/api/learning/students/me/knowledge-map'),
  ]);
  const d = {
    name, login: 'ok', role: a.user?.role, uiMode: a.user?.uiMode ?? '-', ageBand: a.user?.learnerAgeBand ?? '-', id: a.user?.id ?? a.user?._id,
    courses: courses.status === 200 ? (courses.body ?? []).map((c) => `${c.title} (${c.progressPct ?? 0}%)`) : `HTTP ${courses.status}`,
    assignments: assignments.status === 200 ? len(assignments.body?.assignments) : `HTTP ${assignments.status}`,
    results: results_.status === 200 ? len(results_.body) : `HTTP ${results_.status}`,
    assessments: assessments.status === 200 ? len(assessments.body) : `HTTP ${assessments.status}`,
    studyPlan: plan.status === 200 ? JSON.stringify(plan.body).length : `HTTP ${plan.status}`,
    knowledgeMap: km.status === 200 ? JSON.stringify(km.body).length : `HTTP ${km.status}`,
  };
  // The school's view of this learner (parent report: grades, attendance, behaviour), read only.
  const row = parentList.find((s) => String(s.id) === String(d.id));
  d.className = row?.className ?? '-';
  if (adminToken && d.id) {
    const rep = await get(adminToken, `/api/sa/parent-report/${encodeURIComponent(d.id)}`);
    if (rep.status === 200 && rep.body?.report) {
      const r = rep.body.report;
      d.report = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Array.isArray(v) ? `[${v.length}]` : v && typeof v === 'object' ? `{${Object.keys(v).length}}` : typeof v === 'string' ? v.slice(0, 40) : v]));
      d.reportSize = JSON.stringify(r).length;
      d.share = { hasPhone: rep.body.share?.hasPhone, days: rep.body.share?.days };
    } else d.report = `HTTP ${rep.status}`;
    const sh = await get(adminToken, `/api/sa/parent-report/${encodeURIComponent(d.id)}/shares`);
    d.shares = sh.status === 200 ? (sh.body?.shares ?? []).filter((s) => !s.revoked).length : `HTTP ${sh.status}`;
  }
  d.score = (Array.isArray(d.courses) ? d.courses.length * 5 : 0) + (Number(d.assignments) || 0) * 3 + (Number(d.results) || 0) * 3
    + Math.min(Number(d.reportSize) || 0, 20000) / 1000 + Math.min(Number(d.studyPlan) || 0, 5000) / 500 + Math.min(Number(d.knowledgeMap) || 0, 5000) / 500;
  return d;
}

// ---------- a browser context signed in as one account, read only
async function contextFor(browser, vp, auth, uiRole) {
  const ctx = await browser.newContext({ ...VIEWPORTS[vp], locale: 'ar-SA', timezoneId: 'Asia/Riyadh' });
  await ctx.addInitScript(([token, user, role]) => {
    if (window.top !== window) return;
    try { for (const s of [localStorage, sessionStorage]) { s.setItem('enara_token', token); s.setItem('enara_user', JSON.stringify({ ...user, tourPending: false })); s.setItem('enara_ui_role', role); } } catch { /* blocked */ }
    try { localStorage.setItem('enara.relay', 'off'); } catch { /* blocked */ }
  }, [auth.token, auth.user, uiRole]);
  const blocked = [];
  const failed = [];
  await ctx.route('**/*', async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    if (u.host === 'test.enara.app' || u.host === 'www.test.enara.app') return route.abort();
    if (req.method() === 'GET' || req.method() === 'HEAD' || req.method() === 'OPTIONS') return route.continue();
    if (u.host === 'lms-test.enara.app' && u.pathname === '/api/sa/import/preview') return route.continue(); // dry run: saves nothing
    if (u.host === 'lms-test.enara.app' && u.pathname === '/api/sa/time/start') { blocked.push(`${req.method()} ${u.pathname}`); return route.fulfill({ status: 200, contentType: 'application/json', body: '{"id":null}' }); }
    blocked.push(`${req.method()} ${u.host === 'lms-test.enara.app' ? u.pathname : u.host}`);
    return route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"rehearsal: read only"}' });
  });
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 160)); });
  page.on('response', (r) => { const u = new URL(r.url()); if (u.host === 'lms-test.enara.app' && u.pathname.startsWith('/api/') && r.status() >= 400 && !(r.status() === 403 && r.request().method() !== 'GET')) failed.push(`${r.status()} ${r.request().method()} ${u.pathname}`); });
  return { ctx, page, blocked, failed, consoleErrors };
}

const ERR_RE = /(Something went wrong|Access denied|Failed to load|failed to load|Could not load|Couldn't load|Error:|حدث خطأ|تعذّر|تعذر|غير مفعّل|not available|Try again|Retry)/;
async function shot(s, vp, file, note = '') {
  const { page } = s;
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => undefined);
  // wait for spinners / "Loading" to go
  for (let i = 0; i < 20; i++) {
    const busy = await page.locator('[aria-busy="true"], .animate-spin').first().isVisible().catch(() => false);
    const loadingText = await page.getByText(/^(Loading|جارٍ التحميل|جار التحميل)/).first().isVisible().catch(() => false);
    if (!busy && !loadingText) break;
    await sleep(1000);
  }
  await sleep(1200);
  mkdirSync(join(OUT, vp), { recursive: true });
  await page.screenshot({ path: join(OUT, vp, `${file}.png`), fullPage: true }).catch((e) => log(`  screenshot failed ${e.message}`));
  const text = await page.evaluate(() => (document.querySelector('main, [data-testid^="sa-"], #root') || document.body).innerText || '').catch(() => '');
  const all = text.replace(/\s+/g, ' ');
  const arabic = (all.match(/[؀-ۿ]/g) || []).length;
  const latin = (all.match(/[A-Za-z]/g) || []).length;
  const err = ERR_RE.exec(all)?.[0] ?? null;
  const r = { vp, file, url: page.url().replace(/\/sa\/r\/[^/?#]+/, '/sa/r/<token>'), chars: all.length, arabicPct: all.length ? Math.round((100 * arabic) / Math.max(1, arabic + latin)) : 0, errText: err, note, failedApi: [...s.failed], blocked: [...s.blocked], consoleErrors: s.consoleErrors.slice(0, 5), excerpt: all.slice(0, 600) };
  s.failed.length = 0; s.blocked.length = 0; s.consoleErrors.length = 0;
  results.push(r); save();
  log(`  [${vp}] ${file} chars=${r.chars} ar=${r.arabicPct}% err=${err ?? '-'} api=${r.failedApi.join(',') || '-'} blocked=${r.blocked.join(',') || '-'}`);
  return r;
}
async function clickFirst(page, locators, timeout = 25_000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    for (const l of locators) {
      const el = l.first();
      if (await el.isVisible().catch(() => false) && await el.isEnabled().catch(() => false)) { await el.click().catch(() => undefined); await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined); return true; }
    }
    const retry = page.getByRole('button', { name: /^(Try again|Retry)$/ }).first();
    if (await retry.isVisible().catch(() => false)) { await retry.click().catch(() => undefined); await sleep(2500); }
    await sleep(500);
  }
  return false;
}
async function skipTour(page) {
  const tour = page.getByRole('button', { name: /Skip tour|تخطّ|Skip/ });
  if (await tour.first().isVisible().catch(() => false)) await tour.first().dispatchEvent('click').catch(() => undefined);
}


// ---------- KT re-shoot (SA demo, 14 Dec 2026): student01's progress, study plan and Explanation; the admin dashboard. GET only.
async function ktStudent(browser) {
  const a = await login(`student01@${DOMAIN}`);
  if (!a.token) { summary(`student01 login failed ${a.status} ${a.code}`); return; }
  const s = await contextFor(browser, 'laptop', a, 'student');
  const { page } = s;
  const tab = async (id) => { await skipTour(page); return clickFirst(page, [page.locator(`button[data-tour="${id}"]`)], 20_000); };
  await page.goto(assertSiteUrl(`${SITE}/`), { waitUntil: 'networkidle', timeout: 90_000 }).catch(() => undefined);
  await sleep(2000); await skipTour(page);
  if (await tab('progress')) await shot(s, 'laptop', `${PFX}09_student_progress_student01`);
  if (await tab('study-plan')) await shot(s, 'laptop', `${PFX}10_student_studyplan_student01`);
  if (await tab('results')) {
    await sleep(2500);
    const btns = page.getByRole('button', { name: /^Explanation$/ });
    const n = Math.min(3, await btns.count());
    for (let i = 0; i < n; i++) {
      await btns.nth(i).click().catch(() => undefined);
      await page.getByText(/AI Feedback & Explanations|Key Question Explanations/).first().waitFor({ timeout: 30_000 }).catch(() => undefined);
      await shot(s, 'laptop', `${PFX}08c_student_explanation_student01_${i + 1}`);
      await page.keyboard.press('Escape').catch(() => undefined);
      await page.locator('button[aria-label*="Close" i], button:has-text("Close")').first().click({ timeout: 2000 }).catch(() => undefined);
      await sleep(800);
    }
  }
  await s.ctx.close();
}
async function ktAdmin(browser) {
  const a = await login(ADMIN);
  if (!a.token) { summary(`admin login failed ${a.status} ${a.code}`); return; }
  const s = await contextFor(browser, 'laptop', a, 'admin');
  const { page } = s;
  await page.goto(assertSiteUrl(`${SITE}/`), { waitUntil: 'networkidle', timeout: 90_000 }).catch(() => undefined);
  await sleep(2000); await skipTour(page);
  if (await clickFirst(page, [page.locator('button[data-tour="dashboard"]')], 8000)) { await sleep(4000); await shot(s, 'laptop', `${PFX}41_admin_dashboard`); }
  await s.ctx.close();
}

mkdirSync(OUT, { recursive: true });
// Data check (GET only): progress counts, study plan titles, KT state.
{
  const a = await login(`student01@${DOMAIN}`);
  if (a.token) {
    const km = await get(a.token, '/api/learning/students/me/knowledge-map');
    const objs = km.body?.objectives ?? [];
    const by = {}; for (const o of objs) by[o.masteryStatus] = (by[o.masteryStatus] ?? 0) + 1;
    summary(`student01 knowledge map: ${objs.length} objectives ${JSON.stringify(by)}`);
    const plan = await get(a.token, '/api/me/study-plan');
    summary(`student01 study plan: ${(plan.body?.items ?? []).map((i) => i.title).join(' | ') || '(none)'}`);
    const kt = await get(a.token, '/api/kt/state');
    summary(`student01 KT state: HTTP ${kt.status} skills=${len(kt.body)}`);
  }
}
// SADEMO_KT_PART: student (progress, study plan, Explanation) | admin (dashboard; opening it runs the weekly-summary call, so
// it is shot late to warm that cache for the demo) | both.
const KT_PART = process.env.SADEMO_KT_PART || 'student';
const PFX = process.env.SADEMO_KT_PREFIX || 'kt_';
const browser = await chromium.launch();
if (KT_PART !== 'admin') await ktStudent(browser);
if (KT_PART !== 'student') await ktAdmin(browser);
await browser.close();
save();
summary('| screen | chars | arabic% | error text | failed API | blocked |');
summary('|---|---|---|---|---|---|');
for (const r of results) summary(`| ${r.file} | ${r.chars ?? '-'} | ${r.arabicPct ?? '-'} | ${r.errText ?? ''} | ${(r.failedApi ?? []).join(' ')} | ${(r.blocked ?? []).join(' ')} |`);
