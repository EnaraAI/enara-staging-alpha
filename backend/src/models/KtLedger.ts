import { randomUUID } from 'crypto';
import { Schema, model, models, type Model } from 'mongoose';
import { enforceAppendOnly } from './appendOnly';

// Knowledge tracing: the mastery ledger (plan §1d) and the cached mastery state (§1e).
//
// kt_ledger         APPEND-ONLY. One row per (evidence, skill) application: the evidence (score s, confidence c, support h,
//                   format, error cause), the parameters used and P(L) before and after. Nothing is ever edited: invalidating
//                   evidence appends an 'invalidation' row and replays; late or re-graded evidence replays that learner and
//                   skill from its occurred_at under a fresh replay_run_id ('replay' rows). Field names follow the spec.
//                   The only raw writer is PDPL erasure (services/kt/ktErasure.ts anonymiseKtLedger); a test greps for it.
// kt_mastery_state  A cached projection per (learner, skill): rebuilt from the ledger's evidence at any time (ktReplay), and a
//                   test checks the rebuild equals the incremental result exactly.

export const KT_SOURCES = ['quiz', 'assessment', 'diagnostic', 'review', 'teacher', 'conversation', 'voice', 'simulation'] as const;
export type KtSource = (typeof KT_SOURCES)[number];
export const KT_ERROR_CAUSES = ['concept', 'language', 'careless'] as const;
export type KtErrorCause = (typeof KT_ERROR_CAUSES)[number];
export const KT_ROW_KINDS = ['evidence', 'replay', 'invalidation'] as const;
export type KtRowKind = (typeof KT_ROW_KINDS)[number];
export const LIVE_RUN = 'live';

export interface IKtLedgerRow {
  event_id: string;
  learner_id: string;
  institution_id?: string | null;
  subject_id: string;
  skill_id: string;
  source: KtSource;
  item_format: string;
  item_key?: string | null;
  /** Score s, 0-1. */
  score: number;
  /** Confidence c, 0-1. */
  confidence: number;
  /** Support h, 0-1. */
  support: number;
  /** Share of a wrong answer's blame given to this skill (1 when the skill is named or the answer is right). */
  blame: number;
  method_id?: string | null;
  error_cause: KtErrorCause;
  misconception_id?: string | null;
  quote?: string | null;
  occurred_at: Date;
  recorded_at: Date;
  extractor_version: string;
  param_version: string;
  /**
   * Parameters used, so every number can be re-derived from the row: L0 is the level forgetting decays toward (L0_eff), G the guess
   * before support (the skill's G or the format's), H the half-life going in, H0 the skill's starting half-life (for a rebuild).
   */
  params: { L0: number; T: number; G: number; S: number; H: number; H0?: number; F?: number };
  p_before: number;
  p_after: number;
  half_life_before: number;
  half_life_after: number;
  source_evidence_id: string;
  kind: KtRowKind;
  replay_run_id: string;
  /** For 'invalidation' rows: why, and who. */
  note?: string | null;
  /** Production confirmation input: the item was free response. */
  free_response?: boolean;
  /** The per-skill fit whose parameters this row used (fittedParams on); absent: defaults or the skill's own kt params. */
  fit_version?: string;
  anonymised?: boolean;
  createdAt?: Date;
}

const ledgerSchema = new Schema<IKtLedgerRow>(
  {
    event_id: { type: String, required: true, unique: true, default: () => `kte_${randomUUID().replace(/-/g, '')}` },
    learner_id: { type: String, required: true },
    institution_id: { type: String, default: null },
    subject_id: { type: String, required: true },
    skill_id: { type: String, required: true },
    source: { type: String, enum: KT_SOURCES, required: true },
    item_format: { type: String, required: true },
    item_key: { type: String, default: null },
    score: { type: Number, required: true, min: 0, max: 1 },
    confidence: { type: Number, required: true, min: 0, max: 1 },
    support: { type: Number, required: true, min: 0, max: 1 },
    blame: { type: Number, required: true, min: 0, max: 1, default: 1 },
    method_id: { type: String, default: null },
    error_cause: { type: String, enum: KT_ERROR_CAUSES, default: 'concept' },
    misconception_id: { type: String, default: null },
    quote: { type: String, default: null, maxlength: 300 },
    occurred_at: { type: Date, required: true },
    recorded_at: { type: Date, required: true, default: () => new Date() },
    extractor_version: { type: String, required: true },
    param_version: { type: String, required: true },
    params: { type: new Schema({ L0: Number, T: Number, G: Number, S: Number, H: Number, H0: Number, F: Number }, { _id: false }), required: true },
    p_before: { type: Number, required: true, min: 0, max: 1 },
    p_after: { type: Number, required: true, min: 0, max: 1 },
    half_life_before: { type: Number, required: true },
    half_life_after: { type: Number, required: true },
    source_evidence_id: { type: String, required: true },
    kind: { type: String, enum: KT_ROW_KINDS, required: true },
    replay_run_id: { type: String, required: true, default: LIVE_RUN },
    note: { type: String, default: null, maxlength: 300 },
    free_response: { type: Boolean, default: undefined },
    fit_version: { type: String, default: undefined },
    anonymised: { type: Boolean, default: undefined },
  },
  { collection: 'kt_ledger', versionKey: false, timestamps: { createdAt: true, updatedAt: false } },
);
// Idempotency: one row per evidence, skill, parameter version, kind and replay run (owner change: replay_run_id in the key).
ledgerSchema.index({ source_evidence_id: 1, skill_id: 1, param_version: 1, kind: 1, replay_run_id: 1 }, { unique: true });
ledgerSchema.index({ learner_id: 1, skill_id: 1, occurred_at: 1 });
enforceAppendOnly(ledgerSchema, 'kt_ledger');

