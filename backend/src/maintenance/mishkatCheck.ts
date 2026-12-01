// Saudi pack PR 16: the one real Mishkat check on lms-test. A handful of written answers (8 Arabic in فصحى, 2 English) go through the
// real grading path (autoGrading.processAttempt: v3b's two runs and Mishkat in parallel, then the merge), exactly as for a learner, in
// the demo school SA-RIYADH-DEMO. Only the demo school's own 7B accounts are used, and only those with no parent linked (no parent
// email can follow); the assignment is closed and held (manual release), so no learner is told anything. The records stay, labelled
// as a check, for the teacher to look at (ledgers are append-only, so nothing is deleted); each run has its own attempt ids. The
// cleanup step puts the school's two AI-grading switches back as they were.
// Run only by .github/workflows/sa-mishkat-check.yml on a push to its own branch (src/scripts/saMishkatCheck.ts). Output: scores,
// criterion ids, flags, timings and ledger rows; never a token.
import { checkEngineQuestion } from '../assessment/questionBridge';
import { Assessment, AssessmentVersion, type IQuestion } from '../models/Assessment';
import { AssessmentAttempt } from '../models/AssessmentAttempt';
import { Assignment } from '../models/Assignment';
import { Institution } from '../models/Institution';
import { ParentLearnerLink } from '../models/ParentLearnerLink';
import { Student } from '../models/Student';
import { questionPoints } from '../services/assessmentVersions';
import { forgetFeatureFlags } from '../services/featureFlags';
import mongoose from 'mongoose';

export type CheckLang = 'ar' | 'en';
export const CHECK_FLAGS = ['teaching_workflow_enabled', 'ai_grading_enabled'] as const;
const CLASS_ID = 'CLS-SA-7B-ARB';
const GROUP_ID = 'GRP-SA-7B';
const asId = (lang: CheckLang) => `AS-MISHKAT-CHECK-${lang.toUpperCase()}`;
const asgId = (lang: CheckLang) => `ASG-MISHKAT-CHECK-${lang.toUpperCase()}`;
const ATT_PREFIX = 'ATT-MISHKAT-CHECK-';

type Fixture = { key: string; questionId: string; quality: string; text: string };
type QDef = { id: string; type: 'essay' | 'short_answer'; text: string };

export const CHECK_QUESTIONS: Record<CheckLang, QDef[]> = {
  ar: [
    { id: 'mk-ar-essay-reading', type: 'essay', text: 'اكتب مقالًا قصيرًا (من ٨٠ إلى ٢٠٠ كلمة) عن أهمية القراءة في حياة الطالب.' },
    { id: 'mk-ar-essay-trip', type: 'essay', text: 'اكتب مقالًا قصيرًا (من ٨٠ إلى ٢٠٠ كلمة) تصف فيه رحلة مدرسية شاركت فيها.' },
    { id: 'mk-ar-short-water', type: 'short_answer', text: 'في جملتين أو ثلاث: لماذا ينبغي أن نحافظ على الماء؟ وكيف؟' },
    { id: 'mk-ar-short-verb', type: 'short_answer', text: 'عرّف الفعل المضارع في جملة واحدة، ومثّل له بمثال.' },
  ],
  en: [
    { id: 'mk-en-essay-reading', type: 'essay', text: 'Write a short essay (80 to 150 words) about why reading matters to students.' },
    { id: 'mk-en-short-water', type: 'short_answer', text: 'In two or three sentences: why should we save water, and how?' },
  ],
};

