// lms-test check, 6 Dec 2026: while our voice's GPU container cold-started (about 2 minutes), the reply stream carried no bytes
// and was cut ("terminated"). The reply now sends {wait: 'voice', s} lines while a sentence waits for its audio.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LiveSpeech, WAIT_EVERY_MS, WAIT_FIRST_MS } from '../src/services/liveSpeech';

const pcm = (bytes: number): ReadableStream<Uint8Array> =>
  new ReadableStream({ start(c) { c.enqueue(new Uint8Array(bytes)); c.close(); } });

afterEach(() => vi.useRealTimers());

describe('live speech keep-alive', () => {
  it('sends wait lines while a sentence waits for a cold voice, then its audio', async () => {
    vi.useFakeTimers();
    const lines: Record<string, unknown>[] = [];
    let release!: (s: ReadableStream<Uint8Array>) => void;
    const speech = new LiveSpeech({
      write: (l) => lines.push(l),
      closed: () => false,
      synthesize: () => new Promise((r) => { release = r; }),
    });
    speech.say('Hello there.');
    const done = speech.end();
    // A two-minute cold start.
    await vi.advanceTimersByTimeAsync(120_000);
    const waits = lines.filter((l) => l.wait === 'voice');
    expect(waits.length).toBe(1 + Math.floor((120_000 - WAIT_FIRST_MS) / WAIT_EVERY_MS));
    expect(waits.every((l) => l.s === 0)).toBe(true);
    // Never longer than WAIT_EVERY_MS with nothing sent.
    expect(lines[0]).toMatchObject({ say: 'Hello there.', s: 0 });
    release(pcm(320));
    await done;
    const after = lines.length;
    expect(lines.slice(-2)).toEqual([{ audio: expect.any(String), s: 0 }, { said: 0 }]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(lines.length).toBe(after); // no wait line once the audio came
  });

  it('sends no wait line when the voice answers quickly', async () => {
    vi.useFakeTimers();
    const lines: Record<string, unknown>[] = [];
    const speech = new LiveSpeech({
      write: (l) => lines.push(l),
      closed: () => false,
      synthesize: () => new Promise((r) => setTimeout(() => r(pcm(320)), 300)),
    });
    speech.say('One.');
    speech.say('Two.');
    const done = speech.end();
    await vi.advanceTimersByTimeAsync(5_000);
    await done;
    expect(lines.some((l) => 'wait' in l)).toBe(false);
    expect(lines.filter((l) => 'said' in l)).toEqual([{ said: 0 }, { said: 1 }]);
  });

  it('stops the wait lines when the call closes', async () => {
    vi.useFakeTimers();
    const lines: Record<string, unknown>[] = [];
    let closed = false;
    const speech = new LiveSpeech({
      write: (l) => lines.push(l),
      closed: () => closed,
      synthesize: () => new Promise(() => undefined),
    });
    speech.say('Hello.');
    void speech.end();
    await vi.advanceTimersByTimeAsync(WAIT_FIRST_MS + 1);
    expect(lines.filter((l) => l.wait === 'voice')).toHaveLength(1);
    closed = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(lines.filter((l) => l.wait === 'voice')).toHaveLength(1);
  });
});
