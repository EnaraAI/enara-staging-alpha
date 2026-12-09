// ourVoice (owner, 6 Dec 2026; PLAN_VOICE_LIVE.md): the tutor speaks in ENARA's own voice, VoxCPM2 on Modal (deploy/modal/enara-voice),
// instead of ElevenLabs text-to-speech. Engine switch `ourVoice` (named-only); with it off, nothing here runs.
//
//   - Speech only: listening (STT) stays on ElevenLabs. The same Modal app will hold our listening later under its own address
//     (ENARA_VOICE_STT_URL, same token); ourVoiceConfig() already carries it so the call path need not change shape.
//   - The text arrives ready: fusha with full tashkeel and numbers as words (services/tashkeel.ts, services/fushaNumbers.ts, in the
//     speech chain); Egyptian and English as written. The sentence's mood comes from its gesture (moodOf).
//   - Length guard: the service stops generating at max_seconds (expectedMaxSeconds of the text), and the stream here is cut at the
//     same length, so a babbling sentence can never run on.
//   - Fallback: any failure before the first audio byte (not configured, cold container, refused, timeout) throws, and the caller
//     (elevenlabsVoice.synthesizeSpeech) speaks that sentence with ElevenLabs instead; after a failure our voice is skipped for
//     FAIL_SKIP_MS so a lesson does not wait on it sentence after sentence. A cold container is woken at the start of a call (warmOurVoice).
//   - Metering: provider 'enara_voice', units audioSeconds (measured from the bytes streamed), priced at ENARA_VOICE_USD_PER_HOUR
//     per hour of speech (config, from Modal's real billing); unset = unpriced.
// Config (process env): ENARA_VOICE_URL (the TTS address, deploy/lms-test.flags.json), ENARA_VOICE_TOKEN or, when unset, the token
// derived from MAINTENANCE_CI_TOKEN (HMAC-SHA256 with "enara-voice/v1": the same derivation as .github/workflows/enara-voice.yml, so
// no new secret is set by hand), ENARA_VOICE_USD_PER_HOUR.
import { createHmac } from 'crypto';
import { engineV2 } from './engineV2';
import { errorCodeOf } from './aiCalls';
import { finishAttempt, reserveAttempt, startOperation } from './aiGateway';
import { waitUntil } from '@vercel/functions';
import { logger, serializeError } from '../utils/logging';
import type { Gesture } from './liveGestures';

export type OurVoiceFormat = 'pcm_16000' | 'mp3_22050_32';
export type Mood = 'neutral' | 'calm' | 'gentle' | 'happy' | 'curious' | 'excited';
export const MOODS: readonly Mood[] = ['neutral', 'calm', 'gentle', 'happy', 'curious', 'excited'];

export interface OurVoiceConfig { ttsUrl: string; sttUrl?: string; token: string; usdPerHour?: number }

const URL_OK = /^https:\/\/[a-z0-9-]+(--[a-z0-9-]+)?(\.[a-z0-9-]+)*\.modal\.run$/;
export const deriveVoiceToken = (ciToken: string): string => createHmac('sha256', ciToken).update('enara-voice/v1').digest('hex');

export function ourVoiceConfig(env: NodeJS.ProcessEnv = process.env): OurVoiceConfig | null {
  const ttsUrl = (env.ENARA_VOICE_URL || '').trim().replace(/\/+$/, '');
  if (!URL_OK.test(ttsUrl)) return null;
  const own = (env.ENARA_VOICE_TOKEN || '').trim();
  const ci = (env.MAINTENANCE_CI_TOKEN || '').trim();
  const token = own.length >= 32 ? own : ci.length >= 32 ? deriveVoiceToken(ci) : '';
  if (!token) return null;
  const stt = (env.ENARA_VOICE_STT_URL || '').trim().replace(/\/+$/, '');
  const rate = Number(env.ENARA_VOICE_USD_PER_HOUR);
  return { ttsUrl, ...(URL_OK.test(stt) ? { sttUrl: stt } : {}), token, ...(Number.isFinite(rate) && rate > 0 && rate <= 100 ? { usdPerHour: rate } : {}) };
}

/** The switch is on and the service is configured. */
export const ourVoiceOn = (): boolean => engineV2('ourVoice') && ourVoiceConfig() !== null;

