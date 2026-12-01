import { normaliseArabic } from '../import/normalize';
import { OFFICIAL_SAMPLE_TEXTS, type NafsGrade } from './framework';

// Free quality checks for NAFS-style practice items (Saudi pack PR 12). No model, no paid judge: rules only. Problems block
// approval; warnings are shown to the teacher, who approves or edits every item before a learner sees it.
//   1. one correct answer: exactly four options (NAFS is multiple choice with أ-د only), one answer index, distinct options
//   2. distractors: none equal to the answer once normalised; no «كل ما سبق» / «لا شيء مما سبق»; the answer not much longer than the
//      others; the answer's words not given away in the stem
//   3. readability and length: stem / passage / option lengths for the grade; sentence length
//   4. Arabic normalisation: the text is cleaned (spaces, tatweel, stray characters) and must be mostly Arabic letters
//   5. similarity: not close to the official sample items (NAFS guides) nor to another item of the school's bank
export interface DraftItem { stem: string; passage?: string; options: string[]; answerIndex: number }
export interface CheckResult { ok: boolean; problems: string[]; warnings: string[]; similarity: { official: number; bank: number } }

const LIMITS: Record<NafsGrade, { stemWords: number; passageWords: number; optionWords: number; sentenceWords: number }> = {
  3: { stemWords: 30, passageWords: 120, optionWords: 8, sentenceWords: 18 },
  6: { stemWords: 45, passageWords: 220, optionWords: 12, sentenceWords: 25 },
  9: { stemWords: 60, passageWords: 320, optionWords: 16, sentenceWords: 30 },
};
const ALL_OR_NONE = /(كل|جميع)\s+(ما\s+)?(سبق|السابق)|لا\s+شيء\s+مما\s+سبق|ليس\s+مما\s+سبق|(لا|ولا)\s+واحد(ة)?\s+مما\s+سبق|all of the above|none of the above/i;

/** Cleans an item's text: unifies spaces, drops tatweel and control characters, keeps the letters as written. */
export function cleanText(s: unknown, max = 2000): string {
  return String(s ?? '').replace(/ـ/g, '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f<>]/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
}
const words = (s: string) => normaliseArabic(s).split(' ').filter(Boolean);
const arabicShare = (s: string) => { const letters = s.match(/\p{L}/gu) ?? []; return letters.length ? letters.filter((c) => /[؀-ۿ]/.test(c)).length / letters.length : 1; };

/** Similarity of two texts: Jaccard of their normalised word sets (0-1). */
export function similarity(a: string, b: string): number {
  const x = new Set(words(a).map((w) => w.replace(/^ال(?=\S{2,})/, ''))); const y = new Set(words(b).map((w) => w.replace(/^ال(?=\S{2,})/, '')));
  if (!x.size || !y.size) return 0;
  let inter = 0; for (const w of x) if (y.has(w)) inter += 1;
  return inter / (x.size + y.size - inter);
}
const itemText = (i: DraftItem) => [i.passage ?? '', i.stem, ...i.options].join(' ');

export function checkItem(item: DraftItem, grade: NafsGrade, bank: string[] = []): CheckResult {
  const problems: string[] = []; const warnings: string[] = [];
  const L = LIMITS[grade];
  // 1. one correct answer
  if (item.options.length !== 4) problems.push('يجب أن يكون للسؤال أربعة بدائل بالضبط (نمط نافس: اختيار من متعدد فقط)');
  if (!Number.isInteger(item.answerIndex) || item.answerIndex < 0 || item.answerIndex >= item.options.length) problems.push('حدّد إجابة صحيحة واحدة');
  const norm = item.options.map((o) => normaliseArabic(o));
  if (norm.some((o) => !o)) problems.push('أحد البدائل فارغ');
  if (new Set(norm).size !== norm.length) problems.push('بدائل مكررة: يجب أن تكون الإجابة الصحيحة واحدة');
  // 2. distractors
  if (item.options.some((o) => ALL_OR_NONE.test(o))) problems.push('لا تُستخدم بدائل مثل «كل ما سبق» أو «لا شيء مما سبق»');
  const answer = item.options[item.answerIndex] ?? '';
  const others = item.options.filter((_, i) => i !== item.answerIndex);
  const meanOther = others.reduce((n, o) => n + o.length, 0) / Math.max(1, others.length);
  if (answer && meanOther > 0 && answer.length > meanOther * 1.8 && answer.length - meanOther > 12) warnings.push('الإجابة الصحيحة أطول بكثير من البدائل الأخرى؛ قد تدل عليها');
  const stemWords = new Set(words(item.stem));
  const answerWords = words(answer).filter((w) => w.length > 3);
  if (answerWords.length >= 2 && answerWords.every((w) => stemWords.has(w))) warnings.push('كلمات الإجابة الصحيحة واردة في نص السؤال؛ قد تدل عليها');
  if (others.some((o) => similarity(o, answer) >= 0.8 && normaliseArabic(o) !== normaliseArabic(answer))) warnings.push('أحد البدائل قريب جداً من الإجابة الصحيحة؛ تأكد أنه خاطئ بوضوح');
  // 3. readability and length
  const sw = words(item.stem).length;
  if (sw < 3) problems.push('نص السؤال قصير جداً');
  if (sw > L.stemWords) warnings.push(`نص السؤال طويل لهذا الصف (${sw} كلمة؛ المقترح حتى ${L.stemWords})`);
  if (item.passage) { const pw = words(item.passage).length; if (pw > L.passageWords) warnings.push(`النص المقروء طويل لهذا الصف (${pw} كلمة؛ المقترح حتى ${L.passageWords})`); }
  if (item.options.some((o) => words(o).length > L.optionWords)) warnings.push(`أحد البدائل طويل (المقترح حتى ${L.optionWords} كلمات)`);
  const longest = Math.max(0, ...[item.passage ?? '', item.stem].join('. ').split(/[.؟?!؛\n]+/).map((x) => words(x).length));
  if (longest > L.sentenceWords) warnings.push(`جملة طويلة (${longest} كلمة)؛ قسّمها لتسهل قراءتها`);
  // 4. Arabic
  if (arabicShare(itemText(item)) < 0.7) problems.push('النص ليس بالعربية في معظمه');
  // 5. similarity
  const official = Math.max(0, ...OFFICIAL_SAMPLE_TEXTS.map((t) => similarity(itemText(item), t)));
  if (official >= 0.5) problems.push('السؤال قريب جداً من سؤال نموذجي رسمي من أدلة نافس؛ اكتب سؤالاً مختلفاً');
  const own = Math.max(0, ...bank.map((t) => similarity(item.stem, t)));
  if (own >= 0.85) warnings.push('السؤال يشبه سؤالاً آخر في بنك المدرسة');
  return { ok: !problems.length, problems, warnings, similarity: { official: Math.round(official * 100) / 100, bank: Math.round(own * 100) / 100 } };
}
