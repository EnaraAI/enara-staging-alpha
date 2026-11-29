// Knowledge tracing: the tutor's session plan (plan §3; spec "Tutor decisions"). PURE: callers pass the skills of one subject with
// their states, the latest assessment errors and the time. Numbers come from engine.ts thresholds (config, not code paths).
//   1. Review first: learned skills whose decayed P(L) fell below 0.8, plus the latest assessment errors, open the session,
//      capped at 20% of its turns.
//   2. Next: skills whose prerequisites are all at 0.8+ and whose own P(L) is below 0.95, in curriculum order (code / order).
//   3. Move on at 0.95; a production skill also needs one unaided free-response item (needsConfirmation).
//   4. Stuck: 10 opportunities without reaching 0.95: switch method, and step back to the nearest prerequisite below 0.8.
import { weakPrerequisites } from '../objectiveGraph';
import { KT_THRESHOLDS, masteryNow, skillStatus, trendOf, type SkillState, type SkillStatus } from './engine';

export interface PlanSkill {
  id: string;
  code: string;
  order?: number;
  prerequisites: string[];
  skillType: 'recognition' | 'production';
  /** null: no evidence yet. l0 is the starting level used when there is no state. */
  state: SkillState | null;
  l0: number;
}

export interface SessionPlan {
  review: { skillId: string; reason: 'due' | 'assessment_error'; p: number }[];
  /** How many of the session's turns review may take (20% of the budget; at least 1 when there is anything to review). */
  reviewTurns: number;
  next: { skillId: string; p: number }[];
  /** The skill the session should teach (the goal skill when it is ready and not mastered, else the first ready one). */
  current: string | null;
  mastered: string[];
  needsConfirmation: string[];
  stuck: { skillId: string; opportunities: number; weakPrerequisites: string[]; stepBackTo: string | null }[];
  skills: { skillId: string; status: SkillStatus; p: number; trend: ReturnType<typeof trendOf> }[];
}

export const DEFAULT_TURN_BUDGET = 20;

export function planSession(input: { skills: PlanSkill[]; now: Date; recentErrorSkillIds?: string[]; goalSkillId?: string | null; turnBudget?: number }): SessionPlan {
  const { skills, now } = input;
  const byId = new Map(skills.map((s) => [s.id, s]));
  const p = (id: string) => {
    const s = byId.get(id);
    return s ? (s.state ? masteryNow(s.state, now) : s.l0) : 1; // a prerequisite outside this subject does not block
  };
  const ordered = [...skills].sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) || a.code.localeCompare(b.code, 'en', { numeric: true }) || a.id.localeCompare(b.id));
  const status = new Map(skills.map((s) => [s.id, skillStatus(s.state, now)]));

  const review: SessionPlan['review'] = [];
  for (const s of ordered) if (status.get(s.id) === 'due') review.push({ skillId: s.id, reason: 'due', p: p(s.id) });
  for (const id of input.recentErrorSkillIds ?? []) if (byId.has(id) && !review.some((r) => r.skillId === id)) review.push({ skillId: id, reason: 'assessment_error', p: p(id) });
  const budget = Math.max(1, input.turnBudget ?? DEFAULT_TURN_BUDGET);
  const reviewTurns = review.length ? Math.max(1, Math.floor(budget * KT_THRESHOLDS.reviewShare)) : 0;

  const confirmed = (s: PlanSkill) => s.skillType !== 'production' || Boolean(s.state?.unaidedFreeResponseOk);
  const mastered = ordered.filter((s) => p(s.id) >= KT_THRESHOLDS.mastered && confirmed(s)).map((s) => s.id);
  const needsConfirmation = ordered.filter((s) => p(s.id) >= KT_THRESHOLDS.mastered && !confirmed(s)).map((s) => s.id);
  const next = ordered
    .filter((s) => (p(s.id) < KT_THRESHOLDS.mastered || needsConfirmation.includes(s.id)) && s.prerequisites.every((q) => p(q) >= KT_THRESHOLDS.ready))
    .map((s) => ({ skillId: s.id, p: p(s.id) }));

  const nodes = skills.map((s) => ({ id: s.id, prerequisiteObjectiveIds: s.prerequisites.filter((q) => byId.has(q)) }));
  const isMet = (id: string) => p(id) >= KT_THRESHOLDS.ready;
  const stuck = ordered
    .filter((s) => s.state && s.state.opportunitiesSinceMastered >= KT_THRESHOLDS.stuckAfter && p(s.id) < KT_THRESHOLDS.mastered)
    .map((s) => {
      const weak = weakPrerequisites(nodes, s.id, isMet).map((w) => w.id);
      return { skillId: s.id, opportunities: s.state!.opportunitiesSinceMastered, weakPrerequisites: weak, stepBackTo: weak[0] ?? null };
    });

  const goal = input.goalSkillId && byId.has(input.goalSkillId) ? input.goalSkillId : null;
  const goalStuck = stuck.find((x) => x.skillId === goal);
  const current = goalStuck?.stepBackTo ?? (goal && next.some((n) => n.skillId === goal) ? goal : next[0]?.skillId ?? null);
  return {
    review, reviewTurns, next, current, mastered, needsConfirmation, stuck,
    skills: ordered.map((s) => ({ skillId: s.id, status: status.get(s.id)!, p: p(s.id), trend: trendOf(s.state) })),
  };
}
