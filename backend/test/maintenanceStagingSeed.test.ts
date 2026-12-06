import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The seed routes on an isolated staging server off the test cluster (src/maintenance/stagingSeed.ts, the KSA lms-test server):
// their own strict guard (switch, token, ENARA_STAGING + stagingProblems() empty, no production marker); on the test cluster they
// step aside for the shared routes; passwords only from the server's SEED_USER_PASSWORD. Every refusal has a test here.

vi.mock('../src/maintenance/envCheck', () => ({ runEnvCheck: vi.fn(async () => ({ ok: true, checks: [{ name: 'mongo', vars: ['MONGODB_URI'], state: 'ok', required: true }] })) }));

const TOKEN = 't'.repeat(40);
const PASSWORD = 'p'.repeat(16);
const TEST_URI = 'mongodb+srv://u:p@enara-lms-test.abc123.mongodb.net/enara_staging_alpha';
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
// The HTTP tests run the app under NODE_ENV=test (production config wants every production service); the guard is the same.
const HTTP: NodeJS.ProcessEnv = { ...STAGING, NODE_ENV: 'test' };
const KEYS = [...Object.keys(STAGING), 'MAINTENANCE_TOKEN', 'SEED_USER_PASSWORD'];

let mongo: MongoMemoryServer;
let resetConfig: () => void;
let saved: Record<string, string | undefined> = {};
function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  resetConfig();
}
const app = async () => (await import('../src/app')).createApp();
const call = async (method: 'get' | 'post', path: string, body: unknown = {}, auth = `Bearer ${TOKEN}`) => {
  const r = request(await app())[method](`/api/maintenance${path}`).set('Authorization', auth);
  return method === 'post' ? r.send(body as object) : r;
};
const users = () => mongoose.connection.collection('users');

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

describe('guard (these routes only)', () => {
  it('passes only on an isolated staging server with the switch and a token', async () => {
    const { stagingSeedAllowed } = await import('../src/maintenance/stagingSeed');
    const uri = STAGING.MONGODB_URI!;
    expect(stagingSeedAllowed(STAGING, uri)).toBe(true);
    expect(stagingSeedAllowed({ ...STAGING, MAINTENANCE_ENDPOINTS_ENABLED: undefined }, uri)).toBe(false);
    expect(stagingSeedAllowed({ ...STAGING, MAINTENANCE_CI_TOKEN: 'short' }, uri)).toBe(false);
    expect(stagingSeedAllowed({ ...STAGING, ENARA_STAGING: undefined, NODE_ENV: 'test' }, uri)).toBe(false);
  });

  it('refuses a staging server that is not isolated (stagingProblems not empty)', async () => {
    const { stagingSeedAllowed } = await import('../src/maintenance/stagingSeed');
    expect(stagingSeedAllowed({ ...STAGING, MONGODB_URI: 'mongodb://ksa-db.internal:27017/enara' }, 'mongodb://ksa-db.internal:27017/enara')).toBe(false);
    expect(stagingSeedAllowed({ ...STAGING, JWT_SECRET: 'short' }, STAGING.MONGODB_URI!)).toBe(false);
    expect(stagingSeedAllowed({ ...STAGING, R2_BUCKET: 'enara-files' }, STAGING.MONGODB_URI!)).toBe(false);
  });

  it('hard refuses on production markers', async () => {
    const { stagingSeedAllowed } = await import('../src/maintenance/stagingSeed');
    for (const site of ['https://enara.app', 'https://www.enara.app', 'https://test.enara.app']) {
      expect(stagingSeedAllowed({ ...STAGING, FRONTEND_URL: site }, STAGING.MONGODB_URI!)).toBe(false);
      expect(stagingSeedAllowed({ ...STAGING, CORS_ALLOWED_ORIGINS: `https://lms-test.enara.app,${site}` }, STAGING.MONGODB_URI!)).toBe(false);
    }
    expect(stagingSeedAllowed({ ...STAGING, ENARA_STAGING: 'false' }, STAGING.MONGODB_URI!)).toBe(false); // NODE_ENV=production alone
  });

  it('steps aside on the test cluster (the shared routes answer there, unchanged)', async () => {
    const { stagingSeedAllowed } = await import('../src/maintenance/stagingSeed');
    expect(stagingSeedAllowed({ ...STAGING, MONGODB_URI: TEST_URI }, TEST_URI)).toBe(false);
  });
});

