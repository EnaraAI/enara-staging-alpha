// ourListen (owner, 6 Dec 2026: "اعتمد ميتا"): the live tutor listens with ENARA's own listening, Meta Omnilingual ASR on Modal
// (deploy/modal/enara-listen), instead of ElevenLabs speech-to-text. Engine switch `ourListen` (named-only); with it off, nothing
// here runs and the call listens with ElevenLabs as before.
//
//   - The browser streams the microphone straight to the service over a websocket, with a lesson token minted here (signed, one
//     call, expires with the call). The service finds the end of speech itself and sends a live partial and a final per sentence.
//   - Language comes from the lesson: an English call listens for English, an Arabic call for Egyptian Arabic (LISTEN_LANG below).
//   - Fallback: the token answer says which listening to use. The browser falls back to ElevenLabs by itself when ours cannot
//     open or is not live within a few seconds, and stays on ElevenLabs for the rest of that call; ?fallback=1 asks for it here.
//   - Warm: a call's start wakes the service (warmOurListen; about 40 s cold), and an open call keeps it up; it stops 5 minutes
//     after the last call ends.
//   - Engine by lesson language (owner, 7 Dec 2026): English lessons listen with Whisper large-v3-turbo (the English pool of the same
//     service: class ListenEn of the same Modal app, so its address is ENARA_LISTEN_URL with -listen-web -> -listenen-web; scale test: 20 students per L4, English WER 3 %, 2.6 EGP per student-hour), Arabic and unknown
//     lessons with Meta Omnilingual as before. Engine switch `ourListenEn` (named-only): off, or no English address, sends every
//     lesson to Omnilingual as before. Whisper gets the lesson's own key terms (title and target vocabulary) as its prompt.
//   - Language check in English lessons (owner GO, 12 Dec 2026, STT_LANG_FIX_PLAN): the English pool used to force English, so a
//     student speaking Egyptian Arabic in an English lesson got English text they never said, and the tutor answered that. With
//     the switch `ourListenLangDetect` (named-only; on on lms-test) an English lesson's socket asks for &detect=1: the service reads
//     Whisper's language guess for each piece, Arabic against English only, and always names the language: Arabic speech is
//     written in Arabic script, English keeps the lesson prompt (Whisper never picks among its other languages: 12 Dec fix). Off: today's decode. The tutor's English-only reply rule is unchanged.
// Config (process env): ENARA_LISTEN_URL (deploy/lms-test.flags.json; the English pool's address follows from it, or
// ENARA_LISTEN_URL_EN where a server sets it), ENARA_LISTEN_TOKEN or, when unset, the
// key derived from MAINTENANCE_CI_TOKEN (HMAC-SHA256 with "enara-listen/v1": the same derivation as .github/workflows/enara-listen.yml).
import { createHmac } from 'crypto';
import { waitUntil } from '@vercel/functions';
import { engineV2 } from './engineV2';
import { logger, serializeError } from '../utils/logging';
import { MODAL_WS } from './modalWorkspace';

export interface OurListenConfig { url: string; key: string; urlEn?: string }
export type ListenLang = 'egy' | 'msa' | 'en' | 'none';

const URL_OK = new RegExp(`^https://${MODAL_WS}--enara-listen[a-z0-9-]{0,60}(\\.[a-z0-9-]{1,30})?\\.modal\\.run$`);
const SESSION_OK = /^[A-Za-z0-9_-]{1,80}$/;
/** A token outlives the longest call (the hard stop ends a call well before). */
export const TOKEN_TTL_S = 3 * 3600;

export const deriveListenKey = (ciToken: string): string => createHmac('sha256', ciToken).update('enara-listen/v1').digest('hex');

export function ourListenConfig(env: NodeJS.ProcessEnv = process.env): OurListenConfig | null {
  const url = (env.ENARA_LISTEN_URL || '').trim().replace(/\/+$/, '');
  if (!URL_OK.test(url)) return null;
  const own = (env.ENARA_LISTEN_TOKEN || '').trim();
  const ci = (env.MAINTENANCE_CI_TOKEN || '').trim();
  const key = own.length >= 32 ? own : ci.length >= 32 ? deriveListenKey(ci) : '';
  const ownEn = (env.ENARA_LISTEN_URL_EN || '').trim().replace(/\/+$/, '');
  const urlEn = URL_OK.test(ownEn) && ownEn !== url ? ownEn : englishPoolUrl(url);
  return key ? { url, key, ...(urlEn ? { urlEn } : {}) } : null;
}

/** The English pool's address: the same Modal app, class ListenEn (deploy/modal/enara-listen/app.py), so Modal names its web endpoint
 *  "<workspace>--enara-listen-listenen-web" where the Omnilingual one is "...-listen-web". Undefined for any other address. */
export function englishPoolUrl(url: string): string | undefined {
  const en = url.replace(/^(https:\/\/[a-z0-9-]+--enara-listen)-listen-web(\.[a-z0-9-]{1,30})?\.modal\.run$/, '$1-listenen-web$2.modal.run');
  return en !== url && URL_OK.test(en) ? en : undefined;
}

export type ListenEngine = 'omni' | 'whisper';

