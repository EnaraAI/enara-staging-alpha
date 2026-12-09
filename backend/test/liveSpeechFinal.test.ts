// Latency fix, Part 1 (owner, 9 Dec 2026): a sentence goes to the avatar room as soon as its audio is ready; it no longer waits for
// the next sentence to learn whether it is the reply's last. The reply's end is its own short piece (0.1 s of silence, final: true).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const gw = vi.hoisted(() => ({ calls: [] as { seq: number; text?: string; final?: boolean; mime: string }[] }));
vi.mock('../src/services/avatarGateway', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/services/avatarGateway')>()),
  speakSentence: vi.fn(async (_cfg: unknown, s: { seq: number; mime: string; text?: string; final?: boolean }) => {
    gw.calls.push({ seq: s.seq, mime: s.mime, ...(s.text ? { text: s.text } : {}), ...(s.final ? { final: true } : {}) });
    return { ok: true, seq: s.seq, duration_s: 1 };
  }),
}));
const { LiveSpeech } = await import('../src/services/liveSpeech');

const mp3 = () => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(1000)); c.close(); } });
function speech(nextSeq?: () => Promise<number | null>) {
  let seq = 0;
  return new LiveSpeech({
    write: () => undefined,
    closed: () => false,
    synthesize: async () => mp3(),
    avatar: { gw: { url: 'http://127.0.0.1:1', token: 't' }, room: 'av-0123456789ab', nextSeq: nextSeq ?? (async () => seq++), onFallback: () => undefined },
  });
}
beforeEach(() => { gw.calls = []; });

describe('the room: sentence 1 is not held for sentence 2', () => {
  it('sentence 1 goes out while the tutor is still writing sentence 2; the end goes alone', async () => {
    const s = speech();
    s.say('Good question.');
    await vi.waitFor(() => expect(gw.calls.length).toBe(1), { timeout: 2000, interval: 5 });
    expect(gw.calls[0]).toEqual({ seq: 0, mime: 'audio/mpeg', text: 'Good question.' });
    await new Promise((r) => setTimeout(r, 50)); // the model is still writing
    s.say('Look at the board.');
    await s.end();
    expect(gw.calls).toEqual([{ seq: 0, mime: 'audio/mpeg', text: 'Good question.' }, { seq: 1, mime: 'audio/mpeg', text: 'Look at the board.' }, { seq: 2, mime: 'audio/wav', final: true }]);
  });

  it('no end piece after a barge-in (nextSeq null) or when nothing went to the room', async () => {
    let n = 0;
    const s = speech(async () => (n++ === 0 ? 0 : null));
    s.say('One.');
    s.say('Two.');
    await s.end();
    expect(gw.calls).toEqual([{ seq: 0, mime: 'audio/mpeg', text: 'One.' }]);
    gw.calls = [];
    await speech().end();
    expect(gw.calls).toEqual([]);
  });
});
