import { Schema, model, models, type Model } from 'mongoose';

// Self-evolving ENARA (owner go, 18 Dec 2026; docs/tutor/SELF_EVOLVING_PLAN.md), step 1: data capture for the four loops.
//   mishkat_labels        (switch mishkatLabels)   one row per teacher decision on a model-graded open answer: kept or changed,
//                                                  the model's and the teacher's levels per criterion, the reason code. Ids, codes
//                                                  and numbers only: the answer text stays on the attempt (read at export time), so
//                                                  erasing or anonymising the student removes it from training too. Erased with the
//                                                  student (studentErasure.ts).
//   item_calibrations     (switch itemCalibration) measured difficulty per question, per school and pooled across schools. Counts,
//                                                  rates and fitted numbers only; no learner ids.
//   mistake_patterns      (switch mistakePatterns) mistakes that repeat: error codes per objective and wrong options per question,
//                                                  per school and pooled across schools (pooled rows only above MIN_SCHOOLS /
//                                                  MIN_LEARNERS). Counts only; no learner ids, no answer text.
//   explain_events        (switch explainCards)    a tutor reply that answered a wrong check answer, and whether the learner's next
//                                                  check answer on the same objective was right on their own. Ids and codes only
//                                                  (the reply text stays in the school's own tutor messages). Erased with the student.
// Nothing here changes what a student or a teacher sees.

export const MISHKAT_LABEL_DECISIONS = ['kept', 'changed'] as const;
export type MishkatLabelDecision = (typeof MISHKAT_LABEL_DECISIONS)[number];
export const MISHKAT_LABEL_STAGES = ['review', 'correction'] as const;

export interface ILabelCriterion { criterionId: string; levelId?: string; points: number; max?: number }

export interface IMishkatLabel {
  id: string;
  institutionId?: string;
  studentId: string;
  attemptId: string;
  assessmentId: string;
  assessmentVersion?: number;
  questionId: string;
  /** The model that graded it: 'mishkat:<version>' or 'model:<name>' (answer.grader). */
  grader: string;
  mishkatVersion?: string;
  language?: string;
  domain?: string;
  /** Open question type (essay, short_answer, ...). */
  questionType?: string;
  wordCount?: number;
  /** The model's levels (what the teacher saw pre-selected) and the teacher's final levels. */
  model: ILabelCriterion[];
  teacher: ILabelCriterion[];
  modelTotal: number | null;
  teacherTotal: number;
  maxPoints?: number;
  decision: MishkatLabelDecision;
  reasonCode?: string;
  /** review = scored before release; correction = changed after release. */
  stage: (typeof MISHKAT_LABEL_STAGES)[number];
  teacherId: string;
  /** Seconds from submission to the teacher's decision (rushed decisions weigh less in training). */
  secondsAfterSubmit?: number;
  at: Date;
  labelVersion: string;
}

const criterionSchema = new Schema<ILabelCriterion>({ criterionId: { type: String, required: true }, levelId: String, points: { type: Number, required: true }, max: Number }, { _id: false });

const labelSchema = new Schema<IMishkatLabel>(
  {
    id: { type: String, required: true, unique: true },
    institutionId: String,
    studentId: { type: String, required: true },
    attemptId: { type: String, required: true },
    assessmentId: { type: String, required: true },
    assessmentVersion: Number,
    questionId: { type: String, required: true },
    grader: { type: String, required: true },
    mishkatVersion: String,
    language: String,
    domain: String,
    questionType: String,
    wordCount: Number,
    model: { type: [criterionSchema], default: [] },
    teacher: { type: [criterionSchema], default: [] },
    modelTotal: { type: Number, default: null },
    teacherTotal: { type: Number, required: true },
    maxPoints: Number,
    decision: { type: String, enum: MISHKAT_LABEL_DECISIONS, required: true },
    reasonCode: String,
    stage: { type: String, enum: MISHKAT_LABEL_STAGES, required: true },
    teacherId: { type: String, required: true },
    secondsAfterSubmit: Number,
    at: { type: Date, required: true },
    labelVersion: { type: String, required: true },
  },
  { collection: 'mishkat_labels', versionKey: false },
);
labelSchema.index({ institutionId: 1, at: -1 });
labelSchema.index({ attemptId: 1, questionId: 1, at: -1 });
labelSchema.index({ studentId: 1 });

