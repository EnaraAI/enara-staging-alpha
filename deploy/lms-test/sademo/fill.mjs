// Saudi demo (owner/coordinator, 14 Dec 2026): fill the empty leader screens of SA-RIYADH-DEMO on lms-test.enara.app ONLY,
// through the real /sa UI as the school admin, then re-screenshot them. $0: no AI anywhere (the spec build runs with
// "AI fill" off, the lesson plan is typed by this script), no real WhatsApp message (whatsapp hosts are blocked; the share
// only creates the signed /sa/r/ link). No student data or grades are touched. Only the write endpoints listed in ALLOW can
// be called from the browser; everything else that is not a read is refused. Idempotent: an existing item with the same
// title is reused, not duplicated. The public link is written to the artifact only (never to the log). test.enara.app frozen.
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, devices } from 'playwright';
import { SITE, assertSiteUrl } from '../lib.mjs';

const OUT = process.env.SADEMO_OUT || 'out';
const PW = process.env.SEED_USER_PASSWORD;
if (!PW) throw new Error('SEED_USER_PASSWORD is not set');
const ADMIN = 'admin@riyadh.school.enara.app';
const STUDENT01_NAME = 'راكان عبدالعزيز ماجد السبيعي';
const SPEC_TITLE = 'اختبار نهاية الفترة الثانية: الرياضيات – الأول المتوسط (أ)';
const LESSON_TITLE = 'حل المعادلات ذات الخطوة الواحدة';
const VIEWPORTS = { laptop: { viewport: { width: 1440, height: 900 } }, phone: { ...devices['iPhone 13'], defaultBrowserType: undefined } };
const log = (...a) => console.log(...a);
const summary = (s) => { log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const save = () => writeFileSync(join(OUT, 'fill-results.json'), JSON.stringify(results, null, 1));

const ALLOW = [
  ['POST', /^\/api\/sa\/spec\/preview$/], ['POST', /^\/api\/sa\/spec$/], ['PUT', /^\/api\/sa\/spec\/[^/]+$/],
  ['POST', /^\/api\/sa\/spec\/[^/]+\/build$/], // body checked: useAi must be false
  ['POST', /^\/api\/sa\/lessons$/], ['PUT', /^\/api\/sa\/lessons\/[^/]+$/], ['POST', /^\/api\/sa\/lessons\/[^/]+\/save$/],
  ['POST', /^\/api\/sa\/parent-report\/[^/]+\/share$/], ['POST', /^\/api\/sa\/portfolio\/items$/],
  ['POST', /^\/api\/sa\/time\/start$/], ['POST', /^\/api\/sa\/time\/[^/]+\/done$/],
];

async function login(email) {
  const r = await fetch(assertSiteUrl(`${SITE}/api/auth/login`), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PW }) });
  const j = await r.json().catch(() => ({}));
  return r.ok && j.token ? { token: j.token, user: j.user } : null;
}

async function contextFor(browser, vp, auth, writes) {
  const ctx = await browser.newContext({ ...VIEWPORTS[vp], locale: 'ar-SA', timezoneId: 'Asia/Riyadh' });
  if (auth) {
    await ctx.addInitScript(([token, user]) => {
      if (window.top !== window) return;
      try { for (const s of [localStorage, sessionStorage]) { s.setItem('enara_token', token); s.setItem('enara_user', JSON.stringify({ ...user, tourPending: false })); s.setItem('enara_ui_role', 'admin'); } } catch { /* blocked */ }
    }, [auth.token, auth.user]);
  }
  const s = { ctx, writes: [], refused: [], shareUrl: null };
  await ctx.route('**/*', async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    if (/(^|\.)whatsapp\.(com|net)$|^wa\.me$/.test(u.host)) { s.refused.push(`whatsapp ${u.host}`); return route.abort(); }
    if (u.host === 'test.enara.app' || u.host === 'www.test.enara.app') return route.abort();
    const m = req.method();
    if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return route.continue();
    if (!writes && u.host === 'lms-test.enara.app' && m === 'POST' && u.pathname === '/api/sa/spec/preview') return route.continue(); // computes the table, saves nothing
    if (writes && u.host === 'lms-test.enara.app' && ALLOW.some(([am, re]) => am === m && re.test(u.pathname))) {
      if (/\/build$/.test(u.pathname)) { let b = {}; try { b = JSON.parse(req.postData() || '{}'); } catch { /* */ } if (b.useAi !== false) { s.refused.push('spec build with AI'); return route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"no AI"}' }); } }
      s.writes.push(`${m} ${u.pathname.replace(/[0-9a-f-]{16,}|[A-Za-z0-9_-]{24,}/g, '<id>')}`);
      return route.continue();
    }
    s.refused.push(`${m} ${u.host === 'lms-test.enara.app' ? u.pathname : u.host}`);
    return route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"read only"}' });
  });
  s.page = await ctx.newPage();
  s.page.on('response', async (r) => {
    if (/\/api\/sa\/parent-report\/[^/]+\/share$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST' && r.ok()) {
      const j = await r.json().catch(() => null); if (j?.url) s.shareUrl = j.url;
    }
  });
  return s;
}

