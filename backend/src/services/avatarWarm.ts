// Waking the live teacher's card (owner, 7 Dec 2026, option b): when a learner opens the call screen, the LMS server asks the
// avatar worker on Modal to start a teacher card (clip "avw", bearer AVATAR_FACTORY_TOKEN), so its ~70 s cold start runs while
// the learner is still on the start screen. Option A (owner, 9 Dec 2026): from the lesson page or its Tutor tab opening, not only the
// call screen. Never waits, never fails the page; at most one wake a minute per server; nothing is
// sent unless the live teacher is on (avatarLiveTutor) and the gateway is configured.
import { avatarLiveTutorOn, gatewayConfig } from './avatarGateway';
import { MODAL_WS } from './modalWorkspace';
import { logger, serializeError } from '../utils/logging';
import { waitUntil } from '@vercel/functions';

/** The half-body worker's endpoint on Modal (app avatar-live-body, function speak); AVATAR_WORKER_WARM_URL overrides it. */
export const DEFAULT_AVATAR_WORKER_URL = 'https://mohamedsaberelkholy--avatar-live-body-speak.us-east.modal.run'; // 8 Dec 2026: the Modal move
export const AVATAR_WARM_EVERY_MS = 60_000;
let lastWarm = 0;

/** Asks the worker to start a teacher card. Returns whether a wake was sent. */
export function warmAvatarCard(fetchImpl: typeof fetch = fetch, now: number = Date.now(), env: NodeJS.ProcessEnv = process.env): boolean {
  if (!avatarLiveTutorOn() || now - lastWarm < AVATAR_WARM_EVERY_MS) return false;
  const gw = gatewayConfig(env);
  if (!gw) return false;
  const url = (env.AVATAR_WORKER_WARM_URL ?? '').trim() || DEFAULT_AVATAR_WORKER_URL;
  if (!new RegExp(`^https://${MODAL_WS}--[a-z0-9-]+(\\.[a-z0-9-]+)?\\.modal\\.run$`).test(url)) return false;
  lastWarm = now;
  waitUntil(
    fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clip: 'avw', auth: gw.token }), signal: AbortSignal.timeout(30_000) })
      .then(async (r) => logger.info('avatar_card_warm', { status: r.status, ok: Boolean(((await r.json().catch(() => ({}))) as { ok?: boolean }).ok) }))
      .catch((error) => logger.warn('avatar_card_warm_failed', { error: serializeError(error) })),
  );
  return true;
}

/** Tests only. */
export function resetAvatarWarm(): void { lastWarm = 0; }
