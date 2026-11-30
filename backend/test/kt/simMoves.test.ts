import { describe, expect, it } from 'vitest';
import { HiddenLearner, MOVE_EFFECT, T_EXPLAIN_SHARE, makeLearner, moveShare, siblingsOf, type SimSkill } from '../../src/scripts/ktSim/hidden';
import { noHarm, pairedDiff } from '../../src/scripts/ktSimCompare';
import { METRICS, type LearnerRun } from '../../src/scripts/ktSim/metrics';

// Learning-science PR ls-1: the simulation's teaching-move model (docs/specs/tutor-learning-science-plan.md).
const t0 = new Date('2026-12-01T08:00:00Z');
const at = (min: number) => new Date(t0.getTime() + min * 60_000);
const skills: SimSkill[] = [{ id: 'a', prerequisites: [] }, { id: 'b', prerequisites: ['a'] }, { id: 'c', prerequisites: ['a'] }, { id: 'd', prerequisites: [] }];
const profile = () => makeLearner('L', 'bkt', skills, 42);

describe('teaching moves: no effect reproduces today exactly', () => {
  it('an explain turn is the same opportunity as before, and the random sequence is unchanged', () => {
    const p = profile();
    const old = new HiddenLearner(p, skills, 7, t0, true, 'gradual');
    const neu = new HiddenLearner(p, skills, 7, t0, true, 'gradual', 'none');
    const a: boolean[] = []; const b: boolean[] = [];
    for (let i = 0; i < 60; i += 1) {
      const id = ['a', 'b', 'c', 'd'][i % 4];
      old.opportunity(id, at(i * 5), T_EXPLAIN_SHARE); neu.tutorTurn(id, at(i * 5), { kind: 'explain', overload: i % 3 === 0 });
      a.push(old.answer(id, at(i * 5 + 1), 0.25, false)); b.push(neu.answer(id, at(i * 5 + 1), 0.25, false));
      old.opportunity(id, at(i * 5 + 1), 1); neu.opportunity(id, at(i * 5 + 1), 1);
    }
    expect(b).toEqual(a);
    for (const s of skills) expect(neu.retention(s.id, at(400), 30)).toBe(old.retention(s.id, at(400), 30));
  });
  it('recall and independent turns teach nothing before the item, in every setting', () => {
    expect(moveShare('recall', false, 1)).toBe(0);
    expect(moveShare('independent', true, 0)).toBe(0);
    expect(moveShare('explain', false, 1)).toBe(T_EXPLAIN_SHARE);
  });
});

