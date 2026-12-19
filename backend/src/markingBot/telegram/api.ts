// Marking bot, Telegram: the few Bot API calls the bot uses (sendMessage with inline buttons, answerCallbackQuery, getFile + download,
// sendDocument). The token is read from TELEGRAM_BOT_TOKEN and is never logged: errors are reported by method name and status only.
import type { Button } from '../types';
import { logger } from '../../utils/logging';

export const TELEGRAM_API = 'https://api.telegram.org';
/** Telegram lets a bot download files up to 20 MB; the bot itself accepts 5 MB. */
export const TELEGRAM_MAX_DOWNLOAD = 20 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const MAX_TEXT = 4000;
const MAX_429_RETRIES = 4;
const MAX_429_WAIT_S = 30;

export interface TelegramApi {
  sendMessage(chatId: string, text: string, buttons?: Button[][]): Promise<void>;
  answerCallback(id: string): Promise<void>;
  download(fileId: string): Promise<Buffer>;
  sendDocument(chatId: string, name: string, body: Buffer, mime: string, caption?: string): Promise<void>;
}

const keyboard = (buttons?: Button[][]) => (buttons?.length ? { inline_keyboard: buttons.map((r) => r.map((b) => ({ text: b.label, callback_data: b.id }))) } : undefined);

export function telegramApi(token: string, fetchImpl: typeof fetch = fetch, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): TelegramApi {
  const call = async (method: string, body: unknown): Promise<unknown> => {
    let res: Response | null = null;
    // Too many messages at once (Telegram allows about one a second per chat): wait as long as Telegram says, then send again.
    for (let attempt = 0; ; attempt++) {
      res = await fetchImpl(`${TELEGRAM_API}/bot${token}/${method}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.status !== 429 || attempt >= MAX_429_RETRIES) break;
      const after = await res.json().then((b) => (b as { parameters?: { retry_after?: number } })?.parameters?.retry_after).catch(() => undefined);
      await sleep(Math.min(MAX_429_WAIT_S, Math.max(1, Number(after) || 1)) * 1000);
    }
    if (!res.ok) { logger.warn('marking_bot.telegram_call_failed', { method, status: res.status }); throw new Error(`telegram ${method} ${res.status}`); }
    return ((await res.json()) as { result?: unknown }).result;
  };
  return {
    async sendMessage(chatId, text, buttons) {
      await call('sendMessage', { chat_id: chatId, text: text.slice(0, MAX_TEXT), ...(keyboard(buttons) ? { reply_markup: keyboard(buttons) } : {}) });
    },
    async answerCallback(id) { await call('answerCallbackQuery', { callback_query_id: id }).catch(() => undefined); },
    async download(fileId) {
      const file = (await call('getFile', { file_id: fileId })) as { file_path?: string; file_size?: number };
      if (!file?.file_path) throw new Error('telegram getFile: no path');
      if ((file.file_size ?? 0) > TELEGRAM_MAX_DOWNLOAD) throw new Error('telegram file too big');
      const res = await fetchImpl(`${TELEGRAM_API}/file/bot${token}/${file.file_path}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) { logger.warn('marking_bot.telegram_download_failed', { status: res.status }); throw new Error(`telegram download ${res.status}`); }
      return Buffer.from(await res.arrayBuffer());
    },
    async sendDocument(chatId, name, body, mime, caption) {
      const form = new FormData();
      form.append('chat_id', chatId);
      if (caption) form.append('caption', caption.slice(0, 1000));
      form.append('document', new Blob([new Uint8Array(body)], { type: mime }), name);
      const res = await fetchImpl(`${TELEGRAM_API}/bot${token}/sendDocument`, { method: 'POST', body: form, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) { logger.warn('marking_bot.telegram_call_failed', { method: 'sendDocument', status: res.status }); throw new Error(`telegram sendDocument ${res.status}`); }
    },
  };
}
