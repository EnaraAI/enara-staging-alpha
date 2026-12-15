import { Router, type Request, type Response } from 'express';
import { mockAiOn } from '../saudi/nafs/nafsModel';

// E2E only: a deterministic stand-in for the Mishkat7B service (switch mishkat7b), at /__e2e/mishkat7b. It exists only with
// LMS_E2E_MOCK_AI=true AND a local test database (*.local), like the NAFS stand-in, so it can never run on lms-test (the deploy also
// refuses any switch whose name contains MOCK). It grades only questions that carry MARK (so every other scenario keeps today's grade:
// any other question gets 503, which the client treats as unavailable). For a marked question each criterion gets its top level with
// confidence 0.9, except `mechanics`: its lowest level with confidence 0.3 (the low-confidence fallback). Bearer token required.
export const MARK = '[mishkat7b-e2e]';
export const MOCK_VERSION = 'e2e-mock';

const router = Router();
router.use((req: Request, res: Response, next) => {
  if (!mockAiOn()) { res.status(404).end(); return; }
  const token = (process.env.MISHKAT7B_TOKEN ?? '').trim();
  if (req.path !== '/health' && (!token || req.headers.authorization !== `Bearer ${token}`)) { res.status(401).json({ error: 'unauthorized' }); return; }
  next();
});
router.get('/health', (_req, res) => { res.json({ ok: true, version: MOCK_VERSION, loadSec: 0 }); });
router.post('/warm', (_req, res) => { res.json({ ok: true, version: MOCK_VERSION, loadSec: 0 }); });
router.post('/grade', (req: Request, res: Response) => {
  const b = (req.body ?? {}) as { question?: unknown; source?: { kind?: unknown; text?: unknown }; rubric?: { id: string; levels: { points: number }[] }[] };
  if (typeof b.question !== 'string' || !b.question.includes(MARK)) { res.status(503).json({ error: 'not an E2E question' }); return; }
  // A source-grounded request (switch mishkat7bSource): it must carry the source text; each reason names its kind (scenario 63 checks it).
  if (b.source !== undefined && (typeof b.source?.text !== 'string' || !b.source.text.trim() || (b.source.kind !== 'passage' && b.source.kind !== 'transcript'))) { res.status(400).json({ error: 'bad source' }); return; }
  // Like the real service, reasons are written in the language of the answer: Arabic for an Arabic request (lang ar), else English.
  const arabic = String((b as { lang?: unknown }).lang ?? '').startsWith('ar');
  const tag = b.source ? (arabic ? ` (المصدر: ${b.source.kind === 'transcript' ? 'تفريغ التسجيل' : 'النص'})` : ` (source: ${String(b.source.kind)})`) : '';
  const criteria = (Array.isArray(b.rubric) ? b.rubric : []).map((c) => {
    const pts = c.levels.map((l) => l.points).sort((x, y) => x - y);
    return c.id === 'mechanics'
      ? { id: c.id, level: pts[0], reason: `${arabic ? 'بديل الاختبار: غير متأكد' : 'E2E stand-in: unsure'}${tag}`, confidence: 0.3 }
      : { id: c.id, level: pts[pts.length - 1], reason: `${arabic ? 'تحقّق هذا المعيار في الإجابة (بديل الاختبار).' : 'E2E stand-in'}${tag}`, confidence: 0.9 };
  });
  res.json({ version: MOCK_VERSION, criteria, latency_ms: 1 });
});

export default router;
