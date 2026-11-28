// Knowledge tracing engine (docs/specs/knowledge-tracing.md "The model"; plan §2). PURE: no database, no clock, no subject, no LMS.
// Callers pass the skill's parameters, the evidence and the time; the same inputs always give the same numbers.
//
// One evidence application, in order:
//   1. forget  P <- L0 + (P - L0) * 2^(-dt/H)                      dt in days since the skill's last evidence
//   2. evidence P(L|right) = P(1-S) / (P(1-S) + (1-P)G_eff); P(L|wrong) = P S / (P S + (1-P)(1-G_eff)); G_eff = G + (1-G) h
//              (G_eff is capped at 1 - S, so a right answer never counts against mastery)
//              graded and uncertain evidence (Jeffrey's rule): P' = c [s P(L|right) + (1-s) P(L|wrong)] + (1-c) P
//              a wrong part shared between skills counts only the skill's share of the blame (the rest leaves P as it was);
//              a careless error is a slip: P(wrong|L) = P(wrong|not L) = S, so it does not move P (learning still applies)
//   3. learn   P_next = P' + (1 - P') T
//   H doubles after an unaided success at or after the due time and halves after an unaided failure, within 1-180 days.
import { KT_BOUNDS, type KtParams } from './params';

export const KT_THRESHOLDS = Object.freeze({
  /** A skill is mastered (move on) at this P(L). */
  mastered: 0.95,
  /** Prerequisites must reach this to start a skill; a learned skill whose decayed P(L) falls below it is due for review. */
  ready: 0.8,
  /** Opportunities without mastery before a skill counts as stuck. */
  stuckAfter: 10,
  /** Share of a session's turns that review may take. */
  reviewShare: 0.2,
  /** An answer at or above this score counts as a success for the half-life rule. */
  successScore: 0.5,
});

const DAY_MS = 86_400_000;
const clamp01 = (v: number) => (v <= 0 ? 0 : v >= 1 ? 1 : v);
const clampH = (h: number) => Math.min(KT_BOUNDS.H[1], Math.max(KT_BOUNDS.H[0], h));

export function forget(p: number, l0: number, dtDays: number, halfLife: number): number {
  if (!(dtDays > 0)) return p;
  return clamp01(l0 + (p - l0) * Math.pow(2, -dtDays / halfLife));
}

export function guessEffective(G: number, support: number): number {
  return clamp01(G + (1 - G) * clamp01(support));
}

export function posteriorRight(p: number, S: number, G: number): number {
  const num = p * (1 - S);
  const den = num + (1 - p) * G;
  return den > 0 ? num / den : p;
}

export function posteriorWrong(p: number, S: number, G: number): number {
  const num = p * S;
  const den = num + (1 - p) * (1 - G);
  return den > 0 ? num / den : p;
}

export interface EvidenceStep {
  /** Score s, 0-1. */
  score: number;
  /** Confidence c, 0-1. */
  confidence: number;
  S: number;
  /** G_eff: the guess rate after format and support. */
  G: number;
  /** This skill's share of the blame for the wrong part of the answer (1 = all of it). */
  blame?: number;
  errorCause?: 'concept' | 'language' | 'careless';
}

/** Step 2: the posterior after one graded, possibly uncertain piece of evidence. */
export function evidenceUpdate(p: number, e: EvidenceStep): number {
  const s = clamp01(e.score);
  const c = clamp01(e.confidence);
  const w = clamp01(e.blame ?? 1);
  // A guess rate above 1 - S (e.g. the answer was given, h = 1) would make a right answer count against mastery: cap it there,
  // so a right answer is at worst no information.
  const G = Math.min(e.G, 1 - e.S);
  const right = posteriorRight(p, e.S, G);
  // Careless: a slip, equally likely whether or not the skill is known, so no change. Otherwise the skill's share of the blame.
  const wrong = e.errorCause === 'careless' ? p : w * posteriorWrong(p, e.S, G) + (1 - w) * p;
  return clamp01(c * (s * right + (1 - s) * wrong) + (1 - c) * p);
}

