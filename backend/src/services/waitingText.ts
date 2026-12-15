// The placeholder lines an open answer gets while it waits for the teacher (autoGrading.ts writes them when the grader left no
// feedback). They are in the learner's language, and they go when the teacher scores the answer (grading.controller.ts scoreAnswer),
// so a released result never says "Waiting for your teacher" (owner, 15 Dec 2026).
export const WAITING_FEEDBACK = { ar: 'سيراجع معلمك هذه الإجابة.', en: 'Your teacher will check this answer.' } as const;
export const WAITING_EXPLANATION = { ar: 'بانتظار معلمك.', en: 'Waiting for your teacher.' } as const;

const WAITING = new Set<string>([...Object.values(WAITING_FEEDBACK), ...Object.values(WAITING_EXPLANATION)]);
export const isWaitingText = (s: unknown): boolean => typeof s === 'string' && WAITING.has(s.trim());
