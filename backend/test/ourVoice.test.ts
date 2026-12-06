// ourVoice (owner, 6 Dec 2026; PLAN_VOICE_LIVE.md): the live tutor speaks in ENARA's own voice (VoxCPM2 on Modal) instead of
// ElevenLabs text-to-speech. Each sentence goes to our service first; any failure before its first audio byte speaks that sentence
// with ElevenLabs instead, and our voice is skipped for a minute. A sentence never sounds longer than its length guard. Every
// sentence is metered as provider 'enara_voice' (seconds of speech at ENARA_VOICE_USD_PER_HOUR). Switch off: ElevenLabs as before.
import { createHmac } from 'crypto';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const el = vi.hoisted(() => ({ calls: 0, fail: false }));
vi.mock('@elevenlabs/elevenlabs-js', () => ({
  ElevenLabsClient: class {
    textToSpeech = {
      stream: async () => { el.calls++; if (el.fail) throw Object.assign(new Error('elevenlabs down'), { statusCode: 500 }); return new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array([7, 7])); c.close(); } }); },
      convert: async () => new ReadableStream<Uint8Array>({ start(c) { c.close(); } }),
    };
    tokens = { singleUse: { create: async () => ({ token: 't' }) } };
  },
}));

const URL = 'https://enaraai--enara-voice-tts.us-east.modal.run';
const CI = 'ci-maintenance-token-for-tests-only-0123456789';
let mongo: MongoMemoryServer;
let V: typeof import('../src/services/ourVoice');
let synthesizeSpeech: typeof import('../src/services/elevenlabsVoice').synthesizeSpeech;
let UsageLedger: typeof import('../src/models/UsageLedger').UsageLedger;
const realFetch = globalThis.fetch;
type Sent = { url: string; auth: string | null; body: Record<string, unknown> };
let sent: Sent[] = [];
let mode: 'ok' | 'down' | 'babble' | 'slow' | 'gpu' | 'cold' = 'ok';
// 'gpu': like the real service, one sentence at a time on the GPU: a request's first audio comes 50 ms after the GPU is free for it,
// and each sentence keeps the GPU GEN_MS. 'cold': the first audio after 3.5 s (a container still loading), then as 'ok'.
const GEN_MS = 900;
let gpuFree = Promise.resolve();
const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const downFor = new Set<string>();

const bytesStream = (chunks: number[]) => new ReadableStream<Uint8Array>({
  start(c) { for (const n of chunks) c.enqueue(new Uint8Array(n)); c.close(); },
});
const readAll = async (s: ReadableStream<Uint8Array>) => {
  let n = 0;
  const r = s.getReader();
  for (;;) { const { done, value } = await r.read(); if (done) return n; n += value!.byteLength; }
};
// (a previous test's row may still land late: rows are read by the sentence's length)
const ledger = async (chars?: number) => {
  for (let i = 0; i < 50; i++) {
    const rows = await UsageLedger.find({ provider: 'enara_voice', ...(chars ? { 'units.characters': chars } : {}) }).lean();
    if (rows.length) return rows;
    await new Promise((r) => setTimeout(r, 20));
  }
  return [];
};

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  Object.assign(process.env, {
    NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h', JWT_ISSUER: 'enara-backend',
    JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum', CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
    ENARA_ORCHESTRATOR_URL: 'http://127.0.0.1:9999', ENARA_API_KEY: 'test-orchestrator-key', AI_ENGINE_URL: 'http://127.0.0.1:9998', AWS_S3_BUCKET: 'test-bucket',
    TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false', ELEVENLABS_API_KEY: 'el-key',
    ENARA_VOICE_URL: URL, MAINTENANCE_CI_TOKEN: CI, ENARA_VOICE_USD_PER_HOUR: '1.8', ENARA_ENGINE_V2: 'ourVoice',
  });
  delete process.env.ENARA_VOICE_TOKEN;
  (await import('../src/config/env')).resetConfigForTests();
  await mongoose.connect(mongo.getUri());
  V = await import('../src/services/ourVoice');
  ({ synthesizeSpeech } = await import('../src/services/elevenlabsVoice'));
  ({ UsageLedger } = await import('../src/models/UsageLedger'));
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (!u.startsWith(URL)) return realFetch(url as string, init);
    sent.push({ url: u, auth: new Headers(init?.headers).get('authorization'), body: init?.body ? JSON.parse(String(init.body)) : {} });
    if (mode === 'down' || downFor.has(String(sent[sent.length - 1].body.text))) return new Response('{"detail":"tts failed"}', { status: 503 });
    if (mode === 'cold') {
      await Promise.race([sleepMs(3500), new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))]);
      return new Response(bytesStream([32000, 16000]), { status: 200 });
    }
    if (mode === 'gpu') {
      const mine = gpuFree.then(() => sleepMs(50));
      gpuFree = mine.then(() => sleepMs(GEN_MS - 50));
      const done = gpuFree;
      await Promise.race([mine, new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))]);
      return new Response(new ReadableStream<Uint8Array>({
        async start(c) { c.enqueue(new Uint8Array(32000)); await done; c.enqueue(new Uint8Array(16000)); c.close(); },
      }), { status: 200 });
    }
    if (mode === 'slow') return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    // 1 s of 16 kHz PCM per chunk; babble = far more than any sentence may last
    return new Response(bytesStream(mode === 'babble' ? Array(90).fill(32000) : [32000, 16000]), { status: 200 });
  }) as typeof fetch;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  sent = [];
  mode = 'ok';
  el.calls = 0;
  el.fail = false;
  gpuFree = Promise.resolve();
  downFor.clear();
  process.env.ENARA_ENGINE_V2 = 'ourVoice';
  V.resetOurVoiceForTests();
  (await import('../src/services/elevenlabsVoice')).resetElevenLabsFallbackForTests();
  await mongoose.connection.collection('usage_ledger').deleteMany({});
});

