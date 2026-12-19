import { afterEach, describe, expect, it } from 'vitest';
import { engineV2 } from '../src/services/engineV2';
import {
  auc, betaCdf, betaQuantile, BLEND, blendP, calibrationStats, clipLogit, COLD_GLOBAL_ACCURACY, decayTo, earlyWarning, ITEM_RATE, itemKt,
  ktCorrect, levelFromKt, levelNoEvidence, normaliseWeights, outcomeLevel, percentile, predictScore, runningLevel, sampleBeta, seededRng,
  skillRange, smoothedRate, strengthOf, type PredItem, type SkillLevel,
} from '../src/services/prediction/predictMath';
import { candidateKeys, ckKeyOf, joinLinks, normaliseText, textHashOf } from '../src/services/prediction/outcomeKeys';
import { actualOf, itemsFromQuestions, freezePredictionSafely } from '../src/services/prediction/predictionService';

// Prediction (docs/tutor/PREDICTION_PLAN.md option (a)): the pure math, the item builder and the outcome-key join. No database.

const prev = process.env.ENARA_ENGINE_V2;
afterEach(() => { process.env.ENARA_ENGINE_V2 = prev; });

const lv = (p: number, n: number): SkillLevel => ({ p, m: strengthOf(n), n, source: 'kt' });
const lv0 = (p: number) => lv(p, 20);
const item = (key: string, skills: string[], pts = 1, G = 0.02, qa?: number): PredItem => ({ key, questionId: key, pts, skills, G, ...(qa !== undefined ? { qa } : {}) });
const L = (p: number) => Math.log(p / (1 - p));
const sig = (x: number) => 1 / (1 + Math.exp(-x));

describe('switch', () => {
  it('prediction is named-only: off by default and never turned on by "all"', () => {
    process.env.ENARA_ENGINE_V2 = '';
    expect(engineV2('prediction')).toBe(false);
    process.env.ENARA_ENGINE_V2 = 'all';
    expect(engineV2('prediction')).toBe(false);
    process.env.ENARA_ENGINE_V2 = 'methodBandit,prediction';
    expect(engineV2('prediction')).toBe(true);
  });
  it('freezing does nothing while the switch is off', async () => {
    process.env.ENARA_ENGINE_V2 = 'methodBandit';
    expect(await freezePredictionSafely({ attemptId: 'a1', studentId: 's1', assessmentId: 'x', questions: [{ id: 'q', type: 'true-false', text: 't', explanation: '' } as never] })).toBe(false);
  });
});

describe('skill level and range', () => {
  it('evidence strength m = 2 + min(n, 20)', () => {
    expect(strengthOf(0)).toBe(2);
    expect(strengthOf(5)).toBe(7);
    expect(strengthOf(20)).toBe(22);
    expect(strengthOf(100)).toBe(22);
  });
  it('decays toward l0 with the half-life (KT forget step)', () => {
    const last = new Date('2026-12-01T00:00:00Z');
    expect(decayTo(0.9, 0.2, last, new Date('2026-12-08T00:00:00Z'), 7)).toBeCloseTo(0.2 + 0.7 / 2, 10);
    expect(decayTo(0.9, 0.2, last, last, 7)).toBe(0.9);
    const k = levelFromKt({ p_mastery: 0.9, l0: 0.2, half_life: 7, last_evidence_at: last, evidence_count: 4 }, new Date('2026-12-15T00:00:00Z'));
    expect(k.p).toBeCloseTo(0.2 + 0.7 / 4, 10);
    expect(k.m).toBe(6);
  });
  it('Beta quantiles match the CDF and known values', () => {
    expect(betaCdf(0.5, 2, 2)).toBeCloseTo(0.5, 8);
    expect(betaCdf(0.3, 1, 1)).toBeCloseTo(0.3, 8);
    expect(betaQuantile(0.1, 1, 1)).toBeCloseTo(0.1, 6);
    const q = betaQuantile(0.9, 8, 3);
    expect(betaCdf(q, 8, 3)).toBeCloseTo(0.9, 6);
  });
  it('the 80% range narrows as evidence grows and contains p', () => {
    const wide = skillRange(lv(0.7, 0));
    const narrow = skillRange(lv(0.7, 20));
    expect(narrow.high - narrow.low).toBeLessThan(wide.high - wide.low);
    for (const r of [wide, narrow]) { expect(r.low).toBeLessThan(0.7); expect(r.high).toBeGreaterThan(0.6); }
    // no evidence is wide on purpose
    expect(skillRange(levelNoEvidence(0.5, 'prior')).high - skillRange(levelNoEvidence(0.5, 'prior')).low).toBeGreaterThan(0.5);
  });
  it('Beta draws average to p', () => {
    const rng = seededRng(7);
    let s = 0;
    for (let i = 0; i < 20000; i += 1) s += sampleBeta(0.8 * 12, 0.2 * 12, rng);
    expect(s / 20000).toBeCloseTo(0.8, 2);
  });
});

