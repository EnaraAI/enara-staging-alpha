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
  modelVersion: string;
  ktMode: string;
  predicted: number;
  low: number;
  high: number;
  expected: number;
  maxPoints: number;
  /** The learner's running right rate and the school's overall right rate g used by the blend (pred-blend-v2 on; older rows lack them). */
  running?: number;
  globalAcc?: number;
  /** Each scored unit (question or rubric criterion): its points, q at the point levels, its skills, and (pred-blend-v2 on) the
   * question right rate qa and P_KT (none for a unit with no skill) that went into q. */
  items: { key: string; questionId: string; criterionId?: string; pts: number; q: number; qa?: number; pKt?: number; skills: string[] }[];
  /** Each skill's level used, and its items' predicted sub-score (percent) with the 80% range. */
  skills: { skillId: string; p: number; low: number; high: number; n: number; source: string; maxPoints: number; predicted: number; subLow: number; subHigh: number }[];
}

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
    maxPoints: { type: Number, required: true },
    running: Number,
    globalAcc: Number,
    items: { type: [{ key: String, questionId: String, criterionId: String, pts: Number, q: Number, qa: Number, pKt: Number, skills: [String], _id: false }], default: [] },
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
