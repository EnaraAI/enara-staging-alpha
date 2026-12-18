// methodBandit (owner approved 18 Dec 2026, shadow only; docs/tutor/METHOD_BANDIT_PLAN.md, "The algorithm (formulas)").
//
// A Thompson-sampling picker for the MAIN teaching method, inside the rule guardrails. The rule tables keep deciding which
// methods are allowed and keep every hard case; where the table fell through to a soft row, the bandit draws one method from
// the allowed ones. In shadow mode (steps 1-3) its pick is only logged next to the rules' pick: the student always gets the
// rules' plan. Step 4 (a live share) is NOT approved and nothing here can reach a student.
//
// This file is pure: no database, no network, no clock except what a caller passes. The RNG is injectable so tests and the
// simulator are deterministic. The database parts are methodBanditShadow.ts (logging, report) and methodBanditReward.ts.
// Privacy: everything here works on codes and counts only, never on learner or tutor text.

import { subjectProfile, usableFor, type PlanInput } from './pedagogyPolicy';
import { levelRank, METHOD_TABLE } from './lessonPlanner';
import { STRATEGIES } from './strategyRegistry';

export const BANDIT_VERSION = 'mb-v1';

// ---------------------------------------------------------------------------
// Where the bandit may pick (plan §1).
//
// Hard rows (the bandit never runs): M1_TEACHER, M2_PREREQUISITE, M3_REVIEW_OPENING, M4_RETENTION_LAPSED, M5_SWITCH,
// M6_PERSISTENT, M7a_CONCEPTUAL, M7b_PROCEDURAL, M7c_MISREAD (pedagogyPolicy METHOD_RULES), planner2's switchMove override and a
// KT "stuck" step-back (both checked by the caller, they are not rows).
//
// planner2's inserted rows (lessonPlanner plannerRules):
//  - P1_L1_CONTRAST is left OUT: it is a misconception row (an Arabic-transfer error -> an English-Arabic contrast), placed
//    before M7a and of the same kind as M7a-c, so it is a hard case like them.
//  - P2_TASK_CASE and P3_TASK_PROBLEM are soft: placed before M10_BY_MASTERY, they are the TASK shape's version of the
//    by-mastery default (what to do with a mastered objective), not a diagnosis.
// FALLBACK is planWithTrace's id when every row's choice was skipped and the shape default (planner2) was used.
export const SOFT_RULES: readonly string[] = ['M7d_WHAT_WORKED', 'M8_NOVICE_EXPLICIT', 'M9_APPLICATION_GAP', 'M10_BY_MASTERY', 'P2_TASK_CASE', 'P3_TASK_PROBLEM', 'FALLBACK'];
const SOFT = new Set(SOFT_RULES);
export const isSoftRule = (ruleId: string | undefined): boolean => Boolean(ruleId && SOFT.has(ruleId));

// Starting values (plan: tune in the offline report).
// Tuned 18 Dec 2026 after banditSim: with ~12 arms, (4,2) vs (1,1) let the bandit disagree with the rules ~88% of the time
// with no data. A stronger rule prior and a slightly pessimistic prior for the other arms keep it close to the rules until
// evidence says otherwise.
export const PRIOR_RULE: readonly [number, number] = [8, 2];
export const PRIOR_OTHER: readonly [number, number] = [1, 2];
export const K0 = 10;
export const N0 = 10;
export const DRAWS = 1000;
export const W_NOW = 0.6;
export const W_LATER = 0.4;

// ---------------------------------------------------------------------------
// Arms (plan §1 "Arm set"): main methods (registry role 'primary') that pass the same usable() gate as planWithTrace and,
// with planner2, the lesson shape's allowedMain. Never a teacher-only method (project_based). Never prerequisite_remediation:
// it re-targets a weak prerequisite and belongs to the hard M2 row only.

const NEVER_ARMS = new Set(['prerequisite_remediation']);
export function armsFor(input: PlanInput, allowPrimary?: (id: string) => boolean): string[] {
  const { usable } = usableFor(input);
  return STRATEGIES.filter((s) => s.roles?.includes('primary'))
    .map((s) => s.id)
    .filter((id) => !NEVER_ARMS.has(id) && !METHOD_TABLE[id]?.teacherOnly && usable(id) && (!allowPrimary || allowPrimary(id)));
}

/** The arm set for one decision: armsFor plus the rules' own pick (some rows, such as M10, pick without asking usable()). */
export function armSet(arms: string[], rulePick: string): string[] {
  return arms.includes(rulePick) ? arms : [...arms, rulePick];
}

