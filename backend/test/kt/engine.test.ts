import { describe, expect, it } from 'vitest';
import {
  KT_THRESHOLDS, applyEvidence, blameSplit, dueAt, evidenceUpdate, forget, guessEffective, initialState, l0Effective, learn,
  masteryNow, posteriorRight, posteriorWrong, routeError, skillStatus, trendOf,
} from '../../src/services/kt/engine';
import { resolveParams } from '../../src/services/kt/params';

// Knowledge tracing PR 2: the pure engine. Each formula against a hand-computed value, the bounds, and random checks.
const DAY = 86_400_000;
const t0 = new Date('2026-11-01T08:00:00Z');
const at = (days: number) => new Date(t0.getTime() + days * DAY);
const P = resolveParams({}); // L0 0.2, T 0.1, S 0.1, H 7

describe('the three steps, hand-computed', () => {
  it('forget: halfway back to L0 after one half-life; nothing for dt <= 0', () => {
    expect(forget(0.9, 0.2, 7, 7)).toBeCloseTo(0.55, 12);
    expect(forget(0.9, 0.2, 14, 7)).toBeCloseTo(0.375, 12);
    expect(forget(0.9, 0.2, 0, 7)).toBe(0.9);
    expect(forget(0.9, 0.2, -3, 7)).toBe(0.9);
    expect(forget(0.1, 0.2, 7, 7)).toBeCloseTo(0.15, 12); // below L0 it rises toward L0
  });
  it('posteriors for right and wrong', () => {
    expect(posteriorRight(0.5, 0.1, 0.25)).toBeCloseTo(0.45 / 0.575, 12);
    expect(posteriorWrong(0.5, 0.1, 0.25)).toBeCloseTo(0.05 / 0.425, 12);
  });
  it("graded, uncertain evidence (Jeffrey's rule)", () => {
    const r = 0.45 / 0.575;
    const w = 0.05 / 0.425;
    expect(evidenceUpdate(0.5, { score: 0.5, confidence: 0.8, S: 0.1, G: 0.25 })).toBeCloseTo(0.8 * (0.5 * r + 0.5 * w) + 0.2 * 0.5, 12);
    expect(evidenceUpdate(0.5, { score: 1, confidence: 0, S: 0.1, G: 0.25 })).toBe(0.5); // no confidence: the prior
    expect(evidenceUpdate(0.5, { score: 1, confidence: 1, S: 0.1, G: 0.25 })).toBeCloseTo(r, 12);
    expect(evidenceUpdate(0.5, { score: 0, confidence: 1, S: 0.1, G: 0.25 })).toBeCloseTo(w, 12);
  });
  it('learn', () => {
    expect(learn(0.5, 0.1)).toBeCloseTo(0.55, 12);
    expect(learn(1, 0.5)).toBe(1);
  });
  it('one full application: first right answer on a 4-option multiple choice', () => {
    const r = applyEvidence(null, P, { at: t0, score: 1, confidence: 1, support: 0, formatGuess: 0.25 });
    expect(r.pBefore).toBeCloseTo(0.2, 12);
    const post = (0.2 * 0.9) / (0.2 * 0.9 + 0.8 * 0.25);
    expect(r.pAfter).toBeCloseTo(post + (1 - post) * 0.1, 12);
    expect(r.used).toEqual({ L0: 0.2, T: 0.1, G: 0.25, S: 0.1, H: 7 });
    expect(r.state.evidenceCount).toBe(1);
    expect(r.state.opportunities).toBe(1);
  });
  it("a skill's own G takes precedence over the format guess", () => {
    const r = applyEvidence(null, resolveParams({ G: 0.1 }), { at: t0, score: 1, confidence: 1, support: 0, formatGuess: 0.25 });
    expect(r.used.G).toBe(0.1);
  });
});

describe('guess by support', () => {
  it('G_eff = G + (1 - G) h', () => {
    expect(guessEffective(0.25, 0)).toBe(0.25);
    expect(guessEffective(0.25, 0.33)).toBeCloseTo(0.25 + 0.75 * 0.33, 12);
    expect(guessEffective(0.02, 1)).toBe(1);
    expect(guessEffective(0.25, 2)).toBe(1); // h clamped to 1
  });
  it('a hint makes a right answer count for less', () => {
    const unaided = applyEvidence(null, P, { at: t0, score: 1, confidence: 1, support: 0, formatGuess: 0.25 }).pAfter;
    const hinted = applyEvidence(null, P, { at: t0, score: 1, confidence: 1, support: 0.33, formatGuess: 0.25 }).pAfter;
    const given = applyEvidence(null, P, { at: t0, score: 1, confidence: 1, support: 1, formatGuess: 0.25 }).pAfter;
    expect(hinted).toBeLessThan(unaided);
    expect(given).toBeCloseTo(learn(0.2, 0.1), 12); // answer given: no information, only learning
  });
});

