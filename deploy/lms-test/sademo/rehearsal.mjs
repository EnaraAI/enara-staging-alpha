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
const PART = process.env.SADEMO_PART || 'all'; // student | leader | all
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

// ---------- student path
async function studentPath(browser, vp, who, auth) {
  const s = await contextFor(browser, vp, auth, 'student');
  const { page } = s;
  const tab = async (id) => { await skipTour(page); return clickFirst(page, [page.locator(`button[data-tour="${id}"]`)], 20_000); };
  try {
    await page.goto(assertSiteUrl(`${SITE}/`), { waitUntil: 'networkidle', timeout: 90_000 }).catch(() => undefined);
    await sleep(2000); await skipTour(page);
    await shot(s, vp, `01_student_home_${who}`);
    if (await tab('courses')) {
      await shot(s, vp, `02_student_mylearning_${who}`);
      const opened = await clickFirst(page, [page.locator('main button').filter({ hasText: /SuperGoal|Super Goal/i }), page.locator('main button').filter({ hasText: /English/ }), page.locator('main .grid > button')], 40_000);
      await sleep(2500);
      await shot(s, vp, `03_student_course_${who}`, opened ? '' : 'no course card to open');
      const lesson = await clickFirst(page, [page.locator('nav li button:not([disabled])'), page.getByRole('button', { name: /^(Continue|Start)/ })], 30_000);
      await sleep(3000);
      await shot(s, vp, `04_student_lesson_${who}`, lesson ? '' : 'no lesson button');
      // Live AI Tutor: open the call screen only. "Start call" is never pressed (no call, no cost).
      if (vp === 'phone') await clickFirst(page, [page.getByRole('button', { name: /AI tutor|Ask|Tutor/i })], 4000).catch(() => undefined);
      const live = await clickFirst(page, [page.getByRole('button', { name: /Live AI Tutor/ }), page.getByTestId('live-tutor-no-calls')], 25_000);
      await clickFirst(page, [page.getByRole('button', { name: /Skip for now/ })], 4000);
      const start = await page.getByRole('button', { name: 'Start call' }).first().waitFor({ state: 'visible', timeout: 20_000 }).then(() => true, () => false);
      const noCalls = await page.getByTestId('live-tutor-no-calls').first().isVisible().catch(() => false);
      await shot(s, vp, `05_student_livetutor_${who}`, `live button ${live ? 'found' : 'NOT found'}; Start call ${start ? 'visible (not pressed)' : 'not visible'}${noCalls ? '; NO CALLS LEFT shown' : ''}`);
      await page.keyboard.press('Escape').catch(() => undefined);
      await page.getByRole('button', { name: /^(Close|Cancel|إغلاق)$/ }).first().click({ timeout: 2000 }).catch(() => undefined);
    } else await shot(s, vp, `02_student_mylearning_${who}`, 'My learning tab not found');
    await page.goto(assertSiteUrl(`${SITE}/`), { waitUntil: 'networkidle', timeout: 60_000 }).catch(() => undefined);
    await sleep(1500); await skipTour(page);
    for (const [id, file] of [['assignments-student', '06_student_assignments'], ['assessments', '07_student_assessments'], ['results', '08_student_results'], ['progress', '09_student_progress'], ['study-plan', '10_student_studyplan']]) {
      if (await tab(id)) await shot(s, vp, `${file}_${who}`);
      else results.push({ vp, file: `${file}_${who}`, note: `tab "${id}" not shown for this student`, missing: true });
    }
    // First assignment / result opened (read only; nothing is started or submitted).
    if (await tab('results')) {
      const open = await clickFirst(page, [page.locator('main button').filter({ hasText: /View|Review|Open|عرض|Details|feedback/i })], 8000);
      if (open) { await sleep(2000); await shot(s, vp, `08b_student_result_open_${who}`); }
    }
  } catch (e) { results.push({ vp, file: `student_${who}`, note: `harness error: ${String(e.message).slice(0, 200)}` }); }
  await s.ctx.close();
}

