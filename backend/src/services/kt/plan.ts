// Knowledge tracing: the tutor's session plan (plan §3; spec "Tutor decisions"). PURE: callers pass the skills of one subject with
// their states, the latest assessment errors and the time. Numbers come from engine.ts thresholds (config, not code paths).
//   1. Review first: learned skills (mastered, or once at 0.8+) whose decayed P(L) fell below 0.8 open the session, capped at
//      20% of its turns (floor of 20% of the real session length, never more turns than skills to review). With dueOnlyReview off
//      (the old rule) the latest assessment errors join the review too.
//   2. Next: skills not mastered whose prerequisites are all at 0.8+, in curriculum order (code / order). Mastered skills never
//      come back to "next": "mastered" is a lasting status (engine.ts); forgetting only makes them due for review.
//   3. Move on when the skill is mastered: P at its line (recognition 0.90, production 0.95 plus one unaided free-response item)
//      and unaided right answers on two different days. At the line but not yet confirmed: needsConfirmation. A skill that only
//      lacks another day's answer (it already has today's) waits: it leaves "next" for the rest of today and comes back as the
//      confirmation in a later session, so the session moves on instead of re-practising a skill the learner already knows.
//   4. Stuck: 10 opportunities without reaching 0.95: switch method, and step back to the nearest prerequisite below 0.8.
//   5. First move (learning method 1, switch retrievalFirst, off by default): on a skill with evidence and P(L) >= 0.3 the
//      session's first move on it is one unaided recall question ("recall"); otherwise "teach". Below 0.3 a recall question would
//      ask for something not yet learned (Karpicke & Roediger 2008; Roediger & Butler 2011; Rowland 2014).
//   6. Review floor (learning method 2, switch reviewFloor, off by default): when a skill is due, a session of 2 or more turns
//      gives review at least 1 turn; short real sessions (median 2 turns) otherwise never review (Cepeda et al. 2006).
//   7. Fading (learning method 3, switch fadeByMastery, off by default): for a procedural skill the stage comes from P(L): below
//      0.3 a full worked example, below 0.6 a problem with only the last step left, below 0.8 only the first step given, then an
//      independent problem. A known skill goes straight to independent (expertise reversal); a wrong answer lowers P, so the next
//      plan steps back one stage. Other skills: no stage (Sweller & Cooper 1985; Renkl 2014; Kalyuga et al. 2003).
//   8. Interleaving (learning method 4, switch interleaveReview, off by default): similar skills (graph siblings: they share a
//      prerequisite) at P(L) >= 0.6 come next to each other in review, so one follows the other; practice on a learned target
//      (P >= 0.6) mixes in a similar learned skill (mixWith). Never during first learning (Kornell & Bjork 2008; Taylor & Rohrer
//      2010; Rohrer et al. 2015).
import { weakPrerequisites } from '../objectiveGraph';
import { KT_THRESHOLDS, MASTERY_RULES, masteryNow, skillStatus, trendOf, type MasteryRule, type SkillState, type SkillStatus } from './engine';

export interface PlanSkill {
  id: string;
  code: string;
  order?: number;
  prerequisites: string[];
  skillType: 'recognition' | 'production';
  /** Learning method 3: what kind of knowledge it teaches (only procedural skills are faded). */
  teachingType?: 'procedural' | 'conceptual' | 'vocabulary' | null;
  /** null: no evidence yet. l0 is the starting level used when there is no state. */
  state: SkillState | null;
  l0: number;
}

export interface SessionPlan {
  review: { skillId: string; reason: 'due' | 'assessment_error'; p: number }[];
  /** How many of the session's turns review may take: floor(20% of the session's turns), at most one per skill to review. */
  reviewTurns: number;
  next: { skillId: string; p: number }[];
  /** The skill the session should teach (the goal skill when it is ready and not mastered, else the first ready one). */
  current: string | null;
  mastered: string[];
  needsConfirmation: string[];
  /** At the line with today's unaided right answer, waiting for another day's to be confirmed (not taught again today). */
  waitingForDay: string[];
  stuck: { skillId: string; opportunities: number; weakPrerequisites: string[]; stepBackTo: string | null }[];
  /** Learning method 3: the worked-example stage of each procedural skill (fadeByMastery on); absent for other skills. */
  fadeStage: Record<string, FadeStage>;
  /** Learning method 4: a similar learned skill to mix into practice on each learned skill (interleaveReview on). */
  mixWith: Record<string, string>;
  /** Learning method 4: review skills that have a similar skill next to them in the review order. */
  similarInReview: string[];
  /** The session's first move on each skill: recall (retrievalFirst on, seen before, P >= RECALL_MIN) or teach. */
  firstMove: Record<string, 'recall' | 'teach'>;
  skills: { skillId: string; status: SkillStatus; p: number; trend: ReturnType<typeof trendOf> }[];
}

