import { Schema, model, type Document } from 'mongoose';

// Saudi pack collections (docs/saudi/SAUDI_PACK.md).
//
// sa_imports (PR 1): one row per confirmed Noor / Madrasati import: the file's column layout (to export it back the same way) and,
// per data row, the matched learner and the values imported. Never a national id (the column is recorded as a column only, its
// values are dropped), never the name of a row that matched no learner (only the row number and why).
export interface ISaImportRow { row: number; studentId?: string; matchedBy?: 'school_number' | 'name_class' | 'name'; status: 'imported' | 'unchanged' | 'unmatched' | 'skipped'; reason?: string; values?: Record<string, number | string> }
export interface ISaImport extends Document {
  id: string;
  institutionId: string;
  source: 'noor' | 'madrasati';
  subject: string;
  semester: string;
  fileName: string;
  sheet: string;
  /** The header row(s) as they were in the file (one array per header row). */
  headerRows: string[][];
  /** Each column of the file and the field it was mapped to ('' = not imported). */
  columns: { index: number; header: string; field: string }[];
  rows: ISaImportRow[];
  counts: { rows: number; matched: number; unmatched: number; ledgerEntries: number; unchanged: number };
  createdBy: string;
  createdAt?: Date;
}

const rowSchema = new Schema<ISaImportRow>({
  row: { type: Number, required: true }, studentId: String, matchedBy: { type: String, enum: ['school_number', 'name_class', 'name'] },
  status: { type: String, enum: ['imported', 'unchanged', 'unmatched', 'skipped'], required: true }, reason: { type: String, maxlength: 120 }, values: { type: Schema.Types.Mixed },
}, { _id: false });

const importSchema = new Schema<ISaImport>({
  id: { type: String, required: true, unique: true },
  institutionId: { type: String, required: true },
  source: { type: String, enum: ['noor', 'madrasati'], required: true },
  subject: { type: String, required: true, maxlength: 80 },
  semester: { type: String, required: true, maxlength: 40 },
  fileName: { type: String, maxlength: 200 },
  sheet: { type: String, maxlength: 100 },
  headerRows: { type: [[String]], default: [] },
  columns: { type: [new Schema({ index: Number, header: { type: String, maxlength: 200 }, field: { type: String, maxlength: 60 } }, { _id: false })], default: [] },
  rows: { type: [rowSchema], default: [] },
  counts: { type: new Schema({ rows: Number, matched: Number, unmatched: Number, ledgerEntries: Number, unchanged: Number }, { _id: false }), default: undefined },
  createdBy: { type: String, required: true },
}, { collection: 'sa_imports', timestamps: { createdAt: true, updatedAt: false }, versionKey: false });
importSchema.index({ institutionId: 1, createdAt: -1 });

export const SaImport = model<ISaImport>('SaImport', importSchema);

// sa_plans (PR 2): one plan per test, class ('all' = every class of the test) and kind (remedial / reinforcement / enrichment).
// Drafted by the model through the AI gateway (or from a template when no model answers), edited by the teacher, then approved.
// The content is formal Arabic text written for a group; it never names a learner (learners are listed by id).
export interface ISaPlanContent { title: string; goals: string[]; activities: { title: string; description: string; duration: string }[]; strategies: string[]; resources: string[]; followUp: string; timeline: string }
export interface ISaPlan extends Document {
  id: string;
  institutionId: string;
  assessmentId: string;
  classId: string;
  kind: 'remedial' | 'reinforcement' | 'enrichment';
  status: 'draft' | 'approved';
  content: ISaPlanContent;
  studentIds: string[];
  objectiveIds: string[];
  draftedBy: 'ai' | 'template';
  modelName?: string;
  createdBy: string;
  updatedBy?: string;
  approvedBy?: string;
  approvedAt?: Date;
  errorsWritten?: number;
  createdAt?: Date;
  updatedAt?: Date;
}
const planSchema = new Schema<ISaPlan>({
  id: { type: String, required: true, unique: true },
  institutionId: { type: String, required: true },
  assessmentId: { type: String, required: true },
  classId: { type: String, required: true },
  kind: { type: String, enum: ['remedial', 'reinforcement', 'enrichment'], required: true },
  status: { type: String, enum: ['draft', 'approved'], default: 'draft' },
  content: { type: Schema.Types.Mixed, required: true },
  studentIds: { type: [String], default: [] },
  objectiveIds: { type: [String], default: [] },
  draftedBy: { type: String, enum: ['ai', 'template'], required: true },
  modelName: { type: String, maxlength: 120 },
  createdBy: { type: String, required: true },
  updatedBy: String,
  approvedBy: String,
  approvedAt: Date,
  errorsWritten: Number,
}, { collection: 'sa_plans', timestamps: true, versionKey: false });
planSchema.index({ institutionId: 1, assessmentId: 1, classId: 1, kind: 1 }, { unique: true });

