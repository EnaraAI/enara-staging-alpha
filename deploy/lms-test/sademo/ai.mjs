// Saudi demo (owner rule, 14 Dec 2026: nothing is generated live in the demo): pre-generate and SAVE the AI content the demo shows,
// through the real UI on lms-test.enara.app ONLY. The model is the lms-test tutor model (DeepSeek on Modal; no Anthropic: the
// Anthropic fallback switch is off in the flags), metered and capped per school. Small spend, owner-approved (cap $3).
//   admin:     AI group plans for released tests (draft, then APPROVE), 2 more typed lesson plans. The Noor import is NOT run
//              (it writes external grades to the grade ledger for real learners).
//   student01: Explanation on 3 results (a read of the stored result), 2 Arabic text-tutor conversations in Maths.
//   tester01:  2 text-tutor conversations in English Unit 9 (one asks in English about the unit, one in Arabic).
// The browser may only call the write endpoints in ALLOW; the live call (/api/avatar/*) is always refused. test.enara.app frozen.
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, devices } from 'playwright';
import { SITE, assertSiteUrl } from '../lib.mjs';

const OUT = process.env.SADEMO_OUT || 'out';
const PW = process.env.SEED_USER_PASSWORD;
if (!PW) throw new Error('SEED_USER_PASSWORD is not set');
const D = 'riyadh.school.enara.app';
const VIEWPORTS = { laptop: { viewport: { width: 1440, height: 900 } }, phone: { ...devices['iPhone 13'], defaultBrowserType: undefined } };
const log = (...a) => console.log(...a);
const summary = (s) => { log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const facts = {};
const save = () => writeFileSync(join(OUT, 'ai-results.json'), JSON.stringify({ facts, results }, null, 1));

const ALLOW = {
  admin: [['POST', /^\/api\/sa\/analysis\/[^/]+\/plans$/], ['PUT', /^\/api\/sa\/plans\/[^/]+$/], ['POST', /^\/api\/sa\/plans\/[^/]+\/approve$/],
    ['POST', /^\/api\/sa\/lessons$/], ['PUT', /^\/api\/sa\/lessons\/[^/]+$/], ['POST', /^\/api\/sa\/lessons\/[^/]+\/save$/],
    ['POST', /^\/api\/sa\/spec\/preview$/], ['POST', /^\/api\/sa\/time\/start$/], ['POST', /^\/api\/sa\/time\/[^/]+\/done$/]],
  student: [['POST', /^\/api\/me\/tutor\/sessions$/], ['POST', /^\/api\/me\/tutor\/sessions\/[^/]+\/messages(\/stream)?$/]],
  read: [['POST', /^\/api\/sa\/spec\/preview$/]],
};

async function login(email) {
  const r = await fetch(assertSiteUrl(`${SITE}/api/auth/login`), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PW }) });
  const j = await r.json().catch(() => ({}));
  return r.ok && j.token ? { token: j.token, user: j.user } : null;
}
const api = (auth, path) => fetch(assertSiteUrl(`${SITE}${path}`), { headers: { Authorization: `Bearer ${auth.token}` } }).then((r) => r.json()).catch(() => null);

