// In-platform lock (PR #380, docs/lms/PLATFORM_LOCK.md): checks and screenshots on lms-test.enara.app ONLY, after the deploy.
// Saudi demo school, trial class 7T (CLS-SA-7T-ENG: teacher reem.alharbi@, learner tester01@), so the sales demo data stays as it
// is; the quiz titles start "Practice check" (the tester-check cleanup can clear them) and both assignments are archived at the end.
//   0. The director sets "In-platform lock" as the school default: the teacher's New assignment starts with it (tutor closed);
//      put back to Normal at once.
//   1. tester01, English UI, desktop: the rules first; a blur alone (12 s) never closes it; switching tab closes it and submits the
//      answers so far (one saved, one not): 2 / 4; the closed message; no new attempt.
//   2. The teacher reopens it on the assignment page: the grade is undone; tester01 continues the same attempt: 4 / 4.
//   3. tester01, Arabic UI, phone: the rules in Arabic only; leaving closes it: 1 / 4; the closed message in Arabic.
//   4. The director reopens it from "سلامة الاختبارات" (phone, Arabic, then English); tester01 finishes: 4 / 4.
// tester01's own language is put back afterwards. Seed accounts sign in with the GitHub secret SEED_USER_PASSWORD (never printed).
// test.enara.app is frozen: every URL goes through assertSiteUrl (lms-test only).
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { SITE, assertSiteUrl } from '../lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = process.env.SEB_OUT || join(HERE, 'out');
const PW = process.env.SEED_USER_PASSWORD;
if (!PW) throw new Error('SEED_USER_PASSWORD is not set');
mkdirSync(join(OUT, 'shots'), { recursive: true });
const D = 'riyadh.school.enara.app';
const TEACHER = `reem.alharbi@${D}`;
const DIRECTOR = `admin@${D}`;
const LEARNER = `tester01@${D}`;
const LEARNER_ID = 'STU-SA-T01';
const CLASS = 'CLS-SA-7T-ENG';
const CURRICULUM = 'CUR-SA-ENG7S2';
const STAMP = Date.now() % 100000;
// The quiz keeps the "Practice check" title (the tester-check cleanup finds it by that); what the learner sees is neutral, in the
// screen's language.
const TITLE = `Practice check · page lock ${STAMP}`;
const TITLES = { en: `Practice test ${STAMP}`, ar: `اختبار تجريبي ${STAMP}` };
const DESKTOP = { width: 1366, height: 900 };
const PHONE = { width: 390, height: 844 };
const mc = (id, text, options, correctAnswer) => ({ id, type: 'multiple-choice', text, options, correctAnswer, explanation: '', points: 1 });
const QUESTIONS = [
  mc('q1', 'Choose the past tense of "go".', ['goed', 'went', 'gone'], 'went'),
  mc('q2', 'ما مضاد كلمة «كبير»؟', ['طويل', 'صغير', 'سريع'], 'صغير'),
  mc('q3', 'ما جمع كلمة «كتاب»؟', ['كتب', 'كاتب', 'مكتبة'], 'كتب'),
  mc('q4', 'Which word is a noun?', ['quickly', 'happy', 'school'], 'school'),
];
const RIGHT = Object.fromEntries(QUESTIONS.map((q) => [q.id, q.correctAnswer]));
const ARABIC = /[؀-ۿ]/;
const LATIN = /[A-Za-z]/;

