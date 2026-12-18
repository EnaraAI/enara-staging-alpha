// methodBandit, database side of steps 1 and 3 (owner approved 18 Dec 2026, shadow only; docs/tutor/METHOD_BANDIT_PLAN.md).
//
// Step 1: the shadow log. When a NEW PedagogicalDecision is recorded and the deciding rule is soft, one MethodBanditLog row is
// written with the rules' pick (what the student gets, unchanged) and the bandit's pick from this school's stats. Nothing here
// returns a plan or touches the one the tutor uses: the bandit's pick only reaches the log.
// Step 3: the read-only shadow report.
// Every path is wrapped so a bandit failure can never break a tutor turn; failures are logged.

import { randomUUID } from 'crypto';
import { engineV2 } from './engineV2';
import { planWithTrace, type PlanInput } from './pedagogyPolicy';
import { armSet, armsFor, clusterKey, isSoftRule, shadowDecide, type BanditContext, type CountMap, type Rng } from './methodBandit';
import { settleRewards } from './methodBanditReward';
import { MethodBanditLog, MethodBanditStat } from '../models/MethodBandit';
import { logger, serializeError } from '../utils/logging';

export const methodBanditOn = (): boolean => engineV2('methodBandit');

export interface ShadowHookArgs {
  institutionId?: string;
  studentId: string;
  objectiveId: string;
  decisionId: string;
  tutorSessionId?: string;
  input: PlanInput;
  /** The taught main method (the plan the student gets). */
  taughtPrimary: string;
  /** planner2: lesson.methodRule; absent with planner2 off (then planWithTrace's ruleId, computed here). */
  ruleId?: string;
  /** planner2: allowedMain for the lesson shape (and the teacher's choice). */
  allowPrimary?: (id: string) => boolean;
  /** Hard cases outside the rule rows: planner2's switchMove changed the main method, or KT marked the target stuck. */
  hardOverride?: boolean;
  ctx: BanditContext;
  rng?: Rng;
}

/**
 * The hook in buildObjectiveContext. Returns false (and touches nothing) when the switch is off, there is no school, the rule is
 * hard, or anything fails; true once a shadow row was written. Never throws.
 */
export async function banditShadowHook(a: ShadowHookArgs): Promise<boolean> {
  try {
    if (!methodBanditOn()) return false;
    if (!a.institutionId) return false;
    // Step 2: settle this learner's earlier rows first, on every new decision (fire-and-forget; its own failures are logged).
    void settleRewards({ institutionId: a.institutionId, studentId: a.studentId, limit: 20 }).catch((error) =>
      logger.warn('method_bandit_settle_failed', { error: serializeError(error) }));
    if (a.hardOverride) return false;
    const ruleId = a.ruleId ?? planWithTrace(a.input).ruleId;
    if (!isSoftRule(ruleId)) return false;
    return await recordShadowDecision({ ...a, ruleId });
  } catch (error) {
    logger.warn('method_bandit_shadow_failed', { error: serializeError(error) });
    return false;
  }
}

const toCounts = (rows: { arm: string; S?: number; F?: number }[]): CountMap =>
  Object.fromEntries(rows.map((r) => [r.arm, { S: r.S ?? 0, F: r.F ?? 0 }]));

async function recordShadowDecision(a: ShadowHookArgs & { ruleId: string; institutionId?: string }): Promise<boolean> {
  const institutionId = a.institutionId!;
  // The stats are read for this decision's arms and cluster only (bounded, lean).
  const arms = armSet(armsFor(a.input, a.allowPrimary), a.taughtPrimary);
  const key = clusterKey(a.ctx);
  const [clusterRows, learnerRows] = await Promise.all([
    MethodBanditStat.find({ institutionId, scope: 'cluster', key, arm: { $in: arms } }).select('arm S F').limit(64).lean(),
    MethodBanditStat.find({ institutionId, scope: 'learner', key: a.studentId, arm: { $in: arms } }).select('arm S F').limit(64).lean(),
  ]);
  const d = shadowDecide({ input: a.input, ruleId: a.ruleId, rulePick: a.taughtPrimary, ctx: a.ctx, allowPrimary: a.allowPrimary, cluster: toCounts(clusterRows), learner: toCounts(learnerRows), rng: a.rng });
  if (!d) return false;
  await MethodBanditLog.create({
    id: `mb-${randomUUID()}`,
    institutionId,
    studentId: a.studentId,
    objectiveId: a.objectiveId,
    decisionId: a.decisionId,
    tutorSessionId: a.tutorSessionId,
    at: new Date(),
    ...d,
    status: 'pending',
  });
  return true;
}