/** The sentence's mood, from its final gesture (avatarGestures), else from the sentence itself. */
export function moodOf(sentence: string, gesture?: Gesture | null): Mood {
  switch (gesture) {
    case 'praise': return 'happy';
    case 'encourage': case 'listen': return 'gentle';
    case 'ask': return 'curious';
    case 'emphasis': case 'explain': case 'count': case 'point': return 'calm';
    default: break;
  }
  const s = sentence.replace(/[ً-ْٰ]/g, '');
  if (/[?؟]\s*$/.test(s)) return 'curious';
  if (/(أحسنت|ممتاز|رائع|برافو|شاطر|well done|great job|excellent|perfect|awesome)/i.test(s)) return 'happy';
  if (/(لا بأس|مش مشكلة|حاول مرة|جرب تاني|no problem|try again|that's okay)/i.test(s)) return 'gentle';
  return 'calm';
}

/** The longest the sentence may sound: generous (slow speech for young learners) but bounded. The tashkeel marks are not letters. */
export function expectedMaxSeconds(text: string): number {
  const letters = text.replace(/[ً-ْٰـ]/g, '').replace(/\s+/g, ' ').trim().length;
  return Math.min(60, Math.max(3, Math.ceil(2 + letters * 0.14)));
}

const BYTES_PER_SECOND: Record<OurVoiceFormat, number> = { pcm_16000: 32000, mp3_22050_32: 4000 };
const FIRST_BYTE_MS = 2500;
// patient: no fallback is usable (ElevenLabs missing or failing), so a slow first byte is waited for, as long as a cold start.
const PATIENT_FIRST_BYTE_MS = 150_000;
const FAIL_SKIP_MS = 60_000;
// After a failure our voice is skipped for FAIL_SKIP_MS in THAT call only (key: the session; '' for calls without one), so one
// lesson's failure never silences the other lessons on this server.
const skipUntil = new Map<string, number>();
// One sentence at a time per call (lms-test check, 6 Dec 2026): the service makes one sentence at a time per GPU, so a reply's
// sentences asked for together queued there, and the later ones ran into FIRST_BYTE_MS while they waited (heard as a failure,
// then 60 s of silence). Now each call's next sentence is sent when the one before it has finished streaming, and the first-byte
// clock starts when its request is sent. A stream nobody reads cannot hold the call: the wait is capped at QUEUE_WAIT_MS.
const QUEUE_WAIT_MS = 20_000;
const callQueue = new Map<string, Promise<void>>();
// The queue keeps the order in which sentences JOIN it. A reply's sentences asked one request each (/api/avatar/speak) can reach
// it out of order: each request first writes the call's speech count, and two sentences asked in the same moment race there.
// Then the reply's first sentence waits for the later one's whole stream (lms-test lessons, 6 Dec 2026: 4 of 24 turns started
// 2.9-7.3 s late, every one of them a turn where a later sentence got in first; the 20 in order started within 2.2 s). So a request
// that carries its place in the call (seq: 0, 1, 2 ... from the browser) joins only after the sentence before it has joined, or
// after JOIN_WAIT_MS if that one never comes here (lost, or served by another server). Without seq nothing changes.
const JOIN_WAIT_MS = 1_000;
const MAX_CALLS_TRACKED = 2_000;
const joinedSeq = new Map<string, number>();
const joinWaiters = new Map<string, Set<() => void>>();

function markJoined(key: string, seq: number): void {
  if ((joinedSeq.get(key) ?? -1) < seq) {
    joinedSeq.delete(key); // re-insert: the Map's order is then least recently used first
    joinedSeq.set(key, seq);
    if (joinedSeq.size > MAX_CALLS_TRACKED) joinedSeq.delete(joinedSeq.keys().next().value as string);
  }
  joinWaiters.get(key)?.forEach((wake) => wake());
}

async function waitForEarlierSentence(key: string, seq: number): Promise<void> {
  const deadline = Date.now() + JOIN_WAIT_MS;
  while ((joinedSeq.get(key) ?? -1) < seq - 1 && Date.now() < deadline) {
    await new Promise<void>((resolve) => {
      const waiters = joinWaiters.get(key) ?? new Set<() => void>();
      joinWaiters.set(key, waiters);
      const wake = (): void => {
        clearTimeout(timer);
        waiters.delete(wake);
        if (!waiters.size && joinWaiters.get(key) === waiters) joinWaiters.delete(key);
        resolve();
      };
      const timer = setTimeout(wake, Math.max(0, deadline - Date.now()));
      waiters.add(wake);
    });
  }
}

export function resetOurVoiceForTests(): void {
  skipUntil.clear();
  callQueue.clear();
  joinedSeq.clear();
  joinWaiters.clear();
  lastPageWarm = 0;
}

class OurVoiceError extends Error {
  constructor(public code: string, public status?: number) {
    super(`our voice: ${code}`);
  }
}

/** Wakes a GPU container at the start of a live call (does not wait; never fails the call). */
export function warmOurVoice(fetchImpl: typeof fetch = fetch): void {
  const cfg = ourVoiceOn() ? ourVoiceConfig() : null;
  if (!cfg) return;
  waitUntil(
    fetchImpl(`${cfg.ttsUrl}/warm`, { method: 'POST', headers: { Authorization: `Bearer ${cfg.token}` }, signal: AbortSignal.timeout(240_000) })
      .then((r) => logger.info('our_voice_warm', { status: r.status }))
      .catch((error) => logger.warn('our_voice_warm_failed', { error: serializeError(error) })),
  );
}

// Lesson page open (POST /api/avatar/warm): the student usually starts the call within a minute or two, and the container stays up
// scaledown_s (5 min) after a request, so waking it here hides most of the cold start. At most one page wake per PAGE_WARM_EVERY_MS
// per server (a class opening the page together sends one).
const PAGE_WARM_EVERY_MS = 60_000;
let lastPageWarm = 0;

/** Wakes our voice's GPU container when a lesson page that offers the live call opens. Returns whether a wake was sent. */
export function warmOurVoiceForPage(fetchImpl: typeof fetch = fetch, now: number = Date.now()): boolean {
  if (!ourVoiceOn() || now - lastPageWarm < PAGE_WARM_EVERY_MS) return false;
  lastPageWarm = now;
  warmOurVoice(fetchImpl);
  return true;
}

/** Cuts a byte stream after `maxBytes` and reports the bytes passed on when it ends or is cancelled (once). */
export function guardedStream(source: ReadableStream<Uint8Array>, maxBytes: number, done: (bytes: number, cut: boolean) => void, first?: Uint8Array): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  let sent = 0;
  let finished = false;
  const finish = (cut: boolean) => {
    if (finished) return;
    finished = true;
    done(sent, cut);
  };
  const pass = (controller: ReadableStreamDefaultController<Uint8Array>, chunk: Uint8Array): boolean => {
    const room = maxBytes - sent;
    const part = chunk.byteLength > room ? chunk.subarray(0, Math.max(0, room)) : chunk;
    if (part.byteLength) controller.enqueue(part);
    sent += part.byteLength;
    if (chunk.byteLength > room) {
      reader.cancel().catch(() => undefined);
      controller.close();
      finish(true);
      return false;
    }
    return true;
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (first && !pass(controller, first)) return;
    },
    async pull(controller) {
      if (finished) return;
      try {
        const { value, done: end } = await reader.read();
        if (end) {
          controller.close();
          finish(false);
          return;
        }
        if (value) pass(controller, value);
      } catch (error) {
        finish(false);
        controller.error(error);
      }
    },
    cancel(reason) {
      finish(false);
      return reader.cancel(reason).catch(() => undefined);
    },
  });
}