export const MishkatLabel: Model<IMishkatLabel> = (models.MishkatLabel as Model<IMishkatLabel>) || model<IMishkatLabel>('MishkatLabel', labelSchema);

export const ITEM_SCOPES = ['school', 'pooled'] as const;
export type ItemScope = (typeof ITEM_SCOPES)[number];
export const ITEM_FLAGS = ['too_easy', 'too_hard', 'negative_discrimination'] as const;
export type ItemFlag = (typeof ITEM_FLAGS)[number];

export interface IItemCalibration {
  scope: ItemScope;
  /** The school, for scope 'school'; null for pooled rows. */
  institutionId: string | null;
  /** 'aq:<assessmentId>:<questionId>' (school scope), or the pooled key 'bank:<itemId>:v<n>' / 'cx:<content hash>'. */
  itemKey: string;
  /** The pooled key this question shares with other schools' copies, when it has one. */
  poolKey?: string | null;
  assessmentId?: string;
  questionId?: string;
  bankItemId?: string;
  bankItemVersion?: number;
  objectiveIds?: string[];
  schools: number;
  n: number;
  correct: number;
  pValue: number;
  /** Rasch difficulty on the logit scale (higher = harder), fitted jointly with learner ability; shrunk to the tag when n is small. */
  b: number;
  bSe: number;
  /** Point-biserial correlation of this item with the learner's score on the other items they answered. */
  discrimination: number | null;
  /** The author's difficulty tag (1-5), when set. */
  tagDifficulty?: number | null;
  /** n >= MEASURED_MIN: the measured value is trusted. */
  measured: boolean;
  flags: ItemFlag[];
  includesDemo: boolean;
  computedAt: Date;
  calibrationVersion: string;
}

const itemSchema = new Schema<IItemCalibration>(
  {
    scope: { type: String, enum: ITEM_SCOPES, required: true },
    institutionId: { type: String, default: null },
    itemKey: { type: String, required: true, maxlength: 300 },
    poolKey: { type: String, default: null },
    assessmentId: String,
    questionId: String,
    bankItemId: String,
    bankItemVersion: Number,
    objectiveIds: { type: [String], default: undefined },
    schools: { type: Number, default: 1 },
    n: { type: Number, required: true },
    correct: { type: Number, required: true },
    pValue: { type: Number, required: true },
    b: { type: Number, required: true },
    bSe: { type: Number, required: true },
    discrimination: { type: Number, default: null },
    tagDifficulty: { type: Number, default: null },
    measured: { type: Boolean, default: false },
    flags: { type: [String], enum: ITEM_FLAGS, default: [] },
    includesDemo: { type: Boolean, default: false },
    computedAt: { type: Date, required: true },
    calibrationVersion: { type: String, required: true },
  },
  { collection: 'item_calibrations', versionKey: false, minimize: false },
);
itemSchema.index({ scope: 1, institutionId: 1, itemKey: 1 }, { unique: true });
itemSchema.index({ poolKey: 1 });
itemSchema.index({ assessmentId: 1, questionId: 1 });

export const ItemCalibration: Model<IItemCalibration> =
  (models.ItemCalibration as Model<IItemCalibration>) || model<IItemCalibration>('ItemCalibration', itemSchema);

export const MISTAKE_KINDS = ['error_code', 'wrong_option'] as const;
export type MistakeKind = (typeof MISTAKE_KINDS)[number];

export interface IMistakePattern {
  scope: ItemScope;
  institutionId: string | null;
  kind: MistakeKind;
  /** error_code: the objective (school scope: its id; pooled: its shared key). wrong_option: the question's item key. */
  target: string;
  /** error_code: the error code. wrong_option: 'opt:<index>' (the option's place in the question, never its text). */
  code: string;
  /** School scope only: the objective id behind the target (for the teacher's view later). */
  objectiveId?: string;
  learners: number;
  schools: number;
  /** Learners with this mistake still open on their errors-to-work-on list (error_code only). */
  open?: number;
  /** wrong_option: the share of the question's answerers who chose this option. */
  share?: number;
  /** Pooled rows: at or above the MIN_SCHOOLS / MIN_LEARNERS bar. */
  actionable: boolean;
  includesDemo: boolean;
  computedAt: Date;
  patternVersion: string;
}

