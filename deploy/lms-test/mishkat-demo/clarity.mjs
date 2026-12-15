// ONE live check after the grading review clean-up (owner, 15 Dec 2026; PR #386, claude/lms-grading-review-clarity). lms-test.enara.app only.
// A SEPARATE check assessment and assignment (neutral title "Practice check · …", ONE short Arabic science item, so one Mishkat call) for
// tester01 in the trial class 7T. The owner's exam (asg-e8b56614…) and his attempts are never opened or touched; the check is archived at
// the end and leaves no open attempt. Mishkat and v3b grade it on the server (no Anthropic call from here, no Mishkat call from here).
// Then, at phone width in Arabic: the teacher's view (title, "الدرجة: X من Y", "السبب: …" in Arabic, no jargon, no sideways scroll) and
// tester01's result (no grader's name, no sideways scroll). Screenshots go to the artifact. Nothing secret is printed.
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { SITE, assertSiteUrl } from '../lib.mjs';

const OUT = process.env.MK_OUT || 'out';
mkdirSync(join(OUT, 'shots'), { recursive: true });
const PW = process.env.SEED_USER_PASSWORD;
if (!PW) throw new Error('SEED_USER_PASSWORD is not set');
const D = 'riyadh.school.enara.app';
const TEACHER = `reem.alharbi@${D}`; const LEARNER = `tester01@${D}`;
const LEARNER_ID = 'STU-SA-T01'; const CLASS = 'CLS-SA-7T-ENG'; const CURRICULUM = 'CUR-SA-ENG7S2';
const OWNER_ASSIGNMENT = 'asg-e8b56614-1870-4550-a84b-0d4186a8da0a';
const TITLE = 'Practice check · سؤال قصير';
const WANT_SHA = process.env.MK_SHA || '';
const PHONE = { width: 390, height: 844 };
const JARGON = /v3b|Mishkat:|not shown|final score by|scored by|\b0 \(0\)|mishkat@|mishkat_|allam/i;
const ARABIC = /[؀-ۿ]/;
const results = { site: SITE, at: new Date().toISOString(), checks: [], errors: [], timeline: [] };
const summary = (s) => { console.log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n`); };
const check = (name, ok, detail = '') => { results.checks.push({ name, ok: !!ok, detail }); summary(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const save = () => writeFileSync(join(OUT, 'clarity.json'), JSON.stringify(results, null, 2));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const site = (path, init = {}) => {
  const url = assertSiteUrl(`${SITE}${path}`);
  if (path.includes(OWNER_ASSIGNMENT)) throw new Error('the owner\'s exam is never opened by this check');
  return fetch(url, { redirect: 'manual', ...init, signal: AbortSignal.timeout(60_000) });
};
const sessions = new Map();
async function login(email) {
  if (sessions.has(email)) return sessions.get(email);
  const r = await site('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PW }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.token) throw new Error(`login ${email.split('@')[0]}: ${r.status}`);
  const s = { token: j.token, user: { ...(j.user ?? {}), tourPending: false } };
  sessions.set(email, s);
  return s;
}
async function api(email, method, path, body) {
  const { token } = await login(email);
  const r = await site(path, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
}
async function phonePage(browser, email, role) {
  const s = await login(email);
  const context = await browser.newContext({ viewport: PHONE, deviceScaleFactor: 2, locale: 'ar-SA', isMobile: true, hasTouch: true });
  await context.addInitScript(([t, u, r]) => {
    localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', r);
    localStorage.setItem('enara_sa_demo_tour_v1', '{"hidden":true}'); localStorage.setItem('enara_grading_lang', 'ar');
  }, [s.token, JSON.stringify(s.user), role]);
  return context.newPage();
}
const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

// One short item from the same Oman exam (EXAM_AR.md q1); each content point is a 0-1 criterion.
const Q = {
  id: 'q1', kind: 'short_answer',
  text: 'يُعدّ الطاعون من الأوبئة التي انتشرت عام 1900م. ما مسبّب هذا المرض؟ واذكر ثلاثًا من الظروف التي ساعدت على انتشاره.',
  points: [
    'مسبّب الطاعون بكتيريا.',
    'يذكر ظرفًا صحيحًا ساعد على انتشاره، مثل: الازدحام السكاني، عدم وجود النظافة، قلة الماء النظيف، عدم التخلص من النفايات أو مياه المجاري، وجود الفئران بأعداد كبيرة، التلوث، عدم توفر التحصينات، السفر والانتقال.',
    'يذكر ظرفًا ثانيًا صحيحًا مختلفًا عن الأول من الظروف نفسها.',
    'يذكر ظرفًا ثالثًا صحيحًا مختلفًا عن الظرفين السابقين من الظروف نفسها.',
  ],
  model: 'مسبّب الطاعون بكتيريا. ومن الظروف التي ساعدت على انتشاره (يُكتفى بثلاثة): الازدحام السكاني، وعدم وجود النظافة، وقلة الماء النظيف، وعدم التخلص من النفايات أو إزالة مياه المجاري، ووجود الفئران بأعداد كبيرة، والتلوث، وعدم توفر التحصينات، والسفر والانتقال.',
  // Two conditions only, so at least one criterion is not met and the reasons say why.
  answer: 'مسبّب مرض الطاعون نوع من البكتيريا. ومن الظروف التي ساعدت على انتشاره: الازدحام السكاني الشديد، ووجود الفئران بأعداد كبيرة تنقل العدوى.',
};

async function main() {
  // 0. The server serves the clean-up.
  const dep = await site('/__enara/deploy.json');
  const dj = await dep.json().catch(() => null);
  const served = JSON.stringify(dj ?? {});
  results.deploy = { status: dep.status, sha: dj?.sha ?? dj?.commit ?? null };
  check('lms-test serves the grading review clean-up', dep.status === 200 && (!WANT_SHA || served.includes(WANT_SHA)), `${String(results.deploy.sha ?? '').slice(0, 9)}`);
  if (WANT_SHA && !served.includes(WANT_SHA)) return;

  // 1. The check assessment and assignment (teacher of 7T), separate from the owner's.
  const created = await api(TEACHER, 'POST', '/api/assessments', {
    title: TITLE, subject: 'العلوم', curriculumId: CURRICULUM, assessmentKind: 'quiz', difficulty: 'Medium', duration: 15, status: 'active', lifecycle: 'published',
    maxAttempts: 1, answerReveal: 'after-submit', language: 'ar', instructions: 'أجب بإيجاز.',
    questions: [{ id: Q.id, type: 'engine', text: Q.text, engine: { type: Q.kind, domain: 'science', language: 'ar', answer_key: { content_points: Q.points, model_answer: Q.model } } }],
  });
  const assessment = created.body?.assessment ?? created.body;
  results.assessmentId = assessment?.id;
  check('check assessment created (one item)', created.status < 300 && !!assessment?.id, `status ${created.status}`);
  if (!assessment?.id) return;
  await api(TEACHER, 'POST', `/api/assessments/${assessment.id}/publish`, {});
  const a = await api(TEACHER, 'POST', '/api/assignments', { classId: CLASS, studentIds: [LEARNER_ID], assessmentId: assessment.id, title: TITLE, dueAt: new Date(Date.now() + 86_400_000).toISOString(), timeZone: 'Asia/Riyadh', maxAttempts: 1, releasePolicy: 'auto', tutorPolicy: 'blocked' });
  const A = a.body?.assignment ?? a.body;
  results.assignmentId = A?.id;
  check('check assignment for tester01 (7T)', a.status < 300 && !!A?.id, `status ${a.status}`);
  if (!A?.id) return;
  save();

  const me = await api(LEARNER, 'GET', '/api/me');
  const langBefore = me.body?.uiLanguage === 'ar' ? 'ar' : 'en';
  results.langBefore = langBefore;
  const browser = await chromium.launch();
  try {
    await api(LEARNER, 'PUT', '/api/me/ui-language', { language: 'ar' });
    // 2. Start (wakes Mishkat), draft, submit.
    const started = await api(LEARNER, 'POST', `/api/me/assignments/${A.id}/attempts`, {});
    const attemptId = started.body?.attempt?.id;
    results.attemptId = attemptId;
    check('tester01 starts the check', started.status === 201 && !!attemptId, `status ${started.status}`);
    if (!attemptId) return;
    const answers = { [Q.id]: Q.answer };
    await api(LEARNER, 'PUT', `/api/me/assignments/${A.id}/attempts/${attemptId}/draft`, { answers });
    const submitAt = Date.now();
    const sub = await api(LEARNER, 'POST', `/api/me/assignments/${A.id}/attempts/${attemptId}/submit`, { answers });
    check('submitted', sub.status < 300, `status ${sub.status}`);

    // 3. Wait for the grade (no teacher action), up to 8 minutes.
    let last = ''; let view = null;
    while (Date.now() - submitAt < 8 * 60_000) {
      const r = await api(LEARNER, 'GET', `/api/me/assignments/${A.id}`);
      const t = (r.body?.attempts ?? []).find((x) => x.attemptId === attemptId) ?? null;
      const state = t ? (t.released ? 'released' : t.processing) : `none(${r.status})`;
      if (state !== last) { results.timeline.push({ sec: Math.round((Date.now() - submitAt) / 1000), state }); summary(`+${Math.round((Date.now() - submitAt) / 1000)} s: ${state}`); last = state; }
      view = t;
      if (t && (t.released || t.processing !== 'grading')) break;
      await sleep(10_000);
    }
    check('graded', !!view && (view.released || view.processing === 'with_teacher'), results.timeline.map((x) => `${x.sec}s ${x.state}`).join(' -> '));

    // 4. What the graders wrote (API): Mishkat's reasons and v3b's rationales in Arabic.
    const rev = await api(TEACHER, 'GET', `/api/grading/attempts/${attemptId}`);
    const item = rev.body?.items?.[0] ?? {};
    const crit = item.answer?.criteria ?? [];
    const rationales = (item.aiProposal?.criteria ?? []).map((c) => c.rationale ?? '');
    results.grade = {
      status: rev.body?.attempt?.gradingStatus, points: item.answer?.points, max: item.answer?.maxPoints, grader: item.answer?.grader, mishkat: item.answer?.mishkat?.status ?? null, flagReasons: item.answer?.flagReasons,
      criteria: crit.map((c) => ({ code: c.code, points: c.points, max: c.max, scoredBy: c.scoredBy, modelPoints: c.modelPoints, reason: c.reason })),
      proposal: (item.aiProposal?.criteria ?? []).map((c) => ({ criterionId: c.criterionId, points: c.points, rationale: c.rationale })),
      promptVersion: item.aiProposal?.promptVersion ?? item.evaluations?.[0]?.promptVersion ?? null, model: item.evaluations?.[0]?.modelName ?? null,
    };
    check('Mishkat scored criteria', crit.some((c) => c.scoredBy === 'mishkat'), `${crit.filter((c) => c.scoredBy === 'mishkat').length}/${crit.length}`);
    check('v3b\'s rationales are in Arabic (the exam\'s language)', rationales.length > 0 && rationales.every((r) => (r.match(/[\u0600-\u06FF]/g) ?? []).length > 3 * (r.match(/[A-Za-z]/g) ?? []).length), rationales.map((r) => r.slice(0, 60)).join(' | '));

    // If the result waits for the teacher, she approves the same levels and releases (this check's attempt only).
    if (rev.body?.attempt?.gradingStatus !== 'released') {
      const criterionScores = (item.answer?.criterionScores ?? []).map(({ criterionId, levelId }) => ({ criterionId, levelId }));
      const put = await api(TEACHER, 'PUT', `/api/grading/attempts/${attemptId}/answers/${Q.id}`, { criterionScores });
      await api(TEACHER, 'POST', `/api/grading/attempts/${attemptId}/finalize`, {});
      const again = await api(TEACHER, 'GET', `/api/grading/attempts/${attemptId}`);
      if (again.body?.attempt?.gradingStatus !== 'released') await api(TEACHER, 'POST', `/api/grading/attempts/${attemptId}/release`, {});
      results.teacherApproved = put.status;
    }

    // 5. The teacher's view at phone width, in Arabic.
    const tp = await phonePage(browser, TEACHER, 'admin');
    await tp.goto(`${SITE}/`);
    await tp.getByRole('button', { name: 'Menu' }).click({ timeout: 60_000 });
    await tp.getByRole('button', { name: 'Grading', exact: true }).first().click();
    const open = tp.locator(`button[data-open="${attemptId}"]`).first();
    if (!(await open.waitFor({ timeout: 20_000 }).then(() => true, () => false))) {
      const sel = tp.locator('select[aria-label="اعرض"]');
      if (await sel.count()) await sel.selectOption('released'); else await tp.getByRole('button', { name: /أُعلنت/ }).first().click();
    }
    await open.click({ timeout: 30_000 });
    const viewEl = tp.getByTestId('submission-review');
    await viewEl.waitFor({ timeout: 30_000 });
    await tp.getByTestId('criterion-row').first().waitFor({ timeout: 30_000 });
    check('teacher page is Arabic, right to left', (await viewEl.getAttribute('dir')) === 'rtl' && (await viewEl.getAttribute('lang')) === 'ar');
    const scores = await tp.getByTestId('criterion-score').allInnerTexts();
    check('each criterion shows "الدرجة: X من Y"', scores.length === crit.length && scores.every((s) => /^الدرجة: \d+ من \d+$/.test(s.trim())), scores.join(' | '));
    const reasons = await tp.locator('[data-testid="criterion-reason"] bdi').allInnerTexts();
    results.shownReasons = reasons;
    check('each shown reason is Arabic, after the label "السبب:"', reasons.length > 0 && reasons.every((r) => ARABIC.test(r)) && (await tp.locator('[data-testid="criterion-reason"] > span').allInnerTexts()).every((l) => l.trim() === 'السبب:'), `${reasons.length} reasons`);
    const tech = tp.getByTestId('criterion-technical');
    results.technicalDetails = await tech.count();
    for (let i = 0; i < results.technicalDetails; i++) await tech.nth(i).locator('summary').click();
    const teacherText = await tp.evaluate(() => document.body.innerText);
    check('no jargon on the teacher page', !JARGON.test(teacherText), (teacherText.match(JARGON) ?? [''])[0]);
    check('no sideways scroll (teacher, phone)', (await sideways(tp)) <= 1);
    await tp.screenshot({ path: join(OUT, 'shots', 'clarity-01-teacher-phone-ar.png'), fullPage: false });
    await viewEl.screenshot({ path: join(OUT, 'shots', 'clarity-01b-teacher-phone-ar-full.png') });
    await tp.context().close();

    // 6. tester01's result at phone width, in Arabic.
    const sp = await phonePage(browser, LEARNER, 'student');
    await sp.goto(`${SITE}/?exam=${A.id}`);
    await sp.getByText(/من \d+ درجة/).first().waitFor({ timeout: 60_000 });
    const studentText = await sp.evaluate(() => document.body.innerText);
    check('learner sees the score in Arabic', /\d+ من \d+ درجة/.test(studentText));
    check('learner sees no grader\'s name and no waiting line', !/mishkat|مشكاة|v3b|not shown|بانتظار معلمك|Waiting for your teacher/i.test(studentText));
    check('no sideways scroll (learner, phone)', (await sideways(sp)) <= 1);
    await sp.screenshot({ path: join(OUT, 'shots', 'clarity-02-student-phone-ar.png'), fullPage: false });
    await sp.screenshot({ path: join(OUT, 'shots', 'clarity-02b-student-phone-ar-full.png'), fullPage: true });
    await sp.context().close();
  } catch (e) {
    results.errors.push(String(e?.message ?? e).slice(0, 500));
    check('check ran to the end', false, String(e?.message ?? e).slice(0, 200));
  } finally {
    await browser.close();
    const back = await api(LEARNER, 'PUT', '/api/me/ui-language', { language: langBefore });
    check(`tester01's screen language back to ${langBefore}`, back.status === 200);
    const arch = await api(TEACHER, 'POST', `/api/assignments/${A.id}/archive`, {});
    check('check assignment archived', arch.status < 300, `status ${arch.status}`);
    const mine = await api(LEARNER, 'GET', `/api/me/assignments/${A.id}`);
    check('no open attempt left on the check', !mine.body?.openAttemptId, `status ${mine.status}`);
  }
}

try {
  await main();
} catch (e) {
  results.errors.push(String(e?.message ?? e).slice(0, 500));
  summary(`ERROR ${String(e?.message ?? e).slice(0, 300)}`);
} finally {
  save();
  summary(`check assessment ${results.assessmentId ?? '-'} · assignment ${results.assignmentId ?? '-'} · attempt ${results.attemptId ?? '-'}`);
  if (results.checks.some((c) => !c.ok) || results.errors.length) process.exitCode = 1;
}