// ---------- leader path
async function leaderPath(browser, vp, auth, ids, bestStudentId) {
  const s = await contextFor(browser, vp, auth, 'admin');
  const { page } = s;
  const go = async (path) => { await page.goto(assertSiteUrl(`${SITE}${path}`), { waitUntil: 'networkidle', timeout: 90_000 }).catch(() => undefined); await sleep(1500); await skipTour(page); };
  try {
    await go('/sa');
    await shot(s, vp, '20_sa_home');
    await go('/sa/import');
    await shot(s, vp, '21_sa_import');
    const fx = join(REPO, 'backend/test/fixtures/saudi/noor-math-7a.xlsx');
    if (existsSync(fx) && await page.getByTestId('sa-import-file').count()) {
      await page.getByTestId('sa-import-file').setInputFiles(fx);
      await page.getByTestId('sa-import-preview').waitFor({ state: 'visible', timeout: 30_000 }).catch(() => undefined);
      await page.getByTestId('sa-import-preview').scrollIntoViewIfNeeded().catch(() => undefined);
      await shot(s, vp, '22_sa_import_dryrun_preview', 'fixture noor-math-7a.xlsx, preview only; Import button NOT pressed');
    }
    await go('/sa/analysis');
    await shot(s, vp, '23_sa_analysis_list');
    if (ids.analysis) { await go(`/sa/analysis/${encodeURIComponent(ids.analysis)}`); await shot(s, vp, '24_sa_analysis_report', `test: ${ids.analysisTitle}; AI draft NOT clicked`); }
    await go('/sa/spec');
    await shot(s, vp, '25_sa_spec_list');
    if (ids.spec) { await go(`/sa/spec/${encodeURIComponent(ids.spec)}`); await shot(s, vp, '26_sa_spec_open', ids.specTitle); }
    await go('/sa/lessons');
    await shot(s, vp, '27_sa_lessons_list');
    if (ids.lesson) { await go(`/sa/lessons/${encodeURIComponent(ids.lesson)}`); await shot(s, vp, '28_sa_lesson_open', ids.lessonTitle); }
    await go('/sa/parents');
    await shot(s, vp, '29_sa_parents_list');
    if (bestStudentId) {
      await go(`/sa/parents/${encodeURIComponent(bestStudentId)}`);
      await shot(s, vp, '30_sa_parent_report', 'staff view of the parent report');
      await page.getByTestId('sa-pr-share').scrollIntoViewIfNeeded().catch(() => undefined);
      await page.screenshot({ path: join(OUT, vp, '31_sa_parent_whatsapp_card.png') }).catch(() => undefined);
    }
    await go('/sa/behaviour');
    await shot(s, vp, '32_sa_behaviour');
    await go('/sa/portfolio');
    await shot(s, vp, '33_sa_portfolio');
    await go('/sa/time');
    await shot(s, vp, '34_sa_time_saved');
    await go('/sa/nafs');
    await shot(s, vp, '35_sa_nafs');
    await go('/sa/curriculum');
    await shot(s, vp, '36_sa_curriculum');
    await go('/sa/settings');
    await shot(s, vp, '37_sa_settings');
    // The school dashboard / admin portal.
    await go('/');
    await shot(s, vp, '40_admin_landing');
    for (const [id, file] of [['dashboard', '41_admin_dashboard'], ['students', '42_admin_students'], ['school-insights', '43_admin_school_insights'], ['class-insights', '44_admin_class_insights'], ['institution-analytics', '45_admin_governance'], ['parents-admin', '46_admin_parents'], ['assignments', '47_admin_assignments'], ['saudi', '48_admin_saudi_link']]) {
      const btn = page.locator(`button[data-tour="${id}"]`).first();
      if (!(await btn.isVisible().catch(() => false))) await page.locator('header button.lg\\:hidden').first().click({ timeout: 2000 }).catch(() => undefined);
      if (await clickFirst(page, [page.locator(`button[data-tour="${id}"]`)], 8000)) { await sleep(2000); await shot(s, vp, file); if (id === 'saudi') await go('/'); }
      else results.push({ vp, file, note: `admin menu item "${id}" not shown`, missing: true });
    }
  } catch (e) { results.push({ vp, file: 'leader', note: `harness error: ${String(e.message).slice(0, 200)}` }); }
  await s.ctx.close();
}


