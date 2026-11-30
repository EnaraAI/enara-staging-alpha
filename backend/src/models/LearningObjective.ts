import { Schema, model, Document } from 'mongoose';
import { KT_PARAM_VERSION, paramProblems } from '../services/kt/params';

// A learning objective in a curriculum: the unit the knowledge model tracks.
// Prerequisites point at other objectives in the same curriculum (no cycles).
// Objectives are archived, never deleted, once evidence may refer to them.
export const OBJECTIVE_STATUSES = ['draft', 'approved', 'archived'] as const;
export type ObjectiveStatus = (typeof OBJECTIVE_STATUSES)[number];

export interface IObjectiveRevision {
  version: number;
  changedBy?: string;
  changedAt: Date;
  // Field names that changed in this version.
  fields: string[];
  note?: string;
}

export interface ILearningObjective extends Document {
  id: string;
  institutionId: string;
  curriculumId: string;
  courseId?: string;
  subjectId?: string;
  lessonIds: string[];
  code: string;
  title: string;
  description: string;
  // Language of title/description; `translations` holds the other language.
  language: 'en' | 'ar';
  translations?: { en?: { title?: string; description?: string }; ar?: { title?: string; description?: string } };
  difficultyLevel?: number;
  prerequisiteObjectiveIds: string[];
  estimatedLearningMinutes?: number;
  status: ObjectiveStatus;
  version: number;
  // Where the objective came from: a person, or an AI proposal awaiting review.
  origin: 'teacher' | 'ai' | 'seed';
  // Assessment engine (P1a): where the objective sits in a curriculum (seeds from official syllabus documents). Arabic and English
  // titles are in `translations`. track: Thanaweya Amma streams (science / maths / literary).
  curriculumKey?: string;
  level?: string;
  subjectKey?: string;
  track?: 'science' | 'maths' | 'literary';
  source?: { document: string; year: number | null; status: 'verified' | 'unverified' };
  extraction?: {
    method: string;
    model?: string;
    extractedAt: Date;
    sourceLessonIds: string[];
    curriculumUpdatedAt?: Date;
  };
  approvedBy?: string;
  approvedAt?: Date;
  createdBy?: string;
  history: IObjectiveRevision[];
  // Knowledge tracing (docs/specs/knowledge-tracing-phase1-plan.md §1a): the objective is the skill. All optional; without `kt`
  // the engine uses the spec defaults. Bounds are checked on save (services/kt/params.ts). An objective with `kt` needs a subjectId.
  kt?: { L0?: number; T?: number; G?: number; S?: number; H?: number; paramVersion?: string; youngest?: boolean };
  skillType?: 'recognition' | 'production';
  /** Learning method 3: what kind of knowledge it teaches (worked-example fading for procedural). Unset: a default from the subject. */
  teachingType?: 'procedural' | 'conceptual' | 'vocabulary';
  curriculumCodes?: { framework: string; code: string }[];
  /** Weighted prerequisites. Kept in sync with prerequisiteObjectiveIds on save, so existing callers keep working. */
  prerequisites?: { objectiveId: string; strength: number }[];
  createdAt: Date;
  updatedAt: Date;
}

const textPair = { title: String, description: String };

const objectiveSchema = new Schema<ILearningObjective>(
  {
    id: { type: String, required: true, unique: true },
    institutionId: { type: String, required: true },
    curriculumId: { type: String, required: true },
    courseId: String,
    subjectId: String,
    lessonIds: { type: [String], default: [] },
    code: { type: String, required: true },
    title: { type: String, required: true },
    description: { type: String, default: '' },
    language: { type: String, enum: ['en', 'ar'], default: 'en' },
    translations: { en: textPair, ar: textPair },
    difficultyLevel: { type: Number, min: 1, max: 5 },
    prerequisiteObjectiveIds: { type: [String], default: [] },
    estimatedLearningMinutes: { type: Number, min: 1, max: 6000 },
    status: { type: String, enum: OBJECTIVE_STATUSES, default: 'draft' },
    version: { type: Number, default: 1 },
    origin: { type: String, enum: ['teacher', 'ai', 'seed'], default: 'teacher' },
    curriculumKey: String,
    level: String,
    subjectKey: String,
    track: { type: String, enum: ['science', 'maths', 'literary'] },
    source: { type: { document: String, year: Number, status: { type: String, enum: ['verified', 'unverified'] }, _id: false }, default: undefined },
    extraction: {
      method: String,
      model: String,
      extractedAt: Date,
      sourceLessonIds: [String],
      curriculumUpdatedAt: Date,
    },
    approvedBy: String,
    approvedAt: Date,
    createdBy: String,
    history: {
      type: [{ version: Number, changedBy: String, changedAt: Date, fields: [String], note: String, _id: false }],
      default: [],
    },
    kt: {
      type: new Schema({ L0: Number, T: Number, G: Number, S: Number, H: Number, paramVersion: { type: String, default: KT_PARAM_VERSION }, youngest: Boolean }, { _id: false }),
      default: undefined,
    },
    skillType: { type: String, enum: ['recognition', 'production'], default: 'recognition' },
    teachingType: { type: String, enum: ['procedural', 'conceptual', 'vocabulary'], default: undefined },
    curriculumCodes: {
      type: [{ framework: { type: String, required: true, match: /^[A-Za-z0-9_-]{1,20}$/ }, code: { type: String, required: true, maxlength: 80 }, _id: false }],
      default: undefined,
    },
    prerequisites: {
      type: [{ objectiveId: { type: String, required: true }, strength: { type: Number, min: 0, max: 1, default: 1 }, _id: false }],
      default: undefined,
    },
  },
  { collection: 'learning_objectives', timestamps: true, versionKey: false },
);

// Knowledge tracing: bounds, the subject a tracked skill needs, and prerequisites kept in sync both ways.
objectiveSchema.pre('validate', function ktChecks(next) {
  const problems = paramProblems(this.kt, { youngest: this.kt?.youngest === true });
  if (problems.length) return next(new Error(`kt: ${problems.join('; ')}`));
  if (this.kt && !this.subjectId) return next(new Error('kt: an objective that knowledge tracing tracks needs a subjectId'));
  const ids = this.prerequisiteObjectiveIds ?? [];
  const weighted = this.prerequisites;
  if (weighted && (this.isModified('prerequisites') || !this.isModified('prerequisiteObjectiveIds'))) {
    // The weighted list is the source when it changed (or nothing else did).
    this.prerequisiteObjectiveIds = [...new Set(weighted.map((p) => p.objectiveId))];
  } else if (weighted || this.isModified('prerequisiteObjectiveIds')) {
    // The old list changed: keep known strengths, new ones count 1.
    const strength = new Map((weighted ?? []).map((p) => [p.objectiveId, p.strength]));
    this.prerequisites = ids.map((objectiveId) => ({ objectiveId, strength: strength.get(objectiveId) ?? 1 }));
  }
  next();
});

objectiveSchema.index({ institutionId: 1, curriculumId: 1, code: 1 }, { unique: true });
objectiveSchema.index({ institutionId: 1, curriculumId: 1, status: 1 });
objectiveSchema.index({ institutionId: 1, lessonIds: 1 });

export const LearningObjective = model<ILearningObjective>('LearningObjective', objectiveSchema);
