import { AppError } from '../../middleware/errorHandler';
import { Assessment } from '../../models/Assessment';
import { AssessmentAttempt } from '../../models/AssessmentAttempt';
import { Assignment } from '../../models/Assignment';
import { CourseInstance } from '../../models/CourseInstance';
import { Institution } from '../../models/Institution';
import { LearningObjective } from '../../models/LearningObjective';
import { Student } from '../../models/Student';
import { classify, loadSaConfig, PLAN_KINDS, PLAN_LABELS, type PlanKind, type SaPackConfig } from '../config';
import { SaPlan } from '../models';

// Test analysis (Saudi pack PR 2, docs/saudi/SAUDI_PACK.md): per test, mastery per objective, missed skills, the school's
// classification levels (counts and percentages) and the three plan groups. Released (or finalised) results only, the latest
// submitted attempt of each learner. A teacher sees the classes they teach; the school admin every class.
export type Actor = { id: string; role: string };
// Revised Bloom levels as stored on each question (1-6), with the Arabic names of the table of specifications.
export const BLOOM: { level: number; label: string }[] = [
  { level: 1, label: 'تذكر' }, { level: 2, label: 'فهم' }, { level: 3, label: 'تطبيق' }, { level: 4, label: 'تحليل' }, { level: 6, label: 'تركيب' }, { level: 5, label: 'تقويم' },
];
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);

/** The lowest percentage that counts as mastered (the school's primary mastery levels; 80 by default). */
export const masteredMin = (c: SaPackConfig) => Math.min(...c.primaryMasteryLevels.filter((l) => l.mastered).map((l) => l.min), 100);

/** The classes this person may analyse in the school: { classId -> { name, batchId, courseId, curriculumId } }. */
async function classesInScope(actor: Actor, institutionId: string) {
  const rows = await CourseInstance.find({ institutionId, ...(actor.role === 'teacher' ? { instructorIds: actor.id } : {}) }).select('id courseName batchId courseId curriculumId').lean();
  return new Map(rows.map((c) => [c.id, { name: c.courseName, batchId: c.batchId, courseId: c.courseId, curriculumId: c.curriculumId }]));
}

type Ans = { questionId: string; isCorrect?: boolean; points?: number | null; maxPoints?: number };
const credit = (a: Ans | undefined): number => {
  if (!a) return 0;
  if (typeof a.points === 'number' && typeof a.maxPoints === 'number' && a.maxPoints > 0) return Math.max(0, Math.min(1, a.points / a.maxPoints));
  return a.isCorrect ? 1 : 0;
};

/** The tests that have released results in classes this person may see. */
export async function listAnalysable(actor: Actor, institutionId: string) {
  const classes = await classesInScope(actor, institutionId);
  const asgs = await Assignment.find({ institutionId, classId: { $in: [...classes.keys()] } }).select('id assessmentId classId').lean();
  const counts = await AssessmentAttempt.aggregate<{ _id: string; n: number }>([
    { $match: { institutionId, assignmentId: { $in: asgs.map((a) => a.id) }, status: 'submitted', gradingStatus: { $in: ['released', 'finalized'] } } },
    { $group: { _id: '$assessmentId', n: { $sum: 1 } } },
  ]);
  const tests = await Assessment.find({ institutionId, id: { $in: counts.map((c) => c._id) } }).select('id title subject').lean();
  return {
    tests: tests.map((t) => ({ id: t.id, title: t.title, subject: t.subject, results: counts.find((c) => c._id === t.id)?.n ?? 0, classes: [...new Set(asgs.filter((a) => a.assessmentId === t.id).map((a) => a.classId))].map((id) => ({ id, name: classes.get(id)?.name ?? id })) })),
  };
}

