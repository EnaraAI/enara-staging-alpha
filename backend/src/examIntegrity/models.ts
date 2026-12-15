import { Schema, model, models, type Model } from 'mongoose';

// Exam integrity stores (anti-cheating track A; schema note for tracks B and C: docs/lms/ANTI_CHEAT.md).
//
// exam_integrity_events: what happened on the exam page, sent by the page in small batches. Timestamps and counts only: never an
// answer, never pasted or copied text (its length only), no camera, no microphone. The device is a hash of a random id the browser
// keeps for ENARA (never a fingerprint). Raw events expire after EVENT_RETENTION_DAYS; a flag keeps the evidence it needs.
//
// exam_integrity_flags: a flag raised with its evidence, for the teacher (their own classes) and the director (the whole school)
// to review. A flag never changes a grade or does anything to the student by itself. Parents and students never see flags.
// Generic on purpose: `type` is a free string and `evidence` free JSON, so other detectors (track B: Mishkat, accuracy test) add
// their own types with `source` naming the detector.

export const EVENT_TYPES = [
  'attempt_opened', // the exam page opened on an attempt (also after a reload)
  'question_opened', // a question was shown (one-question pages) or came into view (one-page tests)
  'question_answered', // an answer was chosen or written (written answers: at most every few seconds, with the answer's length)
  'page_hidden', // the page was hidden (another tab or app, the screen locked)
  'page_visible', // the page came back (awayMs: how long it was hidden)
  'window_blur', // the page lost focus while still visible (another window on top, split screen); not sent from inside an LMS frame
  'window_focus', // focus came back (awayMs)
  'paste', // text pasted into a written answer (length only)
  'copy', // text copied from the exam page (length only)
  'attempt_closed', // the page left the attempt (submitted, or the page was closed)
  'attempt_auto_closed', // server only: the in-platform lock closed and submitted the attempt (track C, services/platformLock.ts)
] as const;
export type ExamEventType = (typeof EVENT_TYPES)[number];
/** Written by the server itself (pageId "server"); a batch from a page that names one is refused (400). */
export const SERVER_ONLY_EVENT_TYPES: readonly ExamEventType[] = ['attempt_auto_closed'];
/** What an exam page may send. */
export const CLIENT_EVENT_TYPES: readonly ExamEventType[] = EVENT_TYPES.filter((t) => !SERVER_ONLY_EVENT_TYPES.includes(t));
export const ATTEMPT_KINDS = ['assessment', 'assignment'] as const;
export type AttemptKind = (typeof ATTEMPT_KINDS)[number];

/** Raw events are kept this long, then MongoDB removes them (TTL on receivedAt). Flags keep their own evidence. */
export const EVENT_RETENTION_DAYS = 180;

export interface IExamIntegrityEvent {
  id: string;
  institutionId: string;
  studentId: string;
  attemptId: string;
  /** 'assessment': a self-paced test (/api/me/assessments); 'assignment': a class assignment (/api/me/assignments). */
  kind: AttemptKind;
  assessmentId: string;
  assignmentId?: string | null;
  type: ExamEventType;
  questionId?: string | null;
  /** When it happened, on the server's clock (the browser's time corrected by the batch's clock difference). */
  at: Date;
  /** The browser's own time, as sent. */
  clientAt: Date;
  receivedAt: Date;
  /** page_visible / window_focus: how long the page was away, in ms. */
  awayMs?: number | null;
  /** paste / copy: the length of the text in characters (never the text). */
  textLength?: number | null;
  /** question_answered on a written answer: the answer's length in characters (never the answer). */
  answerLength?: number | null;
  /** sha256 of the school id and the browser's random ENARA device id, first 32 hex characters. */
  deviceHash: string;
  /** One page load: a random id per exam page, so two tabs or two devices on one attempt are told apart. */
  pageId: string;
  /** The event's number within its page load (idempotency: a resent batch is stored once). */
  seq: number;
  /** Coarse browser and system family, e.g. "Chrome/Android", for reading the evidence (never the full user agent). */
  ua?: string | null;
  /** The page is inside an LMS frame (Moodle): window blur is not recorded there. */
  framed?: boolean;
}

const eventSchema = new Schema<IExamIntegrityEvent>(
  {
    id: { type: String, required: true, unique: true },
    institutionId: { type: String, required: true },
    studentId: { type: String, required: true },
    attemptId: { type: String, required: true },
    kind: { type: String, enum: ATTEMPT_KINDS, required: true },
    assessmentId: { type: String, required: true },
    assignmentId: { type: String, default: null },
    type: { type: String, enum: EVENT_TYPES, required: true },
    questionId: { type: String, default: null, maxlength: 80 },
    at: { type: Date, required: true },
    clientAt: { type: Date, required: true },
    receivedAt: { type: Date, required: true },
    awayMs: { type: Number, default: null, min: 0 },
    textLength: { type: Number, default: null, min: 0 },
    answerLength: { type: Number, default: null, min: 0 },
    deviceHash: { type: String, required: true, maxlength: 64 },
    pageId: { type: String, required: true, maxlength: 64 },
    seq: { type: Number, required: true, min: 0 },
    ua: { type: String, default: null, maxlength: 40 },
    framed: { type: Boolean, default: undefined },
  },
  { collection: 'exam_integrity_events', versionKey: false },
);
eventSchema.index({ attemptId: 1, pageId: 1, seq: 1 }, { unique: true });
eventSchema.index({ attemptId: 1, at: 1 });
eventSchema.index({ institutionId: 1, assessmentId: 1, type: 1 });
eventSchema.index({ institutionId: 1, deviceHash: 1, at: 1 });
eventSchema.index({ studentId: 1, at: 1 });
eventSchema.index({ receivedAt: 1 }, { expireAfterSeconds: EVENT_RETENTION_DAYS * 86400 });

