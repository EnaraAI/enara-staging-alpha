import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// POST /api/maintenance/test-session (src/maintenance/testSession.ts): a short-lived session for one seed learner on the LMS test
// site. Its own guard (test cluster or isolated staging, never production); learner seed accounts only; at most 30 minutes;
// 10 per hour; audited without the token. Every refusal has a test here.

const TOKEN = 't'.repeat(40);
const JWT_SECRET = 'test-jwt-secret-32-characters-minimum';
const TEST_URI = 'mongodb+srv://u:p@enara-lms-test.abc123.mongodb.net/enara_staging_alpha';
const OTHER_URI = 'mongodb+srv://u:p@enara-production.abc123.mongodb.net/enara';
// An isolated staging server (the KSA lms-test server): passes stagingProblems() on a database that is not the test cluster.
const STAGING: NodeJS.ProcessEnv = {
  ENARA_STAGING: 'true',
  NODE_ENV: 'production',
  MONGODB_URI: 'mongodb://ksa-db.internal:27017/enara_staging_alpha',
  R2_ACCOUNT_ID: 'a', R2_BUCKET: 'enara-staging-files', R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's',
  JWT_SECRET: 'j'.repeat(40), INGEST_HMAC_SECRET: 'h'.repeat(40), CRON_SECRET: 'c'.repeat(40),
  FRONTEND_URL: 'https://lms-test.enara.app', CORS_ALLOWED_ORIGINS: 'https://lms-test.enara.app',
  RUN_MIGRATIONS_ON_START: 'false',
  MAINTENANCE_ENDPOINTS_ENABLED: 'true', MAINTENANCE_CI_TOKEN: TOKEN,
};

let mongo: MongoMemoryServer;
let resetConfig: () => void;
function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  resetConfig();
}
const app = async () => (await import('../src/app')).createApp();
const post = async (body: unknown, auth = `Bearer ${TOKEN}`) => request(await app()).post('/api/maintenance/test-session').set('Authorization', auth).send(body as object);