/**
 * One sentence in our voice, streamed. Throws (before any audio) when our voice cannot speak it now; the caller falls back.
 * `meta.sessionId` is for the usage ledger only.
 */
export async function synthesizeOurVoice(
  text: string,
  opts: { language: 'arabic' | 'english'; gender?: 'woman' | 'man'; format: OurVoiceFormat; mood?: Mood; sessionId?: string; patient?: boolean; seq?: number },
  fetchImpl: typeof fetch = fetch,
): Promise<ReadableStream<Uint8Array>> {
  const cfg = ourVoiceConfig();
  if (!cfg) throw new OurVoiceError('not_configured');
  const key = opts.sessionId ?? '';
  // Its place in the call (see JOIN_WAIT_MS): marked as joined even when it is skipped below, so the next one never waits for it.
  const seq = key && Number.isSafeInteger(opts.seq) && opts.seq! >= 0 ? opts.seq! : undefined;
  if (seq !== undefined) {
    if (seq > 0) await waitForEarlierSentence(key, seq);
    markJoined(key, seq);
  }
  if (!opts.patient && Date.now() < (skipUntil.get(key) ?? 0)) throw new OurVoiceError('skipped_after_failure');
  // This call's turn (see callQueue): released when this sentence's stream ends, fails or is cancelled.
  let release: () => void = () => undefined;
  const mine = new Promise<void>((r) => { release = r; });
  const prev = key ? callQueue.get(key) : undefined;
  if (key) {
    const tail = (prev ?? Promise.resolve()).then(() => mine);
    callQueue.set(key, tail);
    void tail.then(() => { if (callQueue.get(key) === tail) callQueue.delete(key); });
  }
  if (prev) {
    let capTimer: ReturnType<typeof setTimeout> | undefined;
    const waitedFrom = Date.now();
    const capped = await Promise.race([prev.then(() => false), new Promise<boolean>((r) => { capTimer = setTimeout(() => r(true), QUEUE_WAIT_MS); })]);
    clearTimeout(capTimer);
    // 9 Dec 2026: a sentence held up by an earlier stream nobody read (the 25 s silence in the streaming lesson). Logged, numbers only.
    if (capped) logger.warn('our_voice_queue_cap', { session: opts.sessionId, waitedMs: Date.now() - waitedFrom });
  }
  try {
    return await speakNow(text, opts, cfg, key, release, fetchImpl);
  } catch (error) {
    release();
    throw error;
  }
}

