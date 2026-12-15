import { beforeEach, describe, expect, it, vi } from 'vitest';

// The grading readiness gate (owner, 15 Dec 2026): v3b (askForJson) is ready when the provider it actually calls is configured. On
// lms-test that is our own served model (tutor provider switch, llmProvider.ts) with no Anthropic key; checking only ANTHROPIC_API_KEY
// kept v3b off there. And no Anthropic client or call is ever made without an Anthropic key. Everything is stubbed: no network.

const h = vi.hoisted(() => ({
  cfg: {} as { anthropicApiKey?: string; anthropicTutorModel?: string },
  ds: false,
  anthropicMade: 0,
  anthropicCreate: vi.fn(),
  dsCreate: vi.fn(),
  clientFor: vi.fn(),
}));
vi.mock('@anthropic-ai/sdk', () => {
  class Anthropic {
    messages = { create: h.anthropicCreate };
    constructor() { h.anthropicMade++; }
  }
  return { default: Anthropic };
});
vi.mock('../src/config/env', () => ({ getConfig: () => h.cfg }));
vi.mock('../src/services/llmProvider', () => ({
  deepseekReady: () => h.ds,
  deepseekClient: () => ({ messages: { create: h.dsCreate } }),
  tutorModel: () => 'own-model',
}));
vi.mock('../src/services/modelFallback', () => ({
  // The fallback switch is on with a fallback model but no fallback key: it would go to Anthropic with the main Anthropic key.
  modelFallbackOn: () => true, hasFallback: () => true, fallbackKey: () => undefined, fallbackModel: () => 'claude-fallback', shouldFallBack: () => true,
  clientFor: h.clientFor,
}));
vi.mock('../src/services/aiGateway', () => ({ startOperation: () => 'op', meteredMessage: (_m: unknown, fn: () => Promise<unknown>) => fn() }));
vi.mock('../src/services/aiCalls', () => ({ estimateCostUsd: () => 0, isPriced: () => false }));

const { askForJson, isAiConfigured } = await import('../src/services/aiJson');
const reply = { model: 'own-model', stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: '{"ok":true}' }] };
const ask = () => askForJson({ feature: 'assessment_grading', system: 's', user: 'u', maxTokens: 50, validate: (v) => v as { ok: boolean } });

beforeEach(() => {
  h.cfg = {}; h.ds = false; h.anthropicMade = 0;
  for (const f of [h.anthropicCreate, h.dsCreate, h.clientFor]) f.mockReset();
});

describe('the gate (isAiConfigured)', () => {
  it('our own model configured, no Anthropic key (lms-test): ready', () => {
    h.ds = true;
    expect(isAiConfigured()).toBe(true);
  });
  it('an Anthropic key only: ready, as before', () => {
    h.cfg = { anthropicApiKey: 'k' };
    expect(isAiConfigured()).toBe(true);
  });
  it('neither: not ready', () => {
    expect(isAiConfigured()).toBe(false);
  });
});

describe('askForJson on our own model without an Anthropic key', () => {
  it('grades through our model; no Anthropic client is made and nothing goes to Anthropic', async () => {
    h.ds = true;
    h.dsCreate.mockResolvedValue(reply);
    expect(await ask()).toEqual({ value: { ok: true }, model: 'own-model' });
    expect(h.dsCreate).toHaveBeenCalledTimes(1);
    expect((h.dsCreate.mock.calls[0][0] as { model: string }).model).toBe('own-model');
    expect(h.anthropicMade).toBe(0);
    expect(h.anthropicCreate).not.toHaveBeenCalled();
  });
  it('our model fails: the error stands; the Anthropic fallback is never tried without an Anthropic key', async () => {
    h.ds = true;
    h.dsCreate.mockRejectedValue(Object.assign(new Error('down'), { status: 503 }));
    await expect(ask()).rejects.toThrow('down');
    expect(h.clientFor).not.toHaveBeenCalled();
    expect(h.anthropicMade).toBe(0);
  });
  it('no provider at all: AI_UNAVAILABLE, no call', async () => {
    await expect(ask()).rejects.toMatchObject({ code: 'AI_UNAVAILABLE' });
    expect(h.dsCreate).not.toHaveBeenCalled();
    expect(h.anthropicMade).toBe(0);
  });
  it('Anthropic as the provider (key set, switch off): unchanged', async () => {
    h.cfg = { anthropicApiKey: 'k', anthropicTutorModel: 'claude-tutor' };
    h.anthropicCreate.mockResolvedValue({ ...reply, model: 'claude-tutor' });
    expect(await ask()).toEqual({ value: { ok: true }, model: 'claude-tutor' });
    expect(h.anthropicMade).toBe(1);
    expect(h.dsCreate).not.toHaveBeenCalled();
  });
});
