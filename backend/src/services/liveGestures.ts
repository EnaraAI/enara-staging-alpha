// Live avatar body gestures (owner go, 5 Dec 2026; PLAN_AVATAR_LIVE_HALF_BODY.md, "where the gesture comes from"). Switch:
// ENARA_ENGINE_V2 avatarGestures (named-only, default off).
//
// The tutor model (Gemma 4 31B, DeepSeek fallback) writes a tag such as [g:explain] before each spoken sentence. Code then:
//   1. removes every tag from the stream before anything is shown, stored, spoken or sent to speech (GestureTagFilter; a tag
//      split across chunks is held back until it is complete, a broken one is removed too);
//   2. decides the final gesture of each sentence (planGesture), with the rules of the offline planner
//      (avatar-hybrid/hyb/gestures.py on claude/avatar-avtr-body), the first that matches wins, else the model's tag:
//        ask        the sentence ends with ? or ؟
//        count      an enumeration (أولاً / ثانياً, first / second, step 1, 1-2-3 ...)
//        point      a reference to the board or what is shown (السبورة, المعادلة, look at ...)
//        praise     praise words (أحسنت, ممتاز, well done ...), not next to "try again" / "wrong"
//      then
//        point needs board  "point" stays only if the sentence or the student's turn before it refers to the board, a
//                           picture, a figure or an equation; otherwise explain
//        no repeat          count or point right after the same gesture -> explain
//        short              a very short sentence -> explain (estimated from its text: the audio length is not known yet)
//        invalid            no tag, or one outside the 8 -> explain
//   3. sends the final label with each sentence as `gesture` ({"say", "gesture"} lines), and liveAvatarSpeakBody() builds the
//      live avatar gateway's POST /api/speak body with it: {room, clip: "avx:<expr>", gesture, secs?}.
import { engineV2 } from './engineV2';
import { stripTashkeel } from './tashkeel';

export const GESTURES = ['listen', 'explain', 'emphasis', 'count', 'point', 'ask', 'praise', 'encourage'] as const;
export type Gesture = (typeof GESTURES)[number];
export const isGesture = (g: unknown): g is Gesture => typeof g === 'string' && (GESTURES as readonly string[]).includes(g);

export const avatarGesturesOn = (): boolean => engineV2('avatarGestures');

const MEANING: Record<Gesture, string> = {
  listen: 'silent / listening: the student is talking, or you invite the student to speak',
  explain: 'calm explanation, the normal case',
  emphasis: 'an important rule, a warning, a key point to remember',
  count: 'an enumeration: first / second / third, steps 1-2-3',
  point: 'refers to something on the board or panel: an equation, a picture, a diagram, "look here"',
  ask: 'asks the student a question',
  praise: "the student's answer was right: praise",
  encourage: 'the answer was wrong or the student hesitates: encourage, "try again", "no problem"',
};

/** The AVTR-1 expression preset per gesture (gestures.py PRESET): the live avatar's clip is "avx:<expr>". */
export const GESTURE_EXPRESSION: Record<Gesture, string> = {
  listen: 'empathy', explain: 'focus', emphasis: 'focus', count: 'focus', point: 'focus', ask: 'curious', praise: 'praise', encourage: 'enc',
};

/**
 * The live avatar gateway's POST /api/speak body (F, final shape, 5 Dec 2026):
 *   {"room": "av-...", "clip": "avx" | "avx:<expr>", "gesture": "<one of the 8>", "secs"?: 1-8}
 * With avatarGestures on, `gesture` is always sent (a missing or unknown one is sent as explain, which is also what the gateway
 * assumes) and the clip's expression is the gesture's preset unless one is given. With the switch off the body is today's:
 * no gesture. The gateway ignores gesture unless the room was started as a body room (AV_BODY is off everywhere).
 */
