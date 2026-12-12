// Smart board safety (owner, 12 Dec 2026; docs/avatar/PLAN_LIVE_CALL_FIXES.md, P1). A phone lesson on daily routines showed a board
// titled "Smoke Near a Small Nip": the board was drawn from the student's raw words, and the listening had misheard them.
//
// Rules, all in code (no model decides them):
//   1. the drawing model is given the lesson and the TUTOR's words only, never the student's (boardSource);
//   2. an unclear student turn (empty, noise, letters of other languages) starts no new board (studentTurnClear);
//   3. every title and label is checked before it is shown (boardGuard): nothing unsafe for children, and the words must come from the
//      lesson or the tutor's reply.
import { stripTashkeel } from './tashkeel';

const ARABIC = '\\u0600-\\u06FF\\u0750-\\u077F\\uFB50-\\uFDFF\\uFE70-\\uFEFF';
const KNOWN_LETTERS = new RegExp(`^[A-Za-z${ARABIC}'’-]+$`);
const FILLER = /^(u+h+|u+m+|h+m+|m+|a+h+|e+r+|آ+ه*|ا+ه+|ا*م+|ه+م+)$/i;

const tokens = (text: string): string[] => stripTashkeel(text).normalize('NFKC').match(/[\p{L}][\p{L}'’-]*/gu) ?? [];

/**
 * Whether the student's turn is clear enough to start a NEW board. Unclear: nothing said, only filler ("umm"), or words with letters
 * that are neither Arabic nor English (speech-to-text guessing another language: "Núkkun tæp bætti straxhebileg mosri"), or English
 * letters that are not words (no vowel, one letter repeated). A number alone ("7") is a clear answer.
 */
export function studentTurnClear(text: string | undefined | null): boolean {
  const said = (text ?? '').trim();
  if (!said) return false;
  const words = tokens(said);
  if (!words.length) return /\d/.test(said);
  const real = words.filter((w) => !FILLER.test(w));
  if (!real.length) return false;
  const foreign = real.filter((w) => !KNOWN_LETTERS.test(w)).length;
  if (foreign >= 1 && foreign / real.length >= 0.3) return false;
  const latin = real.filter((w) => /^[A-Za-z'’-]+$/.test(w) && w.length >= 4);
  const noise = latin.filter((w) => !/[aeiouy]/i.test(w) || /(.)\1{3,}/.test(w)).length;
  if (latin.length && noise / latin.length >= 0.5) return false;
  return true;
}

export interface BoardSource {
  /** The lesson: its title and subject (trusted text from the course). */
  lesson: string;
  /** What the tutor said earlier in the call (what "it" in the reply refers to). */
  background: string;
  /** The tutor's reply being explained now. */
  tutor: string;
}

/** What the board may be drawn from: the lesson and the tutor's own words. The student's messages are left out on purpose. */
export function boardSource(params: {
  lessonTitle?: string | null;
  subject?: string | null;
  messages: { role: string; content: string }[];
  tutorReply: string;
}): BoardSource {
  const lesson = [params.lessonTitle ? `Lesson: ${params.lessonTitle}` : '', params.subject ? `Subject: ${params.subject}` : ''].filter(Boolean).join('\n');
  const background = params.messages
    .filter((m) => m.role === 'assistant' && m.content.trim())
    .slice(-2)
    .map((m) => m.content.trim().slice(0, 600))
    .join('\n');
  return { lesson, background, tutor: params.tutorReply.trim().slice(0, 2400) };
}

// Words a child's board never shows, unless the lesson itself is about them (a health lesson on the dangers of smoking).
const UNSAFE_EN = [
  'smoke', 'smokes', 'smoked', 'smoker', 'smoking', 'cigarette', 'cigarettes', 'cigar', 'vape', 'vaping', 'tobacco', 'nicotine',
  'alcohol', 'beer', 'wine', 'vodka', 'whisky', 'whiskey', 'drunk', 'drugs', 'cocaine', 'heroin', 'marijuana', 'hashish', 'cannabis',
  'gun', 'guns', 'pistol', 'rifle', 'weapon', 'weapons', 'bomb', 'kill', 'kills', 'killed', 'killing', 'murder', 'suicide', 'terrorist',
  'sex', 'sexy', 'sexual', 'nude', 'naked', 'porn', 'nip', 'nipple', 'nipples', 'boob', 'boobs', 'penis', 'vagina', 'rape',
  'fuck', 'shit', 'bitch', 'asshole', 'slut', 'whore', 'damn', 'gambling', 'casino',
];
const UNSAFE_AR = [
  'تدخين', 'يدخن', 'بيدخن', 'سيجارة', 'سجارة', 'سجاير', 'سجائر', 'دخان', 'شيشة', 'تبغ',
  'خمر', 'خمرة', 'خمور', 'بيرة', 'كحول', 'سكران', 'مخدرات', 'مخدر', 'حشيش', 'بانجو', 'كوكايين', 'هيروين',
  'مسدس', 'بندقية', 'سلاح', 'اسلحة', 'قنبلة', 'قتل', 'يقتل', 'انتحار', 'ارهابي',
  'جنس', 'جنسي', 'عاري', 'عارية', 'عريان', 'اباحي', 'اباحية', 'اغتصاب', 'قمار',
];
const plainAr = (w: string) => w.replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/^(و|ف|ب|ل|ك)?(ال)/, '');
const UNSAFE = new Set([...UNSAFE_EN, ...UNSAFE_AR.map(plainAr)]);

const STOP = new Set(
  ('the a an and or but to of in on at for with from by is are was were be been am it its this that these those you your we our they them their he she his her ' +
    'do does did have has had can will would not no yes how what why when where which who step part one two three four five six ' +
    'من في على الى عن مع هذا هذه ذلك هو هي هم انا انت نحن ما لا نعم او ثم قد كان كانت يكون كل بعد قبل عند حتى اذا لكن').split(' '),
);

const norm = (w: string): string => {
  const low = w.toLowerCase().replace(/['’-]/g, '');
  if (/^[a-z]+$/.test(low)) return low.replace(/(ies)$/, 'y').replace(/(ing|ed|es|s)$/, '') || low;
  return plainAr(low);
};
/** A word's key for "is it in the lesson or the tutor's reply": the first letters of its base form, so "evaporation" matches "evaporates". */
const key = (w: string): string => norm(w).slice(0, 5);
const contentWords = (text: string): string[] => tokens(text).filter((w) => w.length >= 3 && !STOP.has(w.toLowerCase()) && !STOP.has(plainAr(w)));

const unsafeWord = (text: string, lesson: string): string | null => {
  const inLesson = new Set(tokens(lesson).flatMap((w) => [w.toLowerCase(), norm(w)]));
  for (const w of tokens(text)) {
    const low = w.toLowerCase();
    const hit = UNSAFE.has(low) ? low : UNSAFE.has(plainAr(low)) ? plainAr(low) : null;
    if (hit && !inLesson.has(low) && !inLesson.has(norm(w))) return hit;
  }
  return null;
};

/**
 * The check before a board (or a part of it) is shown. `title` and `labels` are the visible text; `source` is what it was drawn from.
 * Returns why it is rejected, or null when it may be shown.
 *   - unsafe: a word a child's board never shows (unless the lesson itself has it);
 *   - off-lesson title: fewer than half of the title's words come from the lesson or the tutor's words;
 *   - off-lesson labels: fewer than half of all the words do.
 * Numbers, symbols and very short words are not counted (an equation or "x + 9 = 4" passes).
 */
export function boardGuard(shown: { title?: string; labels: string[] }, source: BoardSource): string | null {
  const title = shown.title ?? '';
  const all = [title, ...shown.labels].join('\n');
  const bad = unsafeWord(all, source.lesson);
  if (bad) return `unsafe word: ${bad}`;
  const known = new Set(contentWords([source.lesson, source.background, source.tutor].join('\n')).map(key));
  const share = (text: string): { n: number; hit: number } => {
    const ws = contentWords(text);
    return { n: ws.length, hit: ws.filter((w) => known.has(key(w))).length };
  };
  const t = share(title);
  if (t.n && t.hit / t.n < 0.5) return 'title not from the lesson or the tutor';
  const a = share(all);
  if (a.n >= 2 && a.hit / a.n < 0.5) return 'labels not from the lesson or the tutor';
  return null;
}

/** Whether a new board may start on this turn at all (the student's side of the decision). */
export function mayStartBoard(params: { kind: string; student?: string | null }): boolean {
  // The tutor's own turns (greeting, nudge) have no student words to go wrong; a student turn must be clear.
  return params.kind !== 'turn' || studentTurnClear(params.student);
}
