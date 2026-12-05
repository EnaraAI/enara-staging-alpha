import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { mockAiOn } from '../saudi/nafs/nafsModel';
import { STEP_KEYS } from '../services/avatarFactory';

// E2E only: a deterministic stand-in for the avatar character factory (Modal app avatar-factory, CONTRACT_AVATAR_FACTORY.md),
// at /__e2e/avatar-factory. Like the Mishkat7B stand-in it exists only with LMS_E2E_MOCK_AI=true AND a local test database
// (*.local), so it can never run on lms-test. Same endpoints and shapes as the contract, bearer token AVATAR_FACTORY_TOKEN, all in
// memory. A build moves one step every STEP_MS (time based, so the page's polling sees each step). Every step image is the uploaded
// photo; the preview is a 1-second teal clip. A name containing FAIL_MARK fails at `gestures` until it is retried once. When every
// step is ok the character publishes itself (as the real factory does); unpublish then sticks.
export const FAIL_MARK = '[fail]';
export const STEP_MS = 1500;

const LABELS: Record<string, [string, string]> = {
  photo_check: ['Photo check', 'فحص الصورة'],
  start_frame: ['Start frame', 'صورة البداية'],
  face_live: ['Live face', 'الوجه للبث المباشر'],
  gestures: ['Gesture library', 'مكتبة الحركات'],
  logo: ['Logo and name', 'الشعار والاسم'],
  preview: ['Preview video', 'فيديو التجربة'],
};
const VOICES = [
  { voice_id: 'e2e-man-ar', label_ar: 'رجل (عربي)', label_en: 'Man (Arabic)', gender: 'male', age: 'adult', langs: ['ar'] },
  { voice_id: 'e2e-woman-ar', label_ar: 'امرأة (عربي)', label_en: 'Woman (Arabic)', gender: 'female', age: 'adult', langs: ['ar'] },
  { voice_id: 'e2e-man-en', label_ar: 'رجل (إنجليزي)', label_en: 'Man (English)', gender: 'male', age: 'adult', langs: ['en'] },
  { voice_id: 'e2e-girl-both', label_ar: 'بنت (عربي وإنجليزي)', label_en: 'Girl (Arabic and English)', gender: 'female', age: 'child', langs: ['ar', 'en'] },
];
const PREVIEW_MP4 = Buffer.from('AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAN5bW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAA+gAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAqN0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAA+gAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAEAAAABAAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAPoAAAQAAABAAAAAAIbbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAoAAAAKABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABxm1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAYZzdGJsAAAAwnN0c2QAAAAAAAAAAQAAALJhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAEAAQABIAAAASAAAAAAAAAABFUxhdmM2MC4zMS4xMDIgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAAOGF2Y0MBZAAK/+EAGmdkAAqscgREJsBEAAADAAQAAAMAKDxIlhGAAQAHaOhDgTSyLP34+AAAAAAQcGFzcAAAAAEAAAABAAAAFGJ0cnQAAAAAAAAYSAAAGEgAAAAYc3R0cwAAAAAAAAABAAAABQAACAAAAAAUc3RzcwAAAAAAAAABAAAAAQAAADhjdHRzAAAAAAAAAAUAAAABAAAQAAAAAAEAACgAAAAAAQAAEAAAAAABAAAAAAAAAAEAAAgAAAAAHHN0c2MAAAAAAAAAAQAAAAEAAAAFAAAAAQAAAChzdHN6AAAAAAAAAAAAAAAFAAAC1QAAAA0AAAANAAAADQAAAA0AAAAUc3RjbwAAAAAAAAABAAADqQAAAGJ1ZHRhAAAAWm1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALWlsc3QAAAAlqXRvbwAAAB1kYXRhAAAAAQAAAABMYXZmNjAuMTYuMTAwAAAACGZyZWUAAAMRbWRhdAAAAq8GBf//q9xF6b3m2Ui3lizYINkj7u94MjY0IC0gY29yZSAxNjQgcjMxMDggMzFlMTlmOSAtIEguMjY0L01QRUctNCBBVkMgY29kZWMgLSBDb3B5bGVmdCAyMDAzLTIwMjMgLSBodHRwOi8vd3d3LnZpZGVvbGFuLm9yZy94MjY0Lmh0bWwgLSBvcHRpb25zOiBjYWJhYz0xIHJlZj0xNiBkZWJsb2NrPTE6MDowIGFuYWx5c2U9MHgzOjB4MTMzIG1lPXVtaCBzdWJtZT0xMCBwc3k9MSBwc3lfcmQ9MS4wMDowLjAwIG1peGVkX3JlZj0xIG1lX3JhbmdlPTI0IGNocm9tYV9tZT0xIHRyZWxsaXM9MiA4eDhkY3Q9MSBjcW09MCBkZWFkem9uZT0yMSwxMSBmYXN0X3Bza2lwPTEgY2hyb21hX3FwX29mZnNldD0tMiB0aHJlYWRzPTIgbG9va2FoZWFkX3RocmVhZHM9MSBzbGljZWRfdGhyZWFkcz0wIG5yPTAgZGVjaW1hdGU9MSBpbnRlcmxhY2VkPTAgYmx1cmF5X2NvbXBhdD0wIGNvbnN0cmFpbmVkX2ludHJhPTAgYmZyYW1lcz04IGJfcHlyYW1pZD0yIGJfYWRhcHQ9MiBiX2JpYXM9MCBkaXJlY3Q9MyB3ZWlnaHRiPTEgb3Blbl9nb3A9MCB3ZWlnaHRwPTIga2V5aW50PTI1MCBrZXlpbnRfbWluPTUgc2NlbmVjdXQ9NDAgaW50cmFfcmVmcmVzaD0wIHJjX2xvb2thaGVhZD02MCByYz1jcmYgbWJ0cmVlPTEgY3JmPTQ1LjAgcWNvbXA9MC42MCBxcG1pbj0wIHFwbWF4PTY5IHFwc3RlcD00IGlwX3JhdGlvPTEuNDAgYXE9MToxLjAwAIAAAAAeZYiBAAJf/UfACcfw+pR6hl9G0ykVpXAZf94AKVO5AAAACUGaCI2If/8ICAAAAAlBnhBHEEP/T0EAAAAJAZ4YJoh//1JAAAAACQGeGG1If/9SQQ==', 'base64');