describe('half-life rule', () => {
  it('doubles after an unaided success at or after the due time, not before', () => {
    let s = applyEvidence(null, P, { at: t0, score: 1, confidence: 1, support: 0, formatGuess: 0.02 }).state;
    for (let i = 1; i <= 3; i += 1) s = applyEvidence(s, P, { at: at(i * 0.01), score: 1, confidence: 1, support: 0, formatGuess: 0.02 }).state;
    expect(s.p).toBeGreaterThan(0.8);
    const due = dueAt(s.p, s.l0, s.halfLife, s.lastAt!);
    const early = applyEvidence(s, P, { at: new Date(due.getTime() - DAY), score: 1, confidence: 1, support: 0, formatGuess: 0.02 });
    expect(early.halfLifeAfter).toBe(7);
    const onTime = applyEvidence(s, P, { at: due, score: 1, confidence: 1, support: 0, formatGuess: 0.02 });
    expect(onTime.halfLifeAfter).toBe(14);
    const hinted = applyEvidence(s, P, { at: due, score: 1, confidence: 1, support: 0.33, formatGuess: 0.02 });
    expect(hinted.halfLifeAfter).toBe(7);
  });
  it('halves after an unaided failure; clamped to 1-180 days', () => {
    const s = { ...initialState(P), lastAt: t0, evidenceCount: 1 };
    expect(applyEvidence(s, P, { at: at(1), score: 0, confidence: 1, support: 0, formatGuess: 0.25 }).halfLifeAfter).toBe(3.5);
    expect(applyEvidence({ ...s, halfLife: 1.5 }, P, { at: at(1), score: 0, confidence: 1, support: 0, formatGuess: 0.25 }).halfLifeAfter).toBe(1);
    expect(applyEvidence({ ...s, halfLife: 120, p: 0.99 }, P, { at: at(400), score: 1, confidence: 1, support: 0, formatGuess: 0.25 }).halfLifeAfter).toBe(180);
    // careless errors and the first evidence leave H alone
    expect(applyEvidence(s, P, { at: at(1), score: 0, confidence: 1, support: 0, formatGuess: 0.25, errorCause: 'careless' }).halfLifeAfter).toBe(7);
    expect(applyEvidence(null, P, { at: t0, score: 0, confidence: 1, support: 0, formatGuess: 0.25 }).halfLifeAfter).toBe(7);
  });
});

describe('several skills, error causes, prerequisites', () => {
  it('blame: the named skill takes it all, else in proportion to 1 - P(L)', () => {
    expect([...blameSplit([{ id: 'a', p: 0.9 }, { id: 'b', p: 0.4 }], 'a')]).toEqual([['a', 1], ['b', 0]]);
    const split = blameSplit([{ id: 'a', p: 0.9 }, { id: 'b', p: 0.4 }]);
    expect(split.get('a')).toBeCloseTo(0.1 / 0.7, 12);
    expect(split.get('b')).toBeCloseTo(0.6 / 0.7, 12);
    expect([...blameSplit([{ id: 'a', p: 1 }, { id: 'b', p: 1 }]).values()]).toEqual([0.5, 0.5]);
    expect(blameSplit([]).size).toBe(0);
  });
  it('a wrong answer moves a skill only by its share of the blame', () => {
    const full = evidenceUpdate(0.6, { score: 0, confidence: 1, S: 0.1, G: 0.25 });
    const half = evidenceUpdate(0.6, { score: 0, confidence: 1, S: 0.1, G: 0.25, blame: 0.5 });
    expect(half).toBeCloseTo(0.5 * full + 0.5 * 0.6, 12);
    expect(evidenceUpdate(0.6, { score: 0, confidence: 1, S: 0.1, G: 0.25, blame: 0 })).toBe(0.6);
  });
  it('careless errors are slips: no change from the evidence, learning still applies', () => {
    expect(evidenceUpdate(0.6, { score: 0, confidence: 1, S: 0.1, G: 0.25, errorCause: 'careless' })).toBe(0.6);
    const r = applyEvidence({ ...initialState(P), p: 0.6, lastAt: t0, evidenceCount: 1 }, P, { at: t0, score: 0, confidence: 1, support: 0, formatGuess: 0.25, errorCause: 'careless' });
    expect(r.pAfter).toBeCloseTo(learn(0.6, 0.1), 12);
  });
  it('language errors route to the cross-subject skill when there is one (Phase 2 supplies it)', () => {
    expect(routeError('language', 'math.ratio', 'shared.academic-vocab')).toBe('shared.academic-vocab');
    expect(routeError('language', 'math.ratio', null)).toBe('math.ratio');
    expect(routeError('concept', 'math.ratio', 'shared.academic-vocab')).toBe('math.ratio');
    expect(routeError('careless', 'math.ratio', 'shared.academic-vocab')).toBe('math.ratio');
  });
  it('L0_eff = L0 * min(1, mean prerequisite mastery / 0.95)', () => {
    expect(l0Effective(0.2, [{ p: 0.95 }, { p: 0.475 }])).toBeCloseTo(0.2 * (0.7125 / 0.95), 12);
    expect(l0Effective(0.2, [{ p: 1 }, { p: 1 }])).toBe(0.2);
    expect(l0Effective(0.2, [])).toBe(0.2);
    expect(l0Effective(0.2, [{ p: 0.95, strength: 1 }, { p: 0, strength: 0 }])).toBe(0.2); // strength 0 ignored
    expect(initialState(P, [{ p: 0.475 }]).p).toBeCloseTo(0.1, 12);
  });
});

