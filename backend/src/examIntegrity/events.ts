import { createHash, randomUUID } from 'crypto';
import { AppError } from '../middleware/errorHandler';
import { AssessmentAttempt } from '../models/AssessmentAttempt';
import { CLIENT_EVENT_TYPES, ExamIntegrityEvent, type ExamEventType, type IExamIntegrityEvent } from './models';
import { examIntegrityOn } from './switch';
import { scheduleIntegrityRules } from './runRules';
import { scheduleDeviceChecks } from './runDeviceChecks';

// Recording the exam page's events (POST /api/me/exam-integrity/events). The page sends small batches; this checks them, puts each
// event on the server's clock and stores it once. Nothing here judges anything: flags come later, from the stored events.

/** Events in one batch, at most. */
export const MAX_BATCH = 50;
/** Events kept for one attempt, at most (a page left open for hours cannot fill the store). */
export const MAX_EVENTS_PER_ATTEMPT = 3000;
/** A batch may still arrive this long after the attempt was submitted (the page's last flush). */
export const LATE_FLUSH_MS = 10 * 60 * 1000;
/** Clock tolerance around the attempt: an event outside [start - this, now + 1 min] is dropped. */
const EARLY_MS = 2 * 60 * 1000;
const FUTURE_MS = 60 * 1000;

const QUESTION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const DEVICE_ID = /^[A-Za-z0-9-]{8,64}$/;
const PAGE_ID = /^[A-Za-z0-9-]{8,64}$/;
const MAX_LENGTH = 1_000_000;
const MAX_AWAY_MS = 24 * 60 * 60 * 1000;

export interface IncomingEvent { type: ExamEventType; clientAt: number; seq: number; questionId: string | null; awayMs: number | null; textLength: number | null; answerLength: number | null }
export interface IncomingBatch { attemptId: string; device: string; pageId: string; sentAt: number; framed: boolean; events: IncomingEvent[] }

const bad = (field: string) => new AppError(`${field} is invalid`, 400, 'VALIDATION_ERROR');
const intIn = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const optInt = (o: Record<string, unknown>, k: string, max: number, field: string): number | null => {
  if (o[k] === undefined || o[k] === null) return null;
  if (!intIn(o[k], 0, max)) throw bad(field);
  return o[k] as number;
};

/** Checks a batch's shape (400 on anything unexpected). Pure. */
export function parseBatch(body: unknown): IncomingBatch {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('body');
  const b = body as Record<string, unknown>;
  const attemptId = typeof b.attemptId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(b.attemptId) ? b.attemptId : null;
  if (!attemptId) throw bad('attemptId');
  if (typeof b.device !== 'string' || !DEVICE_ID.test(b.device)) throw bad('device');
  if (typeof b.pageId !== 'string' || !PAGE_ID.test(b.pageId)) throw bad('pageId');
  if (typeof b.sentAt !== 'number' || !Number.isFinite(b.sentAt) || b.sentAt <= 0) throw bad('sentAt');
  if (!Array.isArray(b.events) || b.events.length === 0 || b.events.length > MAX_BATCH) throw bad('events');
  const events = b.events.map((raw, i): IncomingEvent => {
    const field = `events[${i}]`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad(field);
    const e = raw as Record<string, unknown>;
    if (typeof e.type !== 'string' || !(CLIENT_EVENT_TYPES as readonly string[]).includes(e.type)) throw bad(`${field}.type`);
    if (typeof e.at !== 'number' || !Number.isFinite(e.at) || e.at <= 0) throw bad(`${field}.at`);
    if (!intIn(e.seq, 0, 1_000_000)) throw bad(`${field}.seq`);
    let questionId: string | null = null;
    if (e.questionId !== undefined && e.questionId !== null) {
      if (typeof e.questionId !== 'string' || !QUESTION_ID.test(e.questionId)) throw bad(`${field}.questionId`);
      questionId = e.questionId;
    }
    return {
      type: e.type as ExamEventType,
      clientAt: e.at,
      seq: e.seq as number,
      questionId,
      awayMs: optInt(e, 'awayMs', MAX_AWAY_MS, `${field}.awayMs`),
      textLength: optInt(e, 'textLength', MAX_LENGTH, `${field}.textLength`),
      answerLength: optInt(e, 'answerLength', MAX_LENGTH, `${field}.answerLength`),
    };
  });
  return { attemptId, device: b.device, pageId: b.pageId, sentAt: b.sentAt, framed: b.framed === true, events };
}

/** The stored device value: never the browser's id itself. */
export function deviceHash(institutionId: string, device: string): string {
  return createHash('sha256').update(`${institutionId}:${device}`).digest('hex').slice(0, 32);
}

/** A coarse browser and system family from the user agent ("Chrome/Android"), never the full string. */
export function uaFamily(ua: string | undefined | null): string | null {
  if (!ua) return null;
  const browser = /Edg\//.test(ua) ? 'Edge' : /SEB\//.test(ua) ? 'SEB' : /Firefox\/|FxiOS\//.test(ua) ? 'Firefox' : /Chrome\/|CriOS\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Other';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /CrOS/.test(ua) ? 'ChromeOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'Other';
  return `${browser}/${os}`;
}

