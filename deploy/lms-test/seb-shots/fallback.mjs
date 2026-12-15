// Locked exam without Safe Exam Browser (PR #381, docs/lms/ANTI_CHEAT.md "Never a lock-out"): checks and screenshots on
// lms-test.enara.app ONLY, after the deploy. Saudi demo school, trial class 7T (CLS-SA-7T-ENG: teacher reem.alharbi@, learner
// tester01@); the quiz title starts "Practice check" (the tester-check cleanup finds it); what the learner sees is neutral, in the
// screen's language; both assignments are archived at the end.
//   0. The director's "Safe Exam Browser is installed on our school's devices" is off by default: the teacher is not offered
//      "Locked exam" (UI and API). The director turns it on (only so this check can create a locked exam), the option appears,
//      two locked exams are created, and it is turned off again at once: the existing exams keep working through the fallback.
//   1. tester01, English UI, phone: the box offers "Continue with the in-platform lock"; the rules; she answers and submits: 4 / 4.
//   2. tester01, Arabic UI, phone: the box in Arabic only; the rules in Arabic; leaving the page closes it: 1 / 4.
//   3. The teacher's roster shows the mode each attempt was taken in, and the closed one; one click reopens it.
// tester01's language and the school setting are put back afterwards. Seed accounts sign in with the GitHub secret
// SEED_USER_PASSWORD (never printed). test.enara.app is frozen: every URL goes through assertSiteUrl (lms-test only).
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
const TITLE = `Practice check · without SEB ${STAMP}`;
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
const withoutSebName = (s) => s.replace(/Safe Exam Browser/g, '');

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

/**
 * A signed-in page. noSebTry: the assignment whose Safe Exam Browser try already happened in this tab (a student answers the
 * browser's own "Open …?" question, which a robot cannot, and the tab takes no clicks until then); the box shows at once.
 */
async function appPage(browser, email, role, viewport, locale, noSebTry) {
  const s = await signIn(email);
  const phone = viewport.width < 500;
  const context = await browser.newContext({ locale, viewport, deviceScaleFactor: 2, ...(phone ? { isMobile: true, hasTouch: true } : {}) });
  await context.addInitScript(([t, u, r, id]) => {
    localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', r); localStorage.setItem('enara_sa_demo_tour_v1', '{"hidden":true}');
    if (id) sessionStorage.setItem(`enara_seb_auto_${id}`, String(Date.now()));
  }, [s.token, JSON.stringify(s.user), role, noSebTry ?? null]);
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 300)));
  await page.addLocatorHandler(page.getByRole('button', { name: 'Skip tour' }), async (b) => { await b.click().catch(() => undefined); });
  return page;
}
const shot = async (page, name) => { await page.screenshot({ path: join(OUT, 'shots', `${name}.png`), fullPage: false }); console.log(`shot ${name}.png`); };
const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
/** The same screen at the other width too (only where no test is open: a resize could leave full screen). */
async function bothWidths(page, name, now) {
  await shot(page, `fb-${name}-${now}`);
  const was = page.viewportSize();
  await page.setViewportSize(now === 'desktop' ? PHONE : DESKTOP);
  await sleep(400);
  const ok = (await sideways(page)) <= 1;
  await shot(page, `fb-${name}-${now === 'desktop' ? 'phone' : 'desktop'}`);
  await page.setViewportSize(was);
  return ok;
}
const setVisibility = (page, s) => page.evaluate((x) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => x });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => x === 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
}, s);
const choose = (page, q, option) => page.locator('fieldset').filter({ hasText: q.text }).getByLabel(option, { exact: true }).check();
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
const settings = async () => (await api(DIRECTOR, 'GET', '/api/assignments/exam-settings')).body ?? {};
/** The teacher's New assignment dialog: whether "Locked exam" is offered. */
async function teacherOffers(browser, viewport, name) {
  const tp = await appPage(browser, TEACHER, 'admin', viewport, 'en-US');
  await tp.goto(assertSiteUrl(`${SITE}/?page=class-assignments&class=${CLASS}`));
  await tp.getByRole('button', { name: 'New assignment' }).first().click({ timeout: 45_000 });
  const dialog = tp.getByRole('dialog', { name: 'New assignment' });
  const mode = dialog.getByTestId('exam-mode-field');
  await mode.waitFor({ timeout: 15_000 });
  await sleep(1500); // the school's settings arrive
  const offered = (await dialog.getByTestId('exam-mode-locked_exam').count()) > 0;
  const lockOffered = (await dialog.getByTestId('exam-mode-platform_lock').count()) > 0;
  await mode.scrollIntoViewIfNeeded();
  await shot(tp, `fb-teacher-${name}-${viewport.width < 500 ? 'phone' : 'desktop'}`);
  await tp.context().close();
  return { offered, lockOffered };
}

