// avatarLiveTutor (owner GO, 5 Dec 2026, CONTRACT_AVATAR_LIVE_TUTOR.md): the live call's avatar is the avatar gateway's LiveKit room.
// The LMS sends each spoken sentence's own TTS audio and gesture to POST /api/speak (increasing seq, final on the reply's last
// sentence); the browser gets no audio for those sentences (never two voices); barge-in posts /api/interrupt; a gateway error or
// a wait over 2 s falls back to the local voice for that reply. The server token never reaches the browser. Switch off: nothing
// is sent to the gateway. The gateway here is a local stand-in that records every request.
import http from 'http';
import type { AddressInfo } from 'net';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { gatewayConfig, pcmToWav, teacherStartBody, tutorSpeakBody } from '../src/services/avatarGateway';

const TOKEN = 'factory-token-for-tests-only';

// ---------------------------------------------------------------------------------------------------------------------
// The gateway stand-in.
type GwCall = { method: string; path: string; auth: string | undefined; body: Record<string, unknown> | null; at: number; port: number | undefined };
const gw = { calls: [] as GwCall[], mode: 'ok' as 'ok' | 'error' | 'slow' | 'down-join', avs: 200, failFromSeq: 0, server: null as http.Server | null, url: '' };
const speaks = () => gw.calls.filter((c) => c.path === '/api/speak' && c.body && 'seq' in c.body);
const clips = () => gw.calls.filter((c) => c.path === '/api/speak' && c.body?.clip).map((c) => c.body!.clip);
const startGateway = () => new Promise<void>((resolve) => {
  gw.server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      const call: GwCall = { method: req.method!, path: req.url!, auth: req.headers.authorization, body, at: Date.now(), port: req.socket.remotePort };
      gw.calls.push(call);
      const send = (status: number, json: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(json)); };
      // /api/join takes no token (F, A2); everything else needs it.
      if (req.url === '/api/join') return gw.mode === 'down-join' ? send(503, { error: 'busy' }) : send(200, { url: 'wss://live.example.test', room: 'av-0123456789ab', token: 'viewer-token' });
      if (call.auth !== `Bearer ${TOKEN}`) return send(401, { error: 'unauthorized' });
      if (req.url === '/api/interrupt') return send(200, { ok: true });
      if (req.url === '/api/speak') {
        if (body?.clip === 'avs' && gw.avs === 503) return send(503, { error: 'all 3 teachers are busy' });
        if (body?.clip === 'avs' && gw.avs === 429) return send(429, { error: 'too many starts' });
        if (body?.clip === 'avs' || body?.clip === 'avx:stop') return send(200, { ok: true });
        const seq = Number(body?.seq);
        const failing = seq >= gw.failFromSeq;
        if (gw.mode === 'error' && failing) return send(500, { error: 'worker down' });
        const answer = () => send(200, { ok: true, seq, duration_s: 1.25, queue_depth: 0 });
        if (gw.mode === 'slow' && failing) { setTimeout(answer, 2600); return; }
        return answer();
      }
      send(404, {});
    });
  });
  gw.server.listen(0, '127.0.0.1', () => { gw.url = `http://127.0.0.1:${(gw.server!.address() as AddressInfo).port}`; resolve(); });
});

