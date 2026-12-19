// Knowledge tracing: the tunable rules (config, not code paths). Live defaults below; the simulation overrides them with the
// KT_TUNING environment variable (JSON, simulation only) to compare session-plan variants. Not a secret.
import { MASTERY_RULES, type MasteryRule } from './engine';
import { KT_DEFAULTS } from './params';

export interface KtTuning {
  /** Lasting "mastered" status (spec change 1). false: the old status (P >= line now). */
  sticky: boolean;
  /** Prerequisite-scaled learning, T_eff (spec change 2). */
  tScaling: boolean;
  /** Step aside for the rest of today once a not-yet-mastered skill is at this P with today's unaided right answer (default:
   * the skill's own line, i.e. only when it lacks just another day). Lower: move on sooner and confirm in a later session. */
  stepAsideAt: number | null;
  /** A learned skill is due for review, and shown as due rather than mastered, below this decayed P(L) (0.8; tuned). */
  reviewLine: number;
  /** Show "mastered" only while decayed P(L) is at or above this (null: no extra line). Display only; teach-next unchanged. */
  displayLine: number | null;
  /** A mastered skill not practised for this many days is due for a fixed check-up review (null: off). */
  checkupDays: number | null;
  /** Use fitted per-skill parameters from kt_skill_params (scripts/ktFit.ts) in place of the defaults. Off on lms-test. */
  fittedParams: boolean;
  /** Per-learner forgetting factor learned from review outcomes across all skills (H_eff = H * f), used in decisions. */
  learnerForgetting: boolean;
  /** Compute and log the factor (kt_learner_profiles) without using it in decisions: real review outcomes show how learners forget. */
  learnerForgettingShadow: boolean;
  /** Cold-start fast track: a skill never answered wrong whose first N unaided answers were all right steps aside for the rest
   * of today (confirmed in a later session). null: off. */
  fastTrack: number | null;
  /** L0_eff and T_eff count only prerequisites that have evidence (an untested prerequisite is unknown, not weak). */
  prereqEvidencedOnly: boolean;
  /** Review holds only skills that are due; recent wrong answers stay with the current skill (plan item 9). */
  dueOnlyReview: boolean;
  /** Mastery rules by skill type (plan items 10-11). */
  rules: Record<'recognition' | 'production', MasteryRule>;
  /** Default half-life in days for skills without their own H (tuned: 7, 14 or 30). */
  defaultH: number;
  /** Turns in a live tutor session when the caller does not know (plan change 3; median of real sessions when known). */
  sessionTurns: number;
  /** Learning method 1 (the learning methods plan in docs/specs): on a skill seen before with P(L) >= 0.3, the first move
   * is one unaided recall question before any explanation. Off by default. */
  retrievalFirst: boolean;
  /** Learning method 2: when a skill is due, a session of 2 or more turns gives review at least 1 turn (floor(20%) gives 0 below
   * 5 turns). Off by default. */
  reviewFloor: boolean;
  /** Learning method 2: with KT on, KT's review list is the one the tutor sees; spaced error reviews (workOn) on a skill KT
   * reviews this session are dropped from the prompt (they keep recording). Off by default. */
  ktReviewSource: boolean;
  /** Learning method 3: for procedural skills the plan picks the worked-example stage from P(L) (full, last step left, first
   * step given, independent). Off by default. */
  fadeByMastery: boolean;
  /** Learning method 4: similar skills (graph siblings, P(L) >= 0.6) alternate in review, and practice on a learned target mixes
   * in a similar learned skill; the learner names the kind of problem first. Grade 4 and up. Off by default. */
  interleaveReview: boolean;
}

export const KT_TUNING_DEFAULTS: Readonly<KtTuning> = Object.freeze({
  sticky: true,
  tScaling: true,
  prereqEvidencedOnly: true,
  stepAsideAt: null,
  fastTrack: null,
  fittedParams: false,
  learnerForgetting: false,
  learnerForgettingShadow: true,
  reviewLine: 0.8,
  displayLine: 0.95,
  checkupDays: null,
  dueOnlyReview: true,
  rules: { recognition: { ...MASTERY_RULES.recognition }, production: { ...MASTERY_RULES.production } },
  defaultH: KT_DEFAULTS.H,
  sessionTurns: 10,
  retrievalFirst: false,
  reviewFloor: false,
  ktReviewSource: false,
  fadeByMastery: false,
  interleaveReview: false,
});

/** The learning methods (the learning methods plan in docs/specs) that the deploy switch KT_METHODS may turn on. */
export const KT_METHOD_NAMES = ['retrievalFirst', 'reviewFloor', 'ktReviewSource', 'fadeByMastery', 'interleaveReview'] as const;
export type KtMethodName = (typeof KT_METHOD_NAMES)[number];

