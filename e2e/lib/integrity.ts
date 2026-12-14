import { expect, type Page } from '@playwright/test';
import { enaraApi } from './enara';

// Exam integrity scenarios (76, 78; docs/lms/ANTI_CHEAT.md): a learner who is weak on one objective, then a test of typed answers
// on it. unexpected_correct needs at least 10 questions that cannot be guessed and a level before the test from 3+ pieces of
// evidence: five failed two-question quizzes give ten, and three of four give twelve (with fewer assignments in the class).

export const SA_MATHS = { subject: 'الرياضيات', curriculumId: 'CUR-SA-MATH' };

/** A published maths quiz set to one learner of one class; returns the assignment id. */
export async function assignQuiz(teacher: string, opts: { title: string; classId: string; studentId: string; objectiveId: string; questions: Record<string, unknown>[] }) {
  const created = await enaraApi.post('/api/assessments', teacher, {
    title: opts.title, ...SA_MATHS, assessmentKind: 'quiz', difficulty: 'Easy', duration: 20, status: 'active', maxAttempts: 1, answerReveal: 'after-submit',
    instructions: 'اختبار قصير لسيناريو الاختبار الآلي.', questions: opts.questions.map((q) => ({ points: 1, explanation: '', objectiveIds: [opts.objectiveId], ...q })),
  });
  const assessmentId = (created.assessment ?? created).id as string;
  await enaraApi.post(`/api/assessments/${assessmentId}/publish`, teacher, {});
  const asg = await enaraApi.post('/api/assignments', teacher, {
    classId: opts.classId, studentIds: [opts.studentId], assessmentId, title: opts.title, dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), maxAttempts: 1, releasePolicy: 'auto',
  });
  return { assessmentId, assignmentId: (asg.assignment ?? asg).id as string };
}

/** A fresh objective of the maths curriculum (no earlier evidence), approved. */
export async function freshObjective(director: string, code: string, title: string): Promise<string> {
  const o = await enaraApi.post('/api/learning/objectives', director, { curriculumId: SA_MATHS.curriculumId, code, title });
  const objectiveId = (o.objective ?? o).id as string;
  await enaraApi.post(`/api/learning/objectives/${objectiveId}/approve`, director, {});
  return objectiveId;
}

/** Short quizzes on the objective, every answer wrong (submitted through the API as the app does), graded and released. Five of two
 *  questions by default; score_jump needs 3 earlier tests. Fewer, longer quizzes give the same evidence with fewer assignments in
 *  the class (mcq_copying pools a class's newest assignments, so specs keep their single-learner quizzes few). */
export async function failQuizzes(teacher: string, student: string, opts: { classId: string; studentId: string; objectiveId: string; stamp: number | string; quizzes?: number; perQuiz?: number }) {
  const quizzes = opts.quizzes ?? 5;
  const perQuiz = opts.perQuiz ?? 2;
  for (let i = 1; i <= quizzes; i++) {
    const { assignmentId } = await assignQuiz(teacher, {
      title: `تمرين ${i} (${opts.stamp})`, classId: opts.classId, studentId: opts.studentId, objectiveId: opts.objectiveId,
      questions: Array.from({ length: perQuiz }, (_, k) => {
        const a = i + 2; const b = k + 3;
        return { id: `q${k + 1}`, type: 'multiple-choice', text: `كم يساوي ${a} × ${b}؟`, options: [String(a * b), '1', '2', '0'], correctAnswer: String(a * b), difficulty: 2 };
      }),
    });
    const started = await enaraApi.post(`/api/me/assignments/${assignmentId}/attempts`, student, {});
    const attemptId = (started.attempt ?? started).id as string;
    const answers = Object.fromEntries(Array.from({ length: perQuiz }, (_, k) => [`q${k + 1}`, String((k % 2) + 1)]));
    await enaraApi.post(`/api/me/assignments/${assignmentId}/attempts/${attemptId}/submit`, student, { answers });
    await expect.poll(async () => (await enaraApi.get(`/api/me/assignments/${assignmentId}/attempts/${attemptId}/result`, student)).released, { timeout: 90_000 }).toBe(true);
  }
}

/** Ten typed questions (q1-q10, "write the product in digits"), and their right answers. */
export const TYPED = Array.from({ length: 10 }, (_, i) => {
  const a = i + 3;
  const b = (i % 4) + 6;
  return { id: `q${i + 1}`, type: 'short-answer', text: `اكتب ناتج ${a} × ${b} بالأرقام.`, correctAnswer: String(a * b), difficulty: 2 };
});

/** Types every right answer into the test page (the questions above). */
export async function typeRightAnswers(page: Page) {
  for (const q of TYPED) await page.locator(`fieldset[data-integrity-q="${q.id}"] textarea`).fill(q.correctAnswer);
}
