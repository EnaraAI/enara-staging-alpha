import { Schema, model, models, type Model } from 'mongoose';
import { enforceAppendOnly } from './appendOnly';

// Prediction calibration (docs/tutor/PREDICTION_PLAN.md §5, switch `prediction`). One row per submitted assessment attempt: the
// prediction frozen at submit, from the learner's state BEFORE this attempt's answers reached knowledge tracing. The actual score
// is read from the released attempt when the report runs (maintenance GET /prediction/report), so a later teacher change counts.
// Codes, ids and numbers only: no learner or tutor text. Append-only (appendOnly.ts); the one raw writer is erasePredictionRows,
// called only from studentErasure.ts. Kept per school (institutionId).
export interface IPredictionCalibration {
  id: string;
  institutionId?: string;
  studentId: string;
  assessmentId: string;
  assessmentVersion?: number;
  attemptId: string;
  assignmentId?: string;
  classId?: string;
  /** When the prediction was frozen (submit time). */
  frozenAt: Date;
  /** The date the levels were decayed to (the attempt's start). */
  levelsAt: Date;
  /** pred-gbdt-v1 (boosted trees) or pred-blend-v2 (the Eedi blend, used when the trees cannot be: fallbackReason says why). */
  modelVersion: string;
  fallbackReason?: string;
  ktMode: string;
  predicted: number;
  low: number;
  high: number;
  expected: number;
  /** Mean and median of the simulated percents (predicted = the median for pred-gbdt-v1, the mean for pred-blend-v2). */
  mean?: number;
  median?: number;
  maxPoints: number;
  /** pred-gbdt-v1 only: the shared logit shift's sigma used for the range; the blend's prediction on the same attempt (so the report
   * can compare the two on the same rows); the learner-level feature values (item-level ones are in items[].x). */
  rangeSigma?: number;
  alt?: { modelVersion: string; predicted: number; low: number; high: number; mean?: number; median?: number; expected?: number };
  features?: { g0: number; answers: number; runAcc: number; last5: number; last10: number; last20: number; lnHoursSinceLast: number; streak: number };
  /** The learner's running right rate and the school's overall right rate g used by the blend (pred-blend-v2 on; older rows lack them). */
  running?: number;
  globalAcc?: number;
  /** Each scored unit (question or rubric criterion): its points, q at the point levels, its skills, and (pred-blend-v2 on) the
   * question right rate qa and P_KT (none for a unit with no skill) that went into the blend's q. pred-gbdt-v1 rows: q is the trees'
   * P(right), qBlend the blend's, and x the 15 features in the model's order (gbdt.ts GBDT_FEATURES), rounded to 4 decimals. */
  items: { key: string; questionId: string; criterionId?: string; pts: number; q: number; qa?: number; pKt?: number; skills: string[]; qBlend?: number; x?: number[] }[];
  /** Each skill's level used, and its items' predicted sub-score (percent) with the 80% range. */
  skills: { skillId: string; p: number; low: number; high: number; n: number; source: string; maxPoints: number; predicted: number; subLow: number; subHigh: number }[];
}

const altSchema = new Schema({ modelVersion: String, predicted: Number, low: Number, high: Number, mean: Number, median: Number, expected: Number }, { _id: false });
const featuresSchema = new Schema({ g0: Number, answers: Number, runAcc: Number, last5: Number, last10: Number, last20: Number, lnHoursSinceLast: Number, streak: Number }, { _id: false });

const schema = new Schema<IPredictionCalibration>(
  {
    id: { type: String, required: true, unique: true },
    institutionId: String,
    studentId: { type: String, required: true },
    assessmentId: { type: String, required: true },
    assessmentVersion: Number,
    attemptId: { type: String, required: true, unique: true },
    assignmentId: String,
    classId: String,
    frozenAt: { type: Date, required: true },
    levelsAt: { type: Date, required: true },
    modelVersion: { type: String, required: true },
    ktMode: { type: String, required: true },
    predicted: { type: Number, required: true },
    low: { type: Number, required: true },
    high: { type: Number, required: true },
    expected: { type: Number, required: true },
    mean: Number,
    median: Number,
    maxPoints: { type: Number, required: true },
    fallbackReason: String,
    rangeSigma: Number,
    alt: { type: altSchema, default: undefined },
    features: { type: featuresSchema, default: undefined },
    running: Number,
    globalAcc: Number,
    items: { type: [{ key: String, questionId: String, criterionId: String, pts: Number, q: Number, qa: Number, pKt: Number, skills: [String], qBlend: Number, x: { type: [Number], default: undefined }, _id: false }], default: [] },
    skills: { type: [{ skillId: String, p: Number, low: Number, high: Number, n: Number, source: String, maxPoints: Number, predicted: Number, subLow: Number, subHigh: Number, _id: false }], default: [] },
  },
  { collection: 'prediction_calibration', versionKey: false, timestamps: { createdAt: true, updatedAt: false } },
);
schema.index({ institutionId: 1, frozenAt: -1 });
schema.index({ studentId: 1 });
schema.index({ assessmentId: 1 });
enforceAppendOnly(schema, 'prediction_calibration');

export const PredictionCalibration: Model<IPredictionCalibration> =
  (models.PredictionCalibration as Model<IPredictionCalibration>) || model<IPredictionCalibration>('PredictionCalibration', schema);

/** PDPL erasure: the learner's prediction rows are deleted (derived data). Called only from services/studentErasure.ts. */
export async function erasePredictionRows(studentId: string): Promise<number> {
  return (await PredictionCalibration.collection.deleteMany({ studentId })).deletedCount ?? 0;
}
