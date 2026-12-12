// ourListen (owner, 6 Dec 2026: "اعتمد ميتا"): the live tutor listens with ENARA's own listening (Meta Omnilingual on Modal). The
// stt-token route hands the browser a signed, one-call address for our service when the switch is on; with the switch off, or when
// the browser asks again with ?fallback=1 (ours could not open), it is the ElevenLabs token as before. A call's start wakes the service.
import { createHmac } from 'crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const LISTEN_URL = 'https://enaraai--enara-listen-listen-web.us-east.modal.run';
const LISTEN_URL_EN = 'https://enaraai--enara-listen-listenen-web.us-east.modal.run';
const CI = 'ci-maintenance-token-for-tests-only-0123456789';

const mocks = vi.hoisted(() => ({ warm: [] as Array<{ url: string; auth: string | null }>, elevenLabs: true }));
vi.mock('@vercel/functions', () => ({ waitUntil: (p: Promise<unknown>) => p }));
vi.mock('../src/services/elevenlabsVoice', () => ({
  isElevenLabsVoiceConfigured: () => mocks.elevenLabs,
  isElevenLabsVoiceUsable: async () => mocks.elevenLabs,
  isVoiceRefusal: () => false,
  elevenLabsSttModel: () => 'scribe_v2_realtime',
  createTranscriptionToken: async () => 'scribe-token',
  synthesizeSpeech: vi.fn(),
}));
vi.mock('../src/services/directTutorModel', () => ({
  isDirectTutorModelConfigured: () => true,
  streamDirectTutorModel: vi.fn(),
  curriculumFromCourse: vi.fn(),
  SHOW_VISUAL_MARKER: '[SHOW]',
}));

const ANAM_KEYS = ['ANAM_API_KEY', 'ANAM_AVATAR_ID', 'ANAM_VOICE_ID_EN', 'ANAM_VOICE_ID_AR', 'ANAM_SESSION_RESERVE_USD'];
let mongo: MongoMemoryServer;
let app: ReturnType<typeof import('../src/app').createApp>;
let signAccessToken: typeof import('../src/auth/jwt').signAccessToken;
let L: typeof import('../src/services/ourListen');
const realFetch = globalThis.fetch;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  for (const k of ANAM_KEYS) delete process.env[k];
  Object.assign(process.env, {
    NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h', JWT_ISSUER: 'enara-backend',
    JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum', CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
    ENARA_ORCHESTRATOR_URL: 'http://127.0.0.1:9999', ENARA_API_KEY: 'test-orchestrator-key', AI_ENGINE_URL: 'http://127.0.0.1:9998', AWS_S3_BUCKET: 'test-bucket',
    TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false', ELEVENLABS_API_KEY: 'el-key',
    ENARA_LISTEN_URL: LISTEN_URL, MAINTENANCE_CI_TOKEN: CI,
  });
  delete process.env.ENARA_LISTEN_TOKEN;
  (await import('../src/config/env')).resetConfigForTests();
  ({ signAccessToken } = await import('../src/auth/jwt'));
  L = await import('../src/services/ourListen');
  await mongoose.connect(mongo.getUri());
  app = (await import('../src/app')).createApp();
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).startsWith(LISTEN_URL) || String(url).startsWith(LISTEN_URL_EN)) {
      mocks.warm.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') });
      return new Response(JSON.stringify({ ok: true, ready: true }), { status: 200 });
    }
    return realFetch(url, init);
  }) as typeof fetch;
  const M = await import('../src/models/Student');
  await M.Student.create({ id: 'stu-ol', name: 'Learner', email: 'ol@x.test', grade: 'Grade 7', institutionId: 'inst-ol', learnerAgeBand: 'child' });
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  delete process.env.ENARA_LISTEN_URL;
  delete process.env.MAINTENANCE_CI_TOKEN;
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(() => { mocks.warm = []; mocks.elevenLabs = true; });

