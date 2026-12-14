// Anti-cheating step 6: a different order for each student (docs/lms/EXAM_SHUFFLE.md).
//
// Questions and their choices are shown in an order fixed by the attempt: the same attempt always gets the same order
// (reload, resume, another device), two attempts almost never the same. Nothing about grading changes: answers are kept by
// question id, a choice answer is the choice's own text (or, for engine items, the option id), never a position.
//
// What is never moved:
//   - true / false choices, and any choice list that names other choices ("all of the above", "both A and B", "كل ما سبق",
//     "أ و ب" …): the list is kept as written, or, for "all / none of the above" alone, those stay last;
//   - questions on one reading passage (the same passage image): they stay together and in their order, as one block;
//   - conversation and speaking exams: their turns follow the questions as written.
import { createHash } from 'crypto';

/** Switch LMS_EXAM_SHUFFLE_ENABLED: off = no new attempt is shuffled (attempts already shuffled keep their order). */
export function shuffleOn(source: NodeJS.ProcessEnv = process.env): boolean {
  return String(source.LMS_EXAM_SHUFFLE_ENABLED ?? '').trim().toLowerCase() === 'true';
}

const key = (seed: string, i: number) => createHash('sha256').update(`${seed}:${i}`).digest('hex');

/** A fixed permutation of 0..n-1 for the seed (sha256-ranked, like questionBridge's shuffled()). */
export function permutation(n: number, seed: string): number[] {
  const ks = Array.from({ length: n }, (_, i) => ({ i, k: key(seed, i) }));
  ks.sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : a.i - b.i));
  return ks.map((x) => x.i);
}

// A choice that only makes sense in its place: it points at the other choices.
const LAST_ONLY = [
  /^\s*(all|none|neither)\s+(of\s+)?(the\s+)?(above|these|previous)\b/i,
  /^\s*(كل|جميع|كلّ)\s+(ما\s+)?(سبق|ذكر|الإجابات\s+السابقة|ما\s+ذكر)/,
  /^\s*(لا\s+شيء|ولا\s+واحد(ة)?|ليس\s+أي(ًا)?|لا\s+أحد)\s+(مما|من\s+ما|من)\s+(سبق|ذكر)/,
  /^\s*(لا\s+شيء|ولا\s+واحد(ة)?)\s+(مما\s+)?(سبق|ذكر|مما\s+ذكر)/,
];
// A choice that names other choices by letter or number, or "both / the two": the list keeps its order.
const NAMES_OTHERS = [
  /\b(both|either)\b/i,
  /\b[A-Ea-e]\s*(,|and|&|or)\s*[A-Ea-e]\b/,
  /\b(\(?[1-5]\)?)\s*(,|and|&|or)\s*(\(?[1-5]\)?)(?!\S)/,
  /\b(options?|choices?|answers?)\s+[A-Ea-e1-5]\b/i,
  // Arabic has no \b in JavaScript: a letter choice is a lone أ / ب / ج / د, e.g. "أ و ب", "(أ) و(ب)", "ب، ج".
  /(^|[\s(])[أبجد]\)?\s*(و|،|,|أو)\s*\(?[أبجد](?=$|[\s.،,؟)])/,
  /(^|\s)(كلاهما|كلتاهما|كلا\s+ال|الإجابت(ان|ين)|الخيار(ان|ين)|الاختيار(ان|ين))/,
  /\b(above|below)\b/i,
  /(أعلاه|السابق(ة|ين|تين)?|التالي(ة)?)\s*$/,
];

const textOf = (o: unknown) => (typeof o === 'string' ? o : o && typeof o === 'object' && typeof (o as { text?: unknown }).text === 'string' ? (o as { text: string }).text : String(o ?? ''));

/** Choices in the attempt's order, or the same array when they must stay as written. */
export function shuffleChoices<T>(options: T[], seed: string): T[] {
  if (!Array.isArray(options) || options.length < 3) return options; // two choices: nothing worth moving (and true / false)
  const texts = options.map(textOf);
  const last = texts.map((t) => LAST_ONLY.some((r) => r.test(t)));
  const named = texts.map((t, i) => !last[i] && NAMES_OTHERS.some((r) => r.test(t)));
  if (named.some(Boolean)) return options;
  // "All / none of the above" may only sit at the end as written; anywhere else the list stays as it is.
  const firstLast = last.indexOf(true);
  if (firstLast >= 0 && last.slice(firstLast).some((x) => !x)) return options;
  const free = options.filter((_, i) => !last[i]);
  if (free.length < 2) return options;
  const p = permutation(free.length, seed);
  return [...p.map((i) => free[i]), ...options.filter((_, i) => last[i])];
}

type Q = { id: string; type: string; text?: string; options?: unknown; engine?: { type?: string; options?: unknown } | null; passageImage?: { url?: string } | null };

/** Blocks of question positions: each question alone, except questions on the same passage, which form one block. */
function blocks(questions: Q[]): number[][] {
  const out: number[][] = [];
  const byPassage = new Map<string, number[]>();
  questions.forEach((q, i) => {
    const p = q.passageImage?.url?.trim();
    if (!p) { out.push([i]); return; }
    const b = byPassage.get(p);
    if (b) b.push(i);
    else { const nb = [i]; byPassage.set(p, nb); out.push(nb); }
  });
  return out;
}

/** The choices of one question in the attempt's order (a copy of the question when they move). */
export function withShuffledChoices<T extends Q>(q: T, seed: string): T {
  const s = `${seed}:${q.id}:choices`;
  if (q.type === 'multiple-choice' && Array.isArray(q.options)) {
    const options = shuffleChoices(q.options as unknown[], s);
    return options === q.options ? q : { ...q, options };
  }
  if (q.type === 'engine' && q.engine?.type === 'mcq' && Array.isArray(q.engine.options)) {
    const options = shuffleChoices(q.engine.options as unknown[], s);
    return options === q.engine.options ? q : { ...q, engine: { ...q.engine, options } };
  }
  return q; // true / false, written answers, and engine items that order their own options (ordering, matching)
}

// A question that points at another by its place ("in question 3", "the previous question", "السؤال السابق"):
// the questions of that test keep their order (choices still move).
const POINTS_AT_QUESTION = [
  /\b(question|q\.?)\s*#?\d+\b/i,
  /\b(previous|next|last|above|following)\s+(question|questions|item|items|passage)\b/i,
  /(السؤال|الأسئلة|سؤال)\s*(رقم\s*)?([0-9٠-٩]+|السابق|التالي|الأول|الثاني|الثالث|الرابع|الخامس|أعلاه)/,
];
export function pointsAtOtherQuestions(questions: { text?: string }[]): boolean {
  return questions.some((q) => POINTS_AT_QUESTION.some((r) => r.test(String(q.text ?? ''))));
}

export type ShuffleMode = { questions: boolean; choices: boolean };

/**
 * The questions as this attempt shows them. seed = the attempt id. Pure: the same questions and seed always give the same
 * result. Question ids, texts, points and keys are untouched; only the order of questions and of choices changes.
 */
export function orderForAttempt<T extends Q>(questions: T[], seed: string, mode: ShuffleMode = { questions: true, choices: true }): T[] {
  const withChoices = mode.choices ? questions.map((q) => withShuffledChoices(q, seed)) : questions.slice();
  if (!mode.questions || questions.length < 2 || pointsAtOtherQuestions(questions)) return withChoices;
  const bs = blocks(questions);
  const p = permutation(bs.length, `${seed}:questions`);
  return p.flatMap((b) => bs[b].map((i) => withChoices[i]));
}
