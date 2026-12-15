import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startDb, stopDb } from './kt/helpers';

// Exam integrity, step 8 (docs/lms/ANTI_CHEAT.md "Confirmation questions"): after an unexpected_correct flag, two unseen typed
// questions on the least expected skill go into the learner's review queue; the answers are stored on the flag; at the review level
// the flag goes to the teacher only when both are wrong. On a real local MongoDB.

type Models = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let M: Models;
let C: typeof import('../src/examIntegrity/confirmation');
let review: typeof import('../src/services/reviewService');
let store: typeof import('../src/examIntegrity/flagStore');

const SCHOOL = 'CONF-1';
const STU = 'S-1';
const typed = (id: string, text: string, answer: string, objectiveIds = ['O1']) => ({ id, type: 'short-answer', text, correctAnswer: answer, objectiveIds, points: 1 });

async function flag(route: 'flag_teacher' | 'trigger_confirmation', over: { objectiveId?: string | null; attemptId?: string } = {}) {
  return store.raiseFlag({
    institutionId: SCHOOL, studentId: STU, attemptId: over.attemptId ?? 'ATT-1', assessmentId: 'FLAGGED', type: 'unexpected_correct', source: 'rules', strength: 'medium', route,
    reason: { ar: 'سبب', en: 'reason' }, detectorVersion: 'rules-v2',
    evidence: { confirm: { questions: 2, objectiveId: over.objectiveId === undefined ? 'O1' : over.objectiveId, objectiveTitle: 'M.7.1 · الكسور' } },
  });
}
const confirmationOf = async (id: string) => (await M.ExamIntegrityFlag.findOne({ id }).lean()).confirmation;

beforeAll(async () => {
  await startDb('examintegrityconfirm');
  M = { ...(await import('../src/models/Assessment')), ...(await import('../src/models/AssessmentAttempt')), ...(await import('../src/models/LearningObjective')),
    ...(await import('../src/models/ReviewItem')), ...(await import('../src/models/BankItem')), ...(await import('../src/examIntegrity/models')) };
  C = await import('../src/examIntegrity/confirmation');
  review = await import('../src/services/reviewService');
  store = await import('../src/examIntegrity/flagStore');
});
afterAll(stopDb);

beforeEach(async () => {
  for (const m of [M.Assessment, M.AssessmentAttempt, M.LearningObjective, M.ReviewItem, M.BankItem, M.ExamIntegrityFlag]) await m.deleteMany({});
  await M.LearningObjective.collection.insertOne({ id: 'O1', code: 'M.7.1', title: 'الكسور', institutionId: SCHOOL, curriculumId: 'C1', status: 'approved' });
  await M.Assessment.collection.insertMany([
    // The flagged test: its questions are never asked again (same text).
    { id: 'FLAGGED', institutionId: SCHOOL, title: 'المُنبَّه عليه', questions: [typed('q1', 'اكتب ناتج 3 × 4', '12')] },
    // A test she never took: typed questions on O1 (one repeats the flagged test's text, one is long, one is on another objective).
    { id: 'BANK-1', institutionId: SCHOOL, title: 'تمرين', questions: [
      typed('b1', 'اكتب ناتج 6 × 7', '42'), typed('b2', 'اكتب ناتج 8 × 9', '72'), typed('b3', 'اكتب ناتج 3 × 4', '12'),
      typed('b4', 'اشرح', 'x'.repeat(80)), typed('b5', 'اكتب ناتج 5 × 5', '25', ['O2']),
      { id: 'b6', type: 'multiple-choice', text: 'اختر', options: ['1', '2'], correctAnswer: '1', objectiveIds: ['O1'] },
    ] },
    // A test she took: never used.
    { id: 'TAKEN', institutionId: SCHOOL, title: 'أخذته', questions: [typed('t1', 'اكتب ناتج 2 × 9', '18'), typed('t2', 'اكتب ناتج 4 × 4', '16')] },
    // Another school's test: never used.
    { id: 'OTHER', institutionId: 'CONF-2', title: 'مدرسة أخرى', questions: [typed('o1', 'اكتب ناتج 7 × 7', '49'), typed('o2', 'اكتب ناتج 9 × 9', '81')] },
    // A draft (answers not yet checked by the teacher) and an archived test: never used.
    { id: 'DRAFT', institutionId: SCHOOL, title: 'مسودة', lifecycle: 'draft', questions: [typed('d1', 'اكتب ناتج 6 × 6', '36')] },
    { id: 'ARCH', institutionId: SCHOOL, title: 'مؤرشف', lifecycle: 'archived', questions: [typed('a1', 'اكتب ناتج 7 × 8', '56')] },
  ]);
  await M.AssessmentAttempt.collection.insertOne({ id: 'ATT-T', studentId: STU, assessmentId: 'TAKEN', institutionId: SCHOOL, status: 'submitted' });
});