export const SaPlan = model<ISaPlan>('SaPlan', planSchema);

// sa_specs (PR 3): a table of specifications: topics (objectives) x Bloom levels with weights, the number of items, and the draft
// test built to it (assessmentId) with its last build's coverage.
export interface ISaSpec extends Document {
  id: string;
  institutionId: string;
  title: string;
  subject: string;
  curriculumId: string;
  totalItems: number;
  topics: { objectiveId: string; title: string; weight: number }[];
  levels: { level: number; weight: number }[];
  assessmentId?: string;
  build?: { at: Date; filled: number; total: number; aiAdded: number; coveragePct: number; warnings: string[] };
  createdBy: string;
  updatedBy?: string;
  createdAt?: Date;
  updatedAt?: Date;
}
const specSchema = new Schema<ISaSpec>({
  id: { type: String, required: true, unique: true },
  institutionId: { type: String, required: true },
  title: { type: String, required: true, maxlength: 120 },
  subject: { type: String, required: true, maxlength: 120 },
  curriculumId: { type: String, required: true },
  totalItems: { type: Number, required: true, min: 1, max: 100 },
  topics: { type: [new Schema({ objectiveId: String, title: { type: String, maxlength: 300 }, weight: Number }, { _id: false })], default: [] },
  levels: { type: [new Schema({ level: Number, weight: Number }, { _id: false })], default: [] },
  assessmentId: String,
  build: { type: Schema.Types.Mixed },
  createdBy: { type: String, required: true },
  updatedBy: String,
}, { collection: 'sa_specs', timestamps: true, versionKey: false });
specSchema.index({ institutionId: 1, updatedAt: -1 });

export const SaSpec = model<ISaSpec>('SaSpec', specSchema);

// sa_report_shares (PR 5): one row each time a teacher shares a learner's parent report (WhatsApp link). The link carries a signed,
// expiring token naming this row; revoking the row ends the link. No phone number and no message text are kept.
export interface ISaReportShare extends Document {
  id: string;
  institutionId: string;
  studentId: string;
  createdBy: string;
  channel: 'whatsapp' | 'link';
  expiresAt: Date;
  revokedAt?: Date;
  opened?: number;
  createdAt?: Date;
}
const shareSchema = new Schema<ISaReportShare>({
  id: { type: String, required: true, unique: true },
  institutionId: { type: String, required: true },
  studentId: { type: String, required: true },
  createdBy: { type: String, required: true },
  channel: { type: String, enum: ['whatsapp', 'link'], default: 'whatsapp' },
  expiresAt: { type: Date, required: true },
  revokedAt: Date,
  opened: { type: Number, default: 0 },
}, { collection: 'sa_report_shares', timestamps: { createdAt: true, updatedAt: false }, versionKey: false });
shareSchema.index({ institutionId: 1, createdBy: 1, createdAt: -1 });
shareSchema.index({ studentId: 1 });

export const SaReportShare = model<ISaReportShare>('SaReportShare', shareSchema);

