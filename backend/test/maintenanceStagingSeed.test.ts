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

  it('ensure-saudi also writes the Waad school once; waad-status counts it; remove-waad is refused (owner, 6 Dec 2026)', async () => {
    const first = await call('post', '/full-seed', { action: 'ensure-saudi' });
    expect(first.status).toBe(200);
    expect(first.body.waad).toMatchObject({ ran: true });
    expect(first.text.includes(PASSWORD)).toBe(false);
    expect((await call('post', '/full-seed', { action: 'ensure-saudi' })).body.waad).toMatchObject({ ran: false });
    const st = await call('post', '/full-seed', { action: 'waad-status' });
    expect(st.status).toBe(200);
    expect(st.body.total).toBeGreaterThan(1000);
    expect((await call('post', '/full-seed', { action: 'remove-waad' })).status).toBe(400);
    // The guide accounts ride on the same step (docs/lms/GUIDE_TOUR.md): reported, never silent; without the full-seed school
    // they are skipped with the reason. guide-status counts them; remove-guide is not served here.
    expect(first.body.guide).toBeDefined();
    expect(first.body.guide.ran === true || typeof first.body.guide.skipped === 'string').toBe(true);
    const gs = await call('post', '/full-seed', { action: 'guide-status' });
    expect(gs.status).toBe(200);
    expect(typeof gs.body.total).toBe('number');
    expect((await call('post', '/full-seed', { action: 'remove-guide' })).status).toBe(400);
  }, 120_000);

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

// The fushaTashkeel eval on the server (src/maintenance/tashkeelEval.ts): our served tutor model only, budgeted as the Saudi demo
// school's call, one question per request; nothing about the model's settings in the reply.
describe('tashkeel eval (POST /tashkeel-eval)', () => {
  const MODEL_KEY = 'model-key-'.repeat(4);
  const LLM = { TUTOR_LLM_PROVIDER: 'own', TUTOR_LLM_ENDPOINT: 'https://served-model.example/v1', TUTOR_LLM_MODEL: 'served-gemma', TUTOR_LLM_API_KEY: MODEL_KEY, AI_UNPAUSED_SCHOOLS: 'SA-RIYADH-DEMO:5', AI_TEST_SPEND_CAP_USD: '5', AI_TEST_SPEND_ID: 'tashkeel-eval-test' };
  const REPLY = '[g:nod] الدَّوْرَةُ الْمَائِيَّةُ هِيَ رِحْلَةُ الْمَاءِ بَيْنَ الْبَحْرِ وَالسَّمَاءِ كُلَّ 365 يَوْمًا. هَلْ تَعْرِفُ كَيْفَ يَتَبَخَّرُ؟';
  const sse = (text: string) => new Response(
    [{ model: 'served-gemma', choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 900, completion_tokens: 60 } }]
      .map((d) => `data: ${JSON.stringify(d)}\n\n`).join('') + 'data: [DONE]\n\n',
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  );
  let modelCalls: { url: string; body: { model?: string; messages?: { content?: unknown }[] }; auth?: string }[] = [];
  const realFetch = globalThis.fetch;
  beforeEach(async () => {
    setEnv({ ...HTTP, MAINTENANCE_TOKEN: undefined, AI_PAUSED: undefined, ...LLM });
    await mongoose.connection.db!.dropDatabase();
    modelCalls = [];
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.startsWith('https://served-model.example/')) return realFetch(input, init);
      modelCalls.push({ url, body: JSON.parse(String(init?.body ?? '{}')), auth: (init?.headers as Record<string, string>)?.Authorization });
      return sse(REPLY);
    });
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    setEnv(Object.fromEntries(Object.keys(LLM).map((k) => [k, undefined])));
  });

  it('401 without the token, 400 for a bad index, 404 when switched off', async () => {
    expect((await call('post', '/tashkeel-eval', { index: 0 }, 'Bearer nope')).status).toBe(401);
    for (const index of [-1, 56, 1.5, '0', undefined]) expect((await call('post', '/tashkeel-eval', { index })).status).toBe(400);
    setEnv({ MAINTENANCE_ENDPOINTS_ENABLED: undefined });
    expect((await call('post', '/tashkeel-eval', { index: 0 })).status).toBe(404);
    expect(modelCalls).toHaveLength(0);
  });

  it('one question through the served model: the live call request, the first full sentence and its voiced form', async () => {
    const r = await call('post', '/tashkeel-eval', { index: 0 });
    expect(r.status).toBe(200);
    expect(modelCalls).toHaveLength(1);
    expect(modelCalls[0].body.model).toBe('served-gemma');
    const prompt = JSON.stringify(modelCalls[0].body.messages);
    expect(prompt).toContain('tashkeel');
    expect(prompt).toContain('الدورة المائية');
    const row = r.body.row;
    expect(r.body.of).toBe(56);
    expect(row).toMatchObject({ index: 0, subject: 'Science', model: 'served-gemma', mainModel: true, low: false });
    expect(row.sentence).toBe('الدَّوْرَةُ الْمَائِيَّةُ هِيَ رِحْلَةُ الْمَاءِ بَيْنَ الْبَحْرِ وَالسَّمَاءِ كُلَّ 365 يَوْمًا.');
    expect(row.voiced).toContain('كُلَّ ثَلَاثِمِئَةٍ وَخَمْسَةٍ وَسِتِّينَ يَوْمًا');
    expect(row.coverage).toBeGreaterThan(0.9);
    // Nothing about the model's settings in the reply.
    expect(r.text).not.toContain(MODEL_KEY);
    expect(r.text).not.toContain('served-model.example');
    // Metered like the Saudi school's call.
    expect(await mongoose.connection.collection('ai_calls').countDocuments({ institutionId: 'SA-RIYADH-DEMO' })).toBeGreaterThan(0);
  });

  it('never Anthropic: refused (nothing sent) when the tutor model is not our served one', async () => {
    setEnv({ TUTOR_LLM_PROVIDER: undefined, ANTHROPIC_API_KEY: 'sk-ant-not-used-' + 'x'.repeat(30) });
    const r = await call('post', '/tashkeel-eval', { index: 0 });
    expect(r.status).toBe(409);
    expect(modelCalls).toHaveLength(0);
    setEnv({ ANTHROPIC_API_KEY: undefined });
  });

  it('the AI pause applies as to the Saudi school: refused without its exemption', async () => {
    setEnv({ AI_UNPAUSED_SCHOOLS: undefined }); // a staging server is paused unless AI_PAUSED=false
    const r = await call('post', '/tashkeel-eval', { index: 0 });
    expect([r.status, r.body.error]).toEqual([409, 'AI_PAUSED']);
    expect(modelCalls).toHaveLength(0);
  });

  it('the provider status only on a model error', async () => {
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => (String(input).startsWith('https://served-model.example/') ? new Response('{"error":"bad key served-model.example"}', { status: 401 }) : realFetch(input, init)));
    const r = await call('post', '/tashkeel-eval', { index: 1 });
    expect([r.status, r.body.error]).toEqual([502, 'tutor model HTTP 401']);
    expect(r.text).not.toContain('served-model.example');
  });
});

