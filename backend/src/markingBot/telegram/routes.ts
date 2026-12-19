// Marking bot, Telegram webhook: POST /api/marking-bot/telegram/webhook. 404 unless the bot is on and both Telegram secrets are set;
// 401 unless Telegram's X-Telegram-Bot-Api-Secret-Token header matches TELEGRAM_WEBHOOK_SECRET. The reply to Telegram goes at once
// (so it never retries); the work then runs in the background of the same function (waitUntil), within its 60 s.
import { Router, type Request, type Response } from 'express';
import { timingSafeEqual, randomBytes } from 'crypto';
import { waitUntil } from '@vercel/functions';
import { markingBotConfig } from '../config';
import { handle } from '../bot';
import { mongoBotStore } from '../mongoStore';
import { mishkatGrader } from '../grader';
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

export function defaultDeps(freePapers: number, signupUrl: string): BotDeps {
  return {
    store: mongoBotStore, grader: mishkatGrader(), readText, sheet: buildSheet, freePapers, signupUrl,
    now: () => new Date(), newId: () => randomBytes(6).toString('base64url'),
  };
}

/** One update end to end. Exported for tests (they pass their own deps and API). */
export async function processUpdate(update: TgUpdate, api: TelegramApi, deps: BotDeps): Promise<void> {
  const parsed = parseUpdate(update, api);
  if (!parsed) return;
  if (parsed.callbackId) await api.answerCallback(parsed.callbackId);
  try {
    const outputs = await handle(parsed.input, deps);
    await sendOutputs(api, parsed.input.chatId, outputs);
  } catch (error) {
    logger.error('marking_bot.update_failed', { reason: error instanceof Error ? error.message.slice(0, 120) : 'error' });
    await api.sendMessage(parsed.input.chatId, 'حدث خطأ. حاول مرة أخرى بعد قليل.').catch(() => undefined);
  }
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
