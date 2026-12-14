// Locked exams (anti-cheating step 7, docs/lms/LOCKED_EXAM_SEB.md): screenshots on lms-test.enara.app ONLY, after a deploy.
// The seed teacher (teacher.a2) ticks "امتحان مقفول / Locked exam" in New assignment for Science 8A, and the assignment page
// shows the lock; a seed student of that class (lt-s-a18) opens it in a normal browser and is refused (desktop and phone),
// in their UI language only: English, then Arabic (their own setting is put back afterwards).
// The locked assignment is made once and kept (title below), so the owner can try it on a real iPhone; later runs reuse it.
// Seed accounts sign in with the shared seed password (GitHub secret SEED_USER_PASSWORD), never printed or written.
// test.enara.app is frozen: every URL goes through assertSiteUrl (lms-test only).
//
//   node shots.mjs      PNGs (deviceScaleFactor 2) and results.json in $SEB_OUT (default ./out)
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
const DOMAIN = 'lms-test.example';
const CLASS = 'LT-C-SCI-8A';
const TEACHER = 'teacher.a2';
const STUDENT = 'lt-s-a18'; // in Science 8A by name (seed), not only by group
const LOCKED = 'Locked exam check (Safe Exam Browser)';
const QUIZ = 'Locked exam check quiz';
const QUESTIONS = [
  { id: 'q1', type: 'multiple-choice', text: 'Water boils at sea level at…', options: ['50 °C', '100 °C', '150 °C'], correctAnswer: '100 °C', explanation: '', points: 1 },
  { id: 'q2', type: 'multiple-choice', text: 'ما الحالة التي يكون عليها الثلج؟', options: ['سائلة', 'صلبة', 'غازية'], correctAnswer: 'صلبة', explanation: '', points: 1 },
];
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

/** A browser signed in the way the e2e specs do (the sign-in form), with the first-visit tour skipped. */
async function signedIn(browser, key, viewport = { width: 1366, height: 900 }) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2 });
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
const shot = async (page, name) => { const p = join(OUT, 'shots', `${name}.png`); await page.screenshot({ path: p, fullPage: false }); console.log(`shot ${name}.png`); };

