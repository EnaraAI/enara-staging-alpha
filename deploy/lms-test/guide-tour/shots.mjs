// Guide accounts' tour (docs/lms/GUIDE_TOUR.md): a screenshot of every tour step for the three guide accounts on lms-test.enara.app
// ONLY, for the owner. Each account signs in with the shared seed password (the GitHub secret SEED_USER_PASSWORD), opens the app in a
// fresh browser, and the tour walks itself: the only thing pressed is the tour's own Next button (the page underneath takes no
// clicks while the tour is open), so nothing is written and no paid action runs. Arabic at desktop width for every step; the first
// steps again at phone width; one English step per role. test.enara.app is frozen: every URL goes through assertSiteUrl.
// Secrets and tokens are never printed or written.
//
//   node deploy/lms-test/guide-tour/shots.mjs        PNGs, results.json and INDEX.md in $GUIDE_OUT (default ./out)
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SITE, assertSiteUrl } from '../lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = process.env.GUIDE_OUT || join(HERE, 'out');
mkdirSync(join(OUT, 'shots'), { recursive: true });
const PW = process.env.SEED_USER_PASSWORD;
// A local run against a dev server (http://localhost only) checks the harness before a deploy; anything else is lms-test.
const LOCAL = /^http:\/\/localhost:\d+$/.test(process.env.GUIDE_LOCAL_WEB || '') && /^http:\/\/localhost:\d+$/.test(process.env.GUIDE_LOCAL_API || '');
const WEB = LOCAL ? process.env.GUIDE_LOCAL_WEB : SITE;
const API = LOCAL ? process.env.GUIDE_LOCAL_API : SITE;
const url = (base, path) => (LOCAL ? `${base}${path}` : assertSiteUrl(`${base}${path}`));
const ROLES = (process.env.GUIDE_ROLES || 'student,teacher,admin').split(',');
const EMAIL = { student: 'guide.student@school.enara.app', teacher: 'guide.teacher@school.enara.app', admin: 'guide.admin@school.enara.app' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const summary = (s) => { console.log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n`); };

async function login(email) {
  const r = await fetch(url(API, '/api/auth/login'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PW }), signal: AbortSignal.timeout(60_000) });
  const j = await r.json().catch(() => ({}));
  return r.ok && j.token ? { token: j.token, user: j.user, status: r.status } : { status: r.status };
}

async function walk(browser, role, who, { viewport, lang, maxSteps, tag }) {
  const context = await browser.newContext({ viewport, locale: lang === 'ar' ? 'ar-EG' : 'en-GB', deviceScaleFactor: viewport.width < 640 ? 2 : 1 });
  await context.addInitScript(([t, u, r, l]) => {
    localStorage.setItem('enara_token', t);
    localStorage.setItem('enara_user', JSON.stringify({ ...JSON.parse(u), tourPending: false }));
    localStorage.setItem('enara_ui_role', r);
    localStorage.setItem('enara_guide_tour_lang', l);
    if (!sessionStorage.getItem('guide_shots_started')) { sessionStorage.setItem('guide_shots_started', '1'); localStorage.removeItem('enara_guide_tour_v1'); }
  }, [who.token, JSON.stringify(who.user), role === 'student' ? 'student' : 'admin', lang]);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  const rows = [];
  try {
    await page.goto(url(WEB, '/'), { waitUntil: 'domcontentloaded', timeout: 90_000 });
    const tour = page.getByTestId('guide-tour');
    await tour.waitFor({ timeout: 90_000 });
    for (let n = 0; n < maxSteps; n++) {
      const id = await tour.getAttribute('data-step');
      // Let the page load and the spotlight settle (the bubble's "…" goes once its element is found, or after 12 s).
      await page.waitForFunction(() => !/…$/.test(document.querySelector('[data-testid="guide-tour-text"]')?.textContent || ''), null, { timeout: 14_000 }).catch(() => undefined);
      await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
      await sleep(700);
      const row = await page.evaluate(() => ({
        page: document.body.getAttribute('data-enara-page'),
        count: document.querySelector('[data-testid="guide-tour-count"]')?.textContent || '',
        text: document.querySelector('[data-testid="guide-tour-text"]')?.textContent || '',
        spot: !!document.querySelector('[data-testid="guide-tour-spot"]'),
        overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      }));
      const file = `${role}-${tag}-${String(n + 1).padStart(2, '0')}-${id}.png`;
      await page.screenshot({ path: join(OUT, 'shots', file) });
      rows.push({ n: n + 1, id, file, ...row });
      console.log(`${role} ${tag} ${n + 1} ${id} page=${row.page} spot=${row.spot}`);
      const next = page.getByTestId('guide-tour-next');
      const last = /^(إنهاء|Finish)$/.test((await next.textContent()) || '');
      if (last) break;
      await next.click();
      await page.waitForFunction((prev) => document.querySelector('[data-testid="guide-tour"]')?.getAttribute('data-step') !== prev, id, { timeout: 30_000 });
    }
  } catch (e) {
    rows.push({ error: String(e?.message || e).split('\n')[0].slice(0, 200) });
    await page.screenshot({ path: join(OUT, 'shots', `${role}-${tag}-error.png`) }).catch(() => undefined);
  }
  await context.close();
  return { rows, errors };
}

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
if (!PW) { summary('SEED_USER_PASSWORD is not set: nothing to do'); process.exit(1); }
const browser = await chromium.launch(process.env.CHROME_CHANNEL ? { channel: process.env.CHROME_CHANNEL } : {});
const results = {};
let failed = false;
for (const role of ROLES) {
  const who = await login(EMAIL[role]);
  summary(`- sign-in \`${EMAIL[role]}\`: HTTP ${who.status}`);
  if (!who.token) { failed = true; results[role] = { signIn: who.status }; continue; }
  const desktop = await walk(browser, role, who, { viewport: { width: 1366, height: 900 }, lang: 'ar', maxSteps: 80, tag: 'ar-desktop' });
  const phone = await walk(browser, role, who, { viewport: { width: 390, height: 844 }, lang: 'ar', maxSteps: 5, tag: 'ar-phone' });
  const english = await walk(browser, role, who, { viewport: { width: 1366, height: 900 }, lang: 'en', maxSteps: 4, tag: 'en-desktop' });
  results[role] = { signIn: who.status, desktop, phone, english };
  if ([desktop, phone, english].some((w) => w.rows.some((r) => r.error))) failed = true;
}
await browser.close();
writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2));

