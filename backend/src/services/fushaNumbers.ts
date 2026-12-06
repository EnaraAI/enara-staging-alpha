// fushaTashkeel, numbers (owner, 6 Dec 2026): the voice mumbles digits and maths symbols inside diacritised fusha ("كُلَّ 365
// يَوْمًا", "س + 3 = 7"). On a fusha turn, the text the VOICE gets (never the text on screen) has its digits and + − × ÷ = % read
// out as fully vowelled fusha words. Numbers are read in the nominative (the plain reading), and in the case the maths needs right
// after an operator: genitive after زَائِدُ / نَاقِصُ / فِي / عَلَى / سَالِبُ, accusative after يُسَاوِي. Agreement with a counted
// noun is not attempted (the plain reading is correct on its own). Runs after stripMarkdownForSpeech, which has already turned ×
// and ÷ into "ضرب" / "على" (those are read here too when they stand between two numbers).

type Case = 'nom' | 'acc' | 'gen';

const ONES = ['صِفْرٌ', 'وَاحِدٌ', 'اثْنَانِ', 'ثَلَاثَةٌ', 'أَرْبَعَةٌ', 'خَمْسَةٌ', 'سِتَّةٌ', 'سَبْعَةٌ', 'ثَمَانِيَةٌ', 'تِسْعَةٌ', 'عَشَرَةٌ'];
const TEENS = ['', 'أَحَدَ عَشَرَ', 'اثْنَا عَشَرَ', 'ثَلَاثَةَ عَشَرَ', 'أَرْبَعَةَ عَشَرَ', 'خَمْسَةَ عَشَرَ', 'سِتَّةَ عَشَرَ', 'سَبْعَةَ عَشَرَ', 'ثَمَانِيَةَ عَشَرَ', 'تِسْعَةَ عَشَرَ'];
const TENS = ['', '', 'عِشْرُونَ', 'ثَلَاثُونَ', 'أَرْبَعُونَ', 'خَمْسُونَ', 'سِتُّونَ', 'سَبْعُونَ', 'ثَمَانُونَ', 'تِسْعُونَ'];
const HUNDRED_STEM = ['', '', '', 'ثَلَاث', 'أَرْبَع', 'خَمْس', 'سِتّ', 'سَبْع', '', 'تِسْع'];
const CASE_VOWEL: Record<Case, string> = { nom: 'ُ', acc: 'َ', gen: 'ِ' };

/** A word with tanwin, a dual (-انِ) or a sound plural (-ُونَ) put in the case. */
function inCase(word: string, c: Case): string {
  if (c === 'nom') return word;
  if (word.endsWith('ٌ')) return c === 'gen' ? `${word.slice(0, -1)}ٍ` : word.endsWith('ةٌ') ? `${word.slice(0, -1)}ً` : `${word.slice(0, -1)}ًا`;
  // Dual -َانِ -> -َيْنِ; sound plural -ُونَ -> -ِينَ (the damma may sit on a shadda: سِتُّونَ).
  if (word.endsWith('انِ')) return `${word.slice(0, -3)}يْنِ`;
  if (word.endsWith('ونَ')) return `${word.slice(0, -3).replace(/\u064F(?=\u0651?$)/, '\u0650')}ينَ`;
  return word;
}
/** The construct form (the noun that follows is in the genitive): the tanwin becomes the plain case vowel. */
const construct = (word: string, c: Case) => (word.endsWith('ٌ') ? `${word.slice(0, -1)}${CASE_VOWEL[c]}` : word);

function under100(n: number, c: Case): string {
  if (n <= 10) return inCase(ONES[n], c);
  if (n < 20) return n === 12 && c !== 'nom' ? 'اثْنَيْ عَشَرَ' : TEENS[n - 10];
  const t = Math.floor(n / 10), u = n % 10;
  return u ? `${inCase(ONES[u], c)} وَ${inCase(TENS[t], c)}` : inCase(TENS[t], c);
}

