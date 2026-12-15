// A different order for each student (anti-cheating step 6, docs/lms/EXAM_SHUFFLE.md): checks and screenshots on lms-test.enara.app
// ONLY, after the deploy. teacher.a2 (Science 8A): "A different order for each student" is ticked by default in New assignment, and
// the assignment page says so. Two seed students take a new 6-question quiz (English and Arabic questions) in the app:
// lt-s-a16 with an English screen answers everything right, lt-s-a17 with an Arabic screen only the two Arabic questions.
// Their orders differ, True/False and "All of the above" / "كل ما سبق" keep their place, and the grades are 6/6 and 2/6.
// Each run makes its own quiz and assignment (a title with the run's time). Seed password: GitHub secret, never printed.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { SITE, assertSiteUrl } from '../lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = process.env.SEB_OUT || join(HERE, 'out');
const PW = process.env.SEED_USER_PASSWORD;
if (!PW) throw new Error('SEED_USER_PASSWORD is not set');
mkdirSync(join(OUT, 'shots'), { recursive: true });
const DOMAIN = 'lms-test.example';
const CLASS = 'LT-C-SCI-8A';
const TEACHER = 'teacher.a2';
const STAMP = new Date().toISOString().slice(0, 16).replace('T', ' ');
const TITLE = `Different order check ${STAMP}`;
const A = { id: 'LT-S-A16', key: 'lt-s-a16', lang: 'en' };
const B = { id: 'LT-S-A17', key: 'lt-s-a17', lang: 'ar' };
const mc = (id, text, options, correctAnswer) => ({ id, type: 'multiple-choice', text, options, correctAnswer, explanation: '', points: 1 });
const QUESTIONS = [
  mc('q1', 'Water boils at sea level at…', ['50 °C', '100 °C', '150 °C', '200 °C'], '100 °C'),
  mc('q2', 'ما الحالة التي يكون عليها الثلج؟', ['سائلة', 'صلبة', 'غازية', 'بلازما'], 'صلبة'),
  mc('q3', 'Which is a mammal?', ['Shark', 'Whale', 'Trout', 'All of the above'], 'Whale'),
  mc('q4', 'أيّ مما يلي من الثدييات؟', ['القرش', 'الحوت', 'السلمون', 'كل ما سبق'], 'الحوت'),
  { id: 'q5', type: 'true-false', text: 'The Sun is a star.', options: ['True', 'False'], correctAnswer: 'True', explanation: '', points: 1 },
  mc('q6', 'Plants make food by…', ['photosynthesis', 'respiration', 'digestion', 'evaporation'], 'photosynthesis'),
];
const RIGHT = Object.fromEntries(QUESTIONS.map((q) => [q.text, q.correctAnswer]));
const B_PICKS = { [QUESTIONS[0].text]: '50 °C', [QUESTIONS[1].text]: 'صلبة', [QUESTIONS[2].text]: 'All of the above', [QUESTIONS[3].text]: 'الحوت', [QUESTIONS[4].text]: 'False', [QUESTIONS[5].text]: 'digestion' };

