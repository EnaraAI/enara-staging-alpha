// mcq_copying's class pool (backend/src/examIntegrity/mishkat/runMcq.ts classPool): assignments that can never be a class test
// (single-learner, drafts, spoken exams) are filtered out BEFORE the newest-first limit, so a run of them cannot push the class's
// real tests out of the pool (track A's finding, 15 Dec 2026). Real local MongoDB, synthetic class.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startDb, stopDb } from './kt/helpers';

type Models = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let M: Models;
const SCHOOL = 'POOL-SCHOOL';
const CLASS = 'POOL-CLASS';
const day = (d: number) => new Date(Date.UTC(2026, 11, 14) - d * 86_400_000);
const MCQ = [{ id: 'q1', type: 'multiple-choice', text: 'x', options: ['a', 'b', 'c', 'd'], correctAnswer: 'a' }];

async function assignment(id: string, opensDaysAgo: number, extra: Record<string, unknown> = {}, takers = ['s1', 's2', 's3']) {
  await M.Assignment.collection.insertOne({ id, institutionId: SCHOOL, classId: CLASS, assessmentId: 'AS-MCQ', title: id, opensAt: day(opensDaysAgo), state: 'published', ...extra });
  await M.AssessmentAttempt.collection.insertMany(takers.map((s, i) => ({ id: `${id}-${s}-${i}`, studentId: s, institutionId: SCHOOL, assessmentId: 'AS-MCQ', assignmentId: id, status: 'submitted', submittedAt: day(opensDaysAgo), answers: [{ questionId: 'q1', studentAnswer: 'b' }] })));
}

describe('mcq_copying class pool', () => {
  beforeAll(async () => {
    await startDb('examintegritypool');
    M = { ...(await import('../src/models/AssessmentAttempt')), ...(await import('../src/models/Assignment')), ...(await import('../src/models/Assessment')) };
    await M.Assessment.collection.insertOne({ id: 'AS-MCQ', title: 'Quiz', subject: 'Maths', questions: MCQ });
    // The class's three real tests, the oldest assignments.
    for (const [i, d] of [30, 31, 32].entries()) await assignment(`REAL-${i}`, d);
    await assignment('REAL-EMPTY-LIST', 33, { studentIds: [] }); // an empty list means the whole class
    // 50 newer assignments that can never be a class test.
    for (let i = 0; i < 20; i++) await assignment(`SOLO-${i}`, 1 + i * 0.1, { studentIds: ['s1'] }, ['s1', 's1']);
    for (let i = 0; i < 15; i++) await assignment(`DRAFT-${i}`, 3 + i * 0.1, { state: 'draft' });
    for (let i = 0; i < 15; i++) await assignment(`TALK-${i}`, 5 + i * 0.1, { format: 'english_conversation' });
    await assignment('ONE-TAKER', 7, {}, ['s1', 's1']); // whole class, but one student took it twice
  }, 120_000);
  afterAll(async () => { await stopDb(); });

  it('keeps the real tests when newer single-learner, draft and spoken assignments outnumber the old limit', async () => {
    const { classPool } = await import('../src/examIntegrity/mishkat/runMcq');
    const pool = await classPool(CLASS, SCHOOL);
    expect(pool.map((t) => t.assignmentId)).toEqual(['REAL-0', 'REAL-1', 'REAL-2', 'REAL-EMPTY-LIST']);
  });

  it('the database filter leaves out exactly the assignments that can never be a class test', async () => {
    const { poolCandidateFilter } = await import('../src/examIntegrity/mishkat/runMcq');
    const ids: string[] = (await M.Assignment.find(poolCandidateFilter(CLASS, SCHOOL)).select('id').lean()).map((a: { id: string }) => a.id).sort();
    expect(ids).toEqual(['ONE-TAKER', 'REAL-0', 'REAL-1', 'REAL-2', 'REAL-EMPTY-LIST']);
  });
});
