import { test, expect } from '@playwright/test';
import { enaraApi, login } from '../lib/enara';

// Scenario 63 (switch mishkat7b, as on lms-test): Mishkat7B, the ALLaM-7B grader, scores an essay through the real grading path, with
// the E2E stand-in in place of the Modal service (backend/src/maintenance/mishkat7bMock.ts; it grades only questions marked
// [mishkat7b-e2e]: each criterion its top level with confidence 0.9, mechanics its lowest level with confidence 0.3).
// The E2E stack has no v3b model (AI stays paused), so this is the "v3b unavailable" path: Mishkat7B's confident levels stand, the
// low-confidence criterion scores 0 with its reason, and the answer waits for the teacher (flagged, no feedback written).
//   1. A student opens the assignment (the warm-up is sent) and submits a quiz: one choice item (code) and one marked essay.
//   2. The attempt waits for the teacher: the essay has Mishkat7B's scores, engine mishkat@e2e-mock; the learner sees no score.
//   3. Changing Mishkat7B's score needs a reason code; the teacher approves with one change, finalizes and releases.
//   4. The learner sees the final grade.
const STUDENT = 'LT-S-A12';
const CLASS = 'LT-C-ENG-7B';
const RUN = Date.now();
const TITLE = `E2E Mishkat7B essay ${RUN}`;
const ENGINE = 'mishkat@e2e-mock';

test.describe.serial('63 · Mishkat7B grades an essay (stand-in service); the teacher approves before release', () => {
  const st: { assignmentId?: string; attemptId?: string } = {};

  test('the student submits; the essay has Mishkat7B\'s levels (low confidence on mechanics), flagged for the teacher, no score shown', async () => {
    const admin = await login('admin.a');
    const a = await enaraApi.post('/api/assessments', admin, {
      title: TITLE, subject: 'English', assessmentKind: 'quiz', difficulty: 'Easy', duration: 15, status: 'active', lifecycle: 'published', maxAttempts: 1, answerReveal: 'after-submit',
      questions: [
        { id: 'q1', type: 'engine', text: 'The Sun is a star.', points: 1, engine: { type: 'true_false', language: 'en', answer_key: { value: true } } },
        { id: 'q2', type: 'engine', text: 'Write 3-4 sentences about your school. [mishkat7b-e2e]', engine: { type: 'essay', domain: 'language', language: 'en' } },
      ],
    });
    const assessment = a.assessment ?? a;
    expect(assessment.questions[1].rubric.criteria.map((c: { id: string }) => c.id)).toEqual(['task_completion', 'grammar_accuracy', 'vocabulary_range', 'organisation', 'mechanics']);
    await enaraApi.post(`/api/multi-class/students/${STUDENT}/enrollments`, admin, { scope: 'class', targetId: CLASS }, [200, 201, 409]);
    const asg = await enaraApi.post('/api/assignments', admin, { classId: CLASS, studentIds: [STUDENT], assessmentId: assessment.id, title: TITLE, dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), maxAttempts: 1, releasePolicy: 'auto' });
    st.assignmentId = (asg.assignment ?? asg).id;
    const student = await login(STUDENT.toLowerCase());
    await enaraApi.get(`/api/me/assignments/${st.assignmentId}`, student); // opening it sends the warm-up (fire-and-forget)
    const started = await enaraApi.post(`/api/me/assignments/${st.assignmentId}/attempts`, student, {});
    st.attemptId = started.attempt.id;
    await enaraApi.post(`/api/me/assignments/${st.assignmentId}/attempts/${st.attemptId}/submit`, student, {
      answers: { q1: 'true', q2: 'My school is big and green. We have a library and a football field. My teachers are kind and I like science.' },
    });
    let review: any;
    await expect.poll(async () => { review = await enaraApi.get(`/api/grading/attempts/${st.attemptId}`, admin); return review.attempt.gradingStatus; }, { timeout: 60_000 }).toBe('needs_review');
    const essay = review.items.find((i: any) => i.question.id === 'q2').answer;
    expect(essay).toMatchObject({ points: 8, flagged: true, needsReview: true, flagReasons: ['model_unavailable'], engine: ENGINE, grader: `mishkat:${ENGINE}`, mishkat: { status: 'used', version: ENGINE } });
    const byCode = Object.fromEntries(essay.criteria.map((c: any) => [c.code, c]));
    for (const c of ['task_completion', 'grammar_accuracy', 'vocabulary_range', 'organisation']) expect(byCode[c]).toMatchObject({ points: 2, max: 2, scoredBy: 'mishkat', rule: ENGINE });
    expect(byCode.mechanics).toMatchObject({ points: 0, reason: 'mishkat_low_conf_no_v3b' });
    const mine = await enaraApi.get(`/api/me/assignments/${st.assignmentId}`, student);
    expect(JSON.stringify(mine.attempts ?? mine)).not.toMatch(/"score":\s*\d/);
  });

  test('changing Mishkat7B\'s score needs a reason code; the teacher approves with one change, finalizes and releases', async () => {
    const admin = await login('admin.a');
    const levels = { task_completion: 'p2', grammar_accuracy: 'p2', vocabulary_range: 'p2', organisation: 'p2', mechanics: 'p1' };
    const criterionScores = Object.entries(levels).map(([criterionId, levelId]) => ({ criterionId, levelId }));
    const noReason = await enaraApi.put(`/api/grading/attempts/${st.attemptId}/answers/q2`, admin, { criterionScores, feedback: 'Clear and well organised.' }).then(() => 'accepted', (e: Error) => String(e));
    expect(noReason).toMatch(/400|REASON_REQUIRED|reason/i);
    const scored = await enaraApi.put(`/api/grading/attempts/${st.attemptId}/answers/q2`, admin, { criterionScores, reasonCode: 'too_strict', feedback: 'Clear and well organised. Check capital letters.' });
    expect(scored.answer).toMatchObject({ points: 9, flagged: false, grader: 'teacher' });
    await enaraApi.post(`/api/grading/attempts/${st.attemptId}/finalize`, admin, {});
    const after = await enaraApi.get(`/api/grading/attempts/${st.attemptId}`, admin);
    if (after.attempt.gradingStatus !== 'released') await enaraApi.post(`/api/grading/attempts/${st.attemptId}/release`, admin, {});
    const done = await enaraApi.get(`/api/grading/attempts/${st.attemptId}`, admin);
    expect(done.attempt).toMatchObject({ gradingStatus: 'released', totalPoints: 10, maxPoints: 11 });
  });

  test('the learner sees the final grade and the teacher\'s feedback', async () => {
    const student = await login(STUDENT.toLowerCase());
    const mine = await enaraApi.get(`/api/me/assignments/${st.assignmentId}`, student);
    const result = (mine.attempts ?? []).find((t: { attemptId: string }) => t.attemptId === st.attemptId);
    expect(result).toMatchObject({ released: true, score: 91 });
    expect(JSON.stringify(result)).toContain('Check capital letters');
  });
});