// ---------------------------------------------------------------------------------------------------------------------
describe('avatarGateway: config and the contract body', () => {
  it('the gateway is used only with both the address and the server token, over https (http only on this machine)', () => {
    expect(gatewayConfig({ AVATAR_GATEWAY_URL: 'https://avatar.example.test/', AVATAR_FACTORY_TOKEN: 't' } as NodeJS.ProcessEnv)).toEqual({ url: 'https://avatar.example.test', token: 't' });
    expect(gatewayConfig({ AVATAR_GATEWAY_URL: 'http://127.0.0.1:8080', AVATAR_FACTORY_TOKEN: 't' } as NodeJS.ProcessEnv)?.url).toBe('http://127.0.0.1:8080');
    for (const bad of [{ AVATAR_GATEWAY_URL: 'https://a.test' }, { AVATAR_FACTORY_TOKEN: 't' }, { AVATAR_GATEWAY_URL: 'http://a.test', AVATAR_FACTORY_TOKEN: 't' },
      { AVATAR_GATEWAY_URL: 'https://u:p@a.test', AVATAR_FACTORY_TOKEN: 't' }, { AVATAR_GATEWAY_URL: 'https://a.test/?x=1', AVATAR_FACTORY_TOKEN: 't' }, { AVATAR_GATEWAY_URL: 'not a url', AVATAR_FACTORY_TOKEN: 't' }]) {
      expect(gatewayConfig(bad as NodeJS.ProcessEnv), JSON.stringify(bad)).toBeNull();
    }
  });

  it('one sentence: {room, seq, audio_b64, audio_mime, gesture?, text?, final?}, the audio a 16 kHz mono WAV', () => {
    const wav = pcmToWav(Buffer.alloc(3200));
    expect(wav.length).toBe(3244);
    expect(wav.subarray(0, 4).toString()).toBe('RIFF');
    expect(wav.subarray(8, 12).toString()).toBe('WAVE');
    expect(wav.readUInt32LE(24)).toBe(16000);
    expect(wav.readUInt16LE(22)).toBe(1);
    expect(wav.readUInt16LE(34)).toBe(16);
    expect(wav.readUInt32LE(40)).toBe(3200);
    const body = tutorSpeakBody({ room: 'av-abc', seq: 3, audio: wav, mime: 'audio/wav', gesture: 'ask', text: 'What do plants need?', final: true });
    expect(Object.keys(body)).toEqual(['room', 'seq', 'audio_b64', 'audio_mime', 'gesture', 'text', 'final']);
    expect(body).toMatchObject({ room: 'av-abc', seq: 3, audio_mime: 'audio/wav', gesture: 'ask', text: 'What do plants need?', final: true });
    expect(Buffer.from(body.audio_b64, 'base64').equals(wav)).toBe(true);
    // No gesture (avatarGestures off) or an unknown one, and not the last sentence: those keys are left out.
    // MP3 (what the room gets: F measured about 400 ms less upload per sentence than WAV).
    expect(tutorSpeakBody({ room: 'av-abc', seq: 4, audio: Buffer.from('ID3xx'), mime: 'audio/mpeg' })).toMatchObject({ audio_mime: 'audio/mpeg', audio_b64: Buffer.from('ID3xx').toString('base64') });
    expect(Object.keys(tutorSpeakBody({ room: 'av-abc', seq: 0, audio: wav, mime: 'audio/wav', gesture: null }))).toEqual(['room', 'seq', 'audio_b64', 'audio_mime']);
    expect(tutorSpeakBody({ room: 'av-abc', seq: 0, audio: wav, mime: 'audio/wav', gesture: 'dance' as never })).not.toHaveProperty('gesture');
    expect(() => tutorSpeakBody({ room: 'room-1', seq: 0, audio: wav, mime: 'audio/wav' })).toThrow(RangeError);
    expect(() => tutorSpeakBody({ room: 'av-abc', seq: -1, audio: wav, mime: 'audio/wav' })).toThrow(RangeError);
    expect(() => tutorSpeakBody({ room: 'av-abc', seq: 0, audio: Buffer.alloc(2 * 1024 * 1024 + 1), mime: 'audio/mpeg' })).toThrow(RangeError);
    expect(() => tutorSpeakBody({ room: 'av-abc', seq: 0, audio: wav, mime: 'audio/ogg' as never })).toThrow(RangeError);
  });

  it('the teacher start: {room, clip: "avs"}, with a character ("c_" + 12 hex) and the half-body worker only when asked', () => {
    expect(teacherStartBody('av-abc')).toEqual({ room: 'av-abc', clip: 'avs' });
    expect(teacherStartBody('av-abc', { characterId: 'c_0123456789ab', body: true })).toEqual({ room: 'av-abc', clip: 'avs', character_id: 'c_0123456789ab', body: true });
    expect(teacherStartBody('av-abc', { characterId: 'c_xyz', body: false })).toEqual({ room: 'av-abc', clip: 'avs' });
    // smartScreen on a phone: the square tile's shape; anything else is left out.
    expect(teacherStartBody('av-abc', { aspect: '1:1' })).toEqual({ room: 'av-abc', clip: 'avs', aspect: '1:1' });
    expect(teacherStartBody('av-abc', { aspect: 'square' })).toEqual({ room: 'av-abc', clip: 'avs' });
    expect(() => teacherStartBody('abc')).toThrow(RangeError);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The live call (POST /api/avatar/session, /query-stream, /session/:id/interrupt, DELETE /session/:id).

const mocks = vi.hoisted(() => ({ stream: vi.fn(), synth: vi.fn(), anamCalls: 0 }));
vi.mock('../src/services/elevenlabsVoice', () => ({
  isElevenLabsVoiceConfigured: () => true,
  isElevenLabsVoiceUsable: async () => true,
  isVoiceRefusal: () => false,
  elevenLabsSttModel: () => 'scribe_v2_realtime',
  createTranscriptionToken: async () => 'scribe-token',
  synthesizeSpeech: mocks.synth,
}));
vi.mock('../src/services/avatarVisuals', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/services/avatarVisuals')>()),
  generateVisualAid: vi.fn(async () => '<p>x</p>'),
}));
vi.mock('../src/services/directTutorModel', () => ({
  isDirectTutorModelConfigured: () => true,
  streamDirectTutorModel: mocks.stream,
  curriculumFromCourse: vi.fn(),
  SHOW_VISUAL_MARKER: '[SHOW]',
}));

let mongo: MongoMemoryServer;
let app: ReturnType<typeof import('../src/app').createApp>;
let signAccessToken: typeof import('../src/auth/jwt').signAccessToken;
const realFetch = globalThis.fetch;

beforeAll(async () => {
  await startGateway();
  mongo = await MongoMemoryServer.create();
  Object.assign(process.env, {
    NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h', JWT_ISSUER: 'enara-backend',
    JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum', CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
    ENARA_ORCHESTRATOR_URL: 'http://127.0.0.1:9999', ENARA_API_KEY: 'test-orchestrator-key', AI_ENGINE_URL: 'http://127.0.0.1:9998', AWS_S3_BUCKET: 'test-bucket',
    TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false', ANAM_API_KEY: 'anam-key', ANAM_AVATAR_ID: 'avatar-1', ANAM_VOICE_ID_EN: 'voice-en', ANAM_VOICE_ID_AR: 'voice-ar',
    AVATAR_GATEWAY_URL: gw.url, AVATAR_FACTORY_TOKEN: TOKEN,
  });
  (await import('../src/config/env')).resetConfigForTests();
  ({ signAccessToken } = await import('../src/auth/jwt'));
  await mongoose.connect(mongo.getUri());
  app = (await import('../src/app')).createApp();
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).startsWith('https://api.anam.ai/')) {
      mocks.anamCalls++;
      return new Response(JSON.stringify({ sessionToken: 'anam-token', data: [], meta: { lastPage: 1 } }), { status: 200 });
    }
    return realFetch(url, init);
  }) as typeof fetch;
  const M = await import('../src/models/Student');
  await M.Student.create({ id: 'stu-lt', name: 'Learner', email: 'lt@x.test', grade: 'Grade 4', institutionId: 'inst', learnerAgeBand: 'child' });
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  gw.server?.close();
  await mongoose.disconnect();
  await mongo.stop();
});

