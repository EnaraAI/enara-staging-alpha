// Marking bot settings. The bot is off unless LMS_MARKING_BOT_ENABLED is "true"; the Telegram channel also needs its two secrets
// (TELEGRAM_BOT_TOKEN from BotFather, TELEGRAM_WEBHOOK_SECRET checked on every webhook call). Without them the webhook answers 404.
import { getConfig } from '../config/env';

export const DEFAULT_FREE_PAPERS = 30;

export interface MarkingBotConfig { enabled: boolean; telegram: { token: string; secret: string } | null; freePapers: number; signupUrl: string }

export function markingBotConfig(env: NodeJS.ProcessEnv = process.env): MarkingBotConfig {
  const enabled = (env.LMS_MARKING_BOT_ENABLED ?? '').trim().toLowerCase() === 'true';
  const token = (env.TELEGRAM_BOT_TOKEN ?? '').trim();
  const secret = (env.TELEGRAM_WEBHOOK_SECRET ?? '').trim();
  const freeRaw = (env.LMS_MARKING_BOT_FREE_PAPERS ?? '').trim();
  const free = freeRaw === '' ? NaN : Number(freeRaw); // unset or empty means the default, not 0 (Number('') is 0)
  let appUrl = '';
  try { appUrl = getConfig().appUrl; } catch { appUrl = ''; }
  return {
    enabled,
    telegram: token && /^[A-Za-z0-9_-]{16,256}$/.test(secret) ? { token, secret } : null,
    freePapers: Number.isInteger(free) && free >= 0 ? free : DEFAULT_FREE_PAPERS,
    signupUrl: (env.LMS_MARKING_BOT_SIGNUP_URL ?? '').trim() || appUrl,
  };
}