function hundreds(h: number, c: Case, asConstruct = false): string {
  if (h === 1) return asConstruct ? construct('مِئَةٌ', c) : inCase('مِئَةٌ', c);
  if (h === 2) return asConstruct ? (c === 'nom' ? 'مِئَتَا' : 'مِئَتَيْ') : inCase('مِئَتَانِ', c);
  const ending = asConstruct ? 'ِ' : 'ٍ';
  return h === 8 ? `ثَمَانِمِئَة${ending}` : `${HUNDRED_STEM[h]}${CASE_VOWEL[c]}مِئَة${ending}`;
}

function under1000(n: number, c: Case): string {
  const h = Math.floor(n / 100), r = n % 100;
  if (!h) return under100(r, c);
  return r ? `${hundreds(h, c)} وَ${under100(r, c)}` : hundreds(h, c);
}

/** n (1..999) thousands or millions: أَلْفٌ / أَلْفَانِ / ثَلَاثَةُ آلَافٍ / أَحَدَ عَشَرَ أَلْفًا / مِئَةُ أَلْفٍ. */
function scaled(n: number, c: Case, one: string, two: string, few: string, many: string, gen: string): string {
  if (n === 1) return inCase(one, c);
  if (n === 2) return inCase(two, c);
  if (n <= 10) return `${construct(ONES[n], c)} ${few}`;
  const h = Math.floor(n / 100), r = n % 100;
  if (h && !r) return `${hundreds(h, c, true)} ${gen}`;
  if (h) return `${hundreds(h, c)} وَ${scaled(r, c, one, two, few, many, gen)}`;
  return `${under100(r, c)} ${many}`;
}

/** A whole number (0 .. 999 999 999) as fully vowelled fusha words; bigger numbers are read digit by digit. */
export function numberWords(n: number, c: Case = 'nom'): string {
  if (!Number.isInteger(n) || n < 0) return String(n);
  if (n === 0) return inCase(ONES[0], c);
  if (n > 999_999_999) return [...String(n)].map((d) => ONES[+d]).join(' ');
  const m = Math.floor(n / 1_000_000), k = Math.floor((n % 1_000_000) / 1000), r = n % 1000;
  const parts = [
    m ? scaled(m, c, 'مِلْيُونٌ', 'مِلْيُونَانِ', 'مَلَايِينَ', 'مِلْيُونًا', 'مِلْيُونٍ') : '',
    k ? scaled(k, c, 'أَلْفٌ', 'أَلْفَانِ', 'آلَافٍ', 'أَلْفًا', 'أَلْفٍ') : '',
    r ? under1000(r, c) : '',
  ].filter(Boolean);
  return parts.join(' وَ');
}

/** "3.5" / "0.25" / "3.05": the whole part, فَاصِلَةٌ, then the decimals (as a number, or digit by digit after a leading zero). */
function decimalWords(intPart: string, frac: string, c: Case): string {
  const whole = numberWords(Number(intPart), c);
  const after = frac.startsWith('0') ? [...frac].map((d) => ONES[+d]).join(' ') : numberWords(Number(frac));
  return `${whole} فَاصِلَةٌ ${after}`;
}

const OPS: Record<string, { word: string; next: Case }> = {
  '+': { word: 'زَائِدُ', next: 'gen' },
  '−': { word: 'نَاقِصُ', next: 'gen' },
  '×': { word: 'فِي', next: 'gen' },
  '÷': { word: 'عَلَى', next: 'gen' },
  '=': { word: 'يُسَاوِي', next: 'acc' },
};
// A number right after one of these words is read in the genitive ("كُلَّ ثَلَاثِمِئَةٍ", "فِي عَشَرَةِ أَيَّامٍ"): prepositions and
// nouns that take the next word in construct. Compared without tashkeel.
const GEN_BEFORE = new Set(['في', 'من', 'إلى', 'الى', 'على', 'عن', 'حتى', 'منذ', 'مع', 'عند', 'لدى', 'بين', 'خلال', 'كل', 'بعد', 'قبل', 'نحو', 'حوالي', 'حوالى', 'أي', 'بعض', 'مدة', 'لمدة']);
const lastRaw = (before: string) => before.match(/([\u0621-\u064A\u064B-\u0652\u0670]+)\s*$/)?.[1] ?? '';
const lastWord = (before: string) => lastRaw(before).replace(/[\u064B-\u0652\u0670]/g, '');
// After إِنَّ / أَنَّ and their sisters the number is the particle's noun: accusative.
const ACC_BEFORE = new Set(['أن', 'إن', 'أنّ', 'إنّ', 'لكن', 'لكنّ', 'كأن', 'كأنّ', 'ليت', 'لعل', 'لعلّ']);
/** A definite noun right before the number ("الْعَدَدِ 49", "لِلْعَدَدِ 7"): the number stands in apposition and takes its case, read from
 *  the noun's last vowel (kasra genitive, fatha accusative, damma nominative); null when it is not a definite noun or has no ending. */
