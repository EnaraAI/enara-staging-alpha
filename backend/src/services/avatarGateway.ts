// The live avatar gateway (F, CONTRACT_AVATAR_LIVE_TUTOR.md, owner GO 5 Dec 2026): the LMS server tells the avatar in the call's room
// what to say, sentence by sentence, with the LMS's own TTS audio and the sentence's gesture. Switch: ENARA_ENGINE_V2 avatarLiveTutor
// (named-only, off). Server to server only: the bearer is AVATAR_FACTORY_TOKEN (the gateway reads the same value from the Modal secret
// avatar-factory-auth), so no new secret exists; the browser only ever gets the room's subscribe-only LiveKit viewer token.
//   GET  /api/join       -> {url, room, token}   a room and its viewer token (subscribe only, 1 h)
//   POST /api/speak      {room, clip: "avs", character_id?, body?}   brings the teacher into the room (about 3 s warm, 43 s cold);
//                        sent again when the teacher leaves (idle 120 s after the last command, or 600 s in all)
//   POST /api/speak      {room, seq, audio_b64, audio_mime, gesture?, text?, final?} -> {ok, seq, duration_s, queue_depth} once queued;
//                        seq increases across the whole session (a missing one is skipped after 0.3 s, an old one dropped)
//   POST /api/interrupt  {room}                  drops queued sentences, stops the current one, back to listen (the session goes on)
//   POST /api/speak      {room, clip: "avx:stop"}  ends the session at the call's end and frees the GPU
// The bearer goes on every call (required on sentences and interrupt).
import { engineV2 } from './engineV2';
import { isGesture, type Gesture } from './liveGestures';

export const avatarLiveTutorOn = (): boolean => engineV2('avatarLiveTutor');

export interface GatewayConfig { url: string; token: string }

/** The gateway's address (AVATAR_GATEWAY_URL, not secret) and the server token (AVATAR_FACTORY_TOKEN); null unless both are set. */
export function gatewayConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig | null {
  const raw = (env.AVATAR_GATEWAY_URL ?? '').trim().replace(/\/+$/, '');
  const token = (env.AVATAR_FACTORY_TOKEN ?? '').trim();
  if (!raw || !token) return null;
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  if (!(u.protocol === 'https:' || (u.protocol === 'http:' && local)) || u.username || u.password || u.search || u.hash) return null;
  return { url: raw, token };
}

export class GatewayError extends Error {
  constructor(readonly reason: 'timeout' | 'unreachable' | 'http' | 'bad_answer', readonly status?: number) {
    super(`avatar gateway: ${reason}${status ? ` ${status}` : ''}`);
  }
}

export const SPEAK_TIMEOUT_MS = 2000; // the contract's fallback limit
export const MAX_AUDIO_BYTES = 2 * 1024 * 1024; // the contract's limit for one sentence's audio
const ROOM = /^av-[A-Za-z0-9_-]{1,80}$/;

async function call<T>(cfg: GatewayConfig, method: 'GET' | 'POST', path: string, body: unknown, timeoutMs: number): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${cfg.url}${path}`, {
      method,
      headers: { Authorization: `Bearer ${cfg.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    });
  } catch (e) {
    throw new GatewayError((e as Error)?.name === 'TimeoutError' || (e as Error)?.name === 'AbortError' ? 'timeout' : 'unreachable');
  }
  const json = (await res.json().catch(() => null)) as T | null;
  if (!res.ok) throw new GatewayError('http', res.status);
  if (!json || typeof json !== 'object') throw new GatewayError('bad_answer', res.status);
  return json;
}

export interface AvatarRoom { url: string; room: string; token: string }

