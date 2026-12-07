import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_AVATAR_WORKER_URL, resetAvatarWarm, warmAvatarCard } from '../src/services/avatarWarm';

// Owner, 7 Dec 2026 (option b): opening the call screen wakes the live teacher's card on Modal ("avw", bearer only).
const ENV = { AVATAR_GATEWAY_URL: 'https://avatar.84-13-140-120.sslip.io', AVATAR_FACTORY_TOKEN: 't'.repeat(40) } as NodeJS.ProcessEnv;
beforeEach(() => { resetAvatarWarm(); process.env.ENARA_ENGINE_V2 = 'avatarLiveTutor'; });
afterEach(() => { delete process.env.ENARA_ENGINE_V2; });
const ok = () => vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));

describe('warmAvatarCard', () => {
  it('posts "avw" with the bearer to the worker, at most once a minute', () => {
    const f = ok();
    expect(warmAvatarCard(f as unknown as typeof fetch, 1_000_000, ENV)).toBe(true);
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(DEFAULT_AVATAR_WORKER_URL);
    expect(JSON.parse(String(init.body))).toEqual({ clip: 'avw', auth: 't'.repeat(40) });
    expect(warmAvatarCard(f as unknown as typeof fetch, 1_030_000, ENV)).toBe(false);
    expect(warmAvatarCard(f as unknown as typeof fetch, 1_061_000, ENV)).toBe(true);
  });

  it('sends nothing when the live teacher is off, the gateway is not configured, or the override is not a Modal address', () => {
    const f = ok();
    delete process.env.ENARA_ENGINE_V2;
    expect(warmAvatarCard(f as unknown as typeof fetch, 1, ENV)).toBe(false);
    process.env.ENARA_ENGINE_V2 = 'avatarLiveTutor';
    expect(warmAvatarCard(f as unknown as typeof fetch, 1, {} as NodeJS.ProcessEnv)).toBe(false);
    expect(warmAvatarCard(f as unknown as typeof fetch, 1, { ...ENV, AVATAR_WORKER_WARM_URL: 'https://evil.example.com' })).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });
});