/** Which pool listens to this lesson: English lessons go to Whisper when the switch is on and its address is set; everything else
 *  (Arabic, unknown, or the switch off) to Omnilingual, as before. */
export function listenEngine(cfg: OurListenConfig, lang: ListenLang, switchOn = engineV2('ourListenEn')): ListenEngine {
  return lang === 'en' && switchOn && cfg.urlEn ? 'whisper' : 'omni';
}

/** Whisper's prompt: the lesson's own key terms only (its title and target vocabulary), at most 300 characters; nothing generic. */
export function lessonPrompt(title: string | undefined, terms: readonly unknown[] = []): string | undefined {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of [title, ...terms]) {
    const v = typeof t === 'string' ? t.replace(/\s+/g, ' ').trim() : '';
    if (!v || seen.has(v.toLowerCase())) continue;
    seen.add(v.toLowerCase());
    if ([...out, v].join(', ').length > 300) break;
    out.push(v);
  }
  return out.length ? out.join(', ') : undefined;
}

/** The switch is on and the service is configured. */
export const ourListenOn = (): boolean => engineV2('ourListen') && ourListenConfig() !== null;

/** What the service listens for, from the call's language (the learner's pinned language wins). Arabic calls: Egyptian, which
 *  also reads fusha and Arabic mixed with English words (6 Dec check); English calls: English. */
export function listenLang(session: { language?: string; pinnedLanguage?: string }): ListenLang {
  const lang = session.pinnedLanguage || session.language;
  return lang === 'arabic' ? 'egy' : lang === 'english' ? 'en' : 'none';
}

/** "v1.<expiry s>.<lang>.<session>.<sig>": the service checks the signature and the expiry (deploy/modal/enara-listen/app.py). */
export function lessonToken(cfg: OurListenConfig, sessionId: string, lang: ListenLang, nowMs = Date.now()): string {
  if (!SESSION_OK.test(sessionId)) throw new Error('bad session id');
  const body = `v1.${Math.floor(nowMs / 1000) + TOKEN_TTL_S}.${lang}.${sessionId}`;
  return `${body}.${createHmac('sha256', cfg.key).update(body).digest('hex')}`;
}

/** Whether an English lesson on the Whisper pool asks the service to check each piece's language (switch ourListenLangDetect). */
export function listenDetect(engine: ListenEngine, lang: ListenLang, switchOn = engineV2('ourListenLangDetect')): boolean {
  return switchOn && engine === 'whisper' && lang === 'en';
}

/** The browser's address for one call: the pool for its engine; the Whisper pool also gets the lesson prompt and, with the language
 *  check on, &detect=1 (Arabic speech written in Arabic instead of forced into English). */
export const listenSocketUrl = (cfg: OurListenConfig, token: string, engine: ListenEngine = 'omni', prompt?: string, detect = false): string =>
  engine === 'whisper' && cfg.urlEn
    ? `${cfg.urlEn.replace(/^https:/, 'wss:')}/ws?t=${encodeURIComponent(token)}${prompt ? `&prompt=${encodeURIComponent(prompt)}` : ''}${detect ? '&detect=1' : ''}`
    : `${cfg.url.replace(/^https:/, 'wss:')}/ws?t=${encodeURIComponent(token)}`;

/** Wakes the service at a call's start so the learner's first sentence is not waiting on a cold start; never waits, never fails. */
export function warmOurListen(fetchImpl: typeof fetch = fetch, lang?: ListenLang): void {
  const cfg = ourListenOn() ? ourListenConfig() : null;
  if (!cfg) return;
  const base = lang && listenEngine(cfg, lang) === 'whisper' ? cfg.urlEn! : cfg.url;
  waitUntil(
    fetchImpl(`${base}/warm`, { method: 'POST', headers: { Authorization: `Bearer ${cfg.key}` }, signal: AbortSignal.timeout(240_000) })
      .then((r) => logger.info('our_listen_warm', { status: r.status }))
      .catch((error) => logger.warn('our_listen_warm_failed', { error: serializeError(error) })),
  );
}

// Option A (owner, 9 Dec 2026, latency fix): the lesson page or its Tutor tab opened: the listening wakes then too (about 40 s cold),
// not only at the call's start. At most one page wake a minute per server and pool; nothing on a schedule.
export const LISTEN_PAGE_WARM_EVERY_MS = 60_000;
const lastPageWarm = new Map<string, number>();
/** Wakes our listening for a lesson page that just opened (the English pool for an English lesson). Returns whether a wake was sent. */
export function warmOurListenForPage(fetchImpl: typeof fetch = fetch, lang: ListenLang = 'egy', now: number = Date.now()): boolean {
  const cfg = ourListenOn() ? ourListenConfig() : null;
  if (!cfg) return false;
  const pool = listenEngine(cfg, lang);
  if (now - (lastPageWarm.get(pool) ?? 0) < LISTEN_PAGE_WARM_EVERY_MS) return false;
  lastPageWarm.set(pool, now);
  warmOurListen(fetchImpl, lang);
  return true;
}
/** Tests only. */
export function resetListenPageWarm(): void { lastPageWarm.clear(); }