export const ExamIntegrityEvent = (models.ExamIntegrityEvent as Model<IExamIntegrityEvent>) || model<IExamIntegrityEvent>('ExamIntegrityEvent', eventSchema);

export const FLAG_STRENGTHS = ['low', 'medium', 'high'] as const;
export type FlagStrength = (typeof FLAG_STRENGTHS)[number];
export const FLAG_STATUSES = ['new', 'normal', 'needs_followup'] as const;
export type FlagStatus = (typeof FLAG_STATUSES)[number];
/** Where a raised flag goes (set per detector type in its config, e.g. rules.config.ts `routes`):
 *  flag_teacher          shown to the teacher (own classes) and the director;
 *  trigger_confirmation  kept out of their view; starts the silent confirmation question (step 8), whose result decides;
 *  signal_only           stored as a signal only (context for other flags, tuning); never shown on its own. */
export const FLAG_ROUTES = ['flag_teacher', 'trigger_confirmation', 'signal_only'] as const;
export type FlagRoute = (typeof FLAG_ROUTES)[number];

export interface IFlagHistory { at: Date; by: string; action: string; from?: string | null; to?: string | null; note?: string | null }

export interface IExamIntegrityFlag {
  id: string;
  institutionId: string;
  studentId: string;
  attemptId: string;
  assessmentId: string;
  assignmentId?: string | null;
  /** The class the assignment was set in (scopes the teacher's view); null for a self-paced test. */
  classId?: string | null;
  subject?: string | null;
  assessmentTitle?: string | null;
  /** What kind of flag, e.g. unexpected_correct (track A; score_jump, speed, tab_leave and paste are context); free string for other detectors. */
  type: string;
  /** The detector that raised it: 'rules' (track A); track B uses its own (e.g. 'mishkat'). */
  source: string;
  strength: FlagStrength;
  /** Where it goes (FLAG_ROUTES). Only flag_teacher reaches the staff views. */
  route: FlagRoute;
  /** Optional 0..1 score from the detector (for tuning; the page shows strength). */
  score?: number | null;
  /** One clear sentence: fusha Arabic and English. */
  reason: { ar: string; en: string };
  /** The detector's evidence as JSON (counts, times, levels, question ids). Never answer text or pasted text. */
  evidence: Record<string, unknown>;
  status: FlagStatus;
  reviewedBy?: string | null;
  reviewedByName?: string | null;
  reviewedAt?: Date | null;
  reviewNote?: string | null;
  /** Step 8 (confirmation questions): what was sent to the student and how it went. */
  confirmation?: Record<string, unknown> | null;
  detectorVersion: string;
  history: IFlagHistory[];
  createdAt?: Date;
  updatedAt?: Date;
}

const flagSchema = new Schema<IExamIntegrityFlag>(
  {
    id: { type: String, required: true, unique: true },
    institutionId: { type: String, required: true },
    studentId: { type: String, required: true },
    attemptId: { type: String, required: true },
    assessmentId: { type: String, required: true },
    assignmentId: { type: String, default: null },
    classId: { type: String, default: null },
    subject: { type: String, default: null, maxlength: 200 },
    assessmentTitle: { type: String, default: null, maxlength: 300 },
    type: { type: String, required: true, match: /^[a-z][a-z0-9_]{1,39}$/ },
    source: { type: String, required: true, match: /^[a-z][a-z0-9_]{1,29}$/ },
    strength: { type: String, enum: FLAG_STRENGTHS, required: true },
    route: { type: String, enum: FLAG_ROUTES, required: true, default: 'flag_teacher' },
    score: { type: Number, default: null, min: 0, max: 1 },
    reason: {
      type: new Schema({ ar: { type: String, required: true, maxlength: 600 }, en: { type: String, required: true, maxlength: 600 } }, { _id: false }),
      required: true,
    },
    evidence: { type: Schema.Types.Mixed, required: true },
    status: { type: String, enum: FLAG_STATUSES, required: true, default: 'new' },
    reviewedBy: { type: String, default: null },
    reviewedByName: { type: String, default: null, maxlength: 200 },
    reviewedAt: { type: Date, default: null },
    reviewNote: { type: String, default: null, maxlength: 500 },
    confirmation: { type: Schema.Types.Mixed, default: null },
    detectorVersion: { type: String, required: true, maxlength: 40 },
    history: {
      type: [new Schema({ at: { type: Date, required: true }, by: { type: String, required: true }, action: { type: String, required: true }, from: String, to: String, note: String }, { _id: false })],
      default: [],
    },
  },
  { collection: 'exam_integrity_flags', versionKey: false, timestamps: true, minimize: false },
);
// One flag per attempt, type and detector: raising it again updates it (and keeps the review).
flagSchema.index({ attemptId: 1, type: 1, source: 1 }, { unique: true });
flagSchema.index({ institutionId: 1, status: 1, createdAt: -1 });
flagSchema.index({ institutionId: 1, classId: 1, createdAt: -1 });
flagSchema.index({ institutionId: 1, assessmentId: 1 });
flagSchema.index({ studentId: 1, createdAt: -1 });

export const ExamIntegrityFlag = (models.ExamIntegrityFlag as Model<IExamIntegrityFlag>) || model<IExamIntegrityFlag>('ExamIntegrityFlag', flagSchema);
