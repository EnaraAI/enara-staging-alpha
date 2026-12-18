import { Schema, model, models, type Model } from 'mongoose';

// Outcome map (docs/tutor/OUTCOME_MAP_PLAN.md, switch outcomeMap): links from ENARA learning objectives to the outcomes of their own
// curriculum's outcome list (framework: nafs2026, cefr, ... see services/outcomeMap/frameworks.ts), and Q-matrix flags on question ->
// objective links. Curriculum-level data: no learner ids are stored here.
//
// objective_outcome_links  One row per (curriculum key, outcome code). The key is shared by every school whose objective is the
//                          same (services/outcomeMap/scope.ts curriculumKeyOf), so a link is computed once per curriculum, not per
//                          teacher. objectiveId is the objective the link was computed from (any school with the same key reuses it).
// outcome_map_decisions    One row per curriculum key: what the last evaluation decided (linked, or no link and why), with the
//                          top scores and any AI cost. A key with a decision is not evaluated again unless a run asks to (force),
//                          so AI is never paid twice for the same objective. The sum of aiCostUsd is the running AI total the
//                          budget cap (OUTCOME_MAP_AI_BUDGET_USD) is checked against.
// item_skill_flags         Q-matrix refinement: a question -> objective link whose answers do not fit the skill. Flags only;
//                          nothing is removed automatically. Stats are counts and rates (no learner ids).
/** The default list: NAFS rows (written before lists existed) carry this key, unchanged. */
export const OUTCOME_FRAMEWORK = 'nafs2026';
export const LINK_METHODS = ['embedding', 'ai'] as const;
export type LinkMethod = (typeof LINK_METHODS)[number];

const NAFS_CODE = /^\d-\d-\d-\d-\d{1,2}$/;
const OTHER_CODE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;
function isNafs(this: { framework?: string }): boolean { return (this?.framework ?? OUTCOME_FRAMEWORK) === OUTCOME_FRAMEWORK; }
function outcomeCodeOk(this: { framework?: string }, v: string): boolean { return (isNafs.call(this) ? NAFS_CODE : OTHER_CODE).test(v); }

export interface IObjectiveOutcomeLink {
  framework: string;
  key: string;
  objectiveId: string;
  institutionId?: string;
  /** NAFS rows only (required there). */
  nafsGrade?: number;
  nafsSubject?: 'reading' | 'math' | 'science';
  /** The list's own subject and level (nafs2026: reading|math|science and "3"|"6"|"9"; cefr: english and "A1"|"A2"). Older NAFS rows
   *  have only nafsSubject and nafsGrade. */
  subject?: string;
  level?: string;
  outcomeCode: string;
  /** Equal split when the objective has several outcomes (1 or 0.5). */
  weight: number;
  method: LinkMethod;
  /** Cosine similarity of the objective and the outcome (embedding model). */
  score?: number;
  /** The AI's own confidence (method 'ai'). */
  confidence?: number;
  model: string;
  status: 'active' | 'flagged';
  createdAt?: Date;
  updatedAt?: Date;
}

const linkSchema = new Schema<IObjectiveOutcomeLink>(
  {
    framework: { type: String, required: true, default: OUTCOME_FRAMEWORK },
    key: { type: String, required: true, maxlength: 300 },
    objectiveId: { type: String, required: true },
    institutionId: String,
    nafsGrade: { type: Number, required: isNafs },
    nafsSubject: { type: String, enum: ['reading', 'math', 'science'], required: isNafs },
    subject: { type: String, maxlength: 60 },
    level: { type: String, maxlength: 40 },
    // NAFS codes look like 3-4-1-1-1; other lists use their own ids (CEFR bank: EN-C-A1-RD-very-short-texts).
    outcomeCode: { type: String, required: true, maxlength: 120, validate: { validator: outcomeCodeOk, message: 'bad outcome code' } },
    weight: { type: Number, required: true, min: 0, max: 1 },
    method: { type: String, enum: LINK_METHODS, required: true },
    score: Number,
    confidence: Number,
    model: { type: String, required: true },
    status: { type: String, enum: ['active', 'flagged'], default: 'active' },
  },
  { collection: 'objective_outcome_links', timestamps: true, versionKey: false },
);
linkSchema.index({ framework: 1, key: 1, outcomeCode: 1 }, { unique: true });
linkSchema.index({ framework: 1, outcomeCode: 1 });
export const ObjectiveOutcomeLink = (models.ObjectiveOutcomeLink as Model<IObjectiveOutcomeLink>) || model<IObjectiveOutcomeLink>('ObjectiveOutcomeLink', linkSchema);

export interface IOutcomeMapDecision {
  framework: string;
  key: string;
  objectiveId: string;
  nafsGrade?: number;
  nafsSubject?: string;
  subject?: string;
  level?: string;
  result: 'linked' | 'no_link';
  method?: LinkMethod;
  reason?: string;
  top?: { code: string; score: number }[];
  aiCostUsd?: number;
  decidedAt: Date;
}

const decisionSchema = new Schema<IOutcomeMapDecision>(
  {
    framework: { type: String, required: true, default: OUTCOME_FRAMEWORK },
    key: { type: String, required: true, maxlength: 300 },
    objectiveId: { type: String, required: true },
    nafsGrade: Number,
    nafsSubject: String,
    subject: String,
    level: String,
    result: { type: String, enum: ['linked', 'no_link'], required: true },
    method: { type: String, enum: LINK_METHODS },
    reason: { type: String, maxlength: 80 },
    top: { type: [{ code: String, score: Number, _id: false }], default: undefined },
    aiCostUsd: Number,
    decidedAt: { type: Date, required: true },
  },
  { collection: 'outcome_map_decisions', versionKey: false },
);
decisionSchema.index({ framework: 1, key: 1 }, { unique: true });
export const OutcomeMapDecision = (models.OutcomeMapDecision as Model<IOutcomeMapDecision>) || model<IOutcomeMapDecision>('OutcomeMapDecision', decisionSchema);

export interface IItemSkillFlag {
  assessmentId: string;
  questionId: string;
  objectiveId: string;
  institutionId?: string;
  stats: { n: number; nHigh: number; nLow: number; accHigh: number; accLow: number };
  reason: 'no_mastery_gap' | 'masters_fail';
  status: 'open' | 'cleared';
  computedAt: Date;
}

const flagSchema = new Schema<IItemSkillFlag>(
  {
    assessmentId: { type: String, required: true },
    questionId: { type: String, required: true },
    objectiveId: { type: String, required: true },
    institutionId: String,
    stats: { type: new Schema({ n: Number, nHigh: Number, nLow: Number, accHigh: Number, accLow: Number }, { _id: false }), required: true },
    reason: { type: String, enum: ['no_mastery_gap', 'masters_fail'], required: true },
    status: { type: String, enum: ['open', 'cleared'], default: 'open' },
    computedAt: { type: Date, required: true },
  },
  { collection: 'item_skill_flags', versionKey: false },
);
flagSchema.index({ assessmentId: 1, questionId: 1, objectiveId: 1 }, { unique: true });
flagSchema.index({ institutionId: 1, status: 1 });
export const ItemSkillFlag = (models.ItemSkillFlag as Model<IItemSkillFlag>) || model<IItemSkillFlag>('ItemSkillFlag', flagSchema);
