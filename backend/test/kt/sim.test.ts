import { describe, expect, it } from 'vitest';
import { HiddenLearner, Oracle, makeLearner, rng, seedOf, T_EXPLAIN_SHARE } from '../../src/scripts/ktSim/hidden';
import { METRICS, auc, estimate, gate, table, type LearnerRun } from '../../src/scripts/ktSim/metrics';

// Knowledge tracing PR 6: the simulation's metric code on fixtures where the answer is known, and the hidden learner / oracle.
const t0 = new Date('2026-12-01T08:00:00Z');
const run = (o: Partial<LearnerRun>): LearnerRun => ({ learner: 'l1', subject: 's', kind: 'bkt', condition: 'B', turns: 10, answers: [], newlyMastered: 2, retention7: 0.5, retention30: 0.3, enaraMastered: 0, falseMastered: 0, ...o });

describe('metrics on known answers', () => {
  it('AUC: perfect 1, inverted 0, ties 0.5, one class n/a', () => {
    expect(auc([{ score: 0.9, label: true }, { score: 0.1, label: false }, { score: 0.8, label: true }])).toBe(1);
    expect(auc([{ score: 0.1, label: true }, { score: 0.9, label: false }])).toBe(0);
    expect(auc([{ score: 0.5, label: true }, { score: 0.5, label: false }])).toBe(0.5);
    expect(auc([{ score: 0.5, label: true }])).toBeNull();
  });
  it('recovery error, Brier, turns per mastered skill, false mastery', () => {
    const a = (pAfter: number, oracle: number | null, hidden: 0 | 1, correct = true) => ({ pBefore: 0.2, pAfter, predicted: pAfter, correct, oracle, hidden });
    const rs = [run({ answers: [a(0.5, 0.4, 1), a(0.7, 0.7, 1)], turns: 10, newlyMastered: 2, enaraMastered: 4, falseMastered: 1 }), run({ learner: 'l2', answers: [a(0.2, null, 0, false)], turns: 6, newlyMastered: 0 })];
    expect(METRICS.recoveryError.fn(rs)).toBeCloseTo(0.05, 12);
    expect(METRICS.brier.fn(rs)).toBeCloseTo((0.25 + 0.09 + 0.04) / 3, 12);
    expect(METRICS.turnsPerMastered.fn(rs)).toBe(8);
    expect(METRICS.falseMastery.fn(rs)).toBe(0.25);
    expect(METRICS.nextItemCorrect.fn(rs)).toBeCloseTo(2 / 3, 12);
  });
  it('the bootstrap interval holds the value and is the same on a rerun', () => {
    const rs = Array.from({ length: 20 }, (_, i) => run({ learner: `l${i}`, retention7: i / 20 }));
    const e1 = estimate(rs, METRICS.retention7.fn, { resamples: 300 });
    const e2 = estimate(rs, METRICS.retention7.fn, { resamples: 300 });
    expect(e1).toEqual(e2);
    expect(e1.value).toBeCloseTo(0.475, 12);
    expect(e1.lo!).toBeLessThan(e1.value!);
    expect(e1.hi!).toBeGreaterThan(e1.value!);
  });
  it('the gate: B must meet the targets and beat both A0 and A1', () => {
    const good = (c: 'A0' | 'A1' | 'B', learner: string, better: boolean) => run({ learner, condition: c, turns: better ? 10 : 20, newlyMastered: 2, retention7: better ? 0.6 : 0.4, retention30: better ? 0.4 : 0.2,
      answers: [{ pBefore: 0.2, pAfter: 0.9, predicted: 0.9, correct: true, oracle: 0.85, hidden: 1 }, { pBefore: 0.2, pAfter: 0.1, predicted: better ? 0.1 : 0.95, correct: !better ? true : false, oracle: 0.12, hidden: 0 }] });
    const t = table([good('B', 'x', true), good('A0', 'x', false), good('A1', 'x', false)], { resamples: 50 });
    const g = gate(t);
    expect(g.checks.find((c) => c.name.startsWith('Recovery'))!.pass).toBe(true);
    expect(g.checks.find((c) => c.name.startsWith('Turns'))!.pass).toBe(true);
    expect(g.checks.find((c) => c.name.startsWith('Retention +7'))!.pass).toBe(true);
    const bad = gate(table([good('B', 'x', false), good('A0', 'x', true), good('A1', 'x', true)], { resamples: 50 }));
    expect(bad.pass).toBe(false);
  });
});