// The answers, each written for an intended quality. No learner wrote them.
export const CHECK_ANSWERS: Record<CheckLang, Fixture[]> = {
  ar: [
    { key: 'ar1', questionId: 'mk-ar-essay-reading', quality: 'strong',
      text: 'القراءة نافذة يطل منها الطالب على عوالم لم يزرها، وهي غذاء العقل كما أن الطعام غذاء الجسد. فحين يقرأ الطالب كتابًا في التاريخ أو العلوم أو الأدب تتسع مداركه، ويزداد رصيده من المفردات، فيصبح أقدر على التعبير عن أفكاره بدقة ووضوح. ثم إن القراءة تعلّم الصبر والتركيز، إذ تتطلب من القارئ أن يتابع الفكرة من بدايتها إلى نهايتها دون تشتت. ولا تقتصر فائدتها على التحصيل الدراسي، بل تمتد إلى بناء الشخصية؛ فالقارئ يتعرف إلى تجارب الآخرين، فيتعلم منها ويتجنب أخطاءهم. لذلك ينبغي لكل طالب أن يخصص وقتًا يوميًّا للقراءة ولو كان قصيرًا، وأن يختار ما ينفعه ويمتعه في آن واحد. وخلاصة القول إن القراءة مفتاح النجاح في المدرسة والحياة.' },
    { key: 'ar2', questionId: 'mk-ar-essay-trip', quality: 'mid',
      text: 'في الأسبوع الماضي ذهبنا في رحلة مدرسية إلى المتحف الوطني في الرياض. ركبنا الحافلة في الصباح الباكر وكان الجو جميلا. عندما وصلنا رأينا قاعات كثيرة فيها أشياء قديمة. رأينا أدوات قديمة كان الناس يستعملونها في الماضي ورأينا أيضا ملابس قديمة وسيوفا. شرح لنا المرشد عن تاريخ المملكة وكان الشرح مفيدا. بعد ذلك أكلنا الغداء في ساحة المتحف ثم لعبنا قليلا مع أصدقائنا. كانت الرحلة ممتعة وتعلمت فيها أشياء كثيرة عن تاريخ بلادي. أتمنى أن نذهب في رحلة أخرى قريبا لأن الرحلات مفيدة وممتعة.' },
    { key: 'ar3', questionId: 'mk-ar-essay-reading', quality: 'weak: grammar errors',
      text: 'القراءة مهم جدا للطالب. الطلاب الذين يقرأ كثيرا يكون متفوقين في الدراسة. عندما أقرأ كتابا أتعلم كلمات جديدة وهذه الكلمات يساعدني في الكتابة. إن القراءة مفيدةً لأن الطالب يعرف أشياء كثير عن العالم. أنا أحب قراءة القصص وأختي يحب الكتب العلمية. المعلمون يقول لنا دائما أن نقرأ كل يوم لكن بعض الطلاب لا يسمع الكلام. القراءة أيضا تجعل الطالب هادئ ويركز أكثر. في المكتبة المدرسة يوجد كتب كثيرة ولكن الطلاب لا يذهب إليها. يجب على كل الطلاب أن يقرؤون كل يوم ساعة واحد على الأقل.' },
    { key: 'ar4', questionId: 'mk-ar-essay-trip', quality: 'weak: spelling and hamza errors',
      text: 'فى الاسبوع الماضى ذهبنا فى رحله مدرسيه الى حديقة الحيوانات. انا واصدقائى ركبنا الحافله مع المعلم وكان الجميع مسرورين. عندما وصلنا رائينا الاسد والنمر والزرافه، وكانت الزرافه طويله جدا. ثم ذهبنا الى قسم الطيور ورائينا طيورا ملونه كثيره. سئل احد الطلاب المرشد عن طعام الفيل فقال انه ياكل الاعشاب والفواكه. بعد ذالك جلسنا تحت شجره كبيره واكلنا الطعام الذى احضرناه من البيت، وشربنا الماء والعصير. وقبل ان نرجع الى المدرسه اشترى كل واحد منا هديه صغيره من المتجر. كانت الرحله ممتعه جدا واتمنا ان نعود اليها مره اخرى مع عائلتى.' },
    { key: 'ar5', questionId: 'mk-ar-short-water', quality: 'colloquial slip',
      text: 'يجب أن نحافظ على الماء لأنه أساس الحياة، ومصادره في بلادنا قليلة. عشان كذا لازم ما نسرف فيه عند الوضوء وغسل الصحون، ونقفل الصنبور إذا ما احتجناه.' },
    { key: 'ar6', questionId: 'mk-ar-short-verb', quality: 'very short but correct',
      text: 'الفعل المضارع ما دلّ على حدث في الزمن الحاضر أو المستقبل، مثل: يكتبُ.' },
    { key: 'ar7', questionId: 'mk-ar-short-water', quality: 'strong',
      text: 'ينبغي أن نحافظ على الماء لأنه أساس الحياة، ولأن مصادره في المملكة محدودة، وتعتمد كثيرًا على تحلية مياه البحر، وهي عملية مكلفة. ويكون ذلك بإغلاق الصنبور عند عدم الحاجة، وإصلاح التسريبات سريعًا، وترشيد الاستهلاك في الري والغسل.' },
    { key: 'ar8', questionId: 'mk-ar-short-verb', quality: 'weak: grammar and spelling',
      text: 'الفعل المضارع هو فعل يدل على شئ يحدث فى الوقت الحاضر، مثال: الاولاد يلعب فى الحديقه.' },
  ],
  en: [
    { key: 'en1', questionId: 'mk-en-essay-reading', quality: 'mid',
      text: 'Reading is important for students because it helps them learn new words and ideas. When I read a book, I learn about places and people that I never saw before. Reading also helps students in school, because they can understand their lessons better and write better essays. Some students do not like reading because they think it is boring, but there are many kinds of books, like adventure stories and science books. I think every student should read for at least twenty minutes every day. If students read more, they will become smarter and more confident.' },
    { key: 'en2', questionId: 'mk-en-short-water', quality: 'strong',
      text: 'We should save water because it is limited and every living thing needs it. We can turn off the tap while brushing our teeth, fix leaks quickly, and water plants in the evening so less water evaporates.' },
  ],
};

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/** The check's questions, built and checked exactly as a teacher's engine questions are (rubric and points from the engine). */
export function checkQuestions(lang: CheckLang): IQuestion[] {
  return CHECK_QUESTIONS[lang].map((d) => {
    const q = { id: d.id, type: 'engine', text: d.text, engine: { type: d.type, domain: 'language' as const, language: lang } };
    const checked = checkEngineQuestion(q as never);
    if (!checked.ok) throw new Error(`question ${d.id}: ${checked.problems.join('; ')}`);
    return { id: d.id, type: 'engine', text: d.text, explanation: '', source: 'manual', objectiveIds: [], engine: checked.engine, rubric: checked.rubric, points: checked.points } as unknown as IQuestion;
  });
}

