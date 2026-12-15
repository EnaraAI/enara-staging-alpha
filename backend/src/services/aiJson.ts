import Anthropic from '@anthropic-ai/sdk';
import { deepseekClient, deepseekReady, tutorModel } from './llmProvider';
import { clientFor, fallbackKey, fallbackModel, hasFallback, modelFallbackOn, shouldFallBack } from './modelFallback';
import { getConfig } from '../config/env';
import { AppError } from '../middleware/errorHandler';
import { logger } from '../utils/logging';
import { estimateCostUsd, isPriced } from './aiCalls';
import { meteredMessage, startOperation } from './aiGateway';
import { textTokenBound } from './priceCatalog';

// One way for Phase 3 features to ask the model for JSON: the reply is parsed
// and handed to a validator; an unreadable or invalid reply is retried once,
// then reported as AI_BAD_OUTPUT. Every call is tracked (feature, model,
// tokens, cost, latency) in ai_calls and metered in usage_ledger by aiGateway.
let client: Anthropic | undefined;

// Optional spending guard (offline benchmark only; never set in production).
// reserve() runs before every model call, including the validation retry, and
// throws to stop the call; settle() records the actual cost, or null when the
// provider reported none (the guard then keeps the full reservation).
export interface AiCallGuard {
  reserve(call: { model: string; maxTokens: number; promptBytes: number }): string;
  settle(ticket: string, costUsd: number | null): void;
}
let guard: AiCallGuard | null = null;
export function setAiCallGuard(next: AiCallGuard | null) {
  guard = next;
}

// Whether askForJson can run: the provider it actually calls is configured. With the tutor provider switch on (DeepSeek / our own
// served model, llmProvider.ts) that is that provider's endpoint, model and key; otherwise the Anthropic key. lms-test runs on our
// own model with no Anthropic key, so checking only ANTHROPIC_API_KEY kept v3b grading switched off there (owner, 15 Dec 2026).
export function isAiConfigured() {
  return deepseekReady() || Boolean(getConfig().anthropicApiKey);
}

function parseJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('no JSON object');
  return JSON.parse(text.slice(start, end + 1));
}

export async function askForJson<T>(params: {
  feature: string;
  system: string;
  user: string;
  maxTokens: number;
  institutionId?: string;
  refs?: { attemptId?: string; assessmentId?: string; sessionId?: string };
  validate: (value: unknown) => T;
  // Optional: a specific (priced) model instead of the tutor model, and fewer
  // validation attempts (default 2) for callers that must fail fast.
  model?: string;
  validationAttempts?: number;
  // false: never retry on the fallback key/model (the assessment bench: it must not spend on another provider).
  allowFallback?: boolean;
}): Promise<{ value: T; model: string }> {
  const config = getConfig();
  // Tutor provider switch (llmProvider.ts): DeepSeek / our own model on lms-test while the Anthropic key is replaced (grading and checks included).
  const ds = deepseekReady();
  if (!ds && !config.anthropicApiKey) throw new AppError('AI is not configured', 503, 'AI_UNAVAILABLE');
  // The SDK never retries on its own: the gateway retries once (each attempt
  // metered), except under a spending guard, where each HTTP request has to
  // pass through reserve() first. The Anthropic client is made only when Anthropic is the provider.
  if (!ds) client ??= new Anthropic({ apiKey: config.anthropicApiKey, timeout: 55_000, maxRetries: 0 });
  const useClient = ds ? deepseekClient(55_000) : client;
  const model = ds ? tutorModel()! : params.model ?? config.anthropicTutorModel;
  let lastError = '';
  // One operation: the validation retry and transport retries are separate,
  // numbered attempts under it.
  const op = startOperation();
  for (let attempt = 0; attempt < Math.min(2, Math.max(1, params.validationAttempts ?? 2)); attempt++) {
    const ticket = guard?.reserve({ model, maxTokens: params.maxTokens, promptBytes: Buffer.byteLength(params.system) + Buffer.byteLength(params.user) });
    let response;
    try {
      response = await meteredMessage(
        {
          feature: params.feature, modelName: model, institutionId: params.institutionId, refs: params.refs, maxAttempts: guard ? 1 : 2,
          bound: { inputTokens: textTokenBound(params.system, params.user), outputTokens: params.maxTokens },
        },
        () =>
          useClient!.messages.create({
            model,
            max_tokens: params.maxTokens,
            output_config: { effort: 'low' },
            system: params.system,
            messages: [{ role: 'user', content: params.user }],
          }),
        op,
      ).catch(async (error) => {
        // modelFallback (not under a spending guard: the guard reserved one request): one more try with the fallback key and/or model.
        // Never to Anthropic without an Anthropic key (lms-test: our own model only, no Anthropic spend).
        if (guard || params.allowFallback === false || !modelFallbackOn() || !hasFallback() || !shouldFallBack(error) || !(fallbackKey() ?? config.anthropicApiKey)) throw error;
        const fbModel = fallbackModel() ?? (ds ? params.model ?? config.anthropicTutorModel : model); // a fallback always goes to Anthropic
        return meteredMessage(
          { feature: params.feature, modelName: fbModel, institutionId: params.institutionId, refs: params.refs, maxAttempts: 1, bound: { inputTokens: textTokenBound(params.system, params.user), outputTokens: params.maxTokens } },
          () => clientFor(fallbackKey() ?? config.anthropicApiKey!, 55_000).messages.create({ model: fbModel, max_tokens: params.maxTokens, output_config: { effort: 'low' }, system: params.system, messages: [{ role: 'user', content: params.user }] }),
          op,
        );
      });
    } catch (error) {
      if (ticket !== undefined) guard?.settle(ticket, null);
      throw error;
    }
    if (ticket !== undefined) guard?.settle(ticket, response.usage && isPriced(response.model || model) ? estimateCostUsd(response.model || model, response.usage) : null);
    if (response.stop_reason === 'max_tokens') {
      lastError = 'reply was cut off';
      continue;
    }
    const text = response.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    try {
      return { value: params.validate(parseJson(text)), model: response.model || model };
    } catch (error) {
      lastError = (error as Error).message.slice(0, 300);
      logger.warn('ai_json_invalid', { feature: params.feature, attempt, error: lastError });
    }
  }
  throw new AppError(`The AI reply could not be used (${lastError}); try again`, 502, 'AI_BAD_OUTPUT');
}