let userId: string | undefined;
async function auth() {
  if (!userId) {
    const { User } = await import('../src/models/User');
    userId = (await User.create({ email: 'ol@enara.ai', password: 'x', role: 'student', name: 'L', institutionId: 'inst-ol', studentId: 'stu-ol' }))._id.toString();
  }
  return `Bearer ${signAccessToken({ id: userId, email: 'ol@enara.ai', role: 'student', institutionId: 'inst-ol', studentId: 'stu-ol' })}`;
}
async function withSwitch<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const prev = process.env.ENARA_ENGINE_V2;
  if (value === undefined) delete process.env.ENARA_ENGINE_V2; else process.env.ENARA_ENGINE_V2 = value;
  try { return await fn(); } finally { if (prev === undefined) delete process.env.ENARA_ENGINE_V2; else process.env.ENARA_ENGINE_V2 = prev; }
}
const start = async (lang: 'arabic' | 'english') => request(app).post('/api/avatar/session').set('Authorization', await auth()).send({ subject: 'Science', lesson_title: 'The water cycle', preferred_language: lang });
const sttToken = async (id: string, q = '') => request(app).post(`/api/avatar/session/${id}/stt-token${q}`).set('Authorization', await auth());

describe('ourListen config and lesson token', () => {
  const key = createHmac('sha256', CI).update('enara-listen/v1').digest('hex');

  it('takes only the ENARA Modal enara-listen https address, and derives the key from the CI maintenance token', () => {
    expect(L.ourListenConfig({ ENARA_LISTEN_URL: LISTEN_URL, MAINTENANCE_CI_TOKEN: CI })).toEqual({ url: LISTEN_URL, key, urlEn: LISTEN_URL_EN });
    expect(L.ourListenConfig({ ENARA_LISTEN_URL: `${LISTEN_URL}/`, MAINTENANCE_CI_TOKEN: CI })?.url).toBe(LISTEN_URL);
    const own = 'x'.repeat(40);
    expect(L.ourListenConfig({ ENARA_LISTEN_URL: LISTEN_URL, ENARA_LISTEN_TOKEN: own, MAINTENANCE_CI_TOKEN: CI })?.key).toBe(own);
    for (const bad of ['', 'http://enaraai--enara-listen-listen-web.modal.run', 'https://evil.example.com', 'https://enaraai--enara-listen.modal.run.evil.com', 'https://enaraai--enara-voice-tts.modal.run']) {
      expect(L.ourListenConfig({ ENARA_LISTEN_URL: bad, MAINTENANCE_CI_TOKEN: CI }), bad).toBeNull();
    }
    expect(L.ourListenConfig({ ENARA_LISTEN_URL: LISTEN_URL, MAINTENANCE_CI_TOKEN: 'short' })).toBeNull();
    expect(L.ourListenConfig({ ENARA_LISTEN_URL: LISTEN_URL })).toBeNull();
  });

  it('the token is v1.<expiry>.<lang>.<session>.<HMAC>, valid for 3 hours, and refuses a bad session id', () => {
    const cfg = { url: LISTEN_URL, key };
    const now = 1_765_000_000_000;
    const tok = L.lessonToken(cfg, 'sess_1-a', 'egy', now);
    const [v, exp, lang, sess, sig] = tok.split('.');
    expect([v, Number(exp), lang, sess]).toEqual(['v1', now / 1000 + 3 * 3600, 'egy', 'sess_1-a']);
    expect(sig).toBe(createHmac('sha256', key).update(`v1.${exp}.egy.sess_1-a`).digest('hex'));
    expect(() => L.lessonToken(cfg, 'a.b', 'egy', now)).toThrow();
    expect(() => L.lessonToken(cfg, '', 'egy', now)).toThrow();
    expect(L.listenSocketUrl(cfg, tok)).toBe(`wss://enaraai--enara-listen-listen-web.us-east.modal.run/ws?t=${tok}`);
  });

  it('listens for Egyptian Arabic on Arabic calls, English on English calls; the pinned language wins', () => {
    expect(L.listenLang({ language: 'arabic' })).toBe('egy');
    expect(L.listenLang({ language: 'english' })).toBe('en');
    expect(L.listenLang({ language: 'english', pinnedLanguage: 'arabic' })).toBe('egy');
    expect(L.listenLang({})).toBe('none');
  });
});