describe('HTTP on the staging server', () => {
  beforeEach(async () => {
    setEnv({ ...HTTP, MAINTENANCE_TOKEN: undefined, SEED_USER_PASSWORD: PASSWORD });
    await mongoose.connection.db!.dropDatabase();
  });

  it('401 without the maintenance token', async () => {
    expect((await call('post', '/seed-lms-test', {}, 'Bearer nope')).status).toBe(401);
    expect((await call('get', '/seed-counts', {}, '')).status).toBe(401);
    expect(await users().countDocuments()).toBe(0);
  });

  // (A staging server that is not isolated, or names a production site, does not start at all: config/env.ts runs
  // assertStagingIsolation; the guard tests above cover both.)
  it('404 when switched off or not a staging server', async () => {
    for (const env of [{ MAINTENANCE_ENDPOINTS_ENABLED: undefined }, { ENARA_STAGING: undefined }, { ENARA_STAGING: undefined, FRONTEND_URL: 'https://enara.app' }]) {
      setEnv({ ...HTTP, SEED_USER_PASSWORD: PASSWORD, ...env });
      expect((await call('post', '/seed-lms-test')).status).toBe(404);
      expect((await call('post', '/full-seed', { action: 'run' })).status).toBe(404);
    }
    expect(await users().countDocuments()).toBe(0);
  });

  it('the other maintenance routes stay closed (404)', async () => {
    for (const path of ['/migrate', '/enrollment-backfill', '/llm-ping', '/health-check/remove']) expect((await call('post', path)).status).toBe(404);
    expect((await call('get', '/status')).status).toBe(404);
  });

  it('refuses remove and the other full-seed actions', async () => {
    for (const action of ['remove', 'remove-saudi', 'remove-family', 'nope', undefined]) {
      const r = await call('post', '/full-seed', { action });
      expect([action, r.status]).toEqual([action, 400]);
    }
  });

  it('refuses a password in the body (only the server password is used)', async () => {
    expect((await call('post', '/seed-lms-test', { password: 'q'.repeat(20) })).status).toBe(400);
    expect((await call('post', '/full-seed', { action: 'run-saudi', password: 'q'.repeat(20) })).status).toBe(400);
    expect(await users().countDocuments()).toBe(0);
  });

  it('refuses and writes nothing without SEED_USER_PASSWORD, or with one too short', async () => {
    setEnv({ SEED_USER_PASSWORD: undefined });
    for (const [path, body] of [['/seed-lms-test', {}], ['/full-seed', { action: 'run' }], ['/full-seed', { action: 'run-saudi' }], ['/full-seed', { action: 'run-family' }]] as const) {
      const r = await call('post', path, body);
      expect([path, r.status, r.text.includes(PASSWORD)]).toEqual([path, 409, false]);
    }
    setEnv({ SEED_USER_PASSWORD: 'short-pw-11' });
    expect((await call('post', '/seed-lms-test')).status).toBe(409);
    expect(await users().countDocuments()).toBe(0);
  });

  it('seeds with the server password, never returns or logs it, twice without duplicates, and the learners get test sessions', async () => {
    const { logger } = await import('../src/utils/logging');
    const info = vi.spyOn(logger, 'info');
    const first = await call('post', '/seed-lms-test');
    expect(first.status).toBe(200);
    expect(first.text).not.toContain(PASSWORD);
    const n = await users().countDocuments();
    expect(n).toBeGreaterThan(5);
    expect((await call('post', '/seed-lms-test')).status).toBe(200);
    expect(await users().countDocuments()).toBe(n);
    expect(JSON.stringify(info.mock.calls)).not.toContain(PASSWORD);

    const counts = await call('get', '/seed-counts');
    expect(counts.status).toBe(200);
    expect(counts.body.seedUsers.student).toBeGreaterThan(0);
    expect(counts.body.schools).toBe(2);
    expect(counts.text).not.toMatch(/@lms-test\.example/);

    const learner = await users().findOne({ role: 'student', email: /@lms-test\.example$/ });
    const s = await request(await app()).post('/api/maintenance/test-session').set('Authorization', `Bearer ${TOKEN}`).send({ email: learner!.email, minutes: 5 });
    expect(s.status).toBe(200);
  });

  it('the deploy health check is served here too (token needed); without LTI it says so instead of 404', async () => {
    expect((await call('post', '/health-check/setup', {}, 'Bearer nope')).status).toBe(401);
    expect((await call('post', '/health-check/run', {}, '')).status).toBe(401);
    const setup = await call('post', '/health-check/setup');
    expect(setup.status).toBe(409);
    expect(setup.body.code).toBe('lti_not_enabled');
    const run = await call('post', '/health-check/run');
    expect(run.status).toBe(200);
    expect(run.body.ok).toBe(false);
    // the mock LMS's sign-in needs the maintenance token here as on the test cluster
    expect((await request(await app()).get('/api/maintenance/mock-lms/auth')).status).toBe(401);
  });

  it('env check (read-only) answers', async () => {
    const r = await call('post', '/env-check');
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
  });
});

describe('on the test cluster', () => {
  it('the shared routes answer as before; the staging-only counts route does not exist there', async () => {
    setEnv({ ...HTTP, ENARA_STAGING: undefined, MONGODB_URI: TEST_URI, MAINTENANCE_TOKEN: TOKEN, SEED_USER_PASSWORD: undefined });
    expect((await call('get', '/seed-counts')).status).toBe(404);
    expect((await call('post', '/seed-lms-test', {})).status).toBe(400); // the shared route: the password is in the body there
    expect((await call('post', '/full-seed', { action: 'status' })).status).toBe(200);
  });
});