/** Turns in a session when the caller does not say (the live default; config ktTuning().sessionTurns overrides it). */
export const DEFAULT_TURN_BUDGET = 10;
export type FadeStage = 'full' | 'late' | 'early' | 'independent';
/** P(L) lines between the fading stages: full below the first, last step left below the second, first step given below the third. */
export const FADE_LINES = [0.3, 0.6, 0.8] as const;
export function fadeStageFor(p: number): FadeStage {
  return p < FADE_LINES[0] ? 'full' : p < FADE_LINES[1] ? 'late' : p < FADE_LINES[2] ? 'early' : 'independent';
}
/** Below this P(L) the first move teaches: recall would ask for something not yet learned. */
export const RECALL_MIN = 0.3;
/** Learning method 4: interleave only skills at or above this P(L) (never during first learning). */
export const MIX_MIN = 0.6;
/** Similar skills: graph siblings (they share a prerequisite). */
export function siblings(skills: { id: string; prerequisites: string[] }[], id: string): string[] {
  const me = skills.find((s) => s.id === id);
  if (!me?.prerequisites.length) return [];
  return skills.filter((s) => s.id !== id && s.prerequisites.some((q) => me.prerequisites.includes(q))).map((s) => s.id);
}

export interface PlanOptions {
  /** The lasting status (default true). false: the old rule, mastered = P >= line now. */
  sticky?: boolean;
  /** Review only skills that are due (default true). */
  dueOnlyReview?: boolean;
  rules?: Record<'recognition' | 'production', MasteryRule>;
  /** Step aside for today at this P (with today's unaided right answer) instead of only at the line. */
  stepAsideAt?: number | null;
  /** A learned skill is due for review (and shown as due, not mastered) below this decayed P(L). Default 0.8. */
  reviewLine?: number;
  displayLine?: number | null;
  checkupDays?: number | null;
  /** Cold-start fast track: never wrong, the first N unaided answers right, today's among them: step aside for today. */
  fastTrack?: number | null;
  /** Learning method 1: the first move on a skill seen before is recall (default false). */
  retrievalFirst?: boolean;
  /** Learning method 2: at least 1 review turn when a skill is due and the session has 2 or more turns (default false). */
  reviewFloor?: boolean;
  /** Learning method 3: worked-example stage by P(L) for procedural skills (default false). */
  fadeByMastery?: boolean;
  /** Learning method 4: interleave similar learned skills (default false). */
  interleaveReview?: boolean;
}