describe('config', () => {
  it('the token is derived from MAINTENANCE_CI_TOKEN (as the deploy workflow does); an own token wins; only an https modal.run address', () => {
    const want = createHmac('sha256', CI).update('enara-voice/v1').digest('hex');
    expect(V.ourVoiceConfig()).toMatchObject({ ttsUrl: URL, token: want, usdPerHour: 1.8 });
    expect(V.ourVoiceConfig({ ...process.env, ENARA_VOICE_TOKEN: 'x'.repeat(40) })!.token).toBe('x'.repeat(40));
    expect(V.ourVoiceConfig({ ...process.env, ENARA_VOICE_URL: 'http://enaraai--enara-voice-tts.modal.run' })).toBeNull();
    expect(V.ourVoiceConfig({ ...process.env, ENARA_VOICE_URL: 'https://evil.example.com' })).toBeNull();
    expect(V.ourVoiceConfig({ ...process.env, MAINTENANCE_CI_TOKEN: 'short' })).toBeNull();
    // the listening address (later) sits beside it, same token
    expect(V.ourVoiceConfig({ ...process.env, ENARA_VOICE_STT_URL: 'https://enaraai--enara-voice-stt.modal.run' })!.sttUrl).toBe('https://enaraai--enara-voice-stt.modal.run');
  });

  it('on only with the switch and the address', () => {
    expect(V.ourVoiceOn()).toBe(true);
    process.env.ENARA_ENGINE_V2 = 'fushaTashkeel';
    expect(V.ourVoiceOn()).toBe(false);
    process.env.ENARA_ENGINE_V2 = 'all';
    expect(V.ourVoiceOn()).toBe(false); // named-only
  });
});

