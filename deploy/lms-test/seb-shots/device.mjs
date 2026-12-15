// Device flags (PR #382, docs/lms/EXAM_DEVICE_FLAGS.md): checks and screenshots on lms-test.enara.app ONLY, after the deploy.
// Saudi demo school, trial class 7T (CLS-SA-7T-ENG: teacher reem.alharbi@, learner tester01@), so the sales demo learners get no
// flag; the quiz title starts "Practice check" (the tester-check cleanup finds it); both assignments are archived at the end.
//   1. tester01 works on one attempt from a laptop and a phone at the same time, back and forth, answering on both: two_places
//      (medium) for the teacher and the director, reason in Arabic and English, facts only; her grade is her own answers.
//   2. tester01 starts another one on a laptop and finishes it on a phone (one move, a resume): nothing.
//   3. The teacher's exam integrity page (phone, Arabic and English) shows the flag with its type and reason.
// same_device needs two learners on one test: the trial class has one, so it is covered by E2E 82 only (no demo learner flagged).
// Seed accounts sign in with the GitHub secret SEED_USER_PASSWORD (never printed). test.enara.app is frozen: every URL goes
// through assertSiteUrl (lms-test only).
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
const TITLE = `Practice check · devices ${STAMP}`;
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
  await shot(page, `dev-${name}-${now}`);
  const was = page.viewportSize();
  await page.setViewportSize(now === 'desktop' ? PHONE : DESKTOP);
  await sleep(400);
  const ok = (await sideways(page)) <= 1;
  await shot(page, `dev-${name}-${now === 'desktop' ? 'phone' : 'desktop'}`);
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

/** The exam page's events for stretches of work (seconds from `base`): a question opened, then answered, every 5 s, one page per device. */
function batches(attemptId, base, stretches) {
  const byDevice = new Map();
  for (const s of stretches) {
    const d = byDevice.get(s.device) ?? { events: [] };
    for (let t = s.from, i = 0; t <= s.to; t += 5, i += 1) d.events.push({ type: i % 2 ? 'question_answered' : 'question_opened', at: base + t * 1000, seq: d.events.length, questionId: QUESTIONS[Math.floor(i / 2) % QUESTIONS.length].id });
    byDevice.set(s.device, d);
  }
  return [...byDevice.entries()].map(([device, d]) => ({ attemptId, device, pageId: `page-${device}`, sentAt: Date.now(), framed: false, events: d.events }));
}
async function send(list) {
  let ok = true;
  for (const b of list) { const r = await api(LEARNER, 'POST', '/api/me/exam-integrity/events', b); ok = ok && r.status === 200 && r.body?.enabled === true && r.body?.dropped === 0; }
  return ok;
}
const deviceFlags = async (who, attemptId) => ((await api(who, 'GET', `/api/exam-integrity/attempts/${attemptId}`)).body?.flags ?? []).filter((f) => f.source === 'device');
async function poll(fn, ok, ms = 60_000) { const end = Date.now() + ms; let v = await fn(); while (!ok(v) && Date.now() < end) { await sleep(3000); v = await fn(); } return v; }

