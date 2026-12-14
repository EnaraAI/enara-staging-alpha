import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startDb, stopDb } from './helpers';

// SA demo (14 Dec 2026): released results become evidence for one school; learners see titles, not codes.
// - attemptEvidenceBackfill: dry run writes nothing; the run records question_answered events (live idempotency keys), evidence,
//   mastery-v1 and the KT state for that school only; a second run adds nothing; another school is untouched
// - namesForCodes / objectiveName: the study plan shows the objective's title (whole codes only)
// - topicLabel: a NAFS outcome code shows as its sub-branch name; other topics are unchanged
// Real local MongoDB, synthetic schools, no AI provider.

type Models = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let M: Models;
const SCHOOL = 'sa-demo-evidence';
const OTHER = 'sa-demo-other';

beforeAll(async () => {
  await startDb('saev');
  process.env.KT_ENGINE = 'shadow';
  process.env.KT_ENGINE_ON_SCHOOLS = SCHOOL;
  M = {
    ...(await import('../../src/models/KtLedger')),
    ...(await import('../../src/models/LearningEvidence')),
    ...(await import('../../src/models/LearningEvent')),
    ...(await import('../../src/models/LearningObjective')),
    ...(await import('../../src/models/Assessment')),
    ...(await import('../../src/models/AssessmentAttempt')),
    ...(await import('../../src/models/Institution')),
    ...(await import('../../src/models/StudentObjectiveMastery')),
  };
  await M.LearningEvent.createIndexes();
  await M.KtLedgerRow.createIndexes();
  await M.KtMasteryState.createIndexes();
  for (const id of [SCHOOL, OTHER]) {
    await M.Institution.create({ id, name: id, features: { learning_intelligence_enabled: true, mastery_tracking_enabled: true } });
    for (const k of [1, 2]) await M.LearningObjective.create({ id: `${id}-O${k}`, institutionId: id, curriculumId: `cur-${id}`, code: `SA-MATH-${k}`, title: `هدف ${k}`, status: 'approved', lessonIds: [] });
    const questions = [1, 2, 3, 4].map((q) => ({ id: `q${q}`, type: 'multiple-choice', text: `س${q}`, options: ['أ', 'ب'], correctAnswer: 'أ', points: 1, objectiveIds: [`${id}-O${q <= 2 ? 1 : 2}`] }));
    questions.push({ id: 'q5', type: 'multiple-choice', text: 'نافس', options: ['أ', 'ب'], correctAnswer: 'أ', points: 1, objectiveIds: [] });
    await M.Assessment.create({ id: `AS-${id}`, title: 'اختبار', subject: 'الرياضيات', institutionId: id, questions, createdBy: 'u', duration: 40, status: 'completed', difficulty: 'Medium' });
    for (const s of ['S1', 'S2']) {
      const answers = questions.map((q) => ({ questionId: q.id, questionText: q.text, topic: q.id === 'q5' ? '9-4-4-2-1' : 'الأعداد', studentAnswer: 'أ', correctAnswer: 'أ', isCorrect: s === 'S1' || q.id !== 'q4', points: 1, maxPoints: 1 }));
      await M.AssessmentAttempt.create({ id: `ATT-${id}-${s}`, assessmentId: `AS-${id}`, assessmentTitle: 'اختبار', subject: 'الرياضيات', studentId: `${id}-${s}`, institutionId: id, status: 'submitted', gradingStatus: 'released', answers, score: 100, submittedAt: new Date('2026-11-29T08:00:00Z'), releasedAt: new Date('2026-12-02T08:00:00Z'), startedAt: new Date('2026-11-29T07:30:00Z') });
    }
  }
}, 120_000);
afterAll(async () => { delete process.env.KT_ENGINE; delete process.env.KT_ENGINE_ON_SCHOOLS; await stopDb(); });

