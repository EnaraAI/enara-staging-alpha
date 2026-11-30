// Arabic text normalisation for matching names and headers (Saudi pack PR 1, docs/saudi/SAUDI_PACK.md).
// Removes diacritics and tatweel; أ إ آ ٱ -> ا; ة -> ه; ى -> ي; ؤ -> و; ئ -> ي; the definite article "ال" at the start of each word;
// "عبد الله" -> "عبدالله"; Arabic-Indic digits -> 0-9; punctuation and spacing collapsed. Latin letters are lowercased.
const DIACRITICS = /[ؐ-ًؚ-ٰٟۖ-ۭـ]/g;
const ARABIC_DIGITS = /[٠-٩۰-۹]/g;

export function digitsToAscii(s: string): string {
  return s.replace(ARABIC_DIGITS, (d) => String((d.charCodeAt(0) & 0xf) % 10));
}

/** The letters-only form used for comparisons (no diacritics, unified letter shapes, no punctuation). */
export function normaliseArabic(input: unknown): string {
  let s = digitsToAscii(String(input ?? '')).normalize('NFKC').toLowerCase();
  s = s.replace(DIACRITICS, '')
    .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return s;
}

/** A person's name for matching: normalised, then "ال" dropped from each word and "عبد X" joined. */
export function normaliseName(input: unknown): string {
  const words = normaliseArabic(input).split(' ').filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    if (words[i] === 'عبد' && words[i + 1]) { out.push(`عبد${words[i + 1]}`); i += 1; continue; } // "عبد الله" = "عبدالله"
    out.push(words[i].replace(/^ال(?=\S{2,})/, ''));
  }
  return out.join(' ');
}

/** A class / section label for matching ("الأول المتوسط (أ)" ~ "اول متوسط ا"). */
export function normaliseClass(input: unknown): string {
  return normaliseArabic(input).split(' ').filter(Boolean).map((w) => w.replace(/^ال(?=\S{2,})/, '')).filter((w) => !['صف', 'فصل', 'شعبه'].includes(w)).join(' ');
}
