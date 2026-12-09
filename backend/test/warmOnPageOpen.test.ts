// Option A (owner, 9 Dec 2026, latency fix): when the lesson page or its Tutor tab opens, every service the call needs wakes in
// parallel (voice, tutor model, listening, the live teacher's card), each at most once a minute per server.
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const w = vi.hoisted(() => ({ voice: vi.fn(() => true), model: vi.fn(() => true), listen: vi.fn(() => true), card: vi.fn(() => true) }));
vi.mock('../src/middleware/auth.middleware', () => ({ authMiddleware: (_q: unknown, _s: unknown, n: () => void) => n(), requireRole: () => (_q: unknown, _s: unknown, n: () => void) => n() }));
vi.mock('../src/services/ourVoice', async (orig) => ({ ...(await orig<object>()), warmOurVoiceForPage: w.voice }));
vi.mock('../src/services/llmWarmup', async (orig) => ({ ...(await orig<object>()), wakeMainModelForPage: w.model }));
vi.mock('../src/services/ourListen', async (orig) => ({ ...(await orig<object>()), warmOurListenForPage: w.listen }));
vi.mock('../src/services/avatarWarm', async (orig) => ({ ...(await orig<object>()), warmAvatarCard: w.card }));

describe('POST /api/avatar/warm', () => {
  it('the page or the Tutor tab opened: voice, tutor model, listening and the teacher card all wake (not only at Start call)', async () => {
    const { default: router } = await import('../src/routes/avatar.routes');
    const app = express().use(express.json()).use('/api/avatar', router);
    expect((await request(app).post('/api/avatar/warm').send({})).status).toBe(204);
    await vi.waitFor(() => expect(w.card).toHaveBeenCalledTimes(1));
    expect([w.voice, w.model, w.listen].map((f) => f.mock.calls.length)).toEqual([1, 1, 1]);
    expect(w.listen.mock.calls[0][1]).toBe('egy');
    await request(app).post('/api/avatar/warm').send({ lang: 'english', when: 'call' });
    await vi.waitFor(() => expect(w.card).toHaveBeenCalledTimes(2));
    expect(w.listen.mock.calls[1][1]).toBe('en');
  });
});

describe('warmOurListenForPage', () => {
  const env = { ...process.env };
  beforeEach(async () => {
    process.env.ENARA_ENGINE_V2 = 'ourListen,ourListenEn';
    process.env.ENARA_LISTEN_URL = 'https://mohamedsaberelkholy--enara-listen-listen-web.us-east.modal.run';
    process.env.MAINTENANCE_CI_TOKEN = 'c'.repeat(40);
    (await vi.importActual<typeof import('../src/services/ourListen')>('../src/services/ourListen')).resetListenPageWarm();
  });
  afterEach(() => { process.env = { ...env }; });
  it('wakes the pool the lesson listens with, at most once a minute per pool; nothing when listening is off', async () => {
    const { warmOurListenForPage } = await vi.importActual<typeof import('../src/services/ourListen')>('../src/services/ourListen');
    const f = vi.fn(async () => new Response('{}', { status: 200 }));
    expect(warmOurListenForPage(f as unknown as typeof fetch, 'egy', 1_000_000)).toBe(true);
    expect(warmOurListenForPage(f as unknown as typeof fetch, 'egy', 1_030_000)).toBe(false);
    expect(warmOurListenForPage(f as unknown as typeof fetch, 'en', 1_030_000)).toBe(true);
    expect(warmOurListenForPage(f as unknown as typeof fetch, 'egy', 1_061_000)).toBe(true);
    expect((f.mock.calls as unknown as [string][]).map((c) => c[0])).toEqual([
      'https://mohamedsaberelkholy--enara-listen-listen-web.us-east.modal.run/warm',
      'https://mohamedsaberelkholy--enara-listen-listenen-web.us-east.modal.run/warm',
      'https://mohamedsaberelkholy--enara-listen-listen-web.us-east.modal.run/warm',
    ]);
    process.env.ENARA_ENGINE_V2 = '';
    expect(warmOurListenForPage(f as unknown as typeof fetch, 'egy', 2_000_000)).toBe(false);
  });
});
