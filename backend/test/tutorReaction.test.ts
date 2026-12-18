import { afterEach, describe, expect, it } from 'vitest';
import { pickTutorReaction, tutorReactionsOn } from '../src/services/tutorReaction';

// Tutor reactions (owner go, 18 Dec 2026): one emoji on the learner's message, read from the model's own hidden line.
const base = { modelReply: true, learnerText: 'photosynthesis' };
const graded = (verdict: string, relevance = 'ACTIVE_ITEM') => ({ ...base, assessment: { verdict, relevance } });

describe('pickTutorReaction', () => {
  afterEach(() => { delete process.env.ENARA_ENGINE_V2; });

  it('maps the trusted verdict on an answer to the tutor\'s question', () => {
    expect(pickTutorReaction(graded('CORRECT'))).toBe('celebrate');
    expect(pickTutorReaction(graded('CORRECT_WITH_EQUIVALENT_FORMULATION'))).toBe('good_try');
    expect(pickTutorReaction(graded('PARTIALLY_CORRECT'))).toBe('good_try');
    expect(pickTutorReaction(graded('INCORRECT'))).toBe('think_again');
    expect(pickTutorReaction(graded('NOT_EVALUATED'))).toBeUndefined();
    expect(pickTutorReaction(graded('AMBIGUOUS'))).toBeUndefined();
  });

  it('never reacts on a fallback, off-topic or unsafe turn', () => {
    expect(pickTutorReaction({ ...graded('CORRECT'), modelReply: false })).toBeUndefined();
    expect(pickTutorReaction({ ...graded('CORRECT'), outOfScope: true })).toBeUndefined();
    expect(pickTutorReaction({ ...graded('CORRECT'), injection: 'learner' })).toBeUndefined();
    expect(pickTutorReaction({ ...graded('NOT_EVALUATED', 'UNRELATED'), learnerText: 'What is your favourite football team?' })).toBeUndefined();
  });

  it('gives 💡 to a real question now and then, in English or Arabic', () => {
    expect(pickTutorReaction({ ...base, learnerText: 'Why are leaves green and not blue?' })).toBe('idea');
    expect(pickTutorReaction({ ...base, learnerText: 'لماذا تكون أوراق الشجر خضراء؟' })).toBe('idea');
    expect(pickTutorReaction({ ...base, learnerText: 'Why?' })).toBeUndefined();
    expect(pickTutorReaction({ ...base, learnerText: 'Leaves are green because of chlorophyll' })).toBeUndefined();
    expect(pickTutorReaction({ ...base, learnerText: 'Why are leaves green and not blue?', recentReactions: ['idea', '', ''] })).toBeUndefined();
    expect(pickTutorReaction({ ...base, learnerText: 'Why are leaves green and not blue?', recentReactions: ['idea', '', '', ''] })).toBe('idea');
  });

  it('is off unless the engine switch is on', () => {
    expect(tutorReactionsOn()).toBe(false);
    process.env.ENARA_ENGINE_V2 = 'all';
    expect(tutorReactionsOn()).toBe(false);
    process.env.ENARA_ENGINE_V2 = 'gradeAllSubjects,tutorReactions';
    expect(tutorReactionsOn()).toBe(true);
  });
});
