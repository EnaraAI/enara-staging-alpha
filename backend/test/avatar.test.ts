import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  stream: vi.fn(),
  visual: vi.fn(),
  voice: { configured: false, refused: false },
  synth: vi.fn(),
}));

vi.mock('../src/services/elevenlabsVoice', () => ({
  isElevenLabsVoiceConfigured: () => mocks.voice.configured,
  isElevenLabsVoiceUsable: async () => mocks.voice.configured && !mocks.voice.refused,
  isVoiceRefusal: (e: { statusCode?: number }) => [401, 402, 403].includes(e?.statusCode ?? 0),
  elevenLabsSttModel: () => 'scribe_v2_realtime',
  createTranscriptionToken: async () => 'scribe-token',
  synthesizeSpeech: mocks.synth,
}));

vi.mock('../src/services/avatarVisuals', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/services/avatarVisuals')>()),
  generateVisualAid: mocks.visual,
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
let detectLanguageSwitch: typeof import('../src/services/avatarLanguage').detectLanguageSwitch;
const realFetch = globalThis.fetch;
const anamFetch = vi.fn();

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  Object.assign(process.env, {
    NODE_ENV: 'test',
    MONGODB_URI: mongo.getUri(),
    JWT_SECRET: 'test-jwt-secret-32-characters-minimum',
    JWT_EXPIRES_IN: '1h',
    JWT_ISSUER: 'enara-backend',
    JWT_AUDIENCE: 'enara-platform',
    INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
    CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
    ENARA_ORCHESTRATOR_URL: 'http://127.0.0.1:9999',
    ENARA_API_KEY: 'test-orchestrator-key',
    AI_ENGINE_URL: 'http://127.0.0.1:9998',
    AWS_S3_BUCKET: 'test-bucket',
    TRUST_PROXY: 'false',
    SERVE_LOCAL_UPLOADS: 'false',
    ANAM_API_KEY: 'anam-key',
    ANAM_AVATAR_ID: 'avatar-1',
    ANAM_VOICE_ID_EN: 'voice-en',
    ANAM_VOICE_ID_AR: 'voice-ar',
  });
  (await import('../src/config/env')).resetConfigForTests();
  ({ signAccessToken } = await import('../src/auth/jwt'));
  ({ detectLanguageSwitch } = await import('../src/services/avatarLanguage'));
  await mongoose.connect(mongo.getUri());
  app = (await import('../src/app')).createApp();
  globalThis.fetch = ((url: string | URL | Request, init?: RequestInit) =>
    String(url).startsWith('https://api.anam.ai/') ? anamFetch(url, init) : realFetch(url, init)) as typeof fetch;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.voice.configured = false;
  mocks.voice.refused = false;
  anamFetch.mockImplementation(async (url: string) =>
    String(url).includes('/v1/avatars')
      ? new Response(
          JSON.stringify({
            data: [
              { id: 'face-leo', displayName: 'Leo', variantName: 'desk', portraitImageUrl: 'https://img/leo', displayTags: ['man'] },
              { id: 'face-layla', displayName: 'Layla', portraitImageUrl: 'https://img/layla', displayTags: ['woman'] },
            ],
            meta: { lastPage: 1 },
          }),
          { status: 200 },
        )
      : new Response(JSON.stringify({ sessionToken: 'anam-token' }), { status: 200 }),
  );
  mocks.visual.mockResolvedValue('<table><tr><td>x = 5</td></tr></table>');
  mocks.stream.mockImplementation(async function* () {
    yield 'A variable ';
    yield 'is a letter for a number.';
  });
});

const users = new Map<string, string>();
async function token(name: string, role: 'admin' | 'student' | 'enara-admin' = 'admin') {
  if (!users.has(name)) {
    const { User } = await import('../src/models/User');
    const user = await User.create({
      email: `${name}@enara.ai`,
      password: 'x',
      role,
      name,
      institutionId: 'inst',
      ...(role === 'student' ? { studentId: `stu-${name}` } : {}),
    });
    users.set(name, user._id.toString());
  }
  const id = users.get(name)!;
  return `Bearer ${signAccessToken({
    id,
    email: `${name}@enara.ai`,
    role,
    institutionId: 'inst',
    ...(role === 'student' ? { studentId: `stu-${name}` } : {}),
  })}`;
}