const st = {};
const browser = await chromium.launch();
let langBefore = null;
let sebBefore = null;
try {
  const created = await api(TEACHER, 'POST', '/api/assessments', {
    title: TITLE, subject: 'English', curriculumId: CURRICULUM, assessmentKind: 'quiz', difficulty: 'Easy', duration: 20, status: 'active', maxAttempts: 1,
    answerReveal: 'after-submit', questions: QUESTIONS,
  });
  st.assessmentId = (created.body?.assessment ?? created.body)?.id;
  const published = st.assessmentId ? await api(TEACHER, 'POST', `/api/assessments/${st.assessmentId}/publish`, {}) : { status: 0 };
  check('setup: quiz created and published', !!st.assessmentId && published.status < 300, { created: created.status, published: published.status });
  if (!st.assessmentId) throw new Error('setup failed');
  st.teacherName = String((await signIn(TEACHER)).user.name ?? '');
  st.learnerName = String((await signIn(LEARNER)).user.name ?? '');
  langBefore = (await api(LEARNER, 'GET', '/api/me')).body?.uiLanguage ?? null;
  const assign = (key) => api(TEACHER, 'POST', '/api/assignments', {
    classId: CLASS, studentIds: [LEARNER_ID], assessmentId: st.assessmentId, title: TITLES[key], dueAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
    maxAttempts: 1, releasePolicy: 'auto', answerReveal: 'after-submit', timeLimitMinutes: 30, lockedExam: { enabled: true },
  });

  // 0. The director's setting.
  const s0 = await settings();
  sebBefore = s0.sebInstalled === true;
  results.sebInstalledBefore = sebBefore;
  check('0: the site offers locked exams, and "Safe Exam Browser is installed" is off for the Saudi demo school', s0.sebAvailable === true && s0.sebInstalled === false && !(s0.modes ?? []).includes('locked_exam'), { sebAvailable: s0.sebAvailable, sebInstalled: s0.sebInstalled, modes: s0.modes });
  if (sebBefore) await api(DIRECTOR, 'PUT', '/api/assignments/exam-settings', { sebInstalled: false });
  const refused = await assign('en');
  check('0: off: the server refuses a new locked exam (409 SEB_NOT_INSTALLED)', refused.status === 409 && refused.body?.error?.code === 'SEB_NOT_INSTALLED', refused.status);
  const off = await teacherOffers(browser, PHONE, 'modes-seb-off');
  check('0: off: the teacher\'s New assignment offers Normal and In-platform lock, no "Locked exam"', !off.offered && off.lockOffered, off);
  {
    const dp = await appPage(browser, DIRECTOR, 'admin', PHONE, 'en-US');
    await dp.goto(assertSiteUrl(`${SITE}/?page=class-assignments&class=${CLASS}`));
    const box = dp.getByTestId('school-seb-installed');
    await box.waitFor({ timeout: 45_000 });
    const cb = box.getByRole('checkbox');
    check('0: the director sees "Safe Exam Browser is installed on our school\'s devices", unticked, English only',
      (await box.innerText()).includes("Safe Exam Browser is installed on our school's devices") && !(await cb.isChecked()) && !ARABIC.test(await box.innerText()));
    await box.scrollIntoViewIfNeeded();
    check('0: the director setting fits at both widths', await bothWidths(dp, 'director-seb-off', 'phone'));
    // Turned on only so this check can create a locked exam; turned off again right after (step 0 end).
    const put = dp.waitForResponse((r) => r.url().endsWith('/api/assignments/exam-settings') && r.request().method() === 'PUT');
    await cb.click();
    const pr = await put;
    check('0: the director ticks it (saved)', pr.status() === 200 && (await pr.json())?.sebInstalled === true && (await cb.isChecked()));
    await bothWidths(dp, 'director-seb-on', 'phone');
    await dp.context().close();
  }
  const on = await teacherOffers(browser, PHONE, 'modes-seb-on');
  check('0: on: the teacher is offered "Locked exam (Safe Exam Browser)"', on.offered, on);
  for (const key of ['en', 'ar']) {
    const r = await assign(key);
    const a = r.body?.assignment ?? r.body;
    st[key] = a?.id;
    check(`0: the ${key} locked exam is created (tutor closed)`, r.status === 201 && a?.lockedExam?.enabled === true && a?.tutorPolicy === 'blocked', { status: r.status });
  }
  const back = await api(DIRECTOR, 'PUT', '/api/assignments/exam-settings', { sebInstalled: false });
  check('0: turned off again; the two locked exams stay locked (they work through the fallback)', back.status === 200 && back.body?.sebInstalled === false
    && (await api(TEACHER, 'GET', `/api/assignments/${st.en}`)).body?.assignment?.lockedExam?.enabled === true);
  if (!st.en || !st.ar) throw new Error('setup failed');

  // The server, without Safe Exam Browser: not refused, but the rules come first (never the plain flow).
  const plain = await api(LEARNER, 'POST', `/api/me/assignments/${st.ar}/attempts`, {});
  const status = (await api(LEARNER, 'GET', `/api/me/assignments/${st.ar}`)).body;
  check('server: without SEB a start is not refused; it needs the rules confirmed (409 PLATFORM_LOCK_CONFIRM); the page is told to offer the lock',
    plain.status === 409 && plain.body?.error?.code === 'PLATFORM_LOCK_CONFIRM' && status?.lockedExam?.allowed === false && status?.lockedExam?.fallback === 'platform_lock' && status?.platformLock?.enabled === true && status?.openAttemptId === null,
    { status: plain.status, code: plain.body?.error?.code });

  // 1. English UI, phone: continue with the lock, finish: 4 / 4.
  await api(LEARNER, 'PUT', '/api/me/ui-language', { language: 'en' });
  {
    const page = await appPage(browser, LEARNER, 'student', PHONE, 'en-US', st.en);
    await page.goto(assertSiteUrl(`${SITE}/?exam=${st.en}`));
    const notice = page.getByTestId('locked-exam-notice');
    await notice.waitFor({ timeout: 45_000 });
    const nt = await notice.innerText();
    check('1 (en, phone): the box says SEB is not needed to go on, offers "Continue with the in-platform lock", English only, no "tell your teacher"',
      (await notice.getAttribute('dir')) === 'ltr' && nt.includes('This exam is meant for Safe Exam Browser. If it is not installed on this device, press "Continue with the in-platform lock"')
        && (await text(notice.getByTestId('seb-fallback-continue'))) === 'Continue with the in-platform lock' && (await notice.getByTestId('locked-exam-help').count()) === 0
        && !ARABIC.test(nt) && (await page.getByTestId('assignment-start').count()) === 0 && (await sideways(page)) <= 1);
    await shot(page, 'fb-box-en-phone');
    await notice.getByTestId('seb-fallback-continue').click();
    const warning = page.getByTestId('platform-lock-warning');
    await warning.waitFor({ timeout: 15_000 });
    const w = await warning.innerText();
    check('1: then the rules, English only', w.includes('Before you start: this test is locked to this page') && !ARABIC.test(w) && (await sideways(page)) <= 1);
    await shot(page, 'fb-warning-en-phone');
    const started = page.waitForResponse(isStart);
    await page.getByTestId('platform-lock-confirm').click();
    const sr = await started;
    st.enAttempt = (await sr.json()).attempt?.id;
    await page.getByTestId('platform-lock-on').waitFor({ timeout: 30_000 });
    check('1: confirmed: the test opens under the lock', sr.status() === 201);
    for (const q of QUESTIONS) await choose(page, q, RIGHT[q.id]);
    await save(page);
    await page.getByRole('button', { name: 'Submit', exact: true }).first().click();
    await page.getByRole('dialog').getByRole('button', { name: 'Submit', exact: true }).click();
    await page.getByRole('heading', { name: 'Your submission' }).waitFor({ timeout: 60_000 }).catch(() => undefined);
    await page.context().close();
    const result = await resultOf(st.en);
    check('1: graded right: 4 / 4', result?.totalPoints === 4 && result?.maxPoints === 4 && JSON.stringify(points(result)) === JSON.stringify({ q1: 1, q2: 1, q3: 1, q4: 1 }), points(result));
  }

  // 2. Arabic UI, phone: the box and the rules in Arabic; leaving closes it: 1 / 4.
  await api(LEARNER, 'PUT', '/api/me/ui-language', { language: 'ar' });
  {
    const page = await appPage(browser, LEARNER, 'student', PHONE, 'ar-SA', st.ar);
    await page.goto(assertSiteUrl(`${SITE}/?exam=${st.ar}`));
    const notice = page.getByTestId('locked-exam-notice');
    await notice.waitFor({ timeout: 45_000 });
    const nt = await notice.innerText();
    const body = await page.locator('body').innerText().catch(() => '');
    check('2: the Arabic due date is in Riyadh time ("توقيت الرياض"), not UTC', body.includes('توقيت الرياض') && !body.includes('بالتوقيت العالمي'));
    check('2 (ar, phone): the box in Arabic only (the app\'s name once, for the store), right to left, with «المتابعة بالقفل داخل المنصة»',
      (await notice.getAttribute('dir')) === 'rtl' && nt.includes('هذا الامتحان مُعَدّ لمتصفح الامتحانات الآمن') && nt.includes('«المتابعة بالقفل داخل المنصة»')
        && (await text(notice.getByTestId('seb-fallback-continue'))) === 'المتابعة بالقفل داخل المنصة' && !LATIN.test(withoutSebName(nt))
        && (await notice.getByTestId('locked-exam-help').count()) === 0 && (await sideways(page)) <= 1);
    await shot(page, 'fb-box-ar-phone');
    await notice.getByTestId('seb-fallback-continue').click();
    const warning = page.getByTestId('platform-lock-warning');
    await warning.waitFor({ timeout: 15_000 });
    const w = await warning.innerText();
    check('2: then the rules in Arabic only, right to left', (await warning.getAttribute('dir')) === 'rtl' && w.includes('قبل أن تبدأ: هذا الاختبار مقفول على هذه الصفحة') && !LATIN.test(w) && (await sideways(page)) <= 1);
    await shot(page, 'fb-warning-ar-phone');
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
    check('2: leaving closes it; the message in Arabic only', lj?.closed === true && lj?.why === 'page_hidden' && seen && ct.includes('أُغلق هذا الاختبار') && !LATIN.test(ct));
    await shot(page, 'fb-closed-ar-phone');
    await page.context().close();
    const result = await resultOf(st.ar);
    check('2: graded right: 1 / 4', result?.totalPoints === 1 && result?.maxPoints === 4 && JSON.stringify(points(result)) === JSON.stringify({ q1: 0, q2: 0, q3: 1, q4: 0 }), points(result));
  }

  // 3. The teacher sees the mode used, per student (set by the server).
  {
    const en = (await api(TEACHER, 'GET', `/api/assignments/${st.en}`)).body;
    const ar = (await api(TEACHER, 'GET', `/api/assignments/${st.ar}`)).body;
    const rowOf = (d) => (d?.roster ?? []).find((r) => r.studentId === LEARNER_ID);
    check('3: the server stored the mode on each attempt: In-platform lock (not Safe Exam Browser)',
      JSON.stringify(rowOf(en)?.examModes) === '["platform_lock"]' && JSON.stringify(rowOf(ar)?.examModes) === '["platform_lock"]' && !!rowOf(ar)?.autoClosed,
      { en: rowOf(en)?.examModes, ar: rowOf(ar)?.examModes });
    const page = await appPage(browser, TEACHER, 'admin', PHONE, 'en-US');
    await page.goto(assertSiteUrl(`${SITE}/?page=class-assignments&class=${CLASS}`));
    await page.locator(`[data-open="${st.ar}"]`).or(page.getByRole('button', { name: TITLES.ar })).first().click({ timeout: 45_000 });
    const row = page.locator('tr', { hasText: st.learnerName });
    const mode = row.getByTestId('roster-exam-mode');
    const shown = await mode.waitFor({ timeout: 30_000 }).then(() => true, () => false);
    check('3: the roster says "Taken in: In-platform lock", with the automatic close and Reopen',
      shown && (await mode.innerText()) === 'Taken in: In-platform lock' && (await row.getByTestId('roster-auto-closed').count()) === 1 && (await page.getByTestId('locked-exam-fallback-note').count()) === 1);
    await mode.scrollIntoViewIfNeeded().catch(() => undefined);
    check('3: the roster fits at both widths', await bothWidths(page, 'teacher-mode', 'phone'));
    const reopened = page.waitForResponse((r) => r.url().endsWith(`/attempts/${st.arAttempt}/reopen`));
    await row.getByTestId('roster-reopen').click();
    const rs = (await reopened).status();
    const after = await row.getByTestId('roster-reopened').waitFor({ timeout: 30_000 }).then(async () => row.getByTestId('roster-reopened').innerText(), () => '');
    check('3: one click reopens it', rs === 200 && after.includes(`Reopened by ${st.teacherName}`), { status: rs });
    await shot(page, 'fb-teacher-reopened-phone');
    await page.context().close();
  }
} catch (e) {
  check('run finished', false, String(e?.message ?? e).slice(0, 300));
} finally {
  await browser.close();
  if (langBefore) await api(LEARNER, 'PUT', '/api/me/ui-language', { language: langBefore }).catch(() => undefined);
  for (const key of ['en', 'ar']) if (st[key]) await api(TEACHER, 'POST', `/api/assignments/${st[key]}/archive`, {}).catch(() => undefined);
  if (sebBefore !== null) await api(DIRECTOR, 'PUT', '/api/assignments/exam-settings', { sebInstalled: sebBefore }).catch(() => undefined);
  results.sebInstalledAfter = (await settings().catch(() => ({}))).sebInstalled ?? null;
  writeFileSync(join(OUT, 'results.json'), JSON.stringify({ ...results, assessmentId: st.assessmentId ?? null }, null, 2));
  const failed = Object.entries(results.checks).filter(([, v]) => !v.ok).map(([k]) => k);
  const line = failed.length ? `Locked exam without SEB on lms-test: ${failed.length} check(s) failed: ${failed.join('; ')}` : `Locked exam without SEB on lms-test: all ${Object.keys(results.checks).length} checks passed`;
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
  if (failed.length) process.exitCode = 1;
}
