import { makeEvent, type LessonEvent } from './types';

/**
 * A client-side stand-in for the server's Director (document, "Lesson Stream
 * protocol", section 1). The LLM writes its speech with markers inside it:
 *
 *   هيا لنكتب المعادلة [[write id=eq1 at=0.30,0.20 math="x^2+3x=10"]] على السبورة.
 *   انظروا إلى هذا الحد [[highlight eq1 part="x^2"]] إنه الحد التربيعي.
 *   والآن جرّب أنت [[board.handover zone=right]] واكتب الخطوة التالية.
 *
 * The Director removes the markers from the spoken text and turns each one into
 * an event anchored to the word just before it (anchor.word = number of words
 * spoken before the marker; 0 = at the start of the utterance).
 */

export const MS_PER_WORD = 400; // fake word clock ≈ 2.5 words per second

export interface Marker {
  verb: string;
  positional: string[];
  args: Record<string, string>;
  /** Words spoken before this marker. */
  word: number;
  raw: string;
}

export interface Directed {
  utt: string;
  text: string;
  words: string[];
  markers: Marker[];
  events: LessonEvent[];
  warnings: string[];
}

const MARKER = /\[\[([\s\S]+?)\]\]/g;
const ARG = /([\w.-]+)=("([^"]*)"|'([^']*)'|(\S+))|"([^"]*)"|(\S+)/g;

/** Parse one marker body ("write id=eq1 at=0.30,0.20 math=\"x^2\"") into verb, positionals and key=value args. */
export function parseMarkerBody(body: string): Pick<Marker, 'verb' | 'positional' | 'args'> {
  const parts: { k?: string; v: string }[] = [];
  for (const m of body.trim().matchAll(ARG)) {
    if (m[1]) parts.push({ k: m[1], v: m[3] ?? m[4] ?? m[5] ?? '' });
    else parts.push({ v: m[6] ?? m[7] ?? '' });
  }
  const verb = (parts.shift()?.v ?? '').toLowerCase();
  const args: Record<string, string> = {};
  const positional: string[] = [];
  for (const p of parts) {
    if (p.k) args[p.k] = p.v;
    else positional.push(p.v);
  }
  return { verb, positional, args };
}

/** Split marked-up speech into spoken words + markers anchored to word counts. */
export function parseMarkup(text: string): { spoken: string; words: string[]; markers: Marker[] } {
  const words: string[] = [];
  const markers: Marker[] = [];
  let last = 0;
  const pushWords = (s: string) => s.split(/\s+/).filter(Boolean).forEach((w) => words.push(w));
  for (const m of text.matchAll(MARKER)) {
    pushWords(text.slice(last, m.index));
    markers.push({ ...parseMarkerBody(m[1]), word: words.length, raw: m[0] });
    last = m.index! + m[0].length;
  }
  pushWords(text.slice(last));
  return { spoken: words.join(' '), words, markers };
}

function parseAt(s: string | undefined): [number, number] | 'auto' {
  if (!s || s === 'auto') return 'auto';
  const [x, y] = s.split(',').map(Number);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return 'auto';
  return [round2(x), round2(y)];
}
const round2 = (n: number) => Math.round(n * 100) / 100;
function parseBool(s: string | undefined, dflt: boolean): boolean {
  if (s === undefined) return dflt;
  return s === '' || s === 'true' || s === '1' || s === 'yes';
}

/** Estimated writing time: about 300 ms per maths symbol, 150 ms per letter. */
export function estimateMs(kind: 'text' | 'math', content: string): number {
  if (kind === 'math') {
    const symbols = content.replace(/\\[a-zA-Z]+|[{}^_\s]/g, (s) => (s.startsWith('\\') ? 'x' : '')).length;
    return Math.max(600, symbols * 300);
  }
  const letters = [...content.replace(/\s/g, '')].length;
  return Math.max(600, 300 + letters * 150);
}

export class Director {
  private seq = 0;
  private uttN = 0;

  constructor(seqStart = 1) {
    this.seq = seqStart - 1;
  }

  nextSeq(): number {
    return ++this.seq;
  }

  /** Turn one marked-up utterance into its ordered list of events. */
  direct(markup: string, opts: { utt?: string; msPerWord?: number } = {}): Directed {
    const utt = opts.utt ?? `u${++this.uttN}`;
    const msPerWord = opts.msPerWord ?? MS_PER_WORD;
    const { spoken, words, markers } = parseMarkup(markup);
    const warnings: string[] = [];
    const events: LessonEvent[] = [];
    const E = (type: Parameters<typeof makeEvent>[2], word: number, fields: Record<string, unknown>) =>
      events.push(makeEvent(this.nextSeq(), utt, type, word, fields));

    E('utt.start', 0, { text: spoken, words: words.length });
    E('utt.words', 0, { words: words.map((w, i) => ({ i: i + 1, w, t_ms: i * msPerWord })) });

    for (const m of markers) {
      const a = m.args;
      const p = m.positional;
      switch (m.verb) {
        case 'write':
        case 'board.write': {
          const kind: 'text' | 'math' = a.math !== undefined ? 'math' : 'text';
          const content = a.math ?? a.text ?? p[1] ?? '';
          // Field order exactly as the document's example.
          E('board.write', m.word, {
            id: a.id ?? p[0] ?? `w${this.seq + 1}`,
            kind,
            content,
            at: parseAt(a.at),
            size: (a.size as 's' | 'm' | 'l') ?? 'm',
            color: a.color ?? 'ink',
            est_ms: a.est_ms ? Number(a.est_ms) : estimateMs(kind, content),
            blocking: parseBool(a.blocking, p.includes('blocking')),
            // Default "appear" is omitted so the event keeps the document's exact shape.
            ...(a.mode === 'hand' ? { mode: 'hand' } : {}),
          });
          break;
        }
        case 'draw':
        case 'board.draw': {
          const shape = a.shape ?? p[0] ?? 'arrow';
          if (shape === 'math') {
            // A maths block is a board.write of kind math.
            const content = a.math ?? a.tex ?? '';
            E('board.write', m.word, {
              id: a.id ?? `m${this.seq + 1}`, kind: 'math', content, at: parseAt(a.at), size: (a.size as 's' | 'm' | 'l') ?? 'm',
              color: a.color ?? 'ink', est_ms: a.est_ms ? Number(a.est_ms) : estimateMs('math', content),
              blocking: parseBool(a.blocking, p.includes('blocking')), ...(a.mode === 'hand' ? { mode: 'hand' } : {}),
            });
            break;
          }
          E('board.draw', m.word, {
            id: a.id ?? `d${this.seq + 1}`,
            shape,
            ...(a.from ? { from: parseAt(a.from) } : {}),
            ...(a.to ? { to: parseAt(a.to) } : {}),
            at: a.at ? parseAt(a.at) : a.from ? undefined : 'auto',
            ...(a.size ? { size: parseAt(a.size) } : {}),
            ...(a.fn ? { fn: a.fn } : {}),
            ...(a.x ? { x: parseAt(a.x) } : {}),
            ...(a.rows ? { rows: a.rows } : {}),
            ...(a.src ? { src: a.src } : {}),
            color: a.color ?? 'ink',
            est_ms: a.est_ms ? Number(a.est_ms) : shape === 'chart' || shape === 'table' ? 1800 : shape === 'image' ? 700 : 900,
            blocking: parseBool(a.blocking, p.includes('blocking')),
            ...(a.mode === 'hand' ? { mode: 'hand' } : {}),
          });
          break;
        }
        case 'highlight':
        case 'board.highlight':
          E('board.highlight', m.word, {
            id: a.id ?? p[0] ?? '',
            ...(a.part !== undefined ? { part: a.part } : {}),
            color: a.color ?? 'highlight',
            est_ms: a.est_ms ? Number(a.est_ms) : 800,
            blocking: parseBool(a.blocking, p.includes('blocking')),
          });
          break;
        case 'erase':
        case 'board.erase':
          E('board.erase', m.word, { id: a.id ?? p[0] ?? '' });
          break;
        case 'clear':
        case 'board.clear':
          E('board.clear', m.word, {});
          break;
        case 'point':
        case 'avatar.point':
          E('avatar.point', m.word, {
            ...(a.id ?? p[0] ? { id: a.id ?? p[0] } : {}),
            ...(a.part !== undefined ? { part: a.part } : {}),
            ...(a.at ? { at: parseAt(a.at) } : {}),
            hold_ms: a.hold_ms ? Number(a.hold_ms) : 1600,
          });
          break;
        case 'goto':
        case 'avatar.goto':
          E('avatar.goto', m.word, { at: (a.at ?? p[0]) === 'home' ? 'home' : parseAt(a.at ?? p[0]) });
          break;
        case 'look':
        case 'avatar.look':
          E('avatar.look', m.word, { target: a.target ?? p[0] ?? 'student' });
          break;
        case 'mood':
        case 'avatar.mood':
          E('avatar.mood', m.word, { mood: a.mood ?? p[0] ?? 'neutral' });
          break;
        case 'handover':
        case 'board.handover':
          E('board.handover', m.word, { id: a.id ?? 'z1', zone: a.zone ?? p[0] ?? 'right' });
          break;
        case 'gesture':
        case 'body.gesture':
          E('body.gesture', m.word, {
            name: a.name ?? p[0] ?? 'beat',
            est_ms: a.est_ms ? Number(a.est_ms) : 0,
            blocking: parseBool(a.blocking, p.includes('blocking')),
          });
          break;
        default:
          warnings.push(`unknown marker ${m.raw}`);
      }
    }
    E('utt.end', words.length, {});
    return { utt, text: spoken, words, markers, events, warnings };
  }

  /** A cancel the server would send after student.interrupt. */
  cancel(utt: string, word: number): LessonEvent {
    return makeEvent(this.nextSeq(), utt, 'utt.cancel', word, {});
  }
}