describe('engine by lesson language (ourListenEn)', () => {
  const key = createHmac('sha256', CI).update('enara-listen/v1').digest('hex');
  const cfg = { url: LISTEN_URL, key, urlEn: LISTEN_URL_EN };

  it('the English pool address follows from ENARA_LISTEN_URL (same app, class ListenEn); nothing else is derived', () => {
    expect(L.englishPoolUrl(LISTEN_URL)).toBe(LISTEN_URL_EN);
    expect(L.englishPoolUrl('https://enaraai--enara-listen-listen-web.modal.run')).toBe('https://enaraai--enara-listen-listenen-web.modal.run');
    for (const other of ['https://enaraai--enara-listen-other.modal.run', 'https://evil.example.com', LISTEN_URL_EN]) expect(L.englishPoolUrl(other), other).toBeUndefined();
    expect(L.ourListenConfig({ ENARA_LISTEN_URL: LISTEN_URL, MAINTENANCE_CI_TOKEN: CI })).toEqual(cfg);
    // a server that sets its own (valid) English address keeps it; a bad one falls back to the derived address
    expect(L.ourListenConfig({ ENARA_LISTEN_URL: LISTEN_URL, ENARA_LISTEN_URL_EN: 'https://enaraai--enara-listen-x-web.modal.run', MAINTENANCE_CI_TOKEN: CI })?.urlEn).toBe('https://enaraai--enara-listen-x-web.modal.run');
    expect(L.ourListenConfig({ ENARA_LISTEN_URL: LISTEN_URL, ENARA_LISTEN_URL_EN: 'https://evil.example.com', MAINTENANCE_CI_TOKEN: CI })?.urlEn).toBe(LISTEN_URL_EN);
  });

  it('English lessons go to Whisper only with the switch on and the address set; Arabic and unknown stay on Omnilingual', () => {
    expect(L.listenEngine(cfg, 'en', true)).toBe('whisper');
    expect(L.listenEngine(cfg, 'en', false)).toBe('omni');
    expect(L.listenEngine({ url: LISTEN_URL, key }, 'en', true)).toBe('omni');
    for (const lang of ['egy', 'msa', 'none'] as const) expect(L.listenEngine(cfg, lang, true)).toBe('omni');
  });

  it('the prompt is the lesson\'s own terms only (title first, no repeats, at most 300 characters); none without terms', () => {
    expect(L.lessonPrompt('The water cycle', ['evaporation', 'Evaporation', ' condensation ', 3])).toBe('The water cycle, evaporation, condensation');
    expect(L.lessonPrompt(undefined, [])).toBeUndefined();
    expect(L.lessonPrompt('x', Array.from({ length: 100 }, (_, i) => `term number ${i}`))!.length).toBeLessThanOrEqual(300);
  });

  it('the Whisper address carries the prompt; the Omnilingual one never does', () => {
    const tok = L.lessonToken(cfg, 's1', 'en');
    expect(L.listenSocketUrl(cfg, tok, 'whisper', 'The water cycle, evaporation'))
      .toBe(`wss://enaraai--enara-listen-listenen-web.us-east.modal.run/ws?t=${tok}&prompt=${encodeURIComponent('The water cycle, evaporation')}`);
    expect(L.listenSocketUrl(cfg, tok, 'omni', 'ignored')).toBe(`wss://enaraai--enara-listen-listen-web.us-east.modal.run/ws?t=${tok}`);
  });

  it('a live English call: Whisper pool woken and used, with the lesson title as prompt; an Arabic call: Omnilingual', async () => {
    await withSwitch('ourListen,ourListenEn', async () => {
      const en = await start('english');
      expect(en.status, JSON.stringify(en.body)).toBe(200);
      await expect.poll(() => mocks.warm.length).toBe(1);
      expect(mocks.warm[0].url).toBe(`${LISTEN_URL_EN}/warm`);
      const t = await sttToken(en.body.session_id);
      expect(t.body).toMatchObject({ provider: 'enara', lang: 'en', engine: 'whisper' });
      const url = new URL(t.body.url);
      expect(url.host).toBe('enaraai--enara-listen-listenen-web.us-east.modal.run');
      expect(url.searchParams.get('prompt')).toBe('The water cycle');
      const ar = await start('arabic');
      const ta = await sttToken(ar.body.session_id);
      expect(ta.body).toMatchObject({ lang: 'egy', engine: 'omni' });
      expect(new URL(ta.body.url).host).toBe('enaraai--enara-listen-listen-web.us-east.modal.run');
      expect(new URL(ta.body.url).searchParams.get('prompt')).toBeNull();
    });
  });

  it('switch off: English lessons listen with Omnilingual, as before', async () => {
    await withSwitch('ourListen', async () => {
      const en = await start('english');
      await expect.poll(() => mocks.warm.length).toBe(1);
      expect(mocks.warm[0].url).toBe(`${LISTEN_URL}/warm`);
      const t = await sttToken(en.body.session_id);
      expect(t.body).toMatchObject({ lang: 'en', engine: 'omni' });
      expect(new URL(t.body.url).host).toBe('enaraai--enara-listen-listen-web.us-east.modal.run');
    });
  });
});

