import { test, expect } from '@playwright/test';
import { enaraApi, login, maintenance } from '../lib/enara';

// Scenario 88 (owner go, 18 Dec 2026; docs/tutor/SELF_EVOLVING_PLAN.md, step 1 data capture, switch selfEvolve):
//   1. An Arabic essay graded by the Mishkat stand-in waits for the teacher. The teacher changes one criterion's level with the
//      reason "too strict": a "changed" label with that reason is stored (mishkat_labels).
//   2. After release, a correction with a reason code stores a second label (stage correction).
//   3. The nightly jobs (run now through the maintenance route): question difficulty measures the school's questions,
//      the repeated-mistakes and explanation jobs run. The report holds counts only: no learner ids, no answer text.
// Nothing a student or teacher sees changes.
const STUDENT = 'LT-S-A12';
const CLASS = 'LT-C-ENG-7B';
const RUN = Date.now() % 100000;
const TITLE = `تعلّم مشكاة من المعلم (${RUN})`;
const ANSWER = 'افتتحت قناة السويس عام ١٨٦٩ وهي تصل البحر المتوسط بالبحر الأحمر، وأممتها مصر عام ١٩٥٦.';

type Level = { id: string; points: number };
type Criterion = { id: string; levels: Level[] };

test.describe.serial('88 · self-evolving capture: Mishkat labels from teacher decisions, question difficulty, mistakes, explanations', () => {
  const st: { assignmentId?: string; attemptId?: string; before?: { total: number; changed: number; correction: number; tooStrict: number } } = {};

  test('the switches are on and the report answers with counts only', async () => {
    const r = await maintenance('GET', '/self-evolve/report');
    expect(r.switches).toEqual({ mishkatLabels: true, itemCalibration: true, mistakePatterns: true, explainCards: true, mishkatCalib: true, explainReuse: true });
    st.before = { total: r.mishkatLabels.total, changed: r.mishkatLabels.changed, correction: r.mishkatLabels.byStage.correction ?? 0, tooStrict: r.mishkatLabels.byReason.too_strict ?? 0 };
  });

  test('the teacher changes a Mishkat level with a reason: a "changed" label is stored', async () => {
    const admin = await login('admin.a');
    const a = await enaraApi.post('/api/assessments', admin, {
      title: TITLE, subject: 'Social Studies', assessmentKind: 'quiz', difficulty: 'Easy', duration: 15, status: 'active', lifecycle: 'published', maxAttempts: 1, answerReveal: 'after-submit',
      questions: [{ id: 'q1', type: 'engine', text: 'اكتب فقرة عن أهمية قناة السويس معتمدًا على النص. [mishkat7b-e2e]', engine: { type: 'essay', domain: 'humanities', language: 'ar',
        source: 'افتتحت قناة السويس عام ١٨٦٩، وهي تصل البحر المتوسط بالبحر الأحمر، وقد أممتها مصر عام ١٩٥٦.', answer_key: { required_points: ['افتتحت عام ١٨٦٩', 'تصل البحر المتوسط بالبحر الأحمر', 'أممت عام ١٩٥٦'] } } }],
    });
    const assessment = a.assessment ?? a;
    await enaraApi.post(`/api/multi-class/students/${STUDENT}/enrollments`, admin, { scope: 'class', targetId: CLASS }, [200, 201, 409]);
    const asg = await enaraApi.post('/api/assignments', admin, { classId: CLASS, studentIds: [STUDENT], assessmentId: assessment.id, title: TITLE, dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), maxAttempts: 1, releasePolicy: 'auto' });
    st.assignmentId = (asg.assignment ?? asg).id;
    const student = await login(STUDENT.toLowerCase());
    const started = await enaraApi.post(`/api/me/assignments/${st.assignmentId}/attempts`, student, {});
    st.attemptId = started.attempt.id;
    await enaraApi.post(`/api/me/assignments/${st.assignmentId}/attempts/${st.attemptId}/submit`, student, { answers: { q1: ANSWER } });
    let review: any;
    await expect.poll(async () => { review = await enaraApi.get(`/api/grading/attempts/${st.attemptId}`, admin); return review.attempt.gradingStatus; }, { timeout: 60_000 }).toBe('needs_review');
    const item = review.items[0];
    const current = item.answer.criterionScores as { criterionId: string; levelId: string }[];
    const criteria = (item.question.rubric?.criteria ?? []) as Criterion[];
    expect(criteria.length).toBeGreaterThan(0);
    // One criterion moved up a level (or down, if it is already at the top): another level, so the teacher must give a reason.
    const first = criteria[0];
    const curIx = first.levels.findIndex((l) => l.id === current.find((c) => c.criterionId === first.id)?.levelId);
    const nextIx = curIx + 1 < first.levels.length ? curIx + 1 : curIx - 1;
    const criterionScores = current.map(({ criterionId, levelId }) => ({ criterionId, levelId: criterionId === first.id ? first.levels[nextIx].id : levelId }));
    // Without a reason it is refused (unchanged rule), with one it is stored.
    await enaraApi.put(`/api/grading/attempts/${st.attemptId}/answers/q1`, admin, { criterionScores }, [400]);
    await enaraApi.put(`/api/grading/attempts/${st.attemptId}/answers/q1`, admin, { criterionScores, reasonCode: 'too_strict' });
    const r = await maintenance('GET', '/self-evolve/report');
    expect(r.mishkatLabels.total).toBe(st.before!.total + 1);
    expect(r.mishkatLabels.changed).toBe(st.before!.changed + 1);
    expect(r.mishkatLabels.byReason.too_strict).toBe(st.before!.tooStrict + 1);
    // Counts only: no learner id, no answer text in the report.
    const text = JSON.stringify(r);
    expect(text).not.toContain(STUDENT);
    expect(text).not.toContain('قناة السويس');
  });

  test('a correction after release with a reason code is a label too (stage correction)', async () => {
    const admin = await login('admin.a');
    await enaraApi.post(`/api/grading/attempts/${st.attemptId}/finalize`, admin, {});
    const after = await enaraApi.get(`/api/grading/attempts/${st.attemptId}`, admin);
    if (after.attempt.gradingStatus !== 'released') await enaraApi.post(`/api/grading/attempts/${st.attemptId}/release`, admin, {});
    const max = after.items[0].answer.maxPoints as number;
    // A bad reason code is refused; a good one is stored.
    await enaraApi.post(`/api/grading/attempts/${st.attemptId}/correct`, admin, { questionId: 'q1', points: max, reason: 'تصحيح بعد المراجعة', reasonCode: 'nope' }, [400]);
    await enaraApi.post(`/api/grading/attempts/${st.attemptId}/correct`, admin, { questionId: 'q1', points: max, reason: 'تصحيح بعد المراجعة', reasonCode: 'too_strict' });
    const r = await maintenance('GET', '/self-evolve/report');
    expect(r.mishkatLabels.byStage.correction).toBe(st.before!.correction + 1);
  });

  test('the per-school calibration job fits a table from the labels; with fewer than 50 it stays off (Mishkat\'s levels unchanged)', async () => {
    const res = await maintenance('POST', '/self-evolve/run', { institutionId: 'LT-SCHOOL-A', jobs: ['mishkatCalibration'] });
    expect(res.mishkatCalibration).toMatchObject({ dryRun: false });
    expect(res.mishkatCalibration.groups).toBeGreaterThanOrEqual(1);
    expect(res.mishkatCalibration.active).toBe(0);
    const r = await maintenance('GET', '/self-evolve/report?institutionId=LT-SCHOOL-A');
    expect(r.mishkatCalibration.active).toBe(0);
    expect(r.mishkatCalibration.tables).toBeGreaterThanOrEqual(1);
  });

  test('the nightly jobs run: question difficulty measures this school\'s questions; mistakes and explanations run', async () => {
    const res = await maintenance('POST', '/self-evolve/run', { institutionId: 'LT-SCHOOL-A' });
    expect(res.itemCalibration).toMatchObject({ dryRun: false });
    expect(res.itemCalibration.schoolItems).toBeGreaterThan(0);
    expect(res.itemCalibration.answers).toBeGreaterThan(0);
    expect(res.mistakePatterns).toMatchObject({ dryRun: false });
    expect(res.explainEvents).toMatchObject({ dryRun: false });
    const r = await maintenance('GET', '/self-evolve/report?institutionId=LT-SCHOOL-A');
    expect(r.itemCalibration.schoolItems).toBeGreaterThan(0);
    expect(Object.keys(r.lastRuns)).toEqual(expect.arrayContaining(['itemCalibration', 'mistakePatterns', 'explainEvents']));
    // A job name that does not exist is refused.
    await expect(maintenance('POST', '/self-evolve/run', { jobs: ['everything'] })).rejects.toThrow(/400/);
  });
});
