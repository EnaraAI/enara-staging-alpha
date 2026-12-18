import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RANGE_SHIFT_SIGMA, GBDT_FEATURES, gbdtLogit, gbdtProb, gLogit, itemFeatures, learnerSummary, loadGbdt, parseRangeShift, rangeSigmaFor,
  shippedGbdt, type HistAnswer,
} from '../src/services/prediction/gbdt';
import { predictScoreShift } from '../src/services/prediction/predictMath';
import raw from '../src/services/prediction/eedi_gbdt_v1.json';

// pred-gbdt-v1 (gbdt.ts): the shipped boosted trees, their features and the shared-shift range. Pure, no database.

const L = (p: number) => Math.log(p / (1 - p));
const model = shippedGbdt()!;
const g0 = 0.6429568023864521;

// Fixed feature vectors and the raw scores the OFFLINE code gives for them (eedi-wt backend/src/scripts/eediSim.ts evalExported on the
// exported JSON; eediGbdt.ts gbdtRaw with float32 inputs agrees to 2e-8, the float32 rounding of the leaf values).
const strong = [L(0.9), L(0.8), Math.log1p(40), L(0.85), Math.log1p(200), L(0.9), Math.log1p(30), L(0.88), Math.log1p(80), 5.6 / 6, 10.5 / 11, 19 / 21, Math.log1p(48), Math.log1p(24), 6];
const VECTORS: [string, number[], number][] = [
  ['cold start', [L(0.5), L(g0), 0, L(g0), 0, L(g0), 0, L(g0), 0, g0, g0, g0, -1, -1, 0], 0.8415202906000003],
  ['strong learner', strong, 2.3402952555000005],
  ['weak learner', [L(0.3), L(0.45), Math.log1p(12), L(0.4), Math.log1p(60), L(0.35), Math.log1p(8), L(0.42), Math.log1p(25), 1.6 / 6, 3.6 / 11, 7.6 / 21, Math.log1p(300), Math.log1p(72), -3], -0.9332192593300007],
  // feature 11 exactly on tree 0's root threshold (0.6020455360412598): x <= thr goes left
  ['on a threshold', strong.map((v, i) => (i === 11 ? 0.6020455360412598 : v)), 2.2520261814999984],
  ['just above it', strong.map((v, i) => (i === 11 ? 0.6020455360412598 + 1e-6 : v)), 2.1095113954999998],
];

describe('the shipped model', () => {
  it('loads: 150 trees, the Eedi prior g0, the 15 features in order', () => {
    expect(model).not.toBeNull();
    expect(model.trees).toHaveLength(150);
    expect(model.g0).toBeCloseTo(g0, 15);
    expect(model.base).toBe(0.587665);
    expect(model.logitClip).toBe(1e-4);
    expect((raw as { features: { name: string }[] }).features.map((f) => f.name)).toEqual([...GBDT_FEATURES]);
  });
  it('refuses a file whose features are reordered or whose trees are broken', () => {
    const j = JSON.parse(JSON.stringify(raw));
    [j.features[0], j.features[1]] = [j.features[1], j.features[0]];
    expect(() => loadGbdt(j)).toThrow(/order/);
    const k = JSON.parse(JSON.stringify(raw));
    k.trees[3].left[0] = 0;
    expect(() => loadGbdt(k)).toThrow(/tree 3/);
  });
  it.each(VECTORS)('reproduces the offline score: %s', (_name, x, expected) => {
    expect(gbdtLogit(model, x)).toBeCloseTo(expected, 9);
    expect(gbdtProb(model, x)).toBeCloseTo(1 / (1 + Math.exp(-expected)), 9);
  });
  it('rounds features to float32 before comparing, as training stored them', () => {
    // 1e-9 above the threshold is the same float32 as the threshold: it goes left, like the value on the threshold.
    const x = strong.map((v, i) => (i === 11 ? 0.6020455360412598 + 1e-9 : v));
    expect(gbdtLogit(model, x)).toBeCloseTo(2.2520261814999984, 9);
  });
});