const lines = ['# Guide accounts tour: every step', '', `Site: ${LOCAL ? 'local dev server' : SITE}`, ''];
for (const [role, r] of Object.entries(results)) {
  lines.push(`## ${role} (${EMAIL[role]}): sign-in HTTP ${r.signIn}`, '');
  for (const [tag, w] of [['Arabic, desktop', r.desktop], ['Arabic, phone', r.phone], ['English, desktop', r.english]]) {
    if (!w) continue;
    const steps = w.rows.filter((x) => !x.error);
    lines.push(`### ${tag}: ${steps.length} steps${w.errors.length ? ` (page errors: ${w.errors.length})` : ''}`, '', '| # | step | page | spotlight | text |', '|---|---|---|---|---|');
    for (const x of w.rows) lines.push(x.error ? `| | **error** | | | ${x.error} |` : `| ${x.n} | ${x.id} | ${x.page} | ${x.spot ? 'yes' : 'no'}${x.overflowX ? ' (sideways scroll!)' : ''} | ${x.text.replace(/\|/g, '/').slice(0, 160)} |`);
    lines.push('');
  }
}
writeFileSync(join(OUT, 'INDEX.md'), lines.join('\n'));
for (const [role, r] of Object.entries(results)) summary(`**${role}**: ${r.desktop?.rows.filter((x) => !x.error).length ?? 0} steps (Arabic, desktop), ${r.phone?.rows.filter((x) => !x.error).length ?? 0} at phone width, ${r.english?.rows.filter((x) => !x.error).length ?? 0} in English`);
if (failed) { summary('Some walks stopped early: see INDEX.md'); process.exit(1); }
