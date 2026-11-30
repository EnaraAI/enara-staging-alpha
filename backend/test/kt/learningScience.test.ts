import { describe, expect, it } from 'vitest';
import { initialState, type SkillState } from '../../src/services/kt/engine';
import { RECALL_MIN, planSession, type PlanSkill } from '../../src/services/kt/plan';
import { resolveParams } from '../../src/services/kt/params';
import { ktTuning } from '../../src/services/kt/config';
import { KT_RECALL_LINE, ktLines } from '../../src/services/learningContext';
import { itemIndexFor, moveFor } from '../../src/scripts/ktSim';
import { withoutObjectives } from '../../src/services/errorsToWorkOn';

// Learning-science methods (docs/specs/tutor-learning-science-plan.md). Method 1: retrieval first.
const t0 = new Date('2026-12-01T08:00:00Z');
const P = resolveParams({});
const st = (p: number, o: Partial<SkillState> = {}): SkillState => ({ ...initialState(P), p, lastAt: t0, evidenceCount: 3, opportunities: 3, ...o });
const sk = (id: string, state: SkillState | null, o: Partial<PlanSkill> = {}): PlanSkill => ({ id, code: id, prerequisites: [], skillType: 'recognition', state, l0: 0.2, ...o });

describe('method 1: retrieval first', () => {
  const skills = [sk('seen', st(0.5)), sk('low', st(0.2)), sk('new', null, { l0: 0.6 }), sk('justAbove', st(RECALL_MIN))];
  it('off by default: every first move teaches', () => {
    expect(ktTuning({}).retrievalFirst).toBe(false);
    expect(Object.values(planSession({ now: t0, skills }).firstMove)).toEqual(['teach', 'teach', 'teach', 'teach']);
  });
  it('on: recall only for a skill seen before with P >= 0.3 (never for a new skill, even with a high starting level)', () => {
    expect(ktTuning({ KT_TUNING: '{"retrievalFirst":true}' }).retrievalFirst).toBe(true);
    const m = planSession({ now: t0, skills, options: { retrievalFirst: true } }).firstMove;
    expect(m).toEqual({ seen: 'recall', low: 'teach', new: 'teach', justAbove: 'recall' });
  });
  it('the tutor line: on the first turn on the target only, after review, and never with another opener', () => {
    const plan = { ...planSession({ now: t0, skills, options: { retrievalFirst: true } }), subjectId: 's', learnerId: 'l', at: t0.toISOString(), skillCodes: {} };
    expect(ktLines(plan, 'seen', 0)).toContain(KT_RECALL_LINE);
    expect(ktLines(plan, 'seen', 1)).not.toContain(KT_RECALL_LINE);
    expect(ktLines(plan, 'low', 0)).not.toContain(KT_RECALL_LINE);
    expect(ktLines(plan, 'seen', 0, { otherOpener: true })).not.toContain(KT_RECALL_LINE);
    const withReview = { ...plan, review: [{ skillId: 'low', reason: 'due' as const, p: 0.2 }], reviewTurns: 1 };
    expect(ktLines(withReview, 'seen', 0)).not.toContain(KT_RECALL_LINE);
    expect(ktLines(withReview, 'seen', 1)).toContain(KT_RECALL_LINE);
    const off = { ...planSession({ now: t0, skills }), subjectId: 's', learnerId: 'l', at: t0.toISOString(), skillCodes: {} };
    expect(ktLines(off, 'seen', 0)).not.toContain(KT_RECALL_LINE);
  });
  it('simulation: a recall move uses a code-graded item; other moves keep the item order', () => {
    expect(moveFor({ loadSensitive: false, draw: 0.9, recall: true }).kind).toBe('recall');
    expect(moveFor({ loadSensitive: false, draw: 0.9 }).kind).toBe('explain');
    const items = [{ format: 'free_response' }, { format: 'mcq' }, { format: 'free_response' }];
    expect(itemIndexFor(items, 0, true)).toBe(1);
    expect(itemIndexFor(items, 2, true)).toBe(1);
    expect(itemIndexFor(items, 2, false)).toBe(2);
  });
});

describe('method 2: review on KT due times', () => {
  const due = st(0.3, { mastered: true, masteredAt: new Date(t0.getTime() - 40 * 86_400_000), lastAt: new Date(t0.getTime() - 30 * 86_400_000) });
  const skills = [sk('d', due), sk('n', null)];
  it('a short session gives a due skill no review turn today; the floor gives it one (2+ turns, due only)', () => {
    expect(planSession({ now: t0, skills, turnBudget: 2 }).reviewTurns).toBe(0);
    expect(planSession({ now: t0, skills, turnBudget: 2, options: { reviewFloor: true } }).reviewTurns).toBe(1);
    expect(planSession({ now: t0, skills, turnBudget: 1, options: { reviewFloor: true } }).reviewTurns).toBe(0);
    expect(planSession({ now: t0, skills, turnBudget: 10, options: { reviewFloor: true } }).reviewTurns).toBe(1); // one skill due
    expect(planSession({ now: t0, skills: [sk('n', null)], turnBudget: 3, options: { reviewFloor: true } }).reviewTurns).toBe(0); // nothing due
    expect(ktTuning({}).reviewFloor).toBe(false);
    expect(ktTuning({}).ktReviewSource).toBe(false);
  });
  it('one review source: error reviews on a skill KT reviews leave the brief, the rest stay', () => {
    const w = { items: [{ objectiveId: 'd', errorCode: 'x', occurrences: 2 }, { objectiveId: 'n', errorCode: 'y', occurrences: 1 }], lines: ['old'], guardTexts: [] };
    const out = withoutObjectives(w, ['d'])!;
    expect(out.items.map((i) => i.objectiveId)).toEqual(['n']);
    expect(out.lines.join(' ')).not.toBe('old');
    expect(withoutObjectives(w, ['d', 'n'])).toBeNull();
    expect(withoutObjectives(null, ['d'])).toBeNull();
  });
});