// ---------------------------------------------------------------------------
// Step 3: shadow report (read-only). Counts and rates only: no learner ids in the output.

export interface ShadowStats {
  institutionId: string | 'all';
  logs: number;
  agreementRate: number | null;
  armSpread: { bandit: Record<string, number>; rules: Record<string, number> };
  logsPerRule: Record<string, number>;
  rewardStatus: Record<string, number>;
  /** Mean reward per arm actually taught (the rules' pick in shadow mode), over settled rows. */
  meanRewardPerArm: Record<string, { n: number; mean: number }>;
  perSchool?: { institutionId: string; logs: number; agreementRate: number | null }[];
}

type Bucket = { _id: string | null; n: number };
const toRecord = (rows: Bucket[]) => Object.fromEntries(rows.map((r) => [String(r._id ?? 'unknown'), r.n]));

export async function shadowStats(p: { institutionId?: string } = {}): Promise<ShadowStats> {
  const match = p.institutionId ? { institutionId: p.institutionId } : {};
  const [facets] = await MethodBanditLog.aggregate<{
    total: { n: number; agree: number }[];
    bandit: Bucket[]; rules: Bucket[]; perRule: Bucket[]; status: Bucket[];
    reward: { _id: string; n: number; mean: number }[];
    schools: { _id: string | null; n: number; agree: number }[];
  }>([
    { $match: match },
    {
      $facet: {
        total: [{ $group: { _id: null, n: { $sum: 1 }, agree: { $sum: { $cond: [{ $eq: ['$banditPick', '$rulePick'] }, 1, 0] } } } }],
        bandit: [{ $group: { _id: '$banditPick', n: { $sum: 1 } } }],
        rules: [{ $group: { _id: '$rulePick', n: { $sum: 1 } } }],
        perRule: [{ $group: { _id: '$ruleId', n: { $sum: 1 } } }],
        status: [{ $group: { _id: '$status', n: { $sum: 1 } } }],
        reward: [{ $match: { status: 'done', reward: { $type: 'number' } } }, { $group: { _id: '$rulePick', n: { $sum: 1 }, mean: { $avg: '$reward' } } }],
        schools: [{ $group: { _id: '$institutionId', n: { $sum: 1 }, agree: { $sum: { $cond: [{ $eq: ['$banditPick', '$rulePick'] }, 1, 0] } } } }, { $sort: { n: -1 } }, { $limit: 100 }],
      },
    },
  ]);
  const t = facets?.total[0];
  const rate = (agree: number, n: number) => (n ? Math.round((agree / n) * 1000) / 1000 : null);
  return {
    institutionId: p.institutionId ?? 'all',
    logs: t?.n ?? 0,
    agreementRate: t ? rate(t.agree, t.n) : null,
    armSpread: { bandit: toRecord(facets?.bandit ?? []), rules: toRecord(facets?.rules ?? []) },
    logsPerRule: toRecord(facets?.perRule ?? []),
    rewardStatus: toRecord(facets?.status ?? []),
    meanRewardPerArm: Object.fromEntries((facets?.reward ?? []).map((r) => [r._id, { n: r.n, mean: Math.round(r.mean * 1000) / 1000 }])),
    ...(p.institutionId ? {} : { perSchool: (facets?.schools ?? []).map((s) => ({ institutionId: String(s._id ?? 'unknown'), logs: s.n, agreementRate: rate(s.agree, s.n) })) }),
  };
}