const mistakeSchema = new Schema<IMistakePattern>(
  {
    scope: { type: String, enum: ITEM_SCOPES, required: true },
    institutionId: { type: String, default: null },
    kind: { type: String, enum: MISTAKE_KINDS, required: true },
    target: { type: String, required: true, maxlength: 300 },
    code: { type: String, required: true, maxlength: 120 },
    objectiveId: String,
    learners: { type: Number, required: true },
    schools: { type: Number, required: true },
    open: Number,
    share: Number,
    actionable: { type: Boolean, default: false },
    includesDemo: { type: Boolean, default: false },
    computedAt: { type: Date, required: true },
    patternVersion: { type: String, required: true },
  },
  { collection: 'mistake_patterns', versionKey: false, minimize: false },
);
mistakeSchema.index({ scope: 1, institutionId: 1, kind: 1, target: 1, code: 1 }, { unique: true });
mistakeSchema.index({ scope: 1, actionable: 1, learners: -1 });

export const MistakePattern: Model<IMistakePattern> =
  (models.MistakePattern as Model<IMistakePattern>) || model<IMistakePattern>('MistakePattern', mistakeSchema);

export interface IExplainEvent {
  /** The tutor reply (TutorMessage.id) that answered the wrong check answer: the candidate explanation. */
  messageId: string;
  sessionId: string;
  institutionId?: string;
  studentId: string;
  objectiveId: string;
  /** The objective's key shared across schools (same curriculum code, or the same text). */
  objectiveKey?: string;
  /** The error the learner made (the turn's diagnosis), or 'unknown'. */
  errorCode: string;
  method?: string;
  ageBand?: string;
  /** language = a language course turn; practice = any other subject. */
  turnKind: 'language' | 'practice';
  /** The learner's next check answer on the objective, in the same session: 1 right on their own, 0 otherwise. */
  y: 0 | 1;
  /** The expected chance of right at that point (the mastery estimate at the decision, else 0.5). */
  pHat: number;
  at: Date;
  eventVersion: string;
}

const explainSchema = new Schema<IExplainEvent>(
  {
    messageId: { type: String, required: true, unique: true },
    sessionId: { type: String, required: true },
    institutionId: String,
    studentId: { type: String, required: true },
    objectiveId: { type: String, required: true },
    objectiveKey: String,
    errorCode: { type: String, required: true, maxlength: 120 },
    method: String,
    ageBand: String,
    turnKind: { type: String, enum: ['language', 'practice'], required: true },
    y: { type: Number, enum: [0, 1], required: true },
    pHat: { type: Number, required: true },
    at: { type: Date, required: true },
    eventVersion: { type: String, required: true },
  },
  { collection: 'explain_events', versionKey: false },
);
explainSchema.index({ institutionId: 1, at: -1 });
explainSchema.index({ objectiveKey: 1, errorCode: 1 });
explainSchema.index({ studentId: 1 });

export const ExplainEvent: Model<IExplainEvent> = (models.ExplainEvent as Model<IExplainEvent>) || model<IExplainEvent>('ExplainEvent', explainSchema);

/** One row per job: when it last ran and what it found (the report and the next incremental run read it). */
export interface ISelfEvolveRun { job: string; lastRunAt: Date; lastResult?: unknown; cursor?: Date | null }
const runSchema = new Schema<ISelfEvolveRun>(
  { job: { type: String, required: true, unique: true }, lastRunAt: { type: Date, required: true }, lastResult: Schema.Types.Mixed, cursor: { type: Date, default: null } },
  { collection: 'self_evolve_runs', versionKey: false },
);
export const SelfEvolveRun: Model<ISelfEvolveRun> = (models.SelfEvolveRun as Model<ISelfEvolveRun>) || model<ISelfEvolveRun>('SelfEvolveRun', runSchema);

