// Display name of an answer's topic. Answers on the NAFS-style practice items carry the outcome code as their topic (e.g.
// "9-4-4-2-1"); people see the outcome's sub-branch name from the 2026 outcomes document instead (SA demo, 14 Dec 2026).
// Any other topic is returned unchanged. Display only: stored answers and scores are not touched.
import { findOutcome } from '../saudi/nafs/framework';

const OUTCOME_CODE = /^\d{1,2}(?:-\d{1,2}){4}$/;
const cache = new Map<string, string>();

export function topicLabel<T extends string | null | undefined>(topic: T): T | string {
  if (typeof topic !== 'string') return topic;
  const code = topic.trim();
  if (!OUTCOME_CODE.test(code)) return topic;
  const hit = cache.get(code);
  if (hit) return hit;
  const o = findOutcome(code);
  const name = (o && (o.subBranch.name || o.branch.name)) || topic;
  cache.set(code, name);
  return name;
}