// sa_behaviour_notes (PR 6): one quick note by a teacher about a learner, from a fixed list (positive / needs follow-up and a
// sub-type). No free text about health or family: the optional comment is short and checked (behaviour/notes.ts).
export interface ISaBehaviourNote extends Document {
  id: string;
  institutionId: string;
  studentId: string;
  teacherId: string;
  kind: 'positive' | 'followUp';
  type: string;
  comment?: string;
  date: string; // YYYY-MM-DD (Riyadh)
  createdAt?: Date;
}
const noteSchema = new Schema<ISaBehaviourNote>({
  id: { type: String, required: true, unique: true },
  institutionId: { type: String, required: true },
  studentId: { type: String, required: true },
  teacherId: { type: String, required: true },
  kind: { type: String, enum: ['positive', 'followUp'], required: true },
  type: { type: String, required: true, maxlength: 40 },
  comment: { type: String, maxlength: 140 },
  date: { type: String, required: true },
}, { collection: 'sa_behaviour_notes', timestamps: { createdAt: true, updatedAt: false }, versionKey: false });
noteSchema.index({ institutionId: 1, studentId: 1, date: -1 });
noteSchema.index({ institutionId: 1, teacherId: 1, createdAt: -1 });

export const SaBehaviourNote = model<ISaBehaviourNote>('SaBehaviourNote', noteSchema);

// sa_portfolio_items (PR 7): what a teacher adds to their performance file by hand (PLC records, initiatives, model lessons ...),
// per element, with an optional small file (PDF or image, kept in the database: at most 600 KB).
export interface ISaPortfolioItem extends Document {
  id: string;
  institutionId: string;
  teacherId: string;
  element: string;
  title: string;
  note?: string;
  date: string;
  file?: { name: string; mime: string; size: number; data: Buffer };
  createdAt?: Date;
}
const itemSchema = new Schema<ISaPortfolioItem>({
  id: { type: String, required: true, unique: true },
  institutionId: { type: String, required: true },
  teacherId: { type: String, required: true },
  element: { type: String, required: true, maxlength: 8 },
  title: { type: String, required: true, maxlength: 160 },
  note: { type: String, maxlength: 1000 },
  date: { type: String, required: true },
  file: { type: new Schema({ name: { type: String, maxlength: 160 }, mime: String, size: Number, data: Buffer }, { _id: false }), default: undefined },
}, { collection: 'sa_portfolio_items', timestamps: { createdAt: true, updatedAt: false }, versionKey: false });
itemSchema.index({ institutionId: 1, teacherId: 1, element: 1 });

export const SaPortfolioItem = model<ISaPortfolioItem>('SaPortfolioItem', itemSchema);

// sa_time_sessions (PR 8): the time a teacher spent on one task in ENARA: opened a screen -> saved / approved / shared / built.
// Only finished tasks count; the minutes are capped (time/time.ts).
export interface ISaTimeSession extends Document {
  id: string;
  institutionId: string;
  teacherId: string;
  task: string;
  ref?: string;
  startedAt: Date;
  endedAt?: Date;
  minutes?: number;
  baseline?: number;
}
const timeSchema = new Schema<ISaTimeSession>({
  id: { type: String, required: true, unique: true },
  institutionId: { type: String, required: true },
  teacherId: { type: String, required: true },
  task: { type: String, required: true, maxlength: 30 },
  ref: { type: String, maxlength: 80 },
  startedAt: { type: Date, required: true },
  endedAt: Date,
  minutes: Number,
  baseline: Number,
}, { collection: 'sa_time_sessions', versionKey: false });
timeSchema.index({ institutionId: 1, endedAt: -1 });
timeSchema.index({ institutionId: 1, teacherId: 1, startedAt: -1 });

export const SaTimeSession = model<ISaTimeSession>('SaTimeSession', timeSchema);

// sa_time_surveys (PR 8): a teacher's monthly answer to "كم وفّرت من الوقت هذا الأسبوع؟" (one per month).
export interface ISaTimeSurvey extends Document { institutionId: string; teacherId: string; month: string; answer: string; hours: number; createdAt?: Date }
const surveySchema = new Schema<ISaTimeSurvey>({
  institutionId: { type: String, required: true },
  teacherId: { type: String, required: true },
  month: { type: String, required: true },
  answer: { type: String, required: true, maxlength: 20 },
  hours: { type: Number, required: true },
}, { collection: 'sa_time_surveys', timestamps: { createdAt: true, updatedAt: false }, versionKey: false });
surveySchema.index({ institutionId: 1, teacherId: 1, month: 1 }, { unique: true });