describe('P(correct) for an item: the Eedi blend', () => {
  it('uses the weights and priors from EEDI_SIM_REPORT.md', () => {
    expect(BLEND).toMatchObject({ w0: -0.72, wKt: 0.44, wQ: 0.93, wRun: 0.71, qPrior: 5, runPrior: 2, pMin: 0.01, pMax: 0.99 });
  });
  it('P_KT = P(L)(1 - S) + (1 - P(L)) G, G capped at 1 - S, mean over the skills', () => {
    expect(ktCorrect(0.6, 0.25, 0.1)).toBeCloseTo(0.6 * 0.9 + 0.4 * 0.25, 12);
    expect(ktCorrect(0, 0.95, 0.1)).toBeCloseTo(0.9, 12); // guess capped at 1 - S
    expect(ktCorrect(1, 0.25)).toBeCloseTo(0.9, 12); // default slip 0.1
    const lv: SkillLevel[] = [{ ...lv0(0.8), S: 0.05 }, { ...lv0(0.4), G: 0.3 }];
    expect(itemKt([0.8, 0.4], lv, 0.25)).toBeCloseTo((0.8 * 0.95 + 0.2 * 0.25 + 0.4 * 0.9 + 0.6 * 0.3) / 2, 12);
  });
  it('logit(q) = w0 + wKt logit(P_KT) + wQ logit(qa) + wRun logit(run)', () => {
    expect(blendP(0.8, 0.7, 0.6)).toBeCloseTo(sig(-0.72 + 0.44 * L(0.8) + 0.93 * L(0.7) + 0.71 * L(0.6)), 12);
    // overridable weights
    expect(blendP(0.8, 0.7, 0.6, { ...BLEND, w0: 0, wKt: 1, wQ: 0, wRun: 0 })).toBeCloseTo(0.8, 12);
  });
  it('clips every probability to [0.01, 0.99] before the logit', () => {
    expect(clipLogit(0)).toBeCloseTo(L(0.01), 12);
    expect(clipLogit(1)).toBeCloseTo(L(0.99), 12);
    expect(clipLogit(0.5)).toBe(0);
    expect(blendP(1, 1, 1)).toBeCloseTo(sig(-0.72 + (0.44 + 0.93 + 0.71) * L(0.99)), 12);
    expect(blendP(0, 0, 0)).toBeCloseTo(sig(-0.72 + (0.44 + 0.93 + 0.71) * L(0.01)), 12);
  });
  it('an item with no skill drops the KT term and keeps w0, wQ, wRun', () => {
    expect(blendP(null, 0.7, 0.6)).toBeCloseTo(sig(-0.72 + 0.93 * L(0.7) + 0.71 * L(0.6)), 12);
  });
  it('smoothed rates: question prior 5, running prior 2, both toward g; no data gives g', () => {
    expect(smoothedRate(8, 10, 0.6, 5)).toBeCloseTo((8 + 3) / 15, 12);
    expect(smoothedRate(0, 0, 0.6, 5)).toBe(0.6);
    expect(runningLevel(9, 10, 0.6).p).toBeCloseTo((9 + 1.2) / 12, 12);
    expect(runningLevel(0, 0).p).toBe(COLD_GLOBAL_ACCURACY);
    expect(runningLevel(9, 10).m).toBe(12);
  });
  it('a stronger skill, an easier question or a stronger running record each raise q', () => {
    expect(blendP(0.9, 0.6, 0.6)).toBeGreaterThan(blendP(0.5, 0.6, 0.6));
    expect(blendP(0.7, 0.9, 0.6)).toBeGreaterThan(blendP(0.7, 0.4, 0.6));
    expect(blendP(0.7, 0.6, 0.9)).toBeGreaterThan(blendP(0.7, 0.6, 0.4));
  });
});

