// Knowledge tracing: the database side of the session plan and the state report (plan §3). The rules are in plan.ts (pure).
// sessionPlan is called at the start of a tutor session and cached for the session; buildObjectiveContext reads it when the
// school's KT_ENGINE mode is 'on'. The state report backs GET /api/kt/state.
import { ErrorToWorkOn } from '../../models/ErrorToWorkOn';
import { teachingTypeOf } from '../teachingType';
import { LearningObjective } from '../../models/LearningObjective';
import { KtLearnerProfile, KtLedgerRow, KtMasteryState, type IKtMasteryState } from '../../models/KtLedger';
import { masteryNow, type SkillState } from './engine';
import { ktTuning } from './config';
import { UNASSIGNED_SUBJECT } from './ktService';
import { KT_PARAM_VERSION, resolveParams } from './params';
import { DEFAULT_TURN_BUDGET, planSession, type PlanSkill, type SessionPlan } from './plan';

const ERROR_WINDOW_DAYS = 14;
const CACHE_MS = 2 * 60 * 60 * 1000;
const cache = new Map<string, { at: number; plan: KtSessionPlan }>();

export type KtSessionPlan = SessionPlan & { subjectId: string; learnerId: string; at: string; skillCodes: Record<string, { code: string; title: string }> };

const toEngine = (s: IKtMasteryState, hFactor = 1): SkillState => ({
  hFactor: hFactor === 1 ? undefined : hFactor,
  p: s.p_mastery, pPrevious: s.p_previous ?? null, l0: s.l0, halfLife: s.half_life, lastAt: new Date(s.last_evidence_at), evidenceCount: s.evidence_count,
  opportunities: s.opportunities, opportunitiesSinceMastered: s.opportunities_since_mastered, unaidedFreeResponseOk: Boolean(s.unaided_free_response_ok),
  mastered: typeof s.mastered === 'boolean' ? s.mastered : undefined, masteredAt: s.mastered_at ? new Date(s.mastered_at) : null, unaidedCorrectDays: s.unaided_correct_days ?? [], rightStreak: s.right_streak ?? 0,
});

/** The subject of an objective as knowledge tracing sees it. */
export const subjectOf = (o: { subjectId?: string | null; subjectKey?: string | null }) => o.subjectId || o.subjectKey || UNASSIGNED_SUBJECT;

async function subjectSkills(institutionId: string | null | undefined, subjectId: string) {
  const subjectFilter = subjectId === UNASSIGNED_SUBJECT
    ? { $and: [{ $or: [{ subjectId: { $in: [null, ''] } }, { subjectId: { $exists: false } }] }, { $or: [{ subjectKey: { $in: [null, ''] } }, { subjectKey: { $exists: false } }] }] }
    : { $or: [{ subjectId }, { subjectId: { $in: [null, ''] }, subjectKey: subjectId }] };
  return LearningObjective.find({ ...(institutionId ? { institutionId } : {}), status: 'approved', ...subjectFilter })
    .select('id code title kt prerequisites prerequisiteObjectiveIds skillType teachingType subjectId subjectKey difficultyLevel').limit(300).lean();
}

/** The learner's forgetting factor when per-learner forgetting is on (else 1). */
export async function learnerForgetFactor(learnerId: string): Promise<number> {
  if (!ktTuning().learnerForgetting) return 1;
  return (await KtLearnerProfile.findOne({ learner_id: learnerId }).select('forget_factor').lean())?.forget_factor ?? 1;
}

