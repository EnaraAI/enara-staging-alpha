// Latency fix, Part 1 (owner, 9 Dec 2026): the room's audio is streamed. A sentence's PCM goes to the avatar room in pieces as our
// voice makes it (each a WAV and a seq of its own; the card plays a call's pieces back to back on one sample timeline), instead of
// being read whole first; the reply's end goes as its own short final piece, so no sentence waits for the next one.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const gw = vi.hoisted(() => ({
  calls: [] as { at: number; seq: number; pcm: Buffer; gesture?: string; text?: string; final?: boolean }[],
  failAt: -1,
  interrupts: 0,
}));
vi.mock('../src/services/avatarGateway', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/services/avatarGateway')>();
  return {
    ...real,
    speakSentence: vi.fn(async (_cfg: unknown, s: { seq: number; audio: Buffer; mime: string; gesture?: string; text?: string; final?: boolean }) => {
      if (s.mime !== 'audio/wav' || s.audio.subarray(0, 4).toString() !== 'RIFF') throw new Error('not a WAV');
      if (gw.calls.length === gw.failAt) throw new real.GatewayError('http', 500);
      gw.calls.push({ at: Date.now(), seq: s.seq, pcm: s.audio.subarray(44), ...(s.gesture ? { gesture: s.gesture } : {}), ...(s.text ? { text: s.text } : {}), ...(s.final ? { final: true } : {}) });
      return { ok: true, seq: s.seq };
    }),
    interruptRoom: vi.fn(async () => { gw.interrupts++; }),
  };
});

const { LiveSpeech, estimateSeconds, quietCut, FIRST_PIECE_S, FINAL_MARK_BYTES } = await import('../src/services/liveSpeech');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A voice that makes `seconds` of PCM in 0.1 s chunks, one every `everyMs` (our voice: about 3 s of speech a second). */
function voice(seconds: number, everyMs: number, fill = (i: number) => (i % 50) + 1) {
  const chunks = Math.round(seconds * 10);
  const made: Buffer[] = [];
  let endedAt = 0;
  const stream = new ReadableStream<Uint8Array>({
    async start(c) {
      for (let i = 0; i < chunks; i++) {
        await sleep(everyMs);
        const b = Buffer.alloc(3200, fill(i));
        made.push(b);
        c.enqueue(new Uint8Array(b));
      }
      endedAt = Date.now();
      c.close();
    },
  });
  return { stream, made, endedAt: () => endedAt };
}

function speech(opts: { voices: ReturnType<typeof voice>[]; gestures?: string[] }) {
  const lines: Record<string, unknown>[] = [];
  let seq = 0;
  let k = 0;
  const fallbacks: unknown[] = [];
  const s = new LiveSpeech({
    write: (l) => lines.push(l),
    closed: () => false,
    synthesize: async (_t, format) => { expect(format).toBe('pcm'); return opts.voices[k++].stream; },
    gesture: () => (opts.gestures?.[k] as never) ?? undefined,
    avatar: { gw: { url: 'http://127.0.0.1:1', token: 't' }, room: 'av-0123456789ab', nextSeq: async () => seq++, onFallback: (i) => fallbacks.push(i) },
  });
  return { s, lines, fallbacks };
}

beforeEach(() => { gw.calls = []; gw.failAt = -1; gw.interrupts = 0; });

