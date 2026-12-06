import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// ourListen check: /api/maintenance/stt-tokens hands CI single-use ElevenLabs listening tokens (never the API key), on lms-test only.
const TOKEN = 't'.repeat(40);
const TEST_URI = 'mongodb+srv://u:p@enara-lms-test.abc123.mongodb.net/enara_staging_alpha';
const REAL_URI = 'mongodb+srv://u:p@enara-production.abc123.mongodb.net/enara_staging_alpha';
const mocks = vi.hoisted(() => ({ minted: 0, configured: true }));
vi.mock('../src/services/elevenlabsVoice', async (orig) => ({
  ...(await orig<typeof import('../src/services/elevenlabsVoice')>()),
  isElevenLabsVoiceConfigured: () => mocks.configured,
  elevenLabsSttModel: () => 'scribe_v2_realtime',
  createTranscriptionToken: async () => `single-use-${++mocks.minted}`,
}));

let resetConfig: () => void;
function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  resetConfig();
}
const ON = { MONGODB_URI: TEST_URI, MAINTENANCE_ENDPOINTS_ENABLED: 'true', MAINTENANCE_TOKEN: TOKEN };
const app = async () => (await import('../src/app')).createApp();
const post = async (body: Record<string, unknown>, auth = `Bearer ${TOKEN}`) =>
  request(await app()).post('/api/maintenance/stt-tokens').set('Authorization', auth).send(body);

beforeAll(async () => {
  Object.assign(process.env, {
    NODE_ENV: 'test', JWT_SECRET: 'test-jwt-secret-32-characters-minimum', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
    CORS_ALLOWED_ORIGINS: 'http://localhost:5173', TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false', ELEVENLABS_API_KEY: 'el-key-never-returned',
  });
  resetConfig = (await import('../src/config/env')).resetConfigForTests;
});
beforeEach(() => { mocks.minted = 0; mocks.configured = true; });
afterAll(() => setEnv(Object.fromEntries(Object.keys(ON).map((k) => [k, undefined]))));

describe('maintenance stt-tokens', () => {
  it('404 off lms-test or without the switch; 401 without the token; nothing minted', async () => {
    for (const off of [{ MONGODB_URI: REAL_URI }, { MAINTENANCE_ENDPOINTS_ENABLED: undefined }]) {
      setEnv({ ...ON, ...off });
      expect((await post({ count: 2 })).status, JSON.stringify(off)).toBe(404);
    }
    setEnv(ON);
    expect((await post({ count: 2 }, 'Bearer wrong')).status).toBe(401);
    expect(mocks.minted).toBe(0);
  }, 60_000);

  it('mints 1-60 single-use tokens and the model; never the key', async () => {
    setEnv(ON);
    const res = await post({ count: 3 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ model_id: 'scribe_v2_realtime', tokens: ['single-use-1', 'single-use-2', 'single-use-3'] });
    expect(JSON.stringify(res.body)).not.toContain('el-key-never-returned');
    for (const bad of [0, 61, 1.5, 'x']) expect((await post({ count: bad })).status, String(bad)).toBe(400);
    mocks.configured = false;
    expect((await post({ count: 1 })).status).toBe(503);
  }, 60_000);
});
