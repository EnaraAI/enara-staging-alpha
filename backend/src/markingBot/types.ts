// Marking bot (docs/marking-bot/MARKING_BOT.md): the channel-agnostic types. The bot core (bot.ts) knows nothing about Telegram or
// WhatsApp: an adapter turns a channel's update into a BotInput and sends the BotOutputs back. A WhatsApp adapter can be added later
// next to telegram/ without touching the core.

export type Channel = 'telegram' | 'whatsapp';
export type ExamKind = 'essay' | 'short_answer';
export type ExamLang = 'ar' | 'en';

/** A file the teacher sent; downloaded only when the bot reads it. */
export interface InFile { name: string; size: number; mime?: string; download(): Promise<Buffer> }

export interface BotInput {
  channel: Channel;
  chatId: string;
  /** A command without its slash and bot name ('start', 'exam', ...). */
  command?: string;
  /** /start's parameter (the link a teacher came from, e.g. a teachers' group or an ambassador). */
  startParam?: string;
  /** A pressed button's id. */
  action?: string;
  /** Typed text, or a file's caption. */
  text?: string;
  file?: InFile;
  /** A photo (handwriting is not read yet). */
  photo?: boolean;
}

export interface Button { id: string; label: string }
export interface BotOutput { text: string; buttons?: Button[][]; file?: { name: string; body: Buffer; mime: string } }

export type Step = 'idle' | 'class_name' | 'class_list' | 'exam_class' | 'exam_kind' | 'exam_name' | 'exam_question' | 'exam_model' | 'pick_student' | 'student_class' | 'student_find' | 'quick_question';

export interface Draft {
  className?: string;
  classId?: string;
  kind?: ExamKind;
  lang?: ExamLang;
  examName?: string;
  question?: string;
  /** Quick marking: the question the last quick papers were marked on (kept until the teacher sends another). */
  quickQuestion?: string;
}

export interface Student { no: number; name: string }

/** A paper waiting for the teacher to say whose it is (its text is kept only until then). */
export interface PendingPaper { id: string; examId: string; text: string; hint: string; candidates: number[] }

export interface ChatRec {
  key: string; // `${channel}:${chatId}`
  channel: Channel;
  chatId: string;
  step: Step;
  draft: Draft;
  openExamId?: string;
  papersUsed: number;
  source?: string;
  pending: PendingPaper[];
}

export interface ClassRec { id: string; chatKey: string; name: string; students: Student[]; createdAt: Date }

export interface ExamRec {
  id: string;
  chatKey: string;
  classId: string;
  name: string;
  kind: ExamKind;
  lang: ExamLang;
  date: string; // YYYY-MM-DD
  question: string;
  modelAnswer?: string;
  status: 'open' | 'closed';
  createdAt: Date;
}

export interface CriterionMark { id: string; title: string; points: number; max: number; reason: string }

export interface ResultRec {
  examId: string;
  chatKey: string;
  classId: string;
  studentNo: number;
  studentName: string;
  points: number;
  max: number;
  criteria: CriterionMark[];
  flagged: boolean;
  flagReasons: string[];
  /** No score shown or counted (owner, 19 Dec 2026): Mishkat was unsure, the essay is long, or the answer talks to the marker. */
  held?: boolean;
  words: number;
  engine: string;
  updatedAt: Date;
}

/** A paper waiting for Mishkat (it scales to zero): marked by the background queue, and its result sent when ready. Text removed then. */
export interface QueuedPaper {
  id: string;
  chatKey: string;
  channel: Channel;
  chatId: string;
  mode: 'exam' | 'quick';
  examId?: string;
  studentNo?: number;
  question?: string;
  name?: string;
  text: string;
  attempts: number;
  nextAt: Date;
  createdAt: Date;
}

/** Persistence (Mongo in production, a Map in tests). */
export interface BotStore {
  getChat(key: string): Promise<ChatRec | null>;
  createChat(chat: ChatRec): Promise<void>;
  /** Sets the conversation fields only (step, draft, open exam, source); counters and the pending queue have their own atomic calls. */
  saveChat(key: string, fields: Pick<ChatRec, 'step' | 'draft'> & { openExamId?: string | null; source?: string }): Promise<void>;
  addPapersUsed(key: string, n: number): Promise<number>;
  pushPending(key: string, papers: PendingPaper[]): Promise<void>;
  removePending(key: string, id: string): Promise<void>;
  addClass(c: ClassRec): Promise<void>;
  getClass(id: string): Promise<ClassRec | null>;
  listClasses(chatKey: string): Promise<ClassRec[]>;
  addExam(e: ExamRec): Promise<void>;
  getExam(id: string): Promise<ExamRec | null>;
  listExams(chatKey: string, limit: number): Promise<ExamRec[]>;
  setExamStatus(id: string, status: ExamRec['status']): Promise<void>;
  /** Saves a student's result for an exam; true when it replaced an earlier one. */
  upsertResult(r: ResultRec): Promise<boolean>;
  resultsForExam(examId: string): Promise<ResultRec[]>;
  resultsForStudent(chatKey: string, classId: string, studentNo: number): Promise<ResultRec[]>;
  enqueue(q: QueuedPaper): Promise<void>;
  /** Takes up to `limit` papers that are due (each is locked for a few minutes so no other run takes it). */
  claimDue(now: Date, limit: number): Promise<QueuedPaper[]>;
  /** Puts a paper back for a later try. */
  retryQueued(id: string, attempts: number, nextAt: Date): Promise<void>;
  removeQueued(id: string): Promise<void>;
}

export type MarkOutcome =
  | { status: 'ok'; points: number; max: number; criteria: CriterionMark[]; flagged: boolean; flagReasons: string[]; held: boolean; words: number; engine: string }
  | { status: 'unavailable'; reason: string };

export interface Grader {
  mark(exam: ExamRec, answer: string): Promise<MarkOutcome>;
  /** Starts the scorer early (it scales to zero); never waits. */
  warm(): void;
}

export interface BotDeps {
  store: BotStore;
  grader: Grader;
  /** Reads a file's text (PDF, Word, plain text); null for a type it can't read. */
  readText(body: Buffer, fileName: string): Promise<string | null>;
  sheet(exam: ExamRec, cls: ClassRec, results: ResultRec[]): Promise<Buffer>;
  freePapers: number;
  signupUrl: string;
  now(): Date;
  newId(): string;
}