export const SaTimeSurvey = model<ISaTimeSurvey>('SaTimeSurvey', surveySchema);

// sa_books (PR 11): the structure of one school textbook as the school entered it: grade -> semester -> subject -> unit -> lesson
// -> page range. Titles and page numbers only: never the textbook's text (MOE textbooks are not bundled or redistributed). Codes
// are stable ENARA codes (no official MOE learning-outcome codes were found); see curriculum/curriculum.ts.
export interface ISaBookLesson { n: number; title: string; code: string; pageFrom?: number; pageTo?: number; lessonIds: string[] }
export interface ISaBookUnit { n: number; title: string; code: string; lessons: ISaBookLesson[] }
export interface ISaBook extends Document {
  id: string;
  institutionId: string;
  grade: number;
  semester: number;
  subject: string;
  subjectName: string;
  edition?: string;
  curriculumId?: string;
  units: ISaBookUnit[];
  status: 'draft' | 'confirmed';
  source: 'manual' | 'toc_ai' | 'toc_parsed' | 'table' | 'seed';
  createdBy: string;
  confirmedBy?: string;
  confirmedAt?: Date;
  updatedAt?: Date;
}
const bookLessonSchema = new Schema<ISaBookLesson>({
  n: { type: Number, required: true }, title: { type: String, required: true, maxlength: 160 }, code: { type: String, required: true, maxlength: 80 },
  pageFrom: Number, pageTo: Number, lessonIds: { type: [String], default: [] },
}, { _id: false });
const bookUnitSchema = new Schema<ISaBookUnit>({
  n: { type: Number, required: true }, title: { type: String, required: true, maxlength: 160 }, code: { type: String, required: true, maxlength: 80 },
  lessons: { type: [bookLessonSchema], default: [] },
}, { _id: false });
const bookSchema = new Schema<ISaBook>({
  id: { type: String, required: true, unique: true },
  institutionId: { type: String, required: true },
  grade: { type: Number, required: true, min: 1, max: 12 },
  semester: { type: Number, required: true, min: 1, max: 3 },
  subject: { type: String, required: true, maxlength: 20 },
  subjectName: { type: String, required: true, maxlength: 80 },
  edition: { type: String, maxlength: 80 },
  curriculumId: { type: String, maxlength: 80 },
  units: { type: [bookUnitSchema], default: [] },
  status: { type: String, enum: ['draft', 'confirmed'], default: 'draft' },
  source: { type: String, enum: ['manual', 'toc_ai', 'toc_parsed', 'table', 'seed'], default: 'manual' },
  createdBy: { type: String, required: true },
  confirmedBy: String,
  confirmedAt: Date,
}, { collection: 'sa_books', timestamps: true, versionKey: false });
bookSchema.index({ institutionId: 1, grade: 1, semester: 1, subject: 1 }, { unique: true });
bookSchema.index({ institutionId: 1, 'units.lessons.lessonIds': 1 });

export const SaBook = model<ISaBook>('SaBook', bookSchema);