export const KtLedgerRow = (models.KtLedgerRow as Model<IKtLedgerRow>) || model<IKtLedgerRow>('KtLedgerRow', ledgerSchema);

export interface IKtMasteryState {
  learner_id: string;
  institution_id?: string | null;
  subject_id: string;
  skill_id: string;
  /** P(L) right after the last evidence (before any later forgetting; readers decay it to "now"). */
  p_mastery: number;
  /** P(L) before the last evidence, for the trend. */
  p_previous?: number | null;
  /** The level forgetting decays toward: L0, or L0_eff from prerequisites at the first evidence. */
  l0: number;
  half_life: number;
  last_evidence_at: Date;
  evidence_count: number;
  /** Practice opportunities on the skill (for "stuck": 10 without mastery). */
  opportunities: number;
  /** Opportunities since the skill was last at or above the mastery line. */
  opportunities_since_mastered: number;
  /** Production skills: an unaided free-response item was answered right. */
  unaided_free_response_ok: boolean;
  /** The lasting mastered status (spec change 1); undefined on states written before it. */
  mastered?: boolean;
  mastered_at?: Date | null;
  unaided_correct_days?: string[];
  right_streak?: number;
  param_version: string;
  last_source_evidence_id?: string;
  updatedAt?: Date;
  createdAt?: Date;
}

const stateSchema = new Schema<IKtMasteryState>(
  {
    learner_id: { type: String, required: true },
    institution_id: { type: String, default: null },
    subject_id: { type: String, required: true },
    skill_id: { type: String, required: true },
    p_mastery: { type: Number, required: true, min: 0, max: 1 },
    p_previous: { type: Number, default: null },
    l0: { type: Number, required: true, min: 0, max: 1 },
    half_life: { type: Number, required: true },
    last_evidence_at: { type: Date, required: true },
    evidence_count: { type: Number, required: true, default: 0 },
    opportunities: { type: Number, required: true, default: 0 },
    opportunities_since_mastered: { type: Number, required: true, default: 0 },
    unaided_free_response_ok: { type: Boolean, default: false },
    mastered: { type: Boolean, default: undefined },
    mastered_at: { type: Date, default: null },
    unaided_correct_days: { type: [String], default: undefined },
    right_streak: { type: Number, default: undefined },
    param_version: { type: String, required: true },
    last_source_evidence_id: String,
  },
  { collection: 'kt_mastery_state', versionKey: false, timestamps: true },
);
stateSchema.index({ learner_id: 1, skill_id: 1 }, { unique: true });
stateSchema.index({ learner_id: 1, subject_id: 1 });

export const KtMasteryState = (models.KtMasteryState as Model<IKtMasteryState>) || model<IKtMasteryState>('KtMasteryState', stateSchema);

/**
 * Per-learner forgetting (gate 2, switch KT_TUNING.learnerForgetting): one factor per learner across all skills, learned from review
 * outcomes (engine.updateForgetFactor). H_eff = H * forget_factor. Derived state like kt_mastery_state (erased with it).
 */
export interface IKtLearnerProfile {
  learner_id: string;
  forget_factor: number;
  reviews: number;
  updatedAt?: Date;
}
const learnerProfileSchema = new Schema<IKtLearnerProfile>(
  {
    learner_id: { type: String, required: true, unique: true },
    forget_factor: { type: Number, required: true, default: 1, min: 0.25, max: 4 },
    reviews: { type: Number, required: true, default: 0 },
  },
  { collection: 'kt_learner_profiles', versionKey: false, timestamps: { createdAt: false, updatedAt: true } },
);
export const KtLearnerProfile = (models.KtLearnerProfile as Model<IKtLearnerProfile>) || model<IKtLearnerProfile>('KtLearnerProfile', learnerProfileSchema);

/**
 * Fitted per-skill parameters (docs/specs/knowledge-tracing-fit-plan.md; switch KT_TUNING.fittedParams, off by default). Written by
 * scripts/ktFit.ts from the ledger. fit_version names the fit; ledger rows that used it record it, so a rebuild reproduces it.
 */
export interface IKtSkillParams {
  skill_id: string;
  L0: number;
  T: number;
  S: number;
  H: number;
  n: number;
  weight: number;
  fit_version: string;
  updatedAt?: Date;
}
const skillParamsSchema = new Schema<IKtSkillParams>(
  {
    skill_id: { type: String, required: true, unique: true },
    L0: { type: Number, required: true, min: 0, max: 1 },
    T: { type: Number, required: true, min: 0.01, max: 0.5 },
    S: { type: Number, required: true, min: 0, max: 0.15 },
    H: { type: Number, required: true, min: 1, max: 180 },
    n: { type: Number, required: true },
    weight: { type: Number, required: true, min: 0, max: 1 },
    fit_version: { type: String, required: true },
  },
  { collection: 'kt_skill_params', versionKey: false, timestamps: { createdAt: false, updatedAt: true } },
);
export const KtSkillParams = (models.KtSkillParams as Model<IKtSkillParams>) || model<IKtSkillParams>('KtSkillParams', skillParamsSchema);