async function shot(s, vp, file, note = '') {
  const { page } = s;
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => undefined);
  for (let i = 0; i < 15; i++) { if (!(await page.getByText(/^جارٍ التحميل/).first().isVisible().catch(() => false))) break; await sleep(1000); }
  await sleep(1200);
  mkdirSync(join(OUT, vp), { recursive: true });
  await page.screenshot({ path: join(OUT, vp, `${file}.png`), fullPage: true }).catch((e) => log(`  screenshot failed ${e.message}`));
  const text = (await page.evaluate(() => document.body.innerText || '').catch(() => '')).replace(/\s+/g, ' ');
  results.push({ vp, file, note, chars: text.length, writes: [...s.writes], refused: [...s.refused], excerpt: text.slice(0, 500) });
  s.writes.length = 0; s.refused.length = 0; save();
  log(`  [${vp}] ${file} chars=${text.length} ${note}`);
}
const go = async (s, path) => { await s.page.goto(assertSiteUrl(`${SITE}${path}`), { waitUntil: 'networkidle', timeout: 90_000 }).catch(() => undefined); await sleep(1500); };
async function selectByText(sel, re) {
  const labels = await sel.locator('option').allInnerTexts();
  const label = labels.find((l) => re.test(l));
  if (!label) return null;
  await sel.selectOption({ label }); return label;
}

const LESSON_TEXT = {
  lessonPath: 'الوحدة: الأعداد الصحيحة والمعادلات · الدرس: حل المعادلات ذات الخطوة الواحدة',
  lessonType: 'درس',
  learningMode: 'حضوري في الفصل، مع واجب غير متزامن على منصة مدرستي',
  learningItem: 'نشاط صفي وواجب منزلي',
  objectives: 'أن يحل الطالب معادلة ذات خطوة واحدة بالجمع أو الطرح.\nأن يحل الطالب معادلة ذات خطوة واحدة بالضرب أو القسمة.\nأن يتحقق الطالب من صحة الحل بالتعويض.',
  warmup: 'مراجعة سريعة: ما العدد الذي إذا أضفنا إليه 5 أصبح 12؟ نناقش الإجابات ونربطها بفكرة المجهول (س).',
  vocabulary: 'المعادلة، المتغير، الطرف الأيمن، الطرف الأيسر، العملية العكسية، الحل',
  strategies: 'الميزان (نمذجة المعادلة بكفتي ميزان)، فكّر – زاوج – شارك، التعلم التعاوني في مجموعات رباعية',
  resources: 'الكتاب المدرسي، السبورة، بطاقات معادلات، ميزان تعليمي، عرض تقديمي قصير',
  thinking: 'الاستنتاج، التحقق من صحة الحل، تفسير خطوات الحل بلغة رياضية',
  formative: 'حل المعادلات: س + 7 = 15 ، ص − 4 = 9 ، 3ع = 21 ، ن ÷ 5 = 6 على السبورات الصغيرة.',
  summative: 'ورقة عمل من خمس معادلات متدرجة الصعوبة مع التحقق من كل حل بالتعويض.',
  closure: 'يلخص الطلاب القاعدة: نستخدم العملية العكسية في الطرفين حتى ينفرد المتغير.',
  homework: 'حل تمارين الكتاب (1–10) صفحة الدرس، وحل واجب منصة مدرستي.',
  realLife: 'حساب ثمن قطعة واحدة إذا عُرف ثمن عدة قطع متساوية، أو حساب المبلغ المتبقي بعد الشراء.',
};
const PORTFOLIO = [
  ['e6', 'تحضير درس: حل المعادلات ذات الخطوة الواحدة', 'تحضير مكتمل على نموذج مدرستي للصف الأول المتوسط (أ).'],
  ['e10', 'تحليل نتائج اختبار نهاية الفترة: الأعداد الصحيحة والمعادلات', 'تحليل نتائج 24 طالباً مع خطط علاجية وتعزيزية وإثرائية.'],
  ['e3', 'تقرير مستوى لولي أمر الطالب عبر واتساب', 'إرسال تقرير المستوى والحضور والسلوك لولي الأمر برابط آمن.'],
];

