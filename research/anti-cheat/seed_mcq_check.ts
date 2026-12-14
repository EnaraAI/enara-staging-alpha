// Would mcq_copying (pooled, as shipped in runMcq.ts) raise anything on the lms-test demo schools' seeded results? Every seeded pair is
// innocent, so any flag here is a false alarm the owner would see in the demo. Usage (from backend/): npx tsx ../research/anti-cheat/seed_mcq_check.ts
import { buildSaudiPlan } from '../../backend/src/maintenance/fullSeed/saudiPlan';
import { mcqPairs } from '../../backend/src/examIntegrity/mishkat/mcqCopying';
import { MCQ_CONFIG, poolExam, type PoolTest } from '../../backend/src/examIntegrity/mishkat/runMcq';

const plan = buildSaudiPlan(new Date());
const of = (c: string) => plan.docs.filter((d: any) => d.model === c).map((d: any) => d.doc);
const assignments = of('Assignment'); const assessments = of('Assessment'); const attempts = of('AssessmentAttempt');
console.log('assignments', assignments.length, 'assessments', assessments.length, 'attempts', attempts.length);
const byClass = new Map<string, any[]>();
for (const a of assignments) byClass.set(a.classId, [...(byClass.get(a.classId) ?? []), a]);
for (const [cls, list] of byClass) {
  const tests: PoolTest[] = list.sort((x, y) => +new Date(y.opensAt) - +new Date(x.opensAt)).slice(0, MCQ_CONFIG.poolTests).map((as) => {
    const assess = assessments.find((x: any) => x.id === as.assessmentId);
    return { assignmentId: as.id, assessmentId: as.assessmentId, title: as.title, subject: null, at: new Date(as.opensAt), questions: assess?.questions ?? [],
      attempts: attempts.filter((t: any) => t.assignmentId === as.id && t.status === 'submitted') };
  });
  const exam = poolExam(tests);
  const ok = exam.items.length >= MCQ_CONFIG.minQuestions && exam.students.length >= MCQ_CONFIG.minClassSize;
  const ps = ok ? mcqPairs(exam, MCQ_CONFIG.thresholds) : [];
  const best = [...ps].sort((a, b) => a.pAdj - b.pAdj)[0];
  console.log(cls, 'tests', tests.length, 'mcq items', exam.items.length, 'students', exam.students.length, ok ? `flagged ${ps.filter((p) => p.strength).length}, smallest p ${best?.pAdj.toExponential(2)} (same ${best?.sameWrong}/${best?.bothWrong})` : 'not judged');
}

// The E2E scenario's two extra 12-question tests for 7A maths (e2e/tests/77-exam-integrity-mcq-copying.spec.ts uses the same
// generator): with the seed's own tests, is only the copying pair raised?
export function e2eAnswers(test: number, studentIndex: number, correct: string[], opts: string[][]): string[] {
  let seed = 1000 * test + 17 * studentIndex + 3;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const ability = 0.3 + (studentIndex % 6) * 0.1;
  return correct.map((c, i) => (rnd() < ability ? c : opts[i].filter((o) => o !== c)[Math.floor(rnd() * 3)]));
}
{
  const cls = 'CLS-SA-7A-MATH';
  const list = byClass.get(cls)!;
  const base: PoolTest[] = list.map((as) => ({ assignmentId: as.id, assessmentId: as.assessmentId, title: as.title, subject: null, at: new Date(as.opensAt),
    questions: assessments.find((x: any) => x.id === as.assessmentId)?.questions ?? [], attempts: attempts.filter((t: any) => t.assignmentId === as.id) }));
  const students = Array.from({ length: 12 }, (_, i) => `STU-SA-${String(i + 1).padStart(3, '0')}`);
  for (const copy of [true, false]) {
    const extra: PoolTest[] = [1, 2, 3].map((t) => {
      const opts = Array.from({ length: 12 }, (_, i) => [`${i + 2}`, `${i + 3}`, `${i + 4}`, `${i + 5}`]);
      const correct = opts.map((o, i) => o[(i + t) % 4]);
      const answersOf = students.map((_, s) => e2eAnswers(t, s, correct, opts));
      if (copy) answersOf[7] = answersOf[6];
      return { assignmentId: `E2E${t}`, assessmentId: `E2E${t}`, title: `e2e ${t}`, subject: null, at: new Date(Date.now() - (3 - t) * 3600e3),
        questions: opts.map((o, i) => ({ id: `q${i + 1}`, type: 'multiple-choice', options: o, correctAnswer: correct[i] })),
        attempts: students.map((sid, s) => ({ id: `${t}-${sid}`, studentId: sid, assessmentId: `E2E${t}`, assignmentId: `E2E${t}`, submittedAt: new Date(), answers: answersOf[s].map((a, i) => ({ questionId: `q${i + 1}`, studentAnswer: a })) })) };
    });
    const exam = poolExam([...extra, ...base]);
    const ps = mcqPairs(exam, MCQ_CONFIG.thresholds).sort((a, b) => a.pAdj - b.pAdj);
    console.log(`e2e copy=${copy}: items ${exam.items.length}, flagged`, ps.filter((p) => p.strength).map((p) => `${p.a}-${p.b} ${p.strength} ${p.sameWrong}/${p.bothWrong} p=${p.pAdj.toExponential(1)}`),
      'next', ps.filter((p) => !p.strength).slice(0, 2).map((p) => `${p.a}-${p.b} ${p.sameWrong}/${p.bothWrong} p=${p.pAdj.toExponential(1)}`));
  }
}
