// fushaTashkeel (owner, 6 Dec 2026): when the tutor speaks formal Arabic (fusha), the text sent to the voice is FULLY diacritised
// (tashkeel), so the voice never guesses a vowel. The model writes the tashkeel (the prompt asks for it); this file has the code
// around it, one place for all of it:
//   - displayArabic: what the learner READS (captions, the call's chat text, the stored reply): the tashkeel removed, except in
//     kids mode, where the vowels help a young reader;
//   - tashkeelCoverage / lowTashkeel: the cheap guard on what the voice gets: a fusha sentence with too few marks is logged (and
//     still spoken; no diacritiser runs on our side yet).
// English and Egyptian lines are never touched: nothing here runs unless the turn is a fusha turn.

/** The Arabic diacritics: tanwin, the short vowels, shadda, sukun, and the dagger alif. */
export const TASHKEEL = /[ً-ْٰ]/g;
const ARABIC_LETTER = /[ء-يٱ]/;
const MARK = /[ً-ْٰ]/;
// Letters that take no mark of their own in normal fully vowelled text: alif (and its madda and wasla forms) and alif maqsura.
const NO_OWN_MARK = new Set(['ا', 'آ', 'ٱ', 'ى']);
const DAMMA = 'ُ';
const KASRA = 'ِ';
const FATHA = 'َ';

/** The text without tashkeel (tatweel and every letter kept). */
export const stripTashkeel = (text: string): string => text.replace(TASHKEEL, '');

/** What the learner reads: without tashkeel, except in kids mode (the vowels help a young reader). */
export const displayArabic = (text: string, opts: { kids?: boolean } = {}): string => (opts.kids ? text : stripTashkeel(text));

/**
 * The share of the letters that need a mark which have one (0..1), and how many such letters there are. A letter "needs a mark"
 * unless it is an alif or alif maqsura, a long vowel (و after a damma, ي after a kasra, with no mark of its own), or the lam of
 * "al-" before a sun letter (the shadda goes on the next letter). Approximate by design: it only has to tell a fully vowelled
 * sentence from one with a few marks.
 */
export function tashkeelCoverage(text: string): { coverage: number; letters: number } {
  const chars = [...text];
  let need = 0;
  let marked = 0;
  let prevMark = '';
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (!ARABIC_LETTER.test(c)) { if (!MARK.test(c)) prevMark = ''; continue; }
    let marks = '';
    for (let j = i + 1; j < chars.length && MARK.test(chars[j]); j++) marks += chars[j];
    const longVowel = !marks && ((c === 'و' && prevMark.includes(DAMMA)) || (c === 'ي' && prevMark.includes(KASRA)) || (c === 'ا' && prevMark.includes(FATHA)));
    const sunLam = c === 'ل' && !marks && chars[i - 1] === 'ا' && i + 1 < chars.length && ARABIC_LETTER.test(chars[i + 1]) && (chars[i + 2] ?? '').includes('ّ');
    if (!NO_OWN_MARK.has(c) && !longVowel && !sunLam) {
      need++;
      if (marks) marked++;
    }
    prevMark = marks;
  }
  return { coverage: need ? marked / need : 1, letters: need };
}

/** The guard's threshold: under half of the letters that need a mark have one. */
export const LOW_TASHKEEL = 0.5;

/** A sentence the voice would read with too few vowels (fusha turns only; at least 4 letters that need a mark). */
export function lowTashkeel(sentence: string): { low: boolean; coverage: number; letters: number } {
  const c = tashkeelCoverage(sentence);
  return { low: c.letters >= 4 && c.coverage < LOW_TASHKEEL, ...c };
}

/** The prompt line for a fusha reply that is read aloud. */
export const TASHKEEL_LINE =
  '(Write every Arabic word with FULL tashkeel: every letter with its haraka, shadda, sukun and tanwin, including the case ending at the end of each word, because your words are read aloud by a voice that mispronounces Arabic without tashkeel. Keep the tags such as [g:...] and [b:...] exactly as they are. Numbers stay as digits.)';
