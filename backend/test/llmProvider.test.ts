import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEEPSEEK_REMINDER, _resetReasoningMode, deepseekClient, deepseekPrices, deepseekReady, fromChat, reasoningModeUsed, toChat, tutorProvider } from '../src/services/llmProvider';
import { NOTE_MARK } from '../src/services/deepseekTutor';
import { engineV2 } from '../src/services/engineV2';

// Tutor provider switch (owner, 21 Nov 2026): DeepSeek on Modal (OpenAI-compatible) behind the same call shape as the Anthropic client.
const ENV = { TUTOR_LLM_PROVIDER: 'deepseek', TUTOR_LLM_ENDPOINT: 'https://example.invalid/v1', TUTOR_LLM_MODEL: 'deepseek-v4.1-flash', TUTOR_LLM_API_KEY: 'wk-abc.ws-def' };
const setEnv = (e: Record<string, string>) => Object.assign(process.env, e);
afterEach(() => { for (const k of [...Object.keys(ENV), 'TUTOR_LLM_PRICE_IN', 'TUTOR_LLM_PRICE_OUT']) delete process.env[k]; vi.unstubAllGlobals(); _resetReasoningMode(); });
const body = { model: 'claude-opus-5-5', max_tokens: 300, temperature: 0.3, system: [{ type: 'text', text: 'You are a tutor.' }, { type: 'text', text: 'Brief.' }],
  messages: [{ role: 'user' as const, content: 'Hi' }, { role: 'assistant' as const, content: [{ type: 'text', text: 'Hello!' }] },
    { role: 'user' as const, content: [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERi0' } }, { type: 'text', text: 'What is 2+2?' }] }] };

describe('tutor LLM provider', () => {
  it('Anthropic stays the default; DeepSeek only when switched on and fully configured', () => {
    expect(tutorProvider()).toBe('anthropic');
    expect(deepseekReady()).toBe(false);
    setEnv({ TUTOR_LLM_PROVIDER: 'deepseek' });
    expect(deepseekReady()).toBe(false);
    setEnv(ENV);
    expect(deepseekReady()).toBe(true);
  });

  it('converts the request: system first, text only (PDF blocks left out), max tokens and temperature kept, our model id', () => {
    setEnv(ENV);
    const c = toChat(body as never, false) as { model: string; messages: { role: string; content: string }[]; max_tokens: number; temperature: number };
    expect(c.model).toBe('deepseek-v4.1-flash');
    expect(c.messages).toEqual([{ role: 'system', content: 'You are a tutor.\n\nBrief.' }, { role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello!' }, { role: 'user', content: 'What is 2+2?' }]);
    expect(c.max_tokens).toBe(300); expect(c.temperature).toBe(0.3);
    expect(toChat(body as never, true)).toMatchObject({ stream: true, stream_options: { include_usage: true } });
  });

  it('converts the reply: text content, stop reason and usage in the Anthropic shape', () => {
    const m = fromChat({ model: 'deepseek-v4.1-flash', choices: [{ message: { content: '[[assess verdict=CORRECT]]\nYes!' }, finish_reason: 'length' }], usage: { prompt_tokens: 120, completion_tokens: 30 } });
    expect(m.content).toEqual([{ type: 'text', text: '[[assess verdict=CORRECT]]\nYes!' }]);
    expect(m.stop_reason).toBe('max_tokens');
    expect(m.usage).toEqual({ input_tokens: 120, output_tokens: 30, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
  });

  it('create(): Bearer first; on 401 it retries once with Modal-Key / Modal-Secret; the key is never in the error', async () => {
    setEnv(ENV);
    const seen: Record<string, string>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: { headers: Record<string, string> }) => {
      seen.push(init.headers);
      if (init.headers.Authorization) return new Response('no', { status: 401 });
      return new Response(JSON.stringify({ model: 'deepseek-v4.1-flash', choices: [{ message: { content: 'Four.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 9, completion_tokens: 2 } }), { status: 200 });
    }));
    const r = await deepseekClient(5000).beta.messages.create(body as never) as unknown as { content: { text: string }[]; stop_reason: string };
    expect(r.content[0].text).toBe('Four.'); expect(r.stop_reason).toBe('end_turn');
    expect(seen[0].Authorization).toBe('Bearer wk-abc.ws-def');
    expect(seen[1]).toMatchObject({ 'Modal-Key': 'wk-abc', 'Modal-Secret': 'ws-def' });
  });

  it('stream(): SSE chunks become Anthropic text deltas; finalMessage has the text and usage', async () => {
    setEnv(ENV);
    const sse = ['data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{"content":"Good "}}]}', 'data: {"choices":[{"delta":{"content":"job!"},"finish_reason":"stop"}]}',
      'data: {"choices":[],"usage":{"prompt_tokens":50,"completion_tokens":3}}', 'data: [DONE]', ''].join('\n');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(sse, { status: 200 })));
    const s = deepseekClient(5000).beta.messages.stream(body as never) as unknown as AsyncIterable<{ type: string; delta?: { type: string; text?: string } }> & { finalMessage(): Promise<{ content: { text: string }[]; usage: { output_tokens: number } }> };
    let text = ''; const types: string[] = [];
    for await (const e of s) { types.push(e.type); if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta') text += e.delta.text; }
    expect(text).toBe('Good job!');
    expect(types[0]).toBe('message_start'); expect(types.at(-1)).toBe('message_stop');
    const f = await s.finalMessage(); expect(f.content[0].text).toBe('Good job!'); expect(f.usage.output_tokens).toBe(3);
  });

  it('a provider error surfaces with its status (so the fallback and retries apply), without the key', async () => {
    setEnv(ENV);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('busy', { status: 503 })));
    await expect(deepseekClient(5000).messages.create(body as never)).rejects.toMatchObject({ status: 503 });
    await expect(deepseekClient(5000).messages.create(body as never)).rejects.not.toThrow(/wk-abc/);
  });

  it('prices: set from settings; otherwise a cautious upper-bound default', () => {
    expect(deepseekPrices()).toEqual({ input: 1, output: 4 });
    setEnv({ TUTOR_LLM_PRICE_IN: '0.07', TUTOR_LLM_PRICE_OUT: '0.28' });
    expect(deepseekPrices()).toEqual({ input: 0.07, output: 0.28 });
  });

  it('reasoning is switched off (empty replies otherwise); a server that refuses that spelling (400) gets the next one, then none', async () => {
    setEnv(ENV);
    expect(toChat(body as never, false)).toMatchObject({ reasoning_effort: 'none' });
    const sent: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: { body: string }) => {
      const b = JSON.parse(init.body) as Record<string, unknown>; sent.push(b);
      if ('reasoning_effort' in b) return new Response('bad field', { status: 400 });
      return new Response(JSON.stringify({ choices: [{ message: { content: 'Four.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 9, completion_tokens: 2 } }), { status: 200 });
    }));
    const r = await deepseekClient(5000).messages.create(body as never) as unknown as { content: { text: string }[] };
    expect(r.content[0].text).toBe('Four.');
    expect(sent[1]).toMatchObject({ chat_template_kwargs: { thinking: false } });
    expect(reasoningModeUsed()).toBe('chat_template_kwargs');
    await deepseekClient(5000).messages.create(body as never);
    expect(sent).toHaveLength(3); // learned: no second 400
  });

  it('adds the rule reminder at the end of the system prompt only when the request asks for the hidden grading line', () => {
    setEnv(ENV);
    const plain = toChat(body as never, false) as { messages: { role: string; content: string }[] };
    expect(plain.messages[0].content).toBe('You are a tutor.\n\nBrief.');
    const graded = toChat({ ...body, system: 'Start your reply with [[assess verdict=V ...]].' } as never, false) as { messages: { role: string; content: string }[] };
    expect(graded.messages[0].content.endsWith(DEEPSEEK_REMINDER)).toBe(true);
    expect(graded.messages[1].role).toBe('user');
  });
});

// prefixOrder (Gemma load test, 6 Dec 2026): for our own served model the part of the prompt that is the same on every turn of a lesson comes
// first, then the conversation, then this turn's parts (same words, same order) after the learner's last message, as a note.
describe('prefixOrder: stable prompt first, conversation, per-turn parts last', () => {
  const sys = (moves: string, learner: string) => [
    { type: 'text', text: 'BASE tutor rules.' },
    { type: 'text', text: 'CURRICULUM of the course.' },
    { type: 'text', text: '<language_teaching_context>STABLE lesson rules. Start your reply with one hidden line [[assess ...]]', cache_control: { type: 'ephemeral' } },
    { type: 'text', text: `Where this student stands: ${learner}` },
    { type: 'text', text: `PLAN for this turn.\nTeaching moves for this reply:\n- ${moves}\n</language_teaching_context>` },
    { type: 'text', text: '<source n="1">passage</source>' },
  ];
  const turn = (moves: string, learner: string, history: { role: 'user' | 'assistant'; content: string }[], text: string) =>
    ({ model: 'm', max_tokens: 100, system: sys(moves, learner), messages: [...history, { role: 'user' as const, content: text }] });
  const msgs = (b: unknown) => (toChat(b as never, false) as { messages: { role: string; content: string }[] }).messages;
  const flat = (m: { role: string; content: string }[]) => m.map((x) => `<${x.role}>${x.content}`).join('');
  afterEach(() => { delete process.env.ENARA_ENGINE_V2; });

  it('off: unchanged (everything in the system message, conversation after it)', () => {
    setEnv(ENV);
    const m = msgs(turn('give a task', 'emerging', [], 'Hi'));
    expect(m[0].role).toBe('system'); expect(m[0].content).toContain('Teaching moves for this reply'); expect(m[0].content.endsWith(DEEPSEEK_REMINDER)).toBe(true);
    expect(m.slice(1)).toEqual([{ role: 'user', content: 'Hi' }]);
  });

  it('on: the system message is only the stable part; per-turn parts follow the learner\'s last message in the same order, reminder last', () => {
    setEnv({ ...ENV, ENARA_ENGINE_V2: 'prefixOrder' });
    const m = msgs(turn('give a task', 'emerging', [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello! Name this.' }], 'a pen'));
    expect(m[0]).toEqual({ role: 'system', content: 'BASE tutor rules.\n\nCURRICULUM of the course.\n\n<language_teaching_context>STABLE lesson rules. Start your reply with one hidden line [[assess ...]]' });
    expect(m.slice(1, 3)).toEqual([{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello! Name this.' }]);
    const last = m[3].content;
    expect(m[3].role).toBe('user'); expect(last.startsWith(`a pen\n\n${NOTE_MARK}\n`)).toBe(true);
    const at = (s: string) => last.indexOf(s);
    expect(at('Where this student stands')).toBeGreaterThan(0);
    expect(at('Where this student stands')).toBeLessThan(at('Teaching moves for this reply'));
    expect(at('Teaching moves for this reply')).toBeLessThan(at('<source n="1">'));
    expect(last.endsWith(DEEPSEEK_REMINDER)).toBe(true);
  });

  it('on: the same text as off, only moved (no instruction added or lost)', () => {
    const b = turn('give a task', 'emerging', [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello!' }], 'a pen');
    setEnv(ENV); const off = msgs(b);
    process.env.ENARA_ENGINE_V2 = 'prefixOrder'; const on = msgs(b);
    const words = (m: { content: string }[]) => m.map((x) => x.content).join('\n\n').replace(NOTE_MARK, '').split(/\s+/).filter(Boolean).sort();
    expect(words(on)).toEqual(words(off));
  });

  it('on: turn N+1 starts with exactly the bytes of turn N up to the learner\'s message N (the reusable prefix), even when the moves and state change', () => {
    setEnv({ ...ENV, ENARA_ENGINE_V2: 'prefixOrder' });
    const h1 = [{ role: 'user' as const, content: 'Hi' }, { role: 'assistant' as const, content: 'Hello! Name this.' }];
    const t1 = flat(msgs(turn('give a task', 'emerging', h1, 'a pen')));
    const t2 = flat(msgs(turn('praise and move on', 'developing', [...h1, { role: 'user', content: 'a pen' }, { role: 'assistant', content: 'Right! Next one.' }], 'a book')));
    const sharedTo = t1.indexOf(`\n\n${NOTE_MARK}`);
    expect(t2.slice(0, sharedTo)).toBe(t1.slice(0, sharedTo));
    process.env.ENARA_ENGINE_V2 = ''; // off: the two turns differ already inside the system message
    const o1 = flat(msgs(turn('give a task', 'emerging', h1, 'a pen')));
    const o2 = flat(msgs(turn('praise and move on', 'developing', [...h1, { role: 'user', content: 'a pen' }, { role: 'assistant', content: 'Right! Next one.' }], 'a book')));
    let i = 0; while (o1[i] === o2[i]) i++;
    expect(i).toBeLessThan(o1.indexOf('<user>'));
  });

  it('on: no cache breakpoint, or nothing after it: unchanged', () => {
    setEnv({ ...ENV, ENARA_ENGINE_V2: 'prefixOrder' });
    expect(msgs({ model: 'm', max_tokens: 10, system: [{ type: 'text', text: 'A' }, { type: 'text', text: 'B' }], messages: [{ role: 'user', content: 'Hi' }] }))
      .toEqual([{ role: 'system', content: 'A\n\nB' }, { role: 'user', content: 'Hi' }]);
    expect(msgs({ model: 'm', max_tokens: 10, system: [{ type: 'text', text: 'A' }, { type: 'text', text: 'B', cache_control: { type: 'ephemeral' } }], messages: [{ role: 'user', content: 'Hi' }] }))
      .toEqual([{ role: 'system', content: 'A\n\nB' }, { role: 'user', content: 'Hi' }]);
  });

  it('prefixOrder turns the cache layout on, and is never part of "all"', () => {
    process.env.ENARA_ENGINE_V2 = 'prefixOrder'; expect(engineV2('cache')).toBe(true); expect(engineV2('prefixOrder')).toBe(true);
    process.env.ENARA_ENGINE_V2 = 'all'; expect(engineV2('prefixOrder')).toBe(false);
  });
});
