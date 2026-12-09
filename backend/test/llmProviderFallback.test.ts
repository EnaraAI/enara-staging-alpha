import { afterEach, describe, expect, it, vi } from 'vitest';
import { _resetFallbackState, _resetReasoningMode, deepseekClient, deepseekReady, fallbackReady, tutorProvider, wakeMainModel } from '../src/services/llmProvider';

// Main model + fallback (owner, 5 Dec 2026): our own served model first, a second OpenAI-compatible endpoint when it fails.
const MAIN = { TUTOR_LLM_PROVIDER: 'own', TUTOR_LLM_ENDPOINT: 'https://main.invalid/v1', TUTOR_LLM_MODEL: 'main-model', TUTOR_LLM_API_KEY: 'k1' };
const FB = { TUTOR_LLM_FALLBACK_ENDPOINT: 'https://fb.invalid/v1', TUTOR_LLM_FALLBACK_MODEL: 'fb-model', TUTOR_LLM_FALLBACK_API_KEY: 'k2' };
const setEnv = (e: Record<string, string>) => Object.assign(process.env, e);
afterEach(() => { for (const k of [...Object.keys(MAIN), ...Object.keys(FB), 'TUTOR_LLM_PRIMARY_WAIT_MS']) delete process.env[k]; vi.unstubAllGlobals(); _resetReasoningMode(); _resetFallbackState(); });
const body = { model: 'x', max_tokens: 50, messages: [{ role: 'user' as const, content: 'Hi' }] };
const ok = (model: string) => new Response(JSON.stringify({ model, choices: [{ message: { content: `from ${model}` }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200 });
type Call = { url: string; model?: string; auth?: string };
function stub(handler: (c: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { body?: string; headers?: Record<string, string>; signal?: AbortSignal }) => {
    const c = { url, model: init?.body ? (JSON.parse(init.body) as { model?: string }).model : undefined, auth: init?.headers?.Authorization };
    calls.push(c);
    if (url.endsWith('/models')) return new Response('', { status: 503 }); // the background wake-up fails here, so the main model stays skipped
    const r = handler(c);
    if (r instanceof Promise) return await Promise.race([r, new Promise<Response>((_, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('aborted'))))]);
    return r;
  }));
  return calls;
}
const text = async () => ((await deepseekClient(5000).messages.create(body as never)) as unknown as { content: { text: string }[] }).content[0].text;

describe('tutor LLM main model + fallback', () => {
  it('"own" is the same adapter; the fallback counts only when fully configured', () => {
    setEnv(MAIN);
    expect(tutorProvider()).toBe('deepseek'); expect(deepseekReady()).toBe(true); expect(fallbackReady()).toBe(false);
    setEnv({ TUTOR_LLM_FALLBACK_ENDPOINT: FB.TUTOR_LLM_FALLBACK_ENDPOINT }); expect(fallbackReady()).toBe(false);
    setEnv({ TUTOR_LLM_FALLBACK_MODEL: FB.TUTOR_LLM_FALLBACK_MODEL }); expect(fallbackReady()).toBe(true); // the key defaults to the main key
    setEnv(FB); expect(fallbackReady()).toBe(true);
  });
  it('the main model answers: the fallback is not called', async () => {
    setEnv({ ...MAIN, ...FB });
    const calls = stub((c) => ok(c.model!));
    expect(await text()).toBe('from main-model');
    expect(calls.map((c) => c.url)).toEqual(['https://main.invalid/v1/chat/completions']);
  });
  it('the main model fails (503): the fallback answers with its own model and key, and the main model is skipped next turn', async () => {
    setEnv({ ...MAIN, ...FB });
    const calls = stub((c) => (c.url.startsWith('https://main') ? new Response('', { status: 503 }) : ok(c.model!)));
    expect(await text()).toBe('from fb-model');
    const chat = calls.filter((c) => c.url.endsWith('/chat/completions'));
    expect(chat.map((c) => [c.model, c.auth])).toEqual([['main-model', 'Bearer k1'], ['fb-model', 'Bearer k2']]);
    expect(await text()).toBe('from fb-model');
    expect(calls.filter((c) => c.url === 'https://main.invalid/v1/chat/completions')).toHaveLength(1);
  });
  it('the main model does not start answering in time: the fallback takes the turn', async () => {
    setEnv({ ...MAIN, ...FB, TUTOR_LLM_PRIMARY_WAIT_MS: '30' });
    stub((c) => (c.url.startsWith('https://main') ? new Promise<Response>(() => undefined) : ok(c.model!)));
    expect(await text()).toBe('from fb-model');
  });
  it('a request error (422) is not retried on the fallback; without fallback settings a failure is an error as before', async () => {
    setEnv({ ...MAIN, ...FB });
    const calls = stub(() => new Response('', { status: 422 }));
    await expect(text()).rejects.toThrow('HTTP 422');
    expect(calls).toHaveLength(1);
    for (const k of Object.keys(FB)) delete process.env[k];
    stub(() => new Response('', { status: 503 }));
    await expect(text()).rejects.toThrow('HTTP 503');
  });
});

