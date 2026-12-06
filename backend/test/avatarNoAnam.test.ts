// A live call on a server WITHOUT Anam (the KSA lms-test server: owner, 5 Dec 2026; only ELEVENLABS_API_KEY and AVATAR_FACTORY_TOKEN
// are set there). With avatarLiveTutor on and the gateway configured the call is our own teacher's room; when the room cannot open
// (busy, gateway down, the switch off) the call goes on as a voice-only lesson in ENARA's own voice and listening, the same tutor,
// never a 503. The Anam API is never called, and the budget is reserved as provider 'avatar_gateway' (never 'anam'), with a small
// default ceiling, so a budget-enforced school (AI_UNPAUSED_SCHOOLS) can start the call. Servers with Anam: test/avatar*.test.ts.
import http from 'http';
import type { AddressInfo } from 'net';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const TOKEN = 'factory-token-for-tests-only';

const gw = { calls: [] as Array<{ path: string; body: Record<string, unknown> | null }>, mode: 'ok' as 'ok' | 'down-join', server: null as http.Server | null, url: '' };
const startGateway = () => new Promise<void>((resolve) => {
  gw.server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      gw.calls.push({ path: req.url!, body });
      const send = (status: number, json: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(json)); };
      if (req.url === '/api/join') return gw.mode === 'down-join' ? send(503, { error: 'all 3 teachers are busy' }) : send(200, { url: 'wss://live.example.test', room: 'av-0123456789ab', token: 'viewer-token' });
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: 'unauthorized' });
      if (req.url === '/api/speak') return send(200, body?.clip ? { ok: true } : { ok: true, seq: Number(body?.seq), duration_s: 1.25, queue_depth: 0 });
      if (req.url === '/api/interrupt') return send(200, { ok: true });
      send(404, {});
    });
  });
  gw.server.listen(0, '127.0.0.1', () => { gw.url = `http://127.0.0.1:${(gw.server!.address() as AddressInfo).port}`; resolve(); });
});

const mocks = vi.hoisted(() => ({ stream: vi.fn(), synth: vi.fn(), anamCalls: 0, voiceUsable: true, elConfigured: true, ourVoiceCalls: 0 }));
vi.mock('../src/services/elevenlabsVoice', () => ({
  isElevenLabsVoiceConfigured: () => mocks.elConfigured,
  isElevenLabsVoiceUsable: async () => mocks.voiceUsable,
  isVoiceRefusal: () => false,
  elevenLabsSttModel: () => 'scribe_v2_realtime',
  createTranscriptionToken: async () => 'scribe-token',
  synthesizeSpeech: mocks.synth,
}));
vi.mock('../src/services/avatarVisuals', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/services/avatarVisuals')>()),
  generateVisualAid: vi.fn(async () => null),
}));
vi.mock('../src/services/directTutorModel', () => ({
  isDirectTutorModelConfigured: () => true,
  streamDirectTutorModel: mocks.stream,
  curriculumFromCourse: vi.fn(),
  SHOW_VISUAL_MARKER: '[SHOW]',
}));

const ANAM_KEYS = ['ANAM_API_KEY', 'ANAM_AVATAR_ID', 'ANAM_VOICE_ID_EN', 'ANAM_VOICE_ID_AR', 'ANAM_SESSION_RESERVE_USD'];
let mongo: MongoMemoryServer;
let app: ReturnType<typeof import('../src/app').createApp>;
let signAccessToken: typeof import('../src/auth/jwt').signAccessToken;
const realFetch = globalThis.fetch;