type AttemptRef = { id: string; studentId: string; institutionId?: string | null; assessmentId: string; assignmentId?: string | null; status: string; startedAt?: Date | null; submittedAt?: Date | null };

/** The documents a batch becomes: on the server's clock, inside the attempt's time, at most `room` of them. Pure. */
export function eventDocs(batch: IncomingBatch, attempt: AttemptRef, opts: { now: Date; ua?: string | null; room: number }): { docs: IExamIntegrityEvent[]; dropped: number } {
  const institutionId = attempt.institutionId!;
  const now = opts.now.getTime();
  // The browser's clock may be off: the batch says when it was sent, so every event moves by the same difference.
  const skew = now - batch.sentAt;
  const from = (attempt.startedAt ? new Date(attempt.startedAt).getTime() : now) - EARLY_MS;
  const until = now + FUTURE_MS;
  const hash = deviceHash(institutionId, batch.device);
  const docs: IExamIntegrityEvent[] = [];
  let dropped = 0;
  for (const e of batch.events) {
    const at = e.clientAt + skew;
    if (at < from || at > until || docs.length >= opts.room) { dropped += 1; continue; }
    docs.push({
      id: `eie_${randomUUID().replace(/-/g, '')}`,
      institutionId,
      studentId: attempt.studentId,
      attemptId: attempt.id,
      kind: attempt.assignmentId ? 'assignment' : 'assessment',
      assessmentId: attempt.assessmentId,
      assignmentId: attempt.assignmentId ?? null,
      type: e.type,
      questionId: e.questionId,
      at: new Date(at),
      clientAt: new Date(e.clientAt),
      receivedAt: opts.now,
      awayMs: e.awayMs,
      textLength: e.type === 'paste' || e.type === 'copy' ? e.textLength : null,
      answerLength: e.type === 'question_answered' ? e.answerLength : null,
      deviceHash: hash,
      pageId: batch.pageId,
      seq: e.seq,
      ua: opts.ua ?? null,
      ...(batch.framed ? { framed: true } : {}),
    });
  }
  return { docs, dropped };
}

export interface RecordResult { enabled: boolean; recorded: number; duplicates: number; dropped: number }

/** Records one batch for the signed-in student. Off for the school: nothing is stored ({enabled: false}). */
export async function recordBatch(studentId: string, body: unknown, opts: { ua?: string | null; now?: Date } = {}): Promise<RecordResult> {
  const batch = parseBatch(body);
  const attempt = await AssessmentAttempt.findOne({ id: batch.attemptId, studentId })
    .select('id studentId institutionId assessmentId assignmentId status startedAt submittedAt')
    .lean<AttemptRef>();
  if (!attempt) throw new AppError('Attempt not found', 404, 'NOT_FOUND');
  if (!examIntegrityOn(attempt.institutionId)) return { enabled: false, recorded: 0, duplicates: 0, dropped: batch.events.length };
  const now = opts.now ?? new Date();
  const open = attempt.status === 'in-progress' || (attempt.status === 'submitted' && attempt.submittedAt && now.getTime() - new Date(attempt.submittedAt).getTime() <= LATE_FLUSH_MS);
  if (!open) throw new AppError('This attempt is closed', 409, 'ATTEMPT_CLOSED');
  const stored = await ExamIntegrityEvent.countDocuments({ attemptId: attempt.id });
  const { docs, dropped } = eventDocs(batch, attempt, { now, ua: uaFamily(opts.ua), room: Math.max(0, MAX_EVENTS_PER_ATTEMPT - stored) });
  let recorded = docs.length;
  let duplicates = 0;
  if (docs.length) {
    try {
      await ExamIntegrityEvent.insertMany(docs, { ordered: false });
    } catch (error) {
      // A resent batch: the events already stored (same page and number) are skipped, the others are kept.
      const writeErrors = (error as { writeErrors?: { code?: number; err?: { code?: number } }[] }).writeErrors;
      if (!writeErrors?.length || writeErrors.some((w) => (w.code ?? w.err?.code) !== 11000)) throw error;
      duplicates = writeErrors.length;
      recorded -= duplicates;
    }
  }
  // The page's last batch after the submit: the rules look again with every event in (runRules.ts; nothing if not graded yet).
  if (recorded > 0 && attempt.status === 'submitted' && docs.some((d) => d.type === 'attempt_closed')) {
    scheduleIntegrityRules(attempt.id, attempt.institutionId);
    // The device flags look again too (runDeviceChecks.ts; nothing while LMS_EXAM_DEVICE_FLAGS_ENABLED is off).
    scheduleDeviceChecks(attempt.id, attempt.institutionId);
  }
  return { enabled: true, recorded, duplicates, dropped };
}

/** What the exam page needs to know when an attempt starts: whether to record. */
export const integrityFor = (institutionId: string | null | undefined) => ({ enabled: examIntegrityOn(institutionId) });
