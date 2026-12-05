import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { Readable } from 'stream';
import { authMiddleware, requireAdmin, type AuthRequest } from '../middleware/auth.middleware';
import { asyncHandler } from '../middleware/errorHandler';
import { recordAudit } from '../services/auditTrail';
import { FactoryError, ID_RE, LANGS, MAX_PHOTO_BYTES, VOICE_RE, factoryConfig, factoryFile, factoryJson, safeFileName, sniffPhoto, type FactoryConfig } from '../services/avatarFactory';
import { logger, serializeError } from '../utils/logging';

// /api/admin/avatar-characters: the admin page "Avatar characters / شخصيات الأفاتار" (CONTRACT_AVATAR_FACTORY.md). Admins only
// (school admin and ENARA admin, the existing requireAdmin check, server side): no session 401, every other role 403. Each route
// proxies to the avatar factory with its token; without AVATAR_FACTORY_URL and AVATAR_FACTORY_TOKEN every route answers 503
// AVATAR_FACTORY_UNAVAILABLE ("factory not configured"). Upload, publish, unpublish and retry each write an audit_events row
// (who, which character, the outcome; never the photo or the typed name).
const router = Router();
router.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
router.use(authMiddleware, requireAdmin);

type Cfg = { factory: FactoryConfig };
const send = (res: Response, req: Request, status: number, code: string, message: string, extra: Record<string, unknown> = {}) =>
  res.status(status).json({ error: { code, message, requestId: req.requestId, ...extra }, message });

router.use((req: Request, res: Response, next: NextFunction) => {
  const factory = factoryConfig();
  if (!factory) {
    send(res, req, 503, 'AVATAR_FACTORY_UNAVAILABLE', 'Avatar factory not configured', { reason: 'not_configured' });
    return;
  }
  (res.locals as Cfg).factory = factory;
  next();
});

const cfgOf = (res: Response) => (res.locals as Cfg).factory;
const fail = (req: Request, res: Response, e: unknown) => {
  if (e instanceof FactoryError) return send(res, req, e.status, e.code, e.message);
  throw e;
};
const actor = (req: AuthRequest) => ({ id: req.user?.id, role: req.user?.role });

async function audit(req: AuthRequest, action: string, id: string | undefined, detail: Record<string, unknown>): Promise<void> {
  await recordAudit(`avatar_character.${action}`, actor(req), { institutionId: req.user?.institutionId, type: 'avatar_character', id }, detail);
}

const idOf = (req: Request, res: Response): string | null => {
  const id = String(req.params.id ?? '');
  if (ID_RE.test(id)) return id;
  send(res, req, 404, 'AVATAR_CHARACTER_NOT_FOUND', 'Character not found');
  return null;
};

router.get('/', asyncHandler(async (req, res) => {
  try {
    const list = await factoryJson<unknown>(cfgOf(res), 'GET', '/characters');
    res.json({ characters: Array.isArray(list) ? list : [] });
  } catch (e) {
    fail(req, res, e);
  }
}));

router.get('/voices', asyncHandler(async (req, res) => {
  try {
    const list = await factoryJson<unknown>(cfgOf(res), 'GET', '/voices');
    res.json({ voices: Array.isArray(list) ? list : [] });
  } catch (e) {
    fail(req, res, e);
  }
}));

router.get('/:id', asyncHandler(async (req, res) => {
  const id = idOf(req, res);
  if (!id) return;
  try {
    res.json(await factoryJson(cfgOf(res), 'GET', `/characters/${encodeURIComponent(id)}`));
  } catch (e) {
    fail(req, res, e);
  }
}));