describe('mood and length', () => {
  it('the mood comes from the gesture, else from the sentence', () => {
    expect(V.moodOf('x', 'praise')).toBe('happy');
    expect(V.moodOf('x', 'encourage')).toBe('gentle');
    expect(V.moodOf('x', 'ask')).toBe('curious');
    expect(V.moodOf('x', 'explain')).toBe('calm');
    expect(V.moodOf('هَلْ تَعْرِفُ الْجَوَابَ؟')).toBe('curious');
    expect(V.moodOf('أَحْسَنْتَ يَا بَطَلُ.')).toBe('happy');
    expect(V.moodOf('مش مشكلة، جرب تاني.')).toBe('gentle');
    expect(V.moodOf('Great job, that is right.')).toBe('happy');
    expect(V.moodOf('The water evaporates.')).toBe('calm');
  });

  it('the length guard counts letters, not tashkeel marks, within 3..60 s', () => {
    const bare = 'تتبخر المياه من البحار بفعل حرارة الشمس.';
    const full = 'تَتَبَخَّرُ الْمِيَاهُ مِنَ الْبِحَارِ بِفِعْلِ حَرَارَةِ الشَّمْسِ.';
    expect(V.expectedMaxSeconds(full)).toBe(V.expectedMaxSeconds(bare));
    expect(V.expectedMaxSeconds('نعم')).toBe(3);
    expect(V.expectedMaxSeconds('x'.repeat(5000))).toBe(60);
  });

  it('guardedStream passes bytes up to the limit, then stops and reports once', async () => {
    const seen: Array<[number, boolean]> = [];
    const s = V.guardedStream(bytesStream([10, 10, 10]), 25, (b, cut) => seen.push([b, cut]));
    expect(await readAll(s)).toBe(25);
    expect(seen).toEqual([[25, true]]);
    const seen2: Array<[number, boolean]> = [];
    expect(await readAll(V.guardedStream(bytesStream([10]), 25, (b, cut) => seen2.push([b, cut]), new Uint8Array(5)))).toBe(15);
    expect(seen2).toEqual([[15, false]]);
  });
});