const results = { site: SITE, at: new Date().toISOString(), checks: {} };
const check = (name, ok, detail) => { results.checks[name] = { ok: !!ok, ...(detail === undefined ? {} : { detail }) }; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === undefined ? '' : ` (${typeof detail === 'string' ? detail : JSON.stringify(detail)})`}`); return !!ok; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const sessions = new Map();
async function call(method, path, token, body) {
  const r = await fetch(assertSiteUrl(`${SITE}${path}`), {
    method, redirect: 'manual', signal: AbortSignal.timeout(60_000),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}
async function signIn(email) {
  if (sessions.has(email)) return sessions.get(email);
  const r = await call('POST', '/api/auth/login', undefined, { email, password: PW });
  if (!r.body?.token) throw new Error(`sign-in failed for ${email.split('@')[0]}: ${r.status}`);
  await call('POST', '/api/auth/tour/complete', r.body.token, {}).catch(() => undefined);
  const s = { token: r.body.token, user: { ...r.body.user, tourPending: false } };
  sessions.set(email, s);
  return s;
}
const api = async (email, method, path, body) => call(method, path, (await signIn(email)).token, body);

async function appPage(browser, email, role, viewport, locale) {
  const s = await signIn(email);
  const phone = viewport.width < 500;
  const context = await browser.newContext({ locale, viewport, deviceScaleFactor: 2, ...(phone ? { isMobile: true, hasTouch: true } : {}) });
  await context.addInitScript(([t, u, r]) => {
    localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', r); localStorage.setItem('enara_sa_demo_tour_v1', '{"hidden":true}');
  }, [s.token, JSON.stringify(s.user), role]);
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 300)));
  await page.addLocatorHandler(page.getByRole('button', { name: 'Skip tour' }), async (b) => { await b.click().catch(() => undefined); });
  return page;
}
const shot = async (page, name) => { await page.screenshot({ path: join(OUT, 'shots', `${name}.png`), fullPage: false }); console.log(`shot ${name}.png`); };
const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
/** The same screen at the other width too (only where no test is open: a resize could leave full screen). */
async function bothWidths(page, name, now) {
  await shot(page, `lock-${name}-${now}`);
  const was = page.viewportSize();
  await page.setViewportSize(now === 'desktop' ? PHONE : DESKTOP);
  await sleep(400);
  const ok = (await sideways(page)) <= 1;
  await shot(page, `lock-${name}-${now === 'desktop' ? 'phone' : 'desktop'}`);
  await page.setViewportSize(was);
  return ok;
}
const setVisibility = (page, s) => page.evaluate((x) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => x });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => x === 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
}, s);
const choose = (page, q, option) => page.locator('fieldset').filter({ hasText: q.text }).getByLabel(option, { exact: true }).check();
const chosen = (page, q, option) => page.locator('fieldset').filter({ hasText: q.text }).getByLabel(option, { exact: true }).isChecked();
async function save(page) {
  const saved = page.waitForResponse((r) => /\/draft$/.test(new URL(r.url()).pathname) && r.request().method() === 'PUT' && r.status() === 200);
  await page.getByRole('button', { name: /^(Save|حفظ)$/ }).click();
  await saved;
}
const isStart = (r) => /\/api\/me\/assignments\/[^/]+\/attempts$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST';
async function resultOf(assignmentId) {
  const mine = (await api(LEARNER, 'GET', `/api/me/assignments/${assignmentId}`)).body;
  const attemptId = mine?.attempts?.[0]?.attemptId;
  if (!attemptId) return null;
  for (let i = 0; i < 30; i += 1) {
    const r = (await api(LEARNER, 'GET', `/api/me/assignments/${assignmentId}/attempts/${attemptId}/result`)).body;
    if (r?.released) return r;
    await sleep(3000);
  }
  return null;
}
const points = (r) => Object.fromEntries((r?.answers ?? []).map((a) => [a.questionId, a.points]));
const text = async (loc) => (await loc.count()) ? (await loc.first().innerText()).trim() : '';
const flagsOf = async (assessmentId) => (await api(TEACHER, 'GET', `/api/exam-integrity/flags?assessmentId=${encodeURIComponent(assessmentId)}`)).body?.flags ?? [];

const st = {};
const browser = await chromium.launch();
let langBefore = null;
try {
  // Setup: a published quiz, two assignments for tester01 with the in-platform lock (one per UI language).
  const created = await api(TEACHER, 'POST', '/api/assessments', {
    title: TITLE, subject: 'English', curriculumId: CURRICULUM, assessmentKind: 'quiz', difficulty: 'Easy', duration: 20, status: 'active', maxAttempts: 1,
    answerReveal: 'after-submit', questions: QUESTIONS,
  });
  st.assessmentId = (created.body?.assessment ?? created.body)?.id;
  const published = st.assessmentId ? await api(TEACHER, 'POST', `/api/assessments/${st.assessmentId}/publish`, {}) : { status: 0 };
  for (const key of ['en', 'ar']) {
    const r = await api(TEACHER, 'POST', '/api/assignments', {
      classId: CLASS, studentIds: [LEARNER_ID], assessmentId: st.assessmentId, title: TITLES[key], dueAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
      maxAttempts: 1, releasePolicy: 'auto', answerReveal: 'after-submit', timeLimitMinutes: 30, platformLock: { enabled: true },
    });
    const a = r.body?.assignment ?? r.body;
    st[key] = a?.id;
    check(`setup: the ${key} assignment has the in-platform lock and the tutor closed`, r.status === 201 && a?.platformLock?.enabled === true && a?.tutorPolicy === 'blocked', { status: r.status });
  }
  check('setup: quiz created and published', !!st.assessmentId && published.status < 300, { created: created.status, published: published.status });
  if (!st.en || !st.ar) throw new Error('setup failed');
  st.teacherName = String((await signIn(TEACHER)).user.name ?? '');
  st.learnerName = String((await signIn(LEARNER)).user.name ?? '');
  langBefore = (await api(LEARNER, 'GET', '/api/me')).body?.uiLanguage ?? null;
  // Due dates in the school's clock (#364): the Saudi demo school is on Riyadh time. The earlier locked-exam check student
  // (lt-s-a18, the lms-test.example school) is probed too, for the record.
  const tz = (await api(LEARNER, 'GET', '/api/me/assignments')).body?.schoolTimeZone ?? null;
  check('the Saudi demo school\'s pages show dates in Riyadh time (schoolTimeZone Asia/Riyadh)', tz === 'Asia/Riyadh', tz);
  try {
    const lt = await call('POST', '/api/auth/login', undefined, { email: 'lt-s-a18@lms-test.example', password: PW });
    const ltTz = lt.body?.token ? (await call('GET', '/api/me/assignments', lt.body.token)).body?.schoolTimeZone ?? null : 'sign-in failed';
    results.ltSchoolTimeZone = ltTz;
    console.log(`note: the lms-test.example school's time zone: ${ltTz ?? 'none (dates in UTC)'}`);
  } catch { /* only a note */ }

  // An earlier run's quiz to look back at (PROBE_ASSESSMENT): how its attempts were closed, from the teacher's flags and roster.
  if (process.env.PROBE_ASSESSMENT) {
    const flags = await flagsOf(process.env.PROBE_ASSESSMENT);
    results.probe = flags.map((f) => ({ type: f.type, source: f.source, attemptId: f.attemptId, why: f.evidence?.why ?? f.evidence?.cause ?? null, closedAt: f.evidence?.closedAt ?? null, lock: f.lock ?? null, createdAt: f.createdAt }));
    console.log('probe:', JSON.stringify(results.probe));
  }

  // 0. The school default.
  try {
    const dp = await appPage(browser, DIRECTOR, 'admin', DESKTOP, 'en-US');
    await dp.goto(assertSiteUrl(`${SITE}/?page=class-assignments&class=${CLASS}`));
    const def = dp.getByTestId('school-exam-default');
    await def.waitFor({ timeout: 45_000 });
    const put = dp.waitForResponse((r) => r.url().endsWith('/api/assignments/exam-settings') && r.request().method() === 'PUT');
    await def.locator('select').selectOption('platform_lock');
    check('0: the director sets the school default to In-platform lock', (await put).status() === 200);
    await shot(dp, 'lock-director-school-default-desktop');
    await dp.context().close();
    const tp = await appPage(browser, TEACHER, 'admin', DESKTOP, 'en-US');
    await tp.goto(assertSiteUrl(`${SITE}/?page=class-assignments&class=${CLASS}`));
    await tp.getByRole('button', { name: 'New assignment' }).first().click({ timeout: 45_000 });
    const dialog = tp.getByRole('dialog', { name: 'New assignment' });
    const mode = dialog.getByTestId('exam-mode-field');
    await mode.waitFor({ timeout: 15_000 });
    let pre = false;
    for (let i = 0; i < 20 && !pre; i += 1) { pre = await dialog.getByTestId('exam-mode-platform_lock').getByRole('radio').isChecked(); if (!pre) await sleep(500); }
    const tutor = dialog.locator('label', { hasText: /^AI tutor while open/ }).locator('select');
    check('0: the teacher\'s New assignment starts with In-platform lock, tutor closed, English only',
      pre && (await tutor.isDisabled()) && (await tutor.inputValue()) === 'blocked' && !ARABIC.test(await mode.innerText()));
    await mode.scrollIntoViewIfNeeded();
    await shot(tp, 'lock-teacher-exam-mode-desktop');
    await dialog.getByTestId('exam-mode-normal').getByRole('radio').check();
    check('0: choosing Normal opens the tutor again', await tutor.isEnabled());
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await tp.context().close();
  } finally {
    const back = await api(DIRECTOR, 'PUT', '/api/assignments/exam-settings', { defaultMode: 'normal' });
    check('0: the school default is back to Normal', back.status === 200 && (await api(TEACHER, 'GET', '/api/assignments/exam-settings')).body?.defaultMode === 'normal');
  }

  // 1. English UI, desktop.
  await api(LEARNER, 'PUT', '/api/me/ui-language', { language: 'en' });
  {
    const page = await appPage(browser, LEARNER, 'student', DESKTOP, 'en-US');
    // What the page sent and did, in order (to explain any close that should not have happened).
    const trace = [];
    const t0 = Date.now();
    page.on('request', (r) => { const u = new URL(r.url()).pathname; if (/\/(leave|heartbeat|draft|submit)$/.test(u)) trace.push(`${Date.now() - t0}ms ${r.method()} ${u.split('/').pop()} ${u.endsWith('/leave') ? r.postData()?.match(/"why":"[a-z_]+"/)?.[0] ?? '' : ''}`); });
    page.on('response', (r) => { const u = new URL(r.url()).pathname; if (/\/(leave|heartbeat)$/.test(u)) trace.push(`${Date.now() - t0}ms ${r.status()} ${u.split('/').pop()}`); });
    page.on('framenavigated', (f) => { if (f === page.mainFrame()) trace.push(`${Date.now() - t0}ms navigated ${new URL(f.url()).search}`); });
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') trace.push(`${Date.now() - t0}ms console.${m.type()} ${m.text().slice(0, 200)}`); });
    await page.exposeFunction('__fsTrace', (x) => trace.push(`${Date.now() - t0}ms ${x}`));
    await page.addInitScript(() => {
      document.addEventListener('fullscreenchange', () => window.__fsTrace?.(`fullscreenchange ${!!document.fullscreenElement}`));
      document.addEventListener('visibilitychange', () => window.__fsTrace?.(`visibility ${document.visibilityState}`));
    });
    await page.goto(assertSiteUrl(`${SITE}/?exam=${st.en}`));
    await page.getByTestId('assignment-start').click({ timeout: 45_000 });
    const warning = page.getByTestId('platform-lock-warning');
    await warning.waitFor({ timeout: 15_000 });
    const w = await warning.innerText();
    const notStarted = (await api(LEARNER, 'GET', `/api/me/assignments/${st.en}`)).body?.openAttemptId === null;
    check('1 (en, desktop): Start shows the rules first, English only, nothing started yet',
      (await warning.getAttribute('dir')) === 'ltr' && w.includes('Before you start: this test is locked to this page') && !ARABIC.test(w) && notStarted);
    check('1: the rules fit at phone width too (no sideways scrolling)', await bothWidths(page, 'warning-en', 'desktop'));
    const started = page.waitForResponse(isStart);
    await page.getByTestId('platform-lock-confirm').click();
    const sr = await started;
    st.enAttempt = (await sr.json()).attempt?.id;
    await page.getByTestId('platform-lock-on').waitFor({ timeout: 30_000 });
    const fs = await page.evaluate(() => !!document.fullscreenElement);
    const blocked = await page.evaluate(() => ['copy', 'paste', 'contextmenu'].map((type) => { const e = new Event(type, { bubbles: true, cancelable: true }); document.querySelector('fieldset').dispatchEvent(e); return e.defaultPrevented; }));
    check('1: confirmed: the test opens (full screen where the browser allows it); copy, paste and right-click are blocked', sr.status() === 201 && blocked.every(Boolean), { fullScreen: fs });
    await choose(page, QUESTIONS[0], RIGHT.q1);
    await save(page);
    await choose(page, QUESTIONS[1], RIGHT.q2); // not saved: the close sends it
    await page.evaluate(() => { window.dispatchEvent(new Event('blur')); document.dispatchEvent(new Event('blur')); });
    const beat = await page.waitForResponse((r) => r.url().endsWith(`/attempts/${st.enAttempt}/heartbeat`), { timeout: 15_000 }).then((r) => r.status(), () => 0);
    await sleep(12_000);
    const workShown = (await page.getByTestId('assignment-work').count()) === 1;
    const mineNow = (await api(LEARNER, 'GET', `/api/me/assignments/${st.en}`)).body;
    const stillOpen = workShown && mineNow?.openAttemptId === st.enAttempt;
    results.blurTrace = { workShown, openAttemptId: mineNow?.openAttemptId ?? null, closed: mineNow?.platformLock?.closed ?? null, trace: [...trace] };
    if (!stillOpen) {
      await shot(page, 'lock-debug-after-blur');
      console.log('blur trace:', JSON.stringify(results.blurTrace));
    }
    check('1: a blur alone (12 s, heartbeats on) never closes the test', beat === 200 && stillOpen, { heartbeat: beat });
    const left = page.waitForResponse((r) => r.url().endsWith(`/attempts/${st.enAttempt}/leave`));
    await setVisibility(page, 'hidden');
    const lr = await left;
    const lj = await lr.json().catch(() => null);
    await setVisibility(page, 'visible');
    const closed = page.getByTestId('platform-lock-closed');
    const seen = await closed.waitFor({ timeout: 30_000 }).then(() => true, () => false);
    const ct = seen ? await closed.innerText() : '';
    check('1: switching tab closes it at once; the page says so, with the reason and a 12-hour time, English only',
      lr.status() === 200 && lj?.closed === true && lj?.why === 'page_hidden' && seen && ct.includes('This test was closed')
        && (await text(page.getByTestId('platform-lock-closed-why'))) === 'You left the test page.'
        && /^Closed at .+ (AM|PM)$/.test(await text(page.getByTestId('platform-lock-closed-at'))) && !ARABIC.test(ct)
        && (await page.getByTestId('assignment-start').count()) === 0);
    check('1: the closed message fits at phone width too', await bothWidths(page, 'closed-en', 'desktop'));
    await page.context().close();
    const result = await resultOf(st.en);
    check('1: graded right with the unsaved answer included: 2 / 4', result?.totalPoints === 2 && result?.maxPoints === 4 && JSON.stringify(points(result)) === JSON.stringify({ q1: 1, q2: 1, q3: 0, q4: 0 }), points(result));
    const again = await api(LEARNER, 'POST', `/api/me/assignments/${st.en}/attempts`, { platformLockAccepted: true });
    check('1: no new attempt until the teacher reopens it (409 PLATFORM_LOCK_CLOSED)', again.status === 409 && again.body?.error?.code === 'PLATFORM_LOCK_CLOSED', again.status);
  }

  // 2. The teacher reopens it on the assignment page.
  {
    let flag = null;
    for (let i = 0; i < 20 && !flag; i += 1) { flag = (await flagsOf(st.assessmentId)).find((f) => f.attemptId === st.enAttempt && f.type === 'auto_closed'); if (!flag) await sleep(3000); }
    check('2: the teacher has a high "closed automatically" flag with the Arabic reason', flag?.strength === 'high' && flag?.source === 'platform_lock' && flag?.reason?.ar === 'أُغلق الاختبار تلقائيًا بسبب مغادرة الصفحة.' && flag?.lock?.reopenable === true);
    const page = await appPage(browser, TEACHER, 'admin', DESKTOP, 'en-US');
    await page.goto(assertSiteUrl(`${SITE}/?page=class-assignments&class=${CLASS}`));
    await page.locator(`[data-open="${st.en}"]`).or(page.getByRole('button', { name: TITLES.en })).first().click({ timeout: 45_000 });
    const row = page.locator('tr', { hasText: st.learnerName });
    const line = row.getByTestId('roster-auto-closed');
    const shown = await line.waitFor({ timeout: 30_000 }).then(() => true, () => false);
    check('2: the assignment page shows "Closed automatically: the student left the test page" with Reopen', shown && (await line.innerText()).includes('Closed automatically: the student left the test page'));
    await line.scrollIntoViewIfNeeded().catch(() => undefined);
    check('2: the assignment page fits at phone width too', await bothWidths(page, 'teacher-reopen-en', 'desktop'));
    const reopened = page.waitForResponse((r) => r.url().endsWith(`/attempts/${st.enAttempt}/reopen`));
    await row.getByTestId('roster-reopen').click();
    const rs = (await reopened).status();
    const after = await row.getByTestId('roster-reopened').waitFor({ timeout: 30_000 }).then(async () => row.getByTestId('roster-reopened').innerText(), () => '');
    check('2: one click reopens it ("Reopened by <teacher>")', rs === 200 && after.includes(`Reopened by ${st.teacherName}`), { status: rs });
    await shot(page, 'lock-teacher-reopened-en-desktop');
    await page.context().close();
    const mine = (await api(LEARNER, 'GET', `/api/me/assignments/${st.en}`)).body;
    const f2 = (await flagsOf(st.assessmentId)).find((f) => f.attemptId === st.enAttempt && f.type === 'auto_closed');
    const hist = await api(TEACHER, 'GET', `/api/assignments/${st.en}/students/${LEARNER_ID}/grade-history`);
    check('2: the grade is undone: no result, the same attempt open, the flag marked reopened, the grade history says so',
      mine?.canStart === true && mine?.openAttemptId === st.enAttempt && (mine?.attempts ?? []).length === 0 && f2?.lock?.reopenable === false
        && (hist.status !== 200 || JSON.stringify(hist.body).includes('reopened')), { history: hist.status });
    const sp = await appPage(browser, LEARNER, 'student', DESKTOP, 'en-US');
    await sp.goto(assertSiteUrl(`${SITE}/?exam=${st.en}`));
    await sp.getByTestId('assignment-start').click({ timeout: 45_000 });
    const label = await text(sp.getByTestId('platform-lock-confirm'));
    const resumed = sp.waitForResponse(isStart);
    await sp.getByTestId('platform-lock-confirm').click();
    const same = (await (await resumed).json()).attempt?.id === st.enAttempt;
    await sp.locator('fieldset').first().waitFor({ timeout: 30_000 });
    const kept = (await chosen(sp, QUESTIONS[0], RIGHT.q1)) && (await chosen(sp, QUESTIONS[1], RIGHT.q2));
    check('2: tester01 continues the same attempt ("I understand, continue the test") with her two answers', label === 'I understand, continue the test' && same && kept);
    await choose(sp, QUESTIONS[2], RIGHT.q3);
    await choose(sp, QUESTIONS[3], RIGHT.q4);
    await sp.getByRole('button', { name: 'Submit', exact: true }).first().click();
    await sp.getByRole('dialog').getByRole('button', { name: 'Submit', exact: true }).click();
    await sp.getByRole('heading', { name: 'Your submission' }).waitFor({ timeout: 60_000 }).catch(() => undefined);
    await sp.context().close();
    const result = await resultOf(st.en);
    check('2: she submits: 4 / 4', result?.totalPoints === 4 && result?.maxPoints === 4, points(result));
  }

  // 3. Arabic UI, phone.
  await api(LEARNER, 'PUT', '/api/me/ui-language', { language: 'ar' });
  {
    const page = await appPage(browser, LEARNER, 'student', PHONE, 'ar-SA');
    await page.goto(assertSiteUrl(`${SITE}/?exam=${st.ar}`));
    await page.getByTestId('assignment-start').waitFor({ timeout: 45_000 });
    const body = await page.locator('body').innerText().catch(() => '');
    check('3: the Arabic due date is in Riyadh time ("توقيت الرياض"), not UTC', body.includes('توقيت الرياض') && !body.includes('بالتوقيت العالمي'));
    await page.getByTestId('assignment-start').click();
    const warning = page.getByTestId('platform-lock-warning');
    await warning.waitFor({ timeout: 15_000 });
    const w = await warning.innerText();
    check('3 (ar, phone): the rules in Arabic only, right to left, no sideways scrolling',
      (await warning.getAttribute('dir')) === 'rtl' && w.includes('قبل أن تبدأ: هذا الاختبار مقفول على هذه الصفحة') && !LATIN.test(w) && (await sideways(page)) <= 1);
    check('3: the Arabic rules at desktop width too', await bothWidths(page, 'warning-ar', 'phone'));
    const started = page.waitForResponse(isStart);
    await page.getByTestId('platform-lock-confirm').click();
    st.arAttempt = (await (await started).json()).attempt?.id;
    await page.getByTestId('platform-lock-on').waitFor({ timeout: 30_000 });
    await choose(page, QUESTIONS[0], 'goed'); // wrong
    await choose(page, QUESTIONS[2], RIGHT.q3); // right
    await save(page);
    const left = page.waitForResponse((r) => r.url().endsWith(`/attempts/${st.arAttempt}/leave`));
    await setVisibility(page, 'hidden');
    const lj = await (await left).json().catch(() => null);
    await setVisibility(page, 'visible');
    const closed = page.getByTestId('platform-lock-closed');
    const seen = await closed.waitFor({ timeout: 30_000 }).then(() => true, () => false);
    const ct = seen ? await closed.innerText() : '';
    check('3: leaving closes it; the message in Arabic only, right to left, with the time',
      lj?.closed === true && lj?.why === 'page_hidden' && seen && (await closed.getAttribute('dir')) === 'rtl' && ct.includes('أُغلق هذا الاختبار')
        && (await text(page.getByTestId('platform-lock-closed-why'))) === 'غادرت صفحة الاختبار.' && (await text(page.getByTestId('platform-lock-closed-at'))).includes('وقت الإغلاق:')
        && !LATIN.test(ct) && (await sideways(page)) <= 1);
    check('3: the Arabic closed message at desktop width too', await bothWidths(page, 'closed-ar', 'phone'));
    await page.context().close();
    const result = await resultOf(st.ar);
    check('3: graded right: 1 / 4', result?.totalPoints === 1 && result?.maxPoints === 4 && JSON.stringify(points(result)) === JSON.stringify({ q1: 0, q2: 0, q3: 1, q4: 0 }), points(result));
  }

  // 4. The director reopens it from the exam integrity page (phone).
  {
    const page = await appPage(browser, DIRECTOR, 'admin', PHONE, 'ar-SA');
    await page.goto(assertSiteUrl(`${SITE}/`));
    await page.getByRole('button', { name: 'Menu' }).click({ timeout: 45_000 });
    await page.getByRole('button', { name: 'Exam integrity · سلامة الاختبارات' }).first().click();
    await page.getByTestId('integrity-page').waitFor({ timeout: 30_000 });
    if ((await page.getByTestId('integrity-page').getAttribute('dir')) !== 'rtl') await page.getByTestId('integrity-lang').click();
    await page.getByTestId('integrity-filter-test').selectOption(st.assessmentId);
    // Two auto_closed flags for tester01 on this quiz (en reopened, ar open): open the Arabic attempt's one, by its id.
    let arFlag = null;
    for (let i = 0; i < 20 && !arFlag; i += 1) { arFlag = (await flagsOf(st.assessmentId)).find((f) => f.attemptId === st.arAttempt && f.type === 'auto_closed'); if (!arFlag) await sleep(3000); }
    const row = page.locator(`[data-testid="integrity-flag"][data-flag-id="${arFlag?.id}"]`);
    const opened = !!arFlag && await row.waitFor({ timeout: 30_000 }).then(() => true, () => false);
    if (opened) await row.click();
    const reopen = page.getByTestId('integrity-reopen');
    // The flag's page loads after the click: read it once it is there.
    await page.getByTestId('integrity-reason').waitFor({ timeout: 30_000 }).catch(() => undefined);
    await reopen.waitFor({ timeout: 30_000 }).catch(() => undefined);
    check('4 (ar, phone): the director\'s integrity page shows the flag with "إعادة فتح"',
      opened && (await text(page.getByTestId('integrity-reason'))) === 'أُغلق الاختبار تلقائيًا بسبب مغادرة الصفحة.' && (await text(reopen)) === 'إعادة فتح' && (await sideways(page)) <= 1);
    await reopen.scrollIntoViewIfNeeded().catch(() => undefined);
    await bothWidths(page, 'director-reopen-ar', 'phone');
    await page.getByTestId('integrity-lang').click();
    check('4: the same page in English: "Reopen"', (await text(page.getByTestId('integrity-reopen'))) === 'Reopen');
    await bothWidths(page, 'director-reopen-en', 'phone');
    await page.getByTestId('integrity-lang').click();
    const reopened = page.waitForResponse((r) => r.url().endsWith(`/attempts/${st.arAttempt}/reopen`));
    await page.getByTestId('integrity-reopen').click();
    const rs = (await reopened).status();
    const done = await page.getByTestId('integrity-reopened').waitFor({ timeout: 30_000 }).then(async () => page.getByTestId('integrity-reopened').innerText(), () => '');
    check('4: one click reopens it ("أُعيد فتحه")', rs === 200 && done.includes('أُعيد فتحه'), { status: rs });
    await shot(page, 'lock-director-reopened-ar-phone');
    await page.context().close();
    const sp = await appPage(browser, LEARNER, 'student', PHONE, 'ar-SA');
    await sp.goto(assertSiteUrl(`${SITE}/?exam=${st.ar}`));
    await sp.getByTestId('assignment-start').click({ timeout: 45_000 });
    const label = await text(sp.getByTestId('platform-lock-confirm'));
    await sp.getByTestId('platform-lock-confirm').click();
    await sp.locator('fieldset').first().waitFor({ timeout: 30_000 });
    check('4: tester01 continues ("فهمت، تابع الاختبار") with her saved answer', label === 'فهمت، تابع الاختبار' && (await chosen(sp, QUESTIONS[2], RIGHT.q3)));
    for (const q of QUESTIONS) await choose(sp, q, RIGHT[q.id]);
    await sp.getByRole('button', { name: 'تسليم', exact: true }).first().click();
    await sp.getByRole('dialog').getByRole('button', { name: 'تسليم', exact: true }).click();
    await sp.getByRole('heading', { name: 'تسليمك' }).waitFor({ timeout: 60_000 }).catch(() => undefined);
    await sp.context().close();
    const result = await resultOf(st.ar);
    check('4: she submits: 4 / 4', result?.totalPoints === 4 && result?.maxPoints === 4, points(result));
  }
} catch (e) {
  check('run finished', false, String(e?.message ?? e).slice(0, 300));
} finally {
  await browser.close();
  if (langBefore) await api(LEARNER, 'PUT', '/api/me/ui-language', { language: langBefore }).catch(() => undefined);
  for (const key of ['en', 'ar']) if (st[key]) await api(TEACHER, 'POST', `/api/assignments/${st[key]}/archive`, {}).catch(() => undefined);
  await api(DIRECTOR, 'PUT', '/api/assignments/exam-settings', { defaultMode: 'normal' }).catch(() => undefined);
  writeFileSync(join(OUT, 'results.json'), JSON.stringify({ ...results, assessmentId: st.assessmentId ?? null }, null, 2));
  const failed = Object.entries(results.checks).filter(([, v]) => !v.ok).map(([k]) => k);
  const line = failed.length ? `In-platform lock on lms-test: ${failed.length} check(s) failed: ${failed.join('; ')}` : `In-platform lock on lms-test: all ${Object.keys(results.checks).length} checks passed`;
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
  if (failed.length) process.exitCode = 1;
}
