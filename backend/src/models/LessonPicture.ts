import { Schema, model, models, type Model } from 'mongoose';

// Accessibility week 2 (docs/accessibility/WEEK2_NOTES.md; switch LMS_ACCESSIBILITY_ENABLED). A picture a teacher adds to a lesson
// (a curriculum chapter), with its description: the text a screen reader and Read aloud use, and that a student with
// "picture descriptions" on sees under the picture. Kept in the database like the Saudi pack's question images (png, jpg or webp,
// up to 2 MB) and served at an unguessable address (/api/accessibility-public/lesson-picture/<id>), so an <img> loads it without a
// sign-in header. Lesson illustrations only, no personal data. The collection appears on the first write: no migration.
// Rollback: switch off (nothing is shown or served); the rows can stay.

export const PICTURE_MIMES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export const PICTURE_MAX_BYTES = 2 * 1024 * 1024;
export const DESCRIPTION_MAX = 600;

export interface ILessonPicture {
  id: string;
  institutionId: string;
  curriculumId: string;
  chapterId: string;
  mime: (typeof PICTURE_MIMES)[number];
  size: number;
  data: Buffer;
  /** '' = no description yet (flagged to the teacher). */
  description: string;
  /** Who wrote the description in place now: the teacher, or the AI draft (until a teacher edits it). */
  descriptionSource: '' | 'teacher' | 'ai';
  /** Set when the AI draft was asked for: a picture is sent to the model at most once. */
  aiDraftedAt?: Date | null;
  createdBy: string;
  createdAt?: Date;
  updatedBy?: string;
  updatedAt?: Date;
}

const schema = new Schema<ILessonPicture>(
  {
    id: { type: String, required: true, unique: true },
    institutionId: { type: String, required: true },
    curriculumId: { type: String, required: true },
    chapterId: { type: String, required: true },
    mime: { type: String, required: true, enum: PICTURE_MIMES },
    size: { type: Number, required: true, max: PICTURE_MAX_BYTES },
    data: { type: Buffer, required: true },
    description: { type: String, default: '', maxlength: DESCRIPTION_MAX },
    descriptionSource: { type: String, enum: ['', 'teacher', 'ai'], default: '' },
    aiDraftedAt: { type: Date, default: null },
    createdBy: { type: String, required: true },
    updatedBy: { type: String },
  },
  { collection: 'lesson_pictures', timestamps: true, versionKey: false },
);
schema.index({ institutionId: 1, curriculumId: 1, chapterId: 1, createdAt: 1 });

export const LessonPicture = (models.LessonPicture as Model<ILessonPicture>) || model<ILessonPicture>('LessonPicture', schema);
