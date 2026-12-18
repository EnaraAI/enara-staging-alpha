// Self-evolving ENARA: the keys that let schools share numbers about the same question or objective without sharing anything else.
// Pure; exported for tests.
import { createHash } from 'crypto';
import { normaliseText } from '../outcomeMap/scope';
import { engineV2 } from '../engineV2';

export const mishkatLabelsOn = (): boolean => engineV2('mishkatLabels');
export const itemCalibrationOn = (): boolean => engineV2('itemCalibration');
export const mistakePatternsOn = (): boolean => engineV2('mistakePatterns');
export const explainCardsOn = (): boolean => engineV2('explainCards');

const sha = (s: string, n = 24) => createHash('sha256').update(s).digest('hex').slice(0, n);

export interface QuestionLike {
  id: string;
  type?: string;
  text?: string;
  options?: string[];
  correctAnswer?: unknown;
  difficulty?: number;
  objectiveIds?: string[];
  itemId?: string;
  itemVersion?: number;
  engine?: { type?: string; answer_key?: unknown; options?: unknown } | null;
}

/** The school's own key for one question of one assessment. */
export const schoolItemKey = (assessmentId: string, questionId: string): string => `aq:${assessmentId}:${questionId}`.slice(0, 300);

/**
 * The key a question shares with copies of itself in other schools: the bank item and version it came from, else a hash of its
 * normalised text, options and answer key (the same question typed into two schools' tests gets the same key). null when the
 * question has no text.
 */
export function poolKeyOf(q: QuestionLike): string | null {
  if (q.itemId) return `bank:${q.itemId}:v${q.itemVersion ?? 1}`;
  const text = normaliseText(q.text ?? '');
  if (text.length < 3) return null;
  const opts = (Array.isArray(q.options) ? q.options : Array.isArray(q.engine?.options) ? (q.engine!.options as unknown[]) : [])
    .map((o) => normaliseText(typeof o === 'string' ? o : JSON.stringify(o)));
  const key = q.correctAnswer !== undefined && q.correctAnswer !== null ? String(q.correctAnswer) : q.engine?.answer_key !== undefined ? JSON.stringify(q.engine.answer_key) : '';
  return `cx:${sha([q.type ?? q.engine?.type ?? '', text, opts.join('\u0001'), normaliseText(key)].join('\u0002'))}`;
}

export interface ObjectiveKeyLike { id: string; curriculumKey?: string; level?: string; subjectKey?: string; code?: string; title?: string; description?: string; language?: string }

/** The key an objective shares with the same objective in other schools: its curriculum code when it has one, else its text. */
export function objectiveKeyOf(o: ObjectiveKeyLike): string {
  if (o.curriculumKey && o.code && o.level && o.subjectKey) return `ck:${o.curriculumKey}:${o.level}:${o.subjectKey}:${o.code}`.slice(0, 300);
  const t = normaliseText(`${o.title ?? ''} ${o.description ?? ''}`);
  return t.length >= 3 ? `tx:${o.language ?? 'xx'}:${sha(t)}` : `id:${o.id}`;
}

/** Right or wrong for one stored answer: points over max points when graded with points (half or more = right), else isCorrect. */
export function answerRight(a: { isCorrect?: boolean; points?: number | null; maxPoints?: number }): boolean | null {
  if (typeof a.points === 'number' && typeof a.maxPoints === 'number' && a.maxPoints > 0) return a.points / a.maxPoints >= 0.5;
  return typeof a.isCorrect === 'boolean' ? a.isCorrect : null;
}

/** A submitted attempt whose grade is final (no grading still open). */
export function finalAttempt(t: { status?: string; gradingStatus?: string | null }): boolean {
  return t.status === 'submitted' && (!t.gradingStatus || t.gradingStatus === 'finalized' || t.gradingStatus === 'released');
}

/** The index of the option a closed answer chose, or null (open answers, or an answer that matches no option). */
export function chosenOption(q: QuestionLike, studentAnswer: unknown): number | null {
  const opts = Array.isArray(q.options) ? q.options : Array.isArray(q.engine?.options) ? (q.engine!.options as unknown[]) : null;
  if (!opts || !opts.length || studentAnswer === undefined || studentAnswer === null || studentAnswer === '') return null;
  if (typeof studentAnswer === 'number' && Number.isInteger(studentAnswer) && studentAnswer >= 0 && studentAnswer < opts.length) {
    // A number can be an index or the option's own text ("3"); prefer the text when an option is exactly that number.
    const asText = opts.findIndex((o) => normaliseText(String(o)) === String(studentAnswer));
    return asText >= 0 ? asText : studentAnswer;
  }
  const s = normaliseText(String(studentAnswer));
  const i = opts.findIndex((o) => normaliseText(typeof o === 'string' ? o : JSON.stringify(o)) === s);
  if (i >= 0) return i;
  const letter = /^[a-h]$/.exec(s);
  return letter ? (letter[0].charCodeAt(0) - 97 < opts.length ? letter[0].charCodeAt(0) - 97 : null) : null;
}

export const countWords = (s: unknown): number => (typeof s === 'string' ? s.trim().split(/\s+/).filter(Boolean).length : 0);
