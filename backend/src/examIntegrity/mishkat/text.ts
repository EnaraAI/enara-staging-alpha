// Text helpers for the written-answer detectors (anti-cheating track B, docs/lms/ANTI_CHEAT_ACCURACY.md). Pure, no I/O.
// Arabic normalisation runs before ANY lexical comparison, so spelling variants students use interchangeably never count as a
// difference (or as a match): diacritics and tatweel removed, alef forms (أ إ آ ٱ) -> ا, alef maqsura ى -> ي, taa marbuta ة -> ه,
// hamza seats ؤ -> و and ئ -> ي, Arabic-Indic digits -> 0-9. Latin is lower-cased. Punctuation becomes a space.

const DIACRITICS = /[ؐ-ًؚ-ٰٟۖ-ۭ]/g;
const TATWEEL = /ـ/g;
const ARABIC_DIGITS: Record<string, string> = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9', '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9' };

/** Arabic (and Latin) normalisation for lexical comparison. Keeps letters, digits and single spaces only. */
export function normalizeText(text: string): string {
  return String(text ?? '')
    .normalize('NFC')
    .replace(DIACRITICS, '')
    .replace(TATWEEL, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[٠-٩۰-۹]/g, (d) => ARABIC_DIGITS[d] ?? d)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

// Light Arabic prefix stripping for lexical matching only (و ف ب ك ل + ال): "والطالب", "بالطالب", "الطالب" all match "طالب".
const AR_PREFIX = /^(?:و|ف)?(?:ب|ك|ل)?(?:ال)/;
const AR_LETTER = /[ء-ي]/;
function lightStem(word: string): string {
  if (!AR_LETTER.test(word)) {
    // English: a very light plural/verb ending strip, so "cars"/"car" and "used"/"use" still meet.
    if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
    if (word.length > 4 && word.endsWith('es')) return word.slice(0, -2);
    if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
    if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
    if (word.length > 4 && word.endsWith('ed')) return word.slice(0, -2);
    return word;
  }
  const m = AR_PREFIX.exec(word);
  if (m && word.length - m[0].length >= 3) return word.slice(m[0].length);
  if (/^(?:و|ف)/.test(word) && word.length >= 5) return word.slice(1);
  return word;
}

/** Normalised word tokens (light-stemmed). */
export function words(text: string): string[] {
  const n = normalizeText(text);
  return n ? n.split(' ').map(lightStem) : [];
}

/** Number of words as a reader counts them (no normalisation beyond whitespace). */
export function wordCount(text: string): number {
  return String(text ?? '').trim().split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

/** Word n-gram shingles of a token list. */
export function shingles(tokens: string[], n: number): Set<string> {
  const out = new Set<string>();
  if (tokens.length < n) { if (tokens.length) out.add(tokens.join(' ')); return out; }
  for (let i = 0; i + n <= tokens.length; i++) out.add(tokens.slice(i, i + n).join(' '));
  return out;
}

/** Sentences for the sentence-level comparison: split at . ! ? ؟ ; ؛ and new lines; fragments under 4 words join the one before;
 *  a run-on longer than 40 words is cut into pieces of about 25 words (students often write one long sentence joined by و / and). */
export function sentences(text: string): string[] {
  const parts = String(text ?? '').split(/[.!?؟;؛\n]+/).map((s) => s.trim()).filter((s) => wordCount(s) > 0);
  const merged: string[] = [];
  for (const p of parts) {
    if (merged.length && wordCount(p) < 4) merged[merged.length - 1] = `${merged[merged.length - 1]} ${p}`;
    else merged.push(p);
  }
  if (merged.length > 1 && wordCount(merged[0]) < 4) { merged[1] = `${merged[0]} ${merged[1]}`; merged.shift(); }
  const out: string[] = [];
  for (const s of merged) {
    const w = s.split(/\s+/);
    if (w.length <= 40) { out.push(s); continue; }
    const pieces = Math.round(w.length / 25);
    const size = Math.ceil(w.length / pieces);
    for (let i = 0; i < w.length; i += size) out.push(w.slice(i, i + size).join(' '));
  }
  return out;
}
