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
//   3. learn   P_next = P' + (1 - P') T_eff, T_eff = T * min(1, mean prerequisite mastery / 0.95) (mirrors L0_eff)
//   4. status  "mastered" is lasting (sticky): set when P reaches the skill's move-on line (recognition 0.90, production 0.95 plus
//              one unaided free-response item) with unaided right answers on two different days; forgetting never clears it (it
//              only makes the skill due for review); only a failed unaided answer while mastered (a failed review) removes it.
//   Per-learner forgetting (switch): the learner's forgetting factor f (learned from review outcomes across all skills, see
//   updateForgetFactor) scales every half-life: H_eff = H * f. f < 1 is a fast forgetter. Not stored on the skill; the ledger row
//   records the f used, so a rebuild reproduces it.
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

/** What it takes to call a skill mastered (the lasting status). Config, not code paths: the simulation tunes these. */
export interface MasteryRule {
  /** P(L) at which the skill can move on. */
  line: number;
  /** A production skill also needs one unaided, fully right free-response answer. */
  needFreeResponse: boolean;
  /** Unaided right answers needed on this many different (UTC) days. */
  needDays: number;
}

export const MASTERY_RULES: Readonly<Record<'recognition' | 'production', MasteryRule>> = Object.freeze({
  recognition: Object.freeze({ line: 0.9, needFreeResponse: false, needDays: 2 }),
  production: Object.freeze({ line: 0.95, needFreeResponse: true, needDays: 2 }),
});

export function masteryRuleFor(skillType: string | null | undefined, overrides: Partial<Record<'recognition' | 'production', Partial<MasteryRule>>> = {}): MasteryRule {
  const type = skillType === 'production' ? 'production' : 'recognition';
  return { ...MASTERY_RULES[type], ...(overrides[type] ?? {}) };
}

/** Prerequisite-scaled learning: T_eff = T * min(1, weighted mean prerequisite mastery / 0.95). No prerequisites: T. */
export function tEffective(T: number, prerequisites: { p: number; strength?: number }[] = []): number {
  const used = prerequisites.filter((x) => (x.strength ?? 1) > 0);
  if (!used.length) return T;
  const wsum = used.reduce((a, x) => a + (x.strength ?? 1), 0);
  const mean = used.reduce((a, x) => a + clamp01(x.p) * (x.strength ?? 1), 0) / wsum;
  return T * Math.min(1, mean / KT_THRESHOLDS.mastered);
}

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
  /** The lasting "mastered" status (see the header). Missing on states written before it existed: false. */
  mastered?: boolean;
  masteredAt?: Date | null;
  /** Distinct UTC days (YYYY-MM-DD) with an unaided right answer since the skill was last un-mastered; the latest few. */
  unaidedCorrectDays?: string[];
  /** Unaided right answers in a row since the last wrong one (cold-start fast track). */
  rightStreak?: number;
  /** The learner's forgetting factor in force (H_eff = halfLife * hFactor); not stored on the skill. Missing: 1. */
  hFactor?: number;
}

export const FORGET_FACTOR_BOUNDS = [0.25, 4] as const;

/** A review: an unaided, confident answer on a learned skill (mastered, or once at 0.8+) at least a day after its last evidence. */
export function isReview(state: SkillState | null, ev: Pick<EngineEvidence, 'at' | 'support' | 'confidence' | 'errorCause'>): boolean {
  if (!state || !state.lastAt || ev.errorCause === 'careless') return false;
  if (clamp01(ev.support) !== 0 || ev.confidence < 0.5) return false;
  if (!(state.mastered || state.p >= KT_THRESHOLDS.ready)) return false;
  return (ev.at.getTime() - state.lastAt.getTime()) / DAY_MS >= 1;
}

/**
 * Per-learner forgetting factor, learned from review outcomes across all skills: log f moves toward explaining the outcomes.
 * predicted = the chance of a right answer from the decayed P(L) under the current f; a miss the model did not expect lowers f
 * (shorter half-lives: a fast forgetter), an unexpected recall raises it. The step shrinks as reviews accumulate.
 */