// ---------- the writes (laptop, once)
async function fill(browser, auth) {
  const s = await contextFor(browser, 'laptop', auth, true);
  const { page } = s;
  const done = {};
  // 1. Spec: one table for Maths 7A, saved, then the test built from the school's own bank (AI fill off).
  await go(s, '/sa/spec');
  let specOpen = page.locator('tr').filter({ hasText: SPEC_TITLE }).getByRole('button').first();
  if (!(await specOpen.isVisible().catch(() => false))) {
    await go(s, '/sa/spec/new');
    await page.getByTestId('sa-spec-editor').waitFor({ timeout: 30_000 }).catch(() => undefined);
    done.specSubject = await selectByText(page.getByTestId('sa-spec-editor').locator('select').first(), /الرياضيات/);
    await page.getByTestId('sa-spec-title').fill(SPEC_TITLE);
    await page.getByTestId('sa-spec-total-input').fill('20');
    await page.getByTestId('sa-spec-table').waitFor({ timeout: 30_000 }).catch(() => undefined);
    await sleep(1500);
    await page.getByTestId('sa-spec-save').click();
    await page.waitForURL(/\/sa\/spec\/(?!new)[^/]+$/, { timeout: 30_000 }).catch(() => undefined);
    await sleep(2000);
  } else { await specOpen.click(); await sleep(2500); }
  done.specUrlOk = /\/sa\/spec\/(?!new)[^/]+$/.test(page.url());
  if (done.specUrlOk && !(await page.getByTestId('sa-spec-result').isVisible().catch(() => false))) {
    const ai = page.locator('input[type=checkbox]').first();
    if (await ai.isChecked().catch(() => false)) await ai.uncheck();
    await page.getByTestId('sa-spec-build').click().catch(() => undefined);
    await page.getByTestId('sa-spec-result').waitFor({ timeout: 60_000 }).catch(() => undefined);
  }
  done.specCoverage = await page.getByTestId('sa-spec-coverage').innerText().catch(() => 'no build result');
  await shot(s, 'laptop', 'w1_spec_after_save', `subject ${done.specSubject ?? '-'}; ${done.specCoverage}`);

  // 2. Lesson plan on the Madrasati template, typed text, saved.
  await go(s, '/sa/lessons');
  const lessonOpen = page.locator('tr').filter({ hasText: LESSON_TITLE }).getByRole('button').first();
  if (await lessonOpen.isVisible().catch(() => false)) { await lessonOpen.click(); await sleep(2500); }
  else {
    await go(s, '/sa/lessons/new');
    const box = page.getByTestId('sa-lesson-create');
    await box.waitFor({ timeout: 30_000 }).catch(() => undefined);
    done.lessonSubject = await selectByText(box.locator('select').first(), /الرياضيات/);
    await sleep(500);
    done.lessonPick = await selectByText(page.getByTestId('sa-lesson-pick'), /المعادلات/);
    await page.getByTestId('sa-lesson-title').fill(LESSON_TITLE);
    done.lessonSpec = await selectByText(page.getByTestId('sa-lesson-spec'), /الفترة الثانية/);
    await box.locator('label', { hasText: 'الفصل' }).locator('input').fill('الأول المتوسط (أ)').catch(() => undefined);
    await page.getByTestId('sa-lesson-create-btn').click();
    await page.getByTestId('sa-lesson-editor').waitFor({ timeout: 30_000 }).catch(() => undefined);
    await sleep(1500);
  }
  const areas = page.locator('[data-testid^="sa-lesson-input-"]');
  const n = await areas.count();
  let filled = 0;
  for (let i = 0; i < n; i++) {
    const a = areas.nth(i);
    const key = (await a.getAttribute('data-testid')).replace('sa-lesson-input-', '');
    const cur = (await a.inputValue()).trim();
    const text = LESSON_TEXT[key];
    if (text && cur !== text && !(key === 'objectives' && cur.length > 20)) { await a.fill(text); filled++; }
    else if (!text && !cur) { await a.fill('—'); filled++; }
  }
  done.lessonFields = `${n} fields, ${filled} typed`;
  if (n) { await page.getByTestId('sa-lesson-save').click(); await page.getByTestId('sa-lesson-msg').waitFor({ timeout: 30_000 }).catch(() => undefined); }
  done.lessonMsg = await page.getByTestId('sa-lesson-msg').innerText().catch(() => '-');
  await shot(s, 'laptop', 'w2_lesson_after_save', `${done.lessonFields}; ${done.lessonMsg}`);

  // 3. Parent report of student01: the WhatsApp share once (creates the signed link; WhatsApp itself is blocked).
  await go(s, '/sa/parents');
  await page.locator('tr').filter({ hasText: STUDENT01_NAME }).getByRole('button').first().click().catch(() => undefined);
  await page.getByTestId('sa-pr-whatsapp').waitFor({ timeout: 30_000 }).catch(() => undefined);
  const popup = page.waitForEvent('popup', { timeout: 15_000 }).catch(() => null);
  await page.getByTestId('sa-pr-whatsapp').click().catch(() => undefined);
  const pp = await popup; await sleep(3000); if (pp) await pp.close().catch(() => undefined);
  for (let i = 0; i < 20 && !s.shareUrl; i++) await sleep(500);
  done.share = s.shareUrl ? 'link created' : 'NO link';
  await page.getByTestId('sa-pr-share').scrollIntoViewIfNeeded().catch(() => undefined);
  await shot(s, 'laptop', 'w3_parent_after_share', done.share);

  // 4. Portfolio: 3 evidence items in the admin's own file.
  await go(s, '/sa/portfolio');
  await page.getByTestId('sa-portfolio').waitFor({ timeout: 30_000 }).catch(() => undefined);
  let added = 0;
  for (const [el, title, note] of PORTFOLIO) {
    if (await page.getByText(title, { exact: false }).first().isVisible().catch(() => false)) continue;
    await page.getByTestId(`sa-pf-add-${el}`).click().catch(() => undefined);
    await page.getByTestId(`sa-pf-title-${el}`).fill(title).catch(() => undefined);
    await page.getByTestId(`sa-pf-title-${el}`).locator('xpath=ancestor::div[contains(@class,"sa-plan-edit")][1]//textarea').fill(note).catch(() => undefined);
    await page.getByTestId(`sa-pf-save-${el}`).click().catch(() => undefined);
    await page.getByText(title).first().waitFor({ timeout: 15_000 }).then(() => added++, () => undefined);
    await sleep(1000);
  }
  done.portfolio = `${added} added`;
  await shot(s, 'laptop', 'w4_portfolio_after_add', done.portfolio);
  summary(`FILL: ${JSON.stringify(done)}`);
  await s.ctx.close();
  return s.shareUrl;
}