const attemptIdOf = (run: string, key: string) => `${ATT_PREFIX}${run}-${key.toUpperCase()}`;

/** Turns the school's AI grading on (remembering what it was) and creates the held assessments, assignments and one attempt per answer. */
export async function setupCheck(school: string, teacherId: string, langs: CheckLang[], now = new Date()) {
  const inst = await Institution.collection.findOne({ id: school }, { projection: { features: 1 } });
  if (!inst) return { error: 'the Saudi demo school is not seeded' };
  const features = (inst.features ?? {}) as Record<string, unknown>;
  const previous = Object.fromEntries(CHECK_FLAGS.map((f) => [f, typeof features[f] === 'boolean' ? features[f] : null]));
  // Demo 7B learners with no parent linked: nothing reaches a parent. Distinct learners while they last.
  const group = await Student.find({ institutionId: school, batchId: GROUP_ID }).select('id').sort({ id: 1 }).lean();
  const linked = new Set((await ParentLearnerLink.find({ institutionId: school, studentId: { $in: group.map((s) => s.id) }, status: 'active' }).select('studentId').lean()).map((l) => l.studentId));
  const pool = group.map((s) => s.id).filter((id) => !linked.has(id));
  if (!pool.length) return { error: 'no demo 7B learner without a parent link' };
  const run = now.toISOString().replace(/\D/g, '').slice(0, 14);
  const attempts = [];
  let n = 0;
  for (const lang of langs) attempts.push(...(await setupLang(school, teacherId, lang, run, now, () => pool[n++ % pool.length])));
  await Institution.collection.updateOne({ id: school }, { $set: Object.fromEntries(CHECK_FLAGS.map((f) => [`features.${f}`, true])) });
  forgetFeatureFlags(school);
  return { run, previous, attempts, learners: { pool: pool.length, used: Math.min(pool.length, attempts.length) }, startedAt: now.toISOString() };
}

async function setupLang(school: string, teacherId: string, lang: CheckLang, run: string, now: Date, learner: () => string) {
  const questions = checkQuestions(lang);
  // The assessment, its version and the assignment carry no grades: rebuilt each run (same content); old attempts still match them.
  await Assignment.deleteMany({ id: asgId(lang) });
  await AssessmentVersion.deleteMany({ assessmentId: asId(lang) });
  await Assessment.deleteMany({ id: asId(lang) });
  const title = lang === 'ar' ? 'فحص مشكاة (تجريبي) — ليس اختبارًا للطلاب' : 'Mishkat check (test) — not a test for learners';
  await Assessment.create({ id: asId(lang), title, subject: lang === 'ar' ? 'لغتي' : 'English', description: title, institutionId: school, duration: 20, status: 'completed', difficulty: 'Medium', assessmentKind: 'practice',
    lifecycle: 'published', publishedVersion: 1, hasUnpublishedChanges: false, maxAttempts: 10, answerReveal: 'never', questions, createdBy: teacherId, language: lang, origin: 'live' });
  const totalPoints = questions.reduce((n, q) => n + questionPoints(q), 0);
  await AssessmentVersion.create({ assessmentId: asId(lang), institutionId: school, version: 1, title, subject: lang === 'ar' ? 'لغتي' : 'English', duration: 20, questions, totalPoints, publishedBy: teacherId, publishedAt: now });
  await Assignment.create({ id: asgId(lang), institutionId: school, assessmentId: asId(lang), assessmentVersion: 1, title, classId: CLASS_ID, state: 'closed', opensAt: now, dueAt: now, timeZone: 'Asia/Riyadh',
    latePolicy: 'not_accepted', maxAttempts: 10, releasePolicy: 'manual', answerReveal: 'never', tutorPolicy: 'hints_only', assessmentKind: 'practice', format: 'written', extensions: [], createdBy: teacherId,
    history: [{ at: now, by: teacherId, action: 'published' }], origin: 'live' });
  const attempts = [];
  for (const f of CHECK_ANSWERS[lang]) {
    const id = attemptIdOf(run, f.key);
    // Only the one question answered; the others blank (0 points by rule), so each answer is graded on its own.
    const answers = questions.map((q) => ({ questionId: q.id, questionText: q.text, studentAnswer: q.id === f.questionId ? f.text : '', correctAnswer: '', isCorrect: false, explanation: '', points: 0, maxPoints: questionPoints(q) }));
    await AssessmentAttempt.create({ id, assessmentId: asId(lang), assessmentTitle: title, subject: lang === 'ar' ? 'لغتي' : 'English', studentId: learner(), institutionId: school, status: 'submitted', answers,
      startedAt: now, submittedAt: now, assignmentId: asgId(lang), assessmentVersion: 1, gradingStatus: 'grading_queued', history: [{ at: now, by: 'maintenance', action: 'submitted' }], origin: 'live' });
    const q = CHECK_QUESTIONS[lang].find((x) => x.id === f.questionId)!;
    attempts.push({ attemptId: id, lang, key: f.key, type: q.type, quality: f.quality, words: words(f.text) });
  }
  return attempts;
}

