// Knowledge tracing simulation (plan §5): simulated learners with a HIDDEN true state, and the oracle BKT. Pure, seeded.
//
// BKT learners: per skill a hidden 0/1 "knows it", following BKT with this learner's true parameters:
//   - start: knows it with probability L0 (by prior knowledge);
//   - an answer is right with probability 1 - S if known, else G (the item format's guess); a language-of-instruction gap raises
//     both error chances on items in the learner's weaker language (S + gap, G * (1 - gap));
//   - each practice item is a learning opportunity at T; each tutor explanation of the skill is one at T_explain = 0.3 T
//     (owner change 3: the same in every condition); T is a quarter as large while a prerequisite is not known;
//   - forgetting: over dt days the state is redrawn from L0 with probability 1 - 2^(-dt/H) (the engine's forgetting, in 0/1 form);
//   - forgetting model (switch): 'sudden' (above: the skill is lost all at once) or 'gradual' (a known skill keeps a memory
//     strength s that decays smoothly toward L0 like the engine assumes; a right answer has chance s(1-S) + (1-s)G; the skill
//     counts as known while s >= 0.5; practice refreshes s, an explanation refreshes it by 0.3 of the way);
//   - spacing effect (switch, gate 2 item 4): after a successful unaided recall of a known skill at or after its due time (when
//     the expected retention fell below 0.8), that skill's hidden half-life grows by SPACING_FACTOR. Off: H never changes.
// Non-BKT learners ("slow continuous learning"): a hidden mastery m in [0, 1]; right with G + (1 - G - S) m; practice moves m by
// r(1 - m), an explanation by 0.3 r(1 - m); forgetting decays m toward m0 by the half-life. They have no true BKT parameters.
// Whether an answer is right always comes from here (code), never from a model.
//
// Teaching moves (docs/specs/tutor-learning-science-plan.md, PR ls-1). Code tags each tutor turn with a move (never the model):
//   explain (today's turn, T_explain), recall (an unaided recall question in place of the explanation: no teaching before the item),
//   example stage full / late (last step left) / early (only the first step given), independent (no teaching before the item).
//   Two facts are measured from the sequence itself: "mixed" (the item's skill has a similar skill, a graph sibling, and the item
//   before it in the session was on that sibling) and "overload" (a turn above the load caps, for a child or EAL learner).
// --effects picks how much a move changes learning. These are SIMULATION ASSUMPTIONS taken from the direction and rough size of
// the cited papers, not findings:
//   none      no move has any extra effect (a turn without teaching still teaches nothing): checks cost and safety only.
//   research  full strength (k = 1); half: k = 0.5.
//     recall:   a right unaided recall of a known skill multiplies its half-life by 1 + 0.3 k (testing effect; Rowland 2014).
//     example:  the explanation share for a skill not yet known is 0.3 + 0.3 k (full), 0.3 + 0.15 k (late), 0.3 + 0.05 k (early)
//               (worked-example effect; Sweller & Cooper 1985). For a known skill an example adds nothing (expertise reversal).
//     mixed:    each skill with a sibling has a discrimination d (start 0.5). A mixed item, and the +7/+30-day test (which mixes
//               skills), is right only if the learner also picks the right method: chance 1 - 0.3 k (1 - d). A mixed item raises
//               d by 0.15 k (1 - d), a blocked one by 0.02 k (1 - d) (Rohrer et al. 2015; Taylor & Rohrer 2010).
//     overload: the turn's explanation share is cut by 0.5 k and the next answer's slip rises by 0.1 k (cognitive load; Sweller 1988).
// With --effects none every learner's random sequence is exactly today's (moves draw from their own seeded stream in the harness).
import { applyEvidence, forget, initialState, learn, type SkillState } from '../../services/kt/engine';

export const T_EXPLAIN_SHARE = 0.3;
export const PREREQ_GATE = 0.25;
export const SPACING_FACTOR = 1.5;
export type EffectMode = 'none' | 'half' | 'research';
export const EFFECT_STRENGTH: Record<EffectMode, number> = { none: 0, half: 0.5, research: 1 };
export type MoveKind = 'explain' | 'recall' | 'example_full' | 'example_late' | 'example_early' | 'independent';
export interface Move { kind: MoveKind; overload?: boolean }
export const MOVE_EFFECT = { recallH: 0.3, exampleFull: 0.3, exampleLate: 0.15, exampleEarly: 0.05, confusion: 0.3, mixedGain: 0.15, blockedGain: 0.02, overloadShare: 0.5, overloadSlip: 0.1, d0: 0.5 } as const;
/** Similar skills: graph siblings (they share a prerequisite). */
export function siblingsOf(skills: SimSkill[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const a of skills) out.set(a.id, skills.filter((b) => b.id !== a.id && b.prerequisites.some((p) => a.prerequisites.includes(p))).map((b) => b.id));
  return out;
}
/** The hidden learning share of a tutor turn (before overload). */
export function moveShare(kind: MoveKind, knownNow: boolean, k: number): number {
  if (kind === 'recall' || kind === 'independent') return 0;
  if (kind === 'explain' || knownNow) return T_EXPLAIN_SHARE;
  return T_EXPLAIN_SHARE + k * (kind === 'example_full' ? MOVE_EFFECT.exampleFull : kind === 'example_late' ? MOVE_EFFECT.exampleLate : MOVE_EFFECT.exampleEarly);
}
const REVIEW_LINE = 0.8;
const DAY = 86_400_000;

