import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// lms-ai-test-cap (owner, 7 Dec 2026): the environment test-spend cap filled and the tutor answered "The AI testing limit for this
// environment has been reached". Our own served models (Gemma on Modal, our voice, our avatar room) are not held under the cap; paid
// providers stay capped, and a paid fallback answer to a Gemma turn is counted after the fact. In-memory MongoDB, no provider calls.
let mongo: MongoMemoryServer;
let B: typeof import('../src/services/aiBudget');
let GW: typeof import('../src/services/aiGateway');
let M: typeof import('../src/models/OrgBudget');
let env: typeof import('../src/config/env');

const OWN = { TUTOR_LLM_PROVIDER: 'own', TUTOR_LLM_ENDPOINT: 'https://enaraai--tutor-gemma-serve.us-east.modal.run/v1', TUTOR_LLM_MODEL: 'gemma-4-31b', TUTOR_LLM_API_KEY: 'k' };
const ENV_COUNTER = 'test_spend:__environment__';

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  Object.assign(process.env, {
    NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h',
    JWT_ISSUER: 'enara-backend', JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
    CORS_ALLOWED_ORIGINS: 'http://localhost:5173', ENARA_ORCHESTRATOR_URL: 'http://127.0.0.1:9999', ENARA_API_KEY: 'test-orchestrator-key',
    AI_ENGINE_URL: 'http://127.0.0.1:9998', AWS_S3_BUCKET: 'test-bucket', TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false', ANTHROPIC_API_KEY: 'test-key',
  });
  env = await import('../src/config/env');
  await mongoose.connect(mongo.getUri());
  B = await import('../src/services/aiBudget');
  GW = await import('../src/services/aiGateway');
  M = await import('../src/models/OrgBudget');
  for (const m of [M.OrgBudget, M.BudgetCounter, M.BudgetReservation]) await m.createIndexes();
  GW.setGatewayRetryDelay(0);
});
afterAll(async () => {
  for (const k of ['AI_TEST_SPEND_CAP_USD', 'AI_TEST_SPEND_ID', ...Object.keys(OWN)]) delete process.env[k];
  env.resetConfigForTests();
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  for (const c of ['org_budgets', 'ai_controls', 'budget_counters', 'budget_reservations', 'usage_ledger', 'ai_calls', 'rate_limits']) {
    await mongoose.connection.collection(c).deleteMany({});
  }
  for (const k of Object.keys(OWN)) delete process.env[k];
  process.env.AI_TEST_SPEND_CAP_USD = '5';
  process.env.AI_TEST_SPEND_ID = 'capfix';
  env.resetConfigForTests();
  B.forgetAiBudgetCache();
});

/** The environment counter already holds the whole cap (lms-test on 7 Dec 2026). */
const fillCap = () => M.BudgetCounter.create({ _id: ENV_COUNTER, institutionId: B.TEST_SPEND_TENANT, committedMicros: 5_000_000, settledMicros: 5_000_000, unknownMicros: 0, alerts: [], expiresAt: new Date(Date.now() + 86400_000) });
const committed = async (id = ENV_COUNTER) => Number((await M.BudgetCounter.findById(id).lean())?.committedMicros ?? 0);