describe('teaching moves: research effects', () => {
  it('worked examples teach a new skill more (full > late > early), and nothing extra once known', () => {
    expect(moveShare('example_full', false, 1)).toBeCloseTo(T_EXPLAIN_SHARE + MOVE_EFFECT.exampleFull, 12);
    expect(moveShare('example_late', false, 0.5)).toBeCloseTo(T_EXPLAIN_SHARE + 0.5 * MOVE_EFFECT.exampleLate, 12);
    expect(moveShare('example_full', false, 0)).toBe(T_EXPLAIN_SHARE);
    expect(moveShare('example_full', true, 1)).toBe(T_EXPLAIN_SHARE);
  });
  it('a right recall of a known skill lengthens its half-life (testing effect), only with effects on', () => {
    const p = { ...profile(), S: 0, L0: { a: 0.9, b: 0.9, c: 0.9, d: 0.9 } };
    for (const effects of ['none', 'research'] as const) {
      const h = new HiddenLearner(p, skills, 3, t0, false, 'sudden', effects);
      h.known.set('d', true);
      const before = h.H('d');
      h.tutorTurn('d', at(1), { kind: 'recall' });
      expect(h.answer('d', at(2), 0.02, false)).toBe(true);
      expect(h.H('d')).toBeCloseTo(effects === 'none' ? before : before * (1 + MOVE_EFFECT.recallH), 9);
    }
  });
  it('siblings share a prerequisite; an item after a sibling is mixed and needs the right method', () => {
    expect(siblingsOf(skills).get('b')).toEqual(['c']);
    expect(siblingsOf(skills).get('d')).toEqual([]);
    const p = { ...profile(), S: 0 };
    const h = new HiddenLearner(p, skills, 5, t0, false, 'sudden', 'research');
    h.known.set('b', true); h.known.set('c', true);
    expect(h.isMixed('c')).toBe(false);
    h.answer('b', at(1), 0.02, false);
    expect(h.isMixed('c')).toBe(true);
    expect(h.pick('c')).toBeCloseTo(1 - MOVE_EFFECT.confusion * (1 - MOVE_EFFECT.d0), 12);
    const d0 = h.d.get('c')!;
    h.answer('c', at(2), 0.02, false);
    expect(h.d.get('c')!).toBeCloseTo(d0 + MOVE_EFFECT.mixedGain * (1 - d0), 12);
    h.newSession();
    expect(h.isMixed('b')).toBe(false);
    // The +30-day test mixes skills: lower with effects on for a skill with a sibling, unchanged without one.
    const none = new HiddenLearner(p, skills, 5, t0, false, 'sudden', 'none');
    none.known.set('b', true);
    const res = new HiddenLearner(p, skills, 5, t0, false, 'sudden', 'research');
    res.known.set('b', true);
    expect(res.retention('b', at(3), 30)).toBeLessThan(none.retention('b', at(3), 30));
    expect(res.retention('d', at(3), 30)).toBe(none.retention('d', at(3), 30));
  });
  it('an overloaded turn teaches less and raises the next slip, only with effects on', () => {
    const p = { ...profile(), T: 1 };
    const h = new HiddenLearner(p, skills, 9, t0, false, 'sudden', 'research');
    expect(h.tutorTurn('d', at(1), { kind: 'explain', overload: true })).toBeCloseTo(T_EXPLAIN_SHARE * (1 - MOVE_EFFECT.overloadShare), 12);
    const n = new HiddenLearner(p, skills, 9, t0, false, 'sudden', 'none');
    expect(n.tutorTurn('d', at(1), { kind: 'explain', overload: true })).toBe(T_EXPLAIN_SHARE);
  });
});

describe('method vs baseline comparison', () => {
  const run = (learner: string, o: Partial<LearnerRun>): LearnerRun => ({ learner, subject: 's', kind: 'bkt', condition: 'B', turns: 10, answers: [], newlyMastered: 2, retention7: 0.5, retention30: 0.3, enaraMastered: 4, falseMastered: 0, statusMastered: 4, statusFalse: 0, ...o });
  const base = Array.from({ length: 30 }, (_, i) => run(`l${i}`, { retention30: 0.3 + (i % 5) / 100 }));
  it('identical runs: zero difference, passes', () => {
    const d = pairedDiff(base, base, METRICS.retention30.fn, { resamples: 200 });
    expect(d.diff).toBe(0); expect(d.lo).toBe(0); expect(d.hi).toBe(0);
    const all = Object.fromEntries(['retention30', 'falseMasteryStatus', 'turnsPerMastered', 'turnsOnKnown'].map((k) => [k, pairedDiff(base, base, METRICS[k].fn, { resamples: 100 })]));
    expect(noHarm(all).pass).toBe(true);
  });
  it('clearly more false mastery, or 10% more turns, fails', () => {
    const worse = base.map((r) => ({ ...r, statusFalse: 1, turns: 11 }));
    const all = Object.fromEntries(['retention30', 'falseMasteryStatus', 'turnsPerMastered', 'turnsOnKnown'].map((k) => [k, pairedDiff(base, worse, METRICS[k].fn, { resamples: 100 })]));
    const v = noHarm(all);
    expect(v.pass).toBe(false);
    expect(v.checks.find((c) => c.metric === 'falseMasteryStatus')!.pass).toBe(false);
    expect(v.checks.find((c) => c.metric === 'turnsPerMastered')!.pass).toBe(false);
  });
});
