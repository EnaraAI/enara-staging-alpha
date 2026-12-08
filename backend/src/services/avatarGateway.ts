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
import http from 'http';
import https from 'https';
import { engineV2 } from './engineV2';
import { isGesture, type Gesture } from './liveGestures';
import { derivedKey } from './modalWorkspace';

export const avatarLiveTutorOn = (): boolean => engineV2('avatarLiveTutor');

export interface GatewayConfig { url: string; token: string }

/** The gateway's address (AVATAR_GATEWAY_URL, not secret) and the server token; null unless both are set. The token is the key derived
 *  from MAINTENANCE_CI_TOKEN ("avatar-live/v1", 8 Dec 2026 Modal move: the live worker's Modal secret avatar-factory-auth holds the same
 *  value), else AVATAR_FACTORY_TOKEN as before. */
export function gatewayConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig | null {
  const raw = (env.AVATAR_GATEWAY_URL ?? '').trim().replace(/\/+$/, '');
  const token = derivedKey('avatar-live/v1', env) || (env.AVATAR_FACTORY_TOKEN ?? '').trim();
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

// One kept-alive connection pool for the gateway: the sentences of a reply (and the next replies) reuse a warm TLS connection
// instead of a new handshake each (F's proof). Idle sockets close after a minute.
const agentOptions = { keepAlive: true, keepAliveMsecs: 15_000, maxSockets: 16, maxFreeSockets: 4, timeout: 60_000 };
const agents = { 'https:': new https.Agent(agentOptions), 'http:': new http.Agent(agentOptions) };

async function call<T>(cfg: GatewayConfig, method: 'GET' | 'POST', path: string, body: unknown, timeoutMs: number): Promise<T> {
  // A kept-alive socket the gateway closed at the same moment fails at once: tried again once on a fresh one, within the same time
  // budget (a sentence sent twice is harmless: the gateway drops a seq it already has).
  const started = Date.now();
  try {
    return await callOnce<T>(cfg, method, path, body, timeoutMs);
  } catch (error) {
    const left = timeoutMs - (Date.now() - started);
    if (!(error instanceof GatewayError && error.reason === 'unreachable') || left < 200) throw error;
    return callOnce<T>(cfg, method, path, body, left);
  }
}

async function callOnce<T>(cfg: GatewayConfig, method: 'GET' | 'POST', path: string, body: unknown, timeoutMs: number): Promise<T> {
  const url = new URL(`${cfg.url}${path}`);
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  const proto = url.protocol === 'https:' ? https : http;
  const { status, text } = await new Promise<{ status: number; text: string }>((resolve, reject) => {
    let done = false;
    const fail = (reason: GatewayError['reason']) => { if (!done) { done = true; reject(new GatewayError(reason)); } };
    const req = proto.request(url, {
      method,
      agent: agents[url.protocol as 'https:' | 'http:'],
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': String(payload.length) } : {}),
      },
    }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (d: Buffer) => parts.push(d));
      res.on('end', () => { if (!done) { done = true; resolve({ status: res.statusCode ?? 0, text: Buffer.concat(parts).toString('utf8') }); } });
      res.on('error', () => fail('unreachable'));
    });
    const timer = setTimeout(() => { fail('timeout'); req.destroy(); }, timeoutMs);
    req.on('error', () => fail('unreachable'));
    req.on('close', () => clearTimeout(timer));
    req.end(payload);
  });
  // No redirects are followed (a 3xx is an error like any other non-2xx).
  if (status < 200 || status >= 300) throw new GatewayError('http', status);
  let json: T | null = null;
  try { json = JSON.parse(text) as T; } catch { /* not JSON */ }
  if (!json || typeof json !== 'object') throw new GatewayError('bad_answer', status);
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

