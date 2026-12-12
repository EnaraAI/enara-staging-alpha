import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Owner rule (5 Dec 2026): no Anthropic spending on lms-test, so the KSA server has no Anthropic key. The live tutor (and the chat
// tutor) must then run on the served tutor model alone (TUTOR_LLM_PROVIDER own: Gemma, DeepSeek as its fallback), and NO Anthropic
// client may be created or called on that path: not for the reply, not for the modelFallback retry, not for a visual or the board.

const anthropic = vi.hoisted(() => ({ constructed: 0, calls: 0 }));
vi.mock('@anthropic-ai/sdk', () => {
  class APIError extends Error {
    status = 500;
  }
  class Anthropic {
    static APIError = APIError;
    constructor() {
      anthropic.constructed++;
    }
    private refuse = () => {
      anthropic.calls++;
      throw new Error('an Anthropic client was called');
    };
    messages = { create: this.refuse, stream: this.refuse };
    beta = { messages: { create: this.refuse, stream: this.refuse } };
    models = { list: this.refuse };
  }
  return { default: Anthropic, APIError };
});

const served = vi.hoisted(() => ({ create: vi.fn(), stream: vi.fn(), made: 0 }));
vi.mock('../src/services/llmProvider', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/services/llmProvider')>();
  return {
    ...real,
    deepseekClient: () => {
      served.made++;
      const messages = { create: served.create, stream: served.stream };
      return { messages, beta: { messages } };
    },
  };
});

const config = vi.hoisted(() => ({ anthropicApiKey: undefined as string | undefined }));
vi.mock('../src/config/env', () => ({
  getConfig: () => ({
    anthropicApiKey: config.anthropicApiKey,
    anthropicTutorModel: 'claude-opus-5-5',
    anthropicVoiceModel: 'claude-haiku-5-5',
    anthropicVisualModel: 'claude-sonnet-5',
    anthropicTutorEffort: 'low',
    uploadDir: '/tmp',
  }),
}));

const SERVED = { TUTOR_LLM_PROVIDER: 'own', TUTOR_LLM_ENDPOINT: 'https://tutor.example/v1', TUTOR_LLM_API_KEY: 'k', TUTOR_LLM_MODEL: 'gemma-4-31b' };
// The modelFallback switch on and an Anthropic fallback model named: the strongest pull towards Anthropic there is.
const FALLBACK = { ENARA_ENGINE_V2: 'modelFallback', ANTHROPIC_FALLBACK_MODEL: 'claude-haiku-5-5' };
const KEYS = [...Object.keys(SERVED), ...Object.keys(FALLBACK), 'ANTHROPIC_API_KEY_FALLBACK'];
const params = { query: 'What is photosynthesis?', history: [], teachingMethod: 'gap_filler' as const, mode: 'voice' as const };
const reply = (text: string) => ({ stop_reason: 'end_turn', model: 'gemma-4-31b', content: [{ type: 'text', text }], usage: { input_tokens: 10, output_tokens: 5 } });
function streamOf(text: string) {
  const events = [
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'message_stop' },
  ];
  return { [Symbol.asyncIterator]: async function* () { yield* events; }, finalMessage: async () => reply(text), abort: () => undefined };
}
function failingStream() {
  const err = Object.assign(new Error('served model down'), { status: 500 });
  return { [Symbol.asyncIterator]: async function* () { throw err; }, finalMessage: async () => { throw err; }, abort: () => undefined };
}

beforeEach(() => {
  Object.assign(process.env, SERVED, FALLBACK);
  config.anthropicApiKey = undefined;
  anthropic.constructed = 0;
  anthropic.calls = 0;
  served.create.mockReset();
  served.stream.mockReset();
});
afterEach(() => {
  for (const k of KEYS) delete process.env[k];
});

describe('the tutor model without an Anthropic key', () => {
  it('is ready on the served model alone; with neither the served model nor a key it is not', async () => {
    const { isDirectTutorModelConfigured } = await import('../src/services/directTutorModel');
    expect(isDirectTutorModelConfigured()).toBe(true);
    delete process.env.TUTOR_LLM_PROVIDER;
    expect(isDirectTutorModelConfigured()).toBe(false);
    config.anthropicApiKey = 'set';
    expect(isDirectTutorModelConfigured()).toBe(true);
  });

  it('the live reply streams from the served model; no Anthropic client is created or called', async () => {
    served.stream.mockImplementation(() => streamOf('Plants make food from light.'));
    const { streamDirectTutorModel } = await import('../src/services/directTutorModel');
    let text = '';
    const status: { model?: string; failed?: boolean } = {};
    for await (const t of streamDirectTutorModel(params, status)) text += t;
    expect(text).toBe('Plants make food from light.');
    expect(served.stream).toHaveBeenCalledTimes(1);
    expect(served.stream.mock.calls[0][0].model).toBe('gemma-4-31b');
    expect(status.failed).toBeUndefined();
    expect(anthropic).toEqual({ constructed: 0, calls: 0 });
  });

  it('when the served model fails there is no Anthropic fallback: the stream fails closed', async () => {
    served.stream.mockImplementation(() => failingStream());
    const { streamDirectTutorModel } = await import('../src/services/directTutorModel');
    const status: { failed?: boolean } = {};
    let text = '';
    for await (const t of streamDirectTutorModel(params, status)) text += t;
    expect(text).toBe('');
    expect(status.failed).toBe(true);
    expect(anthropic).toEqual({ constructed: 0, calls: 0 });
  });

  it('a one-shot reply comes from the served model; a failure returns null without an Anthropic retry', async () => {
    const { queryDirectTutorModel } = await import('../src/services/directTutorModel');
    served.create.mockResolvedValue(reply('Light, water and air.'));
    expect((await queryDirectTutorModel(params))?.answer).toBe('Light, water and air.');
    served.create.mockReset();
    served.create.mockRejectedValue(Object.assign(new Error('served model down'), { status: 500 }));
    expect(await queryDirectTutorModel(params)).toBeNull();
    expect(anthropic).toEqual({ constructed: 0, calls: 0 });
  });

  it('visuals fail closed (no visual) and the board uses the served model only', async () => {
    const { generateVisualAid, generateBoard } = await import('../src/services/avatarVisuals');
    expect(await generateVisualAid({ question: 'Draw the water cycle', requested: true })).toBeNull();
    served.create.mockResolvedValue(reply('{"kind":"steps","title":"Water cycle","steps":[]}'));
    await generateBoard({ tutor: 'The water cycle: the sun heats the sea.' }).catch(() => null);
    expect(anthropic).toEqual({ constructed: 0, calls: 0 });
    delete process.env.TUTOR_LLM_PROVIDER; // no served model: no board at all, and still no Anthropic
    expect(await generateBoard({ tutor: 'The water cycle: the sun heats the sea.' })).toBeNull();
    expect(anthropic).toEqual({ constructed: 0, calls: 0 });
  });
});