export interface SpeakBody { room: string; clip: string; gesture?: Gesture; secs?: number }
const ROOM = /^av-[A-Za-z0-9_-]{1,80}$/;
const EXPR = /^[a-z]{2,20}$/;
export function liveAvatarSpeakBody(input: { room: string; gesture?: string | null; expr?: string | null; secs?: number }, on = avatarGesturesOn()): SpeakBody {
  if (!ROOM.test(input.room)) throw new RangeError('room must look like av-...');
  if (input.expr != null && !EXPR.test(input.expr)) throw new RangeError('expr must be a short lower-case word');
  if (input.secs !== undefined && !(Number.isFinite(input.secs) && input.secs >= 1 && input.secs <= 8)) throw new RangeError('secs must be 1-8');
  const gesture: Gesture = isGesture(input.gesture) ? input.gesture : 'explain';
  const expr = input.expr ?? (on ? GESTURE_EXPRESSION[gesture] : null);
  return {
    room: input.room,
    clip: expr ? `avx:${expr}` : 'avx',
    ...(on ? { gesture } : {}),
    ...(input.secs !== undefined ? { secs: input.secs } : {}),
  };
}

/** The tutor's instruction (voice replies, switch on). Worded after gestures.py GESTURE_INSTRUCTION, for tags in the reply itself. */
export const GESTURE_PROMPT =
  'Body gestures: your spoken reply is acted out by a teacher avatar whose hands move. Start EVERY spoken sentence with ' +
  'exactly one gesture tag in square brackets, [g:NAME], where NAME is one of these 8 and nothing else:\n' +
  GESTURES.map((g) => `- ${g}: ${MEANING[g]}`).join('\n') +
  '\nPick by what the sentence does for the student. Example: "[g:explain] Plants make their food from sunlight. [g:ask] What ' +
  'else do they need?" The tags are removed before the student sees or hears anything: never mention them, never translate ' +
  'NAME, put nothing else in square brackets, and keep any hidden line or marker exactly as you were told (a tag goes only ' +
  'before a spoken sentence).';

// ---------------------------------------------------------------------------------------------------------------------
// 1. The stream filter.

const MAX_TAG = 40; // longest text held back while a tag may still be completing
// What may follow "[g:" inside a tag: spaces and the name's letters (a broken tag ends at anything else).
const NAME = /^\s*([\p{L}\p{M}_-]{0,20})\s*(\])?/u;
// One tag letter's patterns: where a tag starts ("[g:"), the start of one at the very end of the buffer ("[", "[ g", "[g"), and an
// unfinished "[g" (smartScreen's board tags use the same filter with the letter b: [b:next]).
const tagPatterns = (letter: string) => {
  const l = `[${letter.toLowerCase()}${letter.toUpperCase()}]`;
  return { open: new RegExp(`\\[\\s*${l}\\s*:`), prefix: new RegExp(`\\[\\s*(?:${l}\\s*)?$`), bare: new RegExp(`^\\[\\s*${l}\\s*$`) };
};

export interface GestureTag<L extends string = Gesture> { at: number; label: L | null }

/**
 * Removes [g:NAME] tags from streamed text. push() returns the text that is safe to pass on now; end() returns what was
 * held back (minus any tag). `clean` is everything passed on so far; `tags` records where each tag stood in it.
 */
export class GestureTagFilter<L extends string = Gesture> {
  private held = '';
  clean = '';
  readonly tags: GestureTag<L>[] = [];
  private readonly re: ReturnType<typeof tagPatterns>;

  constructor(letter = 'g', private readonly valid: (name: string) => boolean = isGesture) {
    this.re = tagPatterns(letter);
  }

  push(chunk: string): string {
    let text = this.held + chunk;
    this.held = '';
    let out = '';
    for (;;) {
      const m = this.re.open.exec(text);
      if (!m) {
        // Hold back a possible tag start at the very end ("[" or "[g").
        const p = this.re.prefix.exec(text);
        if (p && text.length - p.index <= MAX_TAG) { out += text.slice(0, p.index); this.held = text.slice(p.index); }
        else out += text;
        break;
      }
      const rest = text.slice(m.index + m[0].length);
      const n = NAME.exec(rest)!;
      // The tag may still be arriving: no closing bracket yet and nothing that ends it.
      if (!n[2] && n[0].length === rest.length && rest.length + m[0].length <= MAX_TAG) {
        out += text.slice(0, m.index);
        this.held = text.slice(m.index);
        break;
      }
      out += text.slice(0, m.index);
      this.record(out, n[2] ? n[1] : null);
      text = rest.slice(n[0].length);
    }
    this.clean += out;
    return out;
  }