async function contextFor(browser, vp, auth, role, mode) {
  const ctx = await browser.newContext({ ...VIEWPORTS[vp], locale: 'ar-SA', timezoneId: 'Asia/Riyadh' });
  await ctx.addInitScript(([token, user, uiRole]) => {
    if (window.top !== window) return;
    try { for (const s of [localStorage, sessionStorage]) { s.setItem('enara_token', token); s.setItem('enara_user', JSON.stringify({ ...user, tourPending: false })); s.setItem('enara_ui_role', uiRole); } } catch { /* blocked */ }
    try { localStorage.setItem('enara.relay', 'off'); } catch { /* blocked */ }
  }, [auth.token, auth.user, role]);
  const s = { ctx, writes: [], refused: [], failed: [] };
  const allow = ALLOW[mode];
  await ctx.route('**/*', async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    if (u.host === 'test.enara.app' || u.host === 'www.test.enara.app' || /whatsapp|wa\.me/.test(u.host)) return route.abort();
    const m = req.method();
    if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return route.continue();
    if (u.host === 'lms-test.enara.app' && !u.pathname.startsWith('/api/avatar') && allow.some(([am, re]) => am === m && re.test(u.pathname))) {
      s.writes.push(`${m} ${u.pathname.replace(/\/(sap_|AS-|TS-|tsess_)?[0-9a-f-]{12,}|\/[A-Za-z0-9_]{20,}/g, '/<id>')}`);
      return route.continue();
    }
    s.refused.push(`${m} ${u.host === 'lms-test.enara.app' ? u.pathname : u.host}`);
    return route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"not allowed in this run"}' });
  });
  s.page = await ctx.newPage();
  s.page.on('response', (r) => { const u = new URL(r.url()); if (u.host === 'lms-test.enara.app' && u.pathname.startsWith('/api/') && r.status() >= 400 && r.status() !== 403) s.failed.push(`${r.status()} ${r.request().method()} ${u.pathname}`); });
  return s;
}
async function shot(s, vp, file, note = '') {
  const { page } = s;
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => undefined);
  for (let i = 0; i < 15; i++) { if (!(await page.getByText(/^(جارٍ التحميل|Loading)/).first().isVisible().catch(() => false))) break; await sleep(1000); }
  await sleep(1000);
  mkdirSync(join(OUT, vp), { recursive: true });
  await page.screenshot({ path: join(OUT, vp, `${file}.png`), fullPage: true }).catch((e) => log(`  screenshot failed ${e.message}`));
  const text = (await page.evaluate(() => document.body.innerText || '').catch(() => '')).replace(/\s+/g, ' ');
  results.push({ vp, file, note, chars: text.length, writes: [...s.writes], refused: [...s.refused], failed: [...s.failed], excerpt: text.slice(0, 700) });
  s.writes.length = 0; s.refused.length = 0; s.failed.length = 0; save();
  log(`  [${vp}] ${file} chars=${text.length} ${note}`);
}
const go = async (s, path) => { await s.page.goto(assertSiteUrl(`${SITE}${path}`), { waitUntil: 'networkidle', timeout: 90_000 }).catch(() => undefined); await sleep(1500); };
async function selectByText(sel, re) {
  const labels = await sel.locator('option').allInnerTexts().catch(() => []);
  const label = labels.find((l) => re.test(l));
  if (!label) return null;
  await sel.selectOption({ label }); return label;
}
async function skipTour(page) { const t = page.getByRole('button', { name: /Skip tour|تخطّ/ }); if (await t.first().isVisible().catch(() => false)) await t.first().dispatchEvent('click').catch(() => undefined); }

// ---------- admin: AI group plans, drafted then approved
async function plansFor(s, testId, classRe, tag) {
  const { page } = s;
  await go(s, `/sa/analysis/${encodeURIComponent(testId)}`);
  await page.getByTestId('sa-report').waitFor({ timeout: 60_000 }).catch(() => undefined);
  if (classRe) { const c = await selectByText(page.getByTestId('sa-report-class'), classRe); facts[`${tag}_class`] = c; await sleep(3000); }
  const out = {};
  for (const kind of ['remedial', 'reinforcement', 'enrichment']) {
    const status = page.getByTestId(`sa-plan-status-${kind}`);
    if ((await status.innerText().catch(() => '')).includes('معتمدة')) { out[kind] = 'already approved'; continue; }
    const draftBtn = page.getByTestId(`sa-plan-draft-${kind}`);
    if (await draftBtn.isVisible().catch(() => false)) {
      const t0 = Date.now();
      await draftBtn.click();
      const ok = await page.getByTestId(`sa-plan-approve-${kind}`).waitFor({ timeout: 150_000 }).then(() => true, () => false);
      out[kind] = ok ? `drafted in ${Math.round((Date.now() - t0) / 1000)} s` : `draft failed: ${await page.getByTestId('sa-ai-notice').innerText().catch(() => (s.failed.join(' ') || 'timeout'))}`;
      if (!ok) continue;
    }
    if (await page.getByTestId(`sa-plan-approve-${kind}`).isVisible().catch(() => false)) {
      await page.getByTestId(`sa-plan-approve-${kind}`).click();
      const ok = await page.waitForFunction((k) => (document.querySelector(`[data-testid="sa-plan-status-${k}"]`)?.textContent || '').includes('معتمدة'), kind, { timeout: 60_000 }).then(() => true, () => false);
      out[kind] = `${out[kind] ?? 'draft existed'}; ${ok ? 'APPROVED' : 'approve failed'}`;
    }
  }
  facts[`${tag}_plans`] = out;
  await shot(s, 'laptop', `w5_plans_${tag}`, JSON.stringify(out));
}

