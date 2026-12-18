// Outcome map (docs/tutor/OUTCOME_MAP_PLAN.md): the AI step for objectives the embedding match left unclear, for any outcome list (the
// prompt names the list). It uses the tutor model (the DeepSeek adapter, llmProvider.ts) through the metering gateway, never another
// provider, under a hard USD cap:
//   OUTCOME_MAP_AI_BUDGET_USD  the cap on the TOTAL AI spend of the outcome map across all runs (default 1). Each call's cost is
//                              estimated before it is made (input chars / 3 as tokens, a cautious bound, plus max_tokens of output, at
//                              deepseekPrices()); a call that could take the total over the cap is not made, and the run stops there.
//                              The actual cost comes from the reply's token usage (the estimate when the reply reports none).
import type Anthropic from '@anthropic-ai/sdk';
import { deepseekClient, deepseekPrices, deepseekReady, tutorModel } from '../llmProvider';
import { meteredMessage, startOperation } from '../aiGateway';
import { AI_CANDIDATES } from './match';

export const AI_MAX_TOKENS = 150;
/** Below this confidence the AI's choice is not applied. */
export const AI_MIN_CONFIDENCE = 0.6;
export const DEFAULT_BUDGET_USD = 1;

export function budgetCapUsd(env: NodeJS.ProcessEnv = process.env): number {
  const x = Number(env.OUTCOME_MAP_AI_BUDGET_USD);
  return env.OUTCOME_MAP_AI_BUDGET_USD !== undefined && env.OUTCOME_MAP_AI_BUDGET_USD !== '' && Number.isFinite(x) && x >= 0 && x <= 50 ? x : DEFAULT_BUDGET_USD;
}

export interface Prices { input: number; output: number }

/** A cautious cost estimate for one call: input chars / 3 tokens plus the whole output budget. */
export function estimateCallUsd(system: string, user: string, maxTokens: number, p: Prices): number {
  const inTokens = Math.ceil((system.length + user.length) / 3);
  return (inTokens * p.input + maxTokens * p.output) / 1e6;
}
export const actualCallUsd = (inputTokens: number, outputTokens: number, p: Prices): number => (inputTokens * p.input + outputTokens * p.output) / 1e6;

/** The spend guard: a call goes ahead only when the spend so far plus its estimate stays within the cap. */
export class BudgetGuard {
  spentUsd: number;
  constructor(readonly capUsd: number, alreadySpentUsd = 0) { this.spentUsd = alreadySpentUsd; }
  get remainingUsd(): number { return Math.max(0, this.capUsd - this.spentUsd); }
  /** Whether a call estimated at `estimateUsd` may be made now. */
  allows(estimateUsd: number): boolean { return this.spentUsd + estimateUsd <= this.capUsd + 1e-12; }
  record(usd: number): void { this.spentUsd += Math.max(0, usd); }
}

/** The system prompt for one outcome list: it names the list and the language its outcomes are written in. */
export function systemPromptFor(f: { aiLabel: string; language: 'ar' | 'en' }): string {
  return [
    `You link a school learning objective to ${f.aiLabel}.`,
    `The outcomes are in ${f.language === 'ar' ? 'Arabic' : 'English'}. Choose the outcome codes from the CANDIDATES list only that the objective directly teaches or assesses.`,
    'Choose at most 2 codes. If none of the candidates fits the objective, return an empty list.',
    'Reply with JSON only, no other text: {"codes":["<code>"],"confidence":<number 0-1>}',
  ].join('\n');
}

/** The NAFS prompt, word for word as before lists existed. */
export const SYSTEM_PROMPT = [
  'You link a school learning objective to official Saudi NAFS 2026 learning outcomes.',
  'The objective and the outcomes are in Arabic. Choose the outcome codes from the CANDIDATES list only that the objective directly teaches or assesses.',
  'Choose at most 2 codes. If none of the candidates fits the objective, return an empty list.',
  'Reply with JSON only, no other text: {"codes":["<code>"],"confidence":<number 0-1>}',
].join('\n');

export function buildUserPrompt(objectiveText: string, candidates: { code: string; text: string }[]): string {
  const list = candidates.slice(0, AI_CANDIDATES).map((c) => `- ${c.code}: ${c.text.replace(/\s+/g, ' ').slice(0, 400)}`).join('\n');
  return `OBJECTIVE:\n${objectiveText.replace(/\s+/g, ' ').slice(0, 800)}\n\nCANDIDATES:\n${list}`;
}

export type AiVerdict = { ok: true; codes: string[]; confidence: number } | { ok: false; reason: 'unreadable' | 'invalid_code' | 'low_confidence' | 'no_fitting_outcome' };

/** Checks the AI reply: JSON, codes only from the candidates (at most 2, no repeats), confidence at or above the minimum. */
export function validateAiReply(text: string, candidateCodes: string[], minConfidence = AI_MIN_CONFIDENCE): AiVerdict {
  const s = String(text ?? '');
  const start = s.indexOf('{'); const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return { ok: false, reason: 'unreadable' };
  let j: unknown;
  try { j = JSON.parse(s.slice(start, end + 1)); } catch { return { ok: false, reason: 'unreadable' }; }
  const o = j as { codes?: unknown; confidence?: unknown };
  if (!Array.isArray(o.codes) || typeof o.confidence !== 'number' || !Number.isFinite(o.confidence)) return { ok: false, reason: 'unreadable' };
  const codes = [...new Set(o.codes.map((c) => String(c).trim()))];
  if (codes.some((c) => !candidateCodes.includes(c)) || codes.length > 2) return { ok: false, reason: 'invalid_code' };
  if (!codes.length) return { ok: false, reason: 'no_fitting_outcome' };
  const confidence = Math.min(1, Math.max(0, o.confidence));
  if (confidence < minConfidence) return { ok: false, reason: 'low_confidence' };
  return { ok: true, codes, confidence };
}

export interface AiReply { text: string; inputTokens: number; outputTokens: number; model: string }
export type AiCaller = (system: string, user: string, maxTokens: number, institutionId?: string) => Promise<AiReply>;

/** The tutor model through the gateway (metered in usage_ledger), one attempt, no fallback. Null when the tutor model is not the
 *  DeepSeek adapter (then the AI step does not run: no other provider is ever paid for this). */
export function tutorAiCaller(): AiCaller | null {
  if (!deepseekReady()) return null;
  const model = tutorModel()!;
  const client = deepseekClient(45_000);
  return async (system, user, maxTokens, institutionId) => {
    const r = await meteredMessage(
      { feature: 'outcome_map', modelName: model, institutionId, maxAttempts: 1, bound: { inputTokens: Math.ceil((system.length + user.length) / 3), outputTokens: maxTokens } },
      () => client.messages.create({ model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] }) as Promise<Anthropic.Message>,
      startOperation(),
    );
    const text = r.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    return { text, inputTokens: r.usage?.input_tokens ?? 0, outputTokens: r.usage?.output_tokens ?? 0, model: r.model || model };
  };
}

export const tutorPrices = (): Prices => deepseekPrices();
