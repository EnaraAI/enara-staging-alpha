import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Saudi pack PR 18: the one-off release of false "unknown cost" exposure. Only reservations settled with an unknown cost whose ledger
// row is a rejection before any work (429, 408, no connection), and whose counters are all named, are settled at $0; settled spend,
// other unknown costs and other counters are untouched; a second release finds nothing.
describe('release false exposure', () => {
  let mongo: MongoMemoryServer;
  let X: typeof import('../src/maintenance/releaseExposure');
  const ENV = 'test_spend:__environment__', DAY = 'SCH:day:2026-12-02', OTHER = 'OTHER:day:2026-12-02';
  const at = new Date('2026-12-02T06:00:00Z');
  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    Object.assign(process.env, {
      NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h',
      JWT_ISSUER: 'enara-backend', JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
      CORS_ALLOWED_ORIGINS: 'http://localhost:5173', ENARA_ORCHESTRATOR_URL: 'http://127.0.0.1:9999', ENARA_API_KEY: 'test-orchestrator-key',
      AI_ENGINE_URL: 'http://127.0.0.1:9998', AWS_S3_BUCKET: 'test-bucket', TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false',
    });
    (await import('../src/config/env')).resetConfigForTests();
    await mongoose.connect(mongo.getUri());
    X = await import('../src/maintenance/releaseExposure');
    const db = mongoose.connection;
    const M = 1_000_000;
    const ledger = (key: string, status: string, errorCode?: string, cost: number | null = null) =>
      ({ id: `L-${key}`, operationKey: key, institutionId: 'SCH', feature: 'ai_grading', modelName: 'm', attempt: 1, status, ...(errorCode ? { errorCode } : {}), costInternal: cost, createdAt: at });
    await db.collection('usage_ledger').insertMany([
      ledger('a429', 'error', 'http_429'), ledger('b408', 'error', 'http_408'), ledger('c500', 'error', 'http_500'),
      ledger('dok', 'ok', undefined, 0.01), ledger('eother', 'error', 'http_429'), ledger('fold', 'error', 'http_429'),
    ]);
    await db.collection('usage_ledger').updateOne({ operationKey: 'fold' }, { $set: { createdAt: new Date('2026-11-01T00:00:00Z') } });
    const res = (id: string, counters: string[], actualMicros: number | null, amount = 0.02 * M) =>
      ({ _id: id, institutionId: 'SCH', feature: 'ai_grading', provider: 'anthropic', kind: 'standard', amountMicros: amount, counters, status: 'settled', actualMicros, createdAt: at, expiresAt: at });
    await db.collection('budget_reservations').insertMany([
      res('a429', [DAY], null), res('a429:test_spend', [ENV], null), // released: 0.02 off DAY and off ENV
      res('b408', [DAY], null), // released
      res('c500', [DAY], null), // a 500: the provider may have worked; kept
      res('dok', [DAY], 0.01 * M), // real spend; kept
      res('eother', [OTHER], null), // a counter not named; kept
      res('fold', [DAY], null), // before `since`; kept
    ] as never[]);
    await db.collection('budget_counters').insertMany([
      { _id: DAY, institutionId: 'SCH', committedMicros: 0.11 * M, settledMicros: 0.01 * M, unknownMicros: 0.10 * M, alerts: [], expiresAt: new Date(Date.now() + 86400_000) },
      { _id: ENV, institutionId: '__test_spend__', committedMicros: 0.02 * M, settledMicros: 0, unknownMicros: 0.02 * M, alerts: [], expiresAt: new Date(Date.now() + 86400_000) },
      { _id: OTHER, institutionId: 'OTHER', committedMicros: 0.02 * M, settledMicros: 0, unknownMicros: 0.02 * M, alerts: [], expiresAt: new Date(Date.now() + 86400_000) },
    ] as never[]);
  }, 120_000);
  afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });

  it('scans (read only), releases exactly what it found, and is idempotent', async () => {
    const since = new Date('2026-12-02T00:00:00Z');
    expect(X.checkCounters(['a', 'b'])).toEqual(['a', 'b']);
    expect(X.checkCounters(['bad id'])).toBeNull();
    const scan = await X.scanExposure([ENV, DAY], since);
    expect(scan).toMatchObject({ reservations: 3, byCode: { http_429: 2, http_408: 1 }, skippedOtherCounters: 1,
      perCounter: [{ id: ENV, releaseUsd: 0.02 }, { id: DAY, releaseUsd: 0.04 }] });
    expect(await X.releaseExposure([ENV, DAY], since, 2, 'owner')).toHaveProperty('error');
    const out = await X.releaseExposure([ENV, DAY], since, 3, 'owner');
    if ('error' in out) throw new Error(out.error);
    expect(out.released).toBe(3);
    expect(out.before).toEqual([{ id: ENV, committedUsd: 0.02, settledUsd: 0, unknownUsd: 0.02 }, { id: DAY, committedUsd: 0.11, settledUsd: 0.01, unknownUsd: 0.1 }]);
    expect(out.after).toEqual([{ id: ENV, committedUsd: 0, settledUsd: 0, unknownUsd: 0 }, { id: DAY, committedUsd: 0.07, settledUsd: 0.01, unknownUsd: 0.06 }]);
    const db = mongoose.connection;
    expect((await db.collection('budget_counters').findOne({ _id: OTHER } as never))?.committedMicros).toBe(20_000);
    expect((await db.collection('budget_reservations').findOne({ _id: 'a429' } as never))?.actualMicros).toBe(0);
    expect((await db.collection('budget_reservations').findOne({ _id: 'c500' } as never))?.actualMicros).toBeNull();
    expect(await db.collection('audit_events').countDocuments({ action: 'ai_budget_false_exposure_released' })).toBe(1);
    expect((await X.scanExposure([ENV, DAY], since)).reservations).toBe(0);
  });
});