/** Mulberry32: small, fast, seeded. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const seedOf = (...parts: (string | number)[]) => {
  let h = 2166136261;
  for (const ch of parts.join('|')) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
};

export type LearnerKind = 'bkt' | 'continuous';
export interface SimSkill { id: string; prerequisites: string[] }
export interface LearnerProfile {
  key: string;
  kind: LearnerKind;
  ageBand: 'child' | 'teen';
  prior: 'low' | 'mid' | 'high';
  forgetting: 'fast' | 'mid' | 'slow';
  /** Extra error chance on items in the learner's weaker language (English items in bilingual subjects). */
  gap: number;
  T: number;
  S: number;
  H: number;
  L0: Record<string, number>;
}

export function makeLearner(key: string, kind: LearnerKind, skills: SimSkill[], seed: number): LearnerProfile {
  const r = rng(seed);
  const ageBand = r() < 0.3 ? 'child' : 'teen';
  const prior = (['low', 'mid', 'high'] as const)[Math.floor(r() * 3)];
  const forgetting = (['fast', 'mid', 'slow'] as const)[Math.floor(r() * 3)];
  const base = prior === 'low' ? 0.08 : prior === 'mid' ? 0.2 : 0.35;
  const L0: Record<string, number> = {};
  for (const s of skills) L0[s.id] = Math.min(0.9, Math.max(0.01, base * (0.5 + r())));
  const T = (ageBand === 'child' ? 0.05 : 0.08) + r() * 0.15;
  const S = ageBand === 'child' ? 0.05 + r() * 0.1 : 0.03 + r() * 0.07;
  const H = forgetting === 'fast' ? 3 + r() * 2 : forgetting === 'mid' ? 7 + r() * 4 : 15 + r() * 10;
  const gap = r() * 0.2;
  return { key, kind, ageBand, prior, forgetting, gap, T, S, H, L0 };
}