/** Step 3. */
export function learn(p: number, T: number): number {
  return clamp01(p + (1 - p) * T);
}

/** Cold start from prerequisites: L0_eff = L0 * min(1, weighted mean prerequisite mastery / 0.95). No prerequisites: L0. */
export function l0Effective(L0: number, prerequisites: { p: number; strength?: number }[]): number {
  const used = prerequisites.filter((x) => (x.strength ?? 1) > 0);
  if (!used.length) return L0;
  const wsum = used.reduce((a, x) => a + (x.strength ?? 1), 0);
  const mean = used.reduce((a, x) => a + clamp01(x.p) * (x.strength ?? 1), 0) / wsum;
  return clamp01(L0 * Math.min(1, mean / KT_THRESHOLDS.mastered));
}

/**
 * Blame for a wrong answer on an item with several skills: the named skill takes it all; otherwise it is split in proportion to
 * 1 - P(L) of each skill (equal shares if every skill is at 1). Returns shares that sum to 1.
 */
export function blameSplit(skills: { id: string; p: number }[], namedSkillId?: string | null): Map<string, number> {
  const out = new Map<string, number>();
  if (!skills.length) return out;
  if (namedSkillId && skills.some((s) => s.id === namedSkillId)) {
    for (const s of skills) out.set(s.id, s.id === namedSkillId ? 1 : 0);
    return out;
  }
  const gaps = skills.map((s) => Math.max(0, 1 - clamp01(s.p)));
  const total = gaps.reduce((a, b) => a + b, 0);
  skills.forEach((s, i) => out.set(s.id, total > 0 ? gaps[i] / total : 1 / skills.length));
  return out;
}

/**
 * Which skill the wrong part of an answer updates (spec "Errors with a different cause"): concept and careless errors stay on the
 * subject skill; a language-of-instruction error goes to the cross-subject language skill when there is one (Phase 2 supplies it).
 */
export function routeError(errorCause: 'concept' | 'language' | 'careless', subjectSkillId: string, languageSkillId?: string | null): string {
  return errorCause === 'language' && languageSkillId ? languageSkillId : subjectSkillId;
}

/** When forgetting brings P below the review line (ready, 0.8): the time a learned skill becomes due. Already below: lastAt. */
export function dueAt(p: number, l0: number, halfLife: number, lastAt: Date): Date {
  const line = KT_THRESHOLDS.ready;
  if (p <= line || l0 >= line) return lastAt;
  const days = halfLife * Math.log2((p - l0) / (line - l0));
  return new Date(lastAt.getTime() + days * DAY_MS);
}

export interface SkillState {
  p: number;
  /** P(L) before the last evidence (trend). */
  pPrevious: number | null;
  l0: number;
  halfLife: number;
  lastAt: Date | null;
  evidenceCount: number;
  opportunities: number;
  opportunitiesSinceMastered: number;
  unaidedFreeResponseOk: boolean;
}

export interface EngineEvidence {
  at: Date;
  score: number;
  confidence: number;
  support: number;
  /** Guess rate from the item format (before support). A skill's own G, when set, takes precedence. */
  formatGuess: number;
  blame?: number;
  errorCause?: 'concept' | 'language' | 'careless';
  freeResponse?: boolean;
}

export interface ApplyResult {
  state: SkillState;
  /** P(L) after forgetting, before the evidence (what the ledger stores as p_before). */
  pBefore: number;
  pAfter: number;
  halfLifeBefore: number;
  halfLifeAfter: number;
  /** The parameters actually used (G is G_eff's base: the skill's G or the format guess). */
  used: { L0: number; T: number; G: number; S: number; H: number };
}

/** A fresh state before any evidence: P = L0_eff. */
export function initialState(params: KtParams, prerequisites: { p: number; strength?: number }[] = []): SkillState {
  const l0 = l0Effective(params.L0, prerequisites);
  return { p: l0, pPrevious: null, l0, halfLife: clampH(params.H), lastAt: null, evidenceCount: 0, opportunities: 0, opportunitiesSinceMastered: 0, unaidedFreeResponseOk: false };
}