describe('which questions', () => {
  it('typed, short, on the objective, from the school\'s published tests she never took; never a question of the flagged test or one already queued', async () => {
    const found = await C.confirmationCandidates({ studentId: STU, institutionId: SCHOOL, objectiveId: 'O1', assessmentId: 'FLAGGED' });
    expect(found.map((c) => c.questionId).sort()).toEqual(['b1', 'b2']);
    await M.ReviewItem.create({ id: 'r-x', studentId: STU, sourceKey: 'BANK-1:b1', question: 'اكتب ناتج 6 × 7', answer: '42', dueAt: new Date() });
    expect((await C.confirmationCandidates({ studentId: STU, institutionId: SCHOOL, objectiveId: 'O1', assessmentId: 'FLAGGED' })).map((c) => c.questionId)).toEqual(['b2']);
  });

  it('approved numeric bank items with the objective\'s code (no unit, plain number) come after', async () => {
    const bank = (id: string, over: Record<string, unknown> = {}) => ({ id, version: 1, subject: 'math', language: 'ar', curriculum: 'C1', level: '7', objective_code: 'M.7.1', type: 'numeric',
      difficulty: 2, stem: `سؤال ${id}`, answer_key: { value: 10 }, source: 'teacher', review_status: 'approved', created_by: 't', school_id: null, ...over });
    await M.BankItem.collection.insertMany([bank('k1'), bank('k2', { review_status: 'draft' }), bank('k3', { answer_key: { value: 3, unit: 'cm' } }), bank('k4', { school_id: 'CONF-2' }), bank('k5', { type: 'mcq' })]);
    const found = await C.confirmationCandidates({ studentId: STU, institutionId: SCHOOL, objectiveId: 'O1', assessmentId: 'FLAGGED' });
    expect(found.map((c) => c.questionId ?? c.bankItemId)).toEqual(['b1', 'b2', 'k1']);
    expect(found[2]).toMatchObject({ from: 'bank', answer: '10' });
  });
});

describe('sending them', () => {
  it('two review questions due now, the same pick on every run; the flag says what was sent (never why to the learner)', async () => {
    const f = await flag('flag_teacher');
    const c = (await C.startConfirmation(f.id))!;
    expect(c).toMatchObject({ state: 'sent', objectiveId: 'O1', answers: [] });
    expect(c.items).toHaveLength(2);
    const items = await M.ReviewItem.find({ studentId: STU, sourceKey: new RegExp(`^integrity-confirm:${f.id}:`) }).lean();
    expect(items.map((i: any) => i.question).sort()).toEqual(['اكتب ناتج 6 × 7', 'اكتب ناتج 8 × 9']);
    expect(items.every((i: any) => i.dueAt <= new Date() && i.topic === 'M.7.1 · الكسور')).toBe(true);
    const due = await review.listDueReviews(STU);
    expect(due).toHaveLength(2);
    expect(JSON.stringify(due)).not.toMatch(/integrity|confirm|flag/i);
    // Once per flag: a second start (the daily sweep) changes nothing.
    expect(await C.startConfirmation(f.id)).toBeNull();
    expect(await M.ReviewItem.countDocuments({ studentId: STU })).toBe(2);
    const history = (await M.ExamIntegrityFlag.findOne({ id: f.id }).lean()).history.map((h: any) => h.action);
    expect(history).toEqual(['raised', 'confirmation_sent']);
  });

  it('they come first in her review queue, even behind a backlog of older reviews', async () => {
    const old = new Date(Date.now() - 5 * 86_400_000);
    await M.ReviewItem.insertMany(Array.from({ length: 12 }, (_, i) => ({ id: `r-old-${i}`, studentId: STU, sourceKey: `TAKEN:x${i}`, question: `قديم ${i}`, answer: '1', dueAt: old })));
    const f = await flag('flag_teacher');
    await C.startConfirmation(f.id);
    const due = await review.listDueReviews(STU);
    expect(due).toHaveLength(10);
    expect(due.slice(0, 2).map((d: any) => d.question).sort()).toEqual(['اكتب ناتج 6 × 7', 'اكتب ناتج 8 × 9']);
    expect(due.slice(2).every((d: any) => d.question.startsWith('قديم'))).toBe(true);
  });

  it('too few unseen questions, or no objective: not asked, and the flag says so', async () => {
    await M.Assessment.deleteMany({ id: 'BANK-1' });
    const f = await flag('flag_teacher');
    expect(await C.startConfirmation(f.id)).toMatchObject({ state: 'skipped', why: 'too_few_questions', found: 0 });
    const g = await flag('flag_teacher', { objectiveId: null, attemptId: 'ATT-2' });
    expect(await C.startConfirmation(g.id)).toMatchObject({ state: 'skipped', why: 'no_objective' });
    expect(await M.ReviewItem.countDocuments({})).toBe(0);
  });

  it('only for unexpected_correct flags the teacher sees or that wait for it (not context signals)', async () => {
    const s = await store.raiseFlag({ institutionId: SCHOOL, studentId: STU, attemptId: 'ATT-1', assessmentId: 'FLAGGED', type: 'paste', source: 'rules', strength: 'low', route: 'signal_only',
      reason: { ar: 'سبب', en: 'reason' }, evidence: {}, detectorVersion: 'rules-v2' });
    expect(await C.startConfirmation(s.id)).toBeNull();
  });
});