let ids: Record<string, mongoose.Types.ObjectId> = {};
async function seedAccounts() {
  const users = mongoose.connection.collection('users');
  await users.deleteMany({});
  await mongoose.connection.collection('seed_registry').deleteMany({});
  await mongoose.connection.collection('sign_in_events').deleteMany({});
  await mongoose.connection.collection('maintenance_test_sessions').deleteMany({});
  const row = (email: string, extra: Record<string, unknown> = {}) => ({ _id: new mongoose.Types.ObjectId(), email, password: 'x', role: 'student', status: 'active', tokenVersion: 0, name: email, ...extra });
  const docs = {
    lt: row('lt-s1@lms-test.example', { studentId: 'LT-S1', institutionId: 'LT-SCHOOL-A' }),
    full: row('farida.fahmy@school.enara.app', { studentId: 'FS-1' }),
    unseeded: row('someone@school.enara.app'),
    teacher: row('t1@lms-test.example', { role: 'teacher' }),
    reset: row('reset@lms-test.example', { tokenVersion: 1 }),
    disabled: row('off@lms-test.example', { status: 'disabled' }),
    person: row('person@lms-test.example'),
    // Parents: a seed parent (in seed_registry), one on the seed domain but NOT in the registry, one the seed did not create, one
    // changed, one used by a person; staff of other roles.
    parent: row('parent01@riyadh.school.enara.app', { role: 'parent' }),
    ltParent: row('parent.1@lms-test.example', { role: 'parent' }),
    ownParent: row('real.parent@gmail.example', { role: 'parent' }),
    resetParent: row('parent02@riyadh.school.enara.app', { role: 'parent', tokenVersion: 2 }),
    personParent: row('parent03@riyadh.school.enara.app', { role: 'parent' }),
    admin: row('admin@riyadh.school.enara.app', { role: 'admin', institutionId: 'SA-RIYADH-DEMO' }),
    saTeacher: row('fahad.alshehri@riyadh.school.enara.app', { role: 'teacher', institutionId: 'SA-RIYADH-DEMO' }),
    manager: row('heba.hegazy@school.enara.app', { role: 'academic_manager' }),
    platform: row('mariam.shawky@school.enara.app', { role: 'enara-admin' }),
  };
  await users.insertMany(Object.values(docs));
  await mongoose.connection.collection('seed_registry').insertMany(['full', 'parent', 'resetParent', 'personParent', 'admin', 'saTeacher', 'manager', 'platform'].map((k) => {
    const d = docs[k as keyof typeof docs];
    return { _id: `users:${d._id}` as any, collection: 'users', ref: d._id, batch: 'full-seed-1' };
  }));
  const ev = (u: { _id: mongoose.Types.ObjectId; email: string }, userAgent: string | undefined, result = 'success') => ({ at: new Date(), email: u.email, userId: String(u._id), role: 'student', result, userAgent });
  await mongoose.connection.collection('sign_in_events').insertMany([
    ev(docs.full, 'node'),
    ev(docs.full, 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/140.0 Safari/537.36'),
    ev(docs.full, 'Mozilla/5.0 (Windows NT 10.0) Chrome/140.0', 'wrong_password'),
    ev(docs.person, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Safari/604.1'),
    ev(docs.personParent, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Safari/604.1'),
  ]);
  ids = Object.fromEntries(Object.entries(docs).map(([k, v]) => [k, v._id]));
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  Object.assign(process.env, {
    NODE_ENV: 'test', JWT_SECRET, INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
    CORS_ALLOWED_ORIGINS: 'http://localhost:5173', TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false',
  });
  resetConfig = (await import('../src/config/env')).resetConfigForTests;
  setEnv({ MONGODB_URI: mongo.getUri() });
  await mongoose.connect(mongo.getUri());
  await import('../src/app');
}, 60_000);
afterAll(async () => {
  setEnv({ MAINTENANCE_ENDPOINTS_ENABLED: undefined, MAINTENANCE_TOKEN: undefined, MAINTENANCE_CI_TOKEN: undefined });
  await mongoose.disconnect();
  await mongo.stop();
});

describe('guard (this route only)', () => {
  it('needs the switch, a token, and the test cluster or an isolated staging server', async () => {
    const { testSessionAllowed } = await import('../src/maintenance/testSession');
    const on = { MAINTENANCE_ENDPOINTS_ENABLED: 'true', MAINTENANCE_TOKEN: TOKEN };
    expect(testSessionAllowed({}, TEST_URI)).toBe(false);
    expect(testSessionAllowed({ MAINTENANCE_ENDPOINTS_ENABLED: 'true' }, TEST_URI)).toBe(false);
    expect(testSessionAllowed({ ...on, MAINTENANCE_TOKEN: 'short' }, TEST_URI)).toBe(false);
    expect(testSessionAllowed(on, OTHER_URI)).toBe(false);
    expect(testSessionAllowed(on, TEST_URI)).toBe(true);
    expect(testSessionAllowed(STAGING, STAGING.MONGODB_URI!)).toBe(true);
    expect(testSessionAllowed({ ...STAGING, MAINTENANCE_ENDPOINTS_ENABLED: undefined }, STAGING.MONGODB_URI!)).toBe(false);
  });

  it('refuses a staging server that is not isolated', async () => {
    const { testSessionAllowed } = await import('../src/maintenance/testSession');
    expect(testSessionAllowed({ ...STAGING, MONGODB_URI: 'mongodb://ksa-db.internal:27017/enara' }, 'mongodb://ksa-db.internal:27017/enara')).toBe(false);
    expect(testSessionAllowed({ ...STAGING, JWT_SECRET: 'short' }, STAGING.MONGODB_URI!)).toBe(false);
    expect(testSessionAllowed({ ...STAGING, ENARA_STAGING: 'false', NODE_ENV: 'test' }, STAGING.MONGODB_URI!)).toBe(false);
  });

  it('hard refuses on production markers, even on the test cluster', async () => {
    const { productionMarker, testSessionAllowed } = await import('../src/maintenance/testSession');
    const on = { MAINTENANCE_ENDPOINTS_ENABLED: 'true', MAINTENANCE_TOKEN: TOKEN };
    expect(productionMarker({ NODE_ENV: 'production' })).toMatch(/NODE_ENV=production/);
    expect(testSessionAllowed({ ...on, NODE_ENV: 'production' }, TEST_URI)).toBe(false);
    for (const site of ['https://enara.app', 'https://www.enara.app', 'https://test.enara.app']) {
      expect(productionMarker({ FRONTEND_URL: site })).toMatch(/production or frozen site/);
      expect(testSessionAllowed({ ...on, FRONTEND_URL: site }, TEST_URI)).toBe(false);
      expect(testSessionAllowed({ ...STAGING, CORS_ALLOWED_ORIGINS: `https://lms-test.enara.app,${site}` }, STAGING.MONGODB_URI!)).toBe(false);
    }
    expect(productionMarker(STAGING)).toBeNull();
  });

  it('the other maintenance routes keep their own guard (the staging server still gets 404 there)', async () => {
    const { maintenanceAllowed } = await import('../src/maintenance/routes');
    expect(maintenanceAllowed(STAGING, STAGING.MONGODB_URI!)).toBe(false);
  });
});

describe('POST /api/maintenance/test-session', () => {
  beforeEach(async () => {
    setEnv({ MONGODB_URI: TEST_URI, MAINTENANCE_ENDPOINTS_ENABLED: 'true', MAINTENANCE_TOKEN: TOKEN, NODE_ENV: 'test', FRONTEND_URL: undefined });
    await seedAccounts();
  });

  it('404 when switched off, and on another database', async () => {
    setEnv({ MAINTENANCE_ENDPOINTS_ENABLED: undefined });
    expect((await post({ email: 'lt-s1@lms-test.example' })).status).toBe(404);
    setEnv({ MAINTENANCE_ENDPOINTS_ENABLED: 'true', MONGODB_URI: OTHER_URI });
    expect((await post({ email: 'lt-s1@lms-test.example' })).status).toBe(404);
  });

  it('404 on a production marker', async () => {
    setEnv({ FRONTEND_URL: 'https://test.enara.app' });
    expect((await post({ email: 'lt-s1@lms-test.example' })).status).toBe(404);
  });

  it('401 without the maintenance token', async () => {
    expect((await post({ email: 'lt-s1@lms-test.example' }, 'Bearer nope')).status).toBe(401);
    expect((await post({ email: 'lt-s1@lms-test.example' }, '')).status).toBe(401);
  });

  it('refuses every account that is not an unchanged seed learner', async () => {
    const cases: [string, number, string][] = [
      ['', 400, 'EMAIL_REQUIRED'],
      ['nobody@lms-test.example', 404, 'NOT_A_SEED_LEARNER'],
      ['off@lms-test.example', 404, 'NOT_A_SEED_LEARNER'],
      ['t1@lms-test.example', 403, 'NOT_A_LEARNER'],
      ['reset@lms-test.example', 403, 'ACCOUNT_CHANGED'],
      ['someone@school.enara.app', 403, 'NOT_SEEDED'],
      ['person@lms-test.example', 403, 'USED_BY_A_PERSON'],
    ];
    for (const [email, status, code] of cases) {
      const r = await post({ email });
      expect([email, r.status, r.body.code]).toEqual([email, status, code]);
      expect(r.body.token).toBeUndefined();
    }
    expect(await mongoose.connection.collection('maintenance_test_sessions').countDocuments()).toBe(0);
  });

  it('refuses a life over 30 minutes', async () => {
    for (const minutes of [31, 0, 1.5, 'x']) expect((await post({ email: 'lt-s1@lms-test.example', minutes })).status).toBe(400);
  });

  it('issues one learner session of at most 30 minutes, audited without the token', async () => {
    const { logger } = await import('../src/utils/logging');
    const info = vi.spyOn(logger, 'info');
    const r = await post({ email: 'LT-S1@lms-test.example' });
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    const claims = jwt.verify(r.body.token, JWT_SECRET) as jwt.JwtPayload;
    expect(claims).toMatchObject({ sub: String(ids.lt), role: 'student', studentId: 'LT-S1', tv: 0, typ: 'access' });
    expect(claims.exp! - claims.iat!).toBe(30 * 60);
    const audit = await mongoose.connection.collection('maintenance_test_sessions').find().toArray();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ userId: String(ids.lt), email: 'lt-s1@lms-test.example' });
    expect(JSON.stringify(audit)).not.toContain(r.body.token);
    const lines = JSON.stringify(info.mock.calls);
    expect(lines).toContain('maintenance_test_session');
    expect(lines).not.toContain(r.body.token);
    info.mockRestore();
    // A shorter life on request; the account (a full-seed learner listed in seed_registry, automated sign-ins only) is allowed.
    const s = await post({ email: 'farida.fahmy@school.enara.app', minutes: 5 });
    expect(s.status).toBe(200);
    const c = jwt.verify(s.body.token, JWT_SECRET) as jwt.JwtPayload;
    expect(c.exp! - c.iat!).toBe(5 * 60);
    // The password is untouched.
    expect((await mongoose.connection.collection('users').findOne({ _id: ids.full }))?.password).toBe('x');
  });

  it('at most 10 sessions per hour', async () => {
    const audit = mongoose.connection.collection('maintenance_test_sessions');
    await audit.insertMany(Array.from({ length: 9 }, () => ({ at: new Date(), userId: 'x', email: 'x', expiresAt: new Date() })));
    await audit.insertOne({ at: new Date(Date.now() - 2 * 3600_000), userId: 'old', email: 'old', expiresAt: new Date() });
    expect((await post({ email: 'lt-s1@lms-test.example' })).status).toBe(200);
    const r = await post({ email: 'lt-s1@lms-test.example' });
    expect(r.status).toBe(429);
    expect(r.body.token).toBeUndefined();
  });

  it('a seed parent (in seed_registry) gets a parent session: the same claims as a parent sign-in, audited with role parent', async () => {
    const r = await post({ email: 'parent01@riyadh.school.enara.app', minutes: 10 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const claims = jwt.verify(r.body.token, JWT_SECRET) as jwt.JwtPayload;
    // Exactly what signToken (a parent's own sign-in) puts in: role parent, no school, no learner, token version 0.
    expect(claims).toMatchObject({ sub: String(ids.parent), role: 'parent', tv: 0, typ: 'access' });
    expect(claims.institutionId).toBeUndefined();
    expect(claims.studentId).toBeUndefined();
    expect(claims.pv).toBeUndefined();
    expect(claims.exp! - claims.iat!).toBe(10 * 60);
    const audit = await mongoose.connection.collection('maintenance_test_sessions').find().toArray();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ userId: String(ids.parent), role: 'parent' });
    expect(JSON.stringify(audit)).not.toContain(r.body.token);
    // The session opens the parent screens (role parent) and nothing for staff.
    const a = await request(await app()).get('/api/parents/learners').set('Authorization', `Bearer ${r.body.token}`);
    expect(a.status).toBe(200);
    expect((await request(await app()).get('/api/admin/users').set('Authorization', `Bearer ${r.body.token}`)).status).toBeGreaterThanOrEqual(403);
  });

  it('parents: only from seed_registry (the seed domain alone is not enough); changed or person-used parents and every staff role refused', async () => {
    const cases: [string, number, string][] = [
      ['parent.1@lms-test.example', 403, 'NOT_SEEDED'],
      ['real.parent@gmail.example', 403, 'NOT_SEEDED'],
      ['parent02@riyadh.school.enara.app', 403, 'ACCOUNT_CHANGED'],
      ['parent03@riyadh.school.enara.app', 403, 'USED_BY_A_PERSON'],
      ['admin@riyadh.school.enara.app', 403, 'NOT_A_LEARNER'],
      ['fahad.alshehri@riyadh.school.enara.app', 403, 'NOT_A_LEARNER'],
      ['heba.hegazy@school.enara.app', 403, 'NOT_A_LEARNER'],
      ['mariam.shawky@school.enara.app', 403, 'NOT_A_LEARNER'],
    ];
    for (const [email, status, code] of cases) {
      const r = await post({ email });
      expect([email, r.status, r.body.code]).toEqual([email, status, code]);
      expect(r.body.token).toBeUndefined();
    }
    expect(await mongoose.connection.collection('maintenance_test_sessions').countDocuments()).toBe(0);
  });

  it('the smart-screen CI override still takes seed learners only (never a parent)', async () => {
    const { seedLearner } = await import('../src/maintenance/testSession');
    await expect(seedLearner('parent01@riyadh.school.enara.app')).rejects.toMatchObject({ code: 'NOT_A_LEARNER' });
  });
});