describe('speaking', () => {
  it('a sentence in our voice: woman, English, its mood, the format and the guard; metered as enara_voice seconds at the rate', async () => {
    const audio = await synthesizeSpeech('Great job! That is right.', 'english', 'woman', 'pcm_16000', { mood: 'happy', sessionId: 'av-1' });
    expect(await readAll(audio)).toBe(48000);
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(`${URL}/tts/stream`);
    expect(sent[0].auth).toBe(`Bearer ${createHmac('sha256', CI).update('enara-voice/v1').digest('hex')}`);
    expect(sent[0].body).toMatchObject({ text: 'Great job! That is right.', voice: 'f', lang: 'en', mood: 'happy', format: 'pcm_16000' });
    expect(sent[0].body.max_seconds).toBe(V.expectedMaxSeconds('Great job! That is right.'));
    expect(el.calls).toBe(0);
    const [row] = await ledger('Great job! That is right.'.length);
    expect(row).toMatchObject({ provider: 'enara_voice', feature: 'tts', status: 'ok', modelName: 'voxcpm2' });
    expect(row.units.audioSeconds).toBe(1.5);
    expect(row.costInternal).toBeCloseTo((1.5 / 3600) * 1.8, 6);
  });

  it('mood from the sentence when none is given; Arabic to the Arabic voice; MP3 for the avatar room', async () => {
    await readAll(await synthesizeSpeech('هَلْ تَعْرِفُ الْجَوَابَ؟', 'arabic', 'man', 'mp3_22050_32'));
    expect(sent[0].body).toMatchObject({ voice: 'm', lang: 'ar', mood: 'curious', format: 'mp3_22050_32' });
  });

  it('the length guard: a babbling sentence is cut at its limit and metered only up to it', async () => {
    mode = 'babble';
    const text = 'نعم، صحيح.';
    const max = V.expectedMaxSeconds(text);
    expect(await readAll(await synthesizeSpeech(text, 'arabic', 'man'))).toBe(max * 32000);
    const [row] = await ledger(text.length);
    expect(row.units.audioSeconds).toBe(max);
  });

  it('our service down: the sentence is spoken by ElevenLabs, and our voice is skipped for a while (no waiting on it each sentence)', async () => {
    mode = 'down';
    expect(await readAll(await synthesizeSpeech('Hello there.', 'english'))).toBe(2);
    expect(el.calls).toBe(1);
    expect(sent).toHaveLength(1);
    const [row] = await ledger();
    expect(row).toMatchObject({ provider: 'enara_voice', status: 'error', errorCode: 'http_503' });
    mode = 'ok';
    await readAll(await synthesizeSpeech('And again.', 'english'));
    expect(sent).toHaveLength(1); // skipped
    expect(el.calls).toBe(2);
  });

  it('no first audio in time (a cold container): ElevenLabs speaks it', async () => {
    mode = 'slow';
    expect(await readAll(await synthesizeSpeech('Hello there.', 'english'))).toBe(2);
    expect(el.calls).toBe(1);
  }, 10_000);

  // lms-test check (6 Dec 2026): a reply's sentences were all asked for at once, queued on the one-at-a-time GPU, and the 5th
  // waited past the 2.5 s first-byte limit; with no working fallback it was silent, and the server-wide skip then silenced the
  // next lesson too. Now each lesson's sentences go one at a time (the clock starts at the send), and a skip stays in its lesson.
  it('a reply of 5 sentences asked for at once: all 5 in our voice, each first byte well under the limit (one at a time per lesson)', async () => {
    mode = 'gpu';
    const texts = ['One.', 'Two two.', 'Three three.', 'Four four four.', 'Five five five.'];
    const t0 = Date.now();
    const asked = texts.map((t) => synthesizeSpeech(t, 'english', 'man', 'pcm_16000', { sessionId: 'lesson-a' }));
    for (const a of asked) expect(await readAll(await a)).toBe(48000); // read in order, as LiveSpeech plays them
    expect(el.calls).toBe(0);
    expect(sent.map((x) => x.body.text)).toEqual(texts);
    expect(Date.now() - t0).toBeGreaterThan(4 * GEN_MS);
    expect((await ledger()).filter((r) => r.status === 'error')).toHaveLength(0);
  }, 15_000);

  it('sentences counted out of order still reach our voice in sentence order: no 20 s stall (lms-test 6 Dec, 19.7 s)', async () => {
    mode = 'gpu';
    const { LiveSpeech, inOrder } = await import('../src/services/liveSpeech');
    const texts = ['We are still on the first question.', 'Look at the word she in the sentence.', 'Can you try to fill in the blank now?'];
    const countMs = [20, 400, 30]; // the speech-cap write of the 2nd sentence finishes after the 3rd's (as on lms-test)
    const ordered = inOrder();
    const lines: Record<string, unknown>[] = [];
    const t0 = Date.now();
    const speech = new LiveSpeech({
      write: (l) => lines.push({ ...l, at: Date.now() - t0 }),
      closed: () => false,
      synthesize: (sentence) => ordered(async () => {
        await sleepMs(countMs[texts.indexOf(sentence)]);
        return { audio: synthesizeSpeech(sentence, 'english', 'man', 'pcm_16000', { sessionId: 'lesson-order' }) };
      }).then((r) => r.audio),
    });
    for (const t of texts) speech.say(t);
    await speech.end();
    expect(sent.map((x) => x.body.text)).toEqual(texts);
    expect(lines.filter((l) => 'said' in l).map((l) => l.said)).toEqual([0, 1, 2]);
    expect(Date.now() - t0).toBeLessThan(8_000); // out of order: the 2nd sentence waited QUEUE_WAIT_MS (20 s)
  }, 30_000);

  // lms-test lessons (6 Dec 2026, one /api/avatar/speak request per sentence): the reply's first sentence got to the queue after
  // the next one 4 times in 24 turns and started 2.9-7.3 s late. With seq (the browser's sentence number) the queue keeps its order.
  it('sentences asked one request each, arriving out of order with seq: our voice still speaks them in sentence order', async () => {
    mode = 'gpu';
    const texts = ["That's fine,", 'no problem.', 'Look at the verb.'];
    const arriveMs = [300, 0, 20]; // the first sentence's request is the slow one
    const t0 = Date.now();
    const asked = texts.map((t, seq) => sleepMs(arriveMs[seq]).then(() => synthesizeSpeech(t, 'english', 'man', 'pcm_16000', { sessionId: 'lesson-seq', seq })));
    const firstAt: number[] = [];
    for (const a of asked) { const s = await a; firstAt.push(Date.now() - t0); expect(await readAll(s)).toBe(48000); }
    expect(sent.map((x) => x.body.text)).toEqual(texts);
    expect(firstAt[0]).toBeLessThan(300 + GEN_MS); // it did not wait for the later sentences' streams
  }, 15_000);

  it('a missing sentence holds the next one for at most a second; without seq nothing waits', async () => {
    mode = 'gpu';
    const t0 = Date.now();
    expect(await readAll(await synthesizeSpeech('Number one.', 'english', 'man', 'pcm_16000', { sessionId: 'lesson-gap', seq: 1 }))).toBe(48000);
    const waited = Date.now() - t0;
    expect(waited).toBeGreaterThanOrEqual(950); // seq 0 never came here
    expect(waited).toBeLessThan(1000 + GEN_MS + 500);
    const t1 = Date.now();
    expect(await readAll(await synthesizeSpeech('Number two.', 'english', 'man', 'pcm_16000', { sessionId: 'lesson-gap', seq: 2 }))).toBe(48000);
    expect(await readAll(await synthesizeSpeech('No number.', 'english', 'man', 'pcm_16000', { sessionId: 'lesson-gap' }))).toBe(48000);
    expect(Date.now() - t1).toBeLessThan(2 * GEN_MS + 500);
  }, 15_000);

  it('a failure in one lesson never skips our voice in another lesson', async () => {
    downFor.add('Lesson A fails here.');
    expect(await readAll(await synthesizeSpeech('Lesson A fails here.', 'english', 'man', 'pcm_16000', { sessionId: 'lesson-a' }))).toBe(2);
    expect(el.calls).toBe(1); // ElevenLabs spoke lesson A's sentence
    expect(await readAll(await synthesizeSpeech('Lesson B speaks.', 'english', 'man', 'pcm_16000', { sessionId: 'lesson-b' }))).toBe(48000);
    expect(sent.map((x) => x.body.text)).toEqual(['Lesson A fails here.', 'Lesson B speaks.']);
    // lesson A itself skips our voice for a while (no waiting on it sentence after sentence)
    await readAll(await synthesizeSpeech('Lesson A again.', 'english', 'man', 'pcm_16000', { sessionId: 'lesson-a' }));
    expect(sent).toHaveLength(2);
    expect(el.calls).toBe(2);
  });

  it('ElevenLabs failing: a cold start is waited for in our voice, never silence; and a failed fallback is answered by our voice', async () => {
    mode = 'cold';
    el.fail = true;
    // the fallback fails: our voice again, waiting for it
    expect(await readAll(await synthesizeSpeech('Hello there.', 'english', 'man', 'pcm_16000', { sessionId: 'lesson-c' }))).toBe(48000);
    const tried = el.calls;
    expect(tried).toBeGreaterThan(0);
    // ElevenLabs is now known to be down: our voice is waited for straight away, ElevenLabs not tried
    expect(await readAll(await synthesizeSpeech('Still here.', 'english', 'man', 'pcm_16000', { sessionId: 'lesson-c' }))).toBe(48000);
    expect(el.calls).toBe(tried);
    expect(sent.map((x) => x.body.text)).toEqual(['Hello there.', 'Hello there.', 'Still here.']);
  }, 20_000);

  it('switch off: ElevenLabs only, our service never called', async () => {
    process.env.ENARA_ENGINE_V2 = 'fushaTashkeel';
    await readAll(await synthesizeSpeech('Hello there.', 'english'));
    expect(sent).toHaveLength(0);
    expect(el.calls).toBe(1);
  });

  it('warmOurVoice wakes the service at the start of a call and never throws', async () => {
    V.warmOurVoice();
    await new Promise((r) => setTimeout(r, 20));
    expect(sent.map((s) => s.url)).toEqual([`${URL}/warm`]);
    process.env.ENARA_ENGINE_V2 = '';
    V.warmOurVoice();
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).toHaveLength(1);
  });

  it('a lesson page opening wakes the voice, at most once a minute per server', async () => {
    const t0 = 1_000_000;
    expect(V.warmOurVoiceForPage(fetch, t0)).toBe(true);
    expect(V.warmOurVoiceForPage(fetch, t0 + 30_000)).toBe(false); // the class opens the page together: one wake
    expect(V.warmOurVoiceForPage(fetch, t0 + 61_000)).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(sent.map((s) => s.url)).toEqual([`${URL}/warm`, `${URL}/warm`]);
    process.env.ENARA_ENGINE_V2 = '';
    expect(V.warmOurVoiceForPage(fetch, t0 + 200_000)).toBe(false);
  });
});
