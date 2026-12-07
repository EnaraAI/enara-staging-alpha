import { afterEach, describe, expect, it, vi } from 'vitest';
import { _resetFallbackState, _resetReasoningMode, deepseekClient, ownServedPrimary, setFallbackGate } from '../src/services/llmProvider';

// lms-ai-test-cap (owner, 7 Dec 2026): while the test-spend cap is full, a turn of our own model (Gemma on Modal) does not go to the
// paid fallback: our model keeps the turn. With room, the fallback works as before.
const MAIN = { TUTOR_LLM_PROVIDER: 'own', TUTOR_LLM_ENDPOINT: 'https://enaraai--tutor-gemma-serve.us-east.modal.run/v1', TUTOR_LLM_MODEL: 'gemma-4-31b', TUTOR_LLM_API_KEY: 'k1' };
const FB = { TUTOR_LLM_FALLBACK_ENDPOINT: 'https://fb.invalid/v1', TUTOR_LLM_FALLBACK_MODEL: 'fb-model', TUTOR_LLM_FALLBACK_API_KEY: 'k2', TUTOR_LLM_PRIMARY_WAIT_MS: '30' };
afterEach(() => { for (const k of [...Object.keys(MAIN), ...Object.keys(FB)]) delete process.env[k]; vi.unstubAllGlobals(); _resetReasoningMode(); _resetFallbackState(); setFallbackGate(async () => true); });
const body = { model: 'x', max_tokens: 50, messages: [{ role: 'user' as const, content: 'Hi' }] };
const ok = (model: string) => new Response(JSON.stringify({ model, choices: [{ message: { content: `from ${model}` }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200 });
const text = async () => ((await deepseekClient(5000).messages.create(body as never)) as unknown as { content: { text: string }[] }).content[0].text;
function stub(main: (n: number) => Response | Promise<Response>) {
  const urls: string[] = [];
  let n = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { body?: string; signal?: AbortSignal }) => {
    urls.push(url);
    if (url.endsWith('/models')) return new Response('', { status: 503 });
    const r = url.startsWith('https://enaraai') ? main(n++) : ok(JSON.parse(init!.body!).model);
    if (r instanceof Promise) return await Promise.race([r, new Promise<Response>((_, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('aborted'))))]);
    return r;
  }));
  return urls;
}

describe('the paid fallback is gated by the test-spend cap', () => {
  it('own model on modal.run is our own served model; DeepSeek mode or another host is not', () => {
    Object.assign(process.env, MAIN);
    expect(ownServedPrimary()).toBe(true);
    process.env.TUTOR_LLM_PROVIDER = 'deepseek';
    expect(ownServedPrimary()).toBe(false);
    Object.assign(process.env, MAIN, { TUTOR_LLM_ENDPOINT: 'https://api.example.com/v1' });
    expect(ownServedPrimary()).toBe(false);
  });
  it('cap has room: the fallback takes a slow turn, as before', async () => {
    Object.assign(process.env, MAIN, FB);
    setFallbackGate(async () => true);
    stub(() => new Promise<Response>(() => undefined));
    expect(await text()).toBe('from fb-model');
  });
  it('cap full: a slow first answer is waited for on our model, the fallback is never called', async () => {
    Object.assign(process.env, MAIN, FB);
    setFallbackGate(async () => false);
    const urls = stub((n) => (n === 0 ? new Promise<Response>(() => undefined) : ok('gemma-4-31b')));
    expect(await text()).toBe('from gemma-4-31b');
    expect(urls.some((u) => u.startsWith('https://fb.invalid'))).toBe(false);
  });
  it('cap full: an error of our model is returned, not sent to the fallback', async () => {
    Object.assign(process.env, MAIN, FB);
    setFallbackGate(async () => false);
    const urls = stub(() => new Response('', { status: 503 }));
    await expect(text()).rejects.toThrow('HTTP 503');
    expect(urls.some((u) => u.startsWith('https://fb.invalid'))).toBe(false);
  });
  it('a gate that fails counts as no room', async () => {
    Object.assign(process.env, MAIN, FB);
    setFallbackGate(async () => { throw new Error('db down'); });
    const urls = stub(() => new Response('', { status: 503 }));
    await expect(text()).rejects.toThrow('HTTP 503');
    expect(urls.some((u) => u.startsWith('https://fb.invalid'))).toBe(false);
  });
});
