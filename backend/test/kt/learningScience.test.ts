import { describe, expect, it } from 'vitest';
import { initialState, type SkillState } from '../../src/services/kt/engine';
import { RECALL_MIN, fadeStageFor, planSession, siblings, type PlanSkill } from '../../src/services/kt/plan';
import { teachingTypeOf } from '../../src/services/teachingType';
import { resolveParams } from '../../src/services/kt/params';
import { ktTuning } from '../../src/services/kt/config';
import { KT_FADE_LINES, KT_LOAD_LINE, KT_MIX_LINE, KT_RECALL_LINE, KT_SIMILAR_REVIEW, belowA2, ktLines } from '../../src/services/learningContext';
import { loadCheck, trimSteps } from '../../src/services/teachingQuality';
import { engineV2 } from '../../src/services/engineV2';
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
  it('KT_METHODS (deploy switch) turns listed methods on; KT_TUNING wins; unknown names are ignored', () => {
    const t = ktTuning({ KT_METHODS: 'retrievalFirst, fadeByMastery,loadCaps' });
    expect([t.retrievalFirst, t.fadeByMastery, t.reviewFloor, t.ktReviewSource, t.interleaveReview]).toEqual([true, true, false, false, false]);
    expect(ktTuning({ KT_METHODS: 'retrievalFirst', KT_TUNING: '{"retrievalFirst":false}' }).retrievalFirst).toBe(false);
    expect(ktTuning({ KT_METHODS: 'nothing' }).retrievalFirst).toBe(false);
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

describe('method 3: worked example -> partly solved -> independent', () => {
  it('teaching type: the teacher wins, then the subject; unknown means no fading', () => {
    expect(teachingTypeOf({ subjectId: 'math' })).toBe('procedural');
    expect(teachingTypeOf({ subjectId: 'sci-physics' })).toBe('procedural');
    expect(teachingTypeOf({ subjectId: 'en-efl' })).toBeNull();
    expect(teachingTypeOf({ subjectId: 'math', teachingType: 'conceptual' })).toBe('conceptual');
    expect(teachingTypeOf({ subjectId: 'en-efl', code: 'EN-VO-3' })).toBe('vocabulary');
  });
  it('the stage follows P(L), only for procedural skills, only with the switch on', () => {
    expect([0.1, 0.29, 0.3, 0.59, 0.6, 0.79, 0.8, 0.99].map(fadeStageFor)).toEqual(['full', 'full', 'late', 'late', 'early', 'early', 'independent', 'independent']);
    const skills = [sk('p1', st(0.1), { teachingType: 'procedural' }), sk('p2', st(0.9), { teachingType: 'procedural' }), sk('c', st(0.1), { teachingType: 'conceptual' })];
    expect(planSession({ now: t0, skills }).fadeStage).toEqual({});
    expect(ktTuning({}).fadeByMastery).toBe(false);
    const fs = planSession({ now: t0, skills, options: { fadeByMastery: true } }).fadeStage;
    expect(fs.p1).toBe('full'); expect(fs.p2).toBe('independent'); expect(fs.c).toBeUndefined();
  });
  it('the tutor line: the stage on the target; the recall question comes first when both apply', () => {
    const skills = [sk('p', st(0.5), { teachingType: 'procedural' })];
    const mk = (o: object) => ({ ...planSession({ now: t0, skills, options: o }), subjectId: 's', learnerId: 'l', at: t0.toISOString(), skillCodes: {} });
    expect(ktLines(mk({ fadeByMastery: true }), 'p', 0)).toContain(KT_FADE_LINES.late);
    const both = ktLines(mk({ fadeByMastery: true, retrievalFirst: true }), 'p', 0);
    expect(both).toContain(KT_RECALL_LINE); expect(both).not.toContain(KT_FADE_LINES.late);
    expect(ktLines(mk({ fadeByMastery: true, retrievalFirst: true }), 'p', 1)).toContain(KT_FADE_LINES.late);
    expect(moveFor({ loadSensitive: false, draw: 1, stage: 'independent' }).kind).toBe('independent');
    expect(moveFor({ loadSensitive: false, draw: 1, stage: 'full', recall: true }).kind).toBe('recall');
  });
});

describe('method 4: mix similar skills', () => {
  const old = (p: number) => st(p, { mastered: true, masteredAt: new Date(t0.getTime() - 40 * 86_400_000), lastAt: new Date(t0.getTime() - 5 * 86_400_000) });
  // b and d share the prerequisite a (siblings); c does not.
  const skills = [sk('a', st(0.99, { mastered: true })), sk('b', old(0.99), { prerequisites: ['a'] }), sk('c', old(0.99), { prerequisites: ['z'] }), sk('d', old(0.99), { prerequisites: ['a'] })];
  it('siblings share a prerequisite', () => {
    expect(siblings(skills, 'b')).toEqual(['d']);
    expect(siblings(skills, 'a')).toEqual([]);
  });
  it('off: review in curriculum order, no mixing', () => {
    const plan = planSession({ now: t0, skills, turnBudget: 20 });
    expect(plan.review.map((r) => r.skillId)).toEqual(['b', 'c', 'd']);
    expect(plan.mixWith).toEqual({});
    expect(ktTuning({}).interleaveReview).toBe(false);
  });
  it('on: similar learned skills come next to each other in review, and practice mixes in a similar learned skill', () => {
    const plan = planSession({ now: t0, skills, turnBudget: 20, options: { interleaveReview: true } });
    const order = plan.review.map((r) => r.skillId);
    expect(order.slice(0, 2)).toEqual(['b', 'd']);
    expect(plan.similarInReview.sort()).toEqual(['b', 'd']);
    const fresh = planSession({ now: t0, skills: [sk('a', st(0.99)), sk('b', st(0.7), { prerequisites: ['a'] }), sk('d', st(0.7), { prerequisites: ['a'] }), sk('e', st(0.2), { prerequisites: ['a'] })], options: { interleaveReview: true } });
    expect(fresh.mixWith.b).toBe('d');
    expect(fresh.mixWith.e).toBeUndefined(); // first learning: no mixing
  });
  it('the tutor lines: name the kind first; grade 4 and up; silent under another engine', () => {
    const mk = (o: object, sks = skills) => ({ ...planSession({ now: t0, skills: sks, turnBudget: 20, options: o }), subjectId: 's', learnerId: 'l', at: t0.toISOString(), skillCodes: {} });
    expect(ktLines(mk({ interleaveReview: true }), 'b', 0).join('\n')).toContain(KT_SIMILAR_REVIEW.trim());
    expect(ktLines(mk({ interleaveReview: true }), 'b', 0, { gradeLevel: 3 }).join('\n')).not.toContain(KT_SIMILAR_REVIEW.trim());
    const learnedPair = [sk('a', st(0.99)), sk('b', st(0.7), { prerequisites: ['a'] }), sk('d', st(0.7), { prerequisites: ['a'] })];
    expect(ktLines(mk({ interleaveReview: true }, learnedPair), 'b', 0)).toContain(KT_MIX_LINE('d'));
    expect(ktLines(mk({ interleaveReview: true }, learnedPair), 'b', 0, { otherOpener: true })).not.toContain(KT_MIX_LINE('d'));
    expect(ktLines(mk({}, learnedPair), 'b', 0)).not.toContain(KT_MIX_LINE('d'));
  });
});

describe('method 5: load caps for young children and EAL learners', () => {
  it('counts new terms, steps and instructions; within the caps or not', () => {
    expect(loadCheck('Great work! What is **area**?').within).toBe(true);
    const heavy = loadCheck('**Area** and **perimeter** differ.\n1. Measure.\n2. Multiply.\n3. Write the unit.\nWhat is the area? And the perimeter?');
    expect(heavy.newTerms).toBe(2); expect(heavy.steps).toBe(3); expect(heavy.instructions).toBe(2);
    expect(heavy.flags).toEqual(['too_many_new_terms', 'too_many_steps', 'too_many_instructions']);
    expect(loadCheck('الخطوة الأولى: اجمع.\nالخطوة الثانية: اطرح.\nالخطوة الثالثة: اقسم.\nما الناتج؟').steps).toBe(3);
  });
  it('the last resort keeps two steps and everything that is not a step', () => {
    const t = 'Here is how.\n1. Measure the sides.\n2. Multiply them.\n3. Write the unit.\n   (cm²)\n\nNow you try: 3 × 4?';
    expect(trimSteps(t)).toBe('Here is how.\n1. Measure the sides.\n2. Multiply them.\n\nNow you try: 3 × 4?');
  });
  it('EAL from the course level when known (below A2); the tutor line; the switch is named-only', () => {
    expect([belowA2('Pre-A1'), belowA2('A1'), belowA2('A2'), belowA2('Grade 8'), belowA2(undefined)]).toEqual([true, true, false, false, false]);
    expect(KT_LOAD_LINE).toContain('one new word');
    process.env.ENARA_ENGINE_V2 = 'all';
    expect(engineV2('loadCaps')).toBe(false);
    process.env.ENARA_ENGINE_V2 = 'loadCaps';
    expect(engineV2('loadCaps')).toBe(true);
    delete process.env.ENARA_ENGINE_V2;
  });
  it('simulation: a capped reply is never over the caps', () => {
    expect(moveFor({ loadSensitive: true, draw: 0, capped: false }).overload).toBe(true);
    expect(moveFor({ loadSensitive: true, draw: 0, capped: true }).overload).toBe(false);
  });
});