const st = {};
const browser = await chromium.launch();
try {
  const created = await api(TEACHER, 'POST', '/api/assessments', {
    title: TITLE, subject: 'English', curriculumId: CURRICULUM, assessmentKind: 'quiz', difficulty: 'Easy', duration: 20, status: 'active', maxAttempts: 1,
    answerReveal: 'after-submit', questions: QUESTIONS,
  });
  st.assessmentId = (created.body?.assessment ?? created.body)?.id;
  const published = st.assessmentId ? await api(TEACHER, 'POST', `/api/assessments/${st.assessmentId}/publish`, {}) : { status: 0 };
  for (const key of ['two', 'resume']) {
    const r = await api(TEACHER, 'POST', '/api/assignments', {
      classId: CLASS, studentIds: [LEARNER_ID], assessmentId: st.assessmentId, title: key === 'two' ? TITLES.ar : TITLES.en, dueAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
      maxAttempts: 1, releasePolicy: 'auto', answerReveal: 'after-submit',
    });
    st[key] = (r.body?.assignment ?? r.body)?.id;
  }
  check('setup: quiz created and published, two assignments for tester01', !!st.assessmentId && published.status < 300 && !!st.two && !!st.resume);
  if (!st.two || !st.resume) throw new Error('setup failed');
  st.learnerName = String((await signIn(LEARNER)).user.name ?? '');

  // 1. Two devices at the same time. The server keeps events from 2 minutes before the start: each story fits in that window.
  const s1 = await api(LEARNER, 'POST', `/api/me/assignments/${st.two}/attempts`, {});
  st.twoAttempt = (s1.body?.attempt ?? s1.body)?.id;
  const base1 = Date.now() - 100_000;
  const sent1 = await send(batches(st.twoAttempt, base1, [
    { device: `live-laptop-${STAMP}`, from: 0, to: 20 }, { device: `live-phone-${STAMP}`, from: 25, to: 45 },
    { device: `live-laptop-${STAMP}`, from: 50, to: 70 }, { device: `live-phone-${STAMP}`, from: 75, to: 95 },
  ]));
  const sub1 = await api(LEARNER, 'POST', `/api/me/assignments/${st.two}/attempts/${st.twoAttempt}/submit`, { answers: RIGHT });
  check('1: the events are recorded (exam integrity on for the school) and the test is submitted', s1.status === 201 && sent1 && sub1.status < 300, { start: s1.status, submit: sub1.status });
  const flags = await poll(() => deviceFlags(TEACHER, st.twoAttempt), (f) => f.length > 0);
  const tp = flags[0];
  check('1: two_places (medium) for the teacher, source device', flags.length === 1 && tp?.type === 'two_places' && tp?.strength === 'medium', flags.map((f) => `${f.type}:${f.strength}`));
  check('1: the reason in fusha Arabic and in English; the evidence holds facts, never an answer',
    !!tp?.reason?.ar?.includes('من جهازين في الوقت نفسه') && !!tp?.reason?.en?.includes('This attempt was worked on from 2 devices at the same time')
      && tp?.evidence?.returns === 2 && tp?.evidence?.answeredFromBoth === true && !JSON.stringify(tp?.evidence ?? {}).includes('went'), tp?.reason);
  const dflags = await deviceFlags(DIRECTOR, st.twoAttempt);
  check('1: the director sees the same flag', dflags.length === 1 && dflags[0].type === 'two_places');
  let result = null;
  for (let i = 0; i < 30 && !result?.released; i += 1) { result = (await api(LEARNER, 'GET', `/api/me/assignments/${st.two}/attempts/${st.twoAttempt}/result`)).body; if (!result?.released) await sleep(3000); }
  check('1: her grade is her own answers (4 / 4), and she sees no flag', result?.totalPoints === 4 && result?.maxPoints === 4 && !/two_places|same_device|integrity|flag/i.test(JSON.stringify(result ?? {})), { points: result?.totalPoints });

  // 2. A resume: the laptop for a while, then the phone to the end.
  const s2 = await api(LEARNER, 'POST', `/api/me/assignments/${st.resume}/attempts`, {});
  st.resumeAttempt = (s2.body?.attempt ?? s2.body)?.id;
  const base2 = Date.now() - 100_000;
  const sent2 = await send(batches(st.resumeAttempt, base2, [{ device: `live-laptop2-${STAMP}`, from: 0, to: 60 }, { device: `live-phone2-${STAMP}`, from: 70, to: 140 }]));
  const sub2 = await api(LEARNER, 'POST', `/api/me/assignments/${st.resume}/attempts/${st.resumeAttempt}/submit`, { answers: RIGHT });
  await sleep(15_000); // the same time the first check needed, and more
  const none = await deviceFlags(TEACHER, st.resumeAttempt);
  check('2: one move to another device (a resume) raises nothing', sent2 && sub2.status < 300 && none.length === 0, none.map((f) => f.type));

  // 3. The teacher's exam integrity page, phone, Arabic then English.
  {
    const page = await appPage(browser, TEACHER, 'admin', PHONE, 'ar-SA');
    await page.goto(assertSiteUrl(`${SITE}/`));
    await page.getByRole('button', { name: 'Menu' }).click({ timeout: 45_000 });
    await page.getByRole('button', { name: 'Exam integrity · سلامة الاختبارات' }).first().click();
    await page.getByTestId('integrity-page').waitFor({ timeout: 30_000 });
    if ((await page.getByTestId('integrity-page').getAttribute('dir')) !== 'rtl') await page.getByTestId('integrity-lang').click();
    await page.getByTestId('integrity-filter-test').selectOption(st.assessmentId);
    const row = page.locator(`[data-testid="integrity-flag"][data-flag-id="${tp?.id}"]`);
    const listed = await row.waitFor({ timeout: 30_000 }).then(() => true, () => false);
    const rowText = listed ? await row.innerText() : '';
    check('3 (ar, phone): the list shows "جهازان في الوقت نفسه" for the learner', listed && rowText.includes('جهازان في الوقت نفسه') && rowText.includes(st.learnerName) && (await sideways(page)) <= 1);
    await shot(page, 'dev-integrity-list-ar-phone');
    if (listed) await row.click();
    await page.getByTestId('integrity-reason').waitFor({ timeout: 30_000 }).catch(() => undefined);
    const reason = await text(page.getByTestId('integrity-reason'));
    check('3: the flag page gives the Arabic reason', reason.includes('من جهازين في الوقت نفسه') && (await sideways(page)) <= 1, reason);
    await shot(page, 'dev-integrity-flag-ar-phone');
    await page.getByTestId('integrity-lang').click();
    await sleep(500);
    const reasonEn = await text(page.getByTestId('integrity-reason'));
    check('3: the same page in English', reasonEn.includes('This attempt was worked on from 2 devices at the same time'), reasonEn);
    await shot(page, 'dev-integrity-flag-en-phone');
    await page.context().close();
  }
} catch (e) {
  check('run finished', false, String(e?.message ?? e).slice(0, 300));
} finally {
  await browser.close();
  for (const key of ['two', 'resume']) if (st[key]) await api(TEACHER, 'POST', `/api/assignments/${st[key]}/archive`, {}).catch(() => undefined);
  writeFileSync(join(OUT, 'results.json'), JSON.stringify({ ...results, assessmentId: st.assessmentId ?? null }, null, 2));
  const failed = Object.entries(results.checks).filter(([, v]) => !v.ok).map(([k]) => k);
  const line = failed.length ? `Device flags on lms-test: ${failed.length} check(s) failed: ${failed.join('; ')}` : `Device flags on lms-test: all ${Object.keys(results.checks).length} checks passed`;
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
  if (failed.length) process.exitCode = 1;
}
