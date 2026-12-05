// The Mishkat7B + v3b merge (switch mishkat7b; docs/saudi/SAUDI_PACK.md "Mishkat7B"). Pure: v3b's combined grade, Mishkat7B's reply
// and the rubric in; the final grade and a log record out.
//   - Mishkat7B's level on each rubric criterion is the final score: scoredBy 'mishkat', rule 'mishkat@<round>' (naming.ts), the reason
//     from the model, and v3b's own score kept for the teacher (modelPoints).
//   - Fallback, per criterion: confidence below LOW_CONFIDENCE (0.5), or no level for it (null: the model's output for it could not be
//     read), or a level that is not one of the rubric's:
//     v3b's score stays, reason 'mishkat_low_conf' (or 'mishkat_missing'). A criterion code rules decided (rules-first) is never touched.
//   - Mishkat7B and v3b DISAGREE_LEVELS (2) or more levels apart on a criterion: flag 'graders_disagree' (the teacher's queue).
//   - Mishkat7B unavailable (timeout on a cold start, error, not configured): v3b's grade is returned unchanged (the same object).
//   - v3b unavailable (no proposal: rate-limited, paused, not configured) and Mishkat7B answered: Mishkat7B's levels stand where it is
//     confident; the answer stays flagged with v3b's reason (no feedback was written: the teacher writes it), and a low-confidence
//     criterion scores 0 with reason 'mishkat_low_conf_no_v3b' (nothing to fall back to; the teacher sees it).
// Totals are recomputed. Feedback, explanation, strengths/improvements, error codes and v3b's other flags stay v3b's. Every grade that
// Mishkat7B scored at least one criterion of records engine 'mishkat@<round>' (e.g. mishkat@r3; naming.ts).
// The old Mishkat split (mishkat/, CAMeLBERT) does not run while this switch is on; its code stays.
import type { OpenGrade, FlagReason } from '../open';
import type { OpenItem, CriterionScore } from '../graders/domains';
import type { Mishkat7bCriterion, Mishkat7bResult, Mishkat7bType } from './client';

export const LOW_CONFIDENCE = 0.5;
export const DISAGREE_LEVELS = 2;
export const LOW_CONF_REASON = 'mishkat_low_conf';
export const LOW_CONF_NO_V3B_REASON = 'mishkat_low_conf_no_v3b';
export const MISSING_REASON = 'mishkat_missing';
// The engine id users see: `mishkat@<round>` (naming.ts; never the base model's name).
export { engineId7b } from './naming';
import { engineId7b } from './naming';

export interface Mishkat7bLog {
  status: 'used' | 'unchanged' | 'unavailable' | 'not_eligible';
  reason?: string;
  version?: string;
  used: string[];
  lowConf: string[];
  missing: string[];
  disagree: string[];
  raised: string[];
  lowered: string[];
  v3bMissing?: boolean;
}

/** Mishkat7B's request for an item, or null when it must not be asked: written essays and short answers in any domain with an open
 *  rubric; never maths steps, spoken answers or closed items. An answer judged against a source text (a listening transcript, a
 *  humanities passage) only with `sources` on (switch mishkat7bSource, off until the source-grounded model passes its bar), and then the
 *  source goes with the request: kind 'transcript' for listening, 'passage' otherwise. */
export function mishkat7bTarget(item: Pick<OpenItem, 'type' | 'spoken' | 'domain' | 'source'>, opts: { sources?: boolean } = {}): { type: Mishkat7bType; source?: { kind: 'passage' | 'transcript'; text: string } } | null {
  if (item.spoken === true) return null;
  if (item.type !== 'essay' && item.type !== 'short_answer') return null;
  const text = typeof item.source === 'string' ? item.source.trim() : '';
  const grounded = item.domain === 'listening' || !!text;
  if (!grounded) return { type: item.type };
  if (!opts.sources || !text) return null; // a listening item without its transcript is never sent
  return { type: item.type, source: { kind: item.domain === 'listening' ? 'transcript' : 'passage', text } };
}

/** The request's rubric from the question's rubric (criterion id, title, levels as points + descriptor). */
export function rubricForMishkat7b(criteria: { id: string; title?: string; levels?: { points: number; description?: string }[] }[]): Mishkat7bCriterion[] {
  return criteria
    .filter((c) => Array.isArray(c.levels) && c.levels.length >= 2)
    .map((c) => ({ id: c.id, title: c.title ?? c.id, levels: c.levels!.map((l) => ({ points: l.points, descriptor: l.description ?? '' })) }));
}

