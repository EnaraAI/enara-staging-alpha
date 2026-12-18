import { afterEach, describe, expect, it } from 'vitest';
import { engineV2 } from '../src/services/engineV2';
import {
  betaCdf, betaQuantile, calibrationStats, decayTo, difficultyB, earlyWarning, ITEM_RATE, itemQ, itemRateLevel, levelFromKt,
  levelNoEvidence, normaliseWeights, outcomeLevel, percentile, predictScore, sampleBeta, seededRng, skillRange, strengthOf, thetaOf,
  type PredItem, type SkillLevel,
} from '../src/services/prediction/predictMath';
import { candidateKeys, ckKeyOf, joinLinks, normaliseText, textHashOf } from '../src/services/prediction/outcomeKeys';
import { actualOf, itemsFromQuestions, freezePredictionSafely } from '../src/services/prediction/predictionService';

// Prediction (docs/tutor/PREDICTION_PLAN.md option (a)): the pure math, the item builder and the outcome-key join. No database.

const prev = process.env.ENARA_ENGINE_V2;
afterEach(() => { process.env.ENARA_ENGINE_V2 = prev; });

const lv = (p: number, n: number): SkillLevel => ({ p, m: strengthOf(n), n, source: 'kt' });
const item = (key: string, skills: string[], pts = 1, G = 0.02, b = 0): PredItem => ({ key, questionId: key, pts, skills, G, b });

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

describe('P(correct) for an item', () => {
  it('q = G + (1 - G) sigmoid(theta - b), with b = 0.75 (d - 3)', () => {
    expect(difficultyB(1)).toBe(-1.5);
    expect(difficultyB(5)).toBe(1.5);
    expect(difficultyB(undefined)).toBe(0);
    // b = 0: q = G + (1 - G) p (KT's answer model without slip)
    expect(itemQ(thetaOf([0.6]), 0.25, 0)).toBeCloseTo(0.25 + 0.75 * 0.6, 10);
    // harder item, lower chance; easier, higher
    expect(itemQ(0, 0.02, difficultyB(5))).toBeLessThan(itemQ(0, 0.02, 0));
    expect(itemQ(0, 0.02, difficultyB(1))).toBeGreaterThan(itemQ(0, 0.02, 0));
  });
  it('theta is the mean logit of the item skills', () => {
    expect(thetaOf([0.5, 0.5])).toBeCloseTo(0, 10);
    expect(thetaOf([0.8])).toBeCloseTo(Math.log(4), 10);
  });
  it('has no ceiling: a strong skill gives q near 1', () => {
    expect(itemQ(thetaOf([0.99]), 0.02, 0)).toBeGreaterThan(0.98);
  });
});

describe('next-assessment score and its 80% range', () => {
  const items = Array.from({ length: 20 }, (_, i) => item(`q${i}`, [i % 2 ? 'A' : 'B'], 1, 0.25));
  it('a strong learner is predicted near the top, a weak one far below, no ceiling', () => {
    const strong = predictScore(items, new Map([['A', lv(0.98, 20)], ['B', lv(0.97, 20)]]), { seed: 1 });
    const weak = predictScore(items, new Map([['A', lv(0.3, 20)], ['B', lv(0.35, 20)]]), { seed: 1 });
    expect(strong.predicted).toBeGreaterThan(93);
    expect(strong.high).toBeGreaterThanOrEqual(99);
    expect(weak.predicted).toBeLessThan(65);
    expect(weak.predicted).toBeGreaterThan(40);
    for (const r of [strong, weak]) { expect(r.low).toBeLessThanOrEqual(r.predicted); expect(r.high).toBeGreaterThanOrEqual(r.predicted); }
  });
  it('the simulated mean agrees with the expected score at the point levels', () => {
    const r = predictScore(items, new Map([['A', lv(0.7, 20)], ['B', lv(0.6, 20)]]), { seed: 3, draws: 4000 });
    expect(Math.abs(r.predicted - r.expected)).toBeLessThan(3);
    // expected = 100 * mean(q)
    const qA = 0.25 + 0.75 * 0.7;
    const qB = 0.25 + 0.75 * 0.6;
    expect(r.expected).toBeCloseTo(100 * (qA + qB) / 2, 0);
  });
  it('less evidence gives a wider range', () => {
    const few = predictScore(items, new Map([['A', lv(0.7, 0)], ['B', lv(0.7, 0)]]), { seed: 2 });
    const many = predictScore(items, new Map([['A', lv(0.7, 20)], ['B', lv(0.7, 20)]]), { seed: 2 });
    expect(few.high - few.low).toBeGreaterThan(many.high - many.low);
  });
  it('is deterministic for a seed', () => {
    const levels = new Map([['A', lv(0.7, 5)], ['B', lv(0.6, 5)]]);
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
  it('items with no skill use the learner item rate', () => {
    const r = predictScore([item('x', [])], new Map([[ITEM_RATE, itemRateLevel(9, 10)]]), { seed: 5 });
    expect(r.itemQ.x).toBeCloseTo(0.02 + 0.98 * (10 / 12), 6);
    expect(r.skillScores.map((s) => s.skillId)).toEqual([ITEM_RATE]);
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
    expect(items[0]).toMatchObject({ pts: 1, G: 0.25, b: 0.75, skills: ['A'] });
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