export function updateForgetFactor(f: number, predicted: number, recalled: boolean, reviews: number): number {
  const step = 0.8 / Math.sqrt(1 + reviews);
  const next = Math.exp(Math.log(f) + step * ((recalled ? 1 : 0) - clamp01(predicted)));
  return Math.min(FORGET_FACTOR_BOUNDS[1], Math.max(FORGET_FACTOR_BOUNDS[0], next));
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
  used: { L0: number; T: number; G: number; S: number; H: number; F?: number };
}

/** A fresh state before any evidence: P = L0_eff. */
export function initialState(params: KtParams, prerequisites: { p: number; strength?: number }[] = []): SkillState {
  const l0 = l0Effective(params.L0, prerequisites);
  return { p: l0, pPrevious: null, l0, halfLife: clampH(params.H), lastAt: null, evidenceCount: 0, opportunities: 0, opportunitiesSinceMastered: 0, unaidedFreeResponseOk: false, mastered: false, masteredAt: null, unaidedCorrectDays: [], rightStreak: 0 };
}

export interface ApplyOptions {
  /** Prerequisite mastery at the time of the evidence: scales T (T_eff). Omitted: T as given (a replay passes the stored T_eff). */
  tPrerequisites?: { p: number; strength?: number }[];
  /** The mastery rule for the lasting status. Omitted: the recognition rule. */
  rule?: MasteryRule;
  /** false: the old, non-lasting status (mastered = P >= line now); the simulation's switch. Default true. */
  sticky?: boolean;
}

const KEEP_DAYS = 5;

/** One evidence application: forget, evidence, learn, then the half-life rule and the lasting status. */
export function applyEvidence(prev: SkillState | null, params: KtParams, ev: EngineEvidence, prerequisites: { p: number; strength?: number }[] = [], opts: ApplyOptions = {}): ApplyResult {
  const start = prev ?? initialState(params, prerequisites);
  const dtDays = start.lastAt ? Math.max(0, (ev.at.getTime() - start.lastAt.getTime()) / DAY_MS) : 0;
  const hf = start.hFactor ?? 1;
  const pBefore = forget(start.p, start.l0, dtDays, start.halfLife * hf);
  const G = typeof params.G === 'number' ? params.G : ev.formatGuess;
  const Geff = guessEffective(G, ev.support);
  const posterior = evidenceUpdate(pBefore, { score: ev.score, confidence: ev.confidence, S: params.S, G: Geff, blame: ev.blame, errorCause: ev.errorCause });
  const T = opts.tPrerequisites ? tEffective(params.T, opts.tPrerequisites) : params.T;
  const pAfter = learn(posterior, T);

  let halfLife = start.halfLife;
  const unaided = clamp01(ev.support) === 0 && ev.confidence >= 0.5;
  if (unaided && start.lastAt && ev.errorCause !== 'careless') {
    const success = ev.score >= KT_THRESHOLDS.successScore;
    if (success && ev.at.getTime() >= dueAt(start.p, start.l0, start.halfLife * hf, start.lastAt).getTime()) halfLife = clampH(halfLife * 2);
    else if (!success) halfLife = clampH(halfLife / 2);
  }
  const rule = opts.rule ?? MASTERY_RULES.recognition;
  const success = ev.score >= KT_THRESHOLDS.successScore;
  const unaidedFreeResponseOk = start.unaidedFreeResponseOk || Boolean(ev.freeResponse && unaided && ev.score >= 1);
  let wasMastered = Boolean(start.mastered);
  let days = [...(start.unaidedCorrectDays ?? [])];
  // A failed unaided answer while mastered (a failed review) removes the status; the days start again.
  if (wasMastered && unaided && !success && ev.errorCause !== 'careless') { wasMastered = false; days = []; }
  if (unaided && success) { const d = ev.at.toISOString().slice(0, 10); if (!days.includes(d)) days = [...days, d].slice(-KEEP_DAYS); }
  const meets = pAfter >= rule.line && (!rule.needFreeResponse || unaidedFreeResponseOk) && days.length >= rule.needDays;
  const mastered = opts.sticky === false ? meets : wasMastered || meets;
  const state: SkillState = {
    p: pAfter,
    pPrevious: pBefore,
    l0: start.l0,
    halfLife,
    lastAt: ev.at,
    evidenceCount: start.evidenceCount + 1,
    opportunities: start.opportunities + 1,
    opportunitiesSinceMastered: mastered ? 0 : start.opportunitiesSinceMastered + 1,
    unaidedFreeResponseOk,
    mastered,
    masteredAt: mastered ? (wasMastered && start.masteredAt ? start.masteredAt : ev.at) : null,
    unaidedCorrectDays: days,
    hFactor: start.hFactor,
    rightStreak: unaided && success ? (start.rightStreak ?? 0) + 1 : !success && ev.errorCause !== 'careless' ? 0 : start.rightStreak ?? 0,
  };
  return { state, pBefore, pAfter, halfLifeBefore: start.halfLife, halfLifeAfter: halfLife, used: { L0: start.l0, T, G, S: params.S, H: start.halfLife, ...(hf !== 1 ? { F: hf } : {}) } };
}