const LESSONS = [
  { subject: /الرياضيات/, pick: /مقارنة/, title: 'مقارنة الأعداد الصحيحة وترتيبها', cls: 'الأول المتوسط (أ)', text: {
    lessonPath: 'الوحدة: الأعداد الصحيحة والمعادلات · الدرس: مقارنة الأعداد الصحيحة وترتيبها', lessonType: 'درس', learningMode: 'حضوري في الفصل، مع واجب غير متزامن على منصة مدرستي', learningItem: 'نشاط صفي وواجب منزلي',
    warmup: 'نعرض درجات حرارة لثلاث مدن سعودية في يوم شتوي ونسأل: أيها أبرد؟', vocabulary: 'العدد الصحيح، العدد السالب، خط الأعداد، أكبر من، أصغر من، الترتيب التصاعدي والتنازلي',
    strategies: 'خط الأعداد الجداري، فكّر – زاوج – شارك، بطاقات الترتيب في مجموعات', resources: 'الكتاب المدرسي، خط أعداد جداري، بطاقات أعداد، السبورة', thinking: 'المقارنة، الاستنتاج، التبرير',
    formative: 'ضع الرمز المناسب (< أو >): −5 □ −2 ، 3 □ −7 ، 0 □ −1', summative: 'رتّب تصاعدياً: 4 ، −6 ، 0 ، −1 ، 2 ، ثم برّر الترتيب على خط الأعداد.', closure: 'كلما اتجهنا يميناً على خط الأعداد كبر العدد.',
    homework: 'تمارين الكتاب صفحة الدرس، وواجب منصة مدرستي.', realLife: 'مقارنة درجات الحرارة، والرصيد البنكي الموجب والسالب.' } },
  { subject: /العلوم/, pick: /المادة|خصائص/, title: 'وصف خصائص المادة', cls: 'الأول المتوسط (أ)', text: {
    lessonPath: 'الوحدة: المادة والخلية · الدرس: وصف خصائص المادة', lessonType: 'درس', learningMode: 'حضوري في المختبر المدرسي', learningItem: 'نشاط عملي',
    warmup: 'نعرض قطعة ثلج وكوب ماء وبالوناً ونسأل: ما الذي يجمع بينها؟', vocabulary: 'المادة، الكتلة، الحجم، الكثافة، الحالة الصلبة، السائلة، الغازية',
    strategies: 'التعلم بالاستقصاء، العمل في مجموعات المختبر، خريطة مفاهيم', resources: 'ميزان، مخبار مدرج، عينات مواد، ورقة عمل المختبر', thinking: 'الملاحظة، التصنيف، المقارنة',
    formative: 'صنّف عينات: حديد، ماء، هواء، خشب حسب حالتها، وقِس كتلة إحداها.', summative: 'ورقة عمل: احسب كثافة جسم كتلته 20 غ وحجمه 10 سم³، وفسّر النتيجة.', closure: 'المادة كل ما له كتلة ويشغل حيزاً، وتوصف بخصائصها الفيزيائية.',
    homework: 'أسئلة مراجعة الدرس في الكتاب.', realLife: 'لماذا يطفو الزيت فوق الماء؟ ولماذا تُصنع السفن من مواد مختلفة؟' } },
];
async function typedLesson(s, L) {
  const { page } = s;
  await go(s, '/sa/lessons');
  const open = page.locator('tr').filter({ hasText: L.title }).getByRole('button').first();
  if (await open.isVisible().catch(() => false)) return 'exists';
  await go(s, '/sa/lessons/new');
  const box = page.getByTestId('sa-lesson-create');
  await box.waitFor({ timeout: 30_000 }).catch(() => undefined);
  await selectByText(box.locator('select').first(), L.subject); await sleep(500);
  const pick = await selectByText(page.getByTestId('sa-lesson-pick'), L.pick);
  await page.getByTestId('sa-lesson-title').fill(L.title);
  await box.locator('label', { hasText: 'الفصل' }).locator('input').fill(L.cls).catch(() => undefined);
  await page.getByTestId('sa-lesson-create-btn').click();
  await page.getByTestId('sa-lesson-editor').waitFor({ timeout: 30_000 }).catch(() => undefined);
  await sleep(1500);
  const areas = page.locator('[data-testid^="sa-lesson-input-"]');
  const n = await areas.count();
  for (let i = 0; i < n; i++) {
    const a = areas.nth(i);
    const key = (await a.getAttribute('data-testid')).replace('sa-lesson-input-', '');
    const cur = (await a.inputValue()).trim();
    if (L.text[key]) await a.fill(L.text[key]); else if (!cur) await a.fill('—');
  }
  if (n) { await page.getByTestId('sa-lesson-save').click(); await page.getByTestId('sa-lesson-msg').waitFor({ timeout: 30_000 }).catch(() => undefined); }
  return `${pick ?? 'no course lesson'}; ${n} fields; ${await page.getByTestId('sa-lesson-msg').innerText().catch(() => '-')}`;
}

