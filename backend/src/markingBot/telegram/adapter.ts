// Marking bot, Telegram adapter: a Telegram update in, the core's replies out. Private chats only (a bot added to a group stays
// silent). Commands are "/name" or "/name@BotName"; "/start <param>" carries the link the teacher came from (t.me/<bot>?start=<param>).
import type { BotInput, BotOutput } from '../types';
import type { TelegramApi } from './api';

interface TgChat { id: number | string; type?: string }
interface TgMessage { chat: TgChat; text?: string; caption?: string; document?: { file_id: string; file_name?: string; file_size?: number; mime_type?: string }; photo?: unknown[] }
export interface TgUpdate { update_id?: number; message?: TgMessage; callback_query?: { id: string; data?: string; message?: TgMessage } }

export function parseUpdate(u: TgUpdate, api: Pick<TelegramApi, 'download'>): { input: BotInput; callbackId?: string } | null {
  if (u.callback_query) {
    const m = u.callback_query.message;
    if (!m || m.chat.type !== 'private' || !u.callback_query.data) return null;
    return { input: { channel: 'telegram', chatId: String(m.chat.id), action: u.callback_query.data.slice(0, 64) }, callbackId: u.callback_query.id };
  }
  const m = u.message;
  if (!m || m.chat.type !== 'private') return null;
  const chatId = String(m.chat.id);
  const text = m.text ?? m.caption;
  const cmd = m.text ? /^\/([a-z_]+)(?:@\w+)?(?:\s+(\S+))?/i.exec(m.text.trim()) : null;
  if (cmd) return { input: { channel: 'telegram', chatId, command: cmd[1].toLowerCase(), ...(cmd[2] ? { startParam: cmd[2] } : {}) } };
  if (m.document) {
    const d = m.document;
    return { input: { channel: 'telegram', chatId, ...(text ? { text } : {}), file: { name: d.file_name ?? 'file', size: d.file_size ?? 0, mime: d.mime_type, download: () => api.download(d.file_id) } } };
  }
  if (m.photo) return { input: { channel: 'telegram', chatId, photo: true, ...(text ? { text } : {}) } };
  if (typeof text === 'string') return { input: { channel: 'telegram', chatId, text } };
  return null;
}

export async function sendOutputs(api: TelegramApi, chatId: string, outputs: BotOutput[]): Promise<void> {
  for (const o of outputs) {
    if (o.file) await api.sendDocument(chatId, o.file.name, o.file.body, o.file.mime, o.text);
    if (!o.file || o.buttons?.length) await api.sendMessage(chatId, o.file ? 'اختر التالي:' : o.text, o.buttons);
  }
}
