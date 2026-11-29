import { test, expect } from '@playwright/test';
import { enaraApi, login, maintenance } from '../lib/enara';
import { saveState } from '../lib/state';

// Scenario 46: knowledge tracing Phase 1 (docs/specs/knowledge-tracing-phase1-plan.md §6), KT_ENGINE=on for LT-SCHOOL-A as on lms-test.
// A quiz answered makes ledger rows and BKT state; the session plan the tutor reads keeps the missed skill in "next" (a recent miss is
// not a review: gate 2 rule), and opens with the learned skill once forgetting has made it due; the state API shows each skill with
// its evidence. Fake data only; AI stays paused.
test.describe.configure({ mode: 'serial' });

const CLASS = 'LT-C-ENG-7A';
const STUDENT_KEY = 'lt-s-a02'; // School A, group 7A, not used by the other scenarios
const STUDENT_ID = 'LT-S-A02';
const stamp = Date.now().toString(36);
const ids: { a?: string; b?: string; assessment?: string; assignment?: string; subject?: string } = {};

const state = async (key: string, query: string) => enaraApi.get(`/api/kt/state?${query}`, await login(key));

test('setup: two objectives, a three-question quiz (two on the first, one on the second), a class assignment', async () => {
  const admin = await login('admin.a');
  await enaraApi.post(`/api/multi-class/students/${STUDENT_ID}/enrollments`, admin, { scope: 'class', targetId: CLASS }, [200, 201, 409]);
  const mk = async (code: string, title: string) => {
    const o = await enaraApi.post('/api/learning/objectives', admin, { curriculumId: 'LT-CUR-ENG-A', code, title });
    const id = (o.objective ?? o).id as string;
    await enaraApi.post(`/api/learning/objectives/${id}/approve`, admin, {});
    return id;
  };
  ids.a = await mk(`E2E-KT-A-${stamp}`, 'Use a and an');
  ids.b = await mk(`E2E-KT-B-${stamp}`, 'Use some and any');
  const as = await enaraApi.post('/api/assessments', admin, {
    title: `E2E knowledge tracing ${stamp}`, subject: 'English', assessmentKind: 'quiz', difficulty: 'Easy', duration: 10, status: 'active', lifecycle: 'published',
    maxAttempts: 1, answerReveal: 'after-submit', instructions: 'Fake e2e items.',
    questions: [
      { id: 'q1', type: 'multiple-choice', text: 'E2E: I saw ___ apple.', options: ['an', 'a', 'the', 'some'], correctAnswer: 'an', points: 1, explanation: '', objectiveIds: [ids.a] },
      { id: 'q2', type: 'multiple-choice', text: 'E2E: She is ___ engineer.', options: ['an', 'a', 'the', 'some'], correctAnswer: 'an', points: 1, explanation: '', objectiveIds: [ids.a] },
      { id: 'q3', type: 'multiple-choice', text: 'E2E: Is there ___ milk?', options: ['any', 'a', 'an', 'many'], correctAnswer: 'any', points: 1, explanation: '', objectiveIds: [ids.b] },
    ],
  });
  ids.assessment = (as.assessment ?? as).id;
  const due = new Date(Date.now() + 30 * 86_400_000).toISOString();
  ids.assignment = (await enaraApi.post('/api/assignments', admin, { classId: CLASS, assessmentId: ids.assessment, title: `E2E knowledge tracing ${stamp}`, dueAt: due, maxAttempts: 1 })).id;
  expect(ids.a && ids.b && ids.assessment && ids.assignment).toBeTruthy();
  saveState({ knowledgeTracing: ids });
});

