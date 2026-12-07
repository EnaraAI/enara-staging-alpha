import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// POST /api/maintenance/seed-password-sync on the isolated staging server (src/maintenance/seedPasswordSync.ts): every seed account
// (seed_registry users and @lms-test.example) gets the password in the body; real users never; counts only; the password is never
// returned or logged; the staging router's guard and token apply.

const TOKEN = 't'.repeat(40);
const SERVER_PW = 's'.repeat(16); // the server's own SEED_USER_PASSWORD (what the seeds hash)
const NEW_PW = 'new-seed-pw-from-github-secret';
const STAGING: NodeJS.ProcessEnv = {
  ENARA_STAGING: 'true',
  NODE_ENV: 'test',
  MONGODB_URI: 'mongodb://ksa-db.internal:27017/enara_staging_alpha',
  R2_ACCOUNT_ID: 'a', R2_BUCKET: 'enara-staging-files', R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's',
  JWT_SECRET: 'j'.repeat(40), INGEST_HMAC_SECRET: 'h'.repeat(40), CRON_SECRET: 'c'.repeat(40),
  FRONTEND_URL: 'https://lms-test.enara.app', CORS_ALLOWED_ORIGINS: 'https://lms-test.enara.app',
  RUN_MIGRATIONS_ON_START: 'false',
  MAINTENANCE_ENDPOINTS_ENABLED: 'true', MAINTENANCE_CI_TOKEN: TOKEN,
  SEED_USER_PASSWORD: SERVER_PW,
};
const KEYS = [...Object.keys(STAGING), 'MAINTENANCE_TOKEN'];

let mongo: MongoMemoryServer;
let resetConfig: () => void;
let saved: Record<string, string | undefined> = {};
function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  resetConfig();
}
const app = async () => (await import('../src/app')).createApp();
const sync = async (body: unknown, auth = `Bearer ${TOKEN}`) => request(await app()).post('/api/maintenance/seed-password-sync').set('Authorization', auth).send(body as object);
const login = async (email: string, password: string) => (await request(await app()).post('/api/auth/login').send({ email, password })).status;
const users = () => mongoose.connection.collection('users');

const REAL_EMAIL = 'real.person@realschool.example.com';
const REG_EMAIL = 'waad.teacher@waad.school.enara.app';

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  Object.assign(process.env, { NODE_ENV: 'test', TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false' });
  resetConfig = (await import('../src/config/env')).resetConfigForTests;
  await mongoose.connect(mongo.getUri());
}, 60_000);
afterAll(async () => {
  setEnv(saved);
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  setEnv({ ...STAGING, MAINTENANCE_TOKEN: undefined });
  await mongoose.connection.db!.dropDatabase();
  // Seed accounts: the seed-lms-test set (@lms-test.example) with the server password, and one users row listed in seed_registry
  // (as the full, Saudi and Waad seeds list theirs). One real user that no seed created.
  expect((await request(await app()).post('/api/maintenance/seed-lms-test').set('Authorization', `Bearer ${TOKEN}`).send({})).status).toBe(200);
  const hash = await bcrypt.hash(SERVER_PW, 4);
  const reg = await users().insertOne({ email: REG_EMAIL, name: 'Waad Teacher', role: 'teacher', status: 'active', origin: 'live', password: hash, tokenVersion: 0 });
  await mongoose.connection.collection('seed_registry').insertOne({ _id: `users:${String(reg.insertedId)}` as never, collection: 'users', ref: reg.insertedId, batch: 'waad-v2', createdAt: new Date() });
  await users().insertOne({ email: REAL_EMAIL, name: 'Real Person', role: 'student', status: 'active', origin: 'live', password: hash, tokenVersion: 0 });
}, 60_000);

