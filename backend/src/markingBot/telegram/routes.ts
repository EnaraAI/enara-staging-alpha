// Marking bot, Telegram webhook: POST /api/marking-bot/telegram/webhook. 404 unless the bot is on and both Telegram secrets are set;
// 401 unless Telegram's X-Telegram-Bot-Api-Secret-Token header matches TELEGRAM_WEBHOOK_SECRET. The reply to Telegram goes at once
// (so it never retries); the work then runs in the background. One chat's updates run one after another, in the order they came: an
// album of 7 files is 7 updates at once, and running them side by side raced on the chat's record and on Telegram's one-message-a-second
// limit (owner's live test, 19 Dec 2026: the first reply was an error). A paper Mishkat could not mark yet goes to the queue (queue.ts),
// which the server runs every 30 seconds (startMarkingBotQueue, from index.ts).
import { Router, type Request, type Response } from 'express';
import { timingSafeEqual, randomBytes } from 'crypto';
import { waitUntil } from '@vercel/functions';
import { markingBotConfig } from '../config';
import { handle } from '../bot';
import { mongoBotStore } from '../mongoStore';
import { mishkatGrader } from '../grader';
import { drainQueue } from '../queue';
import { T } from '../text';
import { buildSheet } from '../sheet';
import { extractPages } from '../../services/curriculumExtraction';
import { logger } from '../../utils/logging';
import type { BotDeps } from '../types';
import { parseUpdate, sendOutputs, type TgUpdate } from './adapter';
import { telegramApi, type TelegramApi } from './api';

const same = (a: string, b: string) => { const x = Buffer.from(a); const y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

export async function readText(body: Buffer, fileName: string): Promise<string | null> {
  const r = await extractPages(body, fileName);
  return r ? r.pages.join('\n').trim() : null;
}

/** The conversation's deps: its grader does not wait for a cold Mishkat (the paper is queued). The queue's grader waits (queue: true). */
export function defaultDeps(freePapers: number, signupUrl: string, opts: { queue?: boolean } = {}): BotDeps {
  return {
    store: mongoBotStore, grader: mishkatGrader(opts.queue ? {} : { coldWaitMs: 0 }), readText, sheet: buildSheet, freePapers, signupUrl,
    now: () => new Date(), newId: () => randomBytes(6).toString('base64url'),
  };
}

// One chain of work per chat, so one chat's updates never run side by side (this server is one process).
const chains = new Map<string, Promise<void>>();
function inOrder(chatId: string, work: () => Promise<void>): Promise<void> {
  const next = (chains.get(chatId) ?? Promise.resolve()).then(work, work);
  chains.set(chatId, next);
  void next.finally(() => { if (chains.get(chatId) === next) chains.delete(chatId); });
  return next;
}

/** One update end to end, after the chat's earlier updates. Exported for tests (they pass their own deps and API). */
export async function processUpdate(update: TgUpdate, api: TelegramApi, deps: BotDeps): Promise<void> {
  const parsed = parseUpdate(update, api);
  if (!parsed) return;
  if (parsed.callbackId) await api.answerCallback(parsed.callbackId);
  await inOrder(parsed.input.chatId, async () => {
    try {
      const outputs = await handle(parsed.input, deps);
      await sendOutputs(api, parsed.input.chatId, outputs);
    } catch (error) {
      logger.error('marking_bot.update_failed', { reason: error instanceof Error ? error.message.slice(0, 120) : 'error' });
      await api.sendMessage(parsed.input.chatId, T.failed).catch(() => undefined);
    }
  });
}

/** One pass of the queue: marks the due papers and sends each result to its chat (in that chat's order). */
export async function runQueueOnce(api: TelegramApi, deps: BotDeps): Promise<number> {
  return drainQueue(deps, (q, outputs) => inOrder(q.chatId, () => sendOutputs(api, q.chatId, outputs).catch((error) => {
    logger.warn('marking_bot.queue_send_failed', { reason: error instanceof Error ? error.message.slice(0, 120) : 'error' });
  })));
}

export const QUEUE_EVERY_MS = 30_000;
let queueTimer: NodeJS.Timeout | undefined;
/** Starts the queue on a long-running server (index.ts); does nothing when the bot is off. */
export function startMarkingBotQueue(): void {
  const cfg = markingBotConfig();
  if (queueTimer || !cfg.enabled || !cfg.telegram) return;
  const api = telegramApi(cfg.telegram.token);
  const deps = defaultDeps(cfg.freePapers, cfg.signupUrl, { queue: true });
  let running = false;
  queueTimer = setInterval(() => {
    if (running) return;
    running = true;
    void runQueueOnce(api, deps).catch(() => 0).finally(() => { running = false; });
  }, QUEUE_EVERY_MS);
  queueTimer.unref();
}

export function telegramWebhookRouter(opts: { api?: (token: string) => TelegramApi; deps?: (freePapers: number, signupUrl: string) => BotDeps; background?: (p: Promise<unknown>) => void } = {}) {
  const router = Router();
  router.post('/telegram/webhook', (req: Request, res: Response) => {
    const cfg = markingBotConfig();
    if (!cfg.enabled || !cfg.telegram) return res.status(404).json({ error: 'Not found' });
    const header = req.get('X-Telegram-Bot-Api-Secret-Token') ?? '';
    if (!same(header, cfg.telegram.secret)) return res.status(401).json({ error: 'Unauthorized' });
    const update = (req.body ?? {}) as TgUpdate;
    res.status(200).json({ ok: true });
    const api = (opts.api ?? telegramApi)(cfg.telegram.token);
    const deps = (opts.deps ?? defaultDeps)(cfg.freePapers, cfg.signupUrl);
    (opts.background ?? waitUntil)(processUpdate(update, api, deps));
    return undefined;
  });
  return router;
}

export default telegramWebhookRouter();