  end(): string {
    // Whatever is held is a tag start (or a lone "[" that may be text). A tag start is dropped; a plain "[" is kept.
    const h = this.held;
    this.held = '';
    if (!h) return '';
    if (this.re.open.test(h)) { this.record('', null); return ''; }
    if (this.re.bare.test(h)) return ''; // "[g" at the very end: an unfinished tag
    this.clean += h;
    return h;
  }

  private record(pending: string, name: string | null) {
    const label = name && this.valid(name.toLowerCase()) ? (name.toLowerCase() as L) : null;
    this.tags.push({ at: this.clean.length + pending.length, label });
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// 2. The rules (gestures.py rule_label / plan).

const AR_DIAC = /[ً-ْٰـ]/g; // harakat, dagger alif, tatweel
export const normGestureText = (s: string): string => s.replace(AR_DIAC, '');
const Q = /[?؟]\s*["')\]»]*\s*$/;
const COUNT = new RegExp(
  '(^|\\s|،|,)(أولا|ثانيا|ثالثا|رابعا|أخيرا|first|firstly|second|secondly|third|thirdly)(\\s|،|,|:|$)' +
  '|الخطوة الأولى|الخطوة الثانية|الخطوة الثالثة|\\bstep (one|two|three|1|2|3)\\b' +
  '|\\b1\\s*[-،,]\\s*2\\s*[-،,]\\s*3\\b|\\bone,\\s*two,\\s*three\\b|واحد،?\\s*اثنان،?\\s*ثلاثة', 'i');
const POINT = new RegExp(
  'السبورة|المعادلة|الشكل|الرسم|الصورة|المخطط|انظر|أنظر|لاحظ هنا|هنا على|' +
  "\\blook at\\b|\\bon the board\\b|\\bthe board\\b|\\bthe picture\\b|\\bthe diagram\\b|\\bthe drawing\\b|\\bsee here\\b|" +
  '\\blook here\\b|\\bon the screen\\b', 'i');
// What "point" may point at (owner, 6 Dec): the board, a picture, a figure, an equation, in the sentence or the student's turn.
const REF = new RegExp(
  'السبورة|سبورة|اللوحة|لوحة|المعادلة|معادلة|الشكل|شكل|الرسم|رسم|الصورة|صورة|المخطط|مخطط|انظر|أنظر|' +
  '\\b(board|whiteboard|picture|image|figure|diagram|drawing|draw|equation|chart|graph|screen|look at|look here|see here)\\b', 'i');
const PRAISE = new RegExp(
  'أحسنت|ممتاز|رائع|برافو|إجابة صحيحة|إجابتك صحيحة|صحيحة تماما|صحيح تماما|عمل جيد|' +
  "\\bwell done\\b|\\bgreat job\\b|\\bgood job\\b|\\bexcellent\\b|\\bexactly right\\b|\\bthat'?s right\\b|\\bperfect\\b|" +
  '\\bbrilliant\\b|^yes\\b[,!]|\\bis (right|correct)\\b', 'i');
const NOT_PRAISE = /\btry\b|حاول|محاولة|not right|ليست صحيحة|غير صحيح|خطأ|wrong/i;

/** The rule that decides a sentence's gesture outright, if any (gestures.py rule_label). */
export function ruleGesture(sentence: string): { gesture: Gesture; rule: string } | null {
  const s = normGestureText(sentence).replace(/[ًٌٍ]/g, '');
  if (Q.test(s)) return { gesture: 'ask', rule: 'question mark' };
  if (COUNT.test(s)) return { gesture: 'count', rule: 'enumeration' };
  if (POINT.test(s)) return { gesture: 'point', rule: 'board reference' };
  if (PRAISE.test(s) && !NOT_PRAISE.test(s)) return { gesture: 'praise', rule: 'praise words' };
  return null;
}

export const refersToBoard = (text: string): boolean => REF.test(normGestureText(text || ''));

/** Very short: under about 1.2 s of speech (gestures.py SHORT_S), estimated from the text (one word, or under 8 letters). */
export function isShortSentence(sentence: string): boolean {
  const words = sentence.trim().split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  const letters = (sentence.match(/[\p{L}\p{N}]/gu) ?? []).length;
  return words.length < 2 || letters < 8;
}

export interface GestureDecision { gesture: Gesture; rule: string; llm: Gesture | null }

/** One sentence's final gesture (gestures.py plan, one row), given the model's tag and the previous sentence's final gesture. */
export function planGesture(sentence: string, llm: Gesture | null, prev: Gesture | null, studentTurn: string): GestureDecision {
  const r = ruleGesture(sentence);
  let gesture: Gesture; let rule: string;
  if (r) ({ gesture, rule } = r);
  else if (llm) { gesture = llm; rule = 'model'; }
  else { gesture = 'explain'; rule = 'invalid / missing tag'; }
  if (gesture === 'point' && !(refersToBoard(sentence) || refersToBoard(studentTurn))) { gesture = 'explain'; rule = 'point needs board'; }
  if ((gesture === 'count' || gesture === 'point') && prev === gesture) { rule = `no repeat (${gesture} right after ${gesture})`; gesture = 'explain'; }
  if (gesture !== 'explain' && isShortSentence(sentence)) { gesture = 'explain'; rule = 'short'; }
  return { gesture, rule, llm };
}

// ---------------------------------------------------------------------------------------------------------------------
// 3. One reply: the filters of its model streams (a regenerated reply gets its own) and the sentences as they are spoken.

const ENDS_SENTENCE = /[.!?؟…]["')\]»]*\s*$/;

export class LiveGestures {
  private readonly sources: { filter: GestureTagFilter; cursor: number; lastAt: number }[] = [];
  private prev: Gesture | null = null;
  private prevEnded = true;
  readonly decisions: GestureDecision[] = [];

  constructor(private readonly studentTurn = '') {}

  /** A new model stream (the first reply or a regeneration): its tags are removed, chunk by chunk. */
  async *wrap(stream: AsyncIterable<string>): AsyncGenerator<string> {
    const filter = new GestureTagFilter();
    this.sources.unshift({ filter, cursor: 0, lastAt: -1 });
    for await (const chunk of stream) { const out = filter.push(chunk); if (out) yield out; }
    const tail = filter.end();
    if (tail) yield tail;
  }

  /** The model's tag for a spoken sentence: the last tag between the previous sentence and this one, in the newest stream that has it. */
  private modelTag(sentence: string): { found: boolean; label: Gesture | null } {
    const key = sentence.trim().slice(0, 24);
    if (!key) return { found: false, label: null };
    for (const src of this.sources) {
      const pos = src.filter.clean.indexOf(key, src.cursor);
      if (pos < 0) continue;
      const tags = src.filter.tags.filter((t) => t.at > src.lastAt && t.at <= pos);
      src.lastAt = pos;
      src.cursor = pos + key.length;
      return tags.length ? { found: true, label: tags[tags.length - 1].label } : { found: false, label: null };
    }
    return { found: false, label: null };
  }

  /** The final gesture of the next spoken sentence (in order). A piece that continues a sentence cut early (the first
   *  phrase at a comma, a long run) keeps that sentence's gesture unless the model tagged it itself. */
  next(sentence: string): Gesture {
    const tag = this.modelTag(sentence);
    const continues = !this.prevEnded && this.prev !== null && !tag.found;
    // fushaTashkeel: the keyword rules read the words without tashkeel (a fully vowelled sentence still matches them).
    const d: GestureDecision = continues ? { gesture: this.prev!, rule: 'same sentence', llm: null } : planGesture(stripTashkeel(sentence), tag.label, this.prev, this.studentTurn);
    this.decisions.push(d);
    this.prev = d.gesture;
    this.prevEnded = ENDS_SENTENCE.test(sentence);
    return d.gesture;
  }
}