describe('status, trend, decay to now', () => {
  it('not started, learning, mastered, due (only a learned skill that forgetting took below 0.8)', () => {
    expect(skillStatus(null, t0)).toBe('not_started');
    const base = { l0: 0.2, halfLife: 7, lastAt: t0, evidenceCount: 3 };
    expect(skillStatus({ ...base, p: 0.97 }, t0)).toBe('mastered');
    expect(skillStatus({ ...base, p: 0.6 }, t0)).toBe('learning');
    expect(skillStatus({ ...base, p: 0.6 }, at(30))).toBe('learning');
    expect(skillStatus({ ...base, p: 0.97 }, at(7))).toBe('due');
    expect(masteryNow({ ...base, p: 0.9 }, at(7))).toBeCloseTo(0.55, 12);
  });
  it('trend', () => {
    expect(trendOf(null)).toBe('new');
    expect(trendOf({ p: 0.5, pPrevious: 0.3, evidenceCount: 2 })).toBe('up');
    expect(trendOf({ p: 0.3, pPrevious: 0.5, evidenceCount: 2 })).toBe('down');
    expect(trendOf({ p: 0.5, pPrevious: 0.49, evidenceCount: 2 })).toBe('steady');
  });
  it('stuck counter: opportunities since last at the mastery line', () => {
    let s = initialState(P);
    for (let i = 0; i < KT_THRESHOLDS.stuckAfter; i += 1) s = applyEvidence(s, P, { at: at(i), score: 0, confidence: 1, support: 0, formatGuess: 0.25 }).state;
    expect(s.opportunitiesSinceMastered).toBe(10);
  });
  it('production confirmation needs an unaided, fully right free-response item', () => {
    const a = applyEvidence(null, P, { at: t0, score: 1, confidence: 1, support: 0.33, formatGuess: 0.02, freeResponse: true }).state;
    expect(a.unaidedFreeResponseOk).toBe(false);
    const b = applyEvidence(a, P, { at: at(1), score: 1, confidence: 1, support: 0, formatGuess: 0.25 }).state;
    expect(b.unaidedFreeResponseOk).toBe(false);
    const c = applyEvidence(b, P, { at: at(2), score: 1, confidence: 1, support: 0, formatGuess: 0.02, freeResponse: true }).state;
    expect(c.unaidedFreeResponseOk).toBe(true);
  });
});

describe('random checks (fixed seed)', () => {
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  it('0 <= P <= 1 always; a right answer never lowers P after the evidence step; same input, same output', () => {
    for (let i = 0; i < 5000; i += 1) {
      const params = resolveParams({ L0: rnd(), T: 0.01 + rnd() * 0.49, S: rnd() * 0.1, H: 1 + rnd() * 179, ...(rnd() < 0.3 ? { G: rnd() * 0.3 } : {}) });
      const p = rnd();
      const G = rnd() * 0.5;
      const h = rnd() < 0.5 ? 0 : rnd();
      const c = rnd();
      const right = evidenceUpdate(p, { score: 1, confidence: c, S: params.S, G: guessEffective(G, h) });
      expect(right).toBeGreaterThanOrEqual(p - 1e-12);
      const wrong = evidenceUpdate(p, { score: 0, confidence: c, S: params.S, G: guessEffective(G, h) });
      expect(wrong).toBeLessThanOrEqual(p + 1e-12);
      const prev = { ...initialState(params), p, lastAt: t0, evidenceCount: 1 };
      const ev = { at: at(rnd() * 60), score: rnd(), confidence: c, support: h, formatGuess: G, blame: rnd() };
      const a = applyEvidence(prev, params, ev);
      const b = applyEvidence(prev, params, ev);
      expect(a).toEqual(b);
      for (const v of [a.pBefore, a.pAfter, a.state.p]) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
      expect(a.state.halfLife).toBeGreaterThanOrEqual(1);
      expect(a.state.halfLife).toBeLessThanOrEqual(180);
    }
  });
});