describe('the answers (through the review queue)', () => {
  const answerAll = async (flagId: string, given: (q: string) => string) => {
    const items = await M.ReviewItem.find({ sourceKey: new RegExp(`^integrity-confirm:${flagId}:`) }).sort({ sourceKey: 1 }).lean();
    const out = [];
    for (const i of items) out.push(await review.answerReview(STU, i.id, given(i.answer)));
    return out;
  };

  it('both wrong at the flag level: stored as evidence, the flag stays as it is; the questions never come back', async () => {
    const f = await flag('flag_teacher');
    await C.startConfirmation(f.id);
    const res = await answerAll(f.id, () => '0');
    expect(res.every((r) => r?.correct === false && r?.nextInDays === null)).toBe(true);
    expect(await confirmationOf(f.id)).toMatchObject({ state: 'both_wrong', bothWrong: true, right: 0 });
    expect((await M.ExamIntegrityFlag.findOne({ id: f.id }).lean()).route).toBe('flag_teacher');
    expect(await review.listDueReviews(STU)).toHaveLength(0);
    // A second answer to a retired question is not taken.
    const first = await M.ReviewItem.findOne({ sourceKey: `integrity-confirm:${f.id}:1` }).lean();
    expect(await review.answerReview(STU, first.id, first.answer)).toBeNull();
    expect(await confirmationOf(f.id)).toMatchObject({ state: 'both_wrong' });
  });

  it('at the review level: hidden until both are wrong, then the teacher sees it (and its history says why)', async () => {
    const f = await flag('trigger_confirmation');
    await C.startConfirmation(f.id);
    const [one] = await answerAll(f.id, () => '0').then((r) => r.slice(0, 1));
    expect(one?.correct).toBe(false);
    const doc = await M.ExamIntegrityFlag.findOne({ id: f.id }).lean();
    expect(doc.route).toBe('flag_teacher');
    expect(doc.confirmation).toMatchObject({ state: 'both_wrong', bothWrong: true });
    expect(doc.history.map((h: any) => h.action)).toEqual(['raised', 'confirmation_sent', 'confirmation_answered', 'route_changed']);
  });

  it('at the review level, one right: stays hidden; at the flag level, one right: "not both wrong"', async () => {
    const f = await flag('trigger_confirmation');
    await C.startConfirmation(f.id);
    let n = 0;
    await answerAll(f.id, (a) => (n++ === 0 ? a : '0'));
    const doc = await M.ExamIntegrityFlag.findOne({ id: f.id }).lean();
    expect(doc.route).toBe('trigger_confirmation');
    expect(doc.confirmation).toMatchObject({ state: 'not_both_wrong', bothWrong: false, right: 1 });
  });

  it('one answered: still waiting for the other', async () => {
    const f = await flag('flag_teacher');
    await C.startConfirmation(f.id);
    const first = await M.ReviewItem.findOne({ sourceKey: `integrity-confirm:${f.id}:1` }).lean();
    await review.answerReview(STU, first.id, '0');
    expect(await confirmationOf(f.id)).toMatchObject({ state: 'sent', answers: [{ reviewItemId: first.id, correct: false }] });
  });

  it('ordinary review questions are untouched (spaced again, nothing on any flag)', async () => {
    await M.ReviewItem.create({ id: 'r-plain', studentId: STU, sourceKey: 'BANK-1:b1', question: 'اكتب ناتج 6 × 7', answer: '42', dueAt: new Date() });
    const r = await review.answerReview(STU, 'r-plain', '42');
    expect(r).toMatchObject({ correct: true });
    expect(r?.nextInDays).not.toBeNull();
  });
});
