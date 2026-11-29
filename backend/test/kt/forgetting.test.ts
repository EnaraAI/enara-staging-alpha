import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startDb, stopDb } from './helpers';

// Per-learner forgetting through the ledger: reviews across skills move the learner's factor, the rows record the factor used,
// and the rebuild from the ledger equals the incremental state.
describe('per-learner forgetting factor (database)', () => {
  const SCHOOL = 'kt-forget-school';
  type AnyModel = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  let M: AnyModel;
  const t0 = new Date('2026-10-01T08:00:00Z');
  const at = (d: number) => new Date(t0.getTime() + d * 86_400_000);
  let n = 0;
  const answer = async (objectiveId: string, correct: boolean, day: number) => {
    n += 1;
    await M.LearningEvent.create({ id: `fe-${n}`, studentId: 'stu-f', institutionId: SCHOOL, type: 'question_answered', source: 'assessment', verified: true, gradedBy: 'rule', refs: {}, objectiveIds: [objectiveId], at: at(day), outcome: { correct }, processing: { evidence: 'done', attempts: 1 } });
    await M.LearningEvidence.create({ id: `fev-${n}`, institutionId: SCHOOL, studentId: 'stu-f', objectiveId, sourceEventId: `fe-${n}`, evidenceType: 'independent_assessment', result: correct ? 'correct' : 'incorrect', normalizedScore: correct ? 1 : 0, assistanceLevel: 'none', reliabilityWeight: 1, evidenceVersion: 'evidence-v3', occurredAt: at(day), recordedAt: new Date() });
  };
  beforeAll(async () => {
    await startDb('forget');
    process.env.KT_ENGINE = 'shadow';
    process.env.KT_TUNING = JSON.stringify({ learnerForgetting: true });
    M = { ...(await import('../../src/models/KtLedger')), ...(await import('../../src/models/LearningEvidence')), ...(await import('../../src/models/LearningEvent')), ...(await import('../../src/models/LearningObjective')) };
    for (const id of ['fa', 'fb', 'fc']) await M.LearningObjective.create({ id, institutionId: SCHOOL, curriculumId: 'cur-f', code: id, title: id, subjectId: 'math', status: 'approved' });
  });
  afterAll(async () => { delete process.env.KT_ENGINE; delete process.env.KT_TUNING; await stopDb(); });

  it('a learner who forgets: misses on reviews of learned skills lower the factor; rows record it; the rebuild matches', async () => {
    const svc = await import('../../src/services/kt/ktService');
    // Learn three skills (four right answers each on day 0), then fail each at a review two days later.
    for (const s of ['fa', 'fb', 'fc']) for (let i = 0; i < 4; i += 1) await answer(s, true, i * 0.01);
    await svc.syncLearner('stu-f', { institutionId: SCHOOL });
    await answer('fa', false, 2); await answer('fb', false, 2.1); await answer('fc', false, 2.2);
    await svc.syncLearner('stu-f', { institutionId: SCHOOL });
    const profile = await M.KtLearnerProfile.findOne({ learner_id: 'stu-f' }).lean();
    expect(profile.reviews).toBe(3);
    expect(profile.forget_factor).toBeLessThan(0.5);
    const last = await M.KtLedgerRow.findOne({ learner_id: 'stu-f', skill_id: 'fc' }).sort({ occurred_at: -1 }).lean();
    expect(last.params.F).toBeLessThan(1); // fc's review decayed with the factor already lowered by fa and fb
    const rebuilt = await svc.ktReplay({ learnerId: 'stu-f' });
    for (const [k, doc] of rebuilt) {
      const live = await M.KtMasteryState.findOne({ learner_id: 'stu-f', skill_id: k.split('|')[1] }).lean();
      expect(doc.p_mastery).toBeCloseTo(live.p_mastery, 12);
    }
    // Shadow (the live default): the factor is learned and logged, but decisions use 1 (no F on rows).
    process.env.KT_TUNING = JSON.stringify({});
    for (const sk of ['sa', 'sb']) {
      await M.LearningObjective.create({ id: sk, institutionId: SCHOOL, curriculumId: 'cur-f', code: sk, title: sk, subjectId: 'math', status: 'approved' });
      for (let i = 0; i < 4; i += 1) await answer(sk, true, 10 + i * 0.01);
    }
    await svc.syncLearner('stu-f', { institutionId: SCHOOL });
    const before = (await M.KtLearnerProfile.findOne({ learner_id: 'stu-f' }).lean()).reviews;
    await answer('sa', false, 12); await answer('sb', false, 12.1);
    await svc.syncLearner('stu-f', { institutionId: SCHOOL });
    const shadow = await M.KtLearnerProfile.findOne({ learner_id: 'stu-f' }).lean();
    expect(shadow.reviews).toBe(before + 2);
    const sbRow = await M.KtLedgerRow.findOne({ learner_id: 'stu-f', skill_id: 'sb' }).sort({ occurred_at: -1 }).lean();
    expect(sbRow.params.F).toBeUndefined(); // not used in decisions
    process.env.KT_TUNING = JSON.stringify({ learnerForgetting: true });
    // Erasure removes the profile with the state.
    const { anonymiseKtLedger } = await import('../../src/services/kt/ktErasure');
    await anonymiseKtLedger('stu-f');
    expect(await M.KtLearnerProfile.countDocuments({ learner_id: 'stu-f' })).toBe(0);
  });
});
