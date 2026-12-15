// Exam integrity (anti-cheating track A; docs/lms/ANTI_CHEAT.md): the check on lms-test.enara.app ONLY, after a deploy.
// Uses the trial class 7T (CLS-SA-7T-ENG, teacher reem.alharbi@, learner tester01@) so the sales demo data stays as it is.
// Step 2: (A) student01 (Arabic screen) opens an Arabic maths quiz: Arabic words, right to left, no notice; nothing submitted and
// the quiz archived after. (B) tester01 (7T) leaves the page and pastes; the rule-based flags appear for the teacher and the
// director only. Step 3: (C) the exam integrity page (see pageCheck). Step 2b: (D) unexpected_correct (see unexpectedCheck); with
// step 8, its confirmation questions (see confirmationCheck). Screenshots at deviceScaleFactor 2.
// Seed accounts sign in with the GitHub secret SEED_USER_PASSWORD. Nothing secret is printed. test.enara.app is frozen: never called.
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { SITE, assertSiteUrl } from '../lib.mjs';

const OUT = process.env.AC_OUT || 'out';
mkdirSync(join(OUT, 'shots'), { recursive: true });
const PW = process.env.SEED_USER_PASSWORD;
if (!PW) throw new Error('SEED_USER_PASSWORD is not set');
const D = 'riyadh.school.enara.app';
const TEACHER = `reem.alharbi@${D}`; const DIRECTOR = `admin@${D}`; const OTHER_TEACHER = `fahad.alshehri@${D}`; const LEARNER = `tester01@${D}`;
const LEARNER_ID = 'STU-SA-T01'; const CLASS = 'CLS-SA-7T-ENG'; const CURRICULUM = 'CUR-SA-ENG7S2';
const PASTED = 'I think the answer is blue'; // only its length may be stored
const results = { site: SITE, at: new Date().toISOString(), checks: [], errors: [] };
const summary = (s) => { console.log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n`); };
const check = (name, ok, detail = '') => { results.checks.push({ name, ok: !!ok, detail }); summary(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };

const site = (path, init = {}) => fetch(assertSiteUrl(`${SITE}${path}`), { redirect: 'manual', ...init, signal: AbortSignal.timeout(60_000) });
const sessions = new Map();
async function login(email) {
  if (sessions.has(email)) return sessions.get(email);
  const r = await site('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PW }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.token) throw new Error(`login ${email.split('@')[0]}: ${r.status}`);
  await site('/api/auth/tour/complete', { method: 'POST', headers: { Authorization: `Bearer ${j.token}`, 'Content-Type': 'application/json' }, body: '{}' }).catch(() => undefined);
  const s = { token: j.token, user: { ...j.user, tourPending: false } };
  sessions.set(email, s);
  return s;
}
async function api(email, method, path, body) {
  const { token } = await login(email);
  const r = await site(path, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MATHS = `noura.alotaibi@${D}`; const AR_LEARNER = `student01@${D}`; const AR_LEARNER_ID = 'STU-SA-001'; const AR_CLASS = 'CLS-SA-7A-MATH';
const setVisibility = (page, v) => page.evaluate((x) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => x }); Object.defineProperty(document, 'hidden', { configurable: true, get: () => x === 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); }, v);
const learnerContext = async (browser, email, locale) => {
  const s = await login(email);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale, isMobile: true, hasTouch: true });
  await context.addInitScript(([t, u]) => { localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', 'student'); localStorage.setItem('enara_sa_demo_tour_v1', '{"hidden":true}'); }, [s.token, JSON.stringify(s.user)]);
  return context;
};
const noNotice = async (page) => (await page.getByTestId('exam-integrity-notice').count()) === 0
  && (await page.getByText(/الكاميرا|الميكروفون|عدالة الاختبار|camera|microphone|keep tests fair|Proctored/i).count()) === 0;

// Step 2, part A: student01 (Arabic screen) on an Arabic maths quiz: the page's words are Arabic, right to left, with no notice.
// She opens it and the submit dialog, then keeps working; nothing is submitted, and the maths teacher archives the quiz after.
async function arabicView(browser) {
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
  const title = `تمرين قصير ${stamp}`;
  const created = await api(MATHS, 'POST', '/api/assessments', {
    title, subject: 'الرياضيات', curriculumId: 'CUR-SA-MATH', assessmentKind: 'quiz', difficulty: 'Easy', duration: 10, status: 'active', maxAttempts: 1, answerReveal: 'after-submit',
    instructions: 'تمرين قصير.',
    questions: [
      { id: 'q1', type: 'multiple-choice', text: 'كم يساوي 3 × 4؟', options: ['12', '7', '34', '9'], correctAnswer: '12', points: 1, explanation: '' },
      { id: 'q2', type: 'short-answer', text: 'اكتب ناتج 8 × 3 بالأرقام.', correctAnswer: '24', points: 1, explanation: '' },
    ],
  });
  const assessmentId = (created.body?.assessment ?? created.body)?.id;
  check('A: maths teacher creates an Arabic quiz', created.status < 300, `status ${created.status}`);
  await api(MATHS, 'POST', `/api/assessments/${assessmentId}/publish`, {});
  const asg = await api(MATHS, 'POST', '/api/assignments', { classId: AR_CLASS, studentIds: [AR_LEARNER_ID], assessmentId, title, dueAt: new Date(Date.now() + 86_400_000).toISOString(), maxAttempts: 1, releasePolicy: 'auto' });
  const assignmentId = (asg.body?.assignment ?? asg.body)?.id;
  check('A: assigned to student01 (7A)', asg.status < 300, `status ${asg.status}`);
  try {
    const context = await learnerContext(browser, AR_LEARNER, 'ar-SA');
    const page = await context.newPage();
    await page.goto(`${SITE}/`);
    await page.getByRole('button', { name: 'Assignments' }).first().click({ timeout: 60_000 });
    await page.getByRole('button', { name: title }).first().click({ timeout: 30_000 });
    const start = page.getByRole('button', { name: 'ابدأ', exact: true });
    await start.waitFor({ timeout: 30_000 });
    check('A: assignment page in Arabic (كل الواجبات, ابدأ)', await page.getByRole('button', { name: 'كل الواجبات' }).isVisible());
    const dueLine = (await page.getByText(/^موعد التسليم /).first().innerText()).trim();
    check('A: due line in Arabic, in the school\'s clock (توقيت الرياض), no Latin letters', dueLine.includes('(توقيت الرياض)') && !/[A-Za-z]/.test(dueLine), dueLine);
    check('A: status chip in Arabic (لم يبدأ)', await page.getByText('لم يبدأ', { exact: true }).first().isVisible());
    await page.screenshot({ path: join(OUT, 'shots', 'step2-01-student01-ar-assignment-phone.png'), fullPage: true });
    const startedP = page.waitForResponse((r) => /\/api\/me\/assignments\/[^/]+\/attempts$/.test(r.url()) && r.request().method() === 'POST');
    await start.click();
    const started = await (await startedP).json();
    check('A: recording is on for this attempt', started.integrity?.enabled === true);
    const work = page.getByTestId('assignment-work');
    await work.waitFor({ timeout: 30_000 });
    check('A: test page is right to left', (await work.getAttribute('dir')) === 'rtl');
    const progress = (await page.getByTestId('assignment-progress').innerText()).trim();
    check('A: counter in Arabic', progress === 'أُجيب عن 0 من 2 · لم يُحفظ بعد', progress);
    check('A: Arabic buttons حفظ and تسليم', await page.getByRole('button', { name: 'حفظ', exact: true }).isVisible() && await page.getByRole('button', { name: 'تسليم', exact: true }).isVisible());
    check('A: no English left on the test page', (await work.getByText(/answered|not saved|^Save$|^Submit$|\bpts?\b/).count()) === 0);
    check('A: no notice of any kind', await noNotice(page));
    check('A: no sideways scroll at phone width', (await page.evaluate(() => document.documentElement.scrollWidth)) <= 390);
    const numbering = await page.locator('fieldset').nth(0).locator('p.font-semibold').evaluate((p) => ({ dir: p.getAttribute('dir'), bdi: p.querySelector('bdi')?.getAttribute('dir'), n: p.querySelector('bdi')?.textContent }));
    check('A: the question number reads right to left with its Arabic question (1. on the right)', numbering.dir === 'rtl' && numbering.bdi === 'rtl' && numbering.n === '1.', JSON.stringify(numbering));
    const avatar = (await page.locator('header').getByText(/^[\u0621-\u064A]( [\u0621-\u064A])?$/).first().textContent().catch(() => '')) ?? '';
    check('A: avatar initials: first and family name, apart (e.g. "ر س")', /^[\u0621-\u064A]( [\u0621-\u064A])?$/.test(avatar.trim()), avatar.trim());
    await page.locator('fieldset').nth(0).getByText('12', { exact: true }).click();
    await page.screenshot({ path: join(OUT, 'shots', 'step2-02-student01-ar-test-phone.png'), fullPage: true });
    await page.getByRole('button', { name: 'تسليم', exact: true }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor({ timeout: 10_000 });
    check('A: submit dialog in Arabic', (await dialog.innerText()).includes('هل تريد تسليم إجاباتك؟') && await dialog.getByRole('button', { name: 'متابعة الحل' }).isVisible());
    await page.screenshot({ path: join(OUT, 'shots', 'step2-03-student01-ar-confirm-phone.png'), fullPage: false });
    await dialog.getByRole('button', { name: 'متابعة الحل' }).click(); // nothing is submitted
    await context.close();
  } finally {
    const arch = assignmentId ? await api(MATHS, 'POST', `/api/assignments/${assignmentId}/archive`, {}) : { status: 0 };
    check('A: the check quiz is archived (demo data unchanged)', arch.status < 300, `status ${arch.status}`);
  }
}

// Step 2, part B: tester01 (English screen, trial class 7T) leaves the page three times and pastes into a written answer; once
// graded, the rules raise tab_leave and paste for the teacher and the director, with Arabic and English reasons; others are refused.
async function flagsCheck(browser) {
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
  const title = `Practice check ${stamp}`;
  const created = await api(TEACHER, 'POST', '/api/assessments', {
    title, subject: 'English', curriculumId: CURRICULUM, assessmentKind: 'quiz', difficulty: 'Easy', duration: 10, status: 'active', maxAttempts: 1, answerReveal: 'after-submit',
    instructions: 'A short practice check.',
    questions: [
      { id: 'q1', type: 'multiple-choice', text: 'Choose the colour of the sky on a clear day.', options: ['blue', 'green', 'red', 'black'], correctAnswer: 'blue', points: 1, explanation: '' },
      { id: 'q2', type: 'short-answer', text: 'Write the word: blue', correctAnswer: 'blue', points: 1, explanation: '' },
    ],
  });
  const assessmentId = (created.body?.assessment ?? created.body)?.id;
  check('B: teacher creates the quiz', created.status < 300, `status ${created.status}`);
  await api(TEACHER, 'POST', `/api/assessments/${assessmentId}/publish`, {});
  const asg = await api(TEACHER, 'POST', '/api/assignments', { classId: CLASS, studentIds: [LEARNER_ID], assessmentId, title, dueAt: new Date(Date.now() + 2 * 86_400_000).toISOString(), maxAttempts: 1, releasePolicy: 'auto' });
  check('B: assigned to tester01 (7T)', asg.status < 300, `status ${asg.status}`);

  const context = await learnerContext(browser, LEARNER, 'en-US');
  const page = await context.newPage();
  await page.goto(`${SITE}/`);
  await page.getByRole('button', { name: 'Assignments' }).first().click({ timeout: 60_000 });
  await page.getByRole('button', { name: title }).first().click({ timeout: 30_000 });
  const startedP = page.waitForResponse((r) => /\/api\/me\/assignments\/[^/]+\/attempts$/.test(r.url()) && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  const attemptId = (await (await startedP).json()).attempt?.id;
  await page.getByTestId('assignment-work').waitFor({ timeout: 30_000 });
  const progress = (await page.getByTestId('assignment-progress').innerText()).trim();
  check('B: English screen keeps its words', progress === '0 of 2 answered · not saved yet' && await page.getByRole('button', { name: 'Save', exact: true }).isVisible(), progress);
  check('B: no notice of any kind', await noNotice(page));
  await page.locator('fieldset').nth(0).getByText('blue', { exact: true }).click();
  const box = page.locator('fieldset[data-integrity-q="q2"] textarea');
  await box.click();
  await box.evaluate((el, t) => { const dt = new DataTransfer(); dt.setData('text/plain', t); el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }, PASTED);
  await box.fill('blue');
  for (let i = 0; i < 3; i++) { await setVisibility(page, 'hidden'); await sleep(2500); await setVisibility(page, 'visible'); await sleep(300); }
  await page.screenshot({ path: join(OUT, 'shots', 'step2-04-tester01-en-test-phone.png'), fullPage: true });
  await page.getByRole('button', { name: 'Submit', exact: true }).first().click();
  const lastBatch = page.waitForResponse((r) => r.url().endsWith('/api/me/exam-integrity/events') && (r.request().postData() ?? '').includes('"attempt_closed"'), { timeout: 30_000 });
  await page.getByRole('dialog').getByRole('button', { name: 'Submit', exact: true }).click();
  check('B: the last batch lands after the submit', (await lastBatch).status() === 200);
  await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 30_000 });
  await context.close();

  // From step 2b (rules-v2) tab_leave and paste are context (signal_only): kept with the attempt, never a flag alone.
  const V2 = STEPS.includes('2b');
  const signalsOf = (b) => (V2 ? b?.context : b?.flags) ?? [];
  let view;
  for (let i = 0; i < 45; i++) {
    view = await api(TEACHER, 'GET', `/api/exam-integrity/attempts/${attemptId}`);
    const t = signalsOf(view.body).map((f) => f.type);
    if (view.status === 200 && t.includes('tab_leave') && t.includes('paste')) break;
    await sleep(2000);
  }
  const flags = view.body?.flags ?? [];
  const signals = signalsOf(view.body);
  const by = Object.fromEntries(signals.map((f) => [f.type, f]));
  const where = V2 ? 'as context, not flags' : 'flags';
  check(`B: the teacher sees tab_leave and paste ${where}`, !!by.tab_leave && !!by.paste && (!V2 || !flags.some((f) => ['tab_leave', 'paste', 'score_jump', 'speed'].includes(f.type))), `flags: ${flags.map((f) => f.type).join(',') || 'none'}; context: ${(view.body?.context ?? []).map((f) => f.type).join(',') || 'none'}`);
  check('B: tab_leave low, 3 leaves', by.tab_leave?.strength === 'low' && by.tab_leave?.evidence?.leaves === 3, `${by.tab_leave?.strength} ${by.tab_leave?.evidence?.leaves}`);
  check('B: paste low, length only', by.paste?.strength === 'low' && by.paste?.evidence?.pasteChars === PASTED.length && !JSON.stringify(view.body).includes(PASTED));
  for (const f of signals) check(`B: ${f.type} has an Arabic and an English reason`, /[ء-ي]/.test(f.reason?.ar ?? '') && (f.reason?.en ?? '').length > 20 && f.source === 'rules' && f.detectorVersion === (V2 ? 'rules-v2' : 'rules-v1'), `${f.detectorVersion}`);
  const dir = await api(DIRECTOR, 'GET', `/api/exam-integrity/attempts/${attemptId}`);
  check('B: the director sees the same', dir.status === 200 && (dir.body?.flags ?? []).length === flags.length && signalsOf(dir.body).length === signals.length, `status ${dir.status}`);
  const other = await api(OTHER_TEACHER, 'GET', `/api/exam-integrity/attempts/${attemptId}`);
  check('B: a teacher of another class gets 404', other.status === 404, `status ${other.status}`);
  const self = await api(LEARNER, 'GET', `/api/exam-integrity/attempts/${attemptId}`);
  check('B: the learner gets 403', self.status === 403, `status ${self.status}`);
  const mine = await api(LEARNER, 'GET', `/api/me/assignments/${asg.body?.assignment?.id ?? asg.body?.id}`);
  check('B: nothing about flags in what the learner gets', mine.status === 200 && !/tab_leave|weak_but_correct|unexpected_correct|score_jump|detectorVersion|rules-v\d/i.test(JSON.stringify(mine.body)), `status ${mine.status}`);
  const arch = await api(TEACHER, 'POST', `/api/assignments/${asg.body?.assignment?.id ?? asg.body?.id}/archive`, {});
  check('B: the check quiz is archived after', arch.status < 300, `status ${arch.status}`);
  results.step2 = { attemptId, assessmentId, flags: signals.map((f) => ({ type: f.type, strength: f.strength, ar: f.reason?.ar, en: f.reason?.en })) };
}

// Step 3: the "سلامة الاختبارات / Exam integrity" page. The 7T teacher (Arabic, desktop) opens it from the menu, filters by part B's
// test, opens a flag and marks it "طبيعي" (a check flag in the trial class); the page in English; the director at phone width sees the
// whole school; the learner and another class's teacher are kept out. Screenshots at deviceScaleFactor 2.
const staffContext = async (browser, email, viewport, locale) => {
  const s = await login(email);
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2, locale, ...(viewport.width < 500 ? { isMobile: true, hasTouch: true } : {}) });
  await context.addInitScript(([t, u]) => { localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', 'admin'); localStorage.setItem('enara_sa_demo_tour_v1', '{"hidden":true}'); localStorage.setItem('enara_integrity_lang', 'ar'); }, [s.token, JSON.stringify(s.user)]);
  return context;
};
const PAGE_LINK = 'Exam integrity · سلامة الاختبارات';
async function pageCheck(browser) {
  const assessmentId = results.step2?.assessmentId;
  check('C: part B gave a test to look at', !!assessmentId);
  if (!assessmentId) return;
  const list = await api(TEACHER, 'GET', `/api/exam-integrity/flags?assessmentId=${encodeURIComponent(assessmentId)}`);
  check('C: the 7T teacher lists the flags of her class', list.status === 200 && list.body?.scope === 'classes' && (list.body?.flags ?? []).length >= 1, `status ${list.status}, ${(list.body?.flags ?? []).map((f) => f.type).join(',')}`);
  const ctx = await staffContext(browser, TEACHER, { width: 1366, height: 900 }, 'ar-SA');
  const page = await ctx.newPage();
  await page.goto(`${SITE}/`);
  await page.getByRole('button', { name: PAGE_LINK }).first().click({ timeout: 60_000 });
  const root = page.getByTestId('integrity-page');
  await root.waitFor({ timeout: 30_000 });
  check('C: page from the menu, Arabic, right to left', (await root.getAttribute('dir')) === 'rtl' && await page.getByRole('heading', { name: 'سلامة الاختبارات' }).isVisible());
  check('C: scope says "فصولك"', (await page.getByTestId('integrity-scope').innerText()).trim() === 'فصولك');
  await page.getByTestId('integrity-filter-test').selectOption(assessmentId);
  await page.getByTestId('integrity-flag').first().waitFor({ timeout: 30_000 });
  await page.screenshot({ path: join(OUT, 'shots', 'step3-01-teacher-list-ar.png'), fullPage: true });
  await page.getByTestId('integrity-flag').first().click();
  await page.getByTestId('integrity-detail').waitFor({ timeout: 30_000 });
  await page.getByTestId('integrity-evidence').getByText(/الدليل/).first().waitFor({ timeout: 30_000 });
  check('C: detail shows the reason in Arabic', /[ء-ي]/.test(await page.getByTestId('integrity-reason').innerText()));
  const reviewed = page.waitForResponse((r) => /\/api\/exam-integrity\/flags\/[^/]+\/review$/.test(r.url()));
  await page.getByLabel('ملاحظة (اختيارية)').fill('فحص آلي بعد النشر (فصل تجريبي).');
  await page.getByTestId('integrity-normal').click();
  check('C: "طبيعي" is saved', (await reviewed).status() === 200);
  await page.getByTestId('integrity-detail-status').getByText('طبيعي').waitFor({ timeout: 15_000 });
  await page.screenshot({ path: join(OUT, 'shots', 'step3-02-teacher-detail-ar.png'), fullPage: true });
  await page.getByTestId('integrity-lang').click();
  await page.locator('[data-testid="integrity-normal"]', { hasText: /^Normal$/ }).waitFor({ timeout: 15_000 });
  check('C: the same detail in English, left to right', (await page.getByTestId('integrity-page').getAttribute('dir')) === 'ltr' && (await page.getByTestId('integrity-followup').innerText()).trim() === 'Needs follow-up');
  await page.screenshot({ path: join(OUT, 'shots', 'step3-03-teacher-detail-en.png'), fullPage: true });
  await ctx.close();

  const phone = await staffContext(browser, DIRECTOR, { width: 390, height: 844 }, 'ar-SA');
  const dp = await phone.newPage();
  await dp.goto(`${SITE}/`);
  await dp.getByRole('button', { name: 'Menu' }).click({ timeout: 60_000 });
  await dp.getByRole('button', { name: PAGE_LINK }).first().click({ timeout: 30_000 });
  await dp.getByTestId('integrity-page').waitFor({ timeout: 30_000 });
  check('C: the director sees the whole school', (await dp.getByTestId('integrity-scope').innerText()).trim() === 'المدرسة كلها');
  await dp.getByTestId('integrity-filter-test').selectOption(assessmentId);
  await dp.getByTestId('integrity-flag').first().waitFor({ timeout: 30_000 });
  check('C: no sideways scroll at phone width', (await dp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 1);
  await dp.screenshot({ path: join(OUT, 'shots', 'step3-04-director-list-phone.png'), fullPage: true });
  await dp.getByTestId('integrity-flag').first().click();
  await dp.getByTestId('integrity-detail').waitFor({ timeout: 30_000 });
  await dp.screenshot({ path: join(OUT, 'shots', 'step3-05-director-detail-phone.png'), fullPage: true });
  await phone.close();
  for (const [who, email, want] of [['the learner', LEARNER, 403], ['another class\'s teacher', OTHER_TEACHER, 200]]) {
    const r = await api(email, 'GET', `/api/exam-integrity/flags?assessmentId=${encodeURIComponent(assessmentId)}`);
    check(`C: ${who}: ${want === 403 ? '403' : 'no flags'}`, r.status === want && (want === 403 || (r.body?.flags ?? []).length === 0), `status ${r.status}`);
  }
}

// Live-check data has neutral names ("Practice check …", objective code PC-…): no "integrity" text may reach a student screen,
// even in the trial class.
// Step 8: the confirmation questions. Typed questions on the objective from a test she never took; their texts differ from the
// flagged test's.
const CONFIRM_QS = [13, 14, 15].map((a, i) => ({ id: `c${i + 1}`, type: 'short-answer', text: `Write ${a} × ${i + 2} in digits.`, correctAnswer: String(a * (i + 2)) }));
// After the flag: two of them reach tester01's review queue as practice ("Start review" on her dashboard, nothing says why).
// She answers the first right in the app in English, and the second wrong in Arabic (her screen language switched for it, then
// back to English); the flag then says "1 of 2" (evidence only at the flag level).
async function confirmationCheck(browser, attemptId, flagId, practiceId) {
  let conf;
  for (let i = 0; i < 30; i++) {
    conf = ((await api(TEACHER, 'GET', `/api/exam-integrity/attempts/${attemptId}`)).body?.flags ?? []).find((f) => f.id === flagId)?.confirmation;
    if (conf?.state && conf.state !== 'starting') break;
    await sleep(2000);
  }
  check('8: two confirmation questions sent, from the practice test', conf?.state === 'sent' && conf.items?.length === 2 && conf.items.every((it) => it.from === 'test' && it.assessmentId === practiceId), `${conf?.state} ${conf?.why ?? ''} ${(conf?.items ?? []).map((it) => it.from).join(',')}`);
  const due = (await api(LEARNER, 'GET', '/api/me/reviews')).body ?? {};
  const mine = (due.items ?? []).filter((i) => CONFIRM_QS.some((q) => q.text === i.question));
  check('8: in her review queue, first, saying nothing of why', mine.length === 2 && CONFIRM_QS.some((q) => q.text === due.items[0]?.question) && !/integrity|confirm|flag|cheat/i.test(JSON.stringify((due.items ?? []).map(({ topic, ...rest }) => rest))), `${mine.length} of ${(due.items ?? []).length}`); // topic: the check objective's own title

  check('8: labelled practice in the queue', mine.every((i) => i.kind === 'practice'), mine.map((i) => i.kind).join(','));
  const step = ((await api(LEARNER, 'GET', '/api/me/next-steps')).body?.steps ?? []).find((x) => x.kind === 'review');
  check('8: the next step says practice, not "missed before"', /^Short practice questions/.test(step?.detail ?? ''), step?.detail);

  // The first in English (her screen language), answered right; then her screen in Arabic for the second, answered wrong
  // (her language is set back to English after, in any case).
  let viaApp = 0;
  const qText = (dialog) => dialog.getByTestId('quick-review-question').innerText({ timeout: 15_000 }).then((x) => x.trim());
  const openReview = async (locale) => {
    const context = await learnerContext(browser, LEARNER, locale);
    const page = await context.newPage();
    await page.goto(`${SITE}/`);
    await page.getByRole('button', { name: /Start review/ }).first().click({ timeout: 60_000 });
    const dialog = page.getByTestId('quick-review');
    await dialog.getByTestId('quick-review-question').waitFor({ timeout: 30_000 });
    return { context, page, dialog };
  };
  const answerOne = async (page, dialog) => {
    const answered = page.waitForResponse((r) => /\/api\/me\/reviews\/[^/]+\/answer$/.test(r.url()) && r.request().method() === 'POST');
    await dialog.locator('form button[type="submit"]').click();
    const body = await (await answered).json().catch(() => ({}));
    await dialog.getByRole('status').waitFor({ timeout: 15_000 });
    return body;
  };
  try {
    const en = await openReview('en-US');
    check('8: her dashboard offers "Start review"; the window in English, left to right', (await en.dialog.locator('> div').getAttribute('dir')) === 'ltr' && await en.dialog.getByRole('heading', { name: 'Quick review' }).isVisible());
    const t1 = await qText(en.dialog);
    const first = CONFIRM_QS.find((c) => t1 === c.text);
    check('8: the first is a practice question, labelled "Practice"', !!first && (await en.dialog.getByTestId('quick-review-practice').innerText()).trim() === 'Practice' && !/missed/i.test(await en.dialog.getByTestId('quick-review-position').innerText()), t1);
    await en.dialog.getByPlaceholder('Your answer').fill(first?.correctAnswer ?? '0');
    const box = await en.dialog.getByRole('button', { name: 'Check', exact: true }).boundingBox();
    check('8: the review fits the phone (the Check button in view)', !!box && box.x >= 0 && box.x + box.width <= 390 + 1, box ? `${Math.round(box.x)}–${Math.round(box.x + box.width)} of 390` : 'no button');
    await en.page.screenshot({ path: join(OUT, 'shots', `${SHOT}-00-learner-practice-en-phone.png`), fullPage: false });
    const r1 = await answerOne(en.page, en.dialog);
    if (r1.correct === true) viaApp++;
    check('8: right: "Right!" (no "you have this one now")', (await en.dialog.getByRole('status').innerText()).trim() === 'Right!');
    await en.dialog.getByRole('button', { name: 'Close review' }).click();
    await en.context.close();

    const lang = await api(LEARNER, 'PUT', '/api/me/ui-language', { language: 'ar' });
    check('8: her screen language set to Arabic for the second', lang.status === 200, `status ${lang.status}`);
    const ar = await openReview('ar-SA');
    const panel = ar.dialog.locator('> div');
    check('8: the window in Arabic, right to left', (await panel.getAttribute('dir')) === 'rtl' && (await panel.getAttribute('lang')) === 'ar' && await ar.dialog.getByRole('heading', { name: 'مراجعة سريعة' }).isVisible());
    const t2 = await qText(ar.dialog);
    const second = CONFIRM_QS.find((c) => t2 === c.text);
    const pos = (await ar.dialog.getByTestId('quick-review-position').innerText()).trim();
    check('8: the second, labelled "تدريب", numbers in Western digits', !!second && second !== first && /^السؤال 1 من \d+ · تدريب/.test(pos), pos);
    await ar.dialog.getByPlaceholder('إجابتك').fill('0');
    await ar.page.screenshot({ path: join(OUT, 'shots', `${SHOT}-00b-learner-practice-ar-phone.png`), fullPage: false });
    const r2 = await answerOne(ar.page, ar.dialog);
    if (r2.correct === false) viaApp++;
    const said = (await ar.dialog.getByRole('status').innerText()).trim();
    check('8: wrong: "إجابة غير صحيحة." with the answer, and no promise to come back', said.startsWith('إجابة غير صحيحة.') && said.includes('الإجابة:') && !/غدًا|يعود/.test(said), said.replace(/\s+/g, ' '));
    await ar.page.screenshot({ path: join(OUT, 'shots', `${SHOT}-00c-learner-practice-wrong-ar-phone.png`), fullPage: false });
    if (/^السؤال 1 من 1 /.test(pos)) {
      await ar.dialog.getByRole('button', { name: 'إنهاء' }).click();
      const done = (await ar.dialog.getByTestId('quick-review-done').innerText()).trim();
      check('8: the last screen in Arabic, nothing about coming back', /0\/1/.test(done) && done.includes('انتهيت لهذا اليوم.') && !/غدًا|تعود/.test(done), done.replace(/\s+/g, ' '));
      await ar.page.screenshot({ path: join(OUT, 'shots', `${SHOT}-00d-learner-practice-done-ar-phone.png`), fullPage: false });
    }
    check('8: no sideways scroll (Arabic, phone)', (await ar.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 1);
    await ar.context.close();
    check('8: she answers both in the app (one right, one wrong)', viaApp === 2, `${viaApp}/2`);
  } catch (e) {
    check('8: she answers both in the app (one right, one wrong)', false, String(e?.message ?? e).slice(0, 160));
  } finally {
    const back = await api(LEARNER, 'PUT', '/api/me/ui-language', { language: 'en' });
    check('8: her screen language is English again', back.status === 200, `status ${back.status}`);
  }
  if (viaApp < 2) {
    // So the rest can still be checked: the remaining ones through the API, one right then wrong.
    const left = ((await api(LEARNER, 'GET', '/api/me/reviews')).body?.items ?? []).filter((i) => CONFIRM_QS.some((q) => q.text === i.question));
    for (const [n, i] of left.entries()) await api(LEARNER, 'POST', `/api/me/reviews/${i.id}/answer`, { answer: n === 0 && viaApp === 0 ? CONFIRM_QS.find((q) => q.text === i.question).correctAnswer : '0' });
  }
  for (let i = 0; i < 15; i++) {
    conf = ((await api(TEACHER, 'GET', `/api/exam-integrity/attempts/${attemptId}`)).body?.flags ?? []).find((f) => f.id === flagId)?.confirmation;
    if (conf?.state !== 'sent') break;
    await sleep(2000);
  }
  check('8: the flag says "not both wrong", 1 of 2 right', conf?.state === 'not_both_wrong' && conf.right === 1 && conf.bothWrong === false, `${conf?.state} right ${conf?.right}`);
  const again = ((await api(LEARNER, 'GET', '/api/me/reviews')).body?.items ?? []).filter((i) => CONFIRM_QS.some((q) => q.text === i.question));
  check('8: asked once: they do not come back', again.length === 0, `${again.length}`);
  results.step8 = { state: conf?.state, right: conf?.right, items: (conf?.items ?? []).map((it) => it.from), viaApp };
}

// Step 2b: unexpected_correct. In the trial class, a fresh objective (archived after), five failed two-question quizzes on it
// (through the API, as the app sends them), then 10 of 10 typed answers right: one medium flag for the 7T teacher and the director,
// with the confirmation planned. The flag detail in Arabic and English (desktop) and at phone width; the flag is then marked
// "طبيعي" with a note, so it stays out of the director's open list. Every check quiz is archived after.
async function unexpectedCheck(browser) {
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
  const madeAsg = [];
  const madeTests = [];
  const quiz = async (title, objectiveId, questions) => {
    const created = await api(TEACHER, 'POST', '/api/assessments', {
      title, subject: 'English', curriculumId: CURRICULUM, assessmentKind: 'quiz', difficulty: 'Easy', duration: 15, status: 'active', maxAttempts: 1, answerReveal: 'after-submit',
      instructions: 'A short practice check.', questions: questions.map((q) => ({ points: 1, explanation: '', objectiveIds: [objectiveId], difficulty: 2, ...q })),
    });
    const assessmentId = (created.body?.assessment ?? created.body)?.id;
    await api(TEACHER, 'POST', `/api/assessments/${assessmentId}/publish`, {});
    const asg = await api(TEACHER, 'POST', '/api/assignments', { classId: CLASS, studentIds: [LEARNER_ID], assessmentId, title, dueAt: new Date(Date.now() + 86_400_000).toISOString(), maxAttempts: 1, releasePolicy: 'auto' });
    const assignmentId = asg.body?.assignment?.id ?? asg.body?.id;
    if (assignmentId) madeAsg.push(assignmentId);
    return { assessmentId, assignmentId };
  };
  const takeViaApi = async (assignmentId, answers) => {
    const started = await api(LEARNER, 'POST', `/api/me/assignments/${assignmentId}/attempts`, {});
    const attemptId = (started.body?.attempt ?? started.body)?.id;
    const sub = await api(LEARNER, 'POST', `/api/me/assignments/${assignmentId}/attempts/${attemptId}/submit`, { answers });
    for (let i = 0; i < 45; i++) {
      const r = await api(LEARNER, 'GET', `/api/me/assignments/${assignmentId}/attempts/${attemptId}/result`);
      if (r.body?.released) break;
      await sleep(2000);
    }
    return { attemptId, status: sub.status };
  };

  const o = await api(TEACHER, 'POST', '/api/learning/objectives', { curriculumId: CURRICULUM, code: `PC-${stamp}`, title: `Practice check ${stamp}` });
  const objectiveId = (o.body?.objective ?? o.body)?.id;
  const ap = objectiveId ? await api(TEACHER, 'POST', `/api/learning/objectives/${objectiveId}/approve`, {}) : { status: 0 };
  check('D: a fresh check objective in the trial curriculum', o.status < 300 && ap.status < 300, `create ${o.status}, approve ${ap.status}`);
  if (!objectiveId) return;
  try {
    let wrongOk = 0;
    for (let i = 1; i <= 5; i++) {
      const a = i + 2;
      const { assignmentId } = await quiz(`Practice check ${i} (${stamp})`, objectiveId, [
        { id: 'q1', type: 'multiple-choice', text: `What is ${a} × 3?`, options: [String(a * 3), '1', '2', '0'], correctAnswer: String(a * 3) },
        { id: 'q2', type: 'multiple-choice', text: `What is ${a} × 4?`, options: [String(a * 4), '1', '2', '0'], correctAnswer: String(a * 4) },
      ]);
      if ((await takeViaApi(assignmentId, { q1: '1', q2: '2' })).status < 300) wrongOk++;
    }
    check('D: tester01 fails five short quizzes on the objective', wrongOk === 5, `${wrongOk}/5`);
    // Step 8: a published practice test on the objective that tester01 is never given, the source of the confirmation questions.
    let practiceId = null;
    if (STEP8) {
      const pr = await api(TEACHER, 'POST', '/api/assessments', {
        title: `Practice check extra (${stamp})`, subject: 'English', curriculumId: CURRICULUM, assessmentKind: 'quiz', difficulty: 'Easy', duration: 10, status: 'active', maxAttempts: 1, answerReveal: 'after-submit',
        instructions: 'A short practice check.', questions: CONFIRM_QS.map((q) => ({ points: 1, explanation: '', objectiveIds: [objectiveId], difficulty: 2, ...q })),
      });
      practiceId = (pr.body?.assessment ?? pr.body)?.id ?? null;
      if (practiceId) madeTests.push(practiceId);
      const pub = practiceId ? await api(TEACHER, 'POST', `/api/assessments/${practiceId}/publish`, {}) : { status: 0 };
      check('8: a published practice test on the objective, not given to her', pr.status < 300 && pub.status < 300, `create ${pr.status}, publish ${pub.status}`);
    }
    const typed = Array.from({ length: 10 }, (_, i) => ({ id: `q${i + 1}`, type: 'short-answer', text: `Write ${i + 3} × ${(i % 4) + 6} in digits.`, correctAnswer: String((i + 3) * ((i % 4) + 6)) }));
    const title = `Practice check typed (${stamp})`;
    const { assessmentId, assignmentId } = await quiz(title, objectiveId, typed);
    const { attemptId } = await takeViaApi(assignmentId, Object.fromEntries(typed.map((q) => [q.id, q.correctAnswer])));

    let view;
    for (let i = 0; i < 45; i++) {
      view = await api(TEACHER, 'GET', `/api/exam-integrity/attempts/${attemptId}`);
      if ((view.body?.flags ?? []).some((f) => f.type === 'unexpected_correct')) break;
      await sleep(2000);
    }
    const uc = (view.body?.flags ?? []).find((f) => f.type === 'unexpected_correct');
    check('D: one unexpected_correct flag, medium, rules-v2', !!uc && uc.strength === 'medium' && uc.detectorVersion === 'rules-v2' && (view.body?.flags ?? []).length === 1, (view.body?.flags ?? []).map((f) => `${f.type}:${f.strength}:${f.detectorVersion}`).join(', ') || 'none');
    check('D: evidence: 10 of 10 typed, flag level, the level from before the test', uc?.evidence?.items === 10 && uc?.evidence?.right === 10 && uc?.evidence?.level === 'flag' && uc?.evidence?.z > (uc?.evidence?.thresholds?.flag ?? 99) && (uc?.evidence?.questions ?? []).every((q) => q.level < 0.5), `z ${uc?.evidence?.z}, threshold ${uc?.evidence?.thresholds?.flag}`);
    check('D: two confirmation questions planned on the objective', uc?.evidence?.confirm?.questions === 2 && uc?.evidence?.confirm?.objectiveId === objectiveId);
    check('D: reason in Arabic and English', /^أجاب إجابةً صحيحة عن 10 من 10 أسئلةٍ مكتوبة/.test(uc?.reason?.ar ?? '') && /^Answered 10 of 10 written-answer questions correctly/.test(uc?.reason?.en ?? ''), uc?.reason?.ar);
    const dir = await api(DIRECTOR, 'GET', `/api/exam-integrity/attempts/${attemptId}`);
    check('D: the director sees it too', dir.status === 200 && (dir.body?.flags ?? []).some((f) => f.type === 'unexpected_correct'), `status ${dir.status}`);
    for (const [who, email, want] of [['the learner', LEARNER, 403], ['another class\'s teacher', OTHER_TEACHER, 404]]) {
      const r = await api(email, 'GET', `/api/exam-integrity/attempts/${attemptId}`);
      check(`D: ${who} gets ${want}`, r.status === want, `status ${r.status}`);
    }
    const res = await api(LEARNER, 'GET', `/api/me/assignments/${assignmentId}/attempts/${attemptId}/result`);
    check('D: the learner\'s result is unchanged and says nothing of it', res.status === 200 && !/unexpected_correct|integrity|detectorVersion/i.test(JSON.stringify(res.body)), `status ${res.status}`);
    if (STEP8) await confirmationCheck(browser, attemptId, uc?.id, practiceId);

    // The flag detail: Arabic, then English (desktop), then the director at phone width.
    const ctx = await staffContext(browser, TEACHER, { width: 1366, height: 900 }, 'ar-SA');
    const page = await ctx.newPage();
    await page.goto(`${SITE}/`);
    await page.getByRole('button', { name: PAGE_LINK }).first().click({ timeout: 60_000 });
    await page.getByTestId('integrity-page').waitFor({ timeout: 30_000 });
    await page.getByTestId('integrity-filter-test').selectOption(assessmentId);
    await page.locator('[data-testid="integrity-flag"][data-type="unexpected_correct"]').first().click({ timeout: 30_000 });
    await page.getByTestId('integrity-detail').waitFor({ timeout: 30_000 });
    const t0 = Date.now();
    await page.getByTestId('integrity-uc-summary').waitFor({ timeout: 90_000 });
    check('D: the evidence loads', true, `${((Date.now() - t0) / 1000).toFixed(1)} s`);
    const summaryAr = (await page.getByTestId('integrity-uc-summary').innerText()).trim();
    check('D: a plain line first (Arabic)', /^أجاب صحيحًا عن 10 من 10، وكان المتوقع بحسب مستواه في هذا الهدف (نحو سؤالٍ واحد|أقل من سؤالٍ واحد)\. هذا أعلى بكثير من المعتاد\.$/.test(summaryAr), summaryAr);
    check('D: technical details closed at first; the confirmation in view', !(await page.getByTestId('integrity-uc-question').first().isVisible()) && await page.getByTestId('integrity-confirmation').isVisible()
      && /أعلى بكثير/.test(await page.getByTestId('integrity-evidence').getByTestId('integrity-rule-facts').innerText()) && !/درجة z/.test(await page.getByTestId('integrity-evidence').getByTestId('integrity-rule-facts').innerText()));
    if (STEP8) {
      const r = page.getByTestId('integrity-confirmation-result');
      check('8: the result beside the flag (Arabic)', (await r.innerText()).trim() === 'أجاب صحيحًا عن 1 من 2' && (await r.getAttribute('data-state')) === 'not_both_wrong', (await r.innerText()).trim());
    }
    await page.screenshot({ path: join(OUT, 'shots', `${SHOT}-01-flag-detail-ar.png`), fullPage: true });
    await page.getByTestId('integrity-tech').locator('summary').click();
    await page.getByTestId('integrity-uc-question').first().waitFor({ timeout: 15_000 });
    check('D: "تفاصيل فنية" opens: z and its threshold, one line per question', (await page.getByTestId('integrity-uc-question').count()) === 10 && /مدى الغرابة \(درجة z\)/.test(await page.getByTestId('integrity-tech').innerText()) && /التنبيه من 6\.13/.test(await page.getByTestId('integrity-tech').innerText()));
    await page.getByTestId('integrity-tech').screenshot({ path: join(OUT, 'shots', `${SHOT}-02-technical-details-ar.png`) });
    await page.getByTestId('integrity-lang').click();
    await page.locator('[data-testid="integrity-normal"]', { hasText: /^Normal$/ }).waitFor({ timeout: 15_000 });
    await page.getByTestId('integrity-uc-summary').waitFor({ timeout: 90_000 });
    const summaryEn = (await page.getByTestId('integrity-uc-summary').innerText()).trim();
    check('D: the detail in English, left to right, with its plain line', (await page.getByTestId('integrity-page').getAttribute('dir')) === 'ltr' && /^Answered 10 of 10 correctly; from their level on this objective, (about 1|fewer than 1) was expected\. This is far above what is usual\.$/.test(summaryEn), summaryEn);
    if (STEP8) check('8: the result beside the flag (English)', (await page.getByTestId('integrity-confirmation-result').innerText()).trim() === '1 of 2 answered right');
    await page.screenshot({ path: join(OUT, 'shots', `${SHOT}-03-flag-detail-en.png`), fullPage: true });
    await page.getByTestId('integrity-lang').click();
    await ctx.close();
    const phone = await staffContext(browser, DIRECTOR, { width: 390, height: 844 }, 'ar-SA');
    const dp = await phone.newPage();
    await dp.goto(`${SITE}/`);
    await dp.getByRole('button', { name: 'Menu' }).click({ timeout: 60_000 });
    await dp.getByRole('button', { name: PAGE_LINK }).first().click({ timeout: 30_000 });
    await dp.getByTestId('integrity-page').waitFor({ timeout: 30_000 });
    await dp.getByTestId('integrity-filter-test').selectOption(assessmentId);
    await dp.locator('[data-testid="integrity-flag"][data-type="unexpected_correct"]').first().click({ timeout: 30_000 });
    await dp.getByTestId('integrity-detail').waitFor({ timeout: 30_000 });
    await dp.getByTestId('integrity-uc-summary').waitFor({ timeout: 90_000 });
    check('D: phone width, no sideways scroll', (await dp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 1);
    check('D: no floating assistant button on the page', (await dp.locator('[data-tour="assistant"]').count()) === 0);
    await dp.screenshot({ path: join(OUT, 'shots', `${SHOT}-04-flag-detail-phone-ar.png`), fullPage: true });
    await phone.close();

    const rev = await api(TEACHER, 'POST', `/api/exam-integrity/flags/${uc?.id}/review`, { status: 'normal', note: 'فحص آلي بعد النشر (فصل تجريبي).' });
    check('D: the check flag is marked "طبيعي"', rev.status === 200, `status ${rev.status}`);
    results.step2b = { attemptId, assessmentId, flag: uc && { strength: uc.strength, z: uc.evidence?.z, thresholds: uc.evidence?.thresholds, expected: uc.evidence?.expected, ar: uc.reason?.ar, en: uc.reason?.en }, context: (view.body?.context ?? []).map((f) => f.type) };
  } finally {
    let archived = 0;
    for (const id of madeAsg) if ((await api(TEACHER, 'POST', `/api/assignments/${id}/archive`, {})).status < 300) archived++;
    check('D: the check quizzes are archived after', archived === madeAsg.length, `${archived}/${madeAsg.length}`);
    if (STEP8) {
      let gone = 0;
      for (const id of madeTests) if ((await api(TEACHER, 'POST', `/api/assessments/${id}/archive`, {})).status < 300) gone++;
      check('8: the practice test is archived after', gone === madeTests.length, `${gone}/${madeTests.length}`);
      // Never leave a confirmation question in her queue (only if the check stopped early): answering retires it.
      const left = ((await api(LEARNER, 'GET', '/api/me/reviews')).body?.items ?? []).filter((i) => CONFIRM_QS.some((q) => q.text === i.question));
      for (const i of left) await api(LEARNER, 'POST', `/api/me/reviews/${i.id}/answer`, { answer: '0' });
      check('8: no confirmation question left in her queue', true, `${left.length} cleared`);
    }
    const arch = await api(TEACHER, 'PATCH', `/api/learning/objectives/${objectiveId}`, { status: 'archived' });
    check('D: the check objective is archived after', arch.status < 300, `status ${arch.status}`);
  }
}

const STEPS = (process.env.AC_STEPS || '2').split(',');
const SHOT = process.env.AC_SHOT || 'step2b';
const STEP8 = STEPS.includes('8');
// Read only: what tester01 sees that came from the checks (names below), on each of her pages' data and on her dashboard.
const CHECK_NAMES = /integrity|AC-UC-|archived after|extra practice|Automatic .*check/i;
async function auditTester(browser) {
  if (STEPS.includes('tidy')) {
    // Archive any check assignment of the trial class that is still open (e.g. from a run that stopped early).
    const list = await api(TEACHER, 'GET', `/api/assignments?classId=${CLASS}`);
    const stray = (list.body?.assignments ?? []).filter((a) => /^(Integrity( rules)? check|Practice check) /.test(a.title ?? ''));
    let done = 0;
    for (const a of stray) if ((await api(TEACHER, 'POST', `/api/assignments/${a.id}/archive`, {})).status < 300) done++;
    check('tidy: open check assignments in 7T archived', done === stray.length, `${done}/${stray.length}: ${stray.map((a) => a.title).join('; ')}`);
  }
  const paths = ['/api/me/dashboard', '/api/me/next-steps', '/api/me/reviews', '/api/me/assignments', '/api/me/results', '/api/me/results/analytics',
    '/api/me/analytics/overview', '/api/me/analytics/subjects', '/api/me/analytics/assessments', '/api/me/recommendations', '/api/me/learning-engine',
    '/api/me/study-plan', '/api/me/events', '/api/me/achievements', '/api/me/assessments', '/api/me/courses'];
  results.audit = {};
  for (const path of paths) {
    const r = await api(LEARNER, 'GET', path);
    const text = JSON.stringify(r.body ?? null);
    const hits = [...new Set((text.match(/"[^"]{0,160}(integrity|AC-UC-|archived after|extra practice)[^"]{0,160}"/gi) ?? []))];
    results.audit[path] = { status: r.status, hits: hits.length, samples: hits.slice(0, 8) };
    summary(`AUDIT ${path} ${r.status} hits=${hits.length}`);
  }
  for (const [locale, name] of [['en-US', 'audit-01-tester01-dashboard-en-phone']]) {
    const context = await learnerContext(browser, LEARNER, locale);
    const page = await context.newPage();
    await page.goto(`${SITE}/`);
    await page.getByRole('button', { name: /My learning/ }).first().waitFor({ timeout: 60_000 });
    await sleep(4000);
    const body = await page.locator('body').innerText();
    results.audit.dashboardText = body.split('\n').filter((l) => CHECK_NAMES.test(l)).slice(0, 20);
    await page.screenshot({ path: join(OUT, 'shots', `${name}.png`), fullPage: true });
    for (const tab of ['My progress', 'Assignments']) {
      const b = page.getByRole('button', { name: tab }).first();
      if (await b.count()) {
        await b.click(); await sleep(4000);
        results.audit[`page:${tab}`] = (await page.locator('body').innerText()).split('\n').filter((l) => CHECK_NAMES.test(l)).slice(0, 20);
        await page.screenshot({ path: join(OUT, 'shots', `audit-02-tester01-${tab.replace(/\s+/g, '-').toLowerCase()}-en-phone.png`), fullPage: true });
      }
    }
    await context.close();
  }
}


// Clean-up of the checks' data on tester01 (POST /api/maintenance/tester-check-cleanup, maintenance token from the environment,
// never printed). 'cleanup-plan' is the dry run: her assessments (candidates) and, for the exact ids in AC_CLEANUP_IDS, what would
// change. 'cleanup-apply' applies it for the same ids, only when the dry run lists every id as a check of hers and transactions are
// on. 'progress' records her Home and My progress text (before and after), and with AC_HOME_SHOTS her Home in English and Arabic.
const MTOKEN = process.env.LMSTEST_MAINTENANCE_TOKEN || '';
const CLEANUP_IDS = (process.env.AC_CLEANUP_IDS || '').split(',').map((x) => x.trim()).filter(Boolean);
async function maint(body) {
  if (MTOKEN.length < 32) throw new Error('LMSTEST_MAINTENANCE_TOKEN is not set');
  const r = await site('/api/maintenance/tester-check-cleanup', { method: 'POST', headers: { Authorization: `Bearer ${MTOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
}
async function cleanupRun() {
  const cand = await maint({ action: 'candidates' });
  check('cleanup: candidates listed', cand.status === 200, `status ${cand.status}, ${cand.body?.attempts ?? '?'} attempts`);
  results.cleanup = { candidates: cand.body };
  for (const a of cand.body?.assessments ?? []) summary(`CAND ${a.assessmentId} check=${a.check} attempts=${a.attempts} ${a.title}`);
  if (!CLEANUP_IDS.length) return;
  const plan = await maint({ action: 'plan', assessmentIds: CLEANUP_IDS });
  results.cleanup.plan = plan.body;
  check('cleanup: dry run accepted every id', plan.status === 200, `status ${plan.status} ${plan.body?.error ?? ''}`);
  if (plan.status !== 200) return;
  summary(`PLAN transactions=${plan.body.transactions} ${JSON.stringify(plan.body.counts)}`);
  const checkIds = new Set((cand.body?.assessments ?? []).filter((a) => a.check).map((a) => a.assessmentId));
  check('cleanup: every id is one of her check assessments', CLEANUP_IDS.every((id) => checkIds.has(id)), CLEANUP_IDS.filter((id) => !checkIds.has(id)).join(', '));
  check('cleanup: transactions available', plan.body.transactions === true);
  if (!STEPS.includes('cleanup-apply')) return;
  if (!results.checks.every((c) => c.ok)) { check('cleanup: apply skipped (a dry-run check failed)', false); return; }
  const out = await maint({ action: 'apply', assessmentIds: CLEANUP_IDS });
  results.cleanup.apply = out.body && { counts: out.body.plan?.counts, rebuilt: out.body.rebuilt, error: out.body.error };
  check('cleanup: applied', out.status === 200, `status ${out.status} ${out.body?.error ?? ''}`);
  const again = await maint({ action: 'plan', assessmentIds: CLEANUP_IDS });
  const left = again.body?.counts ?? {};
  check('cleanup: nothing left after', again.status === 200 && !left.assessment_attempts && !left.learning_events && !left.learning_evidence_invalidated && !left.review_items && !left.study_plan_items, JSON.stringify(left));
  await cleanupRebuild();
}
// Her mastery and knowledge tracing from what is left (idempotent; its own call, inside the server's time limit).
async function cleanupRebuild() {
  const r = await maint({ action: 'rebuild' });
  results.cleanup = { ...(results.cleanup ?? {}), rebuild: r.body };
  check('cleanup: mastery and KT rebuilt', r.status === 200, `status ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
}
async function progressRecord(browser, label, withArabic) {
  const out = {};
  for (const path of ['/api/me/dashboard', '/api/me/analytics/overview', '/api/me/courses']) {
    const r = await api(LEARNER, 'GET', path);
    out[path] = { status: r.status, body: JSON.stringify(r.body ?? null).slice(0, 6000) };
  }
  const shots = withArabic ? [['en-US', 'en'], ['ar-SA', 'ar']] : [['en-US', 'en']];
  try {
    for (const [locale, lang] of shots) {
      if (lang === 'ar') check('progress: her screen language set to Arabic', (await api(LEARNER, 'PUT', '/api/me/ui-language', { language: 'ar' })).status === 200);
      const context = await learnerContext(browser, LEARNER, locale);
      const page = await context.newPage();
      const dash = page.waitForResponse((r) => r.url().includes('/api/me/dashboard'), { timeout: 60_000 }).catch(() => null);
      await page.goto(`${SITE}/`);
      await dash;
      await sleep(6000);
      out[`dir-${lang}`] = await page.evaluate(() => document.documentElement.getAttribute('dir') || getComputedStyle(document.body).direction);
      out[`sideways-${lang}`] = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      out[`home-${lang}`] = (await page.locator('body').innerText()).split('\n').filter((l) => l.trim()).slice(0, 150);
      await page.screenshot({ path: join(OUT, 'shots', `progress-${label}-home-${lang}-phone.png`), fullPage: true });
      const tab = page.getByRole('button', { name: /^(My progress|تقدّمي|تقدمي)$/ }).first();
      if (await tab.count()) {
        await tab.click(); await sleep(5000);
        out[`progress-${lang}`] = (await page.locator('body').innerText()).split('\n').filter((l) => l.trim()).slice(0, 150);
        await page.screenshot({ path: join(OUT, 'shots', `progress-${label}-myprogress-${lang}-phone.png`), fullPage: true });
      }
      await context.close();
    }
  } finally {
    if (shots.length > 1) check('progress: her screen language is English again', (await api(LEARNER, 'PUT', '/api/me/ui-language', { language: 'en' })).status === 200);
  }
  results[`progress_${label}`] = out;
}

const browser = await chromium.launch();
try {
  if (STEPS.includes('progress')) await progressRecord(browser, 'before', process.env.AC_HOME_SHOTS === 'before');
  if (STEPS.includes('cleanup-plan')) await cleanupRun();
  if (STEPS.includes('cleanup-rebuild')) { await cleanupRebuild(); await cleanupRebuild(); }
  if ((STEPS.includes('cleanup-apply') && STEPS.includes('progress')) || STEPS.includes('progress-after')) await progressRecord(browser, 'after', process.env.AC_HOME_SHOTS === 'after');
  if (STEPS.includes('audit')) await auditTester(browser);
  if (STEPS.includes('2')) await arabicView(browser);
  if (!STEPS.some((x) => ['audit', 'progress', 'progress-after', 'cleanup-plan', 'cleanup-rebuild'].includes(x))) await flagsCheck(browser);
  if (STEPS.includes('3')) await pageCheck(browser);
  if (STEPS.includes('2b')) await unexpectedCheck(browser);
} catch (e) {
  results.errors.push(String(e?.message ?? e).replace(/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, '<jwt>').split(MTOKEN || '\u0000').join('***').slice(0, 500));
  summary(`ERROR ${results.errors.at(-1)}`);
} finally {
  await browser.close();
  writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2));
}
const failed = results.checks.filter((c) => !c.ok).length + results.errors.length;
summary(`${results.checks.length - results.checks.filter((c) => !c.ok).length}/${results.checks.length} checks passed${results.errors.length ? `, ${results.errors.length} error(s)` : ''}`);
process.exit(failed ? 1 : 0);