describe('attempt-evidence backfill (POST /attempt-evidence-backfill)', () => {
  it('the Saudi demo school only: 400 for any other school, 401 without the token; a dry run writes nothing', async () => {
    setEnv({ ...HTTP, MAINTENANCE_TOKEN: undefined, SEED_USER_PASSWORD: undefined });
    const first = await call('post', '/attempt-evidence-backfill', { institutionId: 'LT-SCHOOL-A' });
    expect([first.status, first.text.slice(0, 120)]).toEqual([400, expect.any(String)]);
    expect((await call('post', '/attempt-evidence-backfill', {})).status).toBe(400);
    expect((await call('post', '/attempt-evidence-backfill', { institutionId: 'SA-RIYADH-DEMO' }, 'Bearer wrong')).status).toBe(401);
    const before = await mongoose.connection.collection('learningevents').countDocuments();
    const r = await call('post', '/attempt-evidence-backfill', { institutionId: 'SA-RIYADH-DEMO' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ dryRun: true, institutionId: 'SA-RIYADH-DEMO', eventsAdded: 0 });
    expect(await mongoose.connection.collection('learningevents').countDocuments()).toBe(before);
  }, 30_000);
});

describe('tester check clean-up (POST /tester-check-cleanup, testerCheckCleanup.ts)', () => {
  it('served here behind the token; refuses anything but a check test of the trial school; apply needs transactions', async () => {
    setEnv({ ...HTTP, MAINTENANCE_TOKEN: undefined, SEED_USER_PASSWORD: undefined });
    expect((await call('post', '/tester-check-cleanup', { action: 'candidates' }, 'Bearer wrong')).status).toBe(401);
    expect((await call('post', '/tester-check-cleanup', {})).status).toBe(400);
    const c = await call('post', '/tester-check-cleanup', { action: 'candidates' });
    expect([c.status, c.body.studentId]).toEqual([200, 'STU-SA-T01']);
    const db = mongoose.connection;
    await db.collection('assessments').insertMany([
      { id: 'ASM-SC-CHECK', title: 'Practice check 1 (202612150300)', institutionId: 'SA-RIYADH-DEMO', questions: [] },
      { id: 'ASM-SC-REAL', title: 'Unit 1: Greetings', institutionId: 'SA-RIYADH-DEMO', questions: [] },
    ]);
    await db.collection('assessmentattempts').insertOne({ id: 'ATT-SC-CHECK', assessmentId: 'ASM-SC-CHECK', assessmentTitle: 'Practice check 1 (202612150300)', studentId: 'STU-SA-T01', status: 'submitted' });
    const bad = await call('post', '/tester-check-cleanup', { action: 'plan', assessmentIds: ['ASM-SC-REAL'] });
    expect([bad.status, bad.body.error]).toEqual([409, expect.stringContaining('ASM-SC-REAL')]);
    const plan = await call('post', '/tester-check-cleanup', { action: 'plan', assessmentIds: ['ASM-SC-CHECK'] });
    expect(plan.status).toBe(200);
    expect(plan.body.ids.attempts).toEqual(['ATT-SC-CHECK']);
    expect(plan.body.transactions).toBe(false); // a standalone test server
    const apply = await call('post', '/tester-check-cleanup', { action: 'apply', assessmentIds: ['ASM-SC-CHECK'] });
    expect(apply.status).toBe(409);
    expect(await db.collection('assessmentattempts').countDocuments({ id: 'ATT-SC-CHECK' })).toBe(1);
  }, 30_000);
});
