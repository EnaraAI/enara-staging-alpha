// lessonScope (owner, 7 Dec 2026): two rules for the tutor, in the text chat and the live call.
//  1. Strictly the lesson: a question outside the course and lesson is never answered, not even briefly or "as general knowledge".
//     The tutor says in one short sentence, in the learner's language, that it only helps with this lesson, and brings the learner
//     back with one question about it. (Before: groundedRefusal only flagged subject questions with no passage, and then let the
//     tutor answer from general knowledge; the live call had no rule at all.)
//  2. An English lesson, a learner speaking Arabic: the reply is in the learner's Arabic (fusha on the Saudi site, arabicRegister),
//     the English words and sentences being taught stay in English inside it, and the learner is asked to try the key sentence in
//     English (owner's choice "b"). Before: the live call always replied in English.
// Switch: ENARA_ENGINE_V2 `lessonScope` (named-only, never part of "all").
import { engineV2 } from './engineV2';

export const lessonScopeOn = (): boolean => engineV2('lessonScope');

export const LESSON_SCOPE_LINE = 'LESSON SCOPE (strict): you only help with this course and this lesson. If the learner asks about anything outside them (another subject, general knowledge, news, sport, celebrities, games, personal advice, writing or coding unrelated to the lesson), do not answer any part of it, not even briefly and not as general knowledge. Say in one short sentence, in the learner\'s language, that you can only help with this lesson, then bring them back with one short question about the lesson. Greetings, feelings about learning and questions about the lesson itself are in scope.';

/** The language line of a live call in an English lesson when the learner spoke Arabic (`arabic`: the register's name, e.g. "formal Arabic (fusha)"). */
export const arabicInEnglishLessonLine = (arabic: string): string =>
  `(The learner spoke Arabic. Reply in ${arabic}: explain in Arabic, keep every English word or sentence you are teaching in English inside the Arabic, then ask the learner to try saying the key sentence in English. Never reply only in English to an Arabic message.)`;