// Switch mishkat7bSource (on in this stack only; off on lms-test until the source-grounded model passes its bar): a humanities essay is
// judged against its passage, and the passage goes to Mishkat7B with the request (the stand-in names the source kind in each reason).
test.describe.serial('63b · Mishkat7B grades a humanities essay against its passage (switch mishkat7bSource)', () => {
  test('the passage is sent; Mishkat7B\'s levels stand; the answer waits for the teacher', async () => {
    const admin = await login('admin.a');
    const title = `E2E Mishkat7B source ${RUN}`;
    const a = await enaraApi.post('/api/assessments', admin, {
      title, subject: 'Social Studies', assessmentKind: 'quiz', difficulty: 'Easy', duration: 15, status: 'active', lifecycle: 'published', maxAttempts: 1, answerReveal: 'after-submit',
      questions: [{ id: 'q1', type: 'engine', text: 'اكتب فقرة عن أهمية قناة السويس معتمدًا على النص. [mishkat7b-e2e]', engine: { type: 'essay', domain: 'humanities', language: 'ar',
        source: 'افتتحت قناة السويس عام ١٨٦٩، وهي تصل البحر المتوسط بالبحر الأحمر، وقد أممتها مصر عام ١٩٥٦.', answer_key: { required_points: ['افتتحت عام ١٨٦٩', 'تصل البحر المتوسط بالبحر الأحمر', 'أممت عام ١٩٥٦'] } } }],
    });
    const assessment = a.assessment ?? a;
    const max = assessment.questions[0].points;
    await enaraApi.post(`/api/multi-class/students/${STUDENT}/enrollments`, admin, { scope: 'class', targetId: CLASS }, [200, 201, 409]);
    const asg = await enaraApi.post('/api/assignments', admin, { classId: CLASS, studentIds: [STUDENT], assessmentId: assessment.id, title, dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), maxAttempts: 1, releasePolicy: 'auto' });
    const assignmentId = (asg.assignment ?? asg).id;
    const student = await login(STUDENT.toLowerCase());
    const started = await enaraApi.post(`/api/me/assignments/${assignmentId}/attempts`, student, {});
    const attemptId = started.attempt.id;
    await enaraApi.post(`/api/me/assignments/${assignmentId}/attempts/${attemptId}/submit`, student, { answers: { q1: 'افتتحت قناة السويس عام ١٨٦٩ وهي تصل البحر المتوسط بالبحر الأحمر، وأممتها مصر عام ١٩٥٦، ولذلك هي مهمة للتجارة.' } });
    let review: any;
    await expect.poll(async () => { review = await enaraApi.get(`/api/grading/attempts/${attemptId}`, admin); return review.attempt.gradingStatus; }, { timeout: 60_000 }).toBe('needs_review');
    const essay = review.items[0].answer;
    expect(essay).toMatchObject({ points: max, flagged: true, engine: ENGINE, grader: `mishkat:${ENGINE}` });
    expect(essay.criteria.length).toBeGreaterThan(0);
    for (const c of essay.criteria) expect(c).toMatchObject({ scoredBy: 'mishkat', reason: 'تحقّق هذا المعيار في الإجابة (بديل الاختبار). (المصدر: النص)' }); // reasons in the answer's language, like the real service
  });
});
