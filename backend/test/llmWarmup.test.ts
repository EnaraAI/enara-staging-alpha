import { afterEach, describe, expect, it } from 'vitest';
import { claimSlot, wakeMainModelForPage, warmEveryMs, warmUp, warmupOn } from '../src/services/llmWarmup';

// Warm-up ping (owner, 21 Nov 2026): at most one per window across all instances; off unless dsWarmup and DeepSeek are on.
afterEach(() => { delete process.env.TUTOR_LLM_WARM_MIN; delete process.env.ENARA_ENGINE_V2; delete process.env.TUTOR_LLM_PROVIDER; });
describe('warm-up ping', () => {
  it('window: default 4 minutes, settable 1-30', () => {
    expect(warmEveryMs()).toBe(240_000);
    process.env.TUTOR_LLM_WARM_MIN = '10'; expect(warmEveryMs()).toBe(600_000);
    process.env.TUTOR_LLM_WARM_MIN = '0'; expect(warmEveryMs()).toBe(240_000);
  });
  it('one slot per window: a recent ping makes the claim fail (duplicate key), an old one is taken', async () => {
    let at: Date | null = null;
    const coll = () => ({ findOneAndUpdate: async (f: { at: { $lt: Date } }, u: { $set: { at: Date } }) => {
      if (at && at >= f.at.$lt) { const e = new Error('dup') as Error & { code: number }; e.code = 11000; throw e; }
      const before = at; at = u.$set.at; return before ? { _id: 'deepseek', at: before } : null;
    } });
    const t = new Date('2026-11-21T20:00:00Z');
    expect(await claimSlot(t, coll as never)).toBe(true);
    expect(await claimSlot(new Date(t.getTime() + 60_000), coll as never)).toBe(false);
    expect(await claimSlot(new Date(t.getTime() + 5 * 60_000), coll as never)).toBe(true);
  });
  it('does nothing unless dsWarmup is on and DeepSeek is the provider', async () => {
    expect(warmupOn()).toBe(false);
    expect(await warmUp()).toEqual({ sent: false });
    process.env.ENARA_ENGINE_V2 = 'dsWarmup';
    expect(warmupOn()).toBe(false); // provider not configured
  });
});

// Problem 4 (7 Dec 2026): the lesson page wakes our Gemma when it opens (with the teacher's voice), at most once a minute per server,
// only with mainWake on and the tutor model configured; never on a schedule.
describe('the lesson page wakes the main model', () => {
  afterEach(() => { for (const k of ['TUTOR_LLM_ENDPOINT', 'TUTOR_LLM_API_KEY', 'TUTOR_LLM_MODEL']) delete process.env[k]; });
  it('off without mainWake or without the tutor model', () => {
    let woke = 0;
    expect(wakeMainModelForPage(1_000_000, async () => { woke++; })).toBe(false);
    process.env.ENARA_ENGINE_V2 = 'mainWake';
    expect(wakeMainModelForPage(1_000_000, async () => { woke++; })).toBe(false);
    expect(woke).toBe(0);
  });
  it('on: one wake per page opening, at most one a minute', () => {
    Object.assign(process.env, { ENARA_ENGINE_V2: 'mainWake', TUTOR_LLM_PROVIDER: 'own', TUTOR_LLM_ENDPOINT: 'https://gemma.example', TUTOR_LLM_API_KEY: 'k', TUTOR_LLM_MODEL: 'gemma-4-31b' });
    let woke = 0;
    const wake = async () => { woke++; };
    const t = 10_000_000;
    expect(wakeMainModelForPage(t, wake)).toBe(true);
    expect(wakeMainModelForPage(t + 30_000, wake)).toBe(false);
    expect(wakeMainModelForPage(t + 61_000, wake)).toBe(true);
    expect(woke).toBe(2);
  });
});