// aspect (smartScreen): the teacher video's shape for the call's layout, "W:H" (a phone's square tile: "1:1"); the worker frames
// the teacher and keeps its corner mark inside that shape. Left out: the gateway's default (1240:1080).
export interface TeacherOptions { characterId?: string | null; body?: boolean; aspect?: string | null }
const CHARACTER = /^c_[0-9a-f]{12}$/;
const ASPECT = /^[1-9]\d{0,3}:[1-9]\d{0,3}$/;

/** The "avs" call: the teacher into the room (a character "c_" + 12 hex, else the default; body: the half-body worker). */
export function teacherStartBody(room: string, opts: TeacherOptions = {}): { room: string; clip: 'avs'; character_id?: string; body?: true; aspect?: string } {
  if (!ROOM.test(room)) throw new RangeError('room must look like av-...');
  return { room, clip: 'avs', ...(opts.characterId && CHARACTER.test(opts.characterId) ? { character_id: opts.characterId } : {}), ...(opts.body === true ? { body: true as const } : {}), ...(opts.aspect && ASPECT.test(opts.aspect) ? { aspect: opts.aspect } : {}) };
}

/** Brings the teacher into the room. Returns once the gateway took the command (a cold GPU then needs about 43 s). */
export async function startTeacher(cfg: GatewayConfig, room: string, opts: TeacherOptions = {}, timeoutMs = 60_000): Promise<void> {
  await call(cfg, 'POST', '/api/speak', teacherStartBody(room, opts), timeoutMs);
}

// The teacher start's outcome. The gateway runs a few lessons at once: when all its teachers are busy "avs" gets 503 at once,
// and a room's 11th start in an hour gets 429. Either way the lesson goes on in ENARA's own voice and the start is tried again:
// at most every TEACHER_RETRY_MS (a seat may free up), or TEACHER_LIMITED_RETRY_MS after a 429, and at most TEACHER_MAX_STARTS
// times in a call.
export type TeacherState = 'ok' | 'busy' | 'limited' | 'failed';
export const TEACHER_RETRY_MS = 60_000;
export const TEACHER_LIMITED_RETRY_MS = 10 * 60_000;
export const TEACHER_MAX_STARTS = 30;

export function teacherState(error?: unknown): TeacherState {
  if (error === undefined) return 'ok';
  if (error instanceof GatewayError && error.reason === 'http' && error.status === 503) return 'busy';
  if (error instanceof GatewayError && error.reason === 'http' && error.status === 429) return 'limited';
  return 'failed';
}

/** When the teacher may be started again (ms since epoch), or null when this call has used its starts. */
export function nextTeacherStartAt(last: { at?: Date | number | null; state?: TeacherState | null; starts?: number | null }): number | null {
  if ((last.starts ?? 0) >= TEACHER_MAX_STARTS) return null;
  if (!last.at) return 0;
  return new Date(last.at).getTime() + (last.state === 'limited' ? TEACHER_LIMITED_RETRY_MS : TEACHER_RETRY_MS);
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

export type AudioMime = 'audio/wav' | 'audio/mpeg';
export interface SpeakSentence { room: string; seq: number; audio: Buffer; mime: AudioMime; gesture?: Gesture | null; text?: string; final?: boolean }
export interface TutorSpeakBody { room: string; seq: number; audio_b64: string; audio_mime: AudioMime; gesture?: Gesture; text?: string; final?: true }

/** The contract's POST /api/speak body for one sentence (key order as in the contract). */
export function tutorSpeakBody(s: SpeakSentence): TutorSpeakBody {
  if (!ROOM.test(s.room)) throw new RangeError('room must look like av-...');
  if (!Number.isInteger(s.seq) || s.seq < 0) throw new RangeError('seq must be a whole number from 0');
  if (s.audio.length > MAX_AUDIO_BYTES) throw new RangeError('audio over 2 MB');
  if (s.mime !== 'audio/wav' && s.mime !== 'audio/mpeg') throw new RangeError('audio must be WAV or MP3');
  return {
    room: s.room,
    seq: s.seq,
    audio_b64: s.audio.toString('base64'),
    audio_mime: s.mime,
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
