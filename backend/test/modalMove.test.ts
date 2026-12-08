import { createHmac } from 'crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { gatewayConfig } from '../src/services/avatarGateway';
import { englishPoolUrl, ourListenConfig } from '../src/services/ourListen';
import { mishkat7bConfig } from '../src/assessment/grading-engine/mishkat7b/client';
import { _resetFallbackState, _resetReasoningMode, deepseekClient } from '../src/services/llmProvider';
import { derivedKey, deriveServiceKey } from '../src/services/modalWorkspace';

// 8 Dec 2026 Modal move: the live services on the second workspace, each service key derived from MAINTENANCE_CI_TOKEN.
const CI = 'c'.repeat(40);
const h = (label: string) => createHmac('sha256', CI).update(label).digest('hex');
const NEW = 'mohamedsaberelkholy';

describe('Modal move: derived service keys', () => {
  it('derives HMAC-SHA256 per label, and nothing from a missing or short CI token', () => {
    expect(deriveServiceKey(CI, 'avatar-live/v1')).toBe(h('avatar-live/v1'));
    expect(derivedKey('mishkat7b/v1', { MAINTENANCE_CI_TOKEN: CI } as NodeJS.ProcessEnv)).toBe(h('mishkat7b/v1'));
    expect(derivedKey('mishkat7b/v1', { MAINTENANCE_CI_TOKEN: 'short' } as NodeJS.ProcessEnv)).toBe('');
    expect(derivedKey('mishkat7b/v1', {} as NodeJS.ProcessEnv)).toBe('');
  });
  it('the avatar gateway bearer is the derived key when the CI token is set, else AVATAR_FACTORY_TOKEN as before', () => {
    const base = { AVATAR_GATEWAY_URL: 'https://avatar.84-13-140-120.sslip.io', AVATAR_FACTORY_TOKEN: 'old' };
    expect(gatewayConfig({ ...base, MAINTENANCE_CI_TOKEN: CI } as NodeJS.ProcessEnv)?.token).toBe(h('avatar-live/v1'));
    expect(gatewayConfig(base as NodeJS.ProcessEnv)?.token).toBe('old');
    expect(gatewayConfig({ AVATAR_GATEWAY_URL: base.AVATAR_GATEWAY_URL, MAINTENANCE_CI_TOKEN: CI } as NodeJS.ProcessEnv)?.token).toBe(h('avatar-live/v1'));
  });
  it('Mishkat7B takes the derived key over MISHKAT7B_TOKEN', () => {
    const e = { MISHKAT7B_ENDPOINT: `https://${NEW}--mishkat-allam-mishkat-web.us-east.modal.run/`, MISHKAT7B_TOKEN: 'old' };
    expect(mishkat7bConfig({ ...e, MAINTENANCE_CI_TOKEN: CI } as NodeJS.ProcessEnv)).toEqual({ base: e.MISHKAT7B_ENDPOINT.replace(/\/$/, ''), token: h('mishkat7b/v1') });
    expect(mishkat7bConfig(e as NodeJS.ProcessEnv)?.token).toBe('old');
  });
});

describe('Modal move: addresses on the new workspace', () => {
  it('listening accepts the new workspace (and its English pool), and still nothing else', () => {
    const url = `https://${NEW}--enara-listen-listen-web.us-east.modal.run`;
    expect(ourListenConfig({ ENARA_LISTEN_URL: url, MAINTENANCE_CI_TOKEN: CI } as NodeJS.ProcessEnv)?.url).toBe(url);
    expect(englishPoolUrl(url)).toBe(`https://${NEW}--enara-listen-listenen-web.us-east.modal.run`);
    expect(ourListenConfig({ ENARA_LISTEN_URL: 'https://evil--enara-listen-listen-web.us-east.modal.run', MAINTENANCE_CI_TOKEN: CI } as NodeJS.ProcessEnv)).toBeNull();
  });
});

describe('Modal move: the tutor relay takes the derived key', () => {
  const ENV = { TUTOR_LLM_PROVIDER: 'own', TUTOR_LLM_MODEL: 'deepseek-ai/DeepSeek-V4.1-Flash-1017', TUTOR_LLM_API_KEY: 'old.proxy', MAINTENANCE_CI_TOKEN: CI };
  afterEach(() => { for (const k of [...Object.keys(ENV), 'TUTOR_LLM_ENDPOINT']) delete process.env[k]; vi.unstubAllGlobals(); _resetReasoningMode(); _resetFallbackState(); });
  const run = async (endpoint: string) => {
    Object.assign(process.env, ENV, { TUTOR_LLM_ENDPOINT: endpoint });
    const auths: (string | undefined)[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: { headers?: Record<string, string> }) => {
      auths.push(init?.headers?.Authorization);
      return new Response(JSON.stringify({ model: 'm', choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200 });
    }));
    await deepseekClient(5000).messages.create({ model: 'x', max_tokens: 5, messages: [{ role: 'user', content: 'Hi' }] } as never);
    return auths[0];
  };
  it('relay on our workspace: Bearer <derived "tutor-llm/v1">', async () => {
    expect(await run(`https://${NEW}--tutor-relay-web.us-east.modal.run/v1`)).toBe(`Bearer ${h('tutor-llm/v1')}`);
  });
  it('any other endpoint: TUTOR_LLM_API_KEY as before', async () => {
    expect(await run('https://enaraai--tutor-gemma-serve.us-east.modal.run/v1')).toBe('Bearer old.proxy');
    expect(await run('https://evil--tutor-relay-web.us-east.modal.run/v1')).toBe('Bearer old.proxy');
  });
});