describe('the room gets a sentence in pieces as it is voiced', () => {
  it('the first piece goes out once 0.6 s is made, long before the sentence ends; the pieces add up to the sentence; its real length follows', async () => {
    const v = voice(3, 30); // 3 s of speech, made in about 0.9 s
    const { s, lines } = speech({ voices: [v], gestures: ['explain'] });
    const t0 = Date.now();
    s.say('Water rises from the sea as vapour and cools into clouds high above the land.');
    await s.end();
    const pieces = gw.calls.filter((c) => !c.final);
    expect(pieces.length).toBeGreaterThan(1);
    // The first piece left after about FIRST_PIECE_S of audio (about 0.18 s here), not after the whole sentence (about 0.9 s).
    expect(pieces[0].pcm.length).toBeGreaterThanOrEqual(FIRST_PIECE_S * 32_000 - 6_400);
    expect(pieces[0].at - t0).toBeLessThan(v.endedAt() - t0 - 300);
    // Together the pieces are the sentence, sample for sample, in seq order.
    expect(Buffer.concat(pieces.map((p) => p.pcm)).equals(Buffer.concat(v.made))).toBe(true);
    expect(pieces.map((p) => p.seq)).toEqual(pieces.map((_, i) => i));
    // The text on the first piece only; the gesture on every piece (the card keeps the sentence's expression).
    expect(pieces.map((p) => p.text ?? null)).toEqual(pieces.map((_, i) => (i === 0 ? 'Water rises from the sea as vapour and cools into clouds high above the land.' : null)));
    expect(new Set(pieces.map((p) => p.gesture))).toEqual(new Set(['explain']));
    // Then the reply's end: its own piece, 0.1 s of silence, final.
    const fin = gw.calls.at(-1)!;
    expect(fin).toMatchObject({ final: true, seq: pieces.length });
    expect(fin.pcm.equals(Buffer.alloc(FINAL_MARK_BYTES))).toBe(true);
    // The browser: a first guess with the first piece, the real length once it is all sent, then said; no audio here.
    const say = lines.find((l) => 'say' in l)!;
    expect(say.avatar).toBe(estimateSeconds(String(say.say)));
    expect(lines.filter((l) => 'avatar_s' in l)).toEqual([{ avatar_s: 3, s: 0 }]);
    expect(lines.map((l) => Object.keys(l)[0])).toEqual(['say', 'avatar_s', 'said']);
    expect(s.avatarSent).toBe(pieces.length);
  });

  it('sentence 1 is not held for sentence 2: it goes out while the tutor is still writing; final goes alone at the end', async () => {
    const { s } = speech({ voices: [voice(0.3, 5), voice(0.3, 5)] });
    s.say('Good question.');
    await vi.waitFor(() => expect(gw.calls.length).toBe(1), { timeout: 2000, interval: 10 });
    expect(gw.calls[0]).not.toHaveProperty('final');
    await sleep(100); // the model is still writing sentence 2
    s.say('Look at the board.');
    await s.end();
    expect(gw.calls.map((c) => [c.seq, c.final ?? false, c.text ?? null])).toEqual([[0, false, 'Good question.'], [1, false, 'Look at the board.'], [2, true, null]]);
  });

  it('a short sentence is one piece: its real length straight away (no avatar_s); a tiny tail is padded to the card\'s 0.1 s minimum', async () => {
    const { s, lines } = speech({ voices: [voice(0.3, 5)] });
    s.say('Yes.');
    await s.end();
    expect(lines.filter((l) => 'say' in l).map((l) => l.avatar)).toEqual([0.3]);
    expect(lines.some((l) => 'avatar_s' in l)).toBe(false);
    for (const c of gw.calls) expect(c.pcm.length).toBeGreaterThanOrEqual(3200);
  });

  it('the room fails after part of a sentence was in it: the room is stopped and the browser speaks the WHOLE sentence from its start', async () => {
    const v = voice(2, 20);
    const { s, lines, fallbacks } = speech({ voices: [v, voice(0.3, 5)] });
    gw.failAt = 1; // the second piece fails
    s.say('A long sentence that the room starts and then cannot finish.');
    s.say('The next one.');
    await s.end();
    expect(fallbacks).toHaveLength(1);
    await vi.waitFor(() => expect(gw.interrupts).toBe(1));
    expect(lines.filter((l) => l.avatar === 'fallback')).toEqual([{ avatar: 'fallback', stopped: true }]);
    const audio = (n: number) => Buffer.concat(lines.filter((l) => l.audio && l.s === n).map((l) => Buffer.from(String(l.audio), 'base64')));
    expect(audio(0).equals(Buffer.concat(v.made))).toBe(true);
    expect(audio(1).length).toBe(9600);
    expect(lines.filter((l) => 'said' in l).map((l) => l.said)).toEqual([0, 1]);
    // Nothing more to the room after the failure (no final piece either).
    expect(gw.calls).toHaveLength(1);
  });

  it('quietCut: a piece ends at the quietest 10 ms near its end', () => {
    const loud = Buffer.alloc(32_000);
    for (let i = 0; i < loud.length; i += 2) loud.writeInt16LE(8000 * ((i / 2) % 2 ? 1 : -1), i);
    loud.fill(0, 30_080, 30_400); // a quiet 10 ms, 50 ms before the end
    expect(quietCut(loud)).toBe(30_400);
    expect(quietCut(Buffer.alloc(1001))).toBe(1000); // shorter than a piece's minimum: all of it (even bytes)
  });

  it('estimateSeconds: about 0.08 s a letter, tashkeel not counted, at least 0.5 s', () => {
    expect(estimateSeconds('Yes.')).toBe(0.5);
    expect(estimateSeconds('أَهْلًا بِكِ')).toBe(estimateSeconds('أهلا بك'));
    expect(estimateSeconds('x'.repeat(100))).toBe(8);
  });
});