const reasonFor = (points: number, max: number) => (points >= max ? 'met' : points > 0 ? 'partly_met' : 'not_met');

export function mergeMishkat7b(
  grade: OpenGrade,
  m: Mishkat7bResult,
  // levelsByCriterion: each criterion's level id by points, from the question's own rubric (template rubrics use `p<points>`;
  // a teacher's rubric may not, and the attempt's check requires the rubric's ids).
  ctx: { maxByCriterion: Record<string, number>; levelsByCriterion: Record<string, Record<number, string>> },
): { grade: OpenGrade; log: Mishkat7bLog } {
  const log: Mishkat7bLog = { status: 'unchanged', used: [], lowConf: [], missing: [], disagree: [], raised: [], lowered: [] };
  if (grade.grader === 'code') return { grade, log: { ...log, status: 'not_eligible' } }; // decided entirely by code rules
  if (m.status !== 'ok') return { grade, log: { ...log, status: 'unavailable', reason: m.reason } };
  log.version = m.version;
  const v3bMissing = !grade.criterionScores.length; // v3b gave no proposal (flagged blank)
  if (v3bMissing) log.v3bMissing = true;
  const v3b = new Map(grade.criterionScores.map((s) => [s.criterionId, s]));
  const mm = new Map(m.criteria.map((c) => [c.id, c]));
  const scores: CriterionScore[] = [];
  const modelPoints = new Map<string, number>();
  for (const id of Object.keys(ctx.maxByCriterion)) {
    const v = v3b.get(id);
    if (v?.scoredBy === 'code') { scores.push(v); continue; } // code-decided criteria win
    const c = mm.get(id);
    const ids = ctx.levelsByCriterion[id] ?? {};
    const lowest = Object.keys(ids).map(Number).sort((x, y) => x - y)[0];
    const zero = { levelId: ids[lowest] ?? 'p0', points: lowest ?? 0 };
    const valid = !!c && c.level !== null && ids[c.level] !== undefined;
    if (v && c && valid && Math.abs(c.level! - v.points) >= DISAGREE_LEVELS) log.disagree.push(id);
    if (!c || !valid) {
      log.missing.push(id);
      scores.push(v ? { ...v, scoredBy: 'model', reason: MISSING_REASON } : { criterionId: id, ...zero, scoredBy: 'mishkat', rule: engineId7b(m.version), reason: MISSING_REASON });
      continue;
    }
    if (c.confidence < LOW_CONFIDENCE) {
      log.lowConf.push(id);
      scores.push(v ? { ...v, scoredBy: 'model', reason: LOW_CONF_REASON } : { criterionId: id, ...zero, scoredBy: 'mishkat', rule: engineId7b(m.version), reason: LOW_CONF_NO_V3B_REASON });
      continue;
    }
    if (v) {
      modelPoints.set(id, v.points);
      if (c.level! > v.points) log.raised.push(id);
      if (c.level! < v.points) log.lowered.push(id);
    }
    log.used.push(id);
    scores.push({ criterionId: id, levelId: ids[c.level!], points: c.level!, scoredBy: 'mishkat', rule: engineId7b(m.version), reason: (c.reason || 'scored by Mishkat').slice(0, 300) });
  }
  if (!log.used.length) {
    log.status = 'unchanged';
    // Nothing usable from Mishkat7B: v3b's grade as it was (with the fallback reasons when there was a v3b grade to keep).
    if (v3bMissing) return { grade, log };
  } else log.status = 'used';
  const criteria: OpenGrade['criteria'] = scores.map((s) => {
    const max = ctx.maxByCriterion[s.criterionId] ?? s.points;
    return { code: s.criterionId, points: s.points, max, reasonCode: reasonFor(s.points, max), ...(s.scoredBy ? { scoredBy: s.scoredBy } : {}), ...(s.rule ? { rule: s.rule } : {}), ...(s.reason ? { reason: s.reason } : {}), ...(modelPoints.has(s.criterionId) ? { modelPoints: modelPoints.get(s.criterionId) } : {}) };
  });
  const flags = new Set<FlagReason>(grade.flagReasons);
  if (log.disagree.length) flags.add('graders_disagree');
  const flagReasons = [...flags];
  return {
    grade: {
      ...grade,
      ...(log.used.length ? { engine: engineId7b(m.version) } : {}),
      ...(v3bMissing && log.used.length ? { grader: `mishkat:${engineId7b(m.version)}` } : {}),
      criterionScores: scores,
      criteria,
      points: scores.reduce((n, s) => n + s.points, 0),
      flagReasons,
      flagged: flagReasons.length > 0,
    },
    log,
  };
}