// mainWake (coordinator, 6 Dec 2026): a lesson's start wakes the main model (it scales to zero), so its first answers don't fall to the
// fallback. One 1-token request to the main model only; while it loads, turns go straight to the fallback; then back to the main model.
describe('waking the main model when a lesson starts', () => {
  it('a cold main model: turns go to the fallback without waiting, and to the main model once it has answered the wake', async () => {
    setEnv({ ...MAIN, ...FB });
    let loaded!: () => void;
    const ready = new Promise<void>((r) => { loaded = r; });
    let up = false;
    const calls = stub(async (c) => {
      if (!c.url.startsWith('https://main')) return ok(c.model!);
      if (!up) { await ready; up = true; }
      return ok(c.model!);
    });
    const wake = wakeMainModel({ coldAfterMs: 20 });
    await new Promise((r) => setTimeout(r, 60)); // the wake has not been answered: the model is loading
    expect(await text()).toBe('from fb-model');
    expect(calls.filter((c) => c.url === 'https://main.invalid/v1/chat/completions')).toHaveLength(1); // the wake only: the turn did not wait for it
    expect(calls[0].model).toBe('main-model');
    loaded();
    expect(await wake).toBe(true);
    expect(await text()).toBe('from main-model');
    expect(calls.filter((c) => c.url.startsWith('https://fb'))).toHaveLength(1); // the wake itself never goes to the fallback
  });
  it('a warm main model answers the wake at once: nothing changes', async () => {
    setEnv({ ...MAIN, ...FB });
    const calls = stub((c) => ok(c.model!));
    expect(await wakeMainModel({ coldAfterMs: 50 })).toBe(true);
    await new Promise((r) => setTimeout(r, 80));
    expect(await text()).toBe('from main-model');
    expect(calls.every((c) => c.url.startsWith('https://main'))).toBe(true);
  });
  it('only with our served model configured (never Anthropic); one wake at a time', async () => {
    const calls = stub((c) => ok(c.model!));
    expect(await wakeMainModel()).toBe(false);
    expect(calls).toHaveLength(0);
    setEnv({ ...MAIN, ...FB });
    const a = wakeMainModel(); const b = wakeMainModel();
    expect(a).toBe(b);
    await a;
    expect(calls).toHaveLength(1);
  });
});

describe('a fallback on a disabled Modal workspace (latency fix, 9 Dec 2026)', () => {
  it('counts as not set: enaraai is switched off, so its DeepSeek is never waited on', async () => {
    const { fallbackReady } = await import('../src/services/llmProvider');
    const keep = { ...process.env };
    try {
      Object.assign(process.env, { TUTOR_LLM_FALLBACK_ENDPOINT: 'https://enaraai--ep-deepseek-v4-1-flash-1017-server.us-west.modal.direct/v1', TUTOR_LLM_FALLBACK_MODEL: 'm', TUTOR_LLM_FALLBACK_API_KEY: 'k' });
      expect(fallbackReady()).toBe(false);
      process.env.TUTOR_LLM_FALLBACK_ENDPOINT = 'https://mohamedsaberelkholy--other-web.us-east.modal.run/v1';
      expect(fallbackReady()).toBe(true);
    } finally { process.env = keep; }
  });
});
