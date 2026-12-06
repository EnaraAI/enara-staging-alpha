// ourVoice (owner, 6 Dec 2026; PLAN_VOICE_LIVE.md): the live tutor speaks in ENARA's own voice (VoxCPM2 on Modal) instead of
// ElevenLabs text-to-speech. Each sentence goes to our service first; any failure before its first audio byte speaks that sentence
// with ElevenLabs instead, and our voice is skipped for a minute. A sentence never sounds longer than its length guard. Every
// sentence is metered as provider 'enara_voice' (seconds of speech at ENARA_VOICE_USD_PER_HOUR). Switch off: ElevenLabs as before.
import { createHmac } from 'crypto';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const el = vi.hoisted(() => ({ calls: 0 }));
vi.mock('@elevenlabs/elevenlabs-js', () => ({
  ElevenLabsClient: class {
    textToSpeech = {
      stream: async () => { el.calls++; return new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array([7, 7])); c.close(); } }); },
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
let mode: 'ok' | 'down' | 'babble' | 'slow' = 'ok';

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
    if (mode === 'down') return new Response('{"detail":"tts failed"}', { status: 503 });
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
  process.env.ENARA_ENGINE_V2 = 'ourVoice';
  V.resetOurVoiceForTests();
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
});