// Each sentence's "TTS": 0.25 s of 16 kHz 16-bit PCM in two chunks.
const PCM_BYTES = 8000;
// The room's "MP3" (mp3_22050_32): 1000 bytes = 0.25 s at 32 kbps.
const MP3_BYTES = 1000;
const MP3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(MP3_BYTES - 3, 7)]);
beforeEach(() => {
  vi.clearAllMocks();
  gw.calls = []; gw.mode = 'ok'; gw.avs = 200; gw.failFromSeq = 0;
  mocks.anamCalls = 0;
  mocks.synth.mockImplementation(async (_t: string, _l: string, _g: string, format = 'pcm_16000') => new ReadableStream<Uint8Array>({
    start(c) {
      if (format === 'mp3_22050_32') { c.enqueue(new Uint8Array(MP3.subarray(0, 400))); c.enqueue(new Uint8Array(MP3.subarray(400))); } else { c.enqueue(new Uint8Array(PCM_BYTES / 2).fill(1)); c.enqueue(new Uint8Array(PCM_BYTES / 2).fill(2)); }
      c.close();
    },
  }));
});

let userId: string | undefined;
async function auth() {
  if (!userId) {
    const { User } = await import('../src/models/User');
    userId = (await User.create({ email: 'lt@enara.ai', password: 'x', role: 'student', name: 'L', institutionId: 'inst', studentId: 'stu-lt' }))._id.toString();
  }
  return `Bearer ${signAccessToken({ id: userId, email: 'lt@enara.ai', role: 'student', institutionId: 'inst', studentId: 'stu-lt' })}`;
}
async function withSwitch<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const prev = process.env.ENARA_ENGINE_V2;
  if (value === undefined) delete process.env.ENARA_ENGINE_V2; else process.env.ENARA_ENGINE_V2 = value;
  try { return await fn(); } finally { if (prev === undefined) delete process.env.ENARA_ENGINE_V2; else process.env.ENARA_ENGINE_V2 = prev; }
}
async function startCall() {
  const res = await request(app).post('/api/avatar/session').set('Authorization', await auth()).send({ subject: 'Science', lesson_title: 'Plants', preferred_language: 'english' });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res;
}
async function turn(sessionId: string, pieces: string[], opts: { avatar?: boolean; said?: string } = {}) {
  mocks.stream.mockImplementationOnce(async function* () { for (const p of pieces) { await new Promise((r) => setTimeout(r, 5)); yield p; } });
  const res = await request(app).post('/api/avatar/query-stream').set('Authorization', await auth())
    .send({ session_id: sessionId, language: 'english', speak: true, ...(opts.avatar === false ? {} : { avatar: true }), messages: [{ role: 'user', content: opts.said ?? 'Tell me about plants.' }] });
  expect(res.status).toBe(200);
  return res.text.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
}
const REPLY = ['[g:explain] Plants make their food', ' from sunlight. [g:point] This green part catches the light. ', '[g:ask] What else do they need?'];
const SENTENCES = ['Plants make their food from sunlight.', 'This green part catches the light.', 'What else do they need?'];

