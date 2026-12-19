import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { aucOf, fitRaw, fitSkill, fitVersion, logLikelihood, type FitSequence } from '../../src/services/kt/fit';
import { rng } from '../../src/scripts/ktSim/hidden';
import { startDb, stopDb } from './helpers';

// Per-skill parameter fitting (docs/specs/knowledge-tracing-fit-plan.md): recovery of known parameters on synthetic BKT data,
// shrinkage and minimum evidence, a stable fit version, and the database path behind the switch.
const t0 = Date.UTC(2026, 9, 1);
function synth(p: { L0: number; T: number; S: number }, learners: number, items: number, seed: number): FitSequence[] {
  const r = rng(seed);
  return Array.from({ length: learners }, () => {
    let known = r() < p.L0;
    return Array.from({ length: items }, (_, i) => {
      const right = r() < (known ? 1 - p.S : 0.25);
      if (!known && r() < p.T) known = true;
      return { at: t0 + i * 600_000, score: right ? 1 : 0, confidence: 1, support: 0, guess: 0.25 };
    });
  });
}

describe('fitting (pure)', () => {
  it('recovers the direction of L0 and T from synthetic BKT learners, and beats the defaults on likelihood', () => {
    const easy = synth({ L0: 0.6, T: 0.25, S: 0.05 }, 150, 8, 1);
    const hard = synth({ L0: 0.05, T: 0.04, S: 0.05 }, 150, 8, 2);
    const fe = fitRaw(easy); const fh = fitRaw(hard);
    expect(fe.params.L0).toBeGreaterThan(0.4);
    expect(fh.params.L0).toBeLessThan(0.15);
    expect(fe.params.T).toBeGreaterThan(fh.params.T);
    expect(fe.logLik).toBeGreaterThan(logLikelihood(easy, { L0: 0.2, T: 0.1, S: 0.1, H: 7 }));
  });
  it('shrinks toward the defaults by n / (n + k); below nMin keeps the defaults', () => {
    const seqs = synth({ L0: 0.6, T: 0.25, S: 0.05 }, 40, 8, 3); // 320 answers
    const none = fitSkill(seqs, { k: 100, nMin: 1000 });
    expect(none.params).toEqual({ L0: 0.2, T: 0.1, S: 0.1, H: 7 });
    expect(none.weight).toBe(0);
    const f = fitSkill(seqs, { k: 320, nMin: 30 });
    expect(f.weight).toBeCloseTo(0.5, 12);
    expect(f.params.L0).toBeCloseTo((f.raw!.L0 + 0.2) / 2, 3);
  });
  it('fit version: stable for the same values and cut-off, different otherwise; AUC helper', () => {
    const p = { L0: 0.3, T: 0.1, S: 0.05, H: 7 };
    expect(fitVersion(p, '2026-11-29')).toBe(fitVersion({ ...p }, '2026-11-29'));
    expect(fitVersion(p, '2026-11-29')).not.toBe(fitVersion({ ...p, T: 0.11 }, '2026-11-29'));
    expect(aucOf([{ predicted: 0.9, correct: true }, { predicted: 0.1, correct: false }])).toBe(1);
  });
});

describe('fitted parameters through the ledger (switch fittedParams)', () => {
  const SCHOOL = 'kt-fit-school';
  type AnyModel = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  let M: AnyModel;
  let n = 0;
  const answer = async (student: string, objectiveId: string, correct: boolean, minutes: number) => {
    n += 1;
    const at = new Date(t0 + minutes * 60_000);
    await M.LearningEvent.create({ id: `fit-e-${n}`, studentId: student, institutionId: SCHOOL, type: 'question_answered', source: 'assessment', verified: true, gradedBy: 'rule', refs: {}, objectiveIds: [objectiveId], at, outcome: { correct }, processing: { evidence: 'done', attempts: 1 } });
    await M.LearningEvidence.create({ id: `fit-v-${n}`, institutionId: SCHOOL, studentId: student, objectiveId, sourceEventId: `fit-e-${n}`, evidenceType: 'independent_assessment', result: correct ? 'correct' : 'incorrect', normalizedScore: correct ? 1 : 0, assistanceLevel: 'none', reliabilityWeight: 1, evidenceVersion: 'evidence-v3', occurredAt: at, recordedAt: new Date() });
  };
  beforeAll(async () => {
    await startDb('fit');
    process.env.KT_ENGINE = 'shadow';
    M = { ...(await import('../../src/models/KtLedger')), ...(await import('../../src/models/LearningEvidence')), ...(await import('../../src/models/LearningEvent')), ...(await import('../../src/models/LearningObjective')) };
    await M.LearningObjective.create({ id: 'fk', institutionId: SCHOOL, curriculumId: 'cur-fit', code: 'fk', title: 'fk', subjectId: 'math', status: 'approved' });
  });
  afterAll(async () => { delete process.env.KT_ENGINE; delete process.env.KT_TUNING; await stopDb(); });

  it('ktFit fits from the ledger and writes kt_skill_params; with the switch on, new rows use them and record the fit version; the rebuild matches', async () => {
    const svc = await import('../../src/services/kt/ktService');
    const r = rng(9);
    for (let s = 0; s < 30; s += 1) for (let i = 0; i < 6; i += 1) await answer(`fs-${s}`, 'fk', r() < 0.85, s * 100 + i);
    for (let s = 0; s < 30; s += 1) await svc.syncLearner(`fs-${s}`, { institutionId: SCHOOL });
    const { fitFromLedger } = await import('../../src/scripts/ktFit');
    const dry = await fitFromLedger({ k: 50, nMin: 100, write: false });
    expect(dry.fitted).toBe(1);
    expect(await M.KtSkillParams.countDocuments()).toBe(0); // dry run writes nothing
    await fitFromLedger({ k: 50, nMin: 100, write: true });
    const fit = await M.KtSkillParams.findOne({ skill_id: 'fk' }).lean();
    expect(fit.L0).toBeGreaterThan(0.2); // mostly right answers from the start: a higher prior than the default
    // Switch off (default): a new learner's row uses the defaults and has no fit version.
    await answer('fs-new', 'fk', true, 9000);
    await svc.syncLearner('fs-new', { institutionId: SCHOOL });
    const off = await M.KtLedgerRow.findOne({ learner_id: 'fs-new' }).lean();
    expect(off.params.L0).toBeCloseTo(0.2, 12);
    expect(off.fit_version).toBeUndefined();
    // Switch on: the fitted parameters and their version.
    process.env.KT_TUNING = JSON.stringify({ fittedParams: true });
    await answer('fs-on', 'fk', true, 9100);
    await svc.syncLearner('fs-on', { institutionId: SCHOOL });
    const on = await M.KtLedgerRow.findOne({ learner_id: 'fs-on' }).lean();
    expect(on.params.L0).toBeCloseTo(fit.L0, 6);
    expect(on.fit_version).toBe(fit.fit_version);
    const rebuilt = await svc.ktReplay({ learnerId: 'fs-on' });
    const live = await M.KtMasteryState.findOne({ learner_id: 'fs-on' }).lean();
    expect([...rebuilt.values()][0].p_mastery).toBeCloseTo(live.p_mastery, 12);
    delete process.env.KT_TUNING;
  });
});
