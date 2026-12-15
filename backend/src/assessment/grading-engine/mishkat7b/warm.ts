// Mishkat7B pre-warm (switch mishkat7b): the service scales to zero and a cold start takes 2-3 minutes, longer than the 10 s the grading
// call waits. When a learner opens an assessment or assignment that has written open items Mishkat7B grades, starts it, or saves a draft
// of it, POST /warm is sent so the model is usually up by the time the answers are submitted (it scales down after 5 idle minutes, so a
// learner still writing keeps it up). Fire-and-forget (never awaited by the request; kept alive past the response with waitUntil), at
// most once per WARM_EVERY_MS (1 minute) per server instance, so never more than one call a minute for any learner, and only with the
// switch on and the service configured. A submit that still finds it cold waits for it in the grading run (client.ts waitForMishkat7b).
import { waitUntil } from '@vercel/functions';
import { engineV2 } from '../../../services/engineV2';
import { logger } from '../../../utils/logging';
import { mishkat7bConfig, warmMishkat7b } from './client';
import { mishkat7bTarget } from './merge';

export const WARM_EVERY_MS = 60_000;
let lastWarmAt = 0;

/** True when a question is one Mishkat7B grades (an engine essay or short answer, written, not judged against a source). */
export function gradedByMishkat7b(q: { type?: string; engine?: { type?: string; domain?: string; source?: string; flags?: Record<string, boolean>; audio?: { transcript?: string } } | null }): boolean {
  if (q.type !== 'engine' || !q.engine) return false;
  const e = q.engine;
  const spoken = e.domain === 'language' && e.flags?.spoken === true;
  return !!mishkat7bTarget({ type: e.type as never, spoken, domain: e.domain as never, source: e.source ?? e.audio?.transcript }, { sources: engineV2('mishkat7bSource') });
}

/** Whether a warm-up could be sent now (switch on, service configured, the last one over WARM_EVERY_MS ago): callers that must read the
 *  questions first (a draft save) ask this before reading them. */
export function mishkat7bWarmDue(now = Date.now()): boolean {
  try { return engineV2('mishkat7b') && !!mishkat7bConfig() && now - lastWarmAt >= WARM_EVERY_MS; } catch { return false; }
}

/** Sends one warm-up when the questions include a Mishkat7B item and the last one from this instance was over WARM_EVERY_MS ago.
 *  Returns whether one was sent. Never throws, never waits for the service. */
export function prewarmMishkat7b(questions: unknown[] | undefined, now = Date.now()): boolean {
  try {
    if (!engineV2('mishkat7b') || !mishkat7bConfig()) return false;
    if (now - lastWarmAt < WARM_EVERY_MS) return false;
    if (!(questions ?? []).some((q) => gradedByMishkat7b(q as never))) return false;
    lastWarmAt = now;
    const p = warmMishkat7b().then((ok) => logger.info('mishkat7b_warm', { ok }));
    try { waitUntil(p); } catch { /* not on Vercel: the promise runs on its own */ }
    return true;
  } catch {
    return false;
  }
}

export function resetMishkat7bWarmForTests() { lastWarmAt = 0; }
