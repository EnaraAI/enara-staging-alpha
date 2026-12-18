import { test, expect } from '@playwright/test';
import { enaraApi, login, maintenance } from '../lib/enara';

// Scenario 89 (owner go, 18 Dec 2026; docs/tutor/SELF_EVOLVING_PLAN.md §2, switch selfEvolve / itemCalibration): question difficulty.
// A learner answers a three-question multiple-choice quiz (one wrong). After the nightly job (run now through the maintenance route):
//   - the assessment's results give each question its measured difficulty: with one answer it is "not measured yet" (30 needed),
//     no level and no flags;
//   - the wrong option is counted as a mistake pattern for this school (by its place, never its text), and the results show it
//     as the question's most common wrong answer;
//   - practice sets for repeated mistakes are a dry run without a cost cap.
const STUDENT = 'LT-S-A12';
const CLASS = 'LT-C-ENG-7B';
const RUN = Date.now() % 100000;
const TITLE = `Question difficulty (${RUN})`;

test.describe.serial('89 · question difficulty: measured per question after the nightly job; mistakes counted', () => {
  const st: { assessmentId?: string } = {};

  test('a learner answers a multiple-choice quiz, one answer wrong', async () => {
    const admin = await login('admin.a');
    const created = await enaraApi.post('/api/assessments', admin, {
      title: TITLE, subject: 'Mathematics', assessmentKind: 'quiz', difficulty: 'Easy', duration: 10, status: 'active', maxAttempts: 1, answerReveal: 'after-submit',
      questions: [
        { id: 'q1', type: 'multiple-choice', text: `What is 2 x 5? (${RUN})`, options: ['10', '7', '25', '3'], correctAnswer: '10', points: 1, explanation: '', difficulty: 1 },
        { id: 'q2', type: 'multiple-choice', text: `What is 9 - 4? (${RUN})`, options: ['3', '5', '13', '6'], correctAnswer: '5', points: 1, explanation: '', difficulty: 2 },
        { id: 'q3', type: 'multiple-choice', text: `What is 12 / 3? (${RUN})`, options: ['4', '9', '36', '3'], correctAnswer: '4', points: 1, explanation: '', difficulty: 3 },
      ],
    });
    st.assessmentId = (created.assessment ?? created).id;
    await enaraApi.post(`/api/assessments/${st.assessmentId}/publish`, admin, {}, [200, 201, 409]);
    await enaraApi.post(`/api/multi-class/students/${STUDENT}/enrollments`, admin, { scope: 'class', targetId: CLASS }, [200, 201, 409]);
    const asg = await enaraApi.post('/api/assignments', admin, { classId: CLASS, studentIds: [STUDENT], assessmentId: st.assessmentId, title: TITLE, dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), maxAttempts: 1, releasePolicy: 'auto' });
    const assignmentId = (asg.assignment ?? asg).id;
    const learner = await login(STUDENT.toLowerCase());
    const started = await enaraApi.post(`/api/me/assignments/${assignmentId}/attempts`, learner, {});
    await enaraApi.post(`/api/me/assignments/${assignmentId}/attempts/${started.attempt.id}/submit`, learner, { answers: { q1: '10', q2: '13', q3: '4' } });
    await expect.poll(async () => (await enaraApi.get(`/api/grading/attempts/${started.attempt.id}`, admin)).attempt.gradingStatus, { timeout: 60_000 })
      .toMatch(/^(finalized|released)$/);
  });

  test('after the nightly job, each question has its measured difficulty: one answer is "not measured yet"', async () => {
    const run = await maintenance('POST', '/self-evolve/run', { institutionId: 'LT-SCHOOL-A', jobs: ['itemCalibration', 'mistakePatterns'] });
    expect(run.itemCalibration.schoolItems).toBeGreaterThanOrEqual(3);
    const admin = await login('admin.a');
    const report = await enaraApi.get(`/api/assessments/${st.assessmentId}/attempts`, admin);
    expect(report.questions).toHaveLength(3);
    for (const q of report.questions) {
      expect(q.difficulty).toMatchObject({ questionId: q.questionId, measured: false, n: 1, level: null, flags: [], scope: 'school' });
    }
    expect(report.questions.find((q: { questionId: string }) => q.questionId === 'q2').difficulty.pValue).toBe(0);
    expect(report.questions.find((q: { questionId: string }) => q.questionId === 'q1').difficulty.pValue).toBe(1);
    // The most chosen wrong option (this school), with its own text: only for the question answered wrong.
    expect(report.questions.find((q: { questionId: string }) => q.questionId === 'q2').commonWrong).toEqual({ option: '13', learners: 1, share: 1 });
    expect(report.questions.find((q: { questionId: string }) => q.questionId === 'q1').commonWrong).toBeUndefined();
  });

  test('the wrong option is counted for this school (counts only)', async () => {
    const r = await maintenance('GET', '/self-evolve/report?institutionId=LT-SCHOOL-A');
    expect(r.mistakePatterns.schoolRows).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(r)).not.toContain(STUDENT);
  });

  test('practice sets: without a cost cap it is a dry run (a list and an estimate; no model is called)', async () => {
    const r = await maintenance('POST', '/self-evolve/practice-sets', {});
    expect(r).toMatchObject({ dryRun: true, made: [], stoppedAtCap: false });
    expect(Array.isArray(r.planned)).toBe(true);
    await expect(maintenance('POST', '/self-evolve/practice-sets', { capUsd: 500 })).rejects.toThrow(/400/);
  });
});