describe('attemptEvidenceBackfill', () => {
  it('dry run counts and writes nothing', async () => {
    const { attemptEvidenceBackfill } = await import('../../src/maintenance/attemptEvidence');
    const r = await attemptEvidenceBackfill({ institutionId: SCHOOL, dryRun: true });
    expect(r).toMatchObject({ attempts: 2, answersWithObjectives: 8, eventsExisting: 0, eventsToAdd: 8, eventsAdded: 0 });
    expect(await M.LearningEvent.countDocuments({})).toBe(0);
  });

  it('records events, evidence, mastery and KT state for that school only, resumes after a cut-off call, and is idempotent', async () => {
    const { attemptEvidenceBackfill } = await import('../../src/maintenance/attemptEvidence');
    // A call with no time left records the events only and says what is pending; the next call carries on.
    const cut = await attemptEvidenceBackfill({ institutionId: SCHOOL, dryRun: false, budgetMs: 0 });
    expect(cut).toMatchObject({ eventsAdded: 8, pending: 8, evidence: { processed: 0 } });
    const r = await attemptEvidenceBackfill({ institutionId: SCHOOL, dryRun: false });
    expect(r).toMatchObject({ eventsExisting: 8, eventsAdded: 0, pending: 0, evidence: { processed: 8, failed: 0 } });
    expect(r.after.evidenceRows).toBe(8);
    expect(r.after.masteryRows).toBe(4);
    const ev = await M.LearningEvent.findOne({ idempotencyKey: `attempt:ATT-${SCHOOL}-S1:q:q1` }).lean();
    expect(ev).toMatchObject({ type: 'question_answered', source: 'assessment', verified: true, gradedBy: 'rule', objectiveIds: [`${SCHOOL}-O1`], processing: { evidence: 'done' } });
    expect(new Date(ev.at).toISOString()).toBe('2026-11-29T08:00:00.000Z');
    expect(await M.KtMasteryState.countDocuments({ institution_id: SCHOOL })).toBe(4);
    const s1 = await M.StudentObjectiveMastery.find({ studentId: `${SCHOOL}-S1` }).lean();
    expect(s1.every((m: { masteryStatus: string }) => m.masteryStatus !== 'not_assessed')).toBe(true);
    // Another school is untouched; the NAFS item (no objectives) gives no event.
    expect(await M.LearningEvent.countDocuments({ institutionId: OTHER })).toBe(0);
    expect(await M.LearningEvent.countDocuments({ 'refs.questionId': 'q5' })).toBe(0);
    // Again: nothing new.
    const again = await attemptEvidenceBackfill({ institutionId: SCHOOL, dryRun: false });
    expect(again).toMatchObject({ eventsExisting: 8, eventsToAdd: 0, eventsAdded: 0, pending: 0, masteryRepaired: 0, evidence: { processed: 0 } });
    expect(await M.LearningEvent.countDocuments({})).toBe(8);
    expect(await M.LearningEvidence.countDocuments({})).toBe(8);
    expect(await M.KtMasteryState.countDocuments({})).toBe(4);
  }, 60_000);
});

describe('learners see names, not codes', () => {
  it('namesForCodes replaces whole codes only', async () => {
    const { namesForCodes, objectiveName } = await import('../../src/services/studyPlans');
    const names = new Map([['SA-ARB-1', 'استنتاج الفكرة الرئيسة من النص'], ['SA-ARB-10', 'هدف عشرة'], ['A', 'Expressions'], ['NO-TITLE', 'NO-TITLE']]);
    expect(namesForCodes('Next in your course: SA-ARB-1.', names)).toBe('Next in your course: استنتاج الفكرة الرئيسة من النص.');
    expect(namesForCodes('Review SA-ARB-10 then SA-ARB-1', names)).toBe('Review هدف عشرة then استنتاج الفكرة الرئيسة من النص');
    expect(namesForCodes('Review A before B: A1 and ABC stay', names)).toBe('Review Expressions before B: A1 and ABC stay');
    expect(namesForCodes('Practise NO-TITLE.', names)).toBe('Practise NO-TITLE.');
    expect(objectiveName({ code: 'SA-ARB-1', title: '  ' })).toBe('SA-ARB-1');
    expect(objectiveName({ code: 'SA-ARB-1', title: 'الأعداد الصحيحة' })).toBe('الأعداد الصحيحة');
  });

  it('topicLabel shows a NAFS outcome code as its sub-branch name', async () => {
    const { topicLabel } = await import('../../src/services/topicLabel');
    expect(topicLabel('9-4-4-2-1')).toBe('تحليل البيانات وتفسيرها');
    expect(topicLabel('9-4-1-2-2')).toBe('العمليات على الأعداد، والحس العددي');
    expect(topicLabel('9-9-9-9-9')).toBe('9-9-9-9-9');
    expect(topicLabel('مقارنة الأعداد الصحيحة')).toBe('مقارنة الأعداد الصحيحة');
    expect(topicLabel(undefined)).toBeUndefined();
  });
});