/** The hidden state of one learner across a subject's skills. */
export type ForgettingModel = 'sudden' | 'gradual';
export class HiddenLearner {
  known = new Map<string, boolean>();
  /** Gradual forgetting: memory strength of a known skill (1 right after learning or practice). */
  strength = new Map<string, number>();
  m = new Map<string, number>();
  /** Each skill's true half-life (the profile's H; it grows with the spacing effect when that is on). */
  h = new Map<string, number>();
  /** Teaching moves: discrimination per skill with a sibling, the previous item's skill, a pending overload slip per skill. */
  d = new Map<string, number>();
  readonly siblings: Map<string, string[]>;
  private prevItem: string | null = null;
  private pendingSlip = new Map<string, number>();
  private last = new Map<string, number>();
  private r: () => number;
  constructor(public profile: LearnerProfile, private skills: SimSkill[], seed: number, startAt: Date, public spacing = false, public forgetting: ForgettingModel = 'sudden', public effects: EffectMode = 'none') {
    this.r = rng(seed);
    this.siblings = siblingsOf(skills);
    for (const [id, sib] of this.siblings) if (sib.length) this.d.set(id, MOVE_EFFECT.d0);
    for (const s of skills) {
      this.h.set(s.id, profile.H);
      if (profile.kind === 'bkt') { this.known.set(s.id, this.r() < profile.L0[s.id]); this.strength.set(s.id, 1); }
      else this.m.set(s.id, profile.L0[s.id]);
      this.last.set(s.id, startAt.getTime());
    }
  }
  private prereqOk(id: string) {
    const s = this.skills.find((x) => x.id === id);
    return (s?.prerequisites ?? []).every((p) => (this.profile.kind === 'bkt' ? this.known.get(p) !== false : (this.m.get(p) ?? 1) >= 0.5));
  }
  /** Forgetting up to `at` for one skill. */
  age(id: string, at: Date) {
    const dt = Math.max(0, (at.getTime() - (this.last.get(id) ?? at.getTime())) / DAY);
    this.last.set(id, at.getTime());
    if (!(dt > 0)) return;
    const keep = Math.pow(2, -dt / this.H(id));
    if (this.profile.kind === 'bkt') {
      if (this.forgetting === 'gradual') { const L0 = this.profile.L0[id]; this.strength.set(id, L0 + ((this.strength.get(id) ?? 1) - L0) * keep); }
      else if (this.r() > keep) this.known.set(id, this.r() < this.profile.L0[id]);
    } else this.m.set(id, this.profile.L0[id] + ((this.m.get(id) ?? 0) - this.profile.L0[id]) * keep);
  }
  get k() { return EFFECT_STRENGTH[this.effects]; }
  /** The chance of picking the right method for a skill with a sibling, on a mixed item or test (1 with no effect or no sibling). */
  pick(id: string): number {
    const d = this.d.get(id);
    return d === undefined ? 1 : 1 - this.k * MOVE_EFFECT.confusion * (1 - d);
  }
  /** Mixed: the item's skill has a sibling and the previous item in this session was on a sibling. */
  isMixed(id: string): boolean {
    return this.prevItem !== null && (this.siblings.get(id) ?? []).includes(this.prevItem);
  }
  /** A new session: the previous item no longer counts for mixing. */
  newSession() { this.prevItem = null; }
  /** Probability of a right answer now (after aging). */
  pCorrect(id: string, guess: number, weakerLanguage: boolean) {
    const gap = weakerLanguage ? this.profile.gap : 0;
    const S = Math.min(0.9, this.profile.S + gap + (this.pendingSlip.get(id) ?? 0));
    const G = guess * (1 - gap);
    if (this.profile.kind === 'bkt') {
      if (!this.known.get(id)) return G;
      if (this.forgetting === 'gradual') { const st = this.strength.get(id) ?? 1; return st * (1 - S) + (1 - st) * G; }
      return 1 - S;
    }
    const m = this.m.get(id) ?? 0;
    return G + (1 - G - S) * m;
  }
  H(id: string) { return this.h.get(id) ?? this.profile.H; }
  /** Due: the expected retention since the last opportunity fell below 0.8 (from a known state). */
  private dueSince(id: string, at: Date) {
    const L0 = this.profile.L0[id];
    if (L0 >= REVIEW_LINE) return false;
    const dt = Math.max(0, (at.getTime() - (this.last.get(id) ?? at.getTime())) / DAY);
    const from = this.forgetting === 'gradual' && this.profile.kind === 'bkt' ? this.strength.get(id) ?? 1 : 1;
    return L0 + (from - L0) * Math.pow(2, -dt / this.H(id)) < REVIEW_LINE;
  }
  answer(id: string, at: Date, guess: number, weakerLanguage: boolean): boolean {
    const due = this.dueSince(id, at); // measured before aging resets the clock
    this.age(id, at);
    const mixed = this.isMixed(id);
    let pc = this.pCorrect(id, guess, weakerLanguage);
    if (mixed && this.k > 0) pc = guess + (pc - guess) * this.pick(id); // a wrong method choice leaves only the guess
    this.pendingSlip.delete(id);
    const right = this.r() < pc;
    // The spacing effect: a successful unaided recall of a known skill at or after its due time lengthens its half-life.
    if (this.spacing && right && due && this.state(id) === 1) this.h.set(id, Math.min(180, this.H(id) * SPACING_FACTOR));
    // Teaching moves: discrimination grows (more on a mixed item); a right recall move strengthens memory (testing effect).
    const d = this.d.get(id);
    if (d !== undefined && this.k > 0) this.d.set(id, d + this.k * (mixed ? MOVE_EFFECT.mixedGain : MOVE_EFFECT.blockedGain) * (1 - d));
    if (this.recallPending === id && right && this.k > 0 && this.state(id) === 1) this.h.set(id, Math.min(180, this.H(id) * (1 + this.k * MOVE_EFFECT.recallH)));
    this.recallPending = null;
    this.prevItem = id;
    return right;
  }
  private recallPending: string | null = null;
  /**
   * The tutor's turn on a skill, tagged by code. Returns the hidden learning share it gave (for the oracle). With no move given, or
   * 'explain' without overload, this is exactly today's T_explain opportunity.
   */
  tutorTurn(id: string, at: Date, move: Move = { kind: 'explain' }): number {
    const k = this.k;
    let share = moveShare(move.kind, this.state(id) === 1, k);
    if (move.overload && k > 0) { share *= 1 - k * MOVE_EFFECT.overloadShare; this.pendingSlip.set(id, k * MOVE_EFFECT.overloadSlip); }
    this.recallPending = move.kind === 'recall' ? id : null;
    if (share > 0) this.opportunity(id, at, share);
    return share;
  }
  /** A learning opportunity: share 1 for a practice item, T_EXPLAIN_SHARE for a tutor explanation. */
  opportunity(id: string, at: Date, share: number) {
    this.age(id, at);
    const T = this.profile.T * share * (this.prereqOk(id) ? 1 : PREREQ_GATE);
    if (this.profile.kind === 'bkt') {
      if (!this.known.get(id)) { if (this.r() < T) { this.known.set(id, true); this.strength.set(id, 1); } }
      else if (this.forgetting === 'gradual') { const st = this.strength.get(id) ?? 1; this.strength.set(id, st + (1 - st) * Math.min(1, share)); }
    } else { const m = this.m.get(id) ?? 0; this.m.set(id, m + T * (1 - m)); }
  }
  /** The hidden state as 0/1 (continuous learners: m >= 0.5). */
  state(id: string): 0 | 1 {
    if (this.profile.kind === 'bkt') return this.knows(id) ? 1 : 0;
    return (this.m.get(id) ?? 0) >= 0.5 ? 1 : 0;
  }
  private knows(id: string): boolean {
    return Boolean(this.known.get(id)) && (this.forgetting !== 'gradual' || (this.strength.get(id) ?? 1) >= 0.5);
  }
  /** Mastered in the hidden sense (continuous learners: m >= 0.8). */
  mastered(id: string): boolean {
    return this.profile.kind === 'bkt' ? this.knows(id) : (this.m.get(id) ?? 0) >= 0.8;
  }
  /** Expected unaided free-response correctness d days after `at` (retention): no randomness. */
  retention(id: string, at: Date, days: number): number {
    const dt = Math.max(0, (at.getTime() - (this.last.get(id) ?? at.getTime())) / DAY) + days;
    const keep = Math.pow(2, -dt / this.H(id));
    const L0 = this.profile.L0[id];
    if (this.profile.kind === 'bkt') {
      const from = this.forgetting === 'gradual' ? this.strength.get(id) ?? 1 : 1;
      const pk = this.known.get(id) ? L0 + (from - L0) * keep : (1 - keep) * L0;
      const base = pk * (1 - this.profile.S) + (1 - pk) * 0.02;
      const pick = this.pick(id); // the test mixes skills: a wrong method choice leaves only the guess
      return pick === 1 ? base : 0.02 + (base - 0.02) * pick;
    }
    const m = L0 + ((this.m.get(id) ?? 0) - L0) * keep;
    return 0.02 + (1 - 0.02 - this.profile.S) * m * this.pick(id);
  }
}