// ---------- run 2: the screens the first run missed (read only)
async function extraPath(browser, vp, auth) {
  const s = await contextFor(browser, vp, auth, 'admin');
  const { page } = s;
  const go = async (path) => { await page.goto(assertSiteUrl(`${SITE}${path}`), { waitUntil: 'networkidle', timeout: 90_000 }).catch(() => undefined); await sleep(1500); await skipTour(page); };
  try {
    // Parent report of the demo learners, opened from the list by name (staff view), and its WhatsApp card (not pressed).
    for (const [who, name] of [['student01', 'راكان عبدالعزيز ماجد السبيعي'], ['student06', 'هشام خالد يوسف الشهراني']]) {
      await go('/sa/parents');
      const row = page.locator('tr').filter({ hasText: name }).getByRole('button').first();
      if (await row.isVisible().catch(() => false)) {
        await row.click(); await page.getByTestId('sa-parent-report').first().waitFor({ timeout: 30_000 }).catch(() => undefined);
        await shot(s, vp, `30_sa_parent_report_${who}`, `staff view, ${name}`);
        await page.getByTestId('sa-pr-share').scrollIntoViewIfNeeded().catch(() => undefined);
        await sleep(500);
        await page.screenshot({ path: join(OUT, vp, `31_sa_parent_whatsapp_card_${who}.png`) }).catch(() => undefined);
      } else results.push({ vp, file: `30_sa_parent_report_${who}`, note: `row for ${who} not found`, missing: true });
    }
    await go('/sa/behaviour');
    if (await clickFirst(page, [page.getByTestId('sa-beh-tab-report')], 10_000)) { await sleep(2500); await shot(s, vp, '32b_sa_behaviour_report'); }
    await go('/sa/spec/new');
    await shot(s, vp, '26_sa_spec_new_editor', 'empty new-table editor, nothing saved');
    await go('/sa/lessons/new');
    await shot(s, vp, '28_sa_lesson_new_editor', 'empty new-lesson editor, nothing saved');
    await go('/sa/curriculum');
    if (await clickFirst(page, [page.locator('tr').filter({ hasText: 'الإنجليزية' }).getByRole('button'), page.locator('tr').filter({ hasText: 'الإنجليزية' }).locator('a, button')], 8000)) { await sleep(2000); await shot(s, vp, '36b_sa_curriculum_english_book'); }
    // Admin portal on the phone (the menu opens first; the visible menu item is clicked).
    if (vp === 'phone') {
      for (const [id, file] of [['students', '42_admin_students'], ['school-insights', '43_admin_school_insights'], ['class-insights', '44_admin_class_insights'], ['parents-admin', '46_admin_parents']]) {
        await go('/');
        await page.locator('header button').first().click({ timeout: 3000 }).catch(() => undefined);
        await sleep(800);
        if (await clickFirst(page, [page.locator(`button[data-tour="${id}"]:visible`)], 8000)) { await sleep(2500); await shot(s, vp, file); }
        else results.push({ vp, file, note: `phone menu item ${id} not reachable`, missing: true });
      }
    }
  } catch (e) { results.push({ vp, file: 'extra', note: `harness error: ${String(e.message).slice(0, 200)}` }); }
  await s.ctx.close();
}

