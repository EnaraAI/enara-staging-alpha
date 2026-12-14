// Exam integrity, step 2: every threshold of the rule-based flags in one place (docs/lms/ANTI_CHEAT.md "Rule-based flags").
// Track B tunes these numbers with its accuracy test; a change here needs no other code change. Bump RULES_VERSION with any change,
// so each flag records which numbers raised it (flag.detectorVersion).
//
// The rules never punish: a flag is evidence for the teacher and the director to look at. When the data is too thin to judge
// (too few earlier tests, too few classmates, no recorded events), a rule raises nothing.
import type { FlagRoute, FlagStrength } from './models';

export const RULES_VERSION = 'rules-v2';

export const RULES = {
  /** A question counts as hard when its difficulty (1-5) or its Bloom level (1-6) is at least this, or when few classmates got it right. */
  hard: {
    minDifficulty: 4,
    minCognitiveLevel: 4,
    /** Classmates' correct rate at or below this makes a question hard (only with at least `minPeers` classmates' answers). */
    peerCorrectRateAtMost: 0.4,
    minPeers: 5,
  },

  /** unexpected_correct (track B's model, docs/lms/ANTI_CHEAT.md "Unexpected correct answers"): far more answers right than the
   * student's level BEFORE the test and the questions' difficulty predict. Only questions that cannot be guessed count (typed
   * numeric, short answer, written); right = marked correct or full points.
   *   p_i = sigmoid(logit(L_i) + logit(d_i) - logit(pivot)), clipped to `clip`
   *   L_i = P(mastery) before the start (knowledge tracing kt-v1, with forgetting): the weakest of the question's objectives with at
   *         least `minEvidence` pieces of evidence; none -> `defaultLevel`
   *   d_i = classmates' right rate on the question (at least `minPeers` classmates, the student left out); else `defaultPeerRate`
   *   z   = (answers right - sum p_i) / sqrt(sum p_i (1 - p_i))
   * Thresholds per number of such questions (track B's simulation): `flagZ` lets about 1 in 1000 honest students through, `reviewZ`
   * about 1 in 100. Recalibrate on real ENARA data later. */
  unexpectedCorrect: {
    /** Item formats (evidenceInputs.ts formatOfQuestion) that count: nothing to pick from. */
    formats: ['fill_blank', 'numeric', 'free_response'] as string[],
    minItems: 10,
    minEvidence: 3,
    defaultLevel: 0.5,
    minPeers: 5,
    defaultPeerRate: 0.6,
    pivot: 0.65,
    clip: [0.02, 0.98] as [number, number],
    /** From `minItems` questions up: the z for a flag and for the review level. The last band whose minItems is reached applies. */
    bands: [
      { minItems: 10, flagZ: 6.13, reviewZ: 3.71 },
      { minItems: 15, flagZ: 6.14, reviewZ: 4.01 },
      { minItems: 20, flagZ: 5.99, reviewZ: 4.16 },
      { minItems: 30, flagZ: 6.42, reviewZ: 4.72 },
      { minItems: 40, flagZ: 6.41, reviewZ: 5.12 },
    ],
    /** The review level is used only from this many questions (below it, about 2 in 1000 honest students would be asked). */
    reviewMinItems: 30,
    strength: 'medium' as FlagStrength,
    /** Silent confirmation questions (step 8) on the skill of the least expected right answer. "Both wrong" is the confirmation. */
    confirmQuestions: 2,
    /** At most this many questions are kept in the evidence (the least expected first). */
    evidenceItems: 60,
  },

  /** score_jump: this test's score far above the student's recent tests in the same subject. */
  scoreJump: {
    /** Earlier graded tests in the same subject looked at (newest first), and how many are needed at least. */
    lookback: 5,
    minPrior: 3,
    /** Only scores at or above this are looked at (a jump to a middling score is not suspicious). */
    minScore: 60,
    /** Points above the earlier average (percentage points) for each strength. */
    jump: { low: 25, medium: 35, high: 50 },
    /** The jump must also be at least this many standard deviations of the earlier scores (steady students jump less). */
    minSdMultiple: 2,
  },

  /** speed: a hard question answered right much faster than the class median and than the student's own usual time. */
  speed: {
    /** At most this share of the class median time for the same question. */
    maxShareOfClassMedian: 0.35,
    /** At most this share of the student's own median time on the other questions of this test. */
    maxShareOfOwnMedian: 0.5,
    /** Classmates with a time for the question, and other questions of the student's own with a time, needed at least. */
    minPeers: 5,
    minOwnQuestions: 3,
    /** A fast answer under this (too short to read the question) counts twice towards the strength. It never raises a flag alone:
     * the two share rules above still apply. */
    implausibleMs: 3000,
    /** Fast correct hard answers (counted as above) for each strength; one is low. */
    strength: { medium: 2, high: 3 },
  },

  /** tab_leave: the student left the test page (another tab or app) or another window took the focus. */
  tabLeave: {
    /** Each strength is reached by enough leaves OR enough time away (seconds, in total). */
    low: { leaves: 3, awaySec: 60 },
    medium: { leaves: 5, awaySec: 180 },
    high: { leaves: 10, awaySec: 420 },
    /** Leaves shorter than this are not counted (a notification glance). */
    minLeaveSec: 2,
  },

  /** paste: text pasted into written answers (lengths only; the text itself is never stored). */
  paste: {
    /** Pastes shorter than this many characters are ignored (a word, a number). */
    minChars: 20,
    /** Each strength is reached by enough pasted characters in total OR enough answers with a paste. */
    low: { chars: 20, answers: 1 },
    medium: { chars: 150, answers: 2 },
    high: { chars: 500, answers: 4 },
  },

  /** Where each rule's flag goes (models.ts FLAG_ROUTES): flag_teacher (shown to the teacher and the director),
   * trigger_confirmation (hidden; starts the silent confirmation questions, step 8, whose result decides) or signal_only (stored,
   * never shown alone: context on another flag's detail). Changing a route needs no code change; a re-run moves existing flags
   * (written to their history).
   *   unexpected_correct         z at or above the flag level: a medium flag for the teacher; the confirmation questions are asked
   *                              too, and their result is shown as evidence (it does not change the flag).
   *   unexpected_correct_review  z at the review level (30+ questions only): no flag at first; a flag only when both confirmation
   *                              questions are wrong. */
  routes: {
    unexpected_correct: 'flag_teacher',
    unexpected_correct_review: 'trigger_confirmation',
    score_jump: 'signal_only',
    speed: 'signal_only',
    tab_leave: 'signal_only',
    paste: 'signal_only',
  } as Record<RouteKey, FlagRoute>,

  /** The daily sweep re-checks graded attempts from these last days (classmates who submit later change the class medians). */
  sweep: { days: 14, limit: 500 },
} as const;

export type RulesConfig = typeof RULES;
export type RouteKey = 'unexpected_correct' | 'unexpected_correct_review' | 'score_jump' | 'speed' | 'tab_leave' | 'paste';