describe('hidden learners and the oracle', () => {
  const skills = [{ id: 'a', prerequisites: [] }, { id: 'b', prerequisites: ['a'] }];
  it('learners are the same for the same seed; parameters stay in range', () => {
    const p1 = makeLearner('k', 'bkt', skills, seedOf(1, 'k'));
    expect(makeLearner('k', 'bkt', skills, seedOf(1, 'k'))).toEqual(p1);
    for (let i = 0; i < 200; i += 1) {
      const p = makeLearner(`k${i}`, 'bkt', skills, seedOf(i));
      expect(p.T).toBeGreaterThanOrEqual(0.05); expect(p.T).toBeLessThanOrEqual(0.23);
      expect(p.S).toBeLessThanOrEqual(0.15); expect(p.H).toBeGreaterThanOrEqual(3); expect(p.H).toBeLessThanOrEqual(25);
      expect(p.gap).toBeLessThanOrEqual(0.2);
    }
  });
  it('answers follow the hidden state: known -> 1 - S, unknown -> G; the weaker language raises errors', () => {
    const p = { ...makeLearner('k', 'bkt', skills, 1), S: 0.1, gap: 0.2 };
    const h = new HiddenLearner(p, skills, 5, t0);
    h.known.set('a', true); h.known.set('b', false);
    expect(h.pCorrect('a', 0.25, false)).toBeCloseTo(0.9, 12);
    expect(h.pCorrect('a', 0.25, true)).toBeCloseTo(0.7, 12);
    expect(h.pCorrect('b', 0.25, false)).toBeCloseTo(0.25, 12);
    expect(h.pCorrect('b', 0.25, true)).toBeCloseTo(0.2, 12);
  });
  it('learning: practice at T, explanations at 0.3 T, gated by prerequisites (rates measured over many learners)', () => {
    const rate = (share: number, prereqKnown: boolean) => {
      let learned = 0;
      for (let i = 0; i < 4000; i += 1) {
        const p = { ...makeLearner('k', 'bkt', skills, 1), T: 0.2 };
        const h = new HiddenLearner(p, skills, i + 1, t0);
        h.known.set('a', prereqKnown); h.known.set('b', false);
        h.opportunity('b', t0, share);
        if (h.known.get('b')) learned += 1;
      }
      return learned / 4000;
    };
    expect(rate(1, true)).toBeCloseTo(0.2, 1);
    expect(rate(T_EXPLAIN_SHARE, true)).toBeCloseTo(0.06, 1);
    expect(rate(1, false)).toBeCloseTo(0.05, 1);
  });
  it('the oracle with true parameters tracks the hidden state well; retention falls with time', () => {
    let err = 0; let n = 0;
    for (let i = 0; i < 100; i += 1) {
      const p = makeLearner(`k${i}`, 'bkt', skills, seedOf(i, 'o'));
      const h = new HiddenLearner(p, skills, seedOf(i, 'h'), t0);
      const o = new Oracle(p, skills);
      const r = rng(i);
      for (let t = 0; t < 12; t += 1) {
        const at = new Date(t0.getTime() + t * 3_600_000);
        const right = h.answer('a', at, 0.25, false);
        o.evidence('a', at, right, 0.25, false);
        h.opportunity('a', at, 1);
        err += (o.p('a', at) - h.state('a')) ** 2; n += 1;
        void r;
      }
      // A known skill fades with time; one not known drifts toward its starting level.
      if (h.known.get('a')) expect(h.retention('a', t0, 30)).toBeLessThan(h.retention('a', t0, 7));
    }
    expect(err / n).toBeLessThan(0.2); // Brier of the oracle against the hidden state
  });
});
