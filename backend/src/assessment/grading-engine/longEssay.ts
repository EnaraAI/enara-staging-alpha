// Long Arabic essays wait for the teacher (option (c), owner-approved to prepare, 15 Dec 2026; ships with the other Mishkat changes
// after the owner's go). Mishkat r3 is not reliable on long adult Arabic essays (on the Qatari QAES essays it gave the top level to
// almost every essay, QWK about 0), so an Arabic essay of LONG_ESSAY_MIN_WORDS Arabic words or more is never released by the graders
// on their own: the grade is still computed (Mishkat and/or v3b, as before) and shown to the teacher as a suggestion, and the answer
// is flagged 'long_essay_review', so the attempt waits in the teacher's queue (needs_review) and the learner sees "being marked"
// until the teacher approves.
//
// Site switch LMS_MISHKAT_LONG_ESSAY_REVIEW, off by default (off = exactly today's grading). There is no per-school grading setting
// in the codebase to hang the threshold on, so it is a constant here.
import type { OpenItem } from './graders/domains';
import type { OpenGrade } from './open';

export const LONG_ESSAY_SWITCH = 'LMS_MISHKAT_LONG_ESSAY_REVIEW';
/** An Arabic essay with at least this many Arabic words goes to the teacher (owner may change it). */
export const LONG_ESSAY_MIN_WORDS = 250;
export const LONG_ESSAY_REASON = 'long_essay_review' as const;

/** Switch LMS_MISHKAT_LONG_ESSAY_REVIEW: 'true' turns the rule on; anything else (or unset) leaves grading as it is. */
export function longEssayReviewOn(source: NodeJS.ProcessEnv = process.env): boolean {
  return String(source[LONG_ESSAY_SWITCH] ?? '').trim().toLowerCase() === 'true';
}

/** The exam's language is Arabic: 'ar', 'ar-SA', 'ar-EG' … */
export const isArabicLanguage = (lang: unknown): boolean => /^ar(-|$)/i.test(String(lang ?? '').trim());

const ARABIC = /\p{Script=Arabic}/u;
const LETTER = /\p{L}/u;
/** Arabic words in a text: whitespace-separated pieces with at least one Arabic letter (digits and punctuation alone do not count). */
export function arabicWordCount(text: unknown): number {
  let n = 0;
  for (const w of String(text ?? '').split(/\s+/)) if (w && ARABIC.test(w) && LETTER.test(w)) n++;
  return n;
}

/** The rule alone: an essay, in an Arabic exam, with at least `minWords` Arabic words in the answer. Short answers, essays in another
 *  language and short Arabic essays never match. */
export function isLongArabicEssay(item: Pick<OpenItem, 'type' | 'language'>, answer: unknown, minWords = LONG_ESSAY_MIN_WORDS): boolean {
  return item.type === 'essay' && isArabicLanguage(item.language) && arabicWordCount(answer) >= minWords;
}

/** Adds 'long_essay_review' to the grade's flags when the switch is on and the rule matches; the grade itself (points, criteria,
 *  feedback, grader) is unchanged. Switch off or no match: the same object back. */
export function withLongEssayReview(grade: OpenGrade, item: Pick<OpenItem, 'type' | 'language'>, answer: unknown, source: NodeJS.ProcessEnv = process.env): OpenGrade {
  if (!longEssayReviewOn(source) || !isLongArabicEssay(item, answer)) return grade;
  const flagReasons = grade.flagReasons.includes(LONG_ESSAY_REASON) ? grade.flagReasons : [...grade.flagReasons, LONG_ESSAY_REASON];
  return { ...grade, flagReasons, flagged: true };
}