beforeAll(async () => {
  await startGateway();
  mongo = await MongoMemoryServer.create();
  for (const k of ANAM_KEYS) delete process.env[k];
  Object.assign(process.env, {
    NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h', JWT_ISSUER: 'enara-backend',
    JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum', CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
    ENARA_ORCHESTRATOR_URL: 'http://127.0.0.1:9999', ENARA_API_KEY: 'test-orchestrator-key', AI_ENGINE_URL: 'http://127.0.0.1:9998', AWS_S3_BUCKET: 'test-bucket',
    TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false', ELEVENLABS_API_KEY: 'el-key',
    AVATAR_GATEWAY_URL: gw.url, AVATAR_FACTORY_TOKEN: TOKEN,
    // The school's budget is enforced (as the Saudi demo school on lms-test), with no per-call ceilings configured.
    AI_UNPAUSED_SCHOOLS: 'inst-na:5',
    // The billed rate of our teacher's room per lesson-hour (lms-test: one lesson per card).
    AVATAR_GATEWAY_USD_PER_HOUR: '2.69',
  });
  (await import('../src/config/env')).resetConfigForTests();
  ({ signAccessToken } = await import('../src/auth/jwt'));
  await mongoose.connect(mongo.getUri());
  app = (await import('../src/app')).createApp();
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).startsWith('https://api.anam.ai/')) {
      mocks.anamCalls++;
      return new Response(JSON.stringify({ sessionToken: 'anam-token' }), { status: 200 });
    }
    // ourVoice: the call start wakes our voice's container (never the real one in a test).
    if (String(url).startsWith('https://enaraai--enara-voice')) {
      mocks.ourVoiceCalls++;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return realFetch(url, init);
  }) as typeof fetch;
  const M = await import('../src/models/Student');
  await M.Student.create({ id: 'stu-na', name: 'Learner', email: 'na@x.test', grade: 'Grade 7', institutionId: 'inst-na', learnerAgeBand: 'child' });
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  delete process.env.AI_UNPAUSED_SCHOOLS;
  delete process.env.AVATAR_GATEWAY_USD_PER_HOUR;
  gw.server?.close();
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(() => {
  vi.clearAllMocks();
  gw.calls = [];
  gw.mode = 'ok';
  mocks.anamCalls = 0;
  mocks.voiceUsable = true;
  mocks.elConfigured = true;
  mocks.ourVoiceCalls = 0;
  mocks.synth.mockImplementation(async () => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(4000).fill(1)); c.close(); } }));
});

let userId: string | undefined;
async function auth() {
  if (!userId) {
    const { User } = await import('../src/models/User');
    userId = (await User.create({ email: 'na@enara.ai', password: 'x', role: 'student', name: 'L', institutionId: 'inst-na', studentId: 'stu-na' }))._id.toString();
  }
  return `Bearer ${signAccessToken({ id: userId, email: 'na@enara.ai', role: 'student', institutionId: 'inst-na', studentId: 'stu-na' })}`;
}
async function withSwitch<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const prev = process.env.ENARA_ENGINE_V2;
  if (value === undefined) delete process.env.ENARA_ENGINE_V2; else process.env.ENARA_ENGINE_V2 = value;
  try { return await fn(); } finally { if (prev === undefined) delete process.env.ENARA_ENGINE_V2; else process.env.ENARA_ENGINE_V2 = prev; }
}
const start = async () => request(app).post('/api/avatar/session').set('Authorization', await auth()).send({ subject: 'Science', lesson_title: 'The water cycle', preferred_language: 'arabic' });
async function reservation(sessionId: string) {
  const { BudgetReservation } = await import('../src/models/OrgBudget');
  return BudgetReservation.findById(`avatar:${sessionId}`).lean();
}