const browser = await chromium.launch();
try {
  // The seed already puts lt-s-a18 in Science 8A; made sure through class enrollments, as the e2e specs do (409: already in).
  const enrolled = await api('POST', `/api/multi-class/students/${STUDENT.toUpperCase()}/enrollments`, await login('admin.a'), { scope: 'class', targetId: CLASS });
  check(`${STUDENT} is in ${CLASS}`, [200, 201, 409].includes(enrolled.status), enrolled.status);
  const teacher = await login(TEACHER);
  const listed = await api('GET', `/api/assignments?classId=${CLASS}`, teacher);
  let existing = (listed.body?.assignments ?? []).find((a) => a.title === LOCKED && a.state !== 'archived');
  console.log(existing ? `the locked exam from an earlier run is reused: ${existing.id}` : 'no locked exam yet: made now');
  let quizTitle = null;
  if (!existing) {
    for (const curriculumId of ['LT-CUR-SCI', 'LT-CUR-SCI-A']) {
      const r = await api('POST', '/api/assessments', teacher, {
        title: QUIZ, subject: 'Science', curriculumId, assessmentKind: 'unit_test', difficulty: 'Easy', duration: 10,
        status: 'active', lifecycle: 'published', maxAttempts: 1, answerReveal: 'after-submit', questions: QUESTIONS,
      });
      if (r.status < 300) { quizTitle = (r.body.assessment ?? r.body).title; break; }
      console.log(`quiz on ${curriculumId}: ${r.status} ${r.body?.error?.code ?? ''}`);
    }
    if (!quizTitle) throw new Error('could not make the quiz');
  }

  // ---- the teacher's option, then the assignment page
  {
    const { context, page } = await signedIn(browser, TEACHER);
    await page.goto(assertSiteUrl(`${SITE}/?page=class-assignments&class=${CLASS}`));
    await page.getByRole('heading', { name: 'Class assignments' }).waitFor({ timeout: 30_000 });
    const skip = page.getByRole('button', { name: 'Skip tour' });
    if (await skip.waitFor({ state: 'visible', timeout: 4_000 }).then(() => true, () => false)) await skip.click().catch(() => {});
    await page.getByRole('button', { name: 'New assignment' }).click();
    const dialog = page.getByRole('dialog', { name: 'New assignment' });
    await dialog.locator('label', { hasText: /^Class/ }).locator('select').selectOption(CLASS);
    const quizSelect = dialog.locator('label', { hasText: /^Assessment \(published\)/ }).locator('select');
    if (quizTitle) await quizSelect.selectOption({ label: `${quizTitle} (v1)` });
    else { const v = await quizSelect.locator('option').nth(1).getAttribute('value'); if (v) await quizSelect.selectOption(v); }
    await dialog.locator('label', { hasText: /^Title/ }).locator('input').fill(LOCKED);
    const field = dialog.getByTestId('locked-exam-field');
    const shown = await field.isVisible().catch(() => false);
    check('teacher sees the "Locked exam" option, in English only (teacher pages are English)', shown && /Locked exam/.test(await field.innerText()) && !/[\u0600-\u06FF]/.test(await field.innerText()));
    if (!shown) throw new Error('the Locked exam option is not shown: is LMS_LOCKED_EXAM_ENABLED on?');
    await field.getByRole('checkbox').check();
    const tutor = dialog.locator('label', { hasText: /^AI tutor while open/ }).locator('select');
    check('ticking it closes the AI tutor', (await tutor.isDisabled()) && (await tutor.inputValue()) === 'blocked');
    await field.scrollIntoViewIfNeeded();
    await shot(page, 'seb-1-teacher-locked-exam-option');
    if (existing) await dialog.getByRole('button', { name: 'Cancel' }).click();
    else await dialog.getByRole('button', { name: 'Assign', exact: true }).click();
    await dialog.waitFor({ state: 'detached', timeout: 30_000 });
    if (!existing) {
      const again = await api('GET', `/api/assignments?classId=${CLASS}`, teacher);
      existing = (again.body?.assignments ?? []).find((a) => a.title === LOCKED);
      check('the assignment is saved as a locked exam', existing?.lockedExam?.enabled === true && existing?.tutorPolicy === 'blocked', existing?.id);
    }
    await page.getByRole('button', { name: new RegExp(LOCKED.replace(/[()]/g, '\\$&')) }).first().click();
    const panel = page.getByTestId('locked-exam-panel');
    await panel.waitFor({ timeout: 30_000 });
    const text = await panel.innerText();
    const key = (await panel.getByTestId('locked-exam-config-key').innerText().catch(() => '')).trim();
    check('assignment page: "Locked exam: on" and a Config Key, English only', /Locked exam: on/.test(text) && /^[0-9a-f]{64}$/.test(key) && !/[\u0600-\u06FF]/.test(text));
    await panel.scrollIntoViewIfNeeded();
    await shot(page, 'seb-2-teacher-locked-exam-panel');
    results.lockedAssignmentId = existing.id;
    results.configKey = key;
    await context.close();
  }

  // ---- the student, in a normal browser: refused (desktop and phone); the server refuses too
  {
    const id = existing.id;
    // One language per UI: the student's uiLanguage (English, then Arabic), desktop and phone; restored afterwards.
    const st = await login(STUDENT);
    const before = (await api('GET', '/api/me', st)).body?.uiLanguage;
    try {
      for (const lang of ['en', 'ar']) {
        await api('PUT', '/api/me/ui-language', st, { language: lang });
        for (const [name, viewport] of [['desktop', { width: 1366, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
          const { context, page } = await signedIn(browser, STUDENT, viewport);
          await page.goto(assertSiteUrl(`${SITE}/?exam=${id}`));
          const notice = page.getByTestId('locked-exam-notice');
          await notice.waitFor({ timeout: 30_000 }).catch(async (e) => { await shot(page, `debug-student-${lang}-${name}`); throw e; });
          await page.waitForFunction((l) => document.querySelector('[data-testid="locked-exam-notice"]')?.getAttribute('lang') === l, lang, { timeout: 15_000 }).catch(() => {});
          const text = await notice.innerText();
          const one = lang === 'en'
            ? /This is a locked exam/.test(text) && !/[\u0600-\u06FF]/.test(text) && (await notice.getAttribute('dir')) === 'ltr'
              && (await page.getByTestId('open-in-seb').innerText()).trim() === 'Open in Safe Exam Browser'
            : /هذا امتحان مقفول/.test(text) && !/[A-Za-z]/.test(text.replace(/Safe Exam Browser/g, '')) && (await notice.getAttribute('dir')) === 'rtl'
              && (await page.getByTestId('open-in-seb').innerText()).trim() === 'افتح في متصفح الامتحانات الآمن';
          const links = (await page.getByTestId('download-seb').getAttribute('href')) === 'https://safeexambrowser.org/download_en.html'
            && (await page.getByTestId('open-in-seb').getAttribute('href')) === `sebs://${new URL(SITE).host}/api/seb/config/${id}.seb`
            && (await page.getByRole('button', { name: /^(Start|Continue)$/ }).count()) === 0;
          check(`student refused (${lang === 'en' ? 'English' : 'Arabic'} UI, ${name}): that language only, links, no Start`, one && links);
          const wraps = await notice.evaluate((box) => [box, ...box.querySelectorAll('*')].every((el) => el.scrollWidth <= el.clientWidth + 1 || el.clientWidth === 0));
          const noSideways = (await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 1;
          check(`(${lang}, ${name}) every line fits inside the box; no sideways scrolling`, wraps && noSideways);
          await shot(page, `seb-${lang === 'en' ? 3 : 5}${name === 'desktop' ? '' : 'b'}-student-refused-${lang}-${name}`);
          await context.close();
        }
      }
    } finally {
      await api('PUT', '/api/me/ui-language', st, { language: before === 'ar' ? 'ar' : 'en' });
    }
    const start = await api('POST', `/api/me/assignments/${id}/attempts`, st, {});
    check('server refuses the start without SEB (403 SEB_REQUIRED)', start.status === 403 && start.body?.error?.code === 'SEB_REQUIRED', start.status);
    const seb = await fetch(assertSiteUrl(`${SITE}/api/seb/config/${id}.seb`), { signal: AbortSignal.timeout(30_000) });
    check('the .seb file downloads', seb.status === 200 && /^application\/seb/.test(seb.headers.get('content-type') ?? ''), seb.status);
  }
} catch (e) {
  check('run finished', false, String(e?.message ?? e).slice(0, 300));
} finally {
  await browser.close();
  writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2));
  const failed = Object.entries(results.checks).filter(([, v]) => !v.ok).map(([k]) => k);
  const line = failed.length ? `Locked exam on lms-test: ${failed.length} check(s) failed: ${failed.join('; ')}` : `Locked exam on lms-test: all ${Object.keys(results.checks).length} checks passed`;
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
  if (failed.length) process.exitCode = 1;
}
