// Marking bot: marking one paper with Mishkat (the Mishkat7B service, assessment/grading-engine/mishkat7b/client.ts) on the
// assessment engine's language rubric (assessment/rubrics/templates.ts). Mishkat alone marks (no v3b runs: the bot is free for
// teachers, so it uses only ENARA's own scorer). Spelling and punctuation (the `mechanics` criterion) are left to the teacher: once
// photos are read, a reading mistake must never cost the student a mark. A paper is flagged for the teacher's own look when the
// scorer is unsure (confidence < 0.7 or a criterion it could not read), the essay is over 250 words (long essays go to the teacher,
// as in the platform), or the answer may hold instructions to the marker.
// Held marks (owner, 19 Dec 2026, after his live test): a flagged paper gets NO score. Mishkat r3 gives every essay of about 240 words
// or more the top level of each criterion (the 7 test essays, human scores 13 to 29 of 32, all came back 8/8; the same essays cut to
// 120 words came back 5-6/8, and a 10-word answer 2/8), so its score on a long or unsure paper is not one to show a teacher. Those
// papers go back to the teacher to mark, with the reason.
// Cold start: the request path does not wait (the paper is queued, the teacher told once, and the queue waits for the scorer).
import { gradeWithMishkat7b, waitForMishkat7b, warmMishkat7b, type Mishkat7bResult } from '../assessment/grading-engine/mishkat7b/client';
import { rubricFor } from '../assessment/rubrics/templates';
import { findInjection } from '../services/injectionCheck';
import type { CriterionMark, ExamRec, Grader, MarkOutcome } from './types';
import { wordCount } from './papers';

export const CONFIDENCE_FLAG = 0.7;
export const LONG_ESSAY_WORDS = 250;
export const TEACHER_CRITERIA = ['mechanics'];
/** How long the background queue waits for a cold scorer (it scales to zero and needs 2-3 minutes). */
export const COLD_WAIT_MS = 180_000;

export function botRubric(exam: Pick<ExamRec, 'kind' | 'lang'>) {
  const r = rubricFor('language', exam.kind, exam.lang);
  return (r?.criteria ?? []).filter((c) => !TEACHER_CRITERIA.includes(c.id));
}

export const subjectOf = (lang: ExamRec['lang']) => (lang === 'ar' ? 'Arabic' : 'English');

type GradeFn = typeof gradeWithMishkat7b;
export interface MishkatGraderOptions { grade?: GradeFn; waitReady?: typeof waitForMishkat7b; warm?: typeof warmMishkat7b; coldWaitMs?: number }

/** Turns Mishkat's reply into the bot's mark. Exported for tests. */
export function toMark(exam: ExamRec, answer: string, reply: Extract<Mishkat7bResult, { status: 'ok' }>): MarkOutcome {
  const rubric = botRubric(exam);
  const criteria: CriterionMark[] = [];
  const flagReasons = new Set<string>();
  for (const c of rubric) {
    const max = c.maxPoints;
    const got = reply.criteria.find((x) => x.id === c.id);
    if (!got || got.level === null) { flagReasons.add('unreadable'); criteria.push({ id: c.id, title: c.title, points: 0, max, reason: '' }); continue; }
    if (got.confidence < CONFIDENCE_FLAG) flagReasons.add('low_confidence');
    criteria.push({ id: c.id, title: c.title, points: Math.max(0, Math.min(max, Math.round(got.level))), max, reason: got.reason.slice(0, 240) });
  }
  const words = wordCount(answer);
  if (exam.kind === 'essay' && words > LONG_ESSAY_WORDS) flagReasons.add('long_essay');
  if (findInjection(answer)) flagReasons.add('integrity');
  return {
    status: 'ok',
    points: criteria.reduce((n, c) => n + c.points, 0),
    max: criteria.reduce((n, c) => n + c.max, 0),
    criteria,
    flagged: flagReasons.size > 0,
    flagReasons: [...flagReasons],
    held: flagReasons.size > 0,
    words,
    engine: `mishkat7b@${reply.version}`,
  };
}

export function mishkatGrader(opts: MishkatGraderOptions = {}): Grader {
  const grade = opts.grade ?? gradeWithMishkat7b;
  const waitReady = opts.waitReady ?? waitForMishkat7b;
  const warm = opts.warm ?? warmMishkat7b;
  return {
    warm() { void warm().catch(() => false); },
    async mark(exam, answer) {
      const rubric = botRubric(exam);
      const req = {
        lang: exam.lang, type: exam.kind, subject: subjectOf(exam.lang), grade_level: '',
        question: exam.question, ...(exam.modelAnswer ? { model_answer: exam.modelAnswer } : {}),
        rubric: rubric.map((c) => ({ id: c.id, title: c.title, levels: c.levels.map((l) => ({ points: l.points, descriptor: l.description })) })),
        answer,
      };
      let reply = await grade(req);
      if (reply.status === 'unavailable' && reply.reason !== 'not_configured' && reply.reason !== 'bad_response' && (opts.coldWaitMs ?? COLD_WAIT_MS) > 0) {
        const ready = await waitReady({ totalMs: opts.coldWaitMs ?? COLD_WAIT_MS });
        if (ready.ready) reply = await grade(req);
      }
      if (reply.status !== 'ok' && (opts.coldWaitMs ?? COLD_WAIT_MS) === 0) void warm().catch(() => false);
      return reply.status === 'ok' ? toMark(exam, answer, reply) : { status: 'unavailable', reason: reply.reason };
    },
  };
}