describe('features', () => {
  const t = Date.parse('2026-12-18T10:00:00Z');
  const h = (frac: number, hoursAgo: number, skills: string[] = [], topics: string[] = []): HistAnswer => ({ frac, at: t - hoursAgo * 3_600_000, skills, topics });

  it('no history: every rate is g0, counts 0, hours -1, streak 0', () => {
    const s = learnerSummary([], t, g0);
    const x = itemFeatures(s, { pKt: 0.7, qRight: 0, qN: 0, skills: ['A'], topics: ['T'] }, t, g0);
    expect(x).toEqual([L(0.7), L(g0), 0, L(g0), 0, L(g0), 0, L(g0), 0, g0, g0, g0, -1, -1, 0].map((v, i) => (i === 0 ? x[0] : v)));
    expect(x[0]).toBeCloseTo(L(0.7), 12);
  });

  it('computes each recipe by hand on a small history (oldest first)', () => {
    // 7 answers: skill A right, right, wrong (half credit 0.5 counts as right in the streak), then other skills.
    const hist = [h(1, 50, ['A'], ['T']), h(1, 50, ['A'], ['T']), h(0, 30, ['A'], ['T']), h(0.5, 30, ['B'], ['T']), h(1, 10, ['C'], ['U']), h(1, 10, ['C'], ['U']), h(0, 2, ['C'], ['U'])];
    const s = learnerSummary(hist, t, g0);
    expect(s.seen).toBe(7);
    expect(s.runAcc).toBeCloseTo((4.5 + 2 * g0) / 9, 12);
    expect(s.last5).toBeCloseTo((0 + 0.5 + 1 + 1 + 0 + g0) / 6, 12);
    expect(s.last10).toBeCloseTo((4.5 + g0) / 8, 12);
    expect(s.last20).toBeCloseTo((4.5 + g0) / 8, 12);
    expect(s.hoursSinceLast).toBeCloseTo(Math.log1p(2), 12);
    expect(s.streak).toBe(-1);
    const x = itemFeatures(s, { pKt: 0.8, qRight: 7, qN: 10, skills: ['A'], topics: ['T'] }, t, g0);
    expect(x[1]).toBeCloseTo(L((7 + 5 * g0) / 15), 12);
    expect(x[2]).toBeCloseTo(Math.log1p(10), 12);
    expect(x[3]).toBeCloseTo(L((4.5 + 2 * g0) / 9), 12);
    expect(x[4]).toBeCloseTo(Math.log1p(7), 12);
    expect(x[5]).toBeCloseTo(L((2 + 2 * g0) / 5), 12); // skill A: 2 of 3
    expect(x[6]).toBeCloseTo(Math.log1p(3), 12);
    expect(x[7]).toBeCloseTo(L((2.5 + 2 * g0) / 6), 12); // topic T: 2.5 of 4
    expect(x[8]).toBeCloseTo(Math.log1p(4), 12);
    expect(x[12]).toBeCloseTo(Math.log1p(30), 12); // last answer on A 30 hours ago
    expect(x[13]).toBeCloseTo(Math.log1p(2), 12);
    expect(x[14]).toBe(-1);
    // a question with two skills counts answers on either; the latest of them gives the hours
    const y = itemFeatures(s, { pKt: 0.8, qRight: 0, qN: 0, skills: ['A', 'C'], topics: [] }, t, g0);
    expect(y[6]).toBeCloseTo(Math.log1p(6), 12);
    expect(y[12]).toBeCloseTo(Math.log1p(2), 12);
    expect(y[8]).toBe(0);
  });

  it('streak runs up to +-20 and the logit is clipped at 1e-4', () => {
    expect(learnerSummary(Array.from({ length: 25 }, () => h(1, 1)), t, g0).streak).toBe(20);
    expect(learnerSummary([h(1, 3), h(0, 2), h(0, 1)], t, g0).streak).toBe(-2);
    expect(gLogit(1)).toBeCloseTo(L(1 - 1e-4), 12);
    expect(gLogit(0)).toBeCloseTo(L(1e-4), 12);
  });
});

