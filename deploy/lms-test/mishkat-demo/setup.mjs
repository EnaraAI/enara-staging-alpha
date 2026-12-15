// Mishkat live demo (owner, 15 Dec 2026): a real Arabic exam with essay questions and the ministry's model answers (Oman, General
// Diploma, Science and Environment, 2014/2015, first round; the official "نموذج الإجابة"), set up on lms-test.enara.app ONLY as an
// assessment in SA-RIYADH-DEMO, owned by the trial class 7T's teacher and assigned to tester01 (STU-SA-T01), so the owner can take it
// and watch Mishkat grade. Normal exam (no lock, no shuffle). NOTHING is submitted here: the owner submits first.
// The look check opens a twin assignment of the same assessment (archived after), so the owner's assignment has no attempt.
// Opening an exam with written items wakes Mishkat (POST /warm): one wake, then ONE GET /health to time the cold start. No grading call.
// Seed accounts sign in with the GitHub secret SEED_USER_PASSWORD. Nothing secret is printed. test.enara.app is frozen: never called.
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
const TITLE = 'اختبار تجريبي — أسئلة مقالية';
// The Mishkat7B address is public (deploy/lms-test.flags.json); /health needs no key. Only this host is called outside the site.
const MISHKAT_HEALTH = 'https://mohamedsaberelkholy--mishkat-allam-mishkat-web.us-east.modal.run/health';
const results = { site: SITE, at: new Date().toISOString(), checks: [], errors: [] };
const summary = (s) => { console.log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n`); };
const check = (name, ok, detail = '') => { results.checks.push({ name, ok: !!ok, detail }); summary(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const save = () => writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2));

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

// The five questions (EXAM_AR.md): the ministry's wording; a figure's fact is written into the stem where the original had a graph.
// Science items: each content point is a 0-1 criterion (the model answer's points, as the ministry's marks), then the engine's fixed
// science criteria (reasoning 0-2, scientific terms 0-1). model_answer is the ministry's answer in full (the teacher's reference).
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
  },
  {
    id: 'q2', kind: 'essay',
    text: 'قارن بين المناعة المكتسبة الإيجابية الصناعية والمناعة المكتسبة السلبية الصناعية من حيث التعريف ومدة التأثير.',
    points: [
      'المناعة المكتسبة الإيجابية الصناعية: حقن الشخص بمسبّب المرض بعد قتله أو إضعافه، فيُنتج جسمه أجسامًا مضادة.',
      'المناعة المكتسبة السلبية الصناعية: حقن الشخص بأجسام مضادة جاهزة (تُستخلص من دم حيوان حُقن بكميات من سم الأفاعي أو بالمسبّب).',
      'مدة التأثير: الإيجابية الصناعية فترة طويلة (سنوات)، والسلبية الصناعية فترة قصيرة (أقل من سنة).',
    ],
    model: 'المناعة المكتسبة الإيجابية الصناعية: حقن الشخص بمسبّب الأمراض بعد قتله أو إضعافه، ويؤدي ذلك إلى إنتاج أجسام مضادة، ومدة تأثيرها طويلة (سنوات). المناعة المكتسبة السلبية الصناعية: حقن الحيوانات بكميات من سم الأفاعي فتنتج أجسامًا مضادة في دم الحيوان، ثم تُستخلص هذه الأجسام لتوفير التطعيمات للناس، أو حقن الشخص بأجسام مضادة جاهزة، ومدة تأثيرها قصيرة (أقل من سنة).',
  },
  {
    id: 'q3', kind: 'essay',
    text: 'طفل عمره عامان لم يتلقَّ تطعيمًا ضد الحصبة، فأُصيب بالمرض، وتأخّر ظهور الأجسام المضادة في دمه أسبوعين بعد تعرّضه للعدوى.\nأ) فسّر سبب تأخّر الاستجابة المناعية مدة أسبوعين.\nب) إذا تعرّض هذا الطفل للمسبّب المرضي نفسه عند الأسبوع الثامن، هل سيُصاب بالمرض؟ علّل إجابتك.',
    points: [
      'سبب التأخر: الأنتيجين يدخل الجسم لأول مرة وجهاز المناعة لم يتعرف عليه من قبل (أو: ليس لدى الجسم أجسام مضادة، أو: لم يُصب بالمرض من قبل).',
      'لن يُصاب الطفل بالمرض عند الأسبوع الثامن.',
      'التعليل: أصبحت لديه مناعة ضد المرض (أُصيب به سابقًا، أو لديه خلايا ذاكرة ضده، أو تركيز الأجسام المضادة عالٍ).',
    ],
    model: 'أ) لأن الأنتيجين يدخل الجسم لأول مرة وجهاز المناعة لم يتعرف عليه من قبل، أو لأن الجسم ليس لديه أجسام مضادة، أو لأنه لم يُصب بالمرض من قبل. ب) لا؛ لأنه أصبحت لديه مناعة ضد المرض، أو لأنه أُصيب بالمرض سابقًا، أو لأن لديه خلايا ذاكرة ضد المرض، أو لأن تركيز الأجسام المضادة عالٍ.',
  },
  {
    id: 'q4', kind: 'short_answer',
    text: 'أ) علّل: يضغط سائق السيارة على الفرامل لفترات زمنية متتالية حتى تتوقف السيارة.\nب) اذكر اثنين من العوامل التي تؤثر في زمن رد الفعل عند السائق.',
    points: [
      'التعليل: لزيادة زمن تأثير القوة فتكون القوة أصغر (أو: حتى لا يكون التغير في السرعة مفاجئًا فيندفع الراكب إلى الأمام، أو: لتقليل اصطدام السائق بهيكل السيارة، أو: لتقليل القصور الذاتي).',
      'عامل صحيح يؤثر في زمن رد الفعل، مثل: التعب وإرهاق السائق، عدم التقيد بأنظمة المرور، تعاطي المخدرات، ضعف البصر، عدم النوم لفترة كافية، عدم صيانة المركبة، الظروف المناخية.',
      'عامل ثانٍ صحيح مختلف عن الأول من العوامل نفسها.',
    ],
    model: 'أ) لزيادة زمن تأثير القوة فتكون القوة أصغر، أو حتى لا يكون التغير في السرعة مفاجئًا فيندفع الراكب إلى الأمام، أو لتقليل اصطدام السائق بهيكل السيارة، أو لتقليل القصور الذاتي. ب) يُكتفى بعاملين: التعب وإرهاق السائق، عدم التقيد بأنظمة المرور، تعاطي المخدرات، ضعف البصر، عدم النوم لفترة كافية، عدم صيانة المركبة، الظروف المناخية.',
  },
  {
    id: 'q5', kind: 'essay',
    text: 'انخفض عدد إصابات الحوادث المرورية في سلطنة عُمان بين عامي 2012م و2013م.\nأ) اذكر اثنتين من تقنيات الأمان في السيارة التي أسهمت في التقليل من عدد الإصابات.\nب) بمَ تفسّر انخفاض عدد الإصابات بين العامين؟ (يُكتفى بذكر أربعة أسباب)',
    points: [
      'تقنية أمان صحيحة في السيارة، مثل: حزام الأمان، الأكياس الهوائية، مقاعد الأطفال، أذرع حديدية داخل السيارة، نظام مانع الانزلاق.',
      'تقنية أمان ثانية صحيحة مختلفة عن الأولى من التقنيات نفسها.',
      'سببان صحيحان لانخفاض الإصابات، مثل: عدم ارتكاب المخالفات المرورية، عدم القيادة مع الإرهاق والتعب، التقيد بأنظمة المرور، تحسن أحوال الطريق، توفر عوامل الأمان، صيانة السيارة والإطارات، عدم تناول المسكرات، عدم التهور، الوعي المروري.',
      'سببان صحيحان آخران مختلفان عن السببين السابقين من الأسباب نفسها.',
    ],
    model: 'أ) يُكتفى باثنتين: حزام الأمان، والأكياس الهوائية، ومقاعد الأطفال، وأذرع حديدية داخل السيارة، ونظام مانع الانزلاق. ب) يُكتفى بأربعة أسباب: وعي السائقين بعدم ارتكاب المخالفات المرورية، وعدم القيادة في حالة الإرهاق والتعب، والتقيد بأنظمة المرور، وتحسن أحوال الطريق، وتوفر عوامل الأمان في السيارة، وصيانة السيارة والإطارات، وعدم تناول الكحول والمسكرات، وعدم التهور في القيادة، وعدم القيادة في ظروف مناخية غير مناسبة، والوعي المروري.',
  },
];
const EXPECTED_POINTS = Q.map((q) => q.points.length + 3);

const learnerContext = async (browser, email, locale) => {
  const s = await login(email);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale, isMobile: true, hasTouch: true });
  await context.addInitScript(([t, u]) => { localStorage.setItem('enara_token', t); localStorage.setItem('enara_user', u); localStorage.setItem('enara_ui_role', 'student'); localStorage.setItem('enara_sa_demo_tour_v1', '{"hidden":true}'); }, [s.token, JSON.stringify(s.user)]);
  return context;
};
const NO_CHECK_WORDS = /integrity|سلامة الاختبار|نزاهة|الكاميرا|الميكروفون|Proctored|anticheat/i;

async function main() {
  // 1. The assessment (the 7T teacher, her curriculum; subject العلوم), published.
  const created = await api(TEACHER, 'POST', '/api/assessments', {
    title: TITLE, subject: 'العلوم', curriculumId: CURRICULUM, assessmentKind: 'quiz', difficulty: 'Medium', duration: 60, status: 'active', lifecycle: 'published',
    maxAttempts: 3, answerReveal: 'after-submit', language: 'ar',
    instructions: 'أجب عن الأسئلة الخمسة بفقرات قصيرة بالعربية الفصحى. الأسئلة من امتحان شهادة دبلوم التعليم العام في سلطنة عُمان، مادة العلوم والبيئة (2014/2015م).',
    questions: Q.map((q) => ({ id: q.id, type: 'engine', text: q.text, engine: { type: q.kind, domain: 'science', language: 'ar', answer_key: { content_points: q.points, model_answer: q.model } } })),
  });
  const assessment = created.body?.assessment ?? created.body;
  results.assessmentId = assessment?.id;
  check('the teacher creates the assessment', created.status < 300 && !!assessment?.id, `status ${created.status}${created.status >= 300 ? ` ${JSON.stringify(created.body).slice(0, 400)}` : ''}`);
  if (!assessment?.id) return;
  if ((created.body?.problems ?? []).length) results.problems = created.body.problems;
  const pub = await api(TEACHER, 'POST', `/api/assessments/${assessment.id}/publish`, {});
  results.publish = pub.status;
  const got = await api(TEACHER, 'GET', `/api/assessments/${assessment.id}`);
  const qs = (got.body?.assessment ?? got.body)?.questions ?? [];
  const pts = qs.map((q) => q.points);
  check('five written engine items, science, Arabic, with the model answer kept', qs.length === 5 && qs.every((q) => q.type === 'engine' && q.engine?.domain === 'science' && q.engine?.language === 'ar' && (q.engine?.answer_key?.model_answer ?? '').length > 40), `${qs.length} items`);
  check('each rubric: the model answer\'s points (0-1 each), then reasoning 0-2 and scientific terms 0-1', qs.every((q, i) => {
    const c = q.rubric?.criteria ?? [];
    return c.length === Q[i].points.length + 2 && c.slice(0, Q[i].points.length).every((x, j) => x.id === `point_${j + 1}` && x.maxPoints === 1 && x.title === Q[i].points[j]) && c.at(-2)?.id === 'reasoning' && c.at(-1)?.id === 'terminology';
  }), qs.map((q) => (q.rubric?.criteria ?? []).map((c) => `${c.id}:${c.maxPoints}`).join(',')).join(' | '));
  check('points per question as planned (7, 6, 6, 6, 7; 32 in all)', JSON.stringify(pts) === JSON.stringify(EXPECTED_POINTS), JSON.stringify(pts));
  results.points = pts;
  results.rubrics = qs.map((q) => ({ id: q.id, criteria: (q.rubric?.criteria ?? []).map((c) => ({ id: c.id, title: c.title, max: c.maxPoints })) }));

  // 2. The owner's assignment (7T, tester01 only), and a twin for the look check.
  const due = new Date(Date.now() + 14 * 86_400_000).toISOString();
  const mk = (title) => api(TEACHER, 'POST', '/api/assignments', { classId: CLASS, studentIds: [LEARNER_ID], assessmentId: assessment.id, title, dueAt: due, timeZone: 'Asia/Riyadh', maxAttempts: 3, releasePolicy: 'auto', tutorPolicy: 'blocked' });
  const a = await mk(TITLE);
  const A = a.body?.assignment ?? a.body;
  results.assignmentId = A?.id;
  check('assigned to tester01 (7T)', a.status < 300 && !!A?.id, `status ${a.status}${a.status >= 300 ? ` ${JSON.stringify(a.body).slice(0, 300)}` : ''}`);
  if (!A?.id) return;
  const detail = await api(TEACHER, 'GET', `/api/assignments/${A.id}`);
  const ad = detail.body?.assignment ?? detail.body ?? {};
  check('normal exam: no lock, no shuffle, no time limit, published', !ad.lockedExam?.enabled && !ad.lockedExamInfo && ad.shuffleOrder !== true && !ad.timeLimitMinutes && ad.state === 'published', `locked ${!!ad.lockedExam?.enabled}, shuffle ${!!ad.shuffleOrder}, limit ${ad.timeLimitMinutes ?? 'none'}, state ${ad.state}`);
  const b = await mk(TITLE);
  const B = b.body?.assignment ?? b.body;
  results.twinId = B?.id;
  check('twin assignment for the look check', b.status < 300 && !!B?.id, `status ${b.status}`);
  save();

  // 3. The look check (tester01, Arabic screen, phone). Her screen language is set back to what it was at the end.
  const me = await api(LEARNER, 'GET', '/api/me');
  const langBefore = me.body?.uiLanguage === 'ar' ? 'ar' : 'en';
  results.langBefore = langBefore;
  const browser = await chromium.launch();
  try {
    check('her screen language set to Arabic for the look check', (await api(LEARNER, 'PUT', '/api/me/ui-language', { language: 'ar' })).status === 200);
    const context = await learnerContext(browser, LEARNER, 'ar-SA');
    const page = await context.newPage();
    // The owner's link: /?exam=<assignment> opens it straight after sign-in (no Start pressed here).
    results.warmAt = Date.now();
    await page.goto(`${SITE}/?exam=${A.id}`);
    const start = page.getByRole('button', { name: 'ابدأ', exact: true });
    await start.waitFor({ timeout: 60_000 });
    check('the direct link opens the exam: title and ابدأ, in Arabic', await page.getByText(TITLE).first().isVisible());
    check('no sideways scroll at phone width (first screen)', (await page.evaluate(() => document.documentElement.scrollWidth)) <= 390);
    check('no check words or notices on the first screen', !NO_CHECK_WORDS.test(await page.locator('body').innerText().catch(() => '')) && (await page.getByTestId('exam-integrity-notice').count()) === 0);
    await page.screenshot({ path: join(OUT, 'shots', 'mk-01-first-screen-ar-phone.png'), fullPage: false });
    await page.screenshot({ path: join(OUT, 'shots', 'mk-01b-first-screen-ar-phone-full.png'), fullPage: true });
    // The questions, on the twin: Start, look, leave without typing or submitting.
    await page.goto(`${SITE}/?exam=${B.id}`);
    const startB = page.getByRole('button', { name: 'ابدأ', exact: true });
    await startB.waitFor({ timeout: 60_000 });
    await startB.click();
    const work = page.getByTestId('assignment-work');
    await work.waitFor({ timeout: 30_000 });
    check('the exam page is right to left', (await work.getAttribute('dir')) === 'rtl');
    const progress = (await page.getByTestId('assignment-progress').innerText()).trim();
    check('counter in Arabic, 5 questions', progress.includes('من 5'), progress);
    check('five written questions with an answer box each', (await work.locator('fieldset').count()) === 5 && (await work.locator('fieldset textarea').count()) === 5);
    check('Arabic buttons حفظ and تسليم', await page.getByRole('button', { name: 'حفظ', exact: true }).isVisible() && await page.getByRole('button', { name: 'تسليم', exact: true }).isVisible());
    check('no sideways scroll at phone width (questions)', (await page.evaluate(() => document.documentElement.scrollWidth)) <= 390);
    check('no check words or notices on the exam page', !NO_CHECK_WORDS.test(await work.innerText()) && (await page.getByTestId('exam-integrity-notice').count()) === 0);
    await page.screenshot({ path: join(OUT, 'shots', 'mk-02-questions-ar-phone.png'), fullPage: false });
    await page.screenshot({ path: join(OUT, 'shots', 'mk-02b-questions-ar-phone-full.png'), fullPage: true });
    await context.close();
  } catch (e) {
    results.errors.push(String(e?.message ?? e).slice(0, 500));
    check('look check ran to the end', false, String(e?.message ?? e).slice(0, 200));
  } finally {
    await browser.close();
    const back = await api(LEARNER, 'PUT', '/api/me/ui-language', { language: langBefore });
    check(`her screen language is back to ${langBefore}`, back.status === 200);
    const arch = await api(TEACHER, 'POST', `/api/assignments/${B.id}/archive`, {});
    check('the twin is archived', arch.status < 300, `status ${arch.status}`);
  }

  // 4. The owner's assignment is untouched: open for tester01, no attempt.
  const mine = await api(LEARNER, 'GET', `/api/me/assignments/${A.id}`);
  const attempts = mine.body?.attempts ?? [];
  check('the owner\'s exam: can start, no attempt yet', mine.status === 200 && attempts.length === 0 && !mine.body?.openAttemptId && mine.body?.canStart === true, `status ${mine.status}, submitted ${attempts.length}, open ${mine.body?.openAttemptId ?? 'none'}, canStart ${mine.body?.canStart}`);
  const list = await api(LEARNER, 'GET', '/api/me/assignments');
  const rows = (list.body?.assignments ?? list.body ?? []);
  const visible = Array.isArray(rows) ? rows.filter((r) => r.title === TITLE && r.state !== 'archived') : [];
  results.visibleRows = visible.map((r) => ({ id: r.id, status: r.status }));
  check('tester01 sees one exam with this title', visible.length === 1 && visible[0].id === A.id, `${visible.length} row(s)`);
  save();

  // 5. ONE Mishkat health call (no key, no grading): how long the woken container took, and its own model-load time.
  const t0 = Date.now();
  try {
    const r = await fetch(MISHKAT_HEALTH, { signal: AbortSignal.timeout(330_000) });
    const j = await r.json().catch(() => null);
    results.mishkatHealth = { status: r.status, version: j?.version, loadSec: j?.loadSec, waitedSec: Math.round((Date.now() - t0) / 1000), sinceWarmSec: Math.round((Date.now() - results.warmAt) / 1000) };
  } catch (e) {
    results.mishkatHealth = { error: String(e?.name ?? e), waitedSec: Math.round((Date.now() - t0) / 1000), sinceWarmSec: Math.round((Date.now() - results.warmAt) / 1000) };
  }
  summary(`Mishkat health: ${JSON.stringify(results.mishkatHealth)}`);
}

// Fix (9:26 AM Cairo): the look check's open attempt on the archived twin blocks every other assignment of ASM750569 (one open
// attempt per learner and assessment; an archived assignment cannot be reopened, and no route abandons an attempt). So: a fresh copy
// of the same exam (new assessment, new assignment for tester01), the blocked assignment archived (it has no attempt), and the fresh
// one started once through the API so it is proved to open the five questions. That attempt is on the owner's own assignment: Start
// resumes it (nothing typed, nothing submitted, no time limit).
async function fresh() {
  const OLD = process.env.MK_OLD_ASSIGNMENT;
  const created = await api(TEACHER, 'POST', '/api/assessments', {
    title: TITLE, subject: 'العلوم', curriculumId: CURRICULUM, assessmentKind: 'quiz', difficulty: 'Medium', duration: 60, status: 'active', lifecycle: 'published',
    maxAttempts: 3, answerReveal: 'after-submit', language: 'ar',
    instructions: 'أجب عن الأسئلة الخمسة بفقرات قصيرة بالعربية الفصحى. الأسئلة من امتحان شهادة دبلوم التعليم العام في سلطنة عُمان، مادة العلوم والبيئة (2014/2015م).',
    questions: Q.map((q) => ({ id: q.id, type: 'engine', text: q.text, engine: { type: q.kind, domain: 'science', language: 'ar', answer_key: { content_points: q.points, model_answer: q.model } } })),
  });
  const assessment = created.body?.assessment ?? created.body;
  results.assessmentId = assessment?.id;
  check('fresh copy of the assessment', created.status < 300 && !!assessment?.id, `status ${created.status}`);
  if (!assessment?.id) return;
  await api(TEACHER, 'POST', `/api/assessments/${assessment.id}/publish`, {});
  const got = await api(TEACHER, 'GET', `/api/assessments/${assessment.id}`);
  const qs = (got.body?.assessment ?? got.body)?.questions ?? [];
  check('same five items and points (7, 6, 6, 6, 7)', JSON.stringify(qs.map((q) => q.points)) === JSON.stringify(EXPECTED_POINTS) && qs.every((q) => q.engine?.domain === 'science'), JSON.stringify(qs.map((q) => q.points)));
  const due = new Date(Date.now() + 14 * 86_400_000).toISOString();
  const a = await api(TEACHER, 'POST', '/api/assignments', { classId: CLASS, studentIds: [LEARNER_ID], assessmentId: assessment.id, title: TITLE, dueAt: due, timeZone: 'Asia/Riyadh', maxAttempts: 3, releasePolicy: 'auto', tutorPolicy: 'blocked' });
  const A = a.body?.assignment ?? a.body;
  results.assignmentId = A?.id;
  check('fresh assignment for tester01 (7T)', a.status < 300 && !!A?.id, `status ${a.status}`);
  if (!A?.id) return;
  const ad = (await api(TEACHER, 'GET', `/api/assignments/${A.id}`)).body;
  const d = ad?.assignment ?? ad ?? {};
  check('normal exam: no lock, no shuffle, no time limit', !d.lockedExam?.enabled && d.shuffleOrder !== true && !d.timeLimitMinutes && d.state === 'published');
  if (OLD) {
    const before = await api(LEARNER, 'GET', `/api/me/assignments/${OLD}`);
    check('the blocked assignment had no attempt of its own', before.status === 200 && !before.body?.openAttemptId && (before.body?.attempts ?? []).length === 0, `status ${before.status}`);
    const arch = await api(TEACHER, 'POST', `/api/assignments/${OLD}/archive`, {});
    check('the blocked assignment is archived', arch.status < 300, `status ${arch.status}`);
  }
  const started = await api(LEARNER, 'POST', `/api/me/assignments/${A.id}/attempts`, {});
  results.startStatus = started.status;
  const sq = started.body?.questions ?? [];
  results.attemptId = started.body?.attempt?.id;
  check('Start on the fresh exam opens the five questions (no answer, no submit)', started.status === 201 && sq.length === 5 && !!started.body?.attempt?.id, `status ${started.status}, ${sq.length} questions${started.status >= 300 ? ` ${JSON.stringify(started.body).slice(0, 200)}` : ''}`);
  const again = await api(LEARNER, 'POST', `/api/me/assignments/${A.id}/attempts`, {});
  check('pressing Start again resumes the same attempt', again.status < 300 && again.body?.attempt?.id === results.attemptId, `status ${again.status}`);
  const mine = await api(LEARNER, 'GET', `/api/me/assignments/${A.id}`);
  check('nothing submitted; one open attempt, his own', mine.status === 200 && (mine.body?.attempts ?? []).length === 0 && mine.body?.openAttemptId === results.attemptId);
  const list = await api(LEARNER, 'GET', '/api/me/assignments');
  const rows = Array.isArray(list.body?.assignments) ? list.body.assignments.filter((r) => r.title === TITLE) : [];
  check('tester01 sees one exam with this title, the fresh one', rows.length === 1 && rows[0].id === A.id, `${rows.length} row(s)`);
}

try {
  if (process.env.MK_MODE === 'fresh') await fresh(); else await main();
} catch (e) {
  results.errors.push(String(e?.message ?? e).slice(0, 500));
  summary(`ERROR ${String(e?.message ?? e).slice(0, 300)}`);
} finally {
  save();
  summary(`assessment ${results.assessmentId ?? '-'} · assignment ${results.assignmentId ?? '-'} · twin ${results.twinId ?? '-'}`);
  if (results.checks.some((c) => !c.ok) || results.errors.length) process.exitCode = 1;
}