/** Per answer: each criterion's final points, who scored it, v3b's points where Mishkat replaced them, the flags, engine id and Mishkat's time. */
export async function reportCheck(school: string, lang: CheckLang, run: string, since: Date) {
  const rows = await AssessmentAttempt.find({ assessmentId: asId(lang), institutionId: school, id: { $in: CHECK_ANSWERS[lang].map((f) => attemptIdOf(run, f.key)) } }).lean();
  const answers = CHECK_ANSWERS[lang].map((f) => {
    const a = rows.find((r) => r.id === attemptIdOf(run, f.key));
    const x = a?.answers.find((y) => y.questionId === f.questionId);
    const q = CHECK_QUESTIONS[lang].find((y) => y.id === f.questionId)!;
    return {
      key: f.key, type: q.type, quality: f.quality, words: words(f.text), gradingStatus: a?.gradingStatus, gradingError: a?.gradingError,
      points: x?.points, maxPoints: x?.maxPoints, grader: x?.grader, engine: x?.engine, mishkat: x?.mishkat, flagged: x?.flagged, flagReasons: x?.flagReasons,
      criteria: (x?.criteria ?? []).map((c: Record<string, unknown>) => ({ code: c.code, points: c.points, max: c.max, scoredBy: c.scoredBy ?? 'model', ...(c.modelPoints !== undefined ? { modelPoints: c.modelPoints } : {}), ...(c.rule ? { rule: c.rule } : {}), ...(c.reason ? { reason: c.reason } : {}) })),
    };
  });
  // The v3b runs of these attempts (the model calls of ai_grading for this school since setup). Mishkat itself is not on the ledger.
  const ids = rows.map((r) => r.id);
  const ledger = await mongoose.connection.collection('usage_ledger').find({ institutionId: school, feature: 'ai_grading', createdAt: { $gte: since } })
    .project({ _id: 0, feature: 1, provider: 1, modelName: 1, attempt: 1, status: 1, errorCode: 1, costInternal: 1, costStatus: 1, units: 1, refs: 1, createdAt: 1 }).toArray();
  const mine = ledger.filter((r) => !r.refs?.attemptId || ids.includes(String(r.refs.attemptId)));
  const costUsd = mine.reduce((n, r) => n + (typeof r.costInternal === 'number' ? r.costInternal : 0), 0);
  return { lang, run, answers, ledger: mine, calls: mine.length, costUsd, perAnswer: answers.length ? costUsd / answers.length : null };
}

/** Puts the two switches back as they were (null: not set before). The check's records stay, labelled, for the teacher. */
export async function cleanupCheck(school: string, previous: Record<string, unknown>) {
  const set: Record<string, boolean> = {}; const unset: Record<string, ''> = {};
  for (const f of CHECK_FLAGS) { const v = previous?.[f]; if (typeof v === 'boolean') set[`features.${f}`] = v; else unset[`features.${f}`] = ''; }
  await Institution.collection.updateOne({ id: school }, { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}) });
  forgetFeatureFlags(school);
  const after = await Institution.collection.findOne({ id: school }, { projection: { features: 1 } });
  const features = (after?.features ?? {}) as Record<string, unknown>;
  return { restored: Object.fromEntries(CHECK_FLAGS.map((f) => [f, typeof features[f] === 'boolean' ? features[f] : null])) };
}