describe('range: the shared logit shift', () => {
  it('sigma comes from rangeShift when the file has it, else the named default 0.5', () => {
    expect(DEFAULT_RANGE_SHIFT_SIGMA).toBe(0.5);
    expect(model.rangeSigma === null || typeof model.rangeSigma === 'number').toBe(true);
    expect(rangeSigmaFor({ rangeSigma: null, rangeBuckets: [] }, 10)).toBe(0.5);
    expect(parseRangeShift(0.7)).toEqual({ sigma: 0.7, buckets: [] });
    expect(parseRangeShift({ sigma: 0.6 })).toEqual({ sigma: 0.6, buckets: [] });
    expect(parseRangeShift({ value: 0.4 }).sigma).toBe(0.4);
    expect(parseRangeShift('x')).toEqual({ sigma: null, buckets: [] });
    expect(parseRangeShift({ sigma: 9 }).sigma).toBeNull();
    const withRs = loadGbdt({ ...(raw as object), rangeShift: 0.8 });
    expect(rangeSigmaFor(withRs, 0)).toBe(0.8);
  });
  it('a table by history: the first bucket that holds the learner\'s answers, else sigma', () => {
    const rs = parseRangeShift({ sigma: 0.5, byHistory: [{ maxAnswers: 19, sigma: 0.9 }, { minAnswers: 20, maxAnswers: 199, sigma: 0.6 }, { bad: 1 }] });
    expect(rs.buckets).toHaveLength(2);
    const m = { rangeSigma: rs.sigma, rangeBuckets: rs.buckets };
    expect(rangeSigmaFor(m, 0)).toBe(0.9);
    expect(rangeSigmaFor(m, 20)).toBe(0.6);
    expect(rangeSigmaFor(m, 500)).toBe(0.5);
    expect(parseRangeShift({ buckets: [{ minAnswers: 0, sigma: 0.3 }] }).buckets[0]).toEqual({ minAnswers: 0, sigma: 0.3 });
  });
  it('point = the median of the draws, mean kept; a wider shift gives a wider range; seeded', () => {
    const items = Array.from({ length: 20 }, (_, i) => ({ key: `q${i}`, pts: 1, skills: [i < 10 ? 'A' : 'B'], z: L(0.7) }));
    const r0 = predictScoreShift(items, 0, { seed: 3 });
    const r1 = predictScoreShift(items, 1, { seed: 3 });
    expect(r0.expected).toBeCloseTo(70, 6);
    expect(Math.abs(r0.mean - 70)).toBeLessThan(1);
    expect(r0.predicted).toBe(r0.median);
    expect(r1.high - r1.low).toBeGreaterThan(r0.high - r0.low + 5);
    expect(predictScoreShift(items, 1, { seed: 3 })).toEqual(r1);
    expect(r1.skillScores.map((s) => s.skillId)).toEqual(['A', 'B']);
    expect(r1.itemQ.q0).toBeCloseTo(0.7, 12);
    expect(r1.expectedLost.A).toBeCloseTo(10 * 0.3, 9);
    // binomial for multi-point items, as the blend
    const two = predictScoreShift([{ key: 'x', pts: 4, skills: ['A'], z: 0 }], 0, { seed: 1, draws: 4000 });
    expect(Math.abs(two.mean - 50)).toBeLessThan(2);
  });
});

describe('rangeShift from the Eedi export', () => {
  it('reads sigma.oneSitting by history bucket and the pooled value', async () => {
    const { parseRangeShift, rangeSigmaFor } = await import('../src/services/prediction/gbdt');
    const rs = parseRangeShift({
      historyBuckets: [{ bucket: 0, earlierAnswersMin: 0, earlierAnswersMax: 19 }, { bucket: 1, earlierAnswersMin: 20, earlierAnswersMax: 99 }, { bucket: 2, earlierAnswersMin: 100, earlierAnswersMax: 399 }, { bucket: 3, earlierAnswersMin: 400, earlierAnswersMax: null }],
      sigma: { oneSitting: [1.108, 0.947, 0.9, 0.876], overDays: [1.035, 0.85, 0.746, 0.744] },
      pooledSigma: { oneSitting: 0.95, overDays: 0.844 },
    });
    const m = { rangeSigma: rs.sigma, rangeBuckets: rs.buckets };
    expect(rangeSigmaFor(m, 0)).toBe(1.108);
    expect(rangeSigmaFor(m, 50)).toBe(0.947);
    expect(rangeSigmaFor(m, 250)).toBe(0.9);
    expect(rangeSigmaFor(m, 5000)).toBe(0.876);
    expect(rs.sigma).toBe(0.95);
  });
});

