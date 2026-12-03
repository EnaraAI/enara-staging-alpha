import { describe, expect, it } from 'vitest';
import { overrideCheck } from '../src/services/gradingOverride';

// When a teacher's score needs a reason (grading.controller scoreAnswer). The demo bug (3 Dec 2026): Mishkat's final levels 2/1/1/1/1
// (6) were pre-selected; v3b had proposed 2/1/2/2/1 (8); saving the pre-selected levels unchanged asked for a reason.
const lv = (pts: number[]) => ['task_completion', 'grammar_accuracy', 'vocabulary_range', 'organisation', 'mechanics'].map((c, i) => ({ criterionId: c, levelId: `p${pts[i]}`, points: pts[i] }));
const final = { points: 6, criterionScores: lv([2, 1, 1, 1, 1]) };

describe('reason needed when scoring an answer', () => {
  it('keeping the final engine grade (Mishkat\'s levels) needs no reason, although v3b proposed something else', () => {
    expect(overrideCheck({ engineModelGrade: true, ruleScored: false, method: 'teacher', current: final, next: { points: 6, criterionScores: lv([2, 1, 1, 1, 1]) }, proposalPoints: 8 }))
      .toEqual({ engineOverride: false, overridesRule: false, overridesProposal: false });
  });
  it('different levels from the final grade need a reason code, also when the total stays the same', () => {
    expect(overrideCheck({ engineModelGrade: true, ruleScored: false, method: 'teacher', current: final, next: { points: 8, criterionScores: lv([2, 1, 2, 2, 1]) }, proposalPoints: 8 }).engineOverride).toBe(true);
    expect(overrideCheck({ engineModelGrade: true, ruleScored: false, method: 'teacher', current: final, next: { points: 6, criterionScores: lv([1, 2, 1, 1, 1]) }, proposalPoints: 8 }).engineOverride).toBe(true);
  });
  it('an answer with only an AI proposal (not an engine model grade) still needs a reason to differ from the proposal', () => {
    expect(overrideCheck({ engineModelGrade: false, ruleScored: false, method: 'teacher', current: { points: 0 }, next: { points: 5 }, proposalPoints: 7 }).overridesProposal).toBe(true);
    expect(overrideCheck({ engineModelGrade: false, ruleScored: false, method: 'teacher', current: { points: 0 }, next: { points: 7 }, proposalPoints: 7 }).overridesProposal).toBe(false);
  });
  it('changing an answer-key score needs a reason; accepting the proposal never does', () => {
    expect(overrideCheck({ engineModelGrade: false, ruleScored: true, method: 'teacher', current: { points: 1 }, next: { points: 0 } }).overridesRule).toBe(true);
    expect(overrideCheck({ engineModelGrade: true, ruleScored: false, method: 'ai_proposal', current: final, next: { points: 8 }, proposalPoints: 8 })).toEqual({ engineOverride: false, overridesRule: false, overridesProposal: false });
  });
});
