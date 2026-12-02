/**
 * Lesson Stream protocol, v1 — exactly the event shape of the technical
 * document ("Lesson Stream protocol", section 2):
 *
 *   {"v":1, "seq":42, "utt":"u7", "type":"board.write",
 *    "anchor":{"word":3},
 *    "id":"eq1", "kind":"math", "content":"x^2+3x=10",
 *    "at":[0.30,0.20], "size":"m", "color":"ink",
 *    "est_ms":2400, "blocking":false}
 *
 * Every event carries the envelope (v, seq, utt, type, anchor); the rest
 * depends on the type. Each board/motion command is tied to a WORD of the
 * speech, never to a fixed time.
 */

export const PROTOCOL_VERSION = 1 as const;

/** Server → student (document, "event types" table). */
export const SERVER_EVENT_TYPES = [
  'utt.start', 'utt.words', 'utt.end',
  'face.frames', 'body.gesture',
  'board.write', 'board.draw', 'board.highlight', 'board.erase', 'board.clear',
  'avatar.point', 'avatar.goto', 'avatar.look', 'avatar.mood',
  'board.handover', 'utt.cancel',
] as const;
/** Student → server (logged only in this prototype). */
export const STUDENT_EVENT_TYPES = ['student.stroke', 'student.submit', 'student.interrupt'] as const;

export type ServerEventType = (typeof SERVER_EVENT_TYPES)[number];
export type StudentEventType = (typeof STUDENT_EVENT_TYPES)[number];
export type EventType = ServerEventType | StudentEventType;

export interface Envelope {
  v: typeof PROTOCOL_VERSION;
  seq: number;
  utt: string;
  type: EventType;
  anchor: { word: number };
}

export interface BoardWriteEvent extends Envelope {
  type: 'board.write';
  id: string;
  kind: 'text' | 'math';
  content: string;
  at: [number, number] | 'auto';
  size: 's' | 'm' | 'l';
  color: 'ink' | 'red' | 'blue' | 'green';
  est_ms: number;
  blocking: boolean;
  /** Prototype extension: "appear" (default, omitted) or "hand" (the teacher writes it; tier A only). */
  mode?: 'appear' | 'hand';
}

/** Any event: envelope + type-specific fields. */
export type LessonEvent = Envelope & Record<string, unknown>;

/** The key order of board.write, as in the document (used by the log check). */
export const BOARD_WRITE_KEYS = ['v', 'seq', 'utt', 'type', 'anchor', 'id', 'kind', 'content', 'at', 'size', 'color', 'est_ms', 'blocking'] as const;
export const ENVELOPE_KEYS = ['v', 'seq', 'utt', 'type', 'anchor'] as const;

/** Build an event with the envelope keys first, in the document's order. */
export function makeEvent<T extends Record<string, unknown>>(
  seq: number, utt: string, type: EventType, word: number, fields: T,
): LessonEvent & T {
  return { v: PROTOCOL_VERSION, seq, utt, type, anchor: { word }, ...fields } as LessonEvent & T;
}

/** Validate an incoming event; returns an error string or null. */
export function validateEvent(e: unknown): string | null {
  if (!e || typeof e !== 'object') return 'not an object';
  const o = e as Record<string, unknown>;
  if (o.v !== PROTOCOL_VERSION) return `unsupported protocol version v=${String(o.v)}`;
  if (typeof o.seq !== 'number' || !Number.isInteger(o.seq)) return 'seq must be an integer';
  if (typeof o.utt !== 'string') return 'utt must be a string';
  if (typeof o.type !== 'string' || ![...SERVER_EVENT_TYPES, ...STUDENT_EVENT_TYPES].includes(o.type as EventType)) return `unknown type ${String(o.type)}`;
  const a = o.anchor as { word?: unknown } | undefined;
  if (!a || typeof a.word !== 'number') return 'anchor.word must be a number';
  if (o.type === 'board.write') {
    // The document's exact keys; an optional trailing "mode" ("appear" | "hand") is the only addition.
    const keys = Object.keys(o).filter((k, i, all) => !(k === 'mode' && i === all.length - 1));
    if (keys.join(',') !== BOARD_WRITE_KEYS.join(',')) return `board.write keys must be ${BOARD_WRITE_KEYS.join(',')}[,mode]`;
  }
  if ('mode' in o && o.mode !== 'appear' && o.mode !== 'hand') return 'mode must be "appear" or "hand"';
  return null;
}
