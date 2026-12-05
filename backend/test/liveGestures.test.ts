// avatarGestures (owner go, 5 Dec 2026): the tutor's [g:NAME] tags are removed from the stream before anything is shown,
// stored, spoken or sent to speech (even split across chunks), the code rules pick each sentence's final gesture, and the
// label goes with each spoken sentence. Switch off: today's reply, no tag instruction, no gesture field.
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GESTURE_PROMPT, GESTURES, GestureTagFilter, LiveGestures, isShortSentence, planGesture, ruleGesture, liveAvatarSpeakBody } from '../src/services/liveGestures';

const TAG = /\[\s*g\s*:|\[\s*g\s*$|\bg:(listen|explain|emphasis|count|point|ask|praise|encourage)\b/i;

/** Feeds the text in the given pieces and returns what the filter let through. */
function run(pieces: string[]): { out: string; f: GestureTagFilter } {
  const f = new GestureTagFilter();
  let out = '';
  for (const p of pieces) out += f.push(p);
  out += f.end();
  return { out, f };
}
/** Every way of cutting the text in two, and in single characters. */
function cuts(text: string): string[][] {
  const all: string[][] = [[text], [...text]];
  for (let i = 1; i < text.length; i++) all.push([text.slice(0, i), text.slice(i)]);
  return all;
}

describe('GestureTagFilter: tags never get through, however the chunks are cut', () => {
  it('English and Arabic, tag at the start and between sentences, every two-piece cut and character by character', () => {
    const cases: [string, string, (string | null)[]][] = [
      ['[g:explain] Plants make food. [g:ask] What do they need?', ' Plants make food.  What do they need?', ['explain', 'ask']],
      ['[g:praise] أحسنت، إجابتك صحيحة. [g:encourage] حاول مرة أخرى.', ' أحسنت، إجابتك صحيحة.  حاول مرة أخرى.', ['praise', 'encourage']],
      ['[G: Count ] First, add. Then divide.', ' First, add. Then divide.', ['count']],
      ['[SHOW] [g:point] Look at the board.', '[SHOW]  Look at the board.', ['point']],
      ['[[assess verdict=CORRECT]]\n[g:praise] Well done!', '[[assess verdict=CORRECT]]\n Well done!', ['praise']],
    ];
    for (const [text, clean, labels] of cases) {
      for (const pieces of cuts(text)) {
        const { out, f } = run(pieces);
        expect(out, JSON.stringify(pieces)).toBe(clean);
        expect(out).not.toMatch(TAG);
        expect(f.clean).toBe(clean);
        expect(f.tags.map((t) => t.label)).toEqual(labels);
      }
    }
  });

  it('no tag: the text passes unchanged, a plain "[" too', () => {
    for (const text of ['Hello there. How are you?', 'Arrays use a[0] and [1, 2].', 'السلام عليكم [مرحبا]', 'A list [', 'x [ g']) {
      for (const pieces of cuts(text)) {
        const { out, f } = run(pieces);
        expect(out, JSON.stringify(pieces)).toBe(text === 'x [ g' ? 'x ' : text); // "[ g" at the very end may only be an unfinished tag
        expect(f.tags).toEqual([]);
      }
    }
  });

  it('bad tags: an unknown or translated name, a broken or unfinished tag are removed and count as missing', () => {
    const cases: [string, string][] = [
      ['[g:dance] Hello.', ' Hello.'],
      ['[g:شرح] مرحبا.', ' مرحبا.'],
      ['[g:explain Hello.', 'Hello.'],
      ['Hello. [g:expl', 'Hello. '],
      ['Hello. [g:', 'Hello. '],
      ['Hello. [g', 'Hello. '],
    ];
    for (const [text, clean] of cases) {
      for (const pieces of cuts(text)) {
        const { out, f } = run(pieces);
        expect(out, JSON.stringify(pieces)).toBe(clean);
        expect(f.tags.every((t) => t.label === null)).toBe(true);
      }
    }
  });
});

describe('the gesture rules (gestures.py plan)', () => {
  it('rules first: question, enumeration, board reference, praise; then the model tag; missing or unknown -> explain', () => {
    expect(ruleGesture('ما قيمة سين؟')?.gesture).toBe('ask');
    expect(ruleGesture('What is 6 times 4?')?.gesture).toBe('ask');
    expect(ruleGesture('أولًا نطرح اثنين، ثانيًا نقسم على ثلاثة.')?.gesture).toBe('count');
    expect(ruleGesture('First, subtract three from both sides.')?.gesture).toBe('count');
    expect(ruleGesture('الخطوة الأولى هي أن تطرح ثلاثة من الطرفين.')?.gesture).toBe('count');
    expect(ruleGesture('انظر إلى المعادلة على السبورة.')?.gesture).toBe('point');
    expect(ruleGesture('Look at the diagram on the screen.')?.gesture).toBe('point');
    expect(ruleGesture('أحسنت، إجابتك صحيحة تمامًا.')?.gesture).toBe('praise');
    expect(ruleGesture('Well done, that is exactly right.')?.gesture).toBe('praise');
    expect(ruleGesture('Excellent effort, but try again.')).toBeNull(); // praise words next to "try"
    expect(ruleGesture('Plants make food from sunlight.')).toBeNull();
    expect(planGesture('Plants make their food from sunlight.', 'emphasis', null, '').gesture).toBe('emphasis');
    expect(planGesture('Plants make their food from sunlight.', null, null, '')).toMatchObject({ gesture: 'explain', rule: 'invalid / missing tag' });
    expect(planGesture('What do plants need to make food?', 'explain', null, '').gesture).toBe('ask'); // the rule wins
  });

  it('point needs the board: in the sentence or the student turn before it, else explain', () => {
    expect(planGesture('This green part catches the sunlight.', 'point', null, '')).toMatchObject({ gesture: 'explain', rule: 'point needs board' });
    expect(planGesture('This green part catches the sunlight.', 'point', null, 'Can you show me a picture of a leaf?').gesture).toBe('point');
    expect(planGesture('تدخل هذه المكونات إلى الأوراق.', 'point', null, 'أرني رسمًا يوضح ذلك').gesture).toBe('point');
    expect(planGesture('ضوء الشمس هو النار.', 'point', null, 'لم أفهم.').gesture).toBe('explain');
  });

  it('no repeat of count or point; very short sentences explain', () => {
    expect(planGesture('Second, divide both sides by two.', 'count', 'count', '')).toMatchObject({ gesture: 'explain', rule: 'no repeat (count right after count)' });
    expect(planGesture('Look at the board again, please.', 'point', 'point', '').gesture).toBe('explain');
    expect(planGesture('Ask yourself what changes when it freezes.', 'emphasis', 'emphasis', '').gesture).toBe('emphasis'); // only count and point
    expect(isShortSentence('Yes!')).toBe(true);
    expect(isShortSentence('أحسنت!')).toBe(true);
    expect(isShortSentence('Not quite.')).toBe(false);
    expect(planGesture('Okay?', 'ask', null, '')).toMatchObject({ gesture: 'explain', rule: 'short' });
    expect(planGesture('Not quite.', 'encourage', null, '').gesture).toBe('encourage');
  });

  it('a reply from the planner table (demo text, fusha): the same final labels', () => {
    const g = new LiveGestures('');
    const reply = [
      ['explain', 'اليوم سنتعلّم كيف نحلّ معادلة بسيطة.'],
      ['point', 'انظر إلى المعادلة على السبورة: ثلاثة س زائد اثنين يساوي أحد عشر.'],
      ['count', 'أولًا نطرح اثنين، ثانيًا نقسم على ثلاثة.'],
      ['emphasis', 'تذكّر: ما نفعله في طرف نفعله في الطرف الآخر.'],
      ['ask', 'إذن، كم تساوي س في رأيك؟'],
      ['praise', 'أحسنت، إجابتك صحيحة تمامًا.'],
      ['encourage', 'لا بأس إن أخطأت، حاول مرة أخرى.'],
      ['listen', 'والآن دورك، أنا أستمع إليك.'],
    ];
    const text = reply.map(([t, s]) => `[g:${t}] ${s}`).join(' ');
    const f = new GestureTagFilter(); // as LiveGestures.wrap does
    // @ts-expect-error test access: the filter LiveGestures keeps for the stream
    g.sources.unshift({ filter: f, cursor: 0, lastAt: -1 });
    f.push(text); f.end();
    expect(reply.map(([, s]) => g.next(s))).toEqual(reply.map(([t]) => t));
  });

  it('a sentence cut early (the first phrase at a comma) keeps its gesture; text the model did not write explains', async () => {
    const g = new LiveGestures('');
    async function* model() { yield '[g:pra'; yield 'ise] Great job, Ahmed, you got it. '; yield '[g:ask] Can you try 7 times 9?'; }
    let all = ''; for await (const c of g.wrap(model())) all += c;
    expect(all).not.toMatch(TAG);
    expect(g.next('Great job,')).toBe('praise');
    expect(g.next('Ahmed, you got it.')).toBe('praise');
    expect(g.next('Look at the picture.')).toBe('point'); // not in the model's text: no tag; the rule decides
    expect(g.next('Can you try 7 times 9?')).toBe('ask');
    expect(g.next('Sorry, I could not answer that just now.')).toBe('explain');
  });

  it('the gateway\'s POST /api/speak body, exactly: switch on {room, clip, gesture, secs?}; off today\'s {room, clip}', () => {
    // On: the gesture always present (missing or unknown -> explain), the clip the gesture's expression unless one is given.
    expect(JSON.stringify(liveAvatarSpeakBody({ room: 'av-r1', gesture: 'praise' }, true))).toBe('{"room":"av-r1","clip":"avx:praise","gesture":"praise"}');
    expect(liveAvatarSpeakBody({ room: 'av-r1', gesture: 'encourage', secs: 3 }, true)).toEqual({ room: 'av-r1', clip: 'avx:enc', gesture: 'encourage', secs: 3 });
    expect(liveAvatarSpeakBody({ room: 'av-r1', gesture: 'ask', expr: 'focus' }, true)).toEqual({ room: 'av-r1', clip: 'avx:focus', gesture: 'ask' });
    expect(liveAvatarSpeakBody({ room: 'av-r1', gesture: 'dance' }, true)).toEqual({ room: 'av-r1', clip: 'avx:focus', gesture: 'explain' });
    expect(liveAvatarSpeakBody({ room: 'av-r1' }, true)).toEqual({ room: 'av-r1', clip: 'avx:focus', gesture: 'explain' });
    for (const g of GESTURES) {
      const b = liveAvatarSpeakBody({ room: 'av-x', gesture: g, secs: 8 }, true);
      expect(Object.keys(b)).toEqual(['room', 'clip', 'gesture', 'secs']);
      expect(b.gesture).toBe(g);
      expect(b.clip).toMatch(/^avx:(empathy|focus|curious|praise|enc)$/);
    }
    // Off: no gesture field, the clip as today.
    expect(JSON.stringify(liveAvatarSpeakBody({ room: 'av-r1', gesture: 'praise' }, false))).toBe('{"room":"av-r1","clip":"avx"}');
    expect(liveAvatarSpeakBody({ room: 'av-r1', expr: 'praise', secs: 1 }, false)).toEqual({ room: 'av-r1', clip: 'avx:praise', secs: 1 });
    // The switch itself decides by default (off unless named).
    const prev = process.env.ENARA_ENGINE_V2;
    process.env.ENARA_ENGINE_V2 = 'all';
    expect(liveAvatarSpeakBody({ room: 'av-r1', gesture: 'ask' })).toEqual({ room: 'av-r1', clip: 'avx' });
    process.env.ENARA_ENGINE_V2 = 'avatarGestures';
    expect(liveAvatarSpeakBody({ room: 'av-r1', gesture: 'ask' })).toEqual({ room: 'av-r1', clip: 'avx:curious', gesture: 'ask' });
    if (prev === undefined) delete process.env.ENARA_ENGINE_V2; else process.env.ENARA_ENGINE_V2 = prev;
    // Refused: a room that is not av-..., secs outside 1-8, a bad expression.
    expect(() => liveAvatarSpeakBody({ room: 'r1', gesture: 'ask' }, true)).toThrow(RangeError);
    expect(() => liveAvatarSpeakBody({ room: 'av-r1', secs: 0 }, true)).toThrow(RangeError);
    expect(() => liveAvatarSpeakBody({ room: 'av-r1', secs: 9 }, true)).toThrow(RangeError);
    expect(() => liveAvatarSpeakBody({ room: 'av-r1', expr: 'Praise!' }, true)).toThrow(RangeError);
  });

  it('the prompt names the 8 and the tag form', () => {
    for (const n of GESTURES) expect(GESTURE_PROMPT).toContain(`- ${n}:`);
    expect(GESTURE_PROMPT).toContain('[g:NAME]');
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The live call (POST /api/avatar/query-stream), the model a stand-in that writes tags split across chunks.

const mocks = vi.hoisted(() => ({ stream: vi.fn(), synth: vi.fn() }));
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
  mongo = await MongoMemoryServer.create();
  Object.assign(process.env, {
    NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h', JWT_ISSUER: 'enara-backend',
    JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum', CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
    ENARA_ORCHESTRATOR_URL: 'http://127.0.0.1:9999', ENARA_API_KEY: 'test-orchestrator-key', AI_ENGINE_URL: 'http://127.0.0.1:9998', AWS_S3_BUCKET: 'test-bucket',
    TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false', ANAM_API_KEY: 'anam-key', ANAM_AVATAR_ID: 'avatar-1', ANAM_VOICE_ID_EN: 'voice-en', ANAM_VOICE_ID_AR: 'voice-ar',
  });
  (await import('../src/config/env')).resetConfigForTests();
  ({ signAccessToken } = await import('../src/auth/jwt'));
  await mongoose.connect(mongo.getUri());
  app = (await import('../src/app')).createApp();
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) =>
    String(url).startsWith('https://api.anam.ai/') ? new Response(JSON.stringify({ sessionToken: 'anam-token', data: [], meta: { lastPage: 1 } }), { status: 200 }) : realFetch(url, init)) as typeof fetch;
  const M = await import('../src/models/Student');
  await M.Student.create({ id: 'stu-g', name: 'Learner', email: 'learner@x.test', grade: 'Grade 7', institutionId: 'inst', learnerAgeBand: 'teen' });
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.synth.mockImplementation(async () => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array([1, 2])); c.close(); } }));
});