function caseOfDefinite(raw: string): Case | null {
  const bare = raw.replace(/[\u064B-\u0652\u0670]/g, '');
  if (!/^(?:[وفبك]?ال|[وف]?لل)/.test(bare)) return null;
  const end = raw.match(/([\u064B-\u0650])[\u0651\u0652]*$/)?.[1];
  if (!end) return null;
  return end === '\u0650' || end === '\u064D' ? 'gen' : end === '\u064E' || end === '\u064B' ? 'acc' : 'nom';
}
const NEG = '⊖'; // marks a unary minus between the passes below
const TOKEN = new RegExp(`(${NEG})?(\\d{1,3}(?:[,٬]\\d{3})+|\\d+)(?:[.٫](\\d+))?(\\s?[%٪])?|[+×÷=−]`, 'g');

/** The sentence as the voice should read it on a fusha turn: digits and maths symbols as fusha words. */
export function speakFushaNumbers(text: string): string {
  if (!/[0-9٠-٩۰-۹]|[+×÷=−%٪]/.test(text)) return text;
  let s = text.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0));
  // stripMarkdownForSpeech wrote × and ÷ as "ضرب" / "على": between two numbers they are operators again.
  s = s.replace(/(\d)\s*ضرب\s*(?=\d)/g, '$1 × ').replace(/(\d)\s*على\s*(?=\d)/g, '$1 ÷ ');
  // A minus between two terms ("7 - 3", "7-3", "س - 3") is subtraction; one right before a number with no term before it is negative.
  s = s.replace(/(\d)[-−](?=\d)/g, '$1 − ').replace(/([\p{L}\p{N})])\s+[-−]\s+(?=[\p{L}\p{N}(])/gu, '$1 − ');
  s = s.replace(/(^|[\s(=+×÷])[-−](?=\d)/g, `$1${NEG}`);
  let nextCase: Case = 'nom';
  let caseFrom = -1; // where the operator ended: its case goes to a number right after it (spaces between)
  const out = s.replace(TOKEN, (m: string, neg: string | undefined, int: string | undefined, frac: string | undefined, pct: string | undefined, at: number) => {
    if (!int) {
      const op = OPS[m];
      nextCase = op.next; caseFrom = at + m.length;
      return ` ${op.word} `;
    }
    const before = s.slice(0, at);
    const prev = lastWord(before);
    const c: Case = neg ? 'gen' : caseFrom >= 0 && /^\s*$/.test(s.slice(caseFrom, at)) ? nextCase
      : GEN_BEFORE.has(prev) ? 'gen' : ACC_BEFORE.has(prev) ? 'acc' : caseOfDefinite(lastRaw(before)) ?? 'nom';
    caseFrom = -1;
    const digits = int.replace(/[,٬]/g, '');
    const words = frac ? decimalWords(digits, frac, c) : numberWords(Number(digits), c);
    return ` ${neg ? 'سَالِبُ ' : ''}${words}${pct ? ' فِي الْمِئَةِ' : ''} `;
  });
  return out.replace(/[ \t]{2,}/g, ' ').replace(/ +([,.;:!?؟،])/g, '$1').trim();
}
