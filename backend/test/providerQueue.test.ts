import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Saudi pack PR 18: the in-process limit on model calls in flight (providerQueue) and the gateway's 429 handling. A burst queues
// instead of reaching the provider at once; the wait is bounded (AI_BUSY, the provider never called); a 429 is retried once, after
// Retry-After, with the slot given back while it waits. In-memory MongoDB for the ledger and budget rows; no real provider.
let mongo: MongoMemoryServer;
let Q: typeof import('../src/services/providerQueue');
let GW: typeof import('../src/services/aiGateway');
let runWithCallContext: typeof import('../src/utils/callContext').runWithCallContext;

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
  Q = await import('../src/services/providerQueue');
  GW = await import('../src/services/aiGateway');
  ({ runWithCallContext } = await import('../src/utils/callContext'));
  GW.setGatewayRetryDelay(0);
});
afterAll(async () => {
  delete process.env.AI_PROVIDER_CONCURRENCY;
  delete process.env.AI_PROVIDER_QUEUE_MS;
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(() => {
  delete process.env.AI_PROVIDER_CONCURRENCY;
  delete process.env.AI_PROVIDER_QUEUE_MS;
  Q.resetProviderQueuesForTests();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const reply = () => ({ model: 'm1', stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5 } });
const META = { feature: 'ai_grading', modelName: 'm1', institutionId: 'instA' };
const inCtx = <T>(fn: () => Promise<T>) => runWithCallContext({ requestId: 'r1', institutionId: 'instA', userId: 'u1', role: 'teacher' }, fn);
const rateLimited = (headers: Record<string, string> = {}) => Object.assign(new Error('rate limited'), { status: 429, headers });

describe('settings', () => {
  it('defaults to 6 in flight and a 20 s wait, and clamps what the environment gives', () => {
    expect(Q.providerConcurrency()).toBe(6);
    expect(Q.providerQueueMs()).toBe(20_000);
    process.env.AI_PROVIDER_CONCURRENCY = '200';
    process.env.AI_PROVIDER_QUEUE_MS = '10';
    expect(Q.providerConcurrency()).toBe(64);
    expect(Q.providerQueueMs()).toBe(1_000);
    process.env.AI_PROVIDER_CONCURRENCY = 'x';
    expect(Q.providerConcurrency()).toBe(6);
  });

  it('reads Retry-After in seconds, as a date, or retry-after-ms, capped at 10 s', () => {
    expect(Q.retryAfterMs({ headers: { 'retry-after': '2' } })).toBe(2_000);
    expect(Q.retryAfterMs({ headers: { 'retry-after-ms': '150' } })).toBe(150);
    expect(Q.retryAfterMs({ headers: new Headers({ 'retry-after': '60' }) })).toBe(10_000);
    const now = Date.parse('2026-12-02T08:00:00Z');
    expect(Q.retryAfterMs({ headers: { 'retry-after': 'Wed, 02 Dec 2026 08:00:03 GMT' } }, now)).toBe(3_000);
    expect(Q.retryAfterMs({ headers: {} })).toBeUndefined();
    expect(Q.retryAfterMs(new Error('x'))).toBeUndefined();
  });
});

describe('the semaphore', () => {
  it('lets `max` through, queues the rest in order, and a timed-out waiter is refused with AI_BUSY and leaves the queue', async () => {
    const s = new Q.Semaphore(() => 2);
    const a = await s.acquire(1_000);
    const b = await s.acquire(1_000);
    expect(s.inFlight).toBe(2);
    const order: string[] = [];
    const c = s.acquire(1_000).then((r) => { order.push('c'); return r; });
    const d = s.acquire(1_000).then((r) => { order.push('d'); return r; });
    const late = s.acquire(30);
    await expect(late).rejects.toMatchObject({ statusCode: 503, code: 'AI_BUSY' });
    expect(s.queued).toBe(2);
    a();
    a(); // releasing twice frees one slot only
    const rc = await c;
    expect(order).toEqual(['c']);
    b();
    const rd = await d;
    expect(order).toEqual(['c', 'd']);
    expect(s.inFlight).toBe(2);
    rc(); rd();
    expect(s.inFlight).toBe(0);
  });
});

describe('through the gateway', () => {
  it('a burst of 12 calls never has more than the limit in flight, and all succeed', async () => {
    process.env.AI_PROVIDER_CONCURRENCY = '3';
    let inFlight = 0, peak = 0;
    const call = async () => { inFlight++; peak = Math.max(peak, inFlight); await sleep(15); inFlight--; return reply(); };
    const out = await Promise.all(Array.from({ length: 12 }, () => inCtx(() => GW.meteredMessage(META, call))));
    expect(out).toHaveLength(12);
    expect(peak).toBe(3);
  });

  it('a call that waits past the bound is refused with AI_BUSY and the provider is never called for it', async () => {
    process.env.AI_PROVIDER_CONCURRENCY = '1';
    process.env.AI_PROVIDER_QUEUE_MS = '1000';
    let calls = 0;
    const slow = async () => { calls++; await sleep(1_300); return reply(); };
    const first = inCtx(() => GW.meteredMessage(META, slow));
    await sleep(20);
    await expect(inCtx(() => GW.meteredMessage(META, slow))).rejects.toMatchObject({ code: 'AI_BUSY' });
    await first;
    expect(calls).toBe(1);
  });

  it('a 429 is retried once after Retry-After, with the slot free while it waits; a second 429 is not retried again', async () => {
    process.env.AI_PROVIDER_CONCURRENCY = '1';
    let n = 0;
    const flaky = async () => { n++; if (n === 1) throw rateLimited({ 'retry-after-ms': '120' }); return reply(); };
    const t = Date.now();
    const a = inCtx(() => GW.meteredMessage({ ...META, maxAttempts: 2 }, flaky));
    await sleep(20);
    // While the first call waits out its Retry-After, the only slot is free for another call.
    let otherRan = false;
    await inCtx(() => GW.meteredMessage(META, async () => { otherRan = true; return reply(); }));
    expect(otherRan).toBe(true);
    await a;
    expect(Date.now() - t).toBeGreaterThanOrEqual(110);
    expect(n).toBe(2);

    let m = 0;
    const always429 = async () => { m++; throw rateLimited(); };
    await expect(inCtx(() => GW.meteredMessage({ ...META, maxAttempts: 3 }, always429))).rejects.toMatchObject({ status: 429 });
    expect(m).toBe(2); // the first try and one retry only, though three attempts were allowed

    let k = 0;
    const overloaded = async () => { k++; throw Object.assign(new Error('overloaded'), { status: 529 }); };
    await expect(inCtx(() => GW.meteredMessage({ ...META, maxAttempts: 3 }, overloaded))).rejects.toMatchObject({ status: 529 });
    expect(k).toBe(3); // other retryable failures keep their usual attempts
  });

  it('a stream holds its slot until it ends and gives it back', async () => {
    process.env.AI_PROVIDER_CONCURRENCY = '1';
    const stream = () => {
      const events = [{ type: 'content_block_delta' }, { type: 'message_stop' }];
      return { async *[Symbol.asyncIterator]() { for (const e of events) { await sleep(10); yield e; } }, finalMessage: async () => reply(), abort: () => undefined };
    };
    const drain = async () => { const out: unknown[] = []; for await (const e of GW.meteredStream(META, stream)) out.push(e); return out.length; };
    const counts = await Promise.all([inCtx(drain), inCtx(drain)]);
    expect(counts).toEqual([2, 2]);
    // Both finished one after the other through one slot; a third gets it at once.
    expect(await inCtx(drain)).toBe(2);
  });
});