describe('own served models and the test-spend cap', () => {
  it('a full cap refuses a paid call but not a call to our own served model', async () => {
    await fillCap();
    await expect(B.reserveAiBudget({ key: 'paid', feature: 'tutor_chat', provider: 'anthropic', institutionId: 'instA', upperBoundUsd: 0.01 })).rejects.toMatchObject({ code: 'AI_TEST_SPEND_CAP' });
    const own = await B.reserveAiBudget({ key: 'own', feature: 'tutor_chat', provider: 'anthropic', institutionId: 'instA', upperBoundUsd: 0.01, ownServed: true });
    expect(own.testSpend).toBeUndefined();
    expect(await M.BudgetReservation.findById('own:test_spend').lean()).toBeNull();
    expect(await committed()).toBe(5_000_000);
  });

  it('our voice and our avatar room are exempt for any feature; ElevenLabs stays capped', async () => {
    await fillCap();
    for (const provider of ['enara_voice', 'avatar_gateway']) {
      await expect(B.reserveAiBudget({ key: `k-${provider}`, feature: 'lesson_audio', provider, institutionId: 'instA', upperBoundUsd: 0.01 })).resolves.toBeDefined();
    }
    await expect(B.reserveAiBudget({ key: 'el', feature: 'lesson_audio', provider: 'elevenlabs', institutionId: 'instA', upperBoundUsd: 0.01 })).rejects.toMatchObject({ code: 'AI_TEST_SPEND_CAP' });
  });

  it('ownServedCall: only our main model on modal.run with TUTOR_LLM_PROVIDER=own', () => {
    expect(GW.ownServedCall({ modelName: 'gemma-4-31b' })).toBe(false); // not configured
    Object.assign(process.env, OWN);
    expect(GW.ownServedCall({ modelName: 'gemma-4-31b' })).toBe(true);
    expect(GW.ownServedCall({ modelName: 'claude-opus-5-5' })).toBe(false); // an Anthropic fallback names its own model
    expect(GW.ownServedCall({ provider: 'elevenlabs', modelName: 'gemma-4-31b' })).toBe(false);
    process.env.TUTOR_LLM_PROVIDER = 'deepseek';
    expect(GW.ownServedCall({ modelName: 'gemma-4-31b' })).toBe(false); // DeepSeek is a paid provider
    process.env.TUTOR_LLM_PROVIDER = 'own';
    process.env.TUTOR_LLM_ENDPOINT = 'https://api.example.com/v1';
    expect(GW.ownServedCall({ modelName: 'gemma-4-31b' })).toBe(false); // not our Modal workspace
  });

  it('a Gemma turn runs under a full cap and adds nothing to the counter', async () => {
    Object.assign(process.env, OWN);
    await fillCap();
    const out = await GW.meteredMessage({ feature: 'tutor_chat', modelName: 'gemma-4-31b', institutionId: 'instA', bound: { inputTokens: 1000, outputTokens: 200 } },
      async () => ({ model: 'gemma-4-31b', stop_reason: 'end_turn', usage: { input_tokens: 900, output_tokens: 100 } }));
    expect(out.model).toBe('gemma-4-31b');
    expect(await committed()).toBe(5_000_000);
  });

  it('a Gemma turn the paid fallback answered is counted on the test-spend counters (once)', async () => {
    Object.assign(process.env, OWN, { TUTOR_LLM_PRICE_IN: '1', TUTOR_LLM_PRICE_OUT: '4' });
    await GW.meteredMessage({ feature: 'tutor_chat', modelName: 'gemma-4-31b', institutionId: 'instA', bound: { inputTokens: 1000, outputTokens: 200 } },
      async () => ({ model: 'deepseek-ai/DeepSeek-V4.1-Flash-1017', stop_reason: 'end_turn', usage: { input_tokens: 1_000_000, output_tokens: 250_000 } }));
    expect(await committed()).toBe(2_000_000); // 1M in at $1 + 0.25M out at $4
    expect(await committed('test_spend:capfix')).toBe(2_000_000);
    const rows = await M.BudgetReservation.find({ institutionId: B.TEST_SPEND_TENANT }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'settled', provider: 'anthropic', feature: 'tutor_chat', amountMicros: 2_000_000 });
    delete process.env.TUTOR_LLM_PRICE_IN; delete process.env.TUTOR_LLM_PRICE_OUT;
  });

  it('testSpendRoom: room under the cap, none when full, always room without a cap', async () => {
    expect(await B.testSpendRoom(0.05)).toBe(true);
    await fillCap();
    expect(await B.testSpendRoom(0.05)).toBe(false);
    delete process.env.AI_TEST_SPEND_CAP_USD; delete process.env.AI_TEST_SPEND_ID;
    env.resetConfigForTests();
    expect(await B.testSpendRoom(0.05)).toBe(true);
  });
});