// sa_nafs_items (PR 12): NAFS-style practice items of a school («تدريب على نمط نافس — ليست أسئلة رسمية»), each tagged to a NAFS
// domain / sub-domain and a Bloom level, drafted by the school's metered AI or written by a teacher, checked by free rules
// (nafs/checks.ts) and approved by a teacher before any learner sees it (only approved items go into a practice test).
export interface ISaNafsItem extends Document {
  id: string;
  institutionId: string;
  grade: number;
  subject: string;
  domain: string;
  subdomain: string;
  /** PR 13: the official outcome code (G-D-B-S-n) the item targets. */
  outcome?: string;
  bloom: number;
  stem: string;
  passage?: string;
  options: string[];
  answerIndex: number;
  explanation?: string;
  /** PR 14: an image the teacher uploaded for the item (shown above the options), with alt text in فصحى. */
  image?: { url: string; alt: string; imageId?: string };
  status: 'draft' | 'approved' | 'rejected';
  checks: { ok: boolean; problems: string[]; warnings: string[]; similarity: { official: number; bank: number } };
  /** PR 15: the judge's verdict on an AI draft (score, reasons, attempts, flagged); the teacher still decides. */
  judge?: { score: number | null; pass: boolean; reasons: string[]; keyAgrees: boolean | null; correctCount: number | null; outcomeScore: number | null; rubricScore: number | null; rubricIssues: string[]; attempts: number; flagged: boolean; judged: boolean; label: string };
  draftedBy: 'ai' | 'teacher' | 'seed';
  aiModel?: string;
  createdBy: string;
  approvedBy?: string;
  approvedAt?: Date;
  updatedAt?: Date;
}
const nafsSchema = new Schema<ISaNafsItem>({
  id: { type: String, required: true, unique: true },
  institutionId: { type: String, required: true },
  grade: { type: Number, required: true, enum: [3, 6, 9] },
  subject: { type: String, required: true, enum: ['reading', 'math', 'science'] },
  domain: { type: String, required: true, maxlength: 40 },
  subdomain: { type: String, required: true, maxlength: 40 },
  outcome: { type: String, maxlength: 20, match: /^\d-\d-\d-\d-\d{1,2}$/ },
  bloom: { type: Number, required: true, min: 1, max: 6 },
  stem: { type: String, required: true, maxlength: 1000 },
  passage: { type: String, maxlength: 4000 },
  options: { type: [String], required: true },
  answerIndex: { type: Number, required: true, min: 0, max: 3 },
  explanation: { type: String, maxlength: 1000 },
  image: { type: new Schema({ url: { type: String, required: true, maxlength: 400 }, alt: { type: String, required: true, maxlength: 300 }, imageId: { type: String, maxlength: 80 } }, { _id: false }), default: undefined },
  status: { type: String, enum: ['draft', 'approved', 'rejected'], default: 'draft' },
  checks: { type: new Schema({ ok: Boolean, problems: [String], warnings: [String], similarity: { official: Number, bank: Number } }, { _id: false }), required: true },
  judge: { type: Schema.Types.Mixed, default: undefined },
  draftedBy: { type: String, enum: ['ai', 'teacher', 'seed'], required: true },
  aiModel: { type: String, maxlength: 120 },
  createdBy: { type: String, required: true },
  approvedBy: String,
  approvedAt: Date,
}, { collection: 'sa_nafs_items', timestamps: true, versionKey: false });
nafsSchema.index({ institutionId: 1, grade: 1, subject: 1, status: 1 });

export const SaNafsItem = model<ISaNafsItem>('SaNafsItem', nafsSchema);

// sa_question_images (PR 14): a teacher's image for a question (png, jpg or webp, up to 2 MB), kept in the database like the portfolio
// files, and served like the official-form crops: a public, unguessable address (/api/sa-public/question-image/<id>), so that an
// <img> in the test player (and inside the LMS iframe) loads it without a sign-in header. Question illustrations only, no personal data.
export interface ISaQuestionImage extends Document { id: string; institutionId: string; mime: string; size: number; data: Buffer; createdBy: string; createdAt?: Date }
const questionImageSchema = new Schema<ISaQuestionImage>({
  id: { type: String, required: true, unique: true },
  institutionId: { type: String, required: true },
  mime: { type: String, required: true, enum: ['image/png', 'image/jpeg', 'image/webp'] },
  size: { type: Number, required: true, max: 2 * 1024 * 1024 },
  data: { type: Buffer, required: true },
  createdBy: { type: String, required: true },
}, { collection: 'sa_question_images', timestamps: { createdAt: true, updatedAt: false }, versionKey: false });
questionImageSchema.index({ institutionId: 1 });

export const SaQuestionImage = model<ISaQuestionImage>('SaQuestionImage', questionImageSchema);