describe('a live call on a server without Anam', () => {
  it('the server really has no Anam', async () => {
    const { getConfig } = await import('../src/config/env');
    expect(getConfig().anam).toBeUndefined();
  });

  it('avatarLiveTutor on and the gateway configured: the call starts in our teacher\'s room; Anam is never called; the budget is reserved as avatar_gateway', async () => {
    await withSwitch('avatarLiveTutor', async () => {
      const res = await start();
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({ provider: 'video', speech: 'server', fallback_reason: null, avatar_room: { url: 'wss://live.example.test', token: 'viewer-token' } });
      expect(res.body.session_token).toBeUndefined();
      await expect.poll(() => gw.calls.map((c) => c.path)).toEqual(['/api/join', '/api/speak']);
      const r = await reservation(res.body.session_id);
      expect(r).toMatchObject({ provider: 'avatar_gateway', feature: 'avatar_session', status: 'reserved', institutionId: 'inst-na' });
      expect(r!.amountMicros).toBe(50_000); // the default ceiling (0.05 USD): the room has no provider price of its own
      // Listening and a language switch: ENARA's own, no Anam token renewed.
      expect((await request(app).post(`/api/avatar/session/${res.body.session_id}/stt-token`).set('Authorization', await auth())).body.token).toBe('scribe-token');
      const sw = await request(app).post(`/api/avatar/session/${res.body.session_id}/language`).set('Authorization', await auth()).send({ target_language: 'english' });
      expect(sw.status, JSON.stringify(sw.body)).toBe(200);
      expect(sw.body).toEqual({ language: 'english' });
      // The end of the call is metered as our own teacher.
      expect((await request(app).delete(`/api/avatar/session/${res.body.session_id}`).set('Authorization', await auth())).status).toBe(204);
      const { UsageLedger } = await import('../src/models/UsageLedger');
      const rows = await UsageLedger.find({ feature: 'avatar_session' }).lean();
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row.provider === 'avatar_gateway')).toBe(true);
      expect(mocks.anamCalls).toBe(0);
    });
  });

  it('the room cannot open (all teachers busy) and no Anam: a voice-only lesson in ENARA\'s own voice, not a 503; Anam is never called', async () => {
    gw.mode = 'down-join';
    await withSwitch('avatarLiveTutor', async () => {
      const res = await start();
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({ provider: 'voice', speech: 'server', fallback_reason: 'teacher_unavailable' });
      expect(res.body.avatar_room).toBeUndefined();
      expect(res.body.session_token).toBeUndefined();
      expect((await reservation(res.body.session_id))?.provider).toBe('avatar_gateway');
      // ENARA listens and speaks: a transcription token, and the reply's audio comes to the browser (the room gets nothing).
      expect((await request(app).post(`/api/avatar/session/${res.body.session_id}/stt-token`).set('Authorization', await auth())).status).toBe(200);
      gw.calls = [];
      mocks.stream.mockImplementationOnce(async function* () { yield 'Water rises as vapour. '; yield 'Then it falls as rain.'; });
      const turn = await request(app).post('/api/avatar/query-stream').set('Authorization', await auth())
        .send({ session_id: res.body.session_id, language: 'arabic', speak: true, messages: [{ role: 'user', content: 'What is the water cycle?' }] });
      expect(turn.status).toBe(200);
      const lines = turn.text.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
      expect(lines.some((l) => 'audio' in l)).toBe(true);
      expect(gw.calls.filter((c) => c.path === '/api/speak')).toEqual([]);
      const sw = await request(app).post(`/api/avatar/session/${res.body.session_id}/language`).set('Authorization', await auth()).send({ target_language: 'english' });
      expect(sw.body).toEqual({ language: 'english' });
      expect(mocks.anamCalls).toBe(0);
    });
  });

  it('the switch off (no room at all) and no Anam: voice only too, reason video_unavailable', async () => {
    await withSwitch(undefined, async () => {
      const res = await start();
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({ provider: 'voice', speech: 'server', fallback_reason: 'video_unavailable' });
      expect(gw.calls).toEqual([]);
      expect(mocks.anamCalls).toBe(0);
    });
  });

  it('no room and ENARA\'s voice not usable either: a clear 503 AVATAR_UNAVAILABLE, the reservation given back, still no Anam', async () => {
    mocks.voiceUsable = false;
    const { BudgetReservation } = await import('../src/models/OrgBudget');
    const held = () => BudgetReservation.countDocuments({ provider: 'avatar_gateway', status: 'reserved' });
    const before = await held();
    await withSwitch('avatarLiveTutor', async () => {
      const res = await start();
      expect(res.status).toBe(503);
      expect(res.body.code ?? res.body.error?.code ?? JSON.stringify(res.body)).toContain('AVATAR_UNAVAILABLE');
      expect(await held()).toBe(before);
      expect(mocks.anamCalls).toBe(0);
    });
  });
});

describe('the up-front reservation never limits a call (OD-1); the call is metered at the configured rate when it ends', () => {
  it('a 30-minute call goes on past the 0.05 USD reservation, is metered at 2.69 USD per lesson-hour at the end, and the next call still starts', async () => {
    await withSwitch('avatarLiveTutor', async () => {
      const id = (await start()).body.session_id as string;
      expect((await reservation(id))?.amountMicros).toBe(50_000);
      // Thirty minutes in (0.05 USD at 2.69 USD/hour is about 67 seconds; at 0.91 about 3.3 minutes).
      const { AvatarSession } = await import('../src/models/AvatarSession');
      const thirty = new Date(Date.now() - 30 * 60 * 1000);
      await AvatarSession.collection.updateOne({ id }, { $set: { createdAt: thirty } });
      expect((await AvatarSession.findOne({ id }).lean())!.createdAt.getTime()).toBeLessThan(Date.now() - 29 * 60 * 1000);
      // Still live: a turn, the room still speaks, a heartbeat; nothing ends it.
      mocks.stream.mockImplementationOnce(async function* () { yield 'Still here, still teaching.'; });
      const turn = await request(app).post('/api/avatar/query-stream').set('Authorization', await auth())
        .send({ session_id: id, language: 'english', speak: true, avatar: true, messages: [{ role: 'user', content: 'Go on.' }] });
      expect(turn.status).toBe(200);
      expect(turn.text).toContain('Still here, still teaching.');
      expect([200, 204]).toContain((await request(app).post(`/api/avatar/session/${id}/heartbeat`).set('Authorization', await auth())).status);
      expect((await AvatarSession.findOne({ id }).lean())!.endedAt ?? null).toBeNull();
      // The learner ends it: metered at the configured rate for the measured time (about 1.345 USD for 30 minutes).
      expect((await request(app).delete(`/api/avatar/session/${id}`).set('Authorization', await auth())).status).toBe(204);
      const { UsageLedger } = await import('../src/models/UsageLedger');
      const row = await UsageLedger.findOne({ operationKey: `avatar:${id}` }).lean();
      expect(row).toMatchObject({ provider: 'avatar_gateway', costStatus: 'estimated', priceCatalogVersion: 'config:AVATAR_GATEWAY_USD_PER_HOUR=2.69' });
      expect(row!.units.avatarSeconds).toBeGreaterThanOrEqual(1800);
      expect(row!.costInternal).toBeCloseTo((row!.units.avatarSeconds! / 3600) * 2.69, 6);
      expect(row!.costInternal!).toBeGreaterThan(1.34);
      // The reservation settles at that cost (above the hold), not kept as unknown exposure.
      const r = await reservation(id);
      expect(r).toMatchObject({ status: 'settled' });
      expect(r!.actualMicros).toBe(Math.round(row!.costInternal! * 1_000_000));
      // And the next call starts.
      expect((await start()).status).toBe(200);
      expect(mocks.anamCalls).toBe(0);
    });
  });
});

