import { test, expect } from '@playwright/test';
import { enaraApi, maintenance } from '../lib/enara';
import { secrets } from '../lib/env';

// Scenario 79: exam integrity, track B step 5: mcq_copying pooled over a class's tests (backend/src/examIntegrity/mishkat/runMcq.ts;
// numbers in docs/lms/ANTI_CHEAT_ACCURACY.md). The Saudi demo school has exam integrity on (docker-compose.yml).
// The maths teacher of 7A gives three 12-question multiple-choice tests to the 12 learners of 7A. Each learner answers on their own
// (right with their own level, wrong answers spread over the wrong options), except two who sit together and hand in the same answers
// on all three tests. Then the daily job runs, the way lms-test-daily.yml calls it.
// Checks: the job pools the class's tests (the three new ones and the seed's own two); exactly the two copying learners are flagged,
// high, on their latest attempt, each pointing at the other in the evidence and naming no one in the reason, which is in fusha and in
// English; no other pair of 7A (the seed's innocent results included) is flagged; running the job again changes nothing.
const SCHOOL_EMAIL = (local: string) => `${local}@riyadh.school.enara.app`;
const MATHS = SCHOOL_EMAIL('noura.alotaibi');
const CLASS = 'CLS-SA-7A-MATH';
const STUDENTS = Array.from({ length: 12 }, (_, i) => ({ id: `STU-SA-${String(i + 1).padStart(3, '0')}`, email: SCHOOL_EMAIL(`student${String(i + 1).padStart(2, '0')}`) }));
const COPIER = 7; // STU-SA-008 hands in the answers of STU-SA-007 (index 6)
const SOURCE = 6;
const STAMP = Date.now() % 100000;

/** One learner's answers to one test: right with their level, otherwise one of the three wrong options (research/anti-cheat/
 * seed_mcq_check.ts runs the same generator against the seed: only the copying pair is raised). */
function answersOf(test: number, studentIndex: number, correct: string[], opts: string[][]): string[] {
  let seed = 1000 * test + 17 * studentIndex + 3;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const ability = 0.3 + (studentIndex % 6) * 0.1;
  return correct.map((c, i) => (rnd() < ability ? c : opts[i].filter((o) => o !== c)[Math.floor(rnd() * 3)]));
}

const tokens = new Map<string, string>();
async function token(email: string): Promise<string> {
  const known = tokens.get(email);
  if (known) return known;
  const r = await enaraApi.post<{ token: string }>('/api/auth/login', '', { email, password: secrets.enaraPassword });
  tokens.set(email, r.token);
  return r.token;
}
const job = () => enaraApi.post('/api/exam-integrity-jobs/mishkat', secrets.maintenanceToken, {});
const flags = () => enaraApi.get(`/api/exam-integrity-jobs/mishkat/flags?classId=${CLASS}`, secrets.maintenanceToken).then((r: any) => r.flags as any[]);

