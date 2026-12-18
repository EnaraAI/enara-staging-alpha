import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

// GET /api/method-compare/* ("Method picker (shadow) vs rules"): 404 while the methodBandit switch is off; ENARA admins only;
// read-only (no row is written or changed by a read).
let mongo: MongoMemoryServer;
let app: ReturnType<typeof import('../src/app').createApp>;
let signAccessToken: typeof import('../src/auth/jwt').signAccessToken;
let User: typeof import('../src/models/User').User;
let MethodBanditLog: typeof import('../src/models/MethodBandit').MethodBanditLog;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  Object.assign(process.env, {
    NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h',
    JWT_ISSUER: 'enara-backend', JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
    CORS_ALLOWED_ORIGINS: 'http://localhost:5173', ENARA_ORCHESTRATOR_URL: 'http://127.0.0.1:9999', ENARA_API_KEY: 'test-orchestrator-key',
    AI_ENGINE_URL: 'http://127.0.0.1:9998', AWS_S3_BUCKET: 'test-bucket', TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false',
  });
  (await import('../src/config/env')).resetConfigForTests();
  ({ signAccessToken } = await import('../src/auth/jwt'));
  ({ User } = await import('../src/models/User'));
  ({ MethodBanditLog } = await import('../src/models/MethodBandit'));
  await mongoose.connect(mongo.getUri());
  app = (await import('../src/app')).createApp();
}, 120_000);

afterAll(async () => {
  delete process.env.ENARA_ENGINE_V2;
  await mongoose.disconnect();
  await mongo?.stop();
});
afterEach(() => { delete process.env.ENARA_ENGINE_V2; });

async function bearer(role: 'enara-admin' | 'admin' | 'teacher', email: string) {
  const u = await User.create({ email, password: 'x'.repeat(60), role, name: role, status: 'active', ...(role === 'enara-admin' ? {} : { institutionId: 'inst-a' }) });
  return `Bearer ${signAccessToken({ id: u._id.toString(), email: u.email, role: u.role, institutionId: u.institutionId })}`;
}

const row = (i: number, over: Record<string, unknown> = {}) => ({
  id: `mb-t-${i}`, institutionId: 'inst-a', studentId: `s-${i}`, objectiveId: 'o-1', decisionId: `d-${i}`, at: new Date(),
  ruleId: 'R9', rulePick: 'worked_example', banditPick: 'worked_example', arms: ['worked_example', 'scaffolding'], probs: {},
  clusterKey: 'k', contextCodes: {}, banditVersion: 'v1', status: 'pending', ...over,
});

describe('method compare routes', () => {
  it('switch off: 404 for everyone, even an ENARA admin', async () => {
    const auth = await bearer('enara-admin', 'mc-off@example.com');
    expect((await request(app).get('/api/method-compare/status').set('Authorization', auth)).status).toBe(404);
    expect((await request(app).get('/api/method-compare/report').set('Authorization', auth)).status).toBe(404);
  });

  it('switch on: sign-in required, ENARA admins only', async () => {
    process.env.ENARA_ENGINE_V2 = 'methodBandit';
    expect((await request(app).get('/api/method-compare/report')).status).toBe(401);
    for (const role of ['admin', 'teacher'] as const) {
      const auth = await bearer(role, `mc-${role}@example.com`);
      expect((await request(app).get('/api/method-compare/report').set('Authorization', auth)).status).toBe(403);
    }
    const ea = await bearer('enara-admin', 'mc-ea@example.com');
    const s = await request(app).get('/api/method-compare/status').set('Authorization', ea);
    expect(s.status).toBe(200);
    expect(s.body.on).toBe(true);
  });

  it('report: counts, agreement and outcomes; a read changes nothing', async () => {
    process.env.ENARA_ENGINE_V2 = 'methodBandit';
    await MethodBanditLog.insertMany([
      row(1), row(2), row(3, { banditPick: 'scaffolding' }),
      row(4, { status: 'done', reward: 1 }), row(5, { status: 'done', reward: 0, banditPick: 'scaffolding' }),
      row(6, { institutionId: 'inst-b' }),
      row(7, { at: new Date(Date.now() - 200 * 86_400_000) }), // outside the capped range
    ]);
    const before = await MethodBanditLog.find().lean();
    const ea = await bearer('enara-admin', 'mc-ea2@example.com');
    const all = await request(app).get('/api/method-compare/report?days=500').set('Authorization', ea);
    expect(all.status).toBe(200);
    expect(all.body.days).toBe(90);
    expect(all.body.decisions).toBe(6);
    expect(all.body.agreed).toBe(4);
    expect(all.body.outcomes.settled).toBe(2);
    expect(all.body.outcomes.agreed).toMatchObject({ n: 1, mean: 1, enough: false });
    expect(all.body.outcomes.disagreed).toMatchObject({ n: 1, mean: 0, enough: false });
    expect(all.body.perDay.at(-1).decisions).toBe(6);
    const one = await request(app).get('/api/method-compare/report?institutionId=inst-b&days=7').set('Authorization', ea);
    expect(one.body).toMatchObject({ institutionId: 'inst-b', decisions: 1, days: 7 });
    expect((await request(app).get('/api/method-compare/report?institutionId=bad%20id').set('Authorization', ea)).status).toBe(400);
    expect(await MethodBanditLog.find().lean()).toEqual(before);
    expect(JSON.stringify(all.body)).not.toContain('s-1');
  });
});