describe('the live call with avatarLiveTutor', () => {
  it('start: a room is joined and the teacher brought in (server token); the browser gets the room and a viewer token only, ENARA listens and speaks', async () => {
    await withSwitch('avatarLiveTutor,avatarSpeaking', async () => {
      const res = await startCall();
      // As the lesson opens: a room, then the teacher brought in (the bearer on every call).
      await expect.poll(() => gw.calls.map((c) => [c.method, c.path, c.body?.clip ?? null])).toEqual([['GET', '/api/join', null], ['POST', '/api/speak', 'avs']]);
      expect(gw.calls.every((c) => c.auth === `Bearer ${TOKEN}`)).toBe(true);
      expect(gw.calls[1].body).toEqual({ room: 'av-0123456789ab', clip: 'avs' });
      expect(res.body.avatar_room).toEqual({ url: 'wss://live.example.test', token: 'viewer-token' });
      // ENARA's own listening and voice (even with avatarSpeaking, which otherwise gives the call to the video tutor's voice).
      expect(res.body.speech).toBe('server');
      expect(res.body.session_token).toBeUndefined();
      expect(mocks.anamCalls).toBe(0);
      expect(JSON.stringify(res.body)).not.toContain(TOKEN);
      // A child's call listens the same way: the transcription token is there for every age.
      const stt = await request(app).post(`/api/avatar/session/${res.body.session_id}/stt-token`).set('Authorization', await auth());
      expect(stt.status).toBe(200);
      expect(stt.body.token).toBe('scribe-token');
    });
  });

  it('a reply: each sentence\'s audio and gesture go to the room in order (seq increasing across replies, final on the last); the browser gets no audio for them', async () => {
    await withSwitch('avatarLiveTutor,avatarGestures', async () => {
      const id = (await startCall()).body.session_id;
      // The student asked for a picture, so the "point" tag stays (#241's rules).
      const lines = await turn(id, REPLY, { said: 'Can you show me a picture of a leaf?' });
      const all = speaks();
      const sent = all.slice(0, 3);
      expect(all.map((c) => c.body!.seq)).toEqual([0, 1, 2, 3]);
      expect(sent.map((c) => c.body!.text)).toEqual(SENTENCES);
      expect(sent.map((c) => c.body!.gesture)).toEqual(['explain', 'point', 'ask']);
      // No sentence waits for the next one to learn whether it is the last: the end goes alone, 0.1 s of silence marked final.
      expect(all.map((c) => c.body!.final ?? false)).toEqual([false, false, false, true]);
      expect(Object.keys(all[3].body!).sort()).toEqual(['audio_b64', 'audio_mime', 'final', 'room', 'seq']);
      expect(all[3].body!.audio_mime).toBe('audio/wav');
      expect(Buffer.from(String(all[3].body!.audio_b64), 'base64').equals(pcmToWav(Buffer.alloc(3200)))).toBe(true);
      for (const c of sent) {
        expect(c.auth).toBe(`Bearer ${TOKEN}`);
        expect(Object.keys(c.body!).sort()).toEqual(['audio_b64', 'audio_mime', 'room', 'seq', 'text', 'gesture'].sort());
        expect(c.body!.room).toBe('av-0123456789ab');
        expect(c.body!.audio_mime).toBe('audio/mpeg');
        expect(Buffer.from(String(c.body!.audio_b64), 'base64').equals(MP3)).toBe(true);
      }
      // One kept-alive connection for the reply's sentences (no new connection per sentence).
      expect(new Set(all.map((c) => c.port)).size).toBe(1);
      // No double audio: not one audio line; each sentence is captioned with the room's duration.
      expect(lines.filter((l) => 'audio' in l)).toEqual([]);
      expect(lines.filter((l) => 'say' in l).map((l) => [l.say, l.avatar, l.gesture])).toEqual(SENTENCES.map((s, i) => [s, 1.25, ['explain', 'point', 'ask'][i]]));
      expect(lines.filter((l) => 'said' in l).map((l) => l.said)).toEqual([0, 1, 2]);
      expect(lines.some((l) => l.avatar === 'fallback')).toBe(false);
      // The next reply carries on the numbering.
      gw.calls = [];
      await turn(id, ['Water and air. ', 'Good question!'], { said: 'What else?' });
      expect(speaks().map((c) => [c.body!.seq, c.body!.final ?? false])).toEqual([[4, false], [5, false], [6, true]]);
    });
  });

  it('without avatarGestures no gesture is sent; a one-sentence reply is sent at once, then its end', async () => {
    await withSwitch('avatarLiveTutor', async () => {
      const id = (await startCall()).body.session_id;
      await turn(id, ['Plants need water.']);
      expect(speaks().map((c) => c.body)).toEqual([expect.objectContaining({ seq: 0, text: 'Plants need water.' }), expect.objectContaining({ seq: 1, final: true })]);
      expect(speaks()[0].body).not.toHaveProperty('gesture');
      expect(speaks()[0].body).not.toHaveProperty('final');
    });
  });

  it('the browser not watching the room ({avatar} missing): today\'s audio lines, nothing sent', async () => {
    await withSwitch('avatarLiveTutor', async () => {
      const id = (await startCall()).body.session_id;
      gw.calls = [];
      const lines = await turn(id, REPLY, { avatar: false });
      expect(gw.calls).toEqual([]);
      expect(lines.filter((l) => 'audio' in l).length).toBeGreaterThan(0);
      expect(lines.some((l) => 'avatar' in l)).toBe(false);
    });
  });

  it('gateway error mid-reply: that reply falls back to the local voice from the failed sentence on (logged once, not stopped); the next reply tries the room again', async () => {
    await withSwitch('avatarLiveTutor', async () => {
      const id = (await startCall()).body.session_id;
      gw.mode = 'error'; gw.failFromSeq = 1;
      const lines = await turn(id, REPLY);
      expect(speaks().map((c) => c.body!.seq)).toEqual([0, 1]); // nothing more after the failure
      expect(lines.filter((l) => l.avatar === 'fallback')).toEqual([{ avatar: 'fallback' }]);
      const say = lines.filter((l) => 'say' in l);
      expect(say.map((l) => [l.s, l.avatar ?? null])).toEqual([[0, 1.25], [1, null], [2, null]]);
      // Sentences 1 and 2 come with their audio, in full; sentence 0 (the room's) has none.
      const audio = (s: number) => Buffer.concat(lines.filter((l) => l.audio && l.s === s).map((l) => Buffer.from(String(l.audio), 'base64'))).length;
      expect([audio(0), audio(1), audio(2)]).toEqual([0, PCM_BYTES, PCM_BYTES]);
      // The room's sentences were voiced as MP3; the two spoken here again as PCM (the browser plays PCM).
      const voiced = (format: string) => mocks.synth.mock.calls.filter((c) => (c[3] ?? 'pcm_16000') === format).map((c) => String(c[0]).replace(/^\[g:\w+\]\s*/, '')).sort(); // (avatarGestures off here: the script's tags stay in the text)
      expect(voiced('mp3_22050_32')).toEqual([...SENTENCES].sort());
      expect(voiced('pcm_16000')).toEqual([SENTENCES[1], SENTENCES[2]].sort());
      expect(gw.calls.some((c) => c.path === '/api/interrupt')).toBe(false);
      const { AvatarSession } = await import('../src/models/AvatarSession');
      expect((await AvatarSession.findOne({ id }).lean())!.avatarFallbacks).toBe(1);
      gw.mode = 'ok'; gw.calls = [];
      const next = await turn(id, ['Good. ', 'Next one.'], { said: 'ok' });
      expect(speaks().map((c) => c.body!.seq)).toEqual([2, 3, 4]);
      expect(next.filter((l) => 'audio' in l)).toEqual([]);
    });
  });

  it('gateway slower than 2 s: local voice for that reply, and the room is told to stop (it might play the sentence late)', async () => {
    await withSwitch('avatarLiveTutor', async () => {
      const id = (await startCall()).body.session_id;
      gw.mode = 'slow';
      const t0 = Date.now();
      const lines = await turn(id, ['Plants need water. ', 'And light.']);
      expect(Date.now() - t0).toBeLessThan(4500);
      expect(lines.filter((l) => l.avatar === 'fallback')).toEqual([{ avatar: 'fallback', stopped: true }]);
      expect(speaks().length).toBe(1);
      expect(lines.filter((l) => 'say' in l).every((l) => !('avatar' in l))).toBe(true);
      expect(lines.filter((l) => 'audio' in l).length).toBeGreaterThan(0);
      await expect.poll(() => gw.calls.filter((c) => c.path === '/api/interrupt').map((c) => c.body)).toEqual([{ room: 'av-0123456789ab' }]);
    });
  }, 15_000);

  it('barge-in: POST /session/:id/interrupt stops the room (server token), and the interrupted reply sends no more sentences', async () => {
    await withSwitch('avatarLiveTutor', async () => {
      const id = (await startCall()).body.session_id;
      await expect.poll(() => clips()).toEqual(['avs']);
      gw.calls = [];
      const r = await request(app).post(`/api/avatar/session/${id}/interrupt`).set('Authorization', await auth());
      expect(r.status).toBe(204);
      expect(gw.calls.map((c) => [c.path, c.body, c.auth])).toEqual([['/api/interrupt', { room: 'av-0123456789ab' }, `Bearer ${TOKEN}`]]);
      // A reply that is still being spoken when the student talks over it: after the interrupt, none of it goes out.
      gw.calls = [];
      const slowReply = ['One. ', 'Two. ', 'Three. ', 'Four. ', 'Five. ', 'Six.'];
      mocks.stream.mockImplementationOnce(async function* () { for (const p of slowReply) { await new Promise((r) => setTimeout(r, 150)); yield p; } });
      const pending = request(app).post('/api/avatar/query-stream').set('Authorization', await auth())
        .send({ session_id: id, language: 'english', speak: true, avatar: true, messages: [{ role: 'user', content: 'Count with me.' }] }).then((x) => x);
      await expect.poll(() => speaks().length, { timeout: 5000, interval: 20 }).toBeGreaterThan(0);
      expect((await request(app).post(`/api/avatar/session/${id}/interrupt`).set('Authorization', await auth())).status).toBe(204);
      const lines = (await pending).text.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
      const lastInterrupt = gw.calls.map((c) => c.path).lastIndexOf('/api/interrupt');
      expect(speaks().length).toBeLessThan(slowReply.length);
      expect(gw.calls.slice(lastInterrupt + 1).filter((c) => c.body && 'seq' in c.body)).toEqual([]);
      expect(lines.filter((l) => 'audio' in l)).toEqual([]);
      // The next reply goes on with the numbers after the last one used.
      const top = Math.max(...speaks().map((c) => Number(c.body!.seq)));
      gw.calls = [];
      await turn(id, ['Okay. ', 'Your turn.'], { said: 'Wait.' });
      expect(speaks().map((c) => c.body!.seq)).toEqual([top + 1, top + 2, top + 3]);
    });
  });

  it('the teacher left: the browser asks for it back (the same room, "avs" again), at most once per 60 s; the call\'s end sends "avx:stop"', async () => {
    await withSwitch('avatarLiveTutor', async () => {
      const id = (await startCall()).body.session_id;
      await expect.poll(() => clips()).toEqual(['avs']);
      const { AvatarSession } = await import('../src/models/AvatarSession');
      await AvatarSession.updateOne({ id }, { $set: { avatarStartedAt: new Date(Date.now() - 61_000) } });
      gw.calls = [];
      expect((await request(app).post(`/api/avatar/session/${id}/avatar-teacher`).set('Authorization', await auth())).status).toBe(204);
      await expect.poll(() => gw.calls.map((c) => [c.body, c.auth])).toEqual([[{ room: 'av-0123456789ab', clip: 'avs' }, `Bearer ${TOKEN}`]]);
      expect((await request(app).post(`/api/avatar/session/${id}/avatar-teacher`).set('Authorization', await auth())).status).toBe(429);
      expect((await AvatarSession.findOne({ id }).lean())!.avatarStarts).toBe(2);
      gw.calls = [];
      expect((await request(app).delete(`/api/avatar/session/${id}`).set('Authorization', await auth())).status).toBe(204);
      await expect.poll(() => gw.calls.map((c) => [c.path, c.body])).toEqual([['/api/speak', { room: 'av-0123456789ab', clip: 'avx:stop' }]]);
    });
  });

  it('every teacher busy (503 at "avs"): the call starts, runs in ENARA\'s voice, logged once; "avs" again at most every 60 s; a 429 waits 10 minutes', async () => {
    await withSwitch('avatarLiveTutor', async () => {
      const { logger } = await import('../src/utils/logging');
      const warn = vi.spyOn(logger, 'warn');
      gw.avs = 503;
      const res = await startCall();
      expect(res.body.avatar_room).toEqual({ url: 'wss://live.example.test', token: 'viewer-token' });
      const id = res.body.session_id;
      const { AvatarSession } = await import('../src/models/AvatarSession');
      await expect.poll(async () => (await AvatarSession.findOne({ id }).lean())!.avatarTeacher).toBe('busy');
      // The browser keeps its own voice until the teacher's video arrives: a reply without {avatar} is today's reply.
      const lines = await turn(id, REPLY, { avatar: false });
      expect(lines.filter((l) => 'audio' in l).length).toBeGreaterThan(0);
      expect(speaks()).toEqual([]);
      // Too soon: refused without asking the gateway. After 60 s: asked again (still busy: not logged again).
      const askAs = async () => (await request(app).post(`/api/avatar/session/${id}/avatar-teacher`).set('Authorization', await auth())).status;
      expect(await askAs()).toBe(429);
      expect(clips()).toEqual(['avs']);
      await AvatarSession.updateOne({ id }, { $set: { avatarStartedAt: new Date(Date.now() - 61_000) } });
      expect(await askAs()).toBe(204);
      await expect.poll(() => clips()).toEqual(['avs', 'avs']);
      await new Promise((r) => setTimeout(r, 50));
      expect(warn.mock.calls.filter((c) => c[0] === 'avatar_teacher_unavailable').length).toBe(1);
      // The room's starts this hour used up (429): the next try waits 10 minutes, not 60 s.
      gw.avs = 429;
      await AvatarSession.updateOne({ id }, { $set: { avatarStartedAt: new Date(Date.now() - 61_000) } });
      expect(await askAs()).toBe(204);
      await expect.poll(async () => (await AvatarSession.findOne({ id }).lean())!.avatarTeacher).toBe('limited');
      await AvatarSession.updateOne({ id }, { $set: { avatarStartedAt: new Date(Date.now() - 5 * 60_000) } });
      expect(await askAs()).toBe(429);
      await AvatarSession.updateOne({ id }, { $set: { avatarStartedAt: new Date(Date.now() - 11 * 60_000) } });
      gw.avs = 200;
      expect(await askAs()).toBe(204);
      await expect.poll(async () => (await AvatarSession.findOne({ id }).lean())!.avatarTeacher).toBe('ok');
      expect(clips()).toEqual(['avs', 'avs', 'avs', 'avs']);
      expect(warn.mock.calls.filter((c) => c[0] === 'avatar_teacher_unavailable').map((c) => (c[1] as { state: string }).state)).toEqual(['busy', 'limited']);
      // Once the teacher is in, replies go to the room.
      await turn(id, ['Plants need water.']);
      expect(speaks().map((c) => c.body!.seq)).toEqual([0, 1]); // the sentence, then the reply's end
      warn.mockRestore();
    });
  });

  it('the gateway does not answer at start: today\'s call (video tutor token), nothing sent later', async () => {
    await withSwitch('avatarLiveTutor', async () => {
      gw.mode = 'down-join';
      const res = await startCall();
      expect(res.body.avatar_room).toBeUndefined();
      expect(res.body.session_token).toBe('anam-token');
      expect(clips()).toEqual([]);
      gw.calls = []; gw.mode = 'ok';
      const lines = await turn(res.body.session_id, REPLY);
      expect(gw.calls).toEqual([]);
      expect(lines.filter((l) => 'audio' in l).length).toBeGreaterThan(0);
    });
  });

  it('switch off (and not part of "all"): no request to the gateway at all, today\'s call', async () => {
    for (const value of [undefined, 'all', 'avatarGestures']) {
      await withSwitch(value, async () => {
        const res = await startCall();
        expect(res.body.avatar_room).toBeUndefined();
        expect(res.body.session_token).toBe('anam-token');
        const lines = await turn(res.body.session_id, REPLY);
        expect(lines.filter((l) => 'audio' in l).length).toBeGreaterThan(0);
        expect(lines.some((l) => 'avatar' in l)).toBe(false);
        expect((await request(app).post(`/api/avatar/session/${res.body.session_id}/interrupt`).set('Authorization', await auth())).status).toBe(204);
        expect((await request(app).post(`/api/avatar/session/${res.body.session_id}/avatar-teacher`).set('Authorization', await auth())).status).toBe(404);
        expect((await request(app).delete(`/api/avatar/session/${res.body.session_id}`).set('Authorization', await auth())).status).toBe(204);
        await new Promise((r) => setTimeout(r, 50));
        expect(gw.calls, String(value)).toEqual([]);
      });
    }
  });
});