/** P(L) now: the state decayed to `now`. */
export function masteryNow(state: Pick<SkillState, 'p' | 'l0' | 'halfLife' | 'lastAt' | 'hFactor'>, now: Date): number {
  if (!state.lastAt) return state.p;
  return forget(state.p, state.l0, (now.getTime() - state.lastAt.getTime()) / DAY_MS, state.halfLife * (state.hFactor ?? 1));
}

export type SkillStatus = 'mastered' | 'learning' | 'due' | 'not_started';

/**
 * The four states parents, teachers and LMSs see. Due: a learned skill (mastered, or P was at or above 0.8 after its last evidence)
 * that forgetting has taken below 0.8. Mastered: the lasting status (forgetting alone never ends it; it makes the skill due).
 * States without the lasting status (sticky off, or written before it) count as mastered at P >= 0.95 now. A skill that never
 * reached 0.8 is still learning.
 */
export function skillStatus(state: Pick<SkillState, 'p' | 'l0' | 'halfLife' | 'lastAt' | 'evidenceCount' | 'mastered' | 'hFactor'> | null, now: Date, opts: { sticky?: boolean; reviewLine?: number; displayLine?: number | null; checkupDays?: number | null } = {}): SkillStatus {
  if (!state || !state.evidenceCount || !state.lastAt) return 'not_started';
  const p = masteryNow(state, now);
  const learned = state.p >= KT_THRESHOLDS.ready || (opts.sticky !== false && Boolean(state.mastered));
  if (learned && p < (opts.reviewLine ?? KT_THRESHOLDS.ready)) return 'due';
  // Fixed check-up (switch): a mastered skill not practised for checkupDays is due for a check-up review.
  if (opts.checkupDays && opts.sticky !== false && state.mastered && (now.getTime() - state.lastAt.getTime()) / DAY_MS >= opts.checkupDays) return 'due';
  if (opts.sticky !== false && typeof state.mastered === 'boolean') {
    if (!state.mastered) return 'learning';
    // Display line (switch): "mastered" is shown only while decayed P(L) is at or above it; below, the skill shows as learning.
    return opts.displayLine && p < opts.displayLine ? 'learning' : 'mastered';
  }
  return p >= KT_THRESHOLDS.mastered ? 'mastered' : 'learning';
}

export function trendOf(state: Pick<SkillState, 'p' | 'pPrevious' | 'evidenceCount'> | null): 'up' | 'steady' | 'down' | 'new' {
  if (!state || state.evidenceCount <= 1 || state.pPrevious === null) return 'new';
  const d = state.p - state.pPrevious;
  return d > 0.02 ? 'up' : d < -0.02 ? 'down' : 'steady';
}
