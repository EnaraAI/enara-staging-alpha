import { Schema, model, models, type Model } from 'mongoose';

// methodBandit (owner approved 18 Dec 2026, shadow only; docs/tutor/METHOD_BANDIT_PLAN.md).
// Codes, ids and numbers only: no learner or tutor text is ever stored here. Kept per school (institutionId); pooling never
// mixes schools. Both collections are erased with the learner (studentErasure.ts).

export const BANDIT_LOG_STATUSES = ['pending', 'partial', 'done', 'no_data'] as const;
export type BanditLogStatus = (typeof BANDIT_LOG_STATUSES)[number];

/** One shadow decision: what the rules picked (and the student got) next to what the bandit would have picked, then its reward. */
export interface IMethodBanditLog {
  id: string;
  institutionId?: string;
  studentId: string;
  objectiveId: string;
  /** The PedagogicalDecision this shadow row belongs to (meta.teaching.decisionId on the replies). */
  decisionId: string;
  tutorSessionId?: string;
  at: Date;
  ruleId: string;
  rulePick: string;
  banditPick: string;
  arms: string[];
  /** Each arm's chance of being picked, from 1,000 draws (for the inverse-propensity check). */
  probs: Record<string, number>;
  clusterKey: string;
  contextCodes: Record<string, unknown>;
  banditVersion: string;
  // Reward (methodBanditReward.ts): each part already mapped to [0, 1].
  rewardNow?: number;
  rewardLater?: number;
  reward?: number;
  rewardedAt?: Date;
  status: BanditLogStatus;
}

const logSchema = new Schema<IMethodBanditLog>(
  {
    id: { type: String, required: true, unique: true },
    institutionId: String,
    studentId: { type: String, required: true },
    objectiveId: { type: String, required: true },
    decisionId: { type: String, required: true },
    tutorSessionId: String,
    at: { type: Date, required: true },
    ruleId: { type: String, required: true },
    rulePick: { type: String, required: true },
    banditPick: { type: String, required: true },
    arms: { type: [String], default: undefined },
    probs: { type: Schema.Types.Mixed },
    clusterKey: { type: String, required: true },
    contextCodes: { type: Schema.Types.Mixed },
    banditVersion: { type: String, required: true },
    rewardNow: Number,
    rewardLater: Number,
    reward: Number,
    rewardedAt: Date,
    status: { type: String, enum: BANDIT_LOG_STATUSES, default: 'pending', required: true },
  },
  { collection: 'method_bandit_logs', versionKey: false, minimize: false },
);
logSchema.index({ institutionId: 1, studentId: 1, status: 1, at: 1 });
logSchema.index({ institutionId: 1, at: -1 });
logSchema.index({ decisionId: 1 });

export const MethodBanditLog: Model<IMethodBanditLog> =
  (models.MethodBanditLog as Model<IMethodBanditLog>) || model<IMethodBanditLog>('MethodBanditLog', logSchema);

export const BANDIT_STAT_SCOPES = ['cluster', 'learner'] as const;
export type BanditStatScope = (typeof BANDIT_STAT_SCOPES)[number];

/** Summed rewards per arm: S += r, F += 1 - r. key = the cluster key, or the student id for scope 'learner'. */
export interface IMethodBanditStat {
  institutionId: string;
  scope: BanditStatScope;
  key: string;
  arm: string;
  S: number;
  F: number;
  /** scope 'learner' only (= key), so the learner's rows are erased with them. */
  studentId?: string;
  updatedAt?: Date;
}

const statSchema = new Schema<IMethodBanditStat>(
  {
    institutionId: { type: String, required: true },
    scope: { type: String, enum: BANDIT_STAT_SCOPES, required: true },
    key: { type: String, required: true },
    arm: { type: String, required: true },
    S: { type: Number, default: 0 },
    F: { type: Number, default: 0 },
    studentId: String,
  },
  { collection: 'method_bandit_stats', versionKey: false, timestamps: { createdAt: false, updatedAt: true } },
);
statSchema.index({ institutionId: 1, scope: 1, key: 1, arm: 1 }, { unique: true });
statSchema.index({ studentId: 1 }, { sparse: true });

export const MethodBanditStat: Model<IMethodBanditStat> =
  (models.MethodBanditStat as Model<IMethodBanditStat>) || model<IMethodBanditStat>('MethodBanditStat', statSchema);