/** KT_METHODS: a comma list of learning methods to switch on (deploy/lms-test.flags.json). They act only where KT is 'on'
 * (KT_ENGINE_ON_SCHOOLS), because only those schools get a KT session plan; shadow and off schools are unchanged. Unknown
 * names are ignored. KT_TUNING (simulation) wins over it when it names a method. */
export function ktMethodsOn(env: NodeJS.ProcessEnv = process.env): Set<KtMethodName> {
  const names = String(env.KT_METHODS ?? '').split(',').map((x) => x.trim());
  return new Set(KT_METHOD_NAMES.filter((m) => names.includes(m)));
}

let cached: { raw: string; value: KtTuning } | null = null;

/** The rules in force: the defaults, with KT_METHODS and then KT_TUNING's fields (JSON) on top, and KT_SESSION_TURNS for the session length. */
export function ktTuning(env: NodeJS.ProcessEnv = process.env): KtTuning {
  const raw = `${env.KT_TUNING ?? ''}|${env.KT_SESSION_TURNS ?? ''}|${env.KT_METHODS ?? ''}`;
  if (cached && cached.raw === raw) return cached.value;
  let o: Partial<KtTuning> & { rules?: Partial<Record<'recognition' | 'production', Partial<MasteryRule>>> } = {};
  try { o = env.KT_TUNING ? JSON.parse(env.KT_TUNING) : {}; } catch { o = {}; }
  const turns = Number(env.KT_SESSION_TURNS);
  const methods = ktMethodsOn(env);
  const method = (m: KtMethodName) => (typeof o[m] === 'boolean' ? (o[m] as boolean) : methods.has(m));
  const value: KtTuning = {
    sticky: typeof o.sticky === 'boolean' ? o.sticky : KT_TUNING_DEFAULTS.sticky,
    tScaling: typeof o.tScaling === 'boolean' ? o.tScaling : KT_TUNING_DEFAULTS.tScaling,
    displayLine: o.displayLine === null ? null : typeof o.displayLine === 'number' && o.displayLine > 0.5 && o.displayLine <= 1 ? o.displayLine : KT_TUNING_DEFAULTS.displayLine,
    checkupDays: typeof o.checkupDays === 'number' && o.checkupDays >= 1 && o.checkupDays <= 90 ? o.checkupDays : null,
    reviewLine: typeof o.reviewLine === 'number' && o.reviewLine >= 0.5 && o.reviewLine < 1 ? o.reviewLine : KT_TUNING_DEFAULTS.reviewLine,
    fittedParams: typeof o.fittedParams === 'boolean' ? o.fittedParams : KT_TUNING_DEFAULTS.fittedParams,
    learnerForgetting: typeof o.learnerForgetting === 'boolean' ? o.learnerForgetting : KT_TUNING_DEFAULTS.learnerForgetting,
    learnerForgettingShadow: typeof o.learnerForgettingShadow === 'boolean' ? o.learnerForgettingShadow : KT_TUNING_DEFAULTS.learnerForgettingShadow,
    fastTrack: typeof o.fastTrack === 'number' && Number.isInteger(o.fastTrack) && o.fastTrack >= 1 ? o.fastTrack : null,
    stepAsideAt: typeof o.stepAsideAt === 'number' && o.stepAsideAt > 0 && o.stepAsideAt <= 1 ? o.stepAsideAt : null,
    prereqEvidencedOnly: typeof o.prereqEvidencedOnly === 'boolean' ? o.prereqEvidencedOnly : KT_TUNING_DEFAULTS.prereqEvidencedOnly,
    dueOnlyReview: typeof o.dueOnlyReview === 'boolean' ? o.dueOnlyReview : KT_TUNING_DEFAULTS.dueOnlyReview,
    rules: {
      recognition: { ...KT_TUNING_DEFAULTS.rules.recognition, ...(o.rules?.recognition ?? {}) },
      production: { ...KT_TUNING_DEFAULTS.rules.production, ...(o.rules?.production ?? {}) },
    },
    retrievalFirst: method('retrievalFirst'),
    reviewFloor: method('reviewFloor'),
    ktReviewSource: method('ktReviewSource'),
    fadeByMastery: method('fadeByMastery'),
    interleaveReview: method('interleaveReview'),
    defaultH: typeof o.defaultH === 'number' && o.defaultH >= 1 && o.defaultH <= 180 ? o.defaultH : KT_TUNING_DEFAULTS.defaultH,
    sessionTurns: Number.isInteger(turns) && turns >= 1 && turns <= 200 ? turns : typeof o.sessionTurns === 'number' && o.sessionTurns >= 1 ? Math.floor(o.sessionTurns) : KT_TUNING_DEFAULTS.sessionTurns,
  };
  cached = { raw, value };
  return value;
}

export function ruleFor(skillType: string | null | undefined, t: KtTuning = ktTuning()): MasteryRule {
  return t.rules[skillType === 'production' ? 'production' : 'recognition'];
}