describe('language check in English lessons (ourListenLangDetect)', () => {
  const key = createHmac('sha256', CI).update('enara-listen/v1').digest('hex');
  const cfg = { url: LISTEN_URL, key, urlEn: LISTEN_URL_EN };

  it('only an English lesson on the Whisper pool asks for the check, and only with the switch on', () => {
    expect(L.listenDetect('whisper', 'en', true)).toBe(true);
    expect(L.listenDetect('whisper', 'en', false)).toBe(false);
    expect(L.listenDetect('omni', 'en', true)).toBe(false);
    for (const lang of ['egy', 'msa', 'none'] as const) expect(L.listenDetect('whisper', lang, true)).toBe(false);
  });

  it('the Whisper address carries &detect=1 next to the prompt; the Omnilingual one never does', () => {
    const tok = L.lessonToken(cfg, 's1', 'en');
    const u = new URL(L.listenSocketUrl(cfg, tok, 'whisper', 'The water cycle', true));
    expect(u.searchParams.get('detect')).toBe('1');
    expect(u.searchParams.get('prompt')).toBe('The water cycle');
    expect(new URL(L.listenSocketUrl(cfg, tok, 'whisper', 'The water cycle')).searchParams.get('detect')).toBeNull();
    expect(L.listenSocketUrl(cfg, tok, 'omni', undefined, true)).toBe(`wss://enaraai--enara-listen-listen-web.us-east.modal.run/ws?t=${tok}`);
  });

  it('one English call: switch on asks for the check (prompt kept, token unchanged); switch off is today\'s call (no &detect)', async () => {
    // one call only: a learner's live calls per day are capped
    const id = await withSwitch('ourListen,ourListenEn,ourListenLangDetect', async () => {
      const en = await start('english');
      expect(en.status, JSON.stringify(en.body)).toBe(200);
      const t = await sttToken(en.body.session_id);
      expect(t.body).toMatchObject({ provider: 'enara', lang: 'en', engine: 'whisper', detect: true });
      const url = new URL(t.body.url);
      expect(url.searchParams.get('detect')).toBe('1');
      expect(url.searchParams.get('prompt')).toBe('The water cycle');
      expect(url.searchParams.get('t')!.split('.')[2]).toBe('en');
      return en.body.session_id as string;
    });
    await withSwitch('ourListen,ourListenEn', async () => {
      const t = await sttToken(id);
      expect(t.body).toMatchObject({ lang: 'en', engine: 'whisper', detect: false });
      expect(new URL(t.body.url).searchParams.get('detect')).toBeNull();
      expect(new URL(t.body.url).searchParams.get('prompt')).toBe('The water cycle');
    });
  });
});