// ---------- main
mkdirSync(OUT, { recursive: true });
const admin = await login(ADMIN);
summary(`admin login: ${admin.token ? 'ok' : `${admin.status} ${admin.code}`} role=${admin.user?.role ?? '-'}`);
let parentList = [];
const ids = {};
if (admin.token) {
  const st = await get(admin.token, '/api/sa/status');
  summary(`sa status: HTTP ${st.status} school=${st.body?.school?.name ?? '-'} role=${st.body?.role ?? '-'} features=${Object.entries(st.body?.features ?? {}).filter(([, v]) => v).map(([k]) => k).join(',')}`);
  const pl = await get(admin.token, '/api/sa/parent-report');
  parentList = pl.body?.students ?? [];
  summary(`parent-report students: ${parentList.length}; classes: ${[...new Set(parentList.map((s) => s.className))].join(', ')}`);
  const an = await get(admin.token, '/api/sa/analysis');
  const tests = an.body?.tests ?? [];
  summary(`analysis tests: ${tests.length} -> ${tests.slice(0, 6).map((t) => `${t.title} [${t.results}]`).join(' | ')}`);
  const best = [...tests].sort((a, b) => (b.results ?? 0) - (a.results ?? 0))[0];
  if (best) { ids.analysis = best.id; ids.analysisTitle = `${best.title} (${best.results} results)`; }
  const sp = await get(admin.token, '/api/sa/spec');
  const specs = sp.body?.specs ?? [];
  summary(`specs: ${specs.length}`);
  if (specs[0]) { ids.spec = specs[0].id; ids.specTitle = specs[0].title; }
  const le = await get(admin.token, '/api/sa/lessons');
  const lessons = le.body?.lessons ?? [];
  summary(`lesson plans: ${lessons.length} (${lessons.map((l) => l.status).join(',')})`);
  const lp = lessons.find((l) => l.status === 'approved') ?? lessons[0];
  if (lp) { ids.lesson = lp.id; ids.lessonTitle = lp.title; }
  for (const [p, label] of [['/api/sa/behaviour/report', 'behaviour report'], ['/api/sa/portfolio', 'portfolio'], [`/api/sa/time/dashboard?month=${new Date().toISOString().slice(0, 7)}`, 'time dashboard'], ['/api/sa/nafs/options', 'nafs options'], ['/api/sa/curriculum', 'curriculum'], ['/api/sa/import', 'import history'], ['/api/sa/config', 'config']]) {
    const r = await get(admin.token, p);
    summary(`${label}: HTTP ${r.status} size=${JSON.stringify(r.body ?? '').length}`);
  }
}

const students = [];
for (const n of CANDIDATES) {
  const d = await studentData(n, admin.token, parentList);
  students.push(d);
  summary(`STUDENT ${n}: ${JSON.stringify({ ...d, id: undefined })}`);
}
writeFileSync(join(OUT, 'students.json'), JSON.stringify(students.map((d) => ({ ...d, id: undefined })), null, 1));
const sevenA = students.filter((d) => d.login === 'ok' && d.name !== 'tester01').sort((a, b) => b.score - a.score);
const richest = sevenA[0];
summary(`richest 7A candidate: ${richest?.name ?? '-'} (score ${richest?.score?.toFixed?.(1)})`);
const pathStudents = ['tester01', 'student01', ...(richest && richest.name !== 'student01' ? [richest.name] : [])];
const bestForParent = students.find((d) => d.name === (richest?.name ?? 'student01'))?.id ?? students.find((d) => d.name === 'student01')?.id;

const browser = await chromium.launch();
for (const vp of ['laptop', 'phone']) {
  if (PART === 'extra') { const a = await login(ADMIN); if (a.token) await extraPath(browser, vp, a); save(); continue; }
  if (PART !== 'leader') {
    for (const who of pathStudents) {
      const a = await login(`${who}@${DOMAIN}`);
      if (!a.token) { results.push({ vp, file: `student_${who}`, note: `login failed ${a.status} ${a.code}` }); continue; }
      log(`== ${vp} student ${who}`);
      await studentPath(browser, vp, who, a);
    }
  }
  if (PART !== 'student' && admin.token) {
    log(`== ${vp} leader`);
    const a = await login(ADMIN);
    await leaderPath(browser, vp, a, ids, bestForParent);
  }
  save();
  summary(`${vp} done: ${results.filter((r) => r.vp === vp).length} screens`);
}
await browser.close();
save();
summary('| viewport | screen | chars | arabic% | error text | failed API | note |');
summary('|---|---|---|---|---|---|---|');
for (const r of results) summary(`| ${r.vp} | ${r.file} | ${r.chars ?? '-'} | ${r.arabicPct ?? '-'} | ${r.errText ?? ''} | ${(r.failedApi ?? []).join(' ')} | ${r.note ?? ''} |`);
