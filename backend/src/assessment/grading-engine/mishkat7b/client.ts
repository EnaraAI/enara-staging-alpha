// Mishkat7B client (switch mishkat7b; docs/tutor/MISHKAT_ALLAM_SERVING.md on claude/tutor-mishkat-7b): the ALLaM-7B criterion grader
// on its own Modal service, scale-to-zero. Contract:
//   POST <MISHKAT7B_ENDPOINT>/grade   Authorization: Bearer <MISHKAT7B_TOKEN>
//     request  {lang, type: essay|short_answer, subject, grade_level, question, model_answer?, source?: {kind: passage|transcript, text}, rubric: [{id, title, levels: [{points, descriptor}]}], answer}
//     response {version, criteria: [{id, level, reason, confidence}], latency_ms}     (level: the points of the chosen level)
//   GET  <MISHKAT7B_ENDPOINT>/health
//   POST <MISHKAT7B_ENDPOINT>/warm    (starts a container; the reply is not needed)
// Both settings are secrets set on Vercel for lms-test only; when either is missing the client says "unavailable". It never throws: a
// timeout (10 s per grading call; a cold start, 2-3 minutes, is waited for once per attempt BEFORE grading by waitForMishkat7b), an HTTP error, a network error or a reply that does not match
// the contract are all "unavailable", and the answer keeps v3b's grade. No retries on the grading path. Nothing is logged here (the
// caller logs reasons and counts; never the answer, the question or the token).
import { derivedKey } from '../../../services/modalWorkspace';

export type Mishkat7bType = 'essay' | 'short_answer';
export interface Mishkat7bLevel { points: number; descriptor: string }
export interface Mishkat7bCriterion { id: string; title: string; levels: Mishkat7bLevel[] }
export interface Mishkat7bRequest {
  lang: string;
  type: Mishkat7bType;
  subject: string;
  grade_level: string | number;
  question: string;
  model_answer?: string;
  // Source-grounded items (switch mishkat7bSource): the humanities passage or the listening transcript the answer is judged against.
  source?: { kind: 'passage' | 'transcript'; text: string };
  rubric: Mishkat7bCriterion[];
  answer: string;
}
// level: the chosen level's points, or null when the model's output for that criterion could not be read (no mark: v3b's stays).
export interface Mishkat7bScore { id: string; level: number | null; reason: string; confidence: number }
export type Mishkat7bUnavailable = 'not_configured' | 'timeout' | 'http_error' | 'network_error' | 'bad_response';
export type Mishkat7bResult =
  | { status: 'ok'; version: string; criteria: Mishkat7bScore[]; serverMs?: number }
  | { status: 'unavailable'; reason: Mishkat7bUnavailable };

export const MISHKAT7B_TIMEOUT_MS = 10_000;
export const WARM_TIMEOUT_MS = 5_000;
const MAX_TEXT = 20_000;

/** The service's base address (MISHKAT7B_ENDPOINT, with any trailing slash or /grade removed), or null when it or the token is missing. */
export function mishkat7bConfig(env: NodeJS.ProcessEnv = process.env): { base: string; token: string } | null {
  const raw = (env.MISHKAT7B_ENDPOINT ?? '').trim();
  // 8 Dec 2026 (Modal move): the key derived from MAINTENANCE_CI_TOKEN ("mishkat7b/v1"; the service's Modal secret holds the same value),
  // else MISHKAT7B_TOKEN as before
  const token = derivedKey('mishkat7b/v1', env) || (env.MISHKAT7B_TOKEN ?? '').trim();
  if (!raw || !token || !/^https?:\/\//.test(raw)) return null;
  return { base: raw.replace(/\/+$/, '').replace(/\/grade$/, ''), token };
}

/** Checks a reply against the contract; null when it does not match. Exported for tests. */
export function parseMishkat7bReply(body: unknown): { version: string; criteria: Mishkat7bScore[]; serverMs?: number } | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (typeof b.version !== 'string' || !b.version.trim() || b.version.length > 80) return null;
  if (!Array.isArray(b.criteria)) return null;
  const criteria: Mishkat7bScore[] = [];
  for (const c of b.criteria) {
    if (!c || typeof c !== 'object') return null;
    const x = c as Record<string, unknown>;
    if (typeof x.id !== 'string' || !x.id) return null;
    if (x.level !== null && (typeof x.level !== 'number' || !Number.isFinite(x.level))) return null;
    if (typeof x.confidence !== 'number' || !Number.isFinite(x.confidence) || x.confidence < 0 || x.confidence > 1) return null;
    criteria.push({ id: x.id, level: x.level as number | null, reason: typeof x.reason === 'string' ? x.reason.slice(0, 500) : '', confidence: x.confidence });
  }
  const serverMs = typeof b.latency_ms === 'number' && Number.isFinite(b.latency_ms) ? Math.round(b.latency_ms) : undefined;
  return { version: b.version.trim(), criteria, ...(serverMs !== undefined ? { serverMs } : {}) };
}