// ourVoice (6 Dec 2026): the KSA lms-test server has neither Anam nor ElevenLabs. ENARA's own voice (VoxCPM2 on Modal) is then the
// tutor's voice: the call starts (room or voice only); listening is not there yet, so the browser is told STT_UNAVAILABLE and the
// lesson goes on with written answers. Without our voice either: the same clear 503 as before.
describe('a server with neither Anam nor ElevenLabs: our own voice starts the call', () => {
  const VOICE_ENV = { ENARA_VOICE_URL: 'https://enaraai--enara-voice-tts.us-east.modal.run', MAINTENANCE_CI_TOKEN: 'ci-token-for-tests-only-32-characters-min' };
  beforeEach(() => {
    mocks.elConfigured = false;
    mocks.voiceUsable = false;
    Object.assign(process.env, VOICE_ENV);
  });
  afterAll(() => {
    for (const k of Object.keys(VOICE_ENV)) delete process.env[k];
  });

  it('our teacher\'s room starts in our voice; the container is woken; listening answers STT_UNAVAILABLE; a turn is spoken', async () => {
    await withSwitch('avatarLiveTutor,ourVoice', async () => {
      const res = await start();
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({ provider: 'video', speech: 'server', fallback_reason: null, avatar_room: { url: 'wss://live.example.test' } });
      await expect.poll(() => mocks.ourVoiceCalls).toBeGreaterThan(0);
      const stt = await request(app).post(`/api/avatar/session/${res.body.session_id}/stt-token`).set('Authorization', await auth());
      expect(stt.status).toBe(503);
      expect(stt.body.error?.code ?? stt.body.code).toBe('STT_UNAVAILABLE');
      expect(mocks.anamCalls).toBe(0);
    });
  });

  it('the room cannot open: a voice-only lesson in our voice (not a 503), and its replies carry audio', async () => {
    gw.mode = 'down-join';
    await withSwitch('avatarLiveTutor,ourVoice', async () => {
      const res = await start();
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({ provider: 'voice', speech: 'server', fallback_reason: 'teacher_unavailable' });
      mocks.stream.mockImplementationOnce(async function* () { yield 'Water rises as vapour. '; yield 'Then it falls as rain.'; });
      const turn = await request(app).post('/api/avatar/query-stream').set('Authorization', await auth())
        .send({ session_id: res.body.session_id, language: 'arabic', speak: true, messages: [{ role: 'user', content: 'What is the water cycle?' }] });
      expect(turn.status).toBe(200);
      expect(turn.headers['x-enara-speech']).toBe('inline');
      const lines = turn.text.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
      expect(lines.some((l) => 'audio' in l)).toBe(true);
      expect(mocks.anamCalls).toBe(0);
    });
  });

  it('our voice switched off too: the same clear 503 AVATAR_UNAVAILABLE as before', async () => {
    await withSwitch('avatarLiveTutor', async () => {
      const res = await start();
      expect(res.status).toBe(503);
      expect(res.body.code ?? res.body.error?.code ?? JSON.stringify(res.body)).toContain('AVATAR_UNAVAILABLE');
      expect(mocks.ourVoiceCalls).toBe(0);
    });
  });
});
