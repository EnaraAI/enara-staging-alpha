import { logger, serializeError } from '../utils/logging';

// The avatar character factory (Modal app `avatar-factory`, contract CONTRACT_AVATAR_FACTORY.md): an admin uploads one photo and
// the factory builds a new live-avatar character in six fixed steps. The LMS only proxies to it, server side, with the bearer
// token; the browser never sees the factory's address or token. Both come from the environment:
//   AVATAR_FACTORY_URL    the factory's base address (https; plain http only to this machine, for the E2E stand-in)
//   AVATAR_FACTORY_TOKEN  its bearer token (Sensitive, set by hand on the server; never logged)
// Without either one every route answers 503 AVATAR_FACTORY_UNAVAILABLE ("factory not configured").

export const STEP_KEYS = ['photo_check', 'start_frame', 'face_live', 'gestures', 'logo', 'preview'] as const;
export const LANGS = ['ar', 'en', 'both'] as const;
export const MAX_PHOTO_BYTES = 15 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
const UPLOAD_TIMEOUT_MS = 90_000;
const FILE_TIMEOUT_MS = 60_000;

export type FactoryConfig = { url: string; token: string };

/** The factory's address and token, or null when either is missing or the address is not allowed. Never throws. */
export function factoryConfig(env: NodeJS.ProcessEnv = process.env): FactoryConfig | null {
  const raw = (env.AVATAR_FACTORY_URL ?? '').trim().replace(/\/+$/, '');
  const token = (env.AVATAR_FACTORY_TOKEN ?? '').trim();
  if (!raw || !token) return null;
  try {
    const u = new URL(raw);
    const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
    if (u.username || u.password || u.search || u.hash) return null;
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return null;
  } catch {
    return null;
  }
  return { url: raw, token };
}

/** Character ids and file names the factory hands out: plain, short, no path parts. */
export const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
export const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
export const VOICE_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/;
export const safeFileName = (name: string): boolean => FILE_RE.test(name) && !name.includes('..');

/** What a photo really is, from its first bytes (never from its name or the browser's type). */
export function sniffPhoto(buf: Buffer): 'image/jpeg' | 'image/png' | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  return null;
}

export class FactoryError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

async function send(cfg: FactoryConfig, method: string, path: string, body: FormData | undefined, timeoutMs: number, headers: Record<string, string> = {}): Promise<Response> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    return await fetch(`${cfg.url}${path}`, { method, body, signal: ctl.signal, headers: { Authorization: `Bearer ${cfg.token}`, ...headers } });
  } catch (error) {
    logger.warn('avatar_factory.unreachable', { method, path: path.replace(/\/files\/.*/, '/files/…'), error: serializeError(error) });
    throw new FactoryError(502, 'AVATAR_FACTORY_UNREACHABLE', 'The avatar factory did not answer. Try again in a minute.');
  } finally {
    clearTimeout(timer);
  }
}

/** A factory answer that is not 2xx, as an error the route can pass on (4xx keep their status and short message). */
async function failure(res: Response, method: string, path: string): Promise<FactoryError> {
  let detail = '';
  try {
    const text = await res.text();
    try {
      const j = JSON.parse(text) as { detail?: unknown; error?: unknown; message?: unknown };
      const d = j.detail ?? j.message ?? j.error;
      detail = typeof d === 'string' ? d : '';
    } catch {
      detail = '';
    }
  } catch {
    detail = '';
  }
  logger.warn('avatar_factory.error', { method, path: path.replace(/\/files\/.*/, '/files/…'), status: res.status });
  if (res.status === 401 || res.status === 403) return new FactoryError(502, 'AVATAR_FACTORY_AUTH', 'The avatar factory refused the server’s token.');
  if (res.status === 404) return new FactoryError(404, 'AVATAR_CHARACTER_NOT_FOUND', 'Character not found');
  if (res.status >= 400 && res.status < 500) return new FactoryError(res.status, 'AVATAR_FACTORY_REFUSED', detail.slice(0, 300) || 'The avatar factory refused the request.');
  return new FactoryError(502, 'AVATAR_FACTORY_ERROR', 'The avatar factory had a problem. Try again in a minute.');
}

export async function factoryJson<T = unknown>(cfg: FactoryConfig, method: 'GET' | 'POST', path: string, body?: FormData): Promise<T> {
  const res = await send(cfg, method, path, body, body ? UPLOAD_TIMEOUT_MS : TIMEOUT_MS, { Accept: 'application/json' });
  if (!res.ok) throw await failure(res, method, path);
  try {
    return (await res.json()) as T;
  } catch {
    throw new FactoryError(502, 'AVATAR_FACTORY_ERROR', 'The avatar factory sent an answer that could not be read.');
  }
}

const FILE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'video/mp4'];

/** A step image or the preview video, streamed. Only image and mp4 types pass. */
export async function factoryFile(cfg: FactoryConfig, id: string, name: string): Promise<{ type: string; length: string | null; body: ReadableStream<Uint8Array> }> {
  const path = `/characters/${encodeURIComponent(id)}/files/${encodeURIComponent(name)}`;
  const res = await send(cfg, 'GET', path, undefined, FILE_TIMEOUT_MS);
  if (!res.ok) throw await failure(res, 'GET', path);
  const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  const fallback = name.endsWith('.mp4') ? 'video/mp4' : name.endsWith('.png') ? 'image/png' : /\.jpe?g$/.test(name) ? 'image/jpeg' : '';
  const finalType = FILE_TYPES.includes(type) ? type : type === 'application/octet-stream' || !type ? fallback : '';
  if (!finalType || !res.body) {
    await res.body?.cancel().catch(() => undefined);
    throw new FactoryError(502, 'AVATAR_FACTORY_ERROR', 'The avatar factory sent a file of an unexpected type.');
  }
  return { type: finalType, length: res.headers.get('content-length'), body: res.body };
}