let userId: string | undefined;
async function auth() {
  if (!userId) {
    const { User } = await import('../src/models/User');
    userId = (await User.create({ email: 'g@enara.ai', password: 'x', role: 'student', name: 'G', institutionId: 'inst', studentId: 'stu-g' }))._id.toString();
  }
  return `Bearer ${signAccessToken({ id: userId, email: 'g@enara.ai', role: 'student', institutionId: 'inst', studentId: 'stu-g' })}`;
}
async function withSwitch<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const prev = process.env.ENARA_ENGINE_V2;
  if (value === undefined) delete process.env.ENARA_ENGINE_V2; else process.env.ENARA_ENGINE_V2 = value;
  try { return await fn(); } finally { if (prev === undefined) delete process.env.ENARA_ENGINE_V2; else process.env.ENARA_ENGINE_V2 = prev; }
}
async function turn(pieces: string[], said: string, language = 'english') {
  const a = await auth();
  const start = await request(app).post('/api/avatar/session').set('Authorization', a).send({ subject: 'Science', lesson_title: 'Plants', preferred_language: language });
  expect(start.status, JSON.stringify(start.body)).toBe(200);
  mocks.stream.mockImplementationOnce(async function* () { for (const p of pieces) yield p; });
  const res = await request(app).post('/api/avatar/query-stream').set('Authorization', a)
    .send({ session_id: start.body.session_id, language, speak: true, messages: [{ role: 'user', content: said }] });
  expect(res.status).toBe(200);
  const lines = res.text.trim().split('\n').map((l) => JSON.parse(l));
  const { TutorMessage } = await import('../src/models/TutorMessage');
  const stored = await TutorMessage.find({ sessionId: start.body.session_id }).lean();
  return { res, lines, stored, params: mocks.stream.mock.calls.at(-1)![0] as { gestureTags?: boolean } };
}

