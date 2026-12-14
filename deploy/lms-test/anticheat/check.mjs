// Exam integrity (anti-cheating track A; docs/lms/ANTI_CHEAT.md): the check on lms-test.enara.app ONLY, after a deploy.
// Uses the trial class 7T (CLS-SA-7T-ENG, teacher reem.alharbi@, learner tester01@) so the sales demo data stays as it is.
// Step 1: the English teacher sets a two-question quiz; tester01 takes it on a phone-width screen (leaves the page, switches window,
// pastes); the events are read back as the teacher and the director; other roles are refused. Screenshots at deviceScaleFactor 2.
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

async function step1(browser) {
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
  const title = `Integrity check ${stamp}`;
  const created = await api(TEACHER, 'POST', '/api/assessments', {
    title, subject: 'English', curriculumId: CURRICULUM, assessmentKind: 'quiz', difficulty: 'Easy', duration: 10, status: 'active', maxAttempts: 1, answerReveal: 'after-submit',
    instructions: 'A short automatic check of the exam page (trial class).',
    questions: [
      { id: 'q1', type: 'multiple-choice', text: 'Choose the colour of the sky on a clear day.', options: ['blue', 'green', 'red', 'black'], correctAnswer: 'blue', points: 1, explanation: '' },
      { id: 'q2', type: 'short-answer', text: 'Write the word: blue', correctAnswer: 'blue', points: 1, explanation: '' },
    ],
  });
  const assessmentId = (created.body?.assessment ?? created.body)?.id;
  check('teacher creates the quiz', created.status === 201 || created.status === 200, `status ${created.status}`);
  const pub = await api(TEACHER, 'POST', `/api/assessments/${assessmentId}/publish`, {});
  check('teacher publishes it', pub.status < 300, `status ${pub.status}`);
  const asg = await api(TEACHER, 'POST', '/api/assignments', { classId: CLASS, studentIds: [LEARNER_ID], assessmentId, title, dueAt: new Date(Date.now() + 2 * 86_400_000).toISOString(), maxAttempts: 1, releasePolicy: 'auto' });
  check('teacher assigns it to tester01 (7T)', asg.status < 300, `status ${asg.status}`);

  const learner = await login(LEARNER);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'en-US', isMobile: true, hasTouch: true });
  await context.addInitScript(([t, u]) => { localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', 'student'); localStorage.setItem('enara_sa_demo_tour_v1', '{"hidden":true}'); }, [learner.token, JSON.stringify(learner.user)]);
  const page = await context.newPage();
  await page.goto(`${SITE}/`);
  await page.getByRole('button', { name: 'Assignments' }).first().click({ timeout: 60_000 });
  await page.getByRole('button', { name: title }).first().click({ timeout: 30_000 });
  const startedP = page.waitForResponse((r) => /\/api\/me\/assignments\/[^/]+\/attempts$/.test(r.url()) && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Start' }).click();
  const start = await (await startedP).json();
  const attemptId = start.attempt?.id;
  check('start response says recording is on', start.integrity?.enabled === true);
  const notice = page.getByTestId('exam-integrity-notice').first();
  await notice.waitFor({ timeout: 30_000 });
  check('the notice is shown', await notice.isVisible(), (await notice.innerText()).slice(0, 80));
  check('no sideways scroll at phone width', (await page.evaluate(() => document.documentElement.scrollWidth)) <= 390);
  await page.screenshot({ path: join(OUT, 'shots', 'step1-01-learner-notice-phone.png'), fullPage: true });

  await page.locator('fieldset').nth(0).getByText('blue', { exact: true }).click();
  const box = page.locator('fieldset[data-integrity-q="q2"] textarea');
  await box.click();
  await box.evaluate((el, t) => { const dt = new DataTransfer(); dt.setData('text/plain', t); el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }, PASTED);
  await box.fill('blue');
  const setVis = (s) => page.evaluate((v) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v }); Object.defineProperty(document, 'hidden', { configurable: true, get: () => v === 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); }, s);
  const sent = page.waitForResponse((r) => r.url().endsWith('/api/me/exam-integrity/events'), { timeout: 20_000 });
  await setVis('hidden');
  const sentRes = await sent;
  check('leaving the page sends the batch at once', sentRes.status() === 200, `status ${sentRes.status()}`);
  await sleep(1500);
  await setVis('visible');
  await page.evaluate(() => window.dispatchEvent(new Event('blur'))); await sleep(800); await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.screenshot({ path: join(OUT, 'shots', 'step1-02-learner-answered-phone.png'), fullPage: true });
  await page.getByRole('button', { name: 'Submit' }).first().click();
  // The last batch (attempt_closed) goes right after the submit; close the browser only once it landed.
  const lastBatch = page.waitForResponse((r) => r.url().endsWith('/api/me/exam-integrity/events') && (r.request().postData() ?? '').includes('"attempt_closed"'), { timeout: 30_000 });
  await page.getByRole('dialog').getByRole('button', { name: 'Submit' }).click();
  check('the last batch lands after the submit', (await lastBatch).status() === 200);
  await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 30_000 });
  await context.close();

  let view;
  for (let i = 0; i < 30; i++) {
    view = await api(TEACHER, 'GET', `/api/exam-integrity/attempts/${attemptId}`);
    if (view.status === 200 && view.body.events.some((e) => e.type === 'attempt_closed')) break;
    await sleep(2000);
  }
  check('the teacher reads the events', view.status === 200, `status ${view.status}`);
  const ev = view.body?.events ?? []; const types = ev.map((e) => e.type); const s = view.body?.summary ?? {};
  for (const t of ['attempt_opened', 'question_opened', 'question_answered', 'paste', 'page_hidden', 'page_visible', 'window_blur', 'window_focus', 'attempt_closed']) check(`event ${t} stored`, types.includes(t));
  check('paste length only, never the text', ev.find((e) => e.type === 'paste')?.textLength === PASTED.length && !JSON.stringify(view.body).includes(PASTED), `length ${ev.find((e) => e.type === 'paste')?.textLength}`);
  check('summary: 2 leaves (1 hidden, 1 window), 1 paste', s.leaves === 2 && s.hiddenLeaves === 1 && s.blurLeaves === 1 && s.pastes === 1, JSON.stringify({ leaves: s.leaves, hidden: s.hiddenLeaves, blur: s.blurLeaves, pastes: s.pastes, awayMs: s.awayMs }));
  const dir = await api(DIRECTOR, 'GET', `/api/exam-integrity/attempts/${attemptId}`);
  check('the director reads them', dir.status === 200, `status ${dir.status}`);
  const other = await api(OTHER_TEACHER, 'GET', `/api/exam-integrity/attempts/${attemptId}`);
  check('a teacher of another class gets 404', other.status === 404, `status ${other.status}`);
  const self = await api(LEARNER, 'GET', `/api/exam-integrity/attempts/${attemptId}`);
  check('the learner gets 403', self.status === 403, `status ${self.status}`);
  results.step1 = { attemptId, events: ev.length, summary: { leaves: s.leaves, awayMs: s.awayMs, pastes: s.pastes, pasteChars: s.pasteChars } };
}

const browser = await chromium.launch();
try {
  await step1(browser);
} catch (e) {
  results.errors.push(String(e?.message ?? e).replace(/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, '<jwt>').slice(0, 500));
  summary(`ERROR ${results.errors.at(-1)}`);
} finally {
  await browser.close();
  writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2));
}
const failed = results.checks.filter((c) => !c.ok).length + results.errors.length;
summary(`${results.checks.length - results.checks.filter((c) => !c.ok).length}/${results.checks.length} checks passed${results.errors.length ? `, ${results.errors.length} error(s)` : ''}`);
process.exit(failed ? 1 : 0);