/** The full analysis of one test, for one class or for every class this person may see ('all'). */
export async function analyseTest(actor: Actor, institutionId: string, assessmentId: string, classId = 'all') {
  const test = await Assessment.findOne({ institutionId, id: assessmentId }).select('id title subject questions curriculumId').lean();
  if (!test) throw new AppError('Test not found', 404, 'NOT_FOUND');
  const classes = await classesInScope(actor, institutionId);
  const asgs = (await Assignment.find({ institutionId, assessmentId, classId: { $in: [...classes.keys()] } }).select('id classId').lean())
    .filter((a) => classId === 'all' || a.classId === classId);
  if (!asgs.length) throw new AppError('Test not found', 404, 'NOT_FOUND');
  const classOfAsg = new Map(asgs.map((a) => [a.id, a.classId]));
  const all = await AssessmentAttempt.find({ institutionId, assessmentId, assignmentId: { $in: asgs.map((a) => a.id) }, status: 'submitted', gradingStatus: { $in: ['released', 'finalized'] } })
    .select('id studentId assignmentId answers score totalPoints maxPoints submittedAt').sort({ submittedAt: 1 }).lean();
  const latest = new Map<string, (typeof all)[number]>();
  for (const a of all) latest.set(a.studentId, a); // the latest submitted attempt of each learner
  const attempts = [...latest.values()];
  const { config } = await loadSaConfig(institutionId);
  const school = await Institution.findOne({ id: institutionId }).select('name').lean();
  const students = await Student.find({ institutionId, id: { $in: attempts.map((a) => a.studentId) } }).select('id name').lean();
  const nameOf = new Map(students.map((s) => [s.id, s.name]));
  const questions = (test.questions ?? []) as { id: string; text: string; topic?: string; objectiveIds?: string[]; cognitiveLevel?: number; points?: number }[];
  const objectiveIds = [...new Set(questions.flatMap((q) => q.objectiveIds ?? []))];
  const objectives = await LearningObjective.find({ institutionId, id: { $in: objectiveIds } }).select('id code title').lean();
  const titleOf = new Map(objectives.map((o) => [o.id, { code: o.code, title: o.title }]));
  const minMastered = masteredMin(config);
  const scoreOf = (a: (typeof attempts)[number]) => (typeof a.score === 'number' ? a.score : pct(questions.reduce((n, q) => n + credit((a.answers as Ans[]).find((x) => x.questionId === q.id)), 0), questions.length));

  // Per learner: score, level, and mastery per objective.
  const perStudent = attempts.map((a) => {
    const answers = a.answers as Ans[];
    const objective: Record<string, number> = {};
    for (const oid of objectiveIds) {
      const qs = questions.filter((q) => q.objectiveIds?.includes(oid));
      objective[oid] = pct(qs.reduce((n, q) => n + credit(answers.find((x) => x.questionId === q.id)), 0), qs.length);
    }
    const score = scoreOf(a); const level = classify(score, config.classificationLevels);
    return { id: a.studentId, name: nameOf.get(a.studentId) ?? a.studentId, classId: classOfAsg.get(a.assignmentId!) ?? '', className: classes.get(classOfAsg.get(a.assignmentId!) ?? '')?.name ?? '', score, level: level.key, plan: level.plan, objectives: objective };
  });
  const n = perStudent.length;
  const objectiveRows = objectiveIds.map((oid) => {
    const vals = perStudent.map((s) => s.objectives[oid]);
    const mastery = n ? Math.round((vals.reduce((x, y) => x + y, 0) / n) * 10) / 10 : 0;
    const masteredStudents = vals.filter((v) => v >= minMastered).length;
    return { id: oid, code: titleOf.get(oid)?.code ?? '', title: titleOf.get(oid)?.title ?? oid, questions: questions.filter((q) => q.objectiveIds?.includes(oid)).length, mastery, masteredStudents, masteredPct: pct(masteredStudents, n) };
  });
  const questionRows = questions.map((q) => ({ id: q.id, text: q.text.slice(0, 160), topic: q.topic ?? '', objectiveId: q.objectiveIds?.[0] ?? null, bloom: q.cognitiveLevel ?? null, correctPct: pct(attempts.reduce((s, a) => s + credit((a.answers as Ans[]).find((x) => x.questionId === q.id)), 0), n) }));
  const bloomRows = BLOOM.map((b) => { const qs = questionRows.filter((q) => q.bloom === b.level); return { level: b.level, label: b.label, questions: qs.length, correctPct: qs.length ? Math.round((qs.reduce((s, q) => s + q.correctPct, 0) / qs.length) * 10) / 10 : null }; });
  const levels = config.classificationLevels.map((l) => { const count = perStudent.filter((s) => s.level === l.key).length; return { key: l.key, label: l.label, min: l.min, plan: l.plan, count, pct: pct(count, n) }; });
  const missedOf = (group: typeof perStudent) => objectiveIds
    .map((oid) => ({ objectiveId: oid, title: titleOf.get(oid)?.title ?? oid, mastery: group.length ? Math.round((group.reduce((s, x) => s + x.objectives[oid], 0) / group.length) * 10) / 10 : 0 }))
    .filter((o) => o.mastery < minMastered).sort((a, b) => a.mastery - b.mastery);
  const plans = await SaPlan.find({ institutionId, assessmentId, classId }).lean();
  const groups = PLAN_KINDS.map((kind: PlanKind) => {
    const members = perStudent.filter((s) => s.plan === kind);
    const plan = plans.find((p) => p.kind === kind);
    return {
      kind, label: PLAN_LABELS[kind], levels: config.classificationLevels.filter((l) => l.plan === kind).map((l) => l.label), count: members.length, pct: pct(members.length, n),
      averageScore: members.length ? Math.round((members.reduce((s, x) => s + x.score, 0) / members.length) * 10) / 10 : null,
      students: members.map((m) => ({ id: m.id, name: m.name, className: m.className, score: m.score, level: m.level })).sort((a, b) => a.score - b.score),
      missed: missedOf(members),
      plan: plan ? { id: plan.id, status: plan.status, content: plan.content, draftedBy: plan.draftedBy, approvedAt: plan.approvedAt ?? null, updatedAt: plan.updatedAt ?? null, errorsWritten: plan.errorsWritten ?? null } : null,
    };
  });
  return {
    school: { name: school?.name ?? '', logoDataUrl: config.logoDataUrl ?? null },
    test: { id: test.id, title: test.title, subject: test.subject, questions: questions.length },
    classId, classes: [...new Set(asgs.map((a) => a.classId))].map((id) => ({ id, name: classes.get(id)?.name ?? id })),
    summary: { students: n, average: n ? Math.round((perStudent.reduce((s, x) => s + x.score, 0) / n) * 10) / 10 : null, passMark: config.passMark, passed: perStudent.filter((s) => s.score >= config.passMark).length, passPct: pct(perStudent.filter((s) => s.score >= config.passMark).length, n), masteredMin: minMastered },
    objectives: objectiveRows, missedSkills: missedOf(perStudent), questions: questionRows, bloom: bloomRows, levels, groups,
    students: perStudent.sort((a, b) => b.score - a.score),
    levelsNote: 'التقديرات وحدودها رسمية (الإجراءات التنفيذية للائحة تقويم الطالب 2025م، القاعدة الخامسة)، وربط كل تقدير بخطة قيمة افتراضية من إنارة. كلها قابلة للتعديل من المدرسة.',
  };
}
