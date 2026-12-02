import { AppError } from '../middleware/errorHandler';
import { logger } from '../utils/logging';

// Saudi pack PR 18: an in-process limit on model calls in flight per model, so a burst (30 gradings at the end of a lesson, each with
// two v3b runs) queues on this instance instead of reaching the provider at once and coming back as HTTP 429. The wait is bounded:
// past AI_PROVIDER_QUEUE_MS the call is refused with AI_BUSY (503) and never reaches the provider, so a request never hangs.
//   AI_PROVIDER_CONCURRENCY  calls in flight per model per instance (default 6, 1..64)
//   AI_PROVIDER_QUEUE_MS     longest wait for a slot (default 20000, 1000..55000)
// A 429 is retried by the gateway after the provider's Retry-After (retryAfterMs), with the slot given back while it waits.

const num = (v: string | undefined, def: number, min: number, max: number) => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : def;
};
export const providerConcurrency = () => num(process.env.AI_PROVIDER_CONCURRENCY, 6, 1, 64);
export const providerQueueMs = () => num(process.env.AI_PROVIDER_QUEUE_MS, 20_000, 1_000, 55_000);

export class Semaphore {
  private active = 0;
  private waiting: { grant: () => void; timer: ReturnType<typeof setTimeout> }[] = [];
  constructor(private readonly max: () => number) {}
  get inFlight() { return this.active; }
  get queued() { return this.waiting.length; }

  /** Resolves with a release function once a slot is free; rejects after `timeoutMs` in the queue. */
  acquire(timeoutMs: number): Promise<() => void> {
    if (this.active < this.max() && !this.waiting.length) { this.active++; return Promise.resolve(this.releaser()); }
    return new Promise((resolve, reject) => {
      const entry = {
        grant: () => { clearTimeout(entry.timer); this.active++; resolve(this.releaser()); },
        timer: setTimeout(() => {
          this.waiting = this.waiting.filter((w) => w !== entry);
          reject(new AppError('The AI service is busy. Please try again in a few seconds.', 503, 'AI_BUSY'));
        }, timeoutMs),
      };
      this.waiting.push(entry);
    });
  }

  private releaser(): () => void {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.active--;
      while (this.active < this.max() && this.waiting.length) this.waiting.shift()!.grant();
    };
  }
}

const limiters = new Map<string, Semaphore>();

/** A slot for one model call to `model` on this instance. Logs a wait over a second, and a refusal. */
export async function providerSlot(model: string, feature: string): Promise<() => void> {
  let s = limiters.get(model);
  if (!s) { s = new Semaphore(providerConcurrency); limiters.set(model, s); }
  const t = Date.now();
  const queuedAhead = s.queued;
  try {
    const release = await s.acquire(providerQueueMs());
    const waitMs = Date.now() - t;
    if (waitMs > 1_000) logger.info('ai_provider_queue_wait', { model, feature, waitMs, queuedAhead });
    return release;
  } catch (error) {
    logger.warn('ai_provider_queue_full', { model, feature, waitMs: Date.now() - t, queuedAhead, limit: providerConcurrency() });
    throw error;
  }
}

export function resetProviderQueuesForTests() { limiters.clear(); }

/** The wait a 429 asks for (Retry-After in seconds or as a date; retry-after-ms), capped at 10 s; undefined when none was given. */
export function retryAfterMs(error: unknown, now = Date.now()): number | undefined {
  const h = (error as { headers?: unknown })?.headers;
  const get = (name: string): string | undefined => {
    if (!h) return undefined;
    if (typeof (h as Headers).get === 'function') return (h as Headers).get(name) ?? undefined;
    const v = (h as Record<string, unknown>)[name];
    return typeof v === 'string' ? v : undefined;
  };
  const ms = Number(get('retry-after-ms'));
  if (Number.isFinite(ms) && ms >= 0) return Math.min(ms, 10_000);
  const ra = get('retry-after');
  if (!ra) return undefined;
  const secs = Number(ra);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(secs * 1000, 10_000);
  const at = Date.parse(ra);
  return Number.isFinite(at) ? Math.min(Math.max(0, at - now), 10_000) : undefined;
}

export const statusOf = (error: unknown): number | undefined => {
  const e = error as { status?: unknown; statusCode?: unknown };
  return typeof e?.status === 'number' ? e.status : typeof e?.statusCode === 'number' ? e.statusCode : undefined;
};