// ------------------------------------------------------------------------------------------------ loop 3: explanation cards
// explanation_cards   A general explanation for one objective (shared key) and one mistake, rewritten from tutor replies that worked
//                     (no learner words, names or session details) and checked by an AI review (correct, teaches rather than gives the
//                     answer). Published (offered in every school that teaches the objective) once that check passed and the replies it
//                     came from worked for enough learners; until then 'suggested', offered only where a teacher turned it on
//                     (approvedSchools). A teacher can stop any card in their school at any time (stoppedSchools). Retired for every
//                     school when it stops beating a fresh explanation.
// explain_offers      Which arm a session got for one objective (a card, or 'fresh'), so the next explanation outcome credits it.
//                     Erased with the student.
// explain_arm_stats   Summed rewards per objective key and arm (card id or 'fresh'): S += r, F += 1 - r, r = (1 + y - pHat) / 2.
export const CARD_STATUSES = ['suggested', 'published', 'retired'] as const;
export interface IExplanationCard {
  id: string;
  objectiveKey: string;
  objectiveCode?: string;
  objectiveTitle?: string;
  errorCode: string;
  language: string;
  text: string;
  /** How many replies that worked the card was written from, and their success rate against the expected rate. */
  sourceEvents: number;
  sourceLift: number;
  /** Distinct learners behind sourceEvents. */
  sourceLearners?: number;
  judge: { pass: boolean; notes?: string };
  status: (typeof CARD_STATUSES)[number];
  approvedSchools: string[];
  approvals: { institutionId: string; by: string; at: Date }[];
  /** Schools where a teacher stopped the card; it is never offered there (until a teacher there starts it again). */
  stoppedSchools: string[];
  stops: { institutionId: string; by: string; at: Date; action: 'stop' | 'start' }[];
  publishedAt?: Date;
  retiredReason?: string;
  retiredAt?: Date;
  model?: string;
  createdAt: Date;
  cardVersion: string;
}
const cardSchema = new Schema<IExplanationCard>(
  {
    id: { type: String, required: true, unique: true },
    objectiveKey: { type: String, required: true },
    objectiveCode: String,
    objectiveTitle: String,
    errorCode: { type: String, required: true },
    language: { type: String, required: true },
    text: { type: String, required: true, maxlength: 1500 },
    sourceEvents: { type: Number, required: true },
    sourceLift: { type: Number, required: true },
    sourceLearners: Number,
    judge: { type: new Schema({ pass: Boolean, notes: String }, { _id: false }), required: true },
    status: { type: String, enum: CARD_STATUSES, default: 'suggested' },
    approvedSchools: { type: [String], default: [] },
    approvals: { type: [{ institutionId: String, by: String, at: Date, _id: false }], default: [] },
    stoppedSchools: { type: [String], default: [] },
    stops: { type: [{ institutionId: String, by: String, at: Date, action: String, _id: false }], default: [] },
    publishedAt: Date,
    retiredReason: String,
    retiredAt: Date,
    model: String,
    createdAt: { type: Date, required: true },
    cardVersion: { type: String, required: true },
  },
  { collection: 'explanation_cards', versionKey: false },
);
cardSchema.index({ objectiveKey: 1, errorCode: 1, status: 1 });
cardSchema.index({ approvedSchools: 1, status: 1 });
cardSchema.index({ objectiveKey: 1, status: 1 });
export const ExplanationCard: Model<IExplanationCard> = (models.ExplanationCard as Model<IExplanationCard>) || model<IExplanationCard>('ExplanationCard', cardSchema);

export interface IExplainOffer { sessionId: string; objectiveId: string; institutionId?: string; studentId: string; objectiveKey: string; arm: string; probs?: Record<string, number>; at: Date; settled?: boolean }
const offerSchema = new Schema<IExplainOffer>(
  {
    sessionId: { type: String, required: true }, objectiveId: { type: String, required: true }, institutionId: String, studentId: { type: String, required: true },
    objectiveKey: { type: String, required: true }, arm: { type: String, required: true }, probs: Schema.Types.Mixed, at: { type: Date, required: true }, settled: { type: Boolean, default: false },
  },
  { collection: 'explain_offers', versionKey: false },
);
offerSchema.index({ sessionId: 1, objectiveId: 1 }, { unique: true });
offerSchema.index({ studentId: 1 });
export const ExplainOffer: Model<IExplainOffer> = (models.ExplainOffer as Model<IExplainOffer>) || model<IExplainOffer>('ExplainOffer', offerSchema);

export interface IExplainArmStat { objectiveKey: string; arm: string; S: number; F: number; n: number }
const armSchema = new Schema<IExplainArmStat>(
  { objectiveKey: { type: String, required: true }, arm: { type: String, required: true }, S: { type: Number, default: 0 }, F: { type: Number, default: 0 }, n: { type: Number, default: 0 } },
  { collection: 'explain_arm_stats', versionKey: false },
);
armSchema.index({ objectiveKey: 1, arm: 1 }, { unique: true });
export const ExplainArmStat: Model<IExplainArmStat> = (models.ExplainArmStat as Model<IExplainArmStat>) || model<IExplainArmStat>('ExplainArmStat', armSchema);