// ---------------------------------------------------------------------------
// Context (plan §2): the cluster used for pooling, and codes kept on the log for the offline report. Codes only.

export interface BanditContext {
  subject?: string;
  ageBand?: string;
  /** Course CEFR level label, when known. */
  level?: string;
  belowB1?: boolean;
  /** planner2 lesson shape (PPP, TTT, TASK, LAD); absent with planner2 off. */
  shape?: string;
  masteryStatus?: string;
  masteryEstimate?: number | null;
  misconceptionCategories?: string[];
  weakPrereq?: boolean;
  firstTurn?: boolean;
  /** Open errors to work on in this turn's brief; undefined when workOn is off. */
  openErrors?: number;
  objectiveResolution?: string;
  /** KT mastery probability for the target, only where ktMode is on. */
  ktP?: number;
}

/** Level band: low (Pre-A1 to A2, or a course known to be below B1), mid (B1-B2), high (C1-C2), unknown. */
export function levelBand(ctx: Pick<BanditContext, 'level' | 'belowB1'>): string {
  const r = levelRank(ctx.level);
  if (r !== undefined) return r <= 2 ? 'low' : r <= 4 ? 'mid' : 'high';
  return ctx.belowB1 ? 'low' : 'unknown';
}

/** c(x) = subject profile | age band | level band | lesson shape. */
export function clusterKey(ctx: BanditContext): string {
  return [subjectProfile(ctx.subject), ctx.ageBand || 'unknown', levelBand(ctx), ctx.shape || 'none'].join('|');
}

export const probBucket = (p: number | null | undefined): string =>
  typeof p !== 'number' || Number.isNaN(p) ? 'none' : p < 0.3 ? 'lt0.3' : p < 0.6 ? '0.3-0.6' : p < 0.8 ? '0.6-0.8' : 'ge0.8';
export const errorsBucket = (n: number | undefined): string => (n === undefined ? 'unknown' : n <= 0 ? '0' : n <= 2 ? '1-2' : '3+');

export interface ContextCodes {
  masteryStatus: string;
  masteryBucket: string;
  misconceptions: string[];
  weakPrereq: boolean;
  firstTurn: boolean;
  openErrors: string;
  objectiveResolution: string;
  ktBucket?: string;
}
export function contextCodes(ctx: BanditContext): ContextCodes {
  const cats = [...new Set(ctx.misconceptionCategories ?? [])].sort();
  return {
    masteryStatus: ctx.masteryStatus ?? 'not_assessed',
    masteryBucket: probBucket(ctx.masteryEstimate),
    misconceptions: cats.length ? cats : ['none'],
    weakPrereq: Boolean(ctx.weakPrereq),
    firstTurn: Boolean(ctx.firstTurn),
    openErrors: errorsBucket(ctx.openErrors),
    objectiveResolution: ctx.objectiveResolution ?? 'session',
    ...(typeof ctx.ktP === 'number' ? { ktBucket: probBucket(ctx.ktP) } : {}),
  };
}

// ---------------------------------------------------------------------------
// Posterior (plan step 3).

export interface ArmCounts { S: number; F: number }
export type CountMap = Record<string, ArmCounts | undefined>;
export interface ArmPosterior { arm: string; alpha: number; beta: number }

/** k(l,a) = k0 * n0 / (n0 + n(l,a)): the cluster's weight, shrinking as the learner's own count grows. */
export const clusterWeight = (nLearner: number, k0 = K0, n0 = N0): number => (k0 * n0) / (n0 + Math.max(0, nLearner));

export function posterior(arms: string[], rulePick: string | undefined, cluster: CountMap, learner: CountMap): ArmPosterior[] {
  return arms.map((arm) => {
    const [a0, b0] = arm === rulePick ? PRIOR_RULE : PRIOR_OTHER;
    const c = cluster[arm] ?? { S: 0, F: 0 };
    const l = learner[arm] ?? { S: 0, F: 0 };
    const m = (c.S + 1) / (c.S + c.F + 2);
    // The cluster counts only as much as it has evidence: k = min(k0*n0/(n0+n_learner), n_cluster). With no cluster data it adds
    // nothing, so it can't dilute the rules' prior.
    const k = Math.min(clusterWeight(l.S + l.F), c.S + c.F);
    return { arm, alpha: a0 + k * m + l.S, beta: b0 + k * (1 - m) + l.F };
  });
}

// ---------------------------------------------------------------------------
// Sampling: Beta(a, b) = X / (X + Y) with X ~ Gamma(a), Y ~ Gamma(b) (Marsaglia & Tsang 2000).

