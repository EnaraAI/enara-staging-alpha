// Marking bot: the background queue (owner, 19 Dec 2026: "never tell the teacher to try again"). When Mishkat is not ready (it scales
// to zero and needs 2-3 minutes to load), a paper is queued, the teacher is told once that marking is under way, and this queue marks it
// as soon as Mishkat answers and sends the result to the same chat. It tries again after 0.5, 1, 2, 5, 10, then every 15 minutes; after a
// day it stops and tells the teacher the paper got no mark. Only a real Mishkat reply ever becomes a mark.
import { markQueued } from './bot';
import { T } from './text';
import type { BotDeps, BotOutput, QueuedPaper } from './types';

export const QUEUE_RETRY_MS = [30_000, 60_000, 120_000, 300_000, 600_000, 900_000];
export const QUEUE_MAX_AGE_MS = 24 * 3600_000;
export const QUEUE_BATCH = 10;

export const nextTry = (attempts: number, now: Date) => new Date(now.getTime() + QUEUE_RETRY_MS[Math.min(attempts, QUEUE_RETRY_MS.length - 1)]);

/** One pass over the due papers. `send` delivers a chat's messages. Returns how many were marked. Never throws. */
export async function drainQueue(deps: BotDeps, send: (q: QueuedPaper, outputs: BotOutput[]) => Promise<void>): Promise<number> {
  let done = 0;
  let due: QueuedPaper[] = [];
  try { due = await deps.store.claimDue(deps.now(), QUEUE_BATCH); } catch { return 0; }
  for (const q of due) {
    try {
      const out = await markQueued(q, deps);
      if (out) {
        await deps.store.removeQueued(q.id);
        if (out.length) await send(q, out);
        done++;
        continue;
      }
      const now = deps.now();
      if (now.getTime() - new Date(q.createdAt).getTime() >= QUEUE_MAX_AGE_MS) {
        await deps.store.removeQueued(q.id);
        await send(q, [{ text: T.queueGaveUp(q.name || (q.studentNo !== undefined ? `الطالب رقم ${q.studentNo}` : 'الطالب')) }]);
        continue;
      }
      await deps.store.retryQueued(q.id, q.attempts + 1, nextTry(q.attempts + 1, now));
    } catch {
      await deps.store.retryQueued(q.id, q.attempts + 1, nextTry(q.attempts + 1, deps.now())).catch(() => undefined);
    }
  }
  return done;
}