describe('next-assessment score and its 80% range', () => {
  const items = Array.from({ length: 20 }, (_, i) => item(`q${i}`, [i % 2 ? 'A' : 'B'], 1, 0.25, 0.7));
  const run = (p: number) => runningLevel(Math.round(p * 50), 50, p);
  it('a strong learner is predicted near the top, a weak one far below', () => {
    const strong = predictScore(items, new Map([['A', lv(0.98, 20)], ['B', lv(0.97, 20)], [ITEM_RATE, run(0.95)]]), { seed: 1 });
    const weak = predictScore(items, new Map([['A', lv(0.3, 20)], ['B', lv(0.35, 20)], [ITEM_RATE, run(0.35)]]), { seed: 1 });
    expect(strong.predicted).toBeGreaterThan(90);
    expect(strong.high).toBeGreaterThanOrEqual(95);
    expect(weak.predicted).toBeLessThan(60);
    expect(weak.predicted).toBeGreaterThan(25);
    for (const r of [strong, weak]) { expect(r.low).toBeLessThanOrEqual(r.predicted); expect(r.high).toBeGreaterThanOrEqual(r.predicted); }
  });
  it('the expected score is 100 * mean of the blended q at the point levels; the simulated mean agrees', () => {
    const r = predictScore(items, new Map([['A', lv(0.7, 20)], ['B', lv(0.6, 20)], [ITEM_RATE, run(0.65)]]), { seed: 3, draws: 4000 });
    const runP = run(0.65).p;
    const qA = blendP(ktCorrect(0.7, 0.25), 0.7, runP);
    const qB = blendP(ktCorrect(0.6, 0.25), 0.7, runP);
    expect(r.itemQ.q1).toBeCloseTo(qA, 12);
    expect(r.itemQ.q0).toBeCloseTo(qB, 12);
    expect(r.itemKt.q1).toBeCloseTo(ktCorrect(0.7, 0.25), 12);
    expect(r.itemQa.q1).toBe(0.7);
    expect(r.running).toBeCloseTo(runP, 12);
    expect(r.expected).toBeCloseTo(100 * (qA + qB) / 2, 0);
    expect(Math.abs(r.predicted - r.expected)).toBeLessThan(3);
  });
  it('an item without qa uses g; levels without ITEM_RATE use g as the running rate', () => {
    const r = predictScore([item('x', ['A'], 1, 0.25)], new Map([['A', lv(0.7, 20)]]), { seed: 1, globalAcc: 0.55 });
    expect(r.running).toBe(0.55);
    expect(r.itemQa.x).toBe(0.55);
    expect(r.itemQ.x).toBeCloseTo(blendP(ktCorrect(0.7, 0.25), 0.55, 0.55), 12);
    expect(predictScore([item('x', ['A'])], new Map([['A', lv(0.7, 20)]])).running).toBe(COLD_GLOBAL_ACCURACY);
  });
  it('the skill draws feed the KT term: less evidence gives a wider range', () => {
    const few = predictScore(items, new Map([['A', lv(0.7, 0)], ['B', lv(0.7, 0)], [ITEM_RATE, run(0.65)]]), { seed: 2 });
    const many = predictScore(items, new Map([['A', lv(0.7, 20)], ['B', lv(0.7, 20)], [ITEM_RATE, run(0.65)]]), { seed: 2 });
    expect(few.high - few.low).toBeGreaterThan(many.high - many.low);
  });
  it('is deterministic for a seed', () => {
    const levels = new Map([['A', lv(0.7, 5)], ['B', lv(0.6, 5)], [ITEM_RATE, run(0.6)]]);
    expect(predictScore(items, levels, { seed: 9 })).toEqual(predictScore(items, levels, { seed: 9 }));
  });
  it('weights multi-point items, gives per-skill sub-scores and points expected lost', () => {
    const r = predictScore([item('a', ['A'], 4), item('b', ['B'], 1)], new Map([['A', lv(0.9, 20)], ['B', lv(0.1, 20)]]), { seed: 4 });
    expect(r.maxPoints).toBe(5);
    const a = r.skillScores.find((s) => s.skillId === 'A')!;
    const b = r.skillScores.find((s) => s.skillId === 'B')!;
    expect(a.predicted).toBeGreaterThan(b.predicted);
    expect(r.expectedLost.A).toBeCloseTo(4 * (1 - r.itemQ.a), 10);
    expect(r.expectedLost.B).toBeCloseTo(1 - r.itemQ.b, 10);
  });
  it('items with no skill: no KT term, grouped under ITEM_RATE, range from the answers alone', () => {
    const r = predictScore([item('x', [], 1, 0.02, 0.6)], new Map([[ITEM_RATE, runningLevel(9, 10, 0.6)]]), { seed: 5 });
    expect(r.itemKt.x).toBeNull();
    expect(r.itemQ.x).toBeCloseTo(blendP(null, 0.6, (9 + 1.2) / 12), 12);
    expect(r.skillScores.map((s) => s.skillId)).toEqual([ITEM_RATE]);
    // 10 such items, no skill draws: the 80% range is the binomial spread around 10 q
    const ten = Array.from({ length: 10 }, (_, i) => item(`n${i}`, [], 1, 0.02, 0.6));
    const t = predictScore(ten, new Map([[ITEM_RATE, runningLevel(9, 10, 0.6)]]), { seed: 6, draws: 4000 });
    expect(t.predicted).toBeCloseTo(100 * r.itemQ.x, -1);
    expect(t.low).toBeLessThan(t.predicted);
    expect(t.high).toBeGreaterThan(t.predicted);
  });
  it('the early-warning flag reads the range against the target', () => {
    expect(earlyWarning({ predicted: 95, high: 99 })).toBe('on_track');
    expect(earlyWarning({ predicted: 85, high: 95 })).toBe('heading_below');
    expect(earlyWarning({ predicted: 70, high: 80 })).toBe('clearly_below');
    expect(earlyWarning({ predicted: 70, high: 80 }, 75)).toBe('heading_below');
  });
});