async function speakNow(
  text: string,
  opts: { language: 'arabic' | 'english'; gender?: 'woman' | 'man'; format: OurVoiceFormat; mood?: Mood; sessionId?: string; patient?: boolean },
  cfg: OurVoiceConfig,
  key: string,
  release: () => void,
  fetchImpl: typeof fetch,
): Promise<ReadableStream<Uint8Array>> {
  const maxSeconds = expectedMaxSeconds(text);
  const op = startOperation();
  const operationKey = `${op.key}:1`;
  const meta = {
    feature: 'tts',
    provider: 'enara_voice' as const,
    modelName: 'voxcpm2',
    maxAttempts: 1,
    ...(opts.sessionId ? { refs: { sessionId: opts.sessionId } } : {}),
    // One sentence's ceiling: its longest allowed audio at the configured rate (a cent when no rate is set).
    boundUsd: cfg.usdPerHour ? Math.max(0.0001, (maxSeconds / 3600) * cfg.usdPerHour) : 0.01,
  };
  const ticket = await reserveAttempt(meta, operationKey);
  const fail = async (error: unknown) => {
    if (!opts.patient) skipUntil.set(key, Date.now() + FAIL_SKIP_MS);
    await finishAttempt(ticket, { operationKey, attempt: 1, meta, modelName: meta.modelName, status: 'error', errorCode: error instanceof OurVoiceError ? error.code : errorCodeOf(error) }).catch(() => undefined);
    throw error instanceof OurVoiceError ? error : new OurVoiceError(errorCodeOf(error) || 'error');
  };
  const controller = new AbortController();
  const firstByteTimer = setTimeout(() => controller.abort(), opts.patient ? PATIENT_FIRST_BYTE_MS : FIRST_BYTE_MS);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let first: Uint8Array | undefined;
  try {
    const res = await fetchImpl(`${cfg.ttsUrl}/tts/stream`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, voice: opts.gender === 'woman' ? 'f' : 'm', lang: opts.language === 'english' ? 'en' : 'ar', mood: opts.mood && opts.mood !== 'neutral' ? opts.mood : '', format: opts.format, max_seconds: maxSeconds }),
      signal: controller.signal,
    });
    if (!res.ok || !res.body) throw new OurVoiceError(`http_${res.status}`, res.status);
    reader = res.body.getReader();
    const r = await reader.read();
    if (r.done || !r.value?.byteLength) throw new OurVoiceError('empty');
    first = r.value;
  } catch (error) {
    clearTimeout(firstByteTimer);
    reader?.cancel().catch(() => undefined);
    return fail(controller.signal.aborted ? new OurVoiceError('first_byte_timeout') : error);
  }
  clearTimeout(firstByteTimer);
  const rest = new ReadableStream<Uint8Array>({
    async pull(c) {
      const r = await reader!.read();
      if (r.done) c.close();
      else c.enqueue(r.value);
    },
    cancel: (reason) => reader!.cancel(reason),
  });
  const bps = BYTES_PER_SECOND[opts.format];
  return guardedStream(rest, Math.ceil(maxSeconds * bps), (bytes, cut) => {
    release();
    const audioSeconds = Math.round((bytes / bps) * 1000) / 1000;
    if (cut) logger.warn('our_voice_length_guard', { session: opts.sessionId, maxSeconds, chars: text.length });
    waitUntil(
      finishAttempt(ticket, { operationKey, attempt: 1, meta, modelName: meta.modelName, status: 'ok', units: { audioSeconds, characters: text.length } })
        .then(() => undefined)
        .catch((error) => logger.error('usage_ledger_write_failed', { operationKey, error: serializeError(error) })),
    );
  }, first);
}