describe('the live call with avatarGestures', () => {
  // Tags cut mid-way across chunks, an unknown tag and a missing one.
  const EN = ['[g:expl', 'ain] Plants make their food', ' from sunlight. [', 'g:point] This green part ', 'catches the light. [g:', 'dance] They also need water', '. [g:as', 'k] What else do they need?'];
  const AR = ['[g:pr', 'aise] أحسنت، إجابتك صحيحة تمامًا. ', '[g:count] أولًا نطرح اثنين، ثانيًا نقسم على ثلاثة. [g:e', 'ncourage] لا بأس إن أخطأت، حاول مرة أخرى.'];

  it('switch on: no tag in the text sent, the sentences spoken, the speech or the stored reply; each spoken sentence carries its gesture', async () => {
    await withSwitch('avatarGestures', async () => {
      const { lines, stored, params } = await turn(EN, 'Can you show me a picture of a leaf?');
      expect(params.gestureTags).toBe(true);
      const shown = lines.filter((l) => l.content).map((l) => l.content).join('');
      expect(shown).not.toMatch(TAG);
      expect(shown.trim().replace(/\s+/g, ' ')).toBe('Plants make their food from sunlight. This green part catches the light. They also need water. What else do they need?');
      const said = lines.filter((l) => 'say' in l);
      for (const l of said) expect(l.say).not.toMatch(TAG);
      for (const c of mocks.synth.mock.calls) expect(String(c[0])).not.toMatch(TAG);
      // The student asked for a picture, so "point" stays; the unknown tag explains; the question asks.
      expect(said.map((l) => [l.say, l.gesture])).toEqual([
        ['Plants make their food from sunlight.', 'explain'],
        ['This green part catches the light.', 'point'],
        ['They also need water.', 'explain'],
        ['What else do they need?', 'ask'],
      ]);
      const ai = stored.find((m) => m.role === 'ai')!;
      expect(ai.text).not.toMatch(TAG);
      expect((ai.meta as { gestures?: string[] }).gestures).toEqual(['explain', 'point', 'explain', 'ask']);
    });
  });

  it('Arabic: the rules (praise, count) and the model tag (encourage); no tag anywhere', async () => {
    await withSwitch('avatarGestures', async () => {
      const { lines, stored } = await turn(AR, 'س = 3', 'arabic');
      const said = lines.filter((l) => 'say' in l);
      expect(lines.filter((l) => l.content).map((l) => l.content).join('')).not.toMatch(TAG);
      expect(said.map((l) => l.gesture)).toEqual(['praise', 'count', 'encourage']);
      expect(stored.find((m) => m.role === 'ai')!.text).not.toMatch(TAG);
    });
  });

  it('switch off: no tag instruction and no gesture field (today\'s lines)', async () => {
    await withSwitch(undefined, async () => {
      const { lines, params } = await turn(['Plants make their food from sunlight. ', 'What else do they need?'], 'Tell me about plants.');
      expect(params.gestureTags).toBeUndefined();
      expect(lines.filter((l) => 'say' in l).every((l) => !('gesture' in l))).toBe(true);
    });
    await withSwitch('all', async () => { // not part of "all"
      const { params } = await turn(['Hello there.'], 'Hi.');
      expect(params.gestureTags).toBeUndefined();
    });
  });
});