// ---------- learners: text tutor
async function waitReply(page, before, maxMs = 120_000) {
  const t0 = Date.now(); let last = -1; let stable = 0;
  while (Date.now() - t0 < maxMs) {
    await sleep(1500);
    const len = (await page.evaluate(() => document.body.innerText.length).catch(() => 0));
    if (len > before + 40 && len === last) { stable++; if (stable >= 3) return Math.round((Date.now() - t0) / 1000); } else stable = 0;
    last = len;
  }
  return null;
}
async function say(page, text) {
  const before = await page.evaluate(() => document.body.innerText.length).catch(() => 0);
  const box = page.getByPlaceholder('Message').first();
  await box.fill(text);
  await box.press('Enter');
  return waitReply(page, before);
}
async function openLesson(s, courseRe, lessonRe, vp) {
  const { page } = s;
  await go(s, '/'); await skipTour(page);
  await page.locator('button[data-tour="courses"]').first().click().catch(() => undefined); await sleep(2500);
  await page.locator('main button').filter({ hasText: courseRe }).first().click().catch(() => undefined); await sleep(3000);
  if (vp === 'phone') { await page.getByRole('button', { name: /Outline/ }).first().click().catch(() => undefined); await sleep(800); }
  const l = page.locator('nav li button:not([disabled])').filter({ hasText: lessonRe }).first();
  if (await l.isVisible().catch(() => false)) await l.click(); else await page.locator('nav li button:not([disabled])').first().click().catch(() => undefined);
  await sleep(3000);
  if (vp === 'phone') { await page.getByRole('button', { name: /^Tutor$/ }).first().click().catch(() => undefined); await sleep(1000); }
}
async function conversations(browser, who, courseRe, lessonRe, convs) {
  const auth = await login(`${who}@${D}`);
  if (!auth) { facts[`${who}_chat`] = 'login failed'; return; }
  const s = await contextFor(browser, 'laptop', auth, 'student', 'student');
  const out = [];
  for (const [i, conv] of convs.entries()) {
    await openLesson(s, courseRe, lessonRe, 'laptop');
    const turns = [];
    for (const t of conv) turns.push(await say(s.page, t));
    out.push(`conversation ${i + 1}: replies in ${turns.map((x) => (x === null ? 'TIMEOUT' : `${x}s`)).join(', ')}`);
    const hasVisual = await s.page.locator('iframe, svg[class*=board], [data-testid*=visual], [class*=smart]').count().catch(() => 0);
    await shot(s, 'laptop', `w6_${who}_chat_${i + 1}`, `${out.at(-1)}; visual elements: ${hasVisual}`);
  }
  facts[`${who}_chat`] = out;
  await s.ctx.close();
}

// ---------- student01: Explanation on 3 results (open, close, reopen: timed)
async function explanations(browser, vp, file) {
  const auth = await login(`student01@${D}`);
  const s = await contextFor(browser, vp, auth, 'student', 'student');
  const { page } = s;
  await go(s, '/'); await skipTour(page);
  await page.locator('button[data-tour="results"]').first().click().catch(() => undefined); await sleep(2500);
  const btns = page.getByRole('button', { name: /^Explanation$/ });
  const n = Math.min(3, await btns.count());
  const times = [];
  for (let i = 0; i < n; i++) {
    for (const pass of [1, 2]) {
      const t0 = Date.now();
      await btns.nth(i).click().catch(() => undefined);
      await page.getByText(/AI Feedback & Explanations|Key Question Explanations/).first().waitFor({ timeout: 30_000 }).catch(() => undefined);
      await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
      times.push(`r${i + 1}.${pass}=${Date.now() - t0}ms`);
      if (pass === 2 || vp === 'phone') await shot(s, vp, `${file}_${i + 1}`, times.at(-1));
      await page.keyboard.press('Escape').catch(() => undefined);
      await page.locator('button[aria-label*="Close" i], button:has-text("Close")').first().click({ timeout: 2000 }).catch(() => undefined);
      await sleep(800);
    }
    if (vp === 'phone') break;
  }
  facts[`explanations_${vp}`] = times;
  await s.ctx.close();
}