test.describe.serial('79 · exam integrity: identical wrong answers over a class\'s tests (mcq_copying)', () => {
  const latestAttempt = new Map<string, string>();

  test('three multiple-choice tests for 7A; every learner answers; two hand in the same answers', async () => {
    test.setTimeout(420_000);
    await maintenance('POST', '/full-seed', { action: 'run-saudi', password: secrets.enaraPassword });
    const teacher = await token(MATHS);
    for (const t of [1, 2, 3]) {
      const opts = Array.from({ length: 12 }, (_, i) => [`${i + 2}`, `${i + 3}`, `${i + 4}`, `${i + 5}`]);
      const correct = opts.map((o, i) => o[(i + t) % 4]);
      const title = `اختبار قصير ${t}: الأعداد (${STAMP})`;
      const created = await enaraApi.post('/api/assessments', teacher, {
        title, subject: 'الرياضيات', curriculumId: 'CUR-SA-MATH', assessmentKind: 'quiz', difficulty: 'Easy', duration: 15, status: 'active', maxAttempts: 1, answerReveal: 'after-submit',
        instructions: 'اختبار قصير لسيناريو الاختبار الآلي.',
        questions: opts.map((o, i) => ({ id: `q${i + 1}`, type: 'multiple-choice', text: `السؤال ${i + 1}: اختر العدد الصحيح.`, options: o, correctAnswer: correct[i], points: 1, explanation: '' })),
      });
      const assessmentId = (created.assessment ?? created).id as string;
      await enaraApi.post(`/api/assessments/${assessmentId}/publish`, teacher, {});
      const asg = await enaraApi.post('/api/assignments', teacher, { classId: CLASS, studentIds: STUDENTS.map((s) => s.id), assessmentId, title, dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), maxAttempts: 1, releasePolicy: 'auto' });
      const sheets = STUDENTS.map((_, s) => answersOf(t, s, correct, opts));
      sheets[COPIER] = sheets[SOURCE];
      for (const [s, st] of STUDENTS.entries()) {
        const learner = await token(st.email);
        const started = await enaraApi.post(`/api/me/assignments/${asg.id}/attempts`, learner, {});
        const answers = Object.fromEntries(sheets[s].map((a, i) => [`q${i + 1}`, a]));
        await enaraApi.post(`/api/me/assignments/${asg.id}/attempts/${started.attempt.id}/submit`, learner, { answers });
        latestAttempt.set(st.id, started.attempt.id);
      }
    }
  });

  test('the daily job flags exactly the copying pair, high, with the reason in fusha and English and the partner in the evidence', async () => {
    test.setTimeout(180_000);
    const run = await job();
    expect(run.mcq_copying.failed).toBe(0);
    expect(run.mcq_copying.judged).toBeGreaterThanOrEqual(1);
    // semantic_similarity runs in the same job; the E2E stack has no embedding service, so it says so and raises nothing.
    expect(run.semantic_similarity).toMatchObject({ notConfigured: true, raised: 0, failed: 0 });
    const list = await flags();
    const a = STUDENTS[SOURCE].id; const b = STUDENTS[COPIER].id;
    expect(list.map((f) => f.studentId).sort()).toEqual([a, b].sort());
    for (const f of list) {
      expect(f).toMatchObject({ type: 'mcq_copying', source: 'mishkat', strength: 'high', status: 'new', detectorVersion: 'mcq-joint-pool-v1' });
      expect(f.attemptId).toBe(latestAttempt.get(f.studentId));
      expect(f.evidence.partnerStudentId).toBe(f.studentId === a ? b : a);
      expect(f.evidence.pooledTests.length).toBeGreaterThanOrEqual(4); // the three new tests and the seed's own
      expect(f.evidence.sameWrongQuestions.length).toBeGreaterThanOrEqual(5);
      expect(f.reason.ar).toMatch(/^تطابقت إجاباته الخاطئة مع إجابات أحد زملاء الصف في \d+ (أسئلة|سؤالًا) من أصل \d+ سؤالًا من أسئلة الاختيار من متعدد التي أجاب عنها كلاهما، في آخر \d+ اختبارات للصف\. واحتمال حدوث هذا التطابق مصادفةً أقل من 1 في [\d,]+\.$/);
      expect(f.reason.en).toMatch(/^Gave the same wrong answer as a classmate on \d+ of the \d+ multiple-choice questions both answered in the class's last \d+ tests\. The chance of this by coincidence is below 1 in [\d,]+\.$/);
      // No learner is named in the reason (the teacher sees the partner from the evidence).
      for (const st of STUDENTS) { expect(f.reason.ar).not.toContain(st.id); expect(f.reason.en).not.toContain(st.id); }
    }
  });

  test('running the job again changes nothing (one flag per attempt, updated in place)', async () => {
    const before = await flags();
    const run = await job();
    expect(run.mcq_copying.failed).toBe(0);
    const after = await flags();
    expect(after.length).toBe(before.length);
    expect(after.map((f) => `${f.studentId}:${f.strength}`).sort()).toEqual(before.map((f) => `${f.studentId}:${f.strength}`).sort());
  });

  test('without the token the job answers 401', async () => {
    await expect(enaraApi.post('/api/exam-integrity-jobs/mishkat', 'not-the-token', {})).rejects.toThrow(/401/);
  });
});