// ---------- re-screenshots (both viewports) and the parent's public view (no sign-in)
async function reshoot(browser, vp, auth, shareUrl) {
  const s = await contextFor(browser, vp, auth, false);
  const { page } = s;
  await go(s, '/sa/spec'); await shot(s, vp, '25_sa_spec_list');
  const so = page.locator('tr').filter({ hasText: SPEC_TITLE }).getByRole('button').first();
  if (await so.isVisible().catch(() => false)) { await so.click(); await sleep(2500); await shot(s, vp, '26_sa_spec_open', SPEC_TITLE); }
  await go(s, '/sa/lessons'); await shot(s, vp, '27_sa_lessons_list');
  const lo = page.locator('tr').filter({ hasText: LESSON_TITLE }).getByRole('button').first();
  if (await lo.isVisible().catch(() => false)) { await lo.click(); await sleep(2500); await shot(s, vp, '28_sa_lesson_open', LESSON_TITLE); }
  await go(s, '/sa/parents');
  await page.locator('tr').filter({ hasText: STUDENT01_NAME }).getByRole('button').first().click().catch(() => undefined);
  await page.getByTestId('sa-parent-report').first().waitFor({ timeout: 30_000 }).catch(() => undefined);
  await shot(s, vp, '30_sa_parent_report_student01', 'staff view');
  await page.getByTestId('sa-pr-share').scrollIntoViewIfNeeded().catch(() => undefined);
  await page.screenshot({ path: join(OUT, vp, '31_sa_parent_whatsapp_card_student01.png') }).catch(() => undefined);
  await go(s, '/sa/portfolio'); await shot(s, vp, '33_sa_portfolio');
  await go(s, '/sa/time'); await shot(s, vp, '34_sa_time_saved');
  await s.ctx.close();
  if (shareUrl) {
    const p = await contextFor(browser, vp, null, false);
    await p.page.goto(assertSiteUrl(shareUrl), { waitUntil: 'networkidle', timeout: 90_000 }).catch(() => undefined);
    await sleep(2000);
    await shot(p, vp, '31b_sa_parent_public_link_view', 'the parent view at /sa/r/<token>, not signed in');
    await p.ctx.close();
  }
}

mkdirSync(OUT, { recursive: true });
const admin = await login(ADMIN);
if (!admin) throw new Error('admin login failed');
const browser = await chromium.launch();
const shareUrl = process.env.SADEMO_RESHOOT_ONLY ? null : await fill(browser, admin);
if (shareUrl) writeFileSync(join(OUT, 'public_link.txt'), `${shareUrl}\n`); // artifact only, never logged
for (const vp of ['laptop', 'phone']) await reshoot(browser, vp, await login(ADMIN), shareUrl);
await browser.close();
save();
summary('| viewport | screen | chars | writes | refused | note |');
summary('|---|---|---|---|---|---|');
for (const r of results) summary(`| ${r.vp} | ${r.file} | ${r.chars} | ${r.writes.join(' ')} | ${r.refused.join(' ')} | ${r.note} |`);
