// Tutor reactions (owner go, 18 Dec 2026; plan "ENARA animated tutor chat", section "Tutor reactions").
// The tutor puts at most one emoji on the learner's message, like a chat thumbs-up. It is read from what
// the model already decided in the same call (the trusted hidden grading line), so there is no extra
// model call and no extra cost. Engine switch: tutorReactions (ENARA_ENGINE_V2).
//   celebrate 🎉  right answer to the tutor's question
//   good_try 👍   partly right, or right with a different wording on a second try
//   think_again 🤔 wrong answer ("let's look again"), never a mocking emoji
//   idea 💡       a real question about the lesson, now and then (not on every question)
// No reaction on off-topic or unsafe turns, on a fallback reply, or when the line is missing or untrusted.
import { engineV2 } from './engineV2';

export const TUTOR_REACTIONS = ['celebrate', 'good_try', 'idea', 'think_again'] as const;
export type TutorReaction = (typeof TUTOR_REACTIONS)[number];

export const tutorReactionsOn = (): boolean => engineV2('tutorReactions');

export interface ReactionInput {
  /** The model's reply was used (not the fallback). */
  modelReply: boolean;
  /** The trusted hidden line (leading marker only), if the turn was graded. */
  assessment?: { verdict?: string; relevance?: string } | null;
  learnerText: string;
  outOfScope?: boolean;
  injection?: 'learner' | 'passage';
  /** Reactions on the tutor's last few replies in this session, newest last. */
  recentReactions?: string[];
}

// A question: ends with ? or ؟ (Arabic), and has at least 4 words.
const isRealQuestion = (t: string): boolean => /[?؟]\s*$/.test(t.trim()) && t.trim().split(/\s+/).length >= 4;

export function pickTutorReaction(input: ReactionInput): TutorReaction | undefined {
  if (!input.modelReply || input.outOfScope || input.injection) return undefined;
  const verdict = input.assessment?.verdict;
  const answeringTheTutor = input.assessment?.relevance === 'ACTIVE_ITEM';
  if (answeringTheTutor) {
    if (verdict === 'CORRECT') return 'celebrate';
    if (verdict === 'CORRECT_WITH_EQUIVALENT_FORMULATION' || verdict === 'PARTIALLY_CORRECT') return 'good_try';
    if (verdict === 'INCORRECT') return 'think_again';
    return undefined; // NOT_EVALUATED, AMBIGUOUS
  }
  if (input.assessment?.relevance === 'UNRELATED') return undefined;
  // 💡 now and then: a real question, and none of the tutor's last 3 replies had a 💡.
  if (isRealQuestion(input.learnerText) && !(input.recentReactions ?? []).slice(-3).includes('idea')) return 'idea';
  return undefined;
}
