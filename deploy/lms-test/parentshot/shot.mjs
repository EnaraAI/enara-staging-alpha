// Saudi demo school parents (seed saudi-v11, owner 6 Dec 2026): sign in as ONE seed parent through the maintenance test-session
// route (no password; the token is masked at once and never printed or saved) and screenshot the parent home with the linked
// children, on a phone and on a desktop. Read-only: nothing is changed. lms-test.enara.app only (assertSiteUrl); test.enara.app is
// frozen and never called. Secrets and tokens are never printed.
import { writeFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { SITE, assertSiteUrl } from '../lib.mjs';

const OUT = process.env.SHOT_OUT || 'out';
const PARENT = process.env.PARENT_EMAIL || 'parent01@riyadh.school.enara.app';
mkdirSync(OUT, { recursive: true });
const summary = (s) => { console.log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n`); };
const mask = (t) => String(t).replace(/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, '<jwt>').replace(/[A-Za-z0-9+/_=-]{40,}/g, '<long>');

async function main() {
  if (!process.env.LMSTEST_MAINTENANCE_TOKEN) throw new Error('LMSTEST_MAINTENANCE_TOKEN is not set');
  const r = await fetch(assertSiteUrl(`${SITE}/api/maintenance/test-session`), {
    method: 'POST', headers: { Authorization: `Bearer ${process.env.LMSTEST_MAINTENANCE_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: PARENT, minutes: 10 }), signal: AbortSignal.timeout(30_000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || typeof j.token !== 'string') throw new Error(`no parent session: HTTP ${r.status} ${j.code ?? ''}`);
  if (process.env.GITHUB_ACTIONS) process.stdout.write(`::add-mask::${j.token}\n`);
  const token = j.token;
  const auth = { Authorization: `Bearer ${token}` };
  const me = await (await fetch(assertSiteUrl(`${SITE}/api/auth/session`), { headers: auth })).json().catch(() => ({}));
  const user = me.user ?? me;
  const learnersRes = await fetch(assertSiteUrl(`${SITE}/api/parents/learners`), { headers: auth });
  const learners = await learnersRes.json().catch(() => ({}));
  const list = Array.isArray(learners) ? learners : learners.learners ?? learners.items ?? [];
  const result = { parent: PARENT.split('@')[0], role: user.role, learnersStatus: learnersRes.status, children: list.map((l) => ({ name: l.name ?? l.firstName ?? null, grade: l.grade ?? null, status: l.status ?? l.linkStatus ?? null })), notes: [] };
  // The school's clock (PR #255): the status reply's timezone for each child, and the "Updated ... Riyadh time" label on the page.
  result.timezones = [];
  for (const l of list) {
    const id = l.studentId ?? l.id;
    if (!id) continue;
    const st = await (await fetch(assertSiteUrl(`${SITE}/api/parents/learners/${encodeURIComponent(id)}/status`), { headers: auth })).json().catch(() => ({}));
    result.timezones.push(st.timezone ?? null);
  }
  result.zoneLabel = {};

  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  for (const [label, viewport] of [['phone', { width: 390, height: 844 }], ['desktop', { width: 1366, height: 900 }]]) {
    const context = await browser.newContext({ viewport, locale: 'ar-SA', ...(label === 'phone' ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}) });
    await context.addInitScript(([t, u]) => {
      try { for (const s of [localStorage, sessionStorage]) { s.setItem('enara_token', t); s.setItem('enara_user', JSON.stringify({ ...u, tourPending: false })); s.setItem('enara_ui_role', 'parent'); } } catch { /* blocked */ }
    }, [token, user]);
    const page = await context.newPage();
    page.on('pageerror', (e) => result.notes.length < 10 && result.notes.push(`pageerror ${mask(e.message).slice(0, 160)}`));
    await page.goto(`${SITE}/parents`, { waitUntil: 'networkidle', timeout: 90_000 }).catch(() => undefined);
    const first = result.children[0]?.name?.split(' ')[0];
    if (first) await page.getByText(first).first().waitFor({ state: 'visible', timeout: 45_000 }).catch(() => result.notes.push(`${label}: "${first}" not visible`));
    await page.waitForTimeout(2500);
    const text = await page.evaluate(() => document.body.innerText).catch(() => '');
    result.zoneLabel[label] = /بتوقيت الرياض|Riyadh time/.test(text) ? 'Riyadh' : /بتوقيت القاهرة|Cairo time/.test(text) ? 'Cairo' : 'none';
    await page.screenshot({ path: join(OUT, `parent-home-${label}.png`), fullPage: true });
    await context.close();
  }
  await browser.close();
  writeFileSync(join(OUT, 'results.json'), JSON.stringify(result, null, 2));
  summary(`## Saudi parent home: ${result.parent}`);
  summary(`- session role: ${result.role}; /api/parents/learners HTTP ${result.learnersStatus}`);
  summary(`- children: ${result.children.map((c) => `${c.name} (${c.grade ?? '?'}, ${c.status ?? '?'})`).join('; ') || 'none'}`);
  summary(`- school clock: status timezone ${result.timezones.join(', ') || '?'}; label on the page: ${Object.entries(result.zoneLabel).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  if (result.notes.length) summary(`- notes: ${result.notes.join(' | ')}`);
}
main().catch((e) => { console.error(mask(e.message)); process.exit(1); });
