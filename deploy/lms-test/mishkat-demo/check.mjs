// ONE live check after the grading fix (owner, 15 Dec 2026; PR claude/lms-mishkat-grading-ready): v3b runs on lms-test's own model (no
// Anthropic key), and a submit that finds Mishkat cold waits for it in the background. lms-test.enara.app only.
// A SEPARATE check assessment and assignment (neutral title, 2 short science items) for tester01 in the trial class 7T: the owner's exam
// (asg-e8b56614…, ASM789855) is never opened or touched, and its assessment is a different one, so nothing here can block it.
// tester01 starts (that wakes Mishkat), saves a draft and submits AT ONCE, so grading finds Mishkat still loading and has to wait.
// Then: her result page is read every 10 s (no teacher action) until it leaves "being marked"; the teacher's view shows who scored
// what. The check assignment is archived at the end. No Mishkat call from here (no /health, no /grade). Nothing secret is printed.
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { SITE, assertSiteUrl } from '../lib.mjs';

const OUT = process.env.MK_OUT || 'out';
mkdirSync(OUT, { recursive: true });
const PW = process.env.SEED_USER_PASSWORD;
if (!PW) throw new Error('SEED_USER_PASSWORD is not set');
const D = 'riyadh.school.enara.app';
const TEACHER = `reem.alharbi@${D}`; const LEARNER = `tester01@${D}`;
const LEARNER_ID = 'STU-SA-T01'; const CLASS = 'CLS-SA-7T-ENG'; const CURRICULUM = 'CUR-SA-ENG7S2';
const OWNER_ASSIGNMENT = 'asg-e8b56614-1870-4550-a84b-0d4186a8da0a';
const TITLE = 'Practice check · تدريب قصير';
const WANT_SHA = process.env.MK_SHA || '';
const results = { site: SITE, at: new Date().toISOString(), checks: [], errors: [], timeline: [] };
const summary = (s) => { console.log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n`); };
const check = (name, ok, detail = '') => { results.checks.push({ name, ok: !!ok, detail }); summary(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const save = () => writeFileSync(join(OUT, 'check.json'), JSON.stringify(results, null, 2));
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
  sessions.set(email, j.token);
  return j.token;
}
async function api(email, method, path, body) {
  const token = await login(email);
  const r = await site(path, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
}

// Two short science items from the same Oman exam (EXAM_AR.md q1, q4); each content point is a 0-1 criterion.
const Q = [
  {
    id: 'q1', kind: 'short_answer',
    text: 'يُعدّ الطاعون من الأوبئة التي انتشرت عام 1900م. ما مسبّب هذا المرض؟ واذكر ثلاثًا من الظروف التي ساعدت على انتشاره.',
    points: [
      'مسبّب الطاعون بكتيريا.',
      'يذكر ظرفًا صحيحًا ساعد على انتشاره، مثل: الازدحام السكاني، عدم وجود النظافة، قلة الماء النظيف، عدم التخلص من النفايات أو مياه المجاري، وجود الفئران بأعداد كبيرة، التلوث، عدم توفر التحصينات، السفر والانتقال.',
      'يذكر ظرفًا ثانيًا صحيحًا مختلفًا عن الأول من الظروف نفسها.',
      'يذكر ظرفًا ثالثًا صحيحًا مختلفًا عن الظرفين السابقين من الظروف نفسها.',
    ],
    model: 'مسبّب الطاعون بكتيريا. ومن الظروف التي ساعدت على انتشاره (يُكتفى بثلاثة): الازدحام السكاني، وعدم وجود النظافة، وقلة الماء النظيف، وعدم التخلص من النفايات أو إزالة مياه المجاري، ووجود الفئران بأعداد كبيرة، والتلوث، وعدم توفر التحصينات، والسفر والانتقال.',
    answer: 'مسبّب مرض الطاعون نوع من البكتيريا. ومن الظروف التي ساعدت على انتشاره: الازدحام السكاني الشديد، وقلة النظافة وعدم توفر الماء النظيف، ووجود الفئران بأعداد كبيرة تنقل العدوى.',
  },
  {
    id: 'q2', kind: 'short_answer',
    text: 'أ) علّل: يضغط سائق السيارة على الفرامل لفترات زمنية متتالية حتى تتوقف السيارة.\nب) اذكر اثنين من العوامل التي تؤثر في زمن رد الفعل عند السائق.',
    points: [
      'التعليل: لزيادة زمن تأثير القوة فتكون القوة أصغر (أو: حتى لا يكون التغير في السرعة مفاجئًا فيندفع الراكب إلى الأمام، أو: لتقليل اصطدام السائق بهيكل السيارة، أو: لتقليل القصور الذاتي).',
      'عامل صحيح يؤثر في زمن رد الفعل، مثل: التعب وإرهاق السائق، عدم التقيد بأنظمة المرور، تعاطي المخدرات، ضعف البصر، عدم النوم لفترة كافية، عدم صيانة المركبة، الظروف المناخية.',
      'عامل ثانٍ صحيح مختلف عن الأول من العوامل نفسها.',
    ],
    model: 'أ) لزيادة زمن تأثير القوة فتكون القوة أصغر، أو حتى لا يكون التغير في السرعة مفاجئًا فيندفع الراكب إلى الأمام، أو لتقليل اصطدام السائق بهيكل السيارة، أو لتقليل القصور الذاتي. ب) يُكتفى بعاملين: التعب وإرهاق السائق، عدم التقيد بأنظمة المرور، تعاطي المخدرات، ضعف البصر، عدم النوم لفترة كافية، عدم صيانة المركبة، الظروف المناخية.',
    answer: 'أ) يضغط السائق على الفرامل على فترات متتالية لزيادة زمن تأثير القوة فتصبح القوة المؤثرة أصغر، فلا تتغير السرعة فجأة ولا يندفع الركاب إلى الأمام بسبب القصور الذاتي. ب) من العوامل التي تؤثر في زمن رد الفعل: التعب وإرهاق السائق، وعدم النوم لفترة كافية.',
  },
];

async function main() {
  // 0. The server serves the fix.
  const dep = await site('/__enara/deploy.json');
  const dj = await dep.json().catch(() => null);
  const served = JSON.stringify(dj ?? {});
  results.deploy = { status: dep.status, sha: dj?.sha ?? dj?.commit ?? null };
  check('lms-test serves the grading fix', dep.status === 200 && (!WANT_SHA || served.includes(WANT_SHA)), `${String(results.deploy.sha ?? '').slice(0, 9)}`);
  if (WANT_SHA && !served.includes(WANT_SHA)) return;

  // 1. The check assessment and assignment (teacher of 7T), separate from the owner's.
  const created = await api(TEACHER, 'POST', '/api/assessments', {
    title: TITLE, subject: 'العلوم', curriculumId: CURRICULUM, assessmentKind: 'quiz', difficulty: 'Medium', duration: 20, status: 'active', lifecycle: 'published',
    maxAttempts: 1, answerReveal: 'after-submit', language: 'ar', instructions: 'أجب عن السؤالين بإيجاز.',
    questions: Q.map((q) => ({ id: q.id, type: 'engine', text: q.text, engine: { type: q.kind, domain: 'science', language: 'ar', answer_key: { content_points: q.points, model_answer: q.model } } })),
  });
  const assessment = created.body?.assessment ?? created.body;
  results.assessmentId = assessment?.id;
  check('check assessment created (separate from the owner\'s ASM789855)', created.status < 300 && !!assessment?.id && assessment.id !== 'ASM789855', `status ${created.status}`);
  if (!assessment?.id) return;
  await api(TEACHER, 'POST', `/api/assessments/${assessment.id}/publish`, {});
  const due = new Date(Date.now() + 86_400_000).toISOString();
  const a = await api(TEACHER, 'POST', '/api/assignments', { classId: CLASS, studentIds: [LEARNER_ID], assessmentId: assessment.id, title: TITLE, dueAt: due, timeZone: 'Asia/Riyadh', maxAttempts: 1, releasePolicy: 'auto', tutorPolicy: 'blocked' });
  const A = a.body?.assignment ?? a.body;
  results.assignmentId = A?.id;
  check('check assignment for tester01 (7T)', a.status < 300 && !!A?.id, `status ${a.status}`);
  if (!A?.id) return;
  save();

  try {
    // 2. Start (wakes Mishkat), save a draft, submit at once.
    const started = await api(LEARNER, 'POST', `/api/me/assignments/${A.id}/attempts`, {});
    const attemptId = started.body?.attempt?.id;
    results.attemptId = attemptId;
    check('tester01 starts the check', started.status === 201 && !!attemptId, `status ${started.status}`);
    if (!attemptId) return;
    const answers = Object.fromEntries(Q.map((q) => [q.id, q.answer]));
    const draft = await api(LEARNER, 'PUT', `/api/me/assignments/${A.id}/attempts/${attemptId}/draft`, { answers });
    check('draft saved', draft.status === 200, `status ${draft.status}`);
    const submitAt = Date.now();
    const sub = await api(LEARNER, 'POST', `/api/me/assignments/${A.id}/attempts/${attemptId}/submit`, { answers });
    results.submitAt = new Date(submitAt).toISOString();
    check('submitted (seconds after Start: Mishkat is still waking)', sub.status < 300, `status ${sub.status}`);

    // 3. Her result page, read every 10 s for up to 8 minutes; no teacher action.
    let last = '';
    let view = null;
    while (Date.now() - submitAt < 8 * 60_000) {
      const r = await api(LEARNER, 'GET', `/api/me/assignments/${A.id}`);
      const t = (r.body?.attempts ?? []).find((x) => x.attemptId === attemptId) ?? null;
      const state = t ? (t.released ? 'released' : t.processing) : `none(${r.status})`;
      if (state !== last) { results.timeline.push({ sec: Math.round((Date.now() - submitAt) / 1000), state }); summary(`+${Math.round((Date.now() - submitAt) / 1000)} s: ${state}`); last = state; }
      view = t;
      if (t && (t.released || t.processing !== 'grading')) break;
      await sleep(10_000);
    }
    const doneSec = results.timeline.at(-1)?.sec ?? null;
    results.studentView = view ? { released: view.released, processing: view.processing ?? null, score: view.score ?? null, totalPoints: view.totalPoints ?? null, maxPoints: view.maxPoints ?? null } : null;
    check('her page showed "being marked", then the result came by itself', results.timeline[0]?.state === 'grading' && !!view && (view.released || view.processing === 'with_teacher'), `${results.timeline.map((x) => `${x.sec}s ${x.state}`).join(' -> ')}`);

    // 4. The teacher's view: who scored what.
    const rev = await api(TEACHER, 'GET', `/api/grading/attempts/${attemptId}`);
    const at = rev.body?.attempt ?? {};
    results.attempt = { gradingStatus: at.gradingStatus, totalPoints: at.totalPoints, maxPoints: at.maxPoints, gradingRuns: at.gradingRuns, history: (at.history ?? []).map((h) => ({ at: h.at, action: h.action, questionId: h.questionId, to: h.to, reason: h.reason })) };
    results.items = (rev.body?.items ?? []).map((i) => ({
      q: i.question?.id, points: i.answer?.points, max: i.answer?.maxPoints, grader: i.answer?.grader, engine: i.answer?.engine, mishkat: i.answer?.mishkat, flagged: i.answer?.flagged, flagReasons: i.answer?.flagReasons, confidence: i.answer?.confidence,
      criteria: (i.answer?.criteria ?? []).map((c) => ({ code: c.code, points: c.points, max: c.max, scoredBy: c.scoredBy, modelPoints: c.modelPoints })),
      evaluations: (i.evaluations ?? []).map((e) => ({ points: e.points, status: e.status, modelName: e.modelName })),
    }));
    for (const i of results.items) summary(`${i.q}: ${i.points}/${i.max} grader=${i.grader} engine=${i.engine ?? '-'} mishkat=${i.mishkat?.status ?? '-'}${i.mishkat?.reason ? `(${i.mishkat.reason})` : ''} ${i.mishkat?.ms ?? ''}ms flags=${(i.flagReasons ?? []).join(',') || 'none'} scoredByMishkat=${i.criteria.filter((c) => c.scoredBy === 'mishkat').length}/${i.criteria.length} evaluations=${i.evaluations.length}`);
    check('Mishkat scored criteria on both answers ("scored by Mishkat")', results.items.length === 2 && results.items.every((i) => i.mishkat?.status === 'used' && !!i.engine && i.criteria.some((c) => c.scoredBy === 'mishkat')));
    check('v3b was called (our own model, no Anthropic key)', results.items.length === 2 && results.items.every((i) => String(i.grader ?? '').startsWith('model:') && i.evaluations.length > 0), results.items.map((i) => `${i.grader}; ${[...new Set(i.evaluations.map((e) => e.modelName))].join(',')}`).join(' | '));
    check('the wait covered the cold start (Mishkat answered in normal time once up)', results.items.every((i) => (i.mishkat?.ms ?? 99_999) < 10_000), results.items.map((i) => `${i.mishkat?.ms ?? '-'}ms`).join(', ') + `; result after ${doneSec ?? '-'} s`);
  } finally {
    // 5. Archive the check; no open attempt left behind.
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