/**
 * The oracle BKT (owner change 1): the same engine, but with this learner's TRUE parameters (L0, T, S, H, the format guess with
 * the language gap), and it also learns from the tutor's explanations at T_explain, since it knows they happened. The prerequisite
 * gate enters as an expected value from its own estimates of the prerequisites.
 */
export class Oracle {
  states = new Map<string, SkillState>();
  /** hOf: the skill's true half-life now (the hidden learner's, so the oracle follows the spacing effect too). */
  constructor(private profile: LearnerProfile, private skills: SimSkill[], private hOf: (id: string) => number = () => profile.H) {}
  p(id: string, at: Date): number {
    const s = this.states.get(id);
    if (!s || !s.lastAt) return this.profile.L0[id];
    return forget(s.p, s.l0, (at.getTime() - s.lastAt.getTime()) / DAY, this.hOf(id));
  }
  private T(id: string, at: Date) {
    const pre = this.skills.find((x) => x.id === id)?.prerequisites ?? [];
    const q = pre.reduce((a, p) => a * this.p(p, at), 1);
    return this.profile.T * (q + (1 - q) * PREREQ_GATE);
  }
  private start(id: string): SkillState {
    const s = this.states.get(id) ?? { ...initialState({ L0: this.profile.L0[id], T: 0.1, S: 0.1, H: this.hOf(id) }), l0: this.profile.L0[id], p: this.profile.L0[id] };
    return { ...s, halfLife: this.hOf(id) };
  }
  evidence(id: string, at: Date, correct: boolean, guess: number, weakerLanguage: boolean): number {
    const gap = weakerLanguage ? this.profile.gap : 0;
    const T = Math.min(0.5, Math.max(0.0001, this.T(id, at)));
    const S = Math.min(0.9, this.profile.S + gap);
    const r = applyEvidence(this.start(id), { L0: this.profile.L0[id], T, S, H: this.hOf(id), G: guess * (1 - gap) }, { at, score: correct ? 1 : 0, confidence: 1, support: 0, formatGuess: guess * (1 - gap) });
    // Keep the true half-life (the engine's own doubling rule is not the truth; the hidden learner's H is).
    this.states.set(id, { ...r.state, halfLife: this.hOf(id) });
    return r.pAfter;
  }
  explanation(id: string, at: Date, share = T_EXPLAIN_SHARE) {
    if (!(share > 0)) return;
    const s = this.start(id);
    const pNow = s.lastAt ? forget(s.p, s.l0, (at.getTime() - s.lastAt.getTime()) / DAY, s.halfLife) : s.p;
    this.states.set(id, { ...s, p: learn(pNow, this.T(id, at) * share), lastAt: at });
  }
}
