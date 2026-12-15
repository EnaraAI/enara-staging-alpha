// The embedding service for semantic_similarity (anti-cheating track B, step 6): multilingual-e5-small on Modal, CPU, scales to zero
// (deploy/modal/anticheat-embed/app.py). The same model, revision and math as the accuracy test (research/anti-cheat/embed_core.py),
// so the thresholds measured there hold. Answer texts go to our own service only, never to a third party; nothing is stored there.
//
// Config (process env): MISHKAT_EMBED_ENDPOINT (deploy/lms-test.flags.json; only our anticheat-embed address on one of our Modal
// workspaces), and its key ANTICHEAT_EMBED_TOKEN or, when unset, the key derived from MAINTENANCE_CI_TOKEN (HMAC-SHA256 with
// "anticheat-embed/v1", the same derivation as .github/workflows/anticheat-embed.yml). No address or no key: semantic_similarity
// does not run (the daily job says so).
import { derivedKey, MODAL_WS, onDisabledWorkspace } from '../../services/modalWorkspace';
import { mockAiOn } from '../../saudi/nafs/nafsModel';

export const EMBED_LABEL = 'anticheat-embed/v1';
export const EMBED_MODEL = 'intfloat/multilingual-e5-small';
export const EMBED_DIM = 384;
/** Texts per request (the service takes at most 128); a class's answers to one test fit in a few. */
export const EMBED_BATCH = 64;
/** Characters sent per answer: the model reads 256 tokens at most, so more would only cost bandwidth. */
export const EMBED_MAX_CHARS = 4000;

const URL_OK = new RegExp(`^https://${MODAL_WS}--anticheat-embed-web(\\.[a-z0-9-]{1,30})?\\.modal\\.run$`);
/** The E2E stand-in in the same container (maintenance/anticheatEmbedMock.ts), accepted only where it exists (E2E stack). */
const STAND_IN = /^http:\/\/127\.0\.0\.1:\d{2,5}\/__e2e\/anticheat-embed$/;

export interface EmbedConfig { url: string; key: string }
export interface EmbedClient { model: string; embed(texts: string[]): Promise<Float32Array[]> }

export function embedConfig(env: NodeJS.ProcessEnv = process.env): EmbedConfig | null {
  const url = (env.MISHKAT_EMBED_ENDPOINT || '').trim().replace(/\/+$/, '');
  const standIn = STAND_IN.test(url) && env.LMS_E2E_MOCK_AI === 'true' && (() => { try { return mockAiOn(env); } catch { return false; } })();
  if (!standIn && (!URL_OK.test(url) || onDisabledWorkspace(url))) return null;
  const own = (env.ANTICHEAT_EMBED_TOKEN || '').trim();
  const key = own.length >= 32 ? own : derivedKey(EMBED_LABEL, env);
  return key ? { url, key } : null;
}

/** Little-endian float32 vectors, base64, as the service sends them. */
export function decodeVectors(b64: string, count: number, dim: number): Float32Array[] {
  const buf = Buffer.from(b64, 'base64');
  if (buf.length !== count * dim * 4) throw new Error(`embed: expected ${count}x${dim} floats, got ${buf.length / 4}`);
  const out: Float32Array[] = [];
  for (let i = 0; i < count; i++) {
    const v = new Float32Array(dim);
    for (let j = 0; j < dim; j++) v[j] = buf.readFloatLE((i * dim + j) * 4);
    out.push(v);
  }
  return out;
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ status: number; json(): Promise<unknown> }>;

/** The service client. A cold start takes about half a minute, so the first request waits up to timeoutMs; a 5xx or a timeout is
 *  tried once more. Errors never carry the key or any answer text. */
export function httpEmbedClient(cfg: EmbedConfig, opts: { fetchImpl?: FetchLike; timeoutMs?: number } = {}): EmbedClient {
  const doFetch = opts.fetchImpl ?? (fetch as unknown as FetchLike);
  const timeoutMs = opts.timeoutMs ?? 90_000;
  async function once(texts: string[]): Promise<Float32Array[]> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await doFetch(`${cfg.url}/embed`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cfg.key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ texts }),
        signal: ctl.signal,
      });
      if (r.status !== 200) throw Object.assign(new Error(`embed: HTTP ${r.status}`), { status: r.status });
      const j = (await r.json()) as { model?: string; dim?: number; count?: number; vectors?: string };
      if (j.model !== EMBED_MODEL || j.dim !== EMBED_DIM || j.count !== texts.length || typeof j.vectors !== 'string') {
        throw new Error(`embed: unexpected answer (model ${j.model}, dim ${j.dim}, count ${j.count} for ${texts.length})`);
      }
      return decodeVectors(j.vectors, texts.length, EMBED_DIM);
    } finally {
      clearTimeout(timer);
    }
  }
  const retryable = (e: unknown) => { const s = (e as { status?: number }).status; return s === undefined ? (e as Error).name === 'AbortError' || /fetch failed|ECONN|ETIMEDOUT/.test(String((e as Error).message)) : s >= 500; };
  return {
    model: EMBED_MODEL,
    async embed(texts) {
      const out: Float32Array[] = [];
      for (let i = 0; i < texts.length; i += EMBED_BATCH) {
        const part = texts.slice(i, i + EMBED_BATCH).map((t) => String(t ?? '').slice(0, EMBED_MAX_CHARS));
        try { out.push(...(await once(part))); } catch (e) { if (!retryable(e)) throw e; out.push(...(await once(part))); }
      }
      return out;
    },
  };
}