export type Rng = () => number;
/** A small seeded RNG (mulberry32), uniform on [0, 1). */
export function seededRng(seed: number): Rng {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let x = t;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
function normal(rng: Rng): number {
  // Box-Muller; 1 - u keeps log away from 0.
  const u = 1 - rng();
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
export function sampleGamma(shape: number, rng: Rng): number {
  if (shape < 1) return sampleGamma(shape + 1, rng) * Math.pow(1 - rng(), 1 / shape);
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x: number;
    let v: number;
    do {
      x = normal(rng);
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = 1 - rng();
    if (u < 1 - 0.0331 * x * x * x * x) return d * v;
    if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}
export function sampleBeta(alpha: number, beta: number, rng: Rng): number {
  const x = sampleGamma(alpha, rng);
  const y = sampleGamma(beta, rng);
  return x + y > 0 ? x / (x + y) : 0.5;
}

/** Plan step 4: theta(a) ~ Beta for each arm, a* = argmax; pi(a) = each arm's share of wins over `draws` further draws. */
export function pick(post: ArmPosterior[], rng: Rng, draws = DRAWS): { pick: string; probs: Record<string, number> } | null {
  if (!post.length) return null;
  if (post.length === 1) return { pick: post[0].arm, probs: { [post[0].arm]: 1 } };
  const argmax = () => {
    let best = 0;
    let bestTheta = -1;
    post.forEach((p, i) => {
      const t = sampleBeta(p.alpha, p.beta, rng);
      if (t > bestTheta) { bestTheta = t; best = i; }
    });
    return best;
  };
  const chosen = post[argmax()].arm;
  const n = Math.max(1, Math.floor(draws));
  const wins = new Array(post.length).fill(0) as number[];
  for (let i = 0; i < n; i++) wins[argmax()]++;
  const probs: Record<string, number> = {};
  post.forEach((p, i) => { probs[p.arm] = wins[i] / n; });
  return { pick: chosen, probs };
}

// ---------------------------------------------------------------------------
// Reward (plan step 5 / §3). y = 1 only for right with hint level 0 and no answer released; p_hat = predicted chance of right.
// g = y - p_hat is mapped to [0, 1] with (1 + g) / 2; r = 0.6 * now + 0.4 * later, or the part that exists alone.

export interface GradedItem { y: 0 | 1; pHat: number }
const mapG = (g: number) => (1 + Math.max(-1, Math.min(1, g))) / 2;
const clamp01 = (p: number) => (Number.isFinite(p) ? Math.max(0, Math.min(1, p)) : 0.5);
export function rewardParts(now: GradedItem[] | undefined, later: GradedItem | undefined): { now?: number; later?: number } {
  const items = (now ?? []).slice(0, 2);
  return {
    ...(items.length ? { now: mapG(items.reduce((a, it) => a + (it.y - clamp01(it.pHat)), 0) / items.length) } : {}),
    ...(later ? { later: mapG(later.y - clamp01(later.pHat)) } : {}),
  };
}
/** Combines the two mapped parts; null when neither exists. */
export function combineReward(now: number | undefined, later: number | undefined): number | null {
  if (now === undefined && later === undefined) return null;
  if (now === undefined) return later!;
  if (later === undefined) return now;
  return W_NOW * now + W_LATER * later;
}
export function reward(now: GradedItem[] | undefined, later: GradedItem | undefined): number | null {
  const p = rewardParts(now, later);
  return combineReward(p.now, p.later);
}

// ---------------------------------------------------------------------------
// One shadow decision, end to end, from plain inputs (used by the hook and the simulator).

export interface ShadowDecision {
  ruleId: string;
  rulePick: string;
  banditPick: string;
  arms: string[];
  probs: Record<string, number>;
  clusterKey: string;
  contextCodes: ContextCodes;
  banditVersion: string;
}
export function shadowDecide(p: {
  input: PlanInput;
  ruleId: string;
  rulePick: string;
  ctx: BanditContext;
  allowPrimary?: (id: string) => boolean;
  cluster: CountMap;
  learner: CountMap;
  rng?: Rng;
  draws?: number;
}): ShadowDecision | null {
  if (!isSoftRule(p.ruleId)) return null;
  const arms = armSet(armsFor(p.input, p.allowPrimary), p.rulePick);
  const out = pick(posterior(arms, p.rulePick, p.cluster, p.learner), p.rng ?? Math.random, p.draws);
  if (!out) return null;
  return { ruleId: p.ruleId, rulePick: p.rulePick, banditPick: out.pick, arms, probs: out.probs, clusterKey: clusterKey(p.ctx), contextCodes: contextCodes(p.ctx), banditVersion: BANDIT_VERSION };
}
