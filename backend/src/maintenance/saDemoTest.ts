// One-off for the owner's demo (2 Dec 2026): a real short writing test in the Saudi demo school, for class 7A's Arabic class, that its
// learners can take now and that Mishkat7B grades (switch mishkat7b): an Arabic essay, an Arabic short answer and an English essay, each
// with the standard language rubric of its type. Published and assigned to CLS-SA-7A-ARB (7A's learners student01-student12), open now,
// due in 7 days, one attempt, released only after the teacher approves (releasePolicy manual, the Saudi rule). Created by the class's
// teacher (sara.aldosari@...). SA-RIYADH-DEMO only.
// Idempotent: if any 7A class already has an assignment or assessment with this title (made by this action or in the app by hand),
// nothing is changed and its ids are returned.
import { Assessment, AssessmentVersion, type IQuestion } from '../models/Assessment';
import { Assignment } from '../models/Assignment';
import { checkEngineQuestion } from '../assessment/questionBridge';
import { questionPoints } from '../services/assessmentVersions';

export const DEMO_TITLE = 'اختبار قصير – التعبير الكتابي';
export const DEMO_CLASS = 'CLS-SA-7A-ARB';
const CLASS_PREFIX = /^CLS-SA-7A-/;

const QUESTIONS: { id: string; type: 'essay' | 'short_answer'; language: 'ar' | 'en'; text: string }[] = [
  { id: 'q1', type: 'essay', language: 'ar', text: 'اكتب فقرة من ٨٠ إلى ١٥٠ كلمة عن أهمية القراءة في حياة الطالب.' },
  { id: 'q2', type: 'short_answer', language: 'ar', text: 'لماذا نحافظ على نظافة مدرستنا؟ أجب في جملة أو جملتين.' },
  { id: 'q3', type: 'essay', language: 'en', text: 'Write a paragraph (80-150 words) about your favourite season and why you like it.' },
];

function engineQuestion(q: (typeof QUESTIONS)[number]): IQuestion {
  const checked = checkEngineQuestion({ id: q.id, type: 'engine', text: q.text, engine: { type: q.type, domain: 'language', language: q.language } } as never);
  if (!checked.ok) throw new Error(`question ${q.id}: ${checked.problems.join('; ')}`);
  return { id: q.id, type: 'engine', text: q.text, explanation: '', source: 'manual', objectiveIds: [], engine: checked.engine, rubric: checked.rubric, points: checked.points } as unknown as IQuestion;
}

/** The test as it stands, or null when 7A has no assignment or assessment with the title. Read only. */
export async function findDemoTest(school: string) {
  const asg = await Assignment.findOne({ institutionId: school, classId: { $regex: CLASS_PREFIX }, title: DEMO_TITLE }).select('id assessmentId classId state opensAt dueAt releasePolicy').lean();
  if (asg) return { assignmentId: asg.id, assessmentId: asg.assessmentId, classId: asg.classId, state: asg.state, opensAt: asg.opensAt, dueAt: asg.dueAt, releasePolicy: asg.releasePolicy };
  const as = await Assessment.findOne({ institutionId: school, title: DEMO_TITLE }).select('id').lean();
  if (!as) return null;
  const any = await Assignment.findOne({ institutionId: school, assessmentId: as.id, classId: { $regex: CLASS_PREFIX } }).select('id classId state opensAt dueAt releasePolicy').lean();
  return any ? { assignmentId: any.id, assessmentId: as.id, classId: any.classId, state: any.state, opensAt: any.opensAt, dueAt: any.dueAt, releasePolicy: any.releasePolicy } : null;
}

/** Creates the test unless 7A already has it. `created` says which. */
export async function ensureDemoTest(school: string, teacherId: string, now = new Date()) {
  const existing = await findDemoTest(school);
  if (existing) return { created: false, ...existing };
  const stamp = now.toISOString().replace(/\D/g, '').slice(0, 12);
  const assessmentId = `AS-SA-DEMO-WRITE-${stamp}`;
  const assignmentId = `ASG-${DEMO_CLASS}-WRITE-${stamp}`;
  const questions = QUESTIONS.map(engineQuestion);
  const totalPoints = questions.reduce((n, q) => n + questionPoints(q), 0);
  const dueAt = new Date(now.getTime() + 7 * 86_400_000);
  await Assessment.create({ id: assessmentId, title: DEMO_TITLE, subject: 'لغتي', description: 'اختبار قصير في التعبير الكتابي: فقرة بالعربية، وإجابة قصيرة، وفقرة بالإنجليزية.', institutionId: school,
    duration: 30, status: 'active', difficulty: 'Medium', assessmentKind: 'quiz', lifecycle: 'published', publishedVersion: 1, hasUnpublishedChanges: false, maxAttempts: 1,
    answerReveal: 'after-close', questions, createdBy: teacherId, language: 'ar', origin: 'live' });
  await AssessmentVersion.create({ assessmentId, institutionId: school, version: 1, title: DEMO_TITLE, subject: 'لغتي', duration: 30, questions, totalPoints, publishedBy: teacherId, publishedAt: now });
  await Assignment.create({ id: assignmentId, institutionId: school, assessmentId, assessmentVersion: 1, title: DEMO_TITLE, classId: DEMO_CLASS, state: 'published', opensAt: now, dueAt,
    timeZone: 'Asia/Riyadh', latePolicy: 'not_accepted', maxAttempts: 1, releasePolicy: 'manual', answerReveal: 'after-close', tutorPolicy: 'hints_only', assessmentKind: 'quiz', format: 'written', extensions: [],
    createdBy: teacherId, history: [{ at: now, by: teacherId, action: 'published' }], origin: 'live' });
  return { created: true, assignmentId, assessmentId, classId: DEMO_CLASS, state: 'published', opensAt: now, dueAt, releasePolicy: 'manual', totalPoints, questions: questions.map((q) => ({ id: q.id, points: questionPoints(q), criteria: ((q as { rubric?: { criteria?: { id: string }[] } }).rubric?.criteria ?? []).map((c) => c.id) })) };
}
