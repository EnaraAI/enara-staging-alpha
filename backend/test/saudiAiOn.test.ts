import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Saudi pack PR 9: AI runs for a listed school (AI_UNPAUSED_SCHOOLS) while AI is paused for the site, under its own daily cap and the
// test-spend cap. The provider is mocked (no paid call); in-memory MongoDB.
const ai = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('@anthropic-ai/sdk', () => {
  class Anthropic {
    static APIError = class extends Error {};
    messages = { create: ai.create };
    beta = { messages: { create: ai.create, stream: vi.fn() } };
  }
  return { default: Anthropic };
});

let mongo: MongoMemoryServer;
let B: typeof import('../src/services/aiBudget');
let M: typeof import('../src/models/OrgBudget');
let env: typeof import('../src/config/env');
let askForJson: typeof import('../src/services/aiJson').askForJson;
let aiNotice: typeof import('../src/saudi/analysis/plans').aiNotice;
let runWithCallContext: typeof import('../src/utils/callContext').runWithCallContext;

const SA = 'SA-RIYADH-DEMO';
const OTHER = 'LT-SCHOOL-A';
const reply = () => ({ model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: { input_tokens: 1000, output_tokens: 100 }, content: [{ type: 'text', text: '{"ok":true}' }] });
const ask = (inst: string) => runWithCallContext({ requestId: 'r1', institutionId: inst, userId: 'u1', role: 'teacher' }, () =>
  askForJson({ feature: 'sa_group_plan', institutionId: inst, system: 's', user: 'u', maxTokens: 100, validate: (v) => v, allowFallback: false }));
const ledger = () => mongoose.connection.collection('usage_ledger').find({}).toArray();
const setEnv = (over: Record<string, string | undefined>) => {
  for (const [k, v] of Object.entries(over)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  env.resetConfigForTests();
  B.forgetAiBudgetCache();
};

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
  M = await import('../src/models/OrgBudget');
  ({ askForJson } = await import('../src/services/aiJson'));
  ({ aiNotice } = await import('../src/saudi/analysis/plans'));
  ({ runWithCallContext } = await import('../src/utils/callContext'));
  for (const m of [M.OrgBudget, M.BudgetCounter, M.BudgetReservation]) await m.createIndexes();
  (await import('../src/services/aiGateway')).setGatewayRetryDelay(0);
});
afterAll(async () => {
  setEnv({ AI_PAUSED: undefined, AI_UNPAUSED_SCHOOLS: undefined, AI_TEST_SPEND_CAP_USD: undefined, AI_TEST_SPEND_ID: undefined });
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  for (const c of ['org_budgets', 'ai_controls', 'budget_counters', 'budget_reservations', 'usage_ledger', 'ai_calls', 'rate_limits']) await mongoose.connection.collection(c).deleteMany({});
  setEnv({ AI_PAUSED: 'true', AI_UNPAUSED_SCHOOLS: `${SA}:5`, AI_TEST_SPEND_CAP_USD: '5', AI_TEST_SPEND_ID: 'sa9' });
  ai.create.mockReset();
  ai.create.mockResolvedValue(reply());
});

describe('AI_UNPAUSED_SCHOOLS', () => {
  it('reads school ids with an optional daily cap (default $5)', () => {
    const e = (v: string) => ({ AI_UNPAUSED_SCHOOLS: v }) as NodeJS.ProcessEnv;
    expect(B.unpausedSchool(SA, e(`${SA}:5`))).toEqual({ dailyCapUsd: 5 });
    expect(B.unpausedSchool(SA, e(`X:2, ${SA}:2.5`))).toEqual({ dailyCapUsd: 2.5 });
    expect(B.unpausedSchool(SA, e(SA))).toEqual({ dailyCapUsd: 5 });
    expect(B.unpausedSchool(SA, e(`${SA}:0`))).toEqual({ dailyCapUsd: 5 });
    expect(B.unpausedSchool(OTHER, e(`${SA}:5`))).toBeNull();
    expect(B.unpausedSchool('SA-RIYADH', e(`${SA}:5`))).toBeNull();
    expect(B.unpausedSchool(undefined, e(`${SA}:5`))).toBeNull();
    expect(B.unpausedSchool(SA, {} as NodeJS.ProcessEnv)).toBeNull();
  });

  it('a paused school stays paused: refused before the provider, nothing in the ledger', async () => {
    await expect(ask(OTHER)).rejects.toMatchObject({ code: 'AI_PAUSED' });
    expect(ai.create).not.toHaveBeenCalled();
    expect(await ledger()).toHaveLength(0);
  });

  it('the listed school calls the model while the site is paused, metered in the ledger and held to its daily cap', async () => {
    const r = await ask(SA);
    expect(r.value).toEqual({ ok: true });
    expect(ai.create).toHaveBeenCalledTimes(1);
    const rows = await ledger();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ institutionId: SA });
    const day = await mongoose.connection.collection('budget_counters').findOne({ _id: { $regex: `^${SA}:day:` } } as never);
    expect(day).toBeTruthy();
  });

  it('its own pause still stops it', async () => {
    await M.OrgBudget.create({ institutionId: SA, enforcementEnabled: false, aiPaused: true, intendedTools: [] });
    await expect(ask(SA)).rejects.toMatchObject({ code: 'AI_PAUSED' });
    expect(ai.create).not.toHaveBeenCalled();
  });

  it('daily cap reached: refused (AI_BUDGET_EXCEEDED) with no provider call, and the Arabic notice for the template draft', async () => {
    setEnv({ AI_UNPAUSED_SCHOOLS: `${SA}:0.01` });
    // The first call's bound fits under one cent only if it is small; reserve the cap away instead.
    await mongoose.connection.collection('budget_counters').insertOne({ _id: `${SA}:day:${new Date().toISOString().slice(0, 10)}`, institutionId: SA, committedMicros: 10_000, settledMicros: 0, unknownMicros: 0, alerts: [], expiresAt: new Date(Date.now() + 86400_000) } as never);
    const error = await ask(SA).catch((e) => e);
    expect(error).toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
    expect(ai.create).not.toHaveBeenCalled();
    expect(aiNotice(error)).toMatch(/الحدّ اليومي المخصّص للذكاء الاصطناعي/);
    expect(aiNotice({ code: 'AI_TEST_SPEND_CAP' })).toMatch(/حدّ الإنفاق/);
    expect(aiNotice({ code: 'AI_UNAVAILABLE' })).toBeNull();
  });

  it('the global test-spend cap stays the hard stop for the listed school', async () => {
    setEnv({ AI_TEST_SPEND_CAP_USD: '0.000001' });
    await expect(ask(SA)).rejects.toMatchObject({ code: 'AI_TEST_SPEND_CAP' });
    expect(ai.create).not.toHaveBeenCalled();
  });

  it('without the list, every school is paused as before', async () => {
    setEnv({ AI_UNPAUSED_SCHOOLS: undefined });
    await expect(ask(SA)).rejects.toMatchObject({ code: 'AI_PAUSED' });
  });
});
