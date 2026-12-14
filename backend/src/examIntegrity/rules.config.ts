// Exam integrity, step 2: every threshold of the rule-based flags in one place (docs/lms/ANTI_CHEAT.md "Rule-based flags").
// Track B tunes these numbers with its accuracy test; a change here needs no other code change. Bump RULES_VERSION with any change,
// so each flag records which numbers raised it (flag.detectorVersion).
//
// The rules never punish: a flag is evidence for the teacher and the director to look at. When the data is too thin to judge
// (too few earlier tests, too few classmates, no recorded events), a rule raises nothing.
import type { FlagRoute } from './models';

export const RULES_VERSION = 'rules-v1';

export const RULES = {
  /** A question counts as hard when its difficulty (1-5) or its Bloom level (1-6) is at least this, or when few classmates got it right. */
  hard: {
    minDifficulty: 4,
    minCognitiveLevel: 4,
    /** Classmates' correct rate at or below this makes a question hard (only with at least `minPeers` classmates' answers). */
    peerCorrectRateAtMost: 0.4,
    minPeers: 5,
  },

  /** weak_but_correct: a hard question answered right on an objective where the student's level BEFORE this test was weak. */
  weakButCorrect: {
    /** Knowledge tracing (schools with KT on): P(mastery) from the last ledger row before the test started. */
    kt: { weakBelow: 0.5, veryWeakBelow: 0.3, minEvidence: 3 },
    /** mastery-v1 (otherwise, or when KT has too little evidence): the status recomputed from evidence before the test started. */
    mastery: { weakStatuses: ['emerging', 'developing'] as string[], veryWeakStatuses: ['emerging'] as string[], minIndependentEvidence: 3 },
    /** Points per hit: 1 for weak, 2 for very weak. Total points to reach each strength. */
    strength: { medium: 2, high: 4 },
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
   * trigger_confirmation (hidden; starts the confirmation question, step 8) or signal_only (stored, never shown alone).
   * Changing a route needs no code change; a re-run moves existing flags (written to their history). */
  routes: {
    weak_but_correct: 'flag_teacher',
    score_jump: 'flag_teacher',
    speed: 'flag_teacher',
    tab_leave: 'flag_teacher',
    paste: 'flag_teacher',
  } as Record<'weak_but_correct' | 'score_jump' | 'speed' | 'tab_leave' | 'paste', FlagRoute>,

  /** The daily sweep re-checks graded attempts from these last days (classmates who submit later change the class medians). */
  sweep: { days: 14, limit: 500 },
} as const;

export type RulesConfig = typeof RULES;