test('a quiz answered makes ledger rows and BKT state', async () => {
  const t = await login(STUDENT_KEY);
  const a = await enaraApi.post(`/api/me/assignments/${ids.assignment}/attempts`, t, {});
  const attemptId = (a.attempt ?? a).id as string;
  await enaraApi.post(`/api/me/assignments/${ids.assignment}/attempts/${attemptId}/submit`, t, { answers: { q1: 'an', q2: 'an', q3: 'many' } });
  await expect.poll(async () => (await enaraApi.get(`/api/me/assignments/${ids.assignment}/attempts/${attemptId}/result`, t)).released, { timeout: 90_000 }).toBe(true);
  // The evidence job (as the cron runs it) turns the graded answers into evidence, then into kt ledger rows and state.
  const admin = await login('admin.a');
  const rowsOf = async (skill: string) => (await enaraApi.get(`/api/kt/evidence?learner=${STUDENT_ID}&skill=${skill}`, admin)).rows as any[];
  await expect.poll(async () => { await maintenance('POST', '/kt-process', { studentId: STUDENT_ID }); return (await rowsOf(ids.a!)).length + (await rowsOf(ids.b!)).length; }, { timeout: 60_000 }).toBe(3);
  const r = await maintenance('POST', '/kt-process', { studentId: STUDENT_ID });
  expect(r.ktStates).toBeGreaterThanOrEqual(2);
  // The subject the two skills are tracked under (objectives made without a subject are tracked under one shared id).
  const subjects = (await state('admin.a', `learner=${STUDENT_ID}`)).subjects as string[];
  for (const subj of subjects) {
    const s = await state('admin.a', `learner=${STUDENT_ID}&subject=${encodeURIComponent(subj)}`);
    if (s.skills.some((x: any) => x.skillId === ids.a)) { ids.subject = subj; break; }
  }
  expect(ids.subject).toBeTruthy();
  const ev = { rows: await rowsOf(ids.a!) };
  expect(ev.rows).toHaveLength(2);
  expect(ev.rows.every((x: any) => x.kind === 'evidence' && x.item_format === 'mcq' && x.score === 1)).toBe(true);
  expect(ev.rows[1].p_after).toBeGreaterThan(ev.rows[0].p_after);
  expect(ev.rows[0].p_before).toBeCloseTo(0.2, 6);
});

test('the state API shows each skill (state, trend, evidence link); the missed skill stays in "next", not in review', async () => {
  const s = await state('teacher.a1', `learner=${STUDENT_ID}&subject=${encodeURIComponent(ids.subject!)}`);
  const a = s.skills.find((x: any) => x.skillId === ids.a);
  const b = s.skills.find((x: any) => x.skillId === ids.b);
  expect(a).toMatchObject({ state: 'learning', evidenceCount: 2, trend: 'up', evidenceUrl: `/api/kt/evidence?learner=${STUDENT_ID}&skill=${ids.a}` });
  expect(a.pMastery).toBeGreaterThan(0.8);
  expect(b).toMatchObject({ state: 'learning', evidenceCount: 1 });
  expect(b.pMastery).toBeLessThan(0.2);
  // Review holds only due skills (nothing is due yet); the missed skill is taught as a next skill, and nothing is mastered yet.
  expect(s.plan.review).toEqual([]);
  expect(s.plan.reviewTurns).toBe(0);
  expect(s.plan.next.map((n: any) => n.skillId)).toEqual(expect.arrayContaining([ids.b]));
  // The learner reads their own state; the time preview is for staff; another school cannot read it.
  const mine = await state(STUDENT_KEY, `learner=me&subject=${encodeURIComponent(ids.subject!)}`);
  expect(mine.skills.find((x: any) => x.skillId === ids.a).state).toBe('learning');
  await expect(state(STUDENT_KEY, `learner=me&subject=${encodeURIComponent(ids.subject!)}&at=${new Date(Date.now() + 86_400_000).toISOString()}`)).rejects.toThrow(/-> 403/);
  await expect(state('admin.b', `learner=${STUDENT_ID}&subject=${encodeURIComponent(ids.subject!)}`)).rejects.toThrow(/-> (403|404)/);
});

test('forgetting: 30 days on, the learned skill is due and opens the session (review first)', async () => {
  const later = new Date(Date.now() + 30 * 86_400_000).toISOString();
  const s = await state('admin.a', `learner=${STUDENT_ID}&subject=${encodeURIComponent(ids.subject!)}&at=${later}`);
  const a = s.skills.find((x: any) => x.skillId === ids.a);
  expect(a.pMastery).toBeLessThan(0.8);
  // A reached 0.82 after two right answers, so once forgotten it is due (not merely learning).
  expect(a.state).toBe('due');
  expect(s.plan.review).toEqual(expect.arrayContaining([expect.objectContaining({ skillId: ids.a, reason: 'due' })]));
  expect(s.plan.review.some((r: any) => r.skillId === ids.b)).toBe(false); // the missed answer is older than the 14-day error window by then
});
