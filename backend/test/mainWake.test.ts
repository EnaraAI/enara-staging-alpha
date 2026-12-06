import { afterEach, describe, expect, it, vi } from 'vitest';

// mainWake (coordinator, 6 Dec 2026): POST /api/avatar/session (a live lesson starting) wakes the main tutor model in the background;
// the lesson starts at once. Named switch, ON on lms-test (deploy/lms-test.flags.json); not part of "all".
const m = vi.hoisted(() => ({ wake: vi.fn(async () => true), ready: vi.fn(() => true) }));
vi.mock('../src/services/llmProvider', async (orig) => ({ ...(await orig<typeof import('../src/services/llmProvider')>()), wakeMainModel: m.wake, deepseekReady: m.ready }));
vi.mock('@vercel/functions', () => ({ waitUntil: (p: Promise<unknown>) => p }));

afterEach(() => { delete process.env.ENARA_ENGINE_V2; m.wake.mockClear(); m.ready.mockReturnValue(true); });

describe('a lesson start wakes the main model', () => {
  it('switch on and our served model configured: one wake in the background, and the request goes on at once', async () => {
    const { wakeOnLessonStart } = await import('../src/services/llmWarmup');
    process.env.ENARA_ENGINE_V2 = 'mainWake';
    const next = vi.fn();
    wakeOnLessonStart({} as never, {} as never, next);
    expect(next).toHaveBeenCalledOnce();
    expect(m.wake).toHaveBeenCalledOnce();
  });
  it('switch off, "all", or no served model: no wake', async () => {
    const { wakeOnLessonStart } = await import('../src/services/llmWarmup');
    for (const v of ['', 'all']) {
      process.env.ENARA_ENGINE_V2 = v;
      wakeOnLessonStart({} as never, {} as never, vi.fn());
    }
    process.env.ENARA_ENGINE_V2 = 'mainWake';
    m.ready.mockReturnValue(false);
    wakeOnLessonStart({} as never, {} as never, vi.fn());
    expect(m.wake).not.toHaveBeenCalled();
  });
  it('the live session route runs it', async () => {
    const src = (await import('node:fs')).readFileSync(new URL('../src/routes/avatar.routes.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/router\.post\('\/session', warmOnOpen, wakeOnLessonStart, startAvatarSession\)/);
  });
});