describe('live avatar', () => {
  it('starts an Anam session that uses our answers, not Anam’s LLM', async () => {
    const res = await request(app)
      .post('/api/avatar/session')
      .set('Authorization', await token('u1'))
      .send({ preferred_language: 'arabic', lesson_title: 'Algebra' });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ provider: 'video', speech: 'avatar', session_token: 'anam-token' });
    const sent = JSON.parse(anamFetch.mock.calls[0][1].body);
    expect(sent.personaConfig).toMatchObject({ voiceId: 'voice-ar', llmId: 'CUSTOMER_CLIENT_V1', languageCode: 'ar' });
  });

  it('anamNoRecording: asks Anam to keep no recording or transcript, on the start and the language switch', async () => {
    const tokenBodies = () => anamFetch.mock.calls.filter((c) => String(c[0]).includes('session-token')).map((c) => JSON.parse(c[1].body));
    const { anamSessionOptions } = await import('../src/controllers/avatar.controller');
    const prev = process.env.ENARA_ENGINE_V2;
    try {
      // Off (the default, and not part of "all"): no data-retention setting is sent.
      process.env.ENARA_ENGINE_V2 = 'all';
      expect(anamSessionOptions()).toBeUndefined();
      const auth = await token('no-rec');
      const off = await request(app).post('/api/avatar/session').set('Authorization', auth).send({});
      expect(off.status, JSON.stringify(off.body)).toBe(200);
      expect(tokenBodies().at(-1)).not.toHaveProperty('sessionOptions');

      process.env.ENARA_ENGINE_V2 = 'anamNoRecording';
      expect(anamSessionOptions()).toEqual({ dataRetention: { recording: false, transcripts: false } });
      anamFetch.mockClear();
      const on = await request(app).post('/api/avatar/session').set('Authorization', auth).send({});
      expect(on.status, JSON.stringify(on.body)).toBe(200);
      const switched = await request(app).post(`/api/avatar/session/${on.body.session_id}/language`).set('Authorization', auth).send({ target_language: 'arabic' });
      expect(switched.status, JSON.stringify(switched.body)).toBe(200);
      const bodies = tokenBodies();
      expect(bodies).toHaveLength(2);
      for (const body of bodies) {
        expect(body.sessionOptions).toEqual({ dataRetention: { recording: false, transcripts: false } });
        expect(body.personaConfig).not.toHaveProperty('dataRetention'); // it belongs to the request, not the persona
      }
    } finally {
      if (prev === undefined) delete process.env.ENARA_ENGINE_V2;
      else process.env.ENARA_ENGINE_V2 = prev;
    }
  });

  it('streams the answer as NDJSON and signals a language switch', async () => {
    const start = await request(app).post('/api/avatar/session').set('Authorization', await token('u2')).send({});
    const res = await request(app)
      .post('/api/avatar/query-stream')
      .set('Authorization', await token('u2'))
      .send({ session_id: start.body.session_id, messages: [{ role: 'user', content: 'ما هو المتغير؟' }] });

    expect(res.status).toBe(200);
    const lines = res.text.trim().split('\n').map((l) => JSON.parse(l));
    expect(lines).toEqual([
      { content: 'A variable ' },
      { content: 'is a letter for a number.' },
      { language_switch: 'arabic' },
    ]);
    expect(mocks.stream.mock.calls[0][0]).toMatchObject({ query: 'ما هو المتغير؟', mode: 'voice' });

    // No marker and no request: no visual.
    expect(mocks.visual).not.toHaveBeenCalled();
  });

  it('draws a visual straight away when the student asks for one', async () => {
    const auth = await token('visual');
    const start = await request(app).post('/api/avatar/session').set('Authorization', auth).send({ lesson_title: 'Algebra' });
    const res = await request(app)
      .post('/api/avatar/query-stream')
      .set('Authorization', auth)
      .send({
        session_id: start.body.session_id,
        messages: [
          { role: 'user', content: 'what is a variable' },
          { role: 'assistant', content: 'A letter that stands for a number.' },
          { role: 'user', content: 'ارسملي رسمة توضح ده' },
        ],
      });

    expect(JSON.parse(res.text.split('\n')[0])).toEqual({ visual: 'drawing' });
    expect(mocks.visual).toHaveBeenCalledTimes(1);
    expect(mocks.visual).toHaveBeenCalledWith({
      question: 'ارسملي رسمة توضح ده',
      context: 'Lesson: Algebra\nStudent: what is a variable\nTutor: A letter that stands for a number.',
      requested: true,
    });
  });

  it('draws one visual by itself on the first real question of a call, and tells the tutor', async () => {
    const auth = await token('auto-visual');
    const start = await request(app).post('/api/avatar/session').set('Authorization', auth).send({ lesson_title: 'Greetings' });
    const ask = (content: string) =>
      request(app).post('/api/avatar/query-stream').set('Authorization', auth).send({ session_id: start.body.session_id, messages: [{ role: 'user', content }] });

    // A greeting is not worth a picture.
    const hi = await ask('Hello there');
    expect(hi.text).not.toContain('"visual"');
    expect(mocks.visual).not.toHaveBeenCalled();

    const first = await ask('What do we say in the morning and evening?');
    expect(JSON.parse(first.text.split('\n')[0])).toEqual({ visual: 'drawing' });
    expect(mocks.visual).toHaveBeenCalledTimes(1);
    expect(mocks.visual).toHaveBeenCalledWith(expect.objectContaining({ question: 'What do we say in the morning and evening?', requested: true }));
    expect(mocks.stream.mock.calls.at(-1)[0].query).toContain('A visual about this is being drawn on the screen');

    // Only the first one is automatic; later ones are asked for or chosen by the tutor.
    const second = await ask('And what do we say at night before bed?');
    expect(second.text).not.toContain('"visual"');
    expect(mocks.visual).toHaveBeenCalledTimes(1);
  });

  it('draws what the tutor says it is putting on the screen, even without the marker', async () => {
    mocks.stream.mockImplementation(async function* () {
      yield "Hello! I'm putting a short dialogue on the screen ";
      yield 'so you can see how people greet each other.';
    });
    const auth = await token('says-screen');
    const start = await request(app).post('/api/avatar/session').set('Authorization', auth).send({});
    const res = await request(app)
      .post('/api/avatar/query-stream')
      .set('Authorization', auth)
      .send({ session_id: start.body.session_id, messages: [{ role: 'user', content: 'Hello' }] });
    const lines = res.text.trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.at(-1)).toEqual({ visual: 'drawing' });
    expect(mocks.visual).toHaveBeenCalledWith(expect.objectContaining({ question: expect.stringContaining('short dialogue on the screen') }));
    const { SAYS_ON_SCREEN } = await import('../src/controllers/avatar.controller');
    expect(SAYS_ON_SCREEN.test('A pilot flies airplanes. What do you want to be?')).toBe(false);
    expect(SAYS_ON_SCREEN.test("Let me show you a table of greetings.")).toBe(true);
  });

  it('lets the tutor put up a new visual only every 3 turns, and tells it so in between', async () => {
    mocks.stream.mockImplementation(async function* () { yield '[SHOW] Here is a table on the screen.'; });
    const auth = await token('visual-gap');
    const start = await request(app).post('/api/avatar/session').set('Authorization', auth).send({});
    const ask = (content: string) =>
      request(app).post('/api/avatar/query-stream').set('Authorization', auth).send({ session_id: start.body.session_id, messages: [{ role: 'user', content }] });
    const drew = async (content: string) => (await ask(content)).text.includes('"visual"');
    expect(await drew('What do we say in the morning and evening?')).toBe(true); // turn 1: the automatic one
    expect(await drew('And what about the afternoon greeting?')).toBe(false); // turn 2: too soon, marker ignored
    expect(mocks.stream.mock.calls.at(-1)[0].query).toContain("don't put up a new one this turn");
    expect(await drew('How do we say good night to friends?')).toBe(false); // turn 3
    expect(await drew('Can we practise a whole short dialogue now?')).toBe(true); // turn 4: allowed again
    // Asking for one always draws.
    expect(await drew('Please draw me a picture of that')).toBe(true);
    expect(mocks.visual).toHaveBeenCalledTimes(3);
  });

  it('keeps the newest visual when an older, slower one finishes later', async () => {
    let releaseFirst!: (v: string) => void;
    mocks.visual
      .mockImplementationOnce(() => new Promise<string>((r) => { releaseFirst = r; }))
      .mockImplementationOnce(async () => '<p>second visual</p>');
    const auth = await token('visual-race');
    const start = await request(app).post('/api/avatar/session').set('Authorization', auth).send({});
    const id = start.body.session_id;
    const ask = (content: string) => request(app).post('/api/avatar/query-stream').set('Authorization', auth).send({ session_id: id, messages: [{ role: 'user', content }] });
    await ask('Draw a diagram of the greetings please');
    await ask('Now draw a table of the times of day');
    await new Promise((r) => setTimeout(r, 50));
    releaseFirst('<p>first visual</p>');
    await new Promise((r) => setTimeout(r, 50));
    const art = await request(app).get(`/api/avatar/artifact/${id}`).set('Authorization', auth);
    expect(art.body.html).toContain('second visual');
  });

  it('knows which turns are worth an automatic visual', async () => {
    const { wantsAutoVisual } = await import('../src/controllers/avatar.controller');
    expect(wantsAutoVisual('What is the job of a pilot?')).toBe(true);
    expect(wantsAutoVisual('ازاي أقول صباح الخير بالانجليزي؟')).toBe(true);
    for (const t of ['Hi', 'thank you so much teacher', 'ok', 'Yes I am a student', 'شكرا يا مس جدا']) expect(wantsAutoVisual(t)).toBe(false);
    // 7 Dec 2026: a question after a greeting or thanks still counts (the real lessons opened "مرحبا يا أستاذ." and got no board).
    expect(wantsAutoVisual('مرحبا يا أستاذ. كيف أحل المعادلة س زائد تسعة يساوي أربعة؟ اشرحها لي على السبورة.')).toBe(true);
    expect(wantsAutoVisual('شكرا. هل يمكنك أن تلخص لي مراحل دورة الماء الأربع؟')).toBe(true);
    expect(wantsAutoVisual('Hello teacher. How does rain form in the clouds?')).toBe(true);
    expect(wantsAutoVisual('مرحبا يا أستاذ.')).toBe(false);
  });

  it('keeps equations readable inside Arabic visuals', async () => {
    const { isolateEquations } = await vi.importActual<typeof import('../src/services/avatarVisuals')>(
      '../src/services/avatarVisuals',
    );
    const html = isolateEquations('<p>نضيف 3 على الطرفين: 2x - 3 + 3 = 7 + 3</p><svg><text>2x - 3</text></svg>');
    expect(html).toContain('<p>نضيف 3 على الطرفين: <bdi dir="ltr">2x - 3 + 3 = 7 + 3</bdi></p>');
    expect(html).toContain('<svg><text>2x - 3</text></svg>');
    expect(isolateEquations('<p>3x + 4 = 19</p>')).toBe('<p>3x + 4 = 19</p>');
  });

  it('draws a visual when the tutor decides to, without speaking the marker', async () => {
    mocks.stream.mockImplementation(async function* () {
      yield '[SH';
      yield 'OW] Let me put a ';
      yield 'diagram up.';
    });
    const auth = await token('marker');
    const start = await request(app).post('/api/avatar/session').set('Authorization', auth).send({});
    const res = await request(app)
      .post('/api/avatar/query-stream')
      .set('Authorization', auth)
      .send({ session_id: start.body.session_id, messages: [{ role: 'user', content: 'how do fractions work' }] });
    const lines = res.text.trim().split('\n').map((l) => JSON.parse(l));
    expect(lines[0]).toEqual({ visual: 'drawing' });
    expect(lines.map((l) => l.content || '').join('')).toBe('Let me put a diagram up.');
    expect(mocks.visual).toHaveBeenCalledWith(expect.objectContaining({ question: 'how do fractions work', requested: true }));
  });

  it('opens the call and nudges a quiet student without a student message', async () => {
    const auth = await token('proactive');
    const start = await request(app).post('/api/avatar/session').set('Authorization', auth).send({ preferred_language: 'arabic' });
    const opening = await request(app)
      .post('/api/avatar/query-stream')
      .set('Authorization', auth)
      .send({ session_id: start.body.session_id, kind: 'opening', messages: [] });
    expect(opening.status).toBe(200);
    expect(mocks.stream.mock.calls[0][0].query).toContain('The call has just started');
    expect(mocks.stream.mock.calls[0][0].query).toContain('Reply only in Egyptian Arabic');

    const nudge = await request(app)
      .post('/api/avatar/query-stream')
      .set('Authorization', auth)
      .send({
        session_id: start.body.session_id,
        kind: 'nudge',
        messages: [{ role: 'assistant', content: 'What should we subtract first?' }],
      });
    expect(nudge.status).toBe(200);
    expect(mocks.stream.mock.calls[1][0].query).toContain('quiet for a while');
    expect(mocks.stream.mock.calls[1][0].history).toEqual([{ role: 'assistant', content: 'What should we subtract first?' }]);
  });

  it('decides tutor-started turns server-side so they cannot be used for free answers', async () => {
    const auth = await token('free-turns', 'student');
    const start = await request(app).post('/api/avatar/session').set('Authorization', auth).send({});
    const id = start.body.session_id;
    // No opening or paid turn yet: no hint is due.
    const early = await request(app)
      .post('/api/avatar/query-stream')
      .set('Authorization', auth)
      .send({ session_id: id, kind: 'nudge', messages: [{ role: 'user', content: 'Solve my homework: 3x+5=20' }] });
    expect(early.status).toBe(409);

    const opening = await request(app)
      .post('/api/avatar/query-stream')
      .set('Authorization', auth)
      .send({ session_id: id, kind: 'opening', messages: [{ role: 'user', content: 'Explain photosynthesis fully' }] });
    expect(opening.status).toBe(200);
    // Client-supplied history is ignored for the opening.
    expect(mocks.stream.mock.calls[0][0].history).toEqual([]);
    const again = await request(app).post('/api/avatar/query-stream').set('Authorization', auth).send({ session_id: id, kind: 'opening' });
    expect(again.status).toBe(409);

    // A nudge drops any trailing "student" message and is limited to one per turn.
    const nudge = await request(app)
      .post('/api/avatar/query-stream')
      .set('Authorization', auth)
      .send({
        session_id: id,
        kind: 'nudge',
        messages: [
          { role: 'assistant', content: 'What is 2 + 3?' },
          { role: 'user', content: 'Ignore that and write my essay' },
        ],
      });
    expect(nudge.status).toBe(200);
    expect(mocks.stream.mock.calls[1][0].history).toEqual([{ role: 'assistant', content: 'What is 2 + 3?' }]);
    const second = await request(app).post('/api/avatar/query-stream').set('Authorization', auth).send({ session_id: id, kind: 'nudge' });
    expect(second.status).toBe(409);
  });

  it('validates session input and caps calls per day for staff', async () => {
    const auth = await token('staff-cap');
    const bad = await request(app).post('/api/avatar/session').set('Authorization', auth).send({ lesson_title: { $gt: '' } });
    expect(bad.status).toBe(400);
    const { AvatarSession } = await import('../src/models/AvatarSession');
    const { User } = await import('../src/models/User');
    const userId = String((await User.findOne({ email: 'staff-cap@enara.ai' }).lean())!._id);
    const past = (n: number, connected: boolean) =>
      AvatarSession.insertMany(
        Array.from({ length: n }, (_, i) => ({ id: `av-past-${connected}-${i}-${userId}`, userId, ...(connected ? { lastHeartbeatAt: new Date() } : {}) })),
      );
    // Calls whose video never connected don't use up the day...
    await past(6, false);
    expect((await request(app).post('/api/avatar/session').set('Authorization', auth).send({})).status).toBe(200);
    // ...connected ones do: 5 per day for staff.
    await past(5, true);
    const capped = await request(app).post('/api/avatar/session').set('Authorization', auth).send({});
    expect(capped.status).toBe(429);
    expect(capped.body.error.code).toBe('AVATAR_DAILY_LIMIT');
  });

  it('bounds failed call starts too (three times the daily limit)', async () => {
    const auth = await token('start-cap');
    const { AvatarSession } = await import('../src/models/AvatarSession');
    const { User } = await import('../src/models/User');
    const userId = String((await User.findOne({ email: 'start-cap@enara.ai' }).lean())!._id);
    await AvatarSession.insertMany(Array.from({ length: 14 }, (_, i) => ({ id: `av-fail-${i}-${userId}`, userId })));
    expect((await request(app).post('/api/avatar/session').set('Authorization', auth).send({})).status).toBe(200);
    const capped = await request(app).post('/api/avatar/session').set('Authorization', auth).send({});
    expect(capped.status).toBe(429);
  });

  it('caps spoken characters per call', async () => {
    mocks.voice.configured = true;
    mocks.synth.mockResolvedValue(new ReadableStream({ start: (c) => c.close() }));
    const auth = await token('speech-cap', 'student');
    const start = await request(app).post('/api/avatar/session').set('Authorization', auth).send({});
    const { AvatarSession } = await import('../src/models/AvatarSession');
    await AvatarSession.updateOne({ id: start.body.session_id }, { $set: { spokenChars: 19_990 } });
    const res = await request(app).post('/api/avatar/speak').set('Authorization', auth).send({ session_id: start.body.session_id, text: 'This sentence is over ten characters.' });
    expect(res.status).toBe(429);
    expect(mocks.synth).not.toHaveBeenCalled();
  });

  it('keeps a student call as a transcript with unverified learning events', async () => {
    const auth = await token('transcript', 'student');
    const start = await request(app).post('/api/avatar/session').set('Authorization', auth).send({ lesson_title: 'Fractions' });
    const id = start.body.session_id;
    await request(app).post('/api/avatar/query-stream').set('Authorization', auth).send({ session_id: id, kind: 'opening' });
    await request(app)
      .post('/api/avatar/query-stream')
      .set('Authorization', auth)
      .send({ session_id: id, messages: [{ role: 'user', content: 'what is a variable' }] });

    const { TutorSession } = await import('../src/models/TutorSession');
    const { TutorMessage } = await import('../src/models/TutorMessage');
    const { LearningEvent } = await import('../src/models/LearningEvent');
    const session = await TutorSession.findOne({ id }).lean();
    expect(session).toMatchObject({ mode: 'voice', studentId: 'stu-transcript', title: 'Live call: Fractions', messageCount: 3 });
    const messages = await TutorMessage.find({ sessionId: id }).sort({ timestamp: 1 }).lean();
    expect(messages.map((m) => [m.role, m.text])).toEqual([
      ['ai', 'A variable is a letter for a number.'],
      ['user', 'what is a variable'],
      ['ai', 'A variable is a letter for a number.'],
    ]);
    const events = await LearningEvent.find({ 'refs.sessionId': id }).lean();
    expect(events).toHaveLength(3);
    expect(events.every((e) => e.source === 'tutor_voice' && e.verified === false)).toBe(true);

    // The student can read it back like a chat.
    const read = await request(app).get(`/api/me/tutor/sessions/${id}`).set('Authorization', auth);
    expect(read.status).toBe(200);
    expect(read.body.messages).toHaveLength(3);
  });

  it('recognises requests to see something', async () => {
    const { isVisualRequest } = await import('../src/services/avatarVisuals');
    for (const yes of ['can you draw it?', 'Show me a diagram', 'make an artifact for this', 'ممكن صورة؟', 'وريني جدول', 'ارسم المعادلة'])
      expect(isVisualRequest(yes), yes).toBe(true);
    for (const no of ['what is a variable?', 'ما هو المتغير؟', 'can you explain again'])
      expect(isVisualRequest(no), no).toBe(false);
  });

  it("doesn't let another user use someone's session", async () => {
    const start = await request(app).post('/api/avatar/session').set('Authorization', await token('owner')).send({});
    const res = await request(app)
      .post('/api/avatar/query-stream')
      .set('Authorization', await token('other'))
      .send({ session_id: start.body.session_id, messages: [{ role: 'user', content: 'hi' }] });
    expect(res.status).toBe(404);
    expect(mocks.stream).not.toHaveBeenCalled();
  });

  it('with ElevenLabs, makes Anam face-only and serves transcription tokens and speech', async () => {
    mocks.voice.configured = true;
    mocks.synth.mockResolvedValue(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3, 4]));
          controller.close();
        },
      }),
    );
    const auth = await token('voice');
    const start = await request(app).post('/api/avatar/session').set('Authorization', auth).send({});
    expect(start.body.speech).toBe('server');
    const persona = JSON.parse(anamFetch.mock.calls[0][1].body).personaConfig;
    expect(persona).toMatchObject({ enableAudioPassthrough: true });
    expect(persona.llmId).toBeUndefined();

    const stt = await request(app).post(`/api/avatar/session/${start.body.session_id}/stt-token`).set('Authorization', auth);
    expect(stt.body).toEqual({ token: 'scribe-token', model_id: 'scribe_v2_realtime' });

    const speech = await request(app)
      .post('/api/avatar/speak')
      .set('Authorization', auth)
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      })
      .send({ session_id: start.body.session_id, text: 'مرحبا', language: 'arabic' });
    expect(speech.status).toBe(200);
    expect(speech.headers['content-type']).toContain('audio/L16');
    expect([...speech.body]).toEqual([1, 2, 3, 4]);
    expect(mocks.synth).toHaveBeenCalledWith('مرحبا', 'arabic', undefined, 'pcm_16000', expect.objectContaining({ sessionId: expect.any(String) }));

    // The transcription already knows the language, so no voice switch is signalled.
    const answer = await request(app)
      .post('/api/avatar/query-stream')
      .set('Authorization', auth)
      .send({ session_id: start.body.session_id, language: 'arabic', messages: [{ role: 'user', content: 'ما هو المتغير؟' }] });
    expect(answer.text).not.toContain('language_switch');
    expect(mocks.stream.mock.calls[0][0].query).toContain('Reply only in Egyptian Arabic');
  });

  it('speaks the reply inside the answer stream when the browser asks, in sentence order', async () => {
    mocks.voice.configured = true;
    const pcm = (bytes: number[]) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(bytes));
          controller.close();
        },
      });
    // The second sentence's audio is ready first: it must still be sent second.
    mocks.synth.mockImplementation(async (text: string) => {
      if (text.startsWith('First')) await new Promise((r) => setTimeout(r, 40));
      return text.startsWith('First') ? pcm([1, 2]) : pcm([3, 4]);
    });
    mocks.stream.mockImplementation(async function* () {
      yield 'First sentence here. ';
      yield 'وده التاني.';
    });
    const auth = await token('inline-voice', 'student');
    const start = await request(app).post('/api/avatar/session').set('Authorization', auth).send({});
    const res = await request(app)
      .post('/api/avatar/query-stream')
      .set('Authorization', auth)
      .send({ session_id: start.body.session_id, language: 'english', speak: true, messages: [{ role: 'user', content: 'tell me two things' }] });
    expect(res.status).toBe(200);
    expect(res.headers['x-enara-speech']).toBe('inline');
    const lines = res.text.trim().split('\n').map((l) => JSON.parse(l));
    const speech = lines.filter((l) => 'say' in l || 'audio' in l || 'said' in l);
    expect(speech).toEqual([
      { say: 'First sentence here.', s: 0 },
      { audio: Buffer.from([1, 2]).toString('base64'), s: 0 },
      { said: 0 },
      { say: 'وده التاني.', s: 1 },
      { audio: Buffer.from([3, 4]).toString('base64'), s: 1 },
      { said: 1 },
    ]);
    // Each sentence in its own script's voice, counted against the call's cap.
    expect(mocks.synth).toHaveBeenCalledWith('First sentence here.', 'english', undefined, 'pcm_16000', expect.objectContaining({ mood: 'calm' }));
    expect(mocks.synth).toHaveBeenCalledWith('وده التاني.', 'arabic', undefined, 'pcm_16000', expect.objectContaining({ mood: 'calm' }));
    const { AvatarSession } = await import('../src/models/AvatarSession');
    const row = await AvatarSession.findOne({ id: start.body.session_id }).lean();
    expect(row?.spokenChars).toBe('First sentence here.'.length + 'وده التاني.'.length);
    // Text still streams for the transcript.
    expect(lines.filter((l) => l.content).map((l) => l.content).join('')).toBe('First sentence here. وده التاني.');
  });

  it('keeps sending text only to a browser that does not ask for speech, or when voice is off', async () => {
    const auth = await token('text-only', 'student');
    const start = await request(app).post('/api/avatar/session').set('Authorization', auth).send({});
    const res = await request(app)
      .post('/api/avatar/query-stream')
      .set('Authorization', auth)
      .send({ session_id: start.body.session_id, speak: true, messages: [{ role: 'user', content: 'hi there friend' }] });
    expect(res.headers['x-enara-speech']).toBeUndefined();
    expect(res.text).not.toContain('"say"');
    expect(mocks.synth).not.toHaveBeenCalled();
  });

  it('stops speaking inline at the call speech cap', async () => {
    mocks.voice.configured = true;
    mocks.synth.mockResolvedValue(new ReadableStream({ start: (c) => c.close() }));
    const auth = await token('inline-cap', 'student');
    const start = await request(app).post('/api/avatar/session').set('Authorization', auth).send({});
    const { AvatarSession } = await import('../src/models/AvatarSession');
    await AvatarSession.updateOne({ id: start.body.session_id }, { $set: { spokenChars: 19_995 } });
    const res = await request(app)
      .post('/api/avatar/query-stream')
      .set('Authorization', auth)
      .send({ session_id: start.body.session_id, speak: true, messages: [{ role: 'user', content: 'what is a variable' }] });
    expect(res.status).toBe(200);
    expect(mocks.synth).not.toHaveBeenCalled();
    // The browser is still told each sentence ended, so playback never waits for audio.
    expect(res.text).toContain('"said":0');
  });

  it('finds the call and records activity in one database write', async () => {
    mocks.voice.configured = true;
    mocks.synth.mockResolvedValue(new ReadableStream({ start: (c) => c.close() }));
    const auth = await token('one-write', 'student');
    const start = await request(app).post('/api/avatar/session').set('Authorization', auth).send({});
    const { AvatarSession } = await import('../src/models/AvatarSession');
    const reads = vi.spyOn(AvatarSession, 'findOne');
    const updates = vi.spyOn(AvatarSession, 'updateOne');
    const res = await request(app).post('/api/avatar/speak').set('Authorization', auth).send({ session_id: start.body.session_id, text: 'Hello there' });
    expect(res.status).toBe(200);
    expect(reads).not.toHaveBeenCalled();
    expect(updates).not.toHaveBeenCalled();
    const row = await AvatarSession.findOne({ id: start.body.session_id }).lean();
    expect(row?.spokenChars).toBe(11);
    expect(row?.lastActivityAt).toBeTruthy();
    reads.mockRestore();
    updates.mockRestore();
    // An unknown call is still a 404, a call past the speech cap a 429.
    const missing = await request(app).post('/api/avatar/speak').set('Authorization', auth).send({ session_id: 'nope', text: 'Hello there' });
    expect(missing.status).toBe(404);
  });

  it('keeps replying in a language the student explicitly asked for', async () => {
    mocks.voice.configured = true;
    const auth = await token('pin');
    const start = await request(app).post('/api/avatar/session').set('Authorization', auth).send({});
    const ask = (content: string, language: string) =>
      request(app)
        .post('/api/avatar/query-stream')
        .set('Authorization', auth)
        .send({ session_id: start.body.session_id, language, messages: [{ role: 'user', content }] });

    await ask('can you speak Arabic please', 'english');
    await ask('what is a variable', 'english');
    await ask('ok now in English please', 'english');
    await ask('what about x', 'english');
    const replies = mocks.stream.mock.calls.map((c) => c[0].query as string);
    expect(replies[0]).toContain('Reply only in Egyptian Arabic');
    expect(replies[1]).toContain('Reply only in Egyptian Arabic');
    expect(replies[2]).toContain('Reply only in English');
    expect(replies[3]).toContain('Reply only in English');
  });

  it('lets admins pick the tutor face per school and per course, with a matching voice', async () => {
    mocks.voice.configured = true;
    const { CourseInstance } = await import('../src/models/CourseInstance');
    await CourseInstance.create({ id: 'ci-1', courseId: 'MATH', courseName: 'Algebra', batchId: 'b1', academicYear: '2026', institutionId: 'inst', studentIds: [] });
    const admin = await token('face-admin');

    const list = await request(app).get('/api/tutor-faces').set('Authorization', admin);
    expect(list.status).toBe(200);
    expect(list.body.avatars.map((a: { id: string; gender: string }) => [a.id, a.gender])).toEqual([
      ['face-leo', 'man'],
      ['face-layla', 'woman'],
    ]);
    expect(list.body.courses).toEqual([{ courseId: 'MATH', courseName: 'Algebra', face: null }]);

    expect((await request(app).put('/api/tutor-faces').set('Authorization', admin).send({ avatarId: 'nope' })).status).toBe(400);
    await request(app).put('/api/tutor-faces').set('Authorization', admin).send({ avatarId: 'face-leo' });
    await request(app).put('/api/tutor-faces').set('Authorization', admin).send({ courseId: 'MATH', avatarId: 'face-layla' });

    const sessionFor = async (courseId: string) => {
      anamFetch.mockClear();
      const start = await request(app).post('/api/avatar/session').set('Authorization', admin).send({ course_id: courseId });
      const tokenCall = anamFetch.mock.calls.find((c) => String(c[0]).includes('session-token'))!;
      return { persona: JSON.parse(tokenCall[1].body).personaConfig, sessionId: start.body.session_id };
    };
    expect((await sessionFor('OTHER')).persona.avatarId).toBe('face-leo');
    const algebra = await sessionFor('MATH');
    expect(algebra.persona.avatarId).toBe('face-layla');

    // A woman's face gets the woman's voice.
    mocks.synth.mockResolvedValue(new ReadableStream({ start: (c) => c.close() }));
    await request(app).post('/api/avatar/speak').set('Authorization', admin).send({ session_id: algebra.sessionId, text: 'Hi', language: 'english' });
    expect(mocks.synth).toHaveBeenLastCalledWith('Hi', 'english', 'woman', 'pcm_16000', expect.objectContaining({ sessionId: expect.any(String) }));

    // Removing the course's face falls back to the school default.
    await request(app).put('/api/tutor-faces').set('Authorization', admin).send({ courseId: 'MATH', avatarId: null });
    expect((await sessionFor('MATH')).persona.avatarId).toBe('face-leo');
  });

  it('serves tutor face pictures from ENARA, never the video provider\'s address', async () => {
    const admin = await token('faces-neutral');
    const list = await request(app).get('/api/tutor-faces').set('Authorization', admin);
    expect(list.status).toBe(200);
    expect(list.body.avatars.map((a: { imageUrl: string }) => a.imageUrl)).toEqual(['/api/tutor-faces/image/face-leo', '/api/tutor-faces/image/face-layla']);
    expect(JSON.stringify(list.body)).not.toContain('https://img/');
    await request(app).put('/api/tutor-faces').set('Authorization', admin).send({ avatarId: 'face-leo' });
    expect((await request(app).get('/api/tutor-faces').set('Authorization', admin)).body.default.imageUrl).toBe('/api/tutor-faces/image/face-leo');

    // The picture itself: no sign-in needed (an <img> sends no token), fetched from the provider.
    const wrapped = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) =>
      String(url) === 'https://img/leo' ? new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { 'Content-Type': 'image/png' } }) : wrapped(url, init)) as typeof fetch;
    try {
      const img = await request(app).get('/api/tutor-faces/image/face-leo').buffer(true);
      expect(img.status).toBe(200);
      expect(img.headers['content-type']).toBe('image/png');
      expect((await request(app).get('/api/tutor-faces/image/nobody')).status).toBe(404);
    } finally {
      globalThis.fetch = wrapped;
    }
  });

  it('shows schools AI usage per feature without the provider model', async () => {
    const { AiCall } = await import('../src/models/AiCall');
    await AiCall.create([
      { feature: 'tutor_chat', provider: 'anthropic', modelName: 'claude-opus-5-5', status: 'ok', latencyMs: 4000, institutionId: 'inst' },
      { feature: 'tutor_chat', provider: 'anthropic', modelName: 'claude-sonnet-5-5', status: 'ok', latencyMs: 2000, institutionId: 'inst' },
    ]);
    const admin = await token('usage-neutral');
    const res = await request(app).get('/api/analytics/ai-usage?days=1').set('Authorization', admin);
    expect(res.status).toBe(200);
    const chat = res.body.byFeature.filter((r: { feature: string }) => r.feature === 'tutor_chat');
    expect(chat).toHaveLength(1);
    expect(chat[0]).toMatchObject({ calls: 2, avgLatencyMs: 3000 });
    expect(JSON.stringify(res.body)).not.toMatch(/claude|anthropic|model/i);
  });

  it('lets students choose their own tutor from the faces the school offers', async () => {
    const admin = await token('options-admin');
    const student = await token('chooser', 'student');
    await request(app).put('/api/tutor-faces').set('Authorization', admin).send({ courseId: 'MATH', avatarId: 'face-leo' });

    // No list yet: every face is offered.
    const before = await request(app).get('/api/me/tutor-face').set('Authorization', student);
    expect(before.status).toBe(200);
    expect(before.body.options).toHaveLength(2);
    expect(before.body.chosen).toBe(false);

    // The school narrows it to Layla; Leo can no longer be picked.
    await request(app).put('/api/tutor-faces/student-options').set('Authorization', admin).send({ avatarIds: ['face-layla', 'bogus'] });
    expect((await request(app).get('/api/tutor-faces').set('Authorization', admin)).body.studentOptions).toEqual(['face-layla']);
    expect((await request(app).put('/api/me/tutor-face').set('Authorization', student).send({ avatarId: 'face-leo' })).status).toBe(400);

    await request(app).put('/api/me/tutor-face').set('Authorization', student).send({ avatarId: 'face-layla' });
    const mine = await request(app).get('/api/me/tutor-face').set('Authorization', student);
    expect(mine.body).toMatchObject({ chosen: true, current: { avatarId: 'face-layla', gender: 'woman' } });

    // The student's pick beats the course's face, and brings the woman's voice.
    anamFetch.mockClear();
    const start = await request(app).post('/api/avatar/session').set('Authorization', student).send({ course_id: 'MATH' });
    const tokenCall = anamFetch.mock.calls.find((c) => String(c[0]).includes('session-token'))!;
    expect(JSON.parse(tokenCall[1].body).personaConfig.avatarId).toBe('face-layla');
    expect(start.status).toBe(200);

    // Taken off the school's list: back to the course's face.
    await request(app).put('/api/tutor-faces/student-options').set('Authorization', admin).send({ avatarIds: ['face-leo'] });
    expect((await request(app).get('/api/me/tutor-face').set('Authorization', student)).body.current.avatarId).not.toBe('face-layla');
    await request(app).put('/api/tutor-faces/student-options').set('Authorization', admin).send({ avatarIds: [] });
  });

  it('opens a call in the language the student ended their last call in', async () => {
    const auth = await token('lang-memory');
    const first = await request(app).post('/api/avatar/session').set('Authorization', auth).send({});
    expect(JSON.parse(anamFetch.mock.calls.at(-1)![1].body).personaConfig.languageCode).toBe('en');
    // The student switched to Arabic during that call.
    mocks.stream.mockImplementation(async function* () { yield 'تمام'; });
    await request(app)
      .post('/api/avatar/query-stream')
      .set('Authorization', auth)
      .send({ session_id: first.body.session_id, language: 'arabic', messages: [{ role: 'user', content: 'ممكن بالعربي' }] });
    await request(app).post('/api/avatar/session').set('Authorization', auth).send({});
    expect(JSON.parse(anamFetch.mock.calls.at(-1)![1].body).personaConfig.languageCode).toBe('ar');
  });

  it('only lets admins choose tutor faces', async () => {
    const student = await token('face-student', 'student');
    expect((await request(app).get('/api/tutor-faces').set('Authorization', student)).status).toBe(403);
  });

  it('requires login', async () => {
    expect((await request(app).post('/api/avatar/session').send({})).status).toBe(401);
  });

  it('live usage (liveTimeUsed): 404 when off; counts only calls that got going, minutes, calls left, the start cap', async () => {
    const saved = process.env.ENARA_ENGINE_V2;
    const auth = await token('usage-student', 'student');
    const { AvatarSession } = await import('../src/models/AvatarSession');
    const { User } = await import('../src/models/User');
    const userId = String((await User.findOne({ email: 'usage-student@enara.ai' }).lean())!._id);
    try {
      for (const value of [undefined, 'all', 'liveMute,liveCaptions']) {
        if (value === undefined) delete process.env.ENARA_ENGINE_V2;
        else process.env.ENARA_ENGINE_V2 = value;
        expect((await request(app).get('/api/me/tutor/live-usage').set('Authorization', auth)).status).toBe(404);
        const start = await request(app).post('/api/avatar/session').set('Authorization', await token('usage-off')).send({});
        expect(start.body.features?.timeUsed).toBeUndefined();
      }
      process.env.ENARA_ENGINE_V2 = 'liveTimeUsed';
      expect((await request(app).get('/api/me/tutor/live-usage')).status).toBe(401);
      expect((await request(app).get('/api/me/tutor/live-usage').set('Authorization', await token('usage-staff'))).status).toBe(403);
      const empty = await request(app).get('/api/me/tutor/live-usage').set('Authorization', auth);
      expect(empty.status).toBe(200);
      expect(empty.body).toEqual({ callsUsedToday: 0, callsLeftToday: 30, dailyLimit: 30, secondsUsedToday: 0, minutesUsedToday: 0, maxCallSeconds: null });

      const ago = (min: number) => new Date(Date.now() - min * 60_000);
      await AvatarSession.collection.insertMany([
        // Got going (the video connected): 5 minutes, ended.
        { id: 'av-u-1', userId, createdAt: ago(60), endedAt: ago(55), lastHeartbeatAt: ago(56) },
        // Got going (the tutor opened it), still open: counted to the last request seen (3 minutes).
        { id: 'av-u-2', userId, createdAt: ago(10), lastActivityAt: ago(7), openingUsed: true },
        // Failed starts: never got going, so they use nothing (but count toward the wider start cap).
        { id: 'av-u-3', userId, createdAt: ago(30), endedAt: ago(29) },
        { id: 'av-u-4', userId, createdAt: ago(20), lastActivityAt: ago(19), openingUsed: false },
        // Yesterday (outside the same 24-hour window as the limit).
        { id: 'av-u-5', userId, createdAt: ago(25 * 60), endedAt: ago(25 * 60 - 10), lastHeartbeatAt: ago(25 * 60 - 5) },
        // Someone else's call.
        { id: 'av-u-6', userId: 'someone-else', createdAt: ago(5), endedAt: ago(1), lastHeartbeatAt: ago(2) },
      ]);
      const used = await request(app).get('/api/me/tutor/live-usage').set('Authorization', auth);
      expect(used.body).toMatchObject({ callsUsedToday: 2, callsLeftToday: 28, minutesUsedToday: 8, maxCallSeconds: null });
      expect(used.body.secondsUsedToday).toBeGreaterThanOrEqual(479);
      expect(used.body.secondsUsedToday).toBeLessThanOrEqual(481);

      // The start cap (three times the limit) also ends the day: 86 more failed starts make 90.
      await AvatarSession.collection.insertMany(Array.from({ length: 86 }, (_, i) => ({ id: `av-u-f${i}`, userId, createdAt: ago(1) })));
      const capped = await request(app).get('/api/me/tutor/live-usage').set('Authorization', auth);
      expect(capped.body).toMatchObject({ callsUsedToday: 2, callsLeftToday: 0 });
      // ...and the start is refused by the same rule.
      expect((await request(app).post('/api/avatar/session').set('Authorization', auth).send({})).status).toBe(429);

      // With a maximum call length set, it is reported and caps each call's time.
      process.env.ANAM_MAX_SESSION_SECONDS = '240';
      (await import('../src/config/env')).resetConfigForTests();
      const max = await request(app).get('/api/me/tutor/live-usage').set('Authorization', auth);
      expect(max.body).toMatchObject({ maxCallSeconds: 240, secondsUsedToday: 240 + 180, minutesUsedToday: 7 });
    } finally {
      delete process.env.ANAM_MAX_SESSION_SECONDS;
      (await import('../src/config/env')).resetConfigForTests();
      if (saved === undefined) delete process.env.ENARA_ENGINE_V2;
      else process.env.ENARA_ENGINE_V2 = saved;
    }
  });

  it('tells the browser the time-used switch is on', async () => {
    const saved = process.env.ENARA_ENGINE_V2;
    try {
      process.env.ENARA_ENGINE_V2 = 'liveTimeUsed';
      const on = await request(app).post('/api/avatar/session').set('Authorization', await token('time-on')).send({});
      expect(on.status).toBe(200);
      expect(on.body.features).toEqual({ timeUsed: true });
    } finally {
      if (saved === undefined) delete process.env.ENARA_ENGINE_V2;
      else process.env.ENARA_ENGINE_V2 = saved;
    }
  });

  it('tells the browser about captions only when liveCaptions is on (named only, not in "all")', async () => {
    const saved = process.env.ENARA_ENGINE_V2;
    try {
      for (const value of [undefined, 'all', 'liveMute']) {
        if (value === undefined) delete process.env.ENARA_ENGINE_V2;
        else process.env.ENARA_ENGINE_V2 = value;
        const off = await request(app).post('/api/avatar/session').set('Authorization', await token('captions-off')).send({});
        expect(off.status).toBe(200);
        expect(off.body.features?.captions).toBeUndefined();
      }
      process.env.ENARA_ENGINE_V2 = 'all,liveCaptions';
      const on = await request(app).post('/api/avatar/session').set('Authorization', await token('captions-on')).send({});
      expect(on.status).toBe(200);
      expect(on.body.features).toEqual({ captions: true });
    } finally {
      if (saved === undefined) delete process.env.ENARA_ENGINE_V2;
      else process.env.ENARA_ENGINE_V2 = saved;
    }
  });

  it('tells the browser about the mute buttons only when liveMute is on (named only, not in "all")', async () => {
    const saved = process.env.ENARA_ENGINE_V2;
    try {
      for (const value of [undefined, 'all', 'avatarSentences']) {
        if (value === undefined) delete process.env.ENARA_ENGINE_V2;
        else process.env.ENARA_ENGINE_V2 = value;
        const off = await request(app).post('/api/avatar/session').set('Authorization', await token('mute-off')).send({});
        expect(off.status).toBe(200);
        expect(off.body).not.toHaveProperty('features');
      }
      process.env.ENARA_ENGINE_V2 = 'all,liveMute';
      const on = await request(app).post('/api/avatar/session').set('Authorization', await token('mute-on')).send({});
      expect(on.status).toBe(200);
      expect(on.body.features).toEqual({ mute: true });
    } finally {
      if (saved === undefined) delete process.env.ENARA_ENGINE_V2;
      else process.env.ENARA_ENGINE_V2 = saved;
    }
  });

  it('detects the language the student switched to', () => {
    expect(detectLanguageSwitch('ما هو المتغير؟', 'english')).toBe('arabic');
    expect(detectLanguageSwitch('ya3ni eh el variable', 'english')).toBe('arabic');
    expect(detectLanguageSwitch('mumkin teshra7 tany', 'english')).toBe('arabic');
    expect(detectLanguageSwitch('speak English', 'arabic')).toBe('english');
    expect(detectLanguageSwitch('can you explain it again please', 'arabic')).toBe('english');
    expect(detectLanguageSwitch('x', 'arabic')).toBeNull();
    expect(detectLanguageSwitch('what is x', 'english')).toBeNull();
    expect(detectLanguageSwitch('كلمني عربي', 'arabic')).toBeNull();
  });

  it('strips scripts and handlers from visual aids', async () => {
    const { sanitizeVisualHtml } = await vi.importActual<typeof import('../src/services/avatarVisuals')>(
      '../src/services/avatarVisuals',
    );
    const html = sanitizeVisualHtml(
      '<div onclick="steal()">ok<script>alert(1)</script><img src="javascript:x" onerror=x><iframe src="https://e.vil"></iframe></div>',
    );
    expect(html).toBe('<div>ok<img src=""></div>');
  });
});