const results = { site: SITE, at: new Date().toISOString(), checks: {} };
const check = (name, ok, detail) => { results.checks[name] = { ok: !!ok, ...(detail === undefined ? {} : { detail }) }; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === undefined ? '' : ` (${typeof detail === 'string' ? detail : JSON.stringify(detail)})`}`); };
async function api(method, path, token, body) {
  const r = await fetch(assertSiteUrl(`${SITE}${path}`), {
    method, redirect: 'manual', signal: AbortSignal.timeout(60_000),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}
async function login(key) {
  const r = await api('POST', '/api/auth/login', undefined, { email: `${key}@${DOMAIN}`, password: PW });
  if (!r.body?.token) throw new Error(`sign-in failed for ${key}: ${r.status}`);
  return r.body.token;
}
async function signedIn(browser, key) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log(`[pageerror ${key}]`, String(e).slice(0, 300)));
  await page.addLocatorHandler(page.getByRole('button', { name: 'Skip tour' }), async (b) => { await b.click().catch(() => {}); });
  await page.goto(assertSiteUrl(`${SITE}/`));
  await page.locator('#si-email').fill(`${key}@${DOMAIN}`);
  await page.locator('#si-pass').fill(PW);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForFunction(() => !!(sessionStorage.getItem('enara_token') || localStorage.getItem('enara_token')), null, { timeout: 30_000 });
  return { context, page };
}
const shot = async (page, name) => { await page.screenshot({ path: join(OUT, 'shots', `${name}.png`) }); console.log(`shot ${name}.png`); };
const shown = (page) => page.locator('fieldset').evaluateAll((sets) => sets.map((f) => ({
  text: (f.querySelector('p.font-semibold')?.textContent ?? '').replace(/^\s*\d+\.\s*/, '').trim(),
  options: [...f.querySelectorAll('label span')].map((s) => (s.textContent ?? '').trim()),
})));

const browser = await chromium.launch();
try {
  const admin = await login('admin.a');
  for (const s of [A, B]) {
    const r = await api('POST', `/api/multi-class/students/${s.id}/enrollments`, admin, { scope: 'class', targetId: CLASS });
    check(`${s.key} is in ${CLASS}`, [200, 201, 409].includes(r.status), r.status);
  }
  const teacher = await login(TEACHER);
  const classes = await api('GET', '/api/assignments/classes', teacher);
  check('the site offers "A different order for each student"', classes.body?.features?.shuffleOrder === true, classes.body?.features);

  let quizId = null;
  for (const curriculumId of ['LT-CUR-SCI-A', 'LT-CUR-SCI']) {
    const r = await api('POST', '/api/assessments', teacher, { title: `${TITLE} quiz`, subject: 'Science', curriculumId, assessmentKind: 'quiz', difficulty: 'Easy', duration: 10, status: 'active', lifecycle: 'published', maxAttempts: 1, answerReveal: 'after-submit', questions: QUESTIONS });
    if (r.status < 300) { quizId = (r.body.assessment ?? r.body).id; break; }
    console.log(`quiz on ${curriculumId}: ${r.status} ${r.body?.error?.code ?? ''}`);
  }
  check('quiz made', !!quizId);
  if (quizId) await api('POST', `/api/assessments/${quizId}/publish`, teacher, {});
  const made = await api('POST', '/api/assignments', teacher, { classId: CLASS, studentIds: [A.id, B.id], assessmentId: quizId, title: TITLE, dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), maxAttempts: 1, releasePolicy: 'auto', shuffleOrder: true });
  const asg = made.body?.assignment ?? made.body;
  check('assignment made with a different order for each student', made.status < 300 && asg?.shuffleOrder === true, made.status < 300 ? asg?.id : made.body?.error);

  // The teacher's screens.
  {
    const { context, page } = await signedIn(browser, TEACHER);
    await page.goto(assertSiteUrl(`${SITE}/?page=class-assignments&class=${CLASS}`));
    await page.getByRole('button', { name: 'New assignment' }).first().click();
    const field = page.getByTestId('shuffle-order-field');
    await field.scrollIntoViewIfNeeded({ timeout: 30_000 });
    check('New assignment: the option is ticked by default', await field.locator('input[type=checkbox]').isChecked());
    check('New assignment: the option is in English only', !/[؀-ۿ]/.test(await field.innerText()));
    await shot(page, 'shuffle-1-teacher-option');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.getByText(TITLE, { exact: true }).first().click();
    const panel = page.getByTestId('shuffle-order-panel');
    await panel.waitFor({ timeout: 30_000 });
    check('assignment page: "different for each student"', /different for each student/.test(await panel.innerText()));
    await panel.scrollIntoViewIfNeeded();
    await shot(page, 'shuffle-2-teacher-panel');
    await context.close();
  }

  // The two students, in the app.
  const orders = {};
  for (const s of [A, B]) {
    const t = await login(s.key);
    const before = (await api('GET', '/api/me', t)).body?.uiLanguage ?? (await api('GET', '/api/me', t)).body?.user?.uiLanguage ?? 'en';
    await api('PUT', '/api/me/ui-language', t, { language: s.lang });
    const { context, page } = await signedIn(browser, s.key);
    try {
      await page.goto(assertSiteUrl(`${SITE}/?exam=${asg.id}`));
      await page.getByRole('heading', { name: TITLE }).waitFor({ timeout: 30_000 });
      await page.getByRole('button', { name: /^(Start|Continue|ابدأ|متابعة)$/ }).click();
      await page.getByText(/\d+ of 6 answered|أُجيب عن \d+ من 6/).waitFor({ timeout: 30_000 });
      const order = await shown(page);
      orders[s.key] = order;
      const by = (txt) => order.find((q) => q.text === txt);
      check(`${s.key}: the same six questions`, JSON.stringify(order.map((q) => q.text).sort()) === JSON.stringify(QUESTIONS.map((q) => q.text).sort()), order.map((q) => q.text));
      check(`${s.key}: True/False and "All of the above" / "كل ما سبق" keep their place`, JSON.stringify(by(QUESTIONS[4].text)?.options) === '["True","False"]' && by(QUESTIONS[2].text)?.options.at(-1) === 'All of the above' && by(QUESTIONS[3].text)?.options.at(-1) === 'كل ما سبق');
      await shot(page, `shuffle-3-${s.key}-${s.lang}-desktop`);
      await page.setViewportSize({ width: 390, height: 844 });
      check(`${s.key}: no sideways scrolling at phone width`, (await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 1);
      await shot(page, `shuffle-4-${s.key}-${s.lang}-phone`);
      await page.setViewportSize({ width: 1366, height: 900 });
      const picks = s === A ? RIGHT : B_PICKS;
      for (const q of order) await page.locator('fieldset').filter({ hasText: q.text }).getByLabel(picks[q.text], { exact: true }).check();
      const submitName = s.lang === 'ar' ? 'تسليم' : 'Submit';
      await page.getByRole('button', { name: submitName, exact: true }).first().click();
      await page.getByRole('dialog').getByRole('button', { name: submitName, exact: true }).click();
      await page.getByRole('heading', { name: s.lang === 'ar' ? 'تسليمك' : 'Your submission' }).waitFor({ timeout: 60_000 });
      const mine = await api('GET', `/api/me/assignments/${asg.id}`, t);
      const attemptId = mine.body?.attempts?.[0]?.attemptId;
      let result = null;
      for (let i = 0; i < 45 && !result?.released; i += 1) { result = (await api('GET', `/api/me/assignments/${asg.id}/attempts/${attemptId}/result`, t)).body; if (!result?.released) await new Promise((r) => setTimeout(r, 2000)); }
      const want = s === A ? 6 : 2;
      check(`${s.key}: graded ${want}/6 whatever the order`, result?.totalPoints === want && result?.maxPoints === 6, { totalPoints: result?.totalPoints, maxPoints: result?.maxPoints });
    } finally {
      await api('PUT', '/api/me/ui-language', t, { language: before === 'ar' ? 'ar' : 'en' }).catch(() => {});
      await context.close();
    }
  }
  const sig = (o) => JSON.stringify(o ?? []);
  check('the two students see different orders', sig(orders[A.key]) !== sig(orders[B.key]), { a: orders[A.key]?.map((q) => q.text.slice(0, 12)), b: orders[B.key]?.map((q) => q.text.slice(0, 12)) });
} catch (error) {
  check('run finished', false, String(error).slice(0, 400));
} finally {
  await browser.close();
  writeFileSync(join(OUT, 'shuffle-results.json'), JSON.stringify(results, null, 2));
}
const failed = Object.entries(results.checks).filter(([, c]) => !c.ok).map(([n]) => n);
console.log(failed.length ? `FAILED: ${failed.join('; ')}` : `all ${Object.keys(results.checks).length} checks passed`);
process.exit(failed.length ? 1 : 0);