type Rec = { id: string; name: string; lang: string; voice_id: string; created_by: string; created_at: string; photo: Buffer; photoType: string; t0: number; failAt: number | null; published: boolean; autoPublished: boolean };
const store = new Map<string, Rec>();
let seq = 0;

function view(r: Rec, now = Date.now()) {
  const done = Math.max(0, Math.floor((now - r.t0) / STEP_MS));
  const ext = r.photoType === 'image/png' ? 'png' : 'jpg';
  const steps = STEP_KEYS.map((key, i) => {
    const failed = r.failAt === i && done > i;
    const state = r.failAt !== null && i > r.failAt ? 'pending' : failed ? 'failed' : done > i ? 'ok' : done === i ? 'running' : 'pending';
    const at = (k: number) => new Date(r.t0 + k * STEP_MS).toISOString();
    return {
      key, label_en: LABELS[key][0], label_ar: LABELS[key][1], state,
      message_en: failed ? 'Hand check failed on 2 of 8 gestures (E2E stand-in)' : '',
      message_ar: failed ? 'فشل فحص اليد في حركتين من 8 (بديل الاختبار)' : '',
      ...(key !== 'preview' && (state === 'ok' || failed) ? { image: `${key}.${ext}` } : {}),
      started_at: state === 'pending' ? null : at(i), ended_at: state === 'ok' || failed ? at(i + 1) : null,
    };
  });
  const allOk = steps.every((s) => s.state === 'ok');
  if (allOk && !r.autoPublished) { r.autoPublished = true; r.published = true; }
  const state = allOk ? 'ready' : steps.some((s) => s.state === 'failed') ? 'failed' : done === 0 ? 'queued' : 'running';
  const cost = Math.round(steps.filter((s) => s.state !== 'pending').length * 0.4 * 100) / 100;
  return { id: r.id, name: r.name, lang: r.lang, voice_id: r.voice_id, state, published: r.published, created_at: r.created_at, cost_usd: cost, steps, ...(allOk ? { preview: 'preview.mp4' } : {}) };
}
const summary = (r: Rec) => { const { steps: _s, preview: _p, ...rest } = view(r); return rest; };

const router = Router();
router.use((req: Request, res: Response, next) => {
  if (!mockAiOn()) { res.status(404).end(); return; }
  const token = (process.env.AVATAR_FACTORY_TOKEN ?? '').trim();
  if (!token || req.headers.authorization !== `Bearer ${token}`) { res.status(401).json({ detail: 'unauthorized' }); return; }
  next();
});
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024, files: 1 } }).single('photo');
router.get('/voices', (_req, res) => { res.json(VOICES); });
router.get('/characters', (_req, res) => { res.json([...store.values()].reverse().map(summary)); });
router.post('/characters', upload, (req: Request, res: Response) => {
  const b = (req.body ?? {}) as Record<string, string>;
  if (!req.file || !b.name || !['ar', 'en', 'both'].includes(b.lang) || !VOICES.some((v) => v.voice_id === b.voice_id) || !b.created_by) { res.status(422).json({ detail: 'photo, name, lang, voice_id and created_by are required' }); return; }
  const id = `e2e${Date.now().toString(36)}${(++seq).toString(36)}`;
  store.set(id, { id, name: b.name, lang: b.lang, voice_id: b.voice_id, created_by: b.created_by, created_at: new Date().toISOString(), photo: req.file.buffer, photoType: req.file.mimetype, t0: Date.now() + STEP_MS, failAt: b.name.includes(FAIL_MARK) ? STEP_KEYS.indexOf('gestures') : null, published: false, autoPublished: false });
  res.json({ id, state: 'queued' });
});
const rec = (req: Request, res: Response): Rec | null => { const r = store.get(String(req.params.id)); if (!r) res.status(404).json({ detail: 'not found' }); return r ?? null; };
router.get('/characters/:id', (req, res) => { const r = rec(req, res); if (r) res.json(view(r)); });
router.get('/characters/:id/files/:name', (req, res) => {
  const r = rec(req, res);
  if (!r) return;
  const v = view(r);
  const name = String(req.params.name);
  if (name === v.preview) { res.type('video/mp4').send(PREVIEW_MP4); return; }
  if (!v.steps.some((s) => (s as { image?: string }).image === name)) { res.status(404).json({ detail: 'not found' }); return; }
  res.type(r.photoType).send(r.photo);
});
router.post('/characters/:id/publish', (req, res) => {
  const r = rec(req, res);
  if (!r) return;
  if (view(r).state !== 'ready') { res.status(409).json({ detail: 'Not every step is ok yet.' }); return; }
  r.published = true;
  res.json(summary(r));
});
router.post('/characters/:id/unpublish', (req, res) => { const r = rec(req, res); if (r) { view(r); r.published = false; res.json(summary(r)); } });
router.post('/characters/:id/retry', (req, res) => {
  const r = rec(req, res);
  if (!r) return;
  if (r.failAt === null) { res.status(409).json({ detail: 'Nothing failed.' }); return; }
  const from = r.failAt;
  r.failAt = null;
  r.t0 = Date.now() - from * STEP_MS;
  res.json(summary(r));
});

export default router;