// A step image or the preview video, streamed through (the factory serves only names its record lists).
router.get('/:id/files/:name', asyncHandler(async (req, res) => {
  const id = idOf(req, res);
  if (!id) return;
  const name = String(req.params.name ?? '');
  if (!safeFileName(name)) {
    send(res, req, 404, 'AVATAR_FILE_NOT_FOUND', 'File not found');
    return;
  }
  let file: Awaited<ReturnType<typeof factoryFile>>;
  try {
    file = await factoryFile(cfgOf(res), id, name);
  } catch (e) {
    fail(req, res, e);
    return;
  }
  res.setHeader('Content-Type', file.type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', 'inline');
  res.setHeader('Cache-Control', 'private, max-age=300');
  if (file.length && /^\d+$/.test(file.length)) res.setHeader('Content-Length', file.length);
  const stream = Readable.fromWeb(file.body as import('stream/web').ReadableStream<Uint8Array>);
  stream.on('error', (error) => {
    logger.warn('avatar_factory.file_stream_failed', { error: serializeError(error) });
    res.destroy(error);
  });
  stream.pipe(res);
}));

// The upload: one photo (jpg or png by its bytes, at most 15 MB), a name, a language and a voice.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_PHOTO_BYTES, files: 1, fields: 8, fieldSize: 2048 } }).single('photo');
const photoUpload = (req: Request, res: Response, next: NextFunction) =>
  upload(req, res, (err: unknown) => {
    if (!err) return next();
    const code = (err as { code?: string }).code;
    if (code === 'LIMIT_FILE_SIZE') return send(res, req, 413, 'PHOTO_TOO_LARGE', 'The photo is larger than 15 MB.');
    return send(res, req, 400, 'UPLOAD_ERROR', code === 'LIMIT_UNEXPECTED_FILE' ? 'Send one photo in the field "photo".' : 'The upload could not be read.');
  });

router.post('/', photoUpload, asyncHandler(async (req: AuthRequest, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const file = req.file;
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const lang = typeof body.lang === 'string' ? body.lang : '';
  const voiceId = typeof body.voice_id === 'string' ? body.voice_id.trim() : '';
  const bad = (code: string, message: string) => send(res, req, 400, code, message);
  if (!file) return void bad('PHOTO_REQUIRED', 'Choose a photo (jpg or png).');
  const type = sniffPhoto(file.buffer);
  if (!type) return void bad('PHOTO_TYPE', 'The photo must be a jpg or png image.');
  if (!name || name.length > 60 || /[\u0000-\u001f\u007f<>]/.test(name)) return void bad('NAME_INVALID', 'Give the character a name of 1 to 60 characters.');
  if (!(LANGS as readonly string[]).includes(lang)) return void bad('LANG_INVALID', 'Language must be ar, en or both.');
  if (!VOICE_RE.test(voiceId)) return void bad('VOICE_INVALID', 'Choose a voice.');

  const form = new FormData();
  const ext = type === 'image/png' ? 'png' : 'jpg';
  form.append('photo', new Blob([new Uint8Array(file.buffer)], { type }), `photo.${ext}`);
  form.append('name', name);
  form.append('lang', lang);
  form.append('voice_id', voiceId);
  form.append('created_by', String(req.user?.id ?? ''));
  const detail = { lang, voiceId, bytes: file.size, contentType: type };
  try {
    const out = await factoryJson<{ id?: unknown; state?: unknown }>(cfgOf(res), 'POST', '/characters', form);
    const id = typeof out?.id === 'string' ? out.id : undefined;
    await audit(req, 'upload', id, { ...detail, outcome: 'ok' });
    res.status(201).json({ id, state: typeof out?.state === 'string' ? out.state : 'queued' });
  } catch (e) {
    await audit(req, 'upload', undefined, { ...detail, outcome: 'failed', code: e instanceof FactoryError ? e.code : 'error' });
    fail(req, res, e);
  }
}));

for (const action of ['publish', 'unpublish', 'retry'] as const) {
  router.post(`/:id/${action}`, asyncHandler(async (req: AuthRequest, res) => {
    const id = idOf(req, res);
    if (!id) return;
    try {
      const out = await factoryJson<Record<string, unknown>>(cfgOf(res), 'POST', `/characters/${encodeURIComponent(id)}/${action}`);
      await audit(req, action, id, { outcome: 'ok', ...(typeof out?.cost_usd === 'number' ? { costUsd: out.cost_usd } : {}) });
      res.json(out ?? { ok: true });
    } catch (e) {
      await audit(req, action, id, { outcome: 'failed', code: e instanceof FactoryError ? e.code : 'error', status: e instanceof FactoryError ? e.status : 500 });
      fail(req, res, e);
    }
  }));
}

export default router;
