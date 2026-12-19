// Accessibility week 2 (docs/accessibility/WEEK2_NOTES.md): the symbol board's symbols. Built-in emoji (letters for the choices)
// with an English and an Arabic label (no outside symbol library). Tapped symbols build a sentence in the board's language, sent as the student's answer
// or message to the tutor.

export type SymbolGroup = 'core' | 'choices' | 'numbers' | 'words';
export interface SymbolItem { id: string; emoji: string; en: string; ar: string; group: SymbolGroup }

const n = (k: number): SymbolItem => ({ id: `n${k}`, emoji: ['0️⃣', '1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'][k], en: String(k), ar: String(k), group: 'numbers' });

export const SYMBOLS: SymbolItem[] = [
  { id: 'yes', emoji: '✅', en: 'Yes', ar: 'نعم', group: 'core' },
  { id: 'no', emoji: '❌', en: 'No', ar: 'لا', group: 'core' },
  { id: 'dontknow', emoji: '🤷', en: "I don't know", ar: 'لا أعرف', group: 'core' },
  { id: 'repeat', emoji: '🔁', en: 'Repeat, please', ar: 'أعد من فضلك', group: 'core' },
  { id: 'help', emoji: '🙋', en: 'Help me, please', ar: 'ساعدني من فضلك', group: 'core' },
  { id: 'finished', emoji: '🏁', en: "I'm finished", ar: 'انتهيت', group: 'core' },
  { id: 'understand', emoji: '👍', en: 'I understand', ar: 'فهمت', group: 'core' },
  { id: 'notunderstand', emoji: '❓', en: "I don't understand", ar: 'لم أفهم', group: 'core' },
  { id: 'slower', emoji: '🐢', en: 'Slower, please', ar: 'أبطأ من فضلك', group: 'core' },
  { id: 'wait', emoji: '✋', en: 'Wait', ar: 'انتظر', group: 'core' },
  { id: 'a', emoji: 'A', en: 'A', ar: 'أ', group: 'choices' },
  { id: 'b', emoji: 'B', en: 'B', ar: 'ب', group: 'choices' },
  { id: 'c', emoji: 'C', en: 'C', ar: 'ج', group: 'choices' },
  { id: 'd', emoji: 'D', en: 'D', ar: 'د', group: 'choices' },
  { id: 'true', emoji: '✔️', en: 'True', ar: 'صح', group: 'choices' },
  { id: 'false', emoji: '✖️', en: 'False', ar: 'خطأ', group: 'choices' },
  ...Array.from({ length: 11 }, (_, k) => n(k)),
  { id: 'i', emoji: '🧒', en: 'I', ar: 'أنا', group: 'words' },
  { id: 'want', emoji: '👉', en: 'want', ar: 'أريد', group: 'words' },
  { id: 'like', emoji: '❤️', en: 'like', ar: 'أحب', group: 'words' },
  { id: 'more', emoji: '➕', en: 'more', ar: 'المزيد', group: 'words' },
  { id: 'example', emoji: '💡', en: 'an example', ar: 'مثالًا', group: 'words' },
  { id: 'answer', emoji: '📝', en: 'the answer is', ar: 'الإجابة هي', group: 'words' },
  { id: 'break', emoji: '⏸️', en: 'a break', ar: 'استراحة', group: 'words' },
  { id: 'water', emoji: '💧', en: 'water', ar: 'ماء', group: 'words' },
  { id: 'happy', emoji: '😊', en: 'happy', ar: 'سعيد', group: 'words' },
  { id: 'sad', emoji: '😢', en: 'sad', ar: 'حزين', group: 'words' },
  { id: 'tired', emoji: '😴', en: 'tired', ar: 'متعب', group: 'words' },
];
export const GROUPS: { id: SymbolGroup; en: string; ar: string }[] = [
  { id: 'core', en: 'Talk', ar: 'تواصل' },
  { id: 'choices', en: 'Choices', ar: 'خيارات' },
  { id: 'numbers', en: 'Numbers', ar: 'أرقام' },
  { id: 'words', en: 'Words', ar: 'كلمات' },
];
const byId = new Map(SYMBOLS.map((s) => [s.id, s]));
export const symbolById = (id: string): SymbolItem | undefined => byId.get(id);

/** The sentence the tapped symbols make, in the board's language. Two or more numbers in a row join into one number (1, 2 → 12). */
export function buildSentence(ids: string[], lang: 'ar' | 'en'): string {
  const parts: string[] = [];
  let prevNumber = false;
  for (const id of ids) {
    const s = byId.get(id);
    if (!s) continue;
    const isNumber = s.group === 'numbers' && s.id !== 'n10';
    if (isNumber && prevNumber) parts[parts.length - 1] += s.en;
    else parts.push(lang === 'ar' ? s.ar : s.en);
    prevNumber = isNumber;
  }
  const out = parts.join(' ').replace(/\s+/g, ' ').trim();
  return lang === 'en' && out ? out[0].toUpperCase() + out.slice(1) : out;
}