/** One evidence application: forget, evidence, learn, then the half-life rule. */
export function applyEvidence(prev: SkillState | null, params: KtParams, ev: EngineEvidence, prerequisites: { p: number; strength?: number }[] = []): ApplyResult {
  const start = prev ?? initialState(params, prerequisites);
  const dtDays = start.lastAt ? Math.max(0, (ev.at.getTime() - start.lastAt.getTime()) / DAY_MS) : 0;
  const pBefore = forget(start.p, start.l0, dtDays, start.halfLife);
  const G = typeof params.G === 'number' ? params.G : ev.formatGuess;
  const Geff = guessEffective(G, ev.support);
  const posterior = evidenceUpdate(pBefore, { score: ev.score, confidence: ev.confidence, S: params.S, G: Geff, blame: ev.blame, errorCause: ev.errorCause });
  const pAfter = learn(posterior, params.T);

  let halfLife = start.halfLife;
  const unaided = clamp01(ev.support) === 0 && ev.confidence >= 0.5;
  if (unaided && start.lastAt && ev.errorCause !== 'careless') {
    const success = ev.score >= KT_THRESHOLDS.successScore;
    if (success && ev.at.getTime() >= dueAt(start.p, start.l0, start.halfLife, start.lastAt).getTime()) halfLife = clampH(halfLife * 2);
    else if (!success) halfLife = clampH(halfLife / 2);
  }
  const mastered = pAfter >= KT_THRESHOLDS.mastered;
  const state: SkillState = {
    p: pAfter,
    pPrevious: pBefore,
    l0: start.l0,
    halfLife,
    lastAt: ev.at,
    evidenceCount: start.evidenceCount + 1,
    opportunities: start.opportunities + 1,
    opportunitiesSinceMastered: mastered ? 0 : start.opportunitiesSinceMastered + 1,
    unaidedFreeResponseOk: start.unaidedFreeResponseOk || Boolean(ev.freeResponse && unaided && ev.score >= 1),
  };
  return { state, pBefore, pAfter, halfLifeBefore: start.halfLife, halfLifeAfter: halfLife, used: { L0: start.l0, T: params.T, G, S: params.S, H: start.halfLife } };
}

/** P(L) now: the state decayed to `now`. */
export function masteryNow(state: Pick<SkillState, 'p' | 'l0' | 'halfLife' | 'lastAt'>, now: Date): number {
  if (!state.lastAt) return state.p;
  return forget(state.p, state.l0, (now.getTime() - state.lastAt.getTime()) / DAY_MS, state.halfLife);
}

export type SkillStatus = 'mastered' | 'learning' | 'due' | 'not_started';

/**
 * The four states parents, teachers and LMSs see. Due: a learned skill (P was at or above 0.8 after its last evidence) that
 * forgetting has taken below 0.8. A skill that never reached 0.8 is still learning.
 */
export function skillStatus(state: Pick<SkillState, 'p' | 'l0' | 'halfLife' | 'lastAt' | 'evidenceCount'> | null, now: Date): SkillStatus {
  if (!state || !state.evidenceCount || !state.lastAt) return 'not_started';
  const p = masteryNow(state, now);
  if (state.p >= KT_THRESHOLDS.ready && p < KT_THRESHOLDS.ready) return 'due';
  if (p >= KT_THRESHOLDS.mastered) return 'mastered';
  return 'learning';
}

export function trendOf(state: Pick<SkillState, 'p' | 'pPrevious' | 'evidenceCount'> | null): 'up' | 'steady' | 'down' | 'new' {
  if (!state || state.evidenceCount <= 1 || state.pPrevious === null) return 'new';
  const d = state.p - state.pPrevious;
  return d > 0.02 ? 'up' : d < -0.02 ? 'down' : 'steady';
}
