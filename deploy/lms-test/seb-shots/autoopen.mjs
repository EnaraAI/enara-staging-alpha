// Locked exams, "open Safe Exam Browser by itself" (PR #378, docs/lms/LOCKED_EXAM_SEB.md): checks and screenshots on
// lms-test.enara.app ONLY, after the deploy. The locked exam made by shots.mjs (kept for the iPhone check) is opened by its seed
// student (lt-s-a18) in a normal browser, English then Arabic UI, desktop and phone: the page tries the sebs:// link with no click
// ("Opening Safe Exam Browser…"), then after a few seconds shows the usual box (Open / Download / ask the teacher). A reload of the
// same tab within two minutes does not try again; a new tab does. The student's own language is put back afterwards.
// Seed accounts sign in with the shared seed password (GitHub secret SEED_USER_PASSWORD), never printed or written.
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
const DOMAIN = 'lms-test.example';
const CLASS = 'LT-C-SCI-8A';
const STUDENT = 'lt-s-a18';
const LOCKED = 'Locked exam check (Safe Exam Browser)';
const OPENING = { en: 'Opening Safe Exam Browser…', ar: 'جارٍ فتح متصفح الامتحانات الآمن…' };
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
async function signedIn(browser, key, viewport) {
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
  const teacher = await login('teacher.a2');
  const locked = ((await api('GET', `/api/assignments?classId=${CLASS}`, teacher)).body?.assignments ?? []).find((a) => a.title === LOCKED && a.state !== 'archived');
  check('the locked exam from the earlier check is there', !!locked?.lockedExam?.enabled, locked?.id);
  if (!locked) throw new Error('no locked exam: run shots.mjs first');
  const id = locked.id;
  const want = `sebs://${new URL(SITE).host}/api/seb/config/${id}.seb`;
  const st = await login(STUDENT);
  const before = (await api('GET', '/api/me', st)).body?.uiLanguage;
  try {
    for (const lang of ['en', 'ar']) {
      await api('PUT', '/api/me/ui-language', st, { language: lang });
      for (const [name, viewport] of [['desktop', { width: 1366, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
        // A fresh browser each time (the "tried already" mark is per browser, two minutes).
        const { context, page } = await signedIn(browser, STUDENT, viewport);
        await page.goto(assertSiteUrl(`${SITE}/?exam=${id}`));
        const opening = page.getByTestId('seb-auto-opening');
        const seen = await opening.waitFor({ timeout: 30_000 }).then(() => true, () => false);
        const text = seen ? await opening.innerText() : '';
        const tried = await page.waitForFunction(() => document.documentElement.dataset.sebAutoOpen ?? null, null, { timeout: 10_000 }).then((h) => h.jsonValue(), () => null);
        const oneLang = lang === 'en' ? !/[؀-ۿ]/.test(text) : !/[A-Za-z]/.test(text);
        check(`(${lang}, ${name}) opens Safe Exam Browser by itself: "${OPENING[lang]}", that language only, the exam's sebs:// link`,
          seen && text.includes(OPENING[lang]) && oneLang && (await opening.getAttribute('dir')) === (lang === 'ar' ? 'rtl' : 'ltr') && tried === want, { tried });
        await shot(page, `autoopen-${lang}-${name}-1-opening`);
        // Then the usual box, with the buttons (SEB not installed here).
        const notice = page.getByTestId('locked-exam-notice');
        const boxed = await notice.waitFor({ timeout: 15_000 }).then(() => true, () => false);
        const buttons = boxed && (await page.getByTestId('open-in-seb').getAttribute('href')) === want && (await page.getByTestId('download-seb').count()) === 1;
        const noSideways = (await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 1;
        check(`(${lang}, ${name}) a few seconds later: the box with Open and Download; no sideways scrolling`, boxed && buttons && noSideways);
        await shot(page, `autoopen-${lang}-${name}-2-box`);
        await context.close();
      }
    }
    // A reload of the same tab within two minutes: no second try (the box at once). A new tab tries again (once per exam per tab).
    {
      const { context, page } = await signedIn(browser, STUDENT, { width: 1366, height: 900 });
      await page.goto(assertSiteUrl(`${SITE}/?exam=${id}`));
      await page.getByTestId('seb-auto-opening').waitFor({ timeout: 30_000 });
      await page.reload();
      await page.getByTestId('locked-exam-notice').waitFor({ timeout: 30_000 });
      const again = await page.getByTestId('seb-auto-opening').count();
      check('a reload of the same tab within two minutes: no second try, the box at once', again === 0);
      const tab = await context.newPage();
      await tab.goto(assertSiteUrl(`${SITE}/?exam=${id}`));
      const tried = await tab.getByTestId('seb-auto-opening').waitFor({ timeout: 30_000 }).then(() => true, () => false);
      check('a new tab tries again', tried);
      await context.close();
    }
  } finally {
    await api('PUT', '/api/me/ui-language', st, { language: before === 'ar' ? 'ar' : 'en' });
  }
  const start = await api('POST', `/api/me/assignments/${id}/attempts`, st, {});
  check('the server still refuses the start without SEB (403 SEB_REQUIRED)', start.status === 403 && start.body?.error?.code === 'SEB_REQUIRED', start.status);
} catch (e) {
  check('run finished', false, String(e?.message ?? e).slice(0, 300));
} finally {
  await browser.close();
  writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2));
  const failed = Object.entries(results.checks).filter(([, v]) => !v.ok).map(([k]) => k);
  const line = failed.length ? `SEB auto-open on lms-test: ${failed.length} check(s) failed: ${failed.join('; ')}` : `SEB auto-open on lms-test: all ${Object.keys(results.checks).length} checks passed`;
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
  if (failed.length) process.exitCode = 1;
}