describe('outcome level', () => {
  it('M_O = sum of normalised weights times skill levels, range from the draws', () => {
    expect(normaliseWeights([{ skillId: 'A', weight: 1 }, { skillId: 'B', weight: 0.5 }]).map((w) => w.weight)).toEqual([2 / 3, 1 / 3]);
    expect(normaliseWeights([{ skillId: 'A', weight: 0 }, { skillId: 'B', weight: 0 }]).map((w) => w.weight)).toEqual([0.5, 0.5]);
    const o = outcomeLevel([{ skillId: 'A', weight: 1 }, { skillId: 'B', weight: 1 }], new Map([['A', lv(0.9, 20)], ['B', lv(0.5, 20)]]), { seed: 1 });
    expect(o.p).toBeCloseTo(0.7, 10);
    expect(o.low).toBeLessThan(0.7);
    expect(o.high).toBeGreaterThan(0.7);
  });
});

describe('calibration bookkeeping', () => {
  it('MAE, bias and coverage', () => {
    const s = calibrationStats([
      { predicted: 80, low: 70, high: 90, actual: 85 },
      { predicted: 60, low: 50, high: 70, actual: 75 },
      { predicted: 90, low: 85, high: 97, actual: 90 },
      { predicted: 50, low: 40, high: 60, actual: 40 },
    ]);
    expect(s.n).toBe(4);
    expect(s.mae).toBeCloseTo((5 + 15 + 0 + 10) / 4, 6);
    expect(s.bias).toBeCloseTo((5 + 15 + 0 - 10) / 4, 6);
    expect(s.coverage).toBeCloseTo(3 / 4, 6);
    expect(calibrationStats([])).toEqual({ n: 0, mae: null, bias: null, coverage: null });
  });
  it('AUC by ranks, ties half, null with one class', () => {
    expect(auc([0.1, 0.2, 0.8, 0.9], [0, 0, 1, 1])).toBe(1);
    expect(auc([0.9, 0.8, 0.2, 0.1], [0, 0, 1, 1])).toBe(0);
    expect(auc([0.5, 0.5], [0, 1])).toBe(0.5);
    expect(auc([0.1, 0.4, 0.35, 0.8], [0, 0, 1, 1])).toBe(0.75);
    expect(auc([0.1, 0.2], [1, 1])).toBeNull();
  });
  it('percentile interpolates', () => {
    expect(percentile([0, 10, 20, 30, 40], 0.1)).toBeCloseTo(4, 10);
    expect(percentile([0, 10, 20, 30, 40], 0.9)).toBeCloseTo(36, 10);
  });
  it('actual points per unit come from the released answers (criterion scores for rubric units)', () => {
    const items = [
      { key: 'q1', questionId: 'q1', pts: 1, skills: ['A'] },
      { key: 'q2', questionId: 'q2', pts: 2, skills: ['B'] },
      { key: 'q3#c1', questionId: 'q3', criterionId: 'c1', pts: 3, skills: ['A'] },
    ];
    const act = actualOf(items, { answers: [
      { questionId: 'q1', isCorrect: true },
      { questionId: 'q2', points: 1, maxPoints: 2, isCorrect: false },
      { questionId: 'q3', points: 2, maxPoints: 3, criterionScores: [{ criterionId: 'c1', points: 2 }] },
    ] });
    expect(act.percent).toBeCloseTo((100 * (1 + 1 + 2)) / 6, 6);
    expect(act.perSkill.get('A')).toEqual({ got: 3, max: 4 });
  });
});