describe('seed password sync', () => {
  it('401 without the maintenance token, 404 when the staging routes are off; nothing changes', async () => {
    const before = await users().find({}, { projection: { password: 1 } }).toArray();
    expect((await sync({ password: NEW_PW }, 'Bearer nope')).status).toBe(401);
    expect((await sync({ password: NEW_PW }, '')).status).toBe(401);
    setEnv({ MAINTENANCE_ENDPOINTS_ENABLED: undefined });
    expect((await sync({ password: NEW_PW })).status).toBe(404);
    setEnv({ MAINTENANCE_ENDPOINTS_ENABLED: 'true', ENARA_STAGING: undefined });
    expect((await sync({ password: NEW_PW })).status).toBe(404);
    expect(await users().find({}, { projection: { password: 1 } }).toArray()).toEqual(before);
  });

  it('400 and nothing changed without a password, or with one too short or too long', async () => {
    const before = await users().find({}, { projection: { password: 1 } }).toArray();
    for (const body of [{}, { password: '' }, { password: '   ' }, { password: 'short' }, { password: 'x'.repeat(129) }, { password: 12345678 }]) {
      const r = await sync(body);
      expect([JSON.stringify(body).slice(0, 30), r.status]).toEqual([JSON.stringify(body).slice(0, 30), 400]);
    }
    expect(await users().find({}, { projection: { password: 1 } }).toArray()).toEqual(before);
  });

  it('dryRun counts the seed accounts and writes nothing', async () => {
    const before = await users().find({}, { projection: { password: 1 } }).toArray();
    const r = await sync({ password: NEW_PW, dryRun: true });
    expect(r.status).toBe(200);
    const seeded = await users().countDocuments({ email: /@lms-test\.example$/ });
    expect(r.body).toMatchObject({ dryRun: true, seedUsers: seeded + 1, updated: 0, otherUsersUntouched: 1 });
    expect(r.body.byRole.teacher).toBeGreaterThan(0);
    expect(await users().find({}, { projection: { password: 1 } }).toArray()).toEqual(before);
  });

  it('every seed account signs in with the new password; the real user keeps its own; counts only; never returned or logged', async () => {
    const { logger } = await import('../src/utils/logging');
    const info = vi.spyOn(logger, 'info');
    const learner = (await users().findOne({ role: 'student', email: /@lms-test\.example$/ }))!;
    const teacher = (await users().findOne({ role: 'teacher', email: /@lms-test\.example$/ }))!;
    expect(await login(learner.email, NEW_PW)).toBe(401);

    const r = await sync({ password: NEW_PW });
    expect(r.status).toBe(200);
    const seeded = (await users().countDocuments({ email: /@lms-test\.example$/ })) + 1;
    expect(r.body).toMatchObject({ dryRun: false, seedUsers: seeded, matched: seeded, updated: seeded, otherUsersUntouched: 1 });
    expect(r.text).not.toContain(NEW_PW);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(JSON.stringify(info.mock.calls)).not.toContain(NEW_PW);

    expect(await login(learner.email, NEW_PW)).toBe(200);
    expect(await login(teacher.email, NEW_PW)).toBe(200);
    expect(await login(REG_EMAIL, NEW_PW)).toBe(200);
    expect(await login(learner.email, SERVER_PW)).toBe(401);
    // The real user: untouched.
    expect(await login(REAL_EMAIL, NEW_PW)).toBe(401);
    expect(await login(REAL_EMAIL, SERVER_PW)).toBe(200);
    // tokenVersion unchanged, so the seed learner still gets maintenance test sessions.
    expect((await users().findOne({ _id: learner._id }))!.tokenVersion ?? 0).toBe(learner.tokenVersion ?? 0);
    const s = await request(await app()).post('/api/maintenance/test-session').set('Authorization', `Bearer ${TOKEN}`).send({ email: learner.email, minutes: 5 });
    expect(s.status).toBe(200);
  }, 60_000);

  it('a second run is the same (idempotent counts)', async () => {
    const a = await sync({ password: NEW_PW });
    const b = await sync({ password: NEW_PW });
    expect(b.body.updated).toBe(a.body.updated);
    expect(b.body.seedUsers).toBe(a.body.seedUsers);
  }, 60_000);
});
