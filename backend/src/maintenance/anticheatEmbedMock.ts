import { createHash } from 'crypto';
import { Router, type Request, type Response } from 'express';
import { mockAiOn } from '../saudi/nafs/nafsModel';
import { EMBED_DIM, EMBED_MODEL } from '../examIntegrity/mishkat/embedClient';
import { words } from '../examIntegrity/mishkat/text';

// E2E only: a deterministic stand-in for the anti-cheating embedding service (deploy/modal/anticheat-embed/app.py), at
// /__e2e/anticheat-embed. It exists only with LMS_E2E_MOCK_AI=true AND a local test database (*.local), like the other stand-ins, so
// it can never run on lms-test (embedClient.ts also accepts this address only then). Same contract as the real service: Bearer
// ANTICHEAT_EMBED_TOKEN, POST /embed {texts} -> {model, dim, count, vectors: base64 little-endian float32}. Instead of the encoder it
// hashes each text's word pairs into 384 numbers (L2-normalised): two answers that share most of their wording come out close, and
// answers written separately do not, so the detector's real thresholds decide (scenario 81). Nothing leaves the stack.
const router = Router();
router.use((req: Request, res: Response, next) => {
  if (!mockAiOn()) { res.status(404).end(); return; }
  const token = (process.env.ANTICHEAT_EMBED_TOKEN ?? '').trim();
  if (req.path !== '/health' && (!token || req.headers.authorization !== `Bearer ${token}`)) { res.status(401).json({ error: 'unauthorized' }); return; }
  next();
});

/** The stand-in's vector for one text (exported for the unit test). */
export function standInVector(text: string): Float32Array {
  const v = new Float32Array(EMBED_DIM);
  const toks = words(text);
  const feats = toks.length > 1 ? toks.slice(1).map((t, i) => `${toks[i]} ${t}`) : toks;
  for (const f of feats) {
    const h = createHash('sha256').update(f).digest();
    v[h.readUInt16LE(0) % EMBED_DIM] += h[2] & 1 ? 1 : -1;
    v[h.readUInt16LE(3) % EMBED_DIM] += h[5] & 1 ? 0.5 : -0.5;
  }
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= n;
  return v;
}

router.get('/health', (_req, res) => { res.json({ ok: true, model: EMBED_MODEL, standIn: true }); });
router.post('/embed', (req: Request, res: Response) => {
  const texts = (req.body ?? {}).texts;
  if (!Array.isArray(texts) || !texts.length || texts.length > 128 || texts.some((t) => typeof t !== 'string')) { res.status(400).json({ error: 'texts: 1-128 strings' }); return; }
  const buf = Buffer.alloc(texts.length * EMBED_DIM * 4);
  texts.forEach((t: string, i: number) => standInVector(t).forEach((x, j) => buf.writeFloatLE(x, (i * EMBED_DIM + j) * 4)));
  res.json({ model: EMBED_MODEL, dim: EMBED_DIM, count: texts.length, vectors: buf.toString('base64') });
});

export default router;