// ---------- re-screenshots: tutor history panels and the analysis report
async function historyShots(browser, vp, who, courseRe, lessonRe, file) {
  const auth = await login(`${who}@${D}`);
  const s = await contextFor(browser, vp, auth, 'student', 'read');
  await openLesson(s, courseRe, lessonRe, vp);
  await s.page.getByRole('button', { name: 'Chat history' }).first().click().catch(() => undefined);
  await sleep(2500);
  await shot(s, vp, `${file}_history`);
  const first = s.page.locator('ul li button, [role=list] button').filter({ hasText: /\S/ }).first();
  await first.click().catch(() => undefined); await sleep(3000);
  await shot(s, vp, `${file}_history_open`);
  await s.ctx.close();
}

mkdirSync(OUT, { recursive: true });
const admin = await login(`admin@${D}`);
if (!admin) throw new Error('admin login failed');
const tests = (await api(admin, '/api/sa/analysis'))?.tests ?? [];
const maths = tests.find((t) => /الأعداد الصحيحة/.test(t.title));
const science = tests.find((t) => /المادة والخلية/.test(t.title));
const browser = await chromium.launch();
const STEP = process.env.SADEMO_STEPS || 'all';

if (STEP === 'all' || STEP.includes('admin')) {
  const s = await contextFor(browser, 'laptop', admin, 'admin', 'admin');
  if (maths) { await plansFor(s, maths.id, null, 'maths_all'); await plansFor(s, maths.id, /\(أ\)/, 'maths_7A'); }
  if (science) await plansFor(s, science.id, null, 'science_all');
  facts.lessons = [];
  for (const L of LESSONS) facts.lessons.push(await typedLesson(s, L));
  await s.ctx.close();
  facts.import = 'NOT run: confirm writes external grades to the grade ledger for the matched learners (6 real 7A students)';
}
if (STEP === 'all' || STEP.includes('learners')) {
  await explanations(browser, 'laptop', '08c_student_explanation_student01');
  await conversations(browser, 'student01', /الرياضيات/, /الأعداد الصحيحة/, [
    ['اشرح لي باختصار: كيف أعرف أي العددين أكبر، −7 أم −3؟', 'أعطني مثالاً واحداً وتمريناً قصيراً لأحله.'],
    ['ارسم لي خط الأعداد وضع عليه العددين −3 و 2، من فضلك.', 'أيهما أكبر ولماذا؟'],
  ]);
  await conversations(browser, 'tester01', /English/, /Unit 9/, [
    ['What is Unit 9 about? Tell me three new words from this unit with one example sentence each.', 'Can you ask me one short question about Unit 9?'],
    ['ما معنى كلمة job؟ وكيف أستخدمها في جملة عن عمل أبي؟'],
  ]);
}
// Re-screenshots, both viewports (read only).
for (const vp of ['laptop', 'phone']) {
  const s = await contextFor(browser, vp, await login(`admin@${D}`), 'admin', 'read');
  if (maths) { await go(s, `/sa/analysis/${encodeURIComponent(maths.id)}`); await shot(s, vp, '24_sa_analysis_report_maths', 'all classes'); }
  if (science) { await go(s, `/sa/analysis/${encodeURIComponent(science.id)}`); await shot(s, vp, '24b_sa_analysis_report_science', 'all classes'); }
  await go(s, '/sa/lessons'); await shot(s, vp, '27_sa_lessons_list');
  await go(s, '/sa/time'); await shot(s, vp, '34_sa_time_saved');
  await s.ctx.close();
  if (vp === 'phone') await explanations(browser, 'phone', '08c_student_explanation_student01');
  await historyShots(browser, vp, 'student01', /الرياضيات/, /الأعداد الصحيحة/, '04c_student_tutor_student01');
  await historyShots(browser, vp, 'tester01', /English/, /Unit 9/, '04c_student_tutor_tester01');
  // student01's home: errors to work on after the approved plans.
  const st = await contextFor(browser, vp, await login(`student01@${D}`), 'student', 'read');
  await go(st, '/'); await skipTour(st.page); await shot(st, vp, '01b_student_home_student01_after_plans');
  await st.page.locator('button[data-tour="study-plan"]').first().click().catch(() => undefined); await sleep(2500);
  await shot(st, vp, '10b_student_studyplan_student01_after_plans');
  await st.ctx.close();
}
await browser.close();
save();
summary(`FACTS: ${JSON.stringify(facts)}`);
summary('| viewport | screen | chars | writes | refused | failed | note |');
summary('|---|---|---|---|---|---|---|');
for (const r of results) summary(`| ${r.vp} | ${r.file} | ${r.chars} | ${r.writes.join(' ')} | ${r.refused.join(' ')} | ${r.failed.join(' ')} | ${r.note} |`);