/** One grading call. Never throws; "unavailable" with a reason on any problem. */
export async function gradeWithMishkat7b(req: Mishkat7bRequest, opts: { fetchImpl?: typeof fetch; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}): Promise<Mishkat7bResult> {
  const cfg = mishkat7bConfig(opts.env);
  if (!cfg) return { status: 'unavailable', reason: 'not_configured' };
  const doFetch = opts.fetchImpl ?? fetch;
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, opts.timeoutMs ?? MISHKAT7B_TIMEOUT_MS);
  try {
    const res = await doFetch(`${cfg.base}/grade`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...req, question: req.question.slice(0, MAX_TEXT), answer: req.answer.slice(0, MAX_TEXT), ...(req.model_answer ? { model_answer: req.model_answer.slice(0, MAX_TEXT) } : {}), ...(req.source ? { source: { kind: req.source.kind, text: req.source.text.slice(0, MAX_TEXT) } } : {}) }),
      signal: ctrl.signal,
    });
    if (!res.ok) return { status: 'unavailable', reason: 'http_error' };
    let body: unknown;
    try { body = await res.json(); } catch { return { status: 'unavailable', reason: timedOut ? 'timeout' : 'bad_response' }; }
    const parsed = parseMishkat7bReply(body);
    return parsed ? { status: 'ok', ...parsed } : { status: 'unavailable', reason: 'bad_response' };
  } catch {
    return { status: 'unavailable', reason: timedOut ? 'timeout' : 'network_error' };
  } finally {
    clearTimeout(timer);
  }
}

/** POST /warm, waiting at most WARM_TIMEOUT_MS; true when the service answered 2xx. Never throws. */
export async function warmMishkat7b(opts: { fetchImpl?: typeof fetch; env?: NodeJS.ProcessEnv } = {}): Promise<boolean> {
  const cfg = mishkat7bConfig(opts.env);
  if (!cfg) return false;
  try {
    const res = await (opts.fetchImpl ?? fetch)(`${cfg.base}/warm`, { method: 'POST', headers: { Authorization: `Bearer ${cfg.token}` }, signal: AbortSignal.timeout(WARM_TIMEOUT_MS) });
    return res.ok;
  } catch {
    return false;
  }
}

// Cold start at grading time (owner, 15 Dec 2026): the service scales to zero and needs 2-3 minutes to load, so a submit that comes
// after it scaled down used to lose Mishkat (every grading call timed out at 10 s). Before an attempt's answers are graded, the grading
// run (in the background; the learner keeps seeing "being marked") waits for the service: POST /warm, which the service itself answers
// once its model is loaded (a request to a cold service is held until a container is up), repeated with a short pause until it answers
// 2xx or READY_WAIT_MS has passed. A warm service answers the first call at once. Never throws; without the settings it returns at once.
export const READY_WAIT_MS = 180_000;
// Long enough that a request is nearly always waiting at the service while it loads (pauses are short); Modal holds a web request up to 150 s.
export const READY_CALL_TIMEOUT_MS = 60_000;
export const READY_PAUSES_MS = [2_000, 5_000, 10_000, 15_000];
export interface Mishkat7bReady { ready: boolean; waitedMs: number; calls: number; configured: boolean }
export async function waitForMishkat7b(opts: { totalMs?: number; callTimeoutMs?: number; pausesMs?: number[]; fetchImpl?: typeof fetch; env?: NodeJS.ProcessEnv; sleep?: (ms: number) => Promise<void>; now?: () => number } = {}): Promise<Mishkat7bReady> {
  const cfg = mishkat7bConfig(opts.env);
  if (!cfg) return { ready: false, waitedMs: 0, calls: 0, configured: false };
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms); (t as { unref?: () => void }).unref?.(); }));
  const pauses = opts.pausesMs ?? READY_PAUSES_MS;
  const callTimeout = opts.callTimeoutMs ?? READY_CALL_TIMEOUT_MS;
  const start = now();
  const deadline = start + (opts.totalMs ?? READY_WAIT_MS);
  let calls = 0;
  for (;;) {
    const left = deadline - now();
    if (left <= 0) break;
    calls++;
    try {
      const res = await (opts.fetchImpl ?? fetch)(`${cfg.base}/warm`, { method: 'POST', headers: { Authorization: `Bearer ${cfg.token}` }, signal: AbortSignal.timeout(Math.max(1, Math.min(callTimeout, left))) });
      if (res.ok) return { ready: true, waitedMs: now() - start, calls, configured: true };
    } catch { /* not up yet */ }
    const pause = Math.min(pauses[Math.min(calls - 1, pauses.length - 1)] ?? 0, deadline - now());
    if (pause <= 0) break;
    await sleep(pause);
  }
  return { ready: false, waitedMs: now() - start, calls, configured: true };
}
