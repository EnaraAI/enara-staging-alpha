// When a teacher's score on one answer needs a reason (grading.controller scoreAnswer). Pure; exported for tests.
//   - An answer-key (rule) score changed: a reason.
//   - An engine answer a model graded (v3b, Mishkat or both; grader 'model:...' or 'mishkat:...'): the reference is the FINAL grade the
//     teacher sees pre-selected (with Mishkat7B, Mishkat's levels, not v3b's proposal). Keeping it needs no reason; different levels
//     (even with the same total) need one of the fixed reason codes (engineOverride). v3b's own proposal is not compared here: it is
//     shown to the teacher for information only. (Demo bug, 3 Dec 2026: keeping Mishkat's 6 failed because v3b had proposed 8.)
//   - Any other answer with an AI proposal: a score that differs from the proposal needs a reason (unchanged).
export interface Levels { criterionId: string; levelId?: string; points: number }
export interface OverrideInput {
  engineModelGrade: boolean;
  ruleScored: boolean;
  method: 'teacher' | 'ai_proposal';
  current: { points?: number | null; criterionScores?: Levels[] | null };
  next: { points: number; criterionScores?: Levels[] };
  proposalPoints?: number | null;
}

const sameLevels = (a?: Levels[] | null, b?: Levels[]): boolean => {
  if (!a?.length || !b?.length) return true; // nothing to compare level by level: the totals decide
  return b.every((x) => {
    const y = a.find((c) => c.criterionId === x.criterionId);
    return !!y && (y.levelId !== undefined && x.levelId !== undefined ? y.levelId === x.levelId : y.points === x.points);
  });
};

export function overrideCheck(p: OverrideInput): { engineOverride: boolean; overridesRule: boolean; overridesProposal: boolean } {
  const teacher = p.method === 'teacher';
  const engineOverride = p.engineModelGrade && teacher && (p.next.points !== p.current.points || !sameLevels(p.current.criterionScores, p.next.criterionScores));
  const overridesRule = p.ruleScored && typeof p.current.points === 'number' && p.next.points !== p.current.points;
  const overridesProposal = !p.engineModelGrade && teacher && typeof p.proposalPoints === 'number' && p.next.points !== p.proposalPoints;
  return { engineOverride, overridesRule, overridesProposal };
}