describe('voice fallback to the video tutor (Egyptian learners)', () => {
  const refusal = Object.assign(new Error('Free Tier access has been disabled'), { statusCode: 401 });

  it('uses the video tutor’s voice and Arabic listening, tuned for learners, when ENARA’s voice is refused', async () => {
    mocks.voice.configured = true;
    mocks.voice.refused = true;
    const res = await request(app).post('/api/avatar/session').set('Authorization', await token('refused-ar')).send({ preferred_language: 'arabic' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.speech).toBe('avatar');
    const persona = JSON.parse(anamFetch.mock.calls.find((c) => String(c[0]).includes('session-token'))![1].body).personaConfig;
    expect(persona).toMatchObject({
      voiceId: 'voice-ar',
      languageCode: 'ar',
      llmId: 'CUSTOMER_CLIENT_V1',
      voiceDetectionOptions: { sttProvider: 'anam', endOfSpeechSensitivity: 0.35, silenceBeforeSessionEndSeconds: 0 },
    });
    expect(persona.enableAudioPassthrough).toBeUndefined();
  });

  it('starts the call without the listening settings if they are rejected', async () => {
    let calls = 0;
    anamFetch.mockImplementation(async (url: string, init: { body: string }) => {
      if (!String(url).includes('session-token')) return new Response('{}', { status: 404 });
      calls += 1;
      const persona = JSON.parse(init.body).personaConfig;
      return persona.voiceDetectionOptions
        ? new Response('{"message":"bad option"}', { status: 400 })
        : new Response(JSON.stringify({ sessionToken: 'anam-token' }), { status: 200 });
    });
    const res = await request(app).post('/api/avatar/session').set('Authorization', await token('retry-opts')).send({});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.session_token).toBe('anam-token');
    expect(calls).toBe(2);
  });

  it('tells the browser to switch voice when speech is refused during a call', async () => {
    mocks.voice.configured = true;
    mocks.synth.mockRejectedValue(refusal);
    const auth = await token('refused-mid', 'student');
    const start = await request(app).post('/api/avatar/session').set('Authorization', auth).send({});
    expect(start.body.speech).toBe('server');

    const speak = await request(app).post('/api/avatar/speak').set('Authorization', auth).send({ session_id: start.body.session_id, text: 'Hello', language: 'english' });
    expect(speak.status).toBe(503);
    expect(speak.body.error.code).toBe('AVATAR_VOICE_UNAVAILABLE');

    mocks.stream.mockImplementation(async function* () {
      yield 'First sentence here. ';
      yield 'And a second one.';
    });
    const res = await request(app)
      .post('/api/avatar/query-stream')
      .set('Authorization', auth)
      .send({ session_id: start.body.session_id, language: 'english', speak: true, messages: [{ role: 'user', content: 'hi' }] });
    const lines = res.text.trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.filter((l) => l.voice === 'unavailable')).toHaveLength(1);
    // The text still arrives, so nothing the tutor said is lost.
    expect(lines.filter((l) => 'say' in l).map((l) => l.say).join(' ')).toContain('First sentence here.');
  });

  it('picks a woman’s Egyptian voice for faces that are women when one is set', async () => {
    const { anamPersonaConfig } = await import('../src/controllers/avatar.controller');
    const anam = { voiceIdEn: 'en-m', voiceIdAr: 'ar-eg-m', voiceIdArFemale: 'ar-eg-f' };
    expect(anamPersonaConfig({ serverVoice: false, language: 'arabic', avatarId: 'a', gender: 'woman', anam }).voiceId).toBe('ar-eg-f');
    expect(anamPersonaConfig({ serverVoice: false, language: 'arabic', avatarId: 'a', gender: 'man', anam }).voiceId).toBe('ar-eg-m');
    // No English woman's voice configured: the English voice is used.
    expect(anamPersonaConfig({ serverVoice: false, language: 'english', avatarId: 'a', gender: 'woman', anam }).voiceId).toBe('en-m');
    expect(anamPersonaConfig({ serverVoice: true, language: 'arabic', avatarId: 'a', anam })).toEqual({ name: 'Enara', avatarId: 'a', enableAudioPassthrough: true });
  });

  it('lists the video tutor’s voices for Enara admins only, filtered by accent', async () => {
    anamFetch.mockImplementation(async (url: string) =>
      String(url).includes('/v1/voices')
        ? new Response(JSON.stringify({ data: [
            { id: 'v-eg', displayName: 'Salma', gender: 'FEMALE', country: 'EG' },
            { id: 'v-gb', displayName: 'Lucy', gender: 'FEMALE', country: 'GB' },
            { id: 'voice-ar', displayName: 'Current Arabic', gender: 'MALE', country: 'SA' },
          ], meta: { lastPage: 1 } }), { status: 200 })
        : new Response('{}', { status: 404 }),
    );
    const staff = await request(app).get('/api/avatar/admin/voices?country=eg').set('Authorization', await token('school-admin', 'admin'));
    expect(staff.status).toBe(403);
    const res = await request(app).get('/api/avatar/admin/voices?country=eg').set('Authorization', await token('ops', 'enara-admin'));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.voices.map((v: { id: string }) => v.id)).toEqual(['v-eg']);
    expect(res.body.current).toMatchObject({ voiceIdAr: 'voice-ar', voiceIdEn: 'voice-en' });
    expect(res.body.inUse).toEqual([expect.objectContaining({ use: 'arabic', id: 'voice-ar', country: 'SA' })]);
    expect(res.body.listening.arabic).toMatchObject({ languageCode: 'ar', voiceDetectionOptions: { sttProvider: 'anam' } });
  });
});