export function planSession(input: { skills: PlanSkill[]; now: Date; recentErrorSkillIds?: string[]; goalSkillId?: string | null; turnBudget?: number; options?: PlanOptions }): SessionPlan {
  const { skills, now } = input;
  const sticky = input.options?.sticky !== false;
  const rules = input.options?.rules ?? MASTERY_RULES;
  const ruleOf = (s: PlanSkill) => rules[s.skillType === 'production' ? 'production' : 'recognition'];
  const byId = new Map(skills.map((s) => [s.id, s]));
  const p = (id: string) => {
    const s = byId.get(id);
    return s ? (s.state ? masteryNow(s.state, now) : s.l0) : 1; // a prerequisite outside this subject does not block
  };
  const ordered = [...skills].sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) || a.code.localeCompare(b.code, 'en', { numeric: true }) || a.id.localeCompare(b.id));
  const status = new Map(skills.map((s) => [s.id, skillStatus(s.state, now, { sticky, reviewLine: input.options?.reviewLine, displayLine: input.options?.displayLine, checkupDays: input.options?.checkupDays })]));

  const review: SessionPlan['review'] = [];
  for (const s of ordered) if (status.get(s.id) === 'due') review.push({ skillId: s.id, reason: 'due', p: p(s.id) });
  if (input.options?.dueOnlyReview === false) {
    for (const id of input.recentErrorSkillIds ?? []) if (byId.has(id) && !review.some((r) => r.skillId === id)) review.push({ skillId: id, reason: 'assessment_error', p: p(id) });
  }
  // Learning method 4: similar learned skills next to each other in review (greedy: after each skill, its sibling if one is waiting).
  const mix = input.options?.interleaveReview === true;
  const similarInReview: string[] = [];
  if (mix && review.length > 1) {
    const rest = [...review];
    const out: typeof review = [rest.shift()!];
    while (rest.length) {
      const last = out[out.length - 1];
      const sib = last.p >= MIX_MIN ? siblings(skills, last.skillId) : [];
      const i = rest.findIndex((r) => sib.includes(r.skillId) && r.p >= MIX_MIN);
      if (i >= 0) { similarInReview.push(last.skillId, rest[i].skillId); out.push(rest.splice(i, 1)[0]); } else out.push(rest.shift()!);
    }
    review.splice(0, review.length, ...out);
  }
  const budget = Math.max(1, Math.floor(input.turnBudget ?? DEFAULT_TURN_BUDGET));
  const share = Math.min(review.length, Math.floor(budget * KT_THRESHOLDS.reviewShare));
  const reviewTurns = input.options?.reviewFloor === true && budget >= 2 && review.some((r) => r.reason === 'due') ? Math.max(1, share) : share;

  // Mastered: the lasting status (sticky), else the old rule (P at the line now, plus the free-response confirmation).
  const confirmed = (s: PlanSkill) => !ruleOf(s).needFreeResponse || Boolean(s.state?.unaidedFreeResponseOk);
  const isMastered = (s: PlanSkill) => (sticky && typeof s.state?.mastered === 'boolean' ? s.state.mastered : p(s.id) >= ruleOf(s).line && confirmed(s));
  const mastered = ordered.filter(isMastered).map((s) => s.id);
  const needsConfirmation = ordered.filter((s) => !isMastered(s) && p(s.id) >= ruleOf(s).line).map((s) => s.id);
  const today = now.toISOString().slice(0, 10);
  const stepAside = input.options?.stepAsideAt ?? null;
  const waits = (s: PlanSkill) => {
    const days = s.state?.unaidedCorrectDays ?? [];
    if (stepAside !== null && !isMastered(s) && p(s.id) >= stepAside && days.includes(today)) return true;
    const ft = input.options?.fastTrack ?? null;
    const st = s.state;
    if (ft !== null && st && !isMastered(s) && (st.rightStreak ?? 0) >= ft && st.rightStreak === st.evidenceCount && days.includes(today)) return true;
    if (!needsConfirmation.includes(s.id)) return false;
    const onlyDayMissing = confirmed(s) && days.length < ruleOf(s).needDays;
    return onlyDayMissing && days.includes(today);
  };
  const waitingForDay = ordered.filter(waits).map((s) => s.id);
  const next = ordered
    .filter((s) => !isMastered(s) && !waits(s) && s.prerequisites.every((q) => p(q) >= KT_THRESHOLDS.ready || (sticky && byId.get(q)?.state?.mastered === true)))
    .map((s) => ({ skillId: s.id, p: p(s.id) }));

  const nodes = skills.map((s) => ({ id: s.id, prerequisiteObjectiveIds: s.prerequisites.filter((q) => byId.has(q)) }));
  const isMet = (id: string) => p(id) >= KT_THRESHOLDS.ready;
  const stuck = ordered
    .filter((s) => s.state && s.state.opportunitiesSinceMastered >= KT_THRESHOLDS.stuckAfter && !isMastered(s))
    .map((s) => {
      const weak = weakPrerequisites(nodes, s.id, isMet).map((w) => w.id);
      return { skillId: s.id, opportunities: s.state!.opportunitiesSinceMastered, weakPrerequisites: weak, stepBackTo: weak[0] ?? null };
    });

  const goal = input.goalSkillId && byId.has(input.goalSkillId) ? input.goalSkillId : null;
  const goalStuck = stuck.find((x) => x.skillId === goal);
  const current = goalStuck?.stepBackTo ?? (goal && next.some((n) => n.skillId === goal) ? goal : next[0]?.skillId ?? null);
  const firstMove = Object.fromEntries(ordered.map((s) => [s.id, input.options?.retrievalFirst === true && (s.state?.evidenceCount ?? 0) > 0 && p(s.id) >= RECALL_MIN ? 'recall' : 'teach'])) as SessionPlan['firstMove'];
  const learned = (id: string) => p(id) >= MIX_MIN || byId.get(id)?.state?.mastered === true;
  const mixWith: Record<string, string> = {};
  if (mix) for (const s of ordered) if ((s.state?.evidenceCount ?? 0) > 0 && learned(s.id)) { const sib = siblings(skills, s.id).find((x) => (byId.get(x)?.state?.evidenceCount ?? 0) > 0 && learned(x)); if (sib) mixWith[s.id] = sib; }
  const fadeStage = input.options?.fadeByMastery === true
    ? Object.fromEntries(ordered.filter((s) => s.teachingType === 'procedural').map((s) => [s.id, fadeStageFor(p(s.id))])) as SessionPlan['fadeStage']
    : {};
  return {
    review, reviewTurns, next, current, mastered, needsConfirmation, waitingForDay, stuck, firstMove, fadeStage, mixWith, similarInReview: [...new Set(similarInReview)],
    skills: ordered.map((s) => ({ skillId: s.id, status: status.get(s.id)!, p: p(s.id), trend: trendOf(s.state) })),
  };
}