describe('items from an assessment', () => {
  it('one unit per question (guess from the format) or per rubric criterion', () => {
    const items = itemsFromQuestions([
      { id: 'm', type: 'multiple-choice', options: ['a', 'b', 'c', 'd'], objectiveIds: ['A'], difficulty: 4 },
      { id: 't', type: 'true-false', points: 2, objectiveIds: [] },
      { id: 'o', type: 'open-response', objectiveIds: ['B'], rubric: { criteria: [
        { id: 'c1', title: 'x', maxPoints: 3, levels: [], objectiveIds: ['C'] },
        { id: 'c2', title: 'y', maxPoints: 2, levels: [] },
      ] } },
      { id: 'z', type: 'open-response', objectiveIds: ['B'] },
    ] as never);
    expect(items.map((i) => i.key)).toEqual(['m', 't', 'o#c1', 'o#c2']);
    expect(items[0]).toMatchObject({ pts: 1, G: 0.25, skills: ['A'] });
    expect(items[0]).not.toHaveProperty('b'); // the difficulty term is gone: the question's right rate replaces it
    expect(items[1]).toMatchObject({ pts: 2, G: 0.5, skills: [] });
    expect(items[2]).toMatchObject({ pts: 3, G: 0.02, skills: ['C'] });
    expect(items[3]).toMatchObject({ pts: 2, skills: ['B'] });
  });
});

describe('outcome-map key join', () => {
  const seeded = { id: 'o1', curriculumKey: 'sa-moe', level: 'G6', subjectKey: 'math', code: 'M6.1', title: 'Fractions' };
  const own = { id: 'o2', title: 'قراءة النص', language: 'ar' as const };
  it('forms the seeded key and the text-hash keys as the outcome map does', () => {
    expect(ckKeyOf(seeded)).toBe('ck:sa-moe:G6:math:M6.1');
    expect(candidateKeys(seeded)).toEqual(['ck:sa-moe:G6:math:M6.1']);
    expect(candidateKeys(own)).toContain(`tx:g6:reading:${textHashOf(own)}`);
    expect(candidateKeys(own)).toHaveLength(9);
    expect(normaliseText('  أَحمد   ى ')).toBe('احمد ي');
  });
  it('joins active links by key or by objective id; flagged links and unknown keys are ignored', () => {
    const m = joinLinks([seeded, own], [
      { key: 'ck:sa-moe:G6:math:M6.1', outcomeCode: '6-2-1-1-1', weight: 1, status: 'active' },
      { key: `tx:g3:reading:${textHashOf(own)}`, outcomeCode: '3-1-1-1-1', weight: 0.5, status: 'active' },
      { key: 'other', objectiveId: 'o2', outcomeCode: '3-1-1-1-2', weight: 0.5, status: 'active' },
      { key: 'ck:sa-moe:G6:math:M6.1', outcomeCode: '6-9-9-9-9', weight: 1, status: 'flagged' },
      { key: 'nope', outcomeCode: '9-9-9-9-9', weight: 1, status: 'active' },
    ]);
    expect([...m.keys()]).toEqual(['3-1-1-1-1', '3-1-1-1-2', '6-2-1-1-1']);
    expect(m.get('6-2-1-1-1')).toEqual([{ skillId: 'o1', weight: 1 }]);
    expect(m.get('3-1-1-1-1')).toEqual([{ skillId: 'o2', weight: 0.5 }]);
  });
  it('no links: no outcomes', () => {
    expect(joinLinks([seeded], []).size).toBe(0);
  });
});