describe('a live call with ourListen', () => {
  it('switch on: the call start wakes our service, and stt-token is our signed address in the call\'s language', async () => {
    await withSwitch('ourListen', async () => {
      const res = await start('arabic');
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      await expect.poll(() => mocks.warm.length).toBe(1);
      expect(mocks.warm[0].url).toBe(`${LISTEN_URL}/warm`);
      expect(mocks.warm[0].auth).toBe(`Bearer ${createHmac('sha256', CI).update('enara-listen/v1').digest('hex')}`);
      const t = await sttToken(res.body.session_id);
      expect(t.status, JSON.stringify(t.body)).toBe(200);
      expect(t.body).toMatchObject({ provider: 'enara', lang: 'egy', fallback: true });
      expect(t.body.token).toBeUndefined();
      const url = new URL(t.body.url);
      expect(`${url.protocol}//${url.host}${url.pathname}`).toBe('wss://enaraai--enara-listen-listen-web.us-east.modal.run/ws');
      expect(url.searchParams.get('t')!.split('.').slice(2, 4)).toEqual(['egy', res.body.session_id]);
      // English call: English.
      const en = await start('english');
      expect((await sttToken(en.body.session_id)).body.lang).toBe('en');
    });
  });

  it('?fallback=1 (ours could not open in the browser): the ElevenLabs token, as before', async () => {
    await withSwitch('ourListen', async () => {
      const res = await start('arabic');
      const t = await sttToken(res.body.session_id, '?fallback=1');
      expect(t.body).toEqual({ token: 'scribe-token', model_id: 'scribe_v2_realtime' });
    });
  });

  it('no ElevenLabs on this server: ours is the only listening, ?fallback=1 still answers ours, with fallback: false', async () => {
    await withSwitch('ourListen', async () => {
      const res = await start('arabic');
      mocks.elevenLabs = false;
      for (const q of ['', '?fallback=1']) {
        const t = await sttToken(res.body.session_id, q);
        expect(t.status, JSON.stringify(t.body)).toBe(200);
        expect(t.body).toMatchObject({ provider: 'enara', lang: 'egy', fallback: false });
      }
    });
  });

  it('switch off: ElevenLabs as before, and our service is never woken', async () => {
    await withSwitch(undefined, async () => {
      const res = await start('arabic');
      expect(res.status).toBe(200);
      expect((await sttToken(res.body.session_id)).body).toEqual({ token: 'scribe-token', model_id: 'scribe_v2_realtime' });
      await new Promise((r) => setTimeout(r, 50));
      expect(mocks.warm).toEqual([]);
    });
  });

  it('another learner cannot get a listening address for this call', async () => {
    await withSwitch('ourListen', async () => {
      const res = await start('arabic');
      const { User } = await import('../src/models/User');
      const other = (await User.create({ email: 'other@enara.ai', password: 'x', role: 'student', name: 'O', institutionId: 'inst-ol', studentId: 'stu-other' }))._id.toString();
      const t = await request(app).post(`/api/avatar/session/${res.body.session_id}/stt-token`)
        .set('Authorization', `Bearer ${signAccessToken({ id: other, email: 'other@enara.ai', role: 'student', institutionId: 'inst-ol', studentId: 'stu-other' })}`);
      expect(t.status).toBe(404);
    });
  });
});
