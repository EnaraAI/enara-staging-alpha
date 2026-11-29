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

describe('gate 2: the tie rule, the primary outcome, the new metrics, the spacing effect and the schedule', () => {
  const ans = (o: Partial<LearnerRun['answers'][number]> = {}) => ({ pBefore: 0.2, pAfter: 0.5, predicted: 0.5, correct: true, oracle: 0.5, hidden: 1 as const, ...o });
  it('a tie is a tie: better but overlapping 95% intervals do not pass; the primary outcome is checked first', () => {
    const many = (c: 'A0' | 'A1' | 'B', base: number, spread: number) => Array.from({ length: 30 }, (_, i) => run({ learner: `l${i}`, condition: c, retention30: base + ((i % 10) - 4.5) * spread }));
    const tie = gate(table([...many('B', 0.31, 0.02), ...many('A0', 0.30, 0.02), ...many('A1', 0.30, 0.02)], { resamples: 200 }));
    expect(tie.checks[0].name).toMatch(/^PRIMARY/);
    expect(tie.checks[0].pass).toBe(false);
    expect(tie.checks[0].detail).toMatch(/a tie/);
    const clear = gate(table([...many('B', 0.5, 0.002), ...many('A0', 0.3, 0.002), ...many('A1', 0.3, 0.002)], { resamples: 200 }));
    expect(clear.checks[0].pass).toBe(true);
  });
  it('turns on known skills, review share, false mastery with the lasting status, and mastery-v1 scored on the same answers', () => {
    const rs = [run({
      answers: [ans({ onKnown: true, review: true, v1Before: 0.9, v1After: 0.8, oracle: 0.6 }), ans({ onKnown: false, correct: false, hidden: 0, v1Before: 0.2, v1After: 0.1, oracle: 0.3 }), ans({ onKnown: false })],
      statusMastered: 4, statusFalse: 1, v1Mastered: 2, v1False: 2,
    })];
    expect(METRICS.turnsOnKnown.fn(rs)).toBeCloseTo(1 / 3, 12);
    expect(METRICS.reviewShare.fn(rs)).toBeCloseTo(1 / 3, 12);
    expect(METRICS.falseMasteryStatus.fn(rs)).toBe(0.25);
    expect(METRICS.v1RecoveryError.fn(rs)).toBeCloseTo((0.2 + 0.2) / 2, 12);
    expect(METRICS.v1Brier.fn(rs)).toBeCloseTo((0.04 + 0.01) / 2, 12);
    expect(METRICS.v1Auc.fn(rs)).toBe(1);
    expect(METRICS.v1FalseMastery.fn(rs)).toBe(1);
  });
  it('spacing on: a successful unaided recall of a known skill at or after its due time grows its half-life (1.5x); off: never', () => {
    const skills = [{ id: 'a', prerequisites: [] }];
    const p = { ...makeLearner('sp', 'bkt', skills, 1), S: 0, H: 7, L0: { a: 0.1 } };
    const on = new HiddenLearner(p, skills, 3, t0, true);
    const off = new HiddenLearner(p, skills, 3, t0, false);
    for (const h of [on, off]) h.known.set('a', true);
    expect(on.answer('a', new Date(t0.getTime() + 3_600_000), 0.25, false)).toBe(true); // an hour later: not due
    expect(on.H('a')).toBe(7);
    // Due: 0.1 + 0.9 * 2^(-dt/7) < 0.8 after ~2.5 days. Keep it known so the recall is a real one.
    const later = new Date(t0.getTime() + 3 * 86_400_000);
    on.known.set('a', true);
    const right = on.answer('a', later, 0.25, false);
    if (right && on.known.get('a')) expect(on.H('a')).toBeCloseTo(10.5, 12);
    off.answer('a', later, 0.25, false);
    expect(off.H('a')).toBe(7);
    const o = new Oracle(p, skills, (id) => on.H(id));
    o.evidence('a', later, true, 0.25, false);
    expect(o.states.get('a')!.halfLife).toBe(on.H('a')); // the oracle knows the true half-life
  });
  it('the schedule: sessions every 7/per-week days over the given days; else gate 1 days; the variants are cumulative', async () => {
    const { sessionDays, VARIANTS } = await import('../../src/scripts/ktSim');
    expect(sessionDays(30, 3, 5)).toEqual([0, 2, 5, 7, 9, 12, 14, 16, 19, 21, 23, 26, 28]);
    expect(sessionDays(0, 0, 5)).toEqual([0, 1, 3, 6, 10]);
    expect(Object.keys(VARIANTS)).toEqual(['v0-old', 'v1-sticky', 'v2-due', 'v3-lines', 'v4-twoday']);
    expect(VARIANTS['v4-twoday']).toMatchObject({ sticky: true, tScaling: true, dueOnlyReview: true });
    expect(VARIANTS['v0-old']).toMatchObject({ sticky: false, tScaling: false, dueOnlyReview: false });
  });
});

describe('gate 2 round 3: gradual hidden forgetting', () => {
  it('gradual: a known skill decays smoothly (no sudden loss); practice refreshes it; known while strength >= 0.5', () => {
    const skills = [{ id: 'a', prerequisites: [] }];
    const p = { ...makeLearner('g', 'bkt', skills, 1), S: 0, H: 7, L0: { a: 0.1 } };
    const g = new HiddenLearner(p, skills, 5, t0, false, 'gradual');
    g.known.set('a', true); g.strength.set('a', 1);
    g.age('a', new Date(t0.getTime() + 7 * 86_400_000));
    expect(g.strength.get('a')).toBeCloseTo(0.1 + 0.9 * 0.5, 12); // halfway to L0 after one half-life
    expect(g.mastered('a')).toBe(true);
    expect(g.pCorrect('a', 0.25, false)).toBeCloseTo(0.55 + 0.45 * 0.25, 12);
    g.age('a', new Date(t0.getTime() + 14 * 86_400_000));
    expect(g.mastered('a')).toBe(false); // 0.325 < 0.5
    expect(g.known.get('a')).toBe(true); // not lost all at once
    g.opportunity('a', new Date(t0.getTime() + 14 * 86_400_000), 1);
    expect(g.strength.get('a')).toBe(1);
    expect(g.mastered('a')).toBe(true);
  });
});
