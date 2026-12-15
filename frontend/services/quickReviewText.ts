// The Quick review window (components/proactive/QuickReview.tsx) in the learner's screen language (`uiLanguage`: ar | en), like the
// test pages (studentTestText.ts). English keeps the words the window always had; Arabic is fusha, right to left, Western digits.
// Questions, answers, explanations and topics are shown as written.
import { countAr, type StudentLang } from './studentTestText.ts';

export interface QuickReviewText {
  lang: StudentLang;
  dir: 'ltr' | 'rtl';
  title: string;
  /** "Question 1 of 2". */
  position: (n: number, of: number) => string;
  /** The label of a practice question (one not missed before); never says why it was asked. */
  practice: string;
  loading: string;
  close: string;
  closeAria: string;
  answerLabel: string;
  check: string;
  next: string;
  finish: string;
  /** Feedback. nextInDays null: it does not come back (learnt, or a practice question asked once). */
  right: (nextInDays: number | null, practice: boolean) => string;
  wrong: (comesBack: boolean) => string;
  answer: string;
  nothing: string;
  /** The last screen; mentions coming back only when review questions were answered. */
  done: (reviewed: boolean) => string;
  unavailable: string;
  unavailableBody: string;
  checkFailed: string;
  tryAgain: string;
}

const EN: QuickReviewText = {
  lang: 'en',
  dir: 'ltr',
  title: 'Quick review',
  position: (n, of) => `Question ${n} of ${of}`,
  practice: 'Practice',
  loading: 'Loading',
  close: 'Close',
  closeAria: 'Close review',
  answerLabel: 'Your answer',
  check: 'Check',
  next: 'Next question',
  finish: 'Finish',
  right: (days, practice) => (days === null ? (practice ? 'Right!' : 'Right, and you have this one now.') : `Right! It comes back in ${days} days.`),
  wrong: (comesBack) => (comesBack ? 'Not quite. It comes back tomorrow.' : 'Not quite.'),
  answer: 'Answer: ',
  nothing: 'Nothing to review right now.',
  done: (reviewed) => (reviewed ? 'Done for today. Questions you missed come back tomorrow; the ones you got right come back later.' : 'Done for today.'),
  unavailable: 'Review unavailable',
  unavailableBody: 'Could not load your review questions.',
  checkFailed: 'Could not check your answer',
  tryAgain: 'Please try again.',
};

// "بعد يوم واحد / يومين / 3 أيام / 14 يومًا".
const daysAr = (n: number) => countAr(n, 'يوم واحد', 'يومين', 'أيام', 'يومًا');

const AR: QuickReviewText = {
  lang: 'ar',
  dir: 'rtl',
  title: 'مراجعة سريعة',
  position: (n, of) => `السؤال ${n} من ${of}`,
  practice: 'تدريب',
  loading: 'جارٍ التحميل',
  close: 'إغلاق',
  closeAria: 'إغلاق المراجعة',
  answerLabel: 'إجابتك',
  check: 'تحقّق',
  next: 'السؤال التالي',
  finish: 'إنهاء',
  right: (days, practice) => (days === null ? (practice ? 'إجابة صحيحة!' : 'إجابة صحيحة، وقد أتقنت هذا السؤال.') : `إجابة صحيحة! يعود إليك بعد ${daysAr(days)}.`),
  wrong: (comesBack) => (comesBack ? 'إجابة غير صحيحة. يعود إليك غدًا.' : 'إجابة غير صحيحة.'),
  answer: 'الإجابة: ',
  nothing: 'لا توجد أسئلة للمراجعة الآن.',
  done: (reviewed) => (reviewed ? 'انتهيت لهذا اليوم. الأسئلة التي أخطأت فيها تعود غدًا، والتي أجبت عنها صحيحًا تعود لاحقًا.' : 'انتهيت لهذا اليوم.'),
  unavailable: 'المراجعة غير متاحة',
  unavailableBody: 'تعذّر تحميل أسئلة المراجعة.',
  checkFailed: 'تعذّر التحقق من إجابتك',
  tryAgain: 'حاول مرة أخرى.',
};

export const quickReviewText = (lang: StudentLang): QuickReviewText => (lang === 'ar' ? AR : EN);
