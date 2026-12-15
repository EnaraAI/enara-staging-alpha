import type { AddressInfo } from 'net';
import type { Server } from 'http';
import { readFileSync } from 'fs';
import { join } from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// The E2E stand-in for the embedding service (maintenance/anticheatEmbedMock.ts), through the real app and the real client: it exists
// only with LMS_E2E_MOCK_AI and a *.local database, wants the Bearer key, and answers in the service's format; embedClient.ts accepts
// its address only there. No database is needed for these routes.
const KEY = 'e2e-stand-in-not-a-secret-anticheat-embed';
let server: Server;
let base: string;
const env = {
  NODE_ENV: 'test', MONGODB_URI: 'mongodb://mongo.local:27017/enara-e2e', JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h',
  JWT_ISSUER: 'enara-backend', JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
  CORS_ALLOWED_ORIGINS: 'https://e2e.test', FRONTEND_URL: 'https://e2e.test', ENARA_ORCHESTRATOR_URL: 'http://127.0.0.1:9999', ENARA_API_KEY: 'test-orchestrator-key',
  AI_ENGINE_URL: 'http://127.0.0.1:9998', AWS_S3_BUCKET: 'test-bucket', TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false',
  LMS_E2E_MOCK_AI: 'true', ANTICHEAT_EMBED_TOKEN: KEY,
};

beforeAll(async () => {
  Object.assign(process.env, env);
  (await import('../src/config/env')).resetConfigForTests();
  const app = (await import('../src/app')).createApp();
  await new Promise<void>((ok) => { server = app.listen(0, '127.0.0.1', () => ok()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/__e2e/anticheat-embed`;
}, 60_000);
afterAll(async () => {
  await new Promise((ok) => server.close(ok));
  delete process.env.LMS_E2E_MOCK_AI;
  delete process.env.ANTICHEAT_EMBED_TOKEN;
});

describe('embedding service stand-in (E2E only)', () => {
  it('wants the key; answers in the service format; the client takes its address in the E2E stack only', async () => {
    expect((await fetch(`${base}/embed`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"texts":["a b"]}' })).status).toBe(401);
    const { embedConfig, httpEmbedClient, EMBED_DIM } = await import('../src/examIntegrity/mishkat/embedClient');
    const cfg = embedConfig({ ...process.env, MISHKAT_EMBED_ENDPOINT: base });
    expect(cfg).toEqual({ url: base, key: KEY });
    const T = JSON.parse(readFileSync(join(__dirname, 'fixtures/similarityClass.texts.json'), 'utf8'));
    const texts = Object.values(T.ar.answers as Record<string, string>);
    const vecs = await httpEmbedClient(cfg!).embed(texts);
    expect(vecs).toHaveLength(texts.length);
    expect(vecs[0]).toHaveLength(EMBED_DIM);
    const dot = (a: Float32Array, b: Float32Array) => a.reduce((s, x, i) => s + x * b[i], 0);
    expect(dot(vecs[0], vecs[0])).toBeCloseTo(1, 4);
    expect(dot(vecs[0], vecs[7])).toBeGreaterThan(0.8); // s8 copied s1
    expect(dot(vecs[0], vecs[1])).toBeLessThan(0.4);
    // Off the E2E stack (no switch): the route is gone and the client refuses the address.
    process.env.LMS_E2E_MOCK_AI = 'false';
    expect((await fetch(`${base}/health`)).status).toBe(404);
    expect(embedConfig({ ...process.env, MISHKAT_EMBED_ENDPOINT: base })).toBeNull();
    process.env.LMS_E2E_MOCK_AI = 'true';
  });
});