/** A room and its viewer token (subscribe only). The teacher is brought in separately (startTeacher). */
export async function joinAvatarRoom(cfg: GatewayConfig, opts: { timeoutMs?: number } = {}): Promise<AvatarRoom> {
  const j = await call<{ url?: unknown; room?: unknown; token?: unknown }>(cfg, 'GET', '/api/join', undefined, opts.timeoutMs ?? 5000);
  const room = { url: String(j.url ?? ''), room: String(j.room ?? ''), token: String(j.token ?? '') };
  if (!ROOM.test(room.room) || !/^wss?:\/\/|^https:\/\//.test(room.url) || !room.token) throw new GatewayError('bad_answer');
  return room;
}

export interface TeacherOptions { characterId?: string | null; body?: boolean }
const CHARACTER = /^c_[0-9a-f]{12}$/;

/** The "avs" call: the teacher into the room (a character "c_" + 12 hex, else the default; body: the half-body worker). */
export function teacherStartBody(room: string, opts: TeacherOptions = {}): { room: string; clip: 'avs'; character_id?: string; body?: true } {
  if (!ROOM.test(room)) throw new RangeError('room must look like av-...');
  return { room, clip: 'avs', ...(opts.characterId && CHARACTER.test(opts.characterId) ? { character_id: opts.characterId } : {}), ...(opts.body === true ? { body: true as const } : {}) };
}

/** Brings the teacher into the room. Returns once the gateway took the command (a cold GPU then needs about 43 s). */
export async function startTeacher(cfg: GatewayConfig, room: string, opts: TeacherOptions = {}, timeoutMs = 60_000): Promise<void> {
  await call(cfg, 'POST', '/api/speak', teacherStartBody(room, opts), timeoutMs);
}

/** The call is over: the room's session ends and its GPU is freed. */
export async function stopRoom(cfg: GatewayConfig, room: string, timeoutMs = 5000): Promise<void> {
  if (!ROOM.test(room)) return;
  await call(cfg, 'POST', '/api/speak', { room, clip: 'avx:stop' }, timeoutMs);
}

/** 16 kHz mono 16-bit PCM (the LMS TTS, ElevenLabs pcm_16000) as a WAV file. */
export function pcmToWav(pcm: Buffer, rate = 16000): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

export interface SpeakSentence { room: string; seq: number; wav: Buffer; gesture?: Gesture | null; text?: string; final?: boolean }
export interface TutorSpeakBody { room: string; seq: number; audio_b64: string; audio_mime: 'audio/wav'; gesture?: Gesture; text?: string; final?: true }

/** The contract's POST /api/speak body for one sentence (key order as in the contract). */
export function tutorSpeakBody(s: SpeakSentence): TutorSpeakBody {
  if (!ROOM.test(s.room)) throw new RangeError('room must look like av-...');
  if (!Number.isInteger(s.seq) || s.seq < 0) throw new RangeError('seq must be a whole number from 0');
  if (s.wav.length > MAX_AUDIO_BYTES) throw new RangeError('audio over 2 MB');
  return {
    room: s.room,
    seq: s.seq,
    audio_b64: s.wav.toString('base64'),
    audio_mime: 'audio/wav',
    ...(isGesture(s.gesture) ? { gesture: s.gesture } : {}),
    ...(s.text ? { text: s.text.slice(0, 500) } : {}),
    ...(s.final ? { final: true as const } : {}),
  };
}

export async function speakSentence(cfg: GatewayConfig, s: SpeakSentence, timeoutMs = SPEAK_TIMEOUT_MS): Promise<{ ok: boolean; seq?: number; duration_s?: number; queue_depth?: number }> {
  const j = await call<{ ok?: unknown; seq?: unknown; duration_s?: unknown; queue_depth?: unknown }>(cfg, 'POST', '/api/speak', tutorSpeakBody(s), timeoutMs);
  if (j.ok !== true) throw new GatewayError('bad_answer');
  return { ok: true, ...(typeof j.seq === 'number' ? { seq: j.seq } : {}), ...(typeof j.duration_s === 'number' ? { duration_s: j.duration_s } : {}), ...(typeof j.queue_depth === 'number' ? { queue_depth: j.queue_depth } : {}) };
}

export async function interruptRoom(cfg: GatewayConfig, room: string, timeoutMs = SPEAK_TIMEOUT_MS): Promise<void> {
  if (!ROOM.test(room)) return;
  await call(cfg, 'POST', '/api/interrupt', { room }, timeoutMs);
}