/** Builds the plan for one learner and subject (goal: the session's objective). Cached per tutor session when a key is given. */
export async function sessionPlan(params: { learnerId: string; institutionId?: string | null; subjectId: string; goalSkillId?: string | null; now?: Date; turnBudget?: number; cacheKey?: string }): Promise<KtSessionPlan> {
  if (params.cacheKey) {
    const hit = cache.get(params.cacheKey);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.plan;
  }
  const now = params.now ?? new Date();
  const objectives = await subjectSkills(params.institutionId, params.subjectId);
  const ids = objectives.map((o) => o.id);
  const [states, errors, wrongRows] = await Promise.all([
    KtMasteryState.find({ learner_id: params.learnerId, skill_id: { $in: ids } }).lean(),
    ErrorToWorkOn.find({ studentId: params.learnerId, objectiveId: { $in: ids }, status: 'open' }).select('objectiveId').lean(),
    KtLedgerRow.find({ learner_id: params.learnerId, skill_id: { $in: ids }, kind: 'evidence', source: { $in: ['assessment', 'quiz'] }, score: { $lt: 0.5 }, occurred_at: { $gte: new Date(now.getTime() - ERROR_WINDOW_DAYS * 86_400_000) } })
      .select('skill_id occurred_at').sort({ occurred_at: -1 }).limit(50).lean(),
  ]);
  const stateOf = new Map(states.map((s) => [s.skill_id, s]));
  const hFactor = await learnerForgetFactor(params.learnerId);
  // A wrong assessment answer counts while it is the skill's latest evidence; an open error to work on counts as it is.
  const latestWrong = new Map<string, Date>();
  for (const r of wrongRows) if (!latestWrong.has(r.skill_id)) latestWrong.set(r.skill_id, new Date(r.occurred_at));
  const recent = [
    ...[...latestWrong].filter(([id, at]) => { const s = stateOf.get(id); return !s || new Date(s.last_evidence_at).getTime() <= at.getTime(); }).map(([id]) => id),
    ...errors.map((e) => e.objectiveId),
  ];
  const skills: PlanSkill[] = objectives.map((o, i) => {
    const s = stateOf.get(o.id);
    return {
      id: o.id, code: o.code, order: i, skillType: (o.skillType as PlanSkill['skillType']) ?? 'recognition', teachingType: teachingTypeOf(o),
      prerequisites: o.prerequisites?.length ? o.prerequisites.map((p) => p.objectiveId) : o.prerequisiteObjectiveIds ?? [],
      state: s && s.evidence_count > 0 ? toEngine(s, hFactor) : null,
      l0: s ? s.l0 : resolveParams(o.kt, { defaultH: ktTuning().defaultH }).L0,
    };
  });
  // Curriculum order: by code (numeric-aware), as the plan says; order indexes only break ties.
  skills.sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }));
  skills.forEach((s, i) => { s.order = i; });
  const tuning = ktTuning();
  const plan = planSession({ skills, now, recentErrorSkillIds: recent, goalSkillId: params.goalSkillId, turnBudget: params.turnBudget ?? tuning.sessionTurns ?? DEFAULT_TURN_BUDGET, options: { sticky: tuning.sticky, dueOnlyReview: tuning.dueOnlyReview, rules: tuning.rules, stepAsideAt: tuning.stepAsideAt, fastTrack: tuning.fastTrack, reviewLine: tuning.reviewLine, displayLine: tuning.displayLine, checkupDays: tuning.checkupDays, retrievalFirst: tuning.retrievalFirst, reviewFloor: tuning.reviewFloor, fadeByMastery: tuning.fadeByMastery, interleaveReview: tuning.interleaveReview } });
  const out: KtSessionPlan = { ...plan, subjectId: params.subjectId, learnerId: params.learnerId, at: now.toISOString(), skillCodes: Object.fromEntries(objectives.map((o) => [o.id, { code: o.code, title: o.title }])) };
  if (params.cacheKey) {
    if (cache.size > 2000) cache.clear();
    cache.set(params.cacheKey, { at: Date.now(), plan: out });
  }
  return out;
}

export function forgetSessionPlans() { cache.clear(); }

/** GET /api/kt/state: each skill's state (mastered / learning / due / not started), trend and a link to its evidence. */
export async function stateReport(params: { learnerId: string; institutionId?: string | null; subjectId: string; now?: Date }) {
  const now = params.now ?? new Date();
  const plan = await sessionPlan({ learnerId: params.learnerId, institutionId: params.institutionId, subjectId: params.subjectId, now });
  const states = new Map((await KtMasteryState.find({ learner_id: params.learnerId, skill_id: { $in: plan.skills.map((s) => s.skillId) } }).lean()).map((s) => [s.skill_id, s]));
  const hFactor = await learnerForgetFactor(params.learnerId);
  return {
    learnerId: params.learnerId,
    subjectId: params.subjectId,
    paramVersion: KT_PARAM_VERSION,
    at: now.toISOString(),
    skills: plan.skills.map((s) => {
      const st = states.get(s.skillId);
      return {
        skillId: s.skillId, code: plan.skillCodes[s.skillId]?.code, title: plan.skillCodes[s.skillId]?.title, state: s.status,
        pMastery: st && st.evidence_count > 0 ? Math.round(masteryNow(toEngine(st, hFactor), now) * 1000) / 1000 : null,
        trend: s.trend, evidenceCount: st?.evidence_count ?? 0, lastEvidenceAt: st?.last_evidence_at ? new Date(st.last_evidence_at).toISOString() : null,
        evidenceUrl: `/api/kt/evidence?learner=${encodeURIComponent(params.learnerId)}&skill=${encodeURIComponent(s.skillId)}`,
      };
    }),
    plan: { review: plan.review, reviewTurns: plan.reviewTurns, next: plan.next.slice(0, 10), current: plan.current, needsConfirmation: plan.needsConfirmation, waitingForDay: plan.waitingForDay, stuck: plan.stuck },
  };
}

/** The evidence behind one learner's skill: every ledger row, oldest first (any number opens to its evidence). */
export async function evidenceReport(learnerId: string, skillId: string) {
  const rows = await KtLedgerRow.find({ learner_id: learnerId, skill_id: skillId }).sort({ occurred_at: 1, recorded_at: 1 })
    .select('event_id kind replay_run_id source item_format score confidence support blame error_cause occurred_at recorded_at p_before p_after half_life_before half_life_after source_evidence_id param_version extractor_version note')
    .limit(500).lean();
  return rows.map(({ _id, ...r }) => { void _id; return r; });
}
