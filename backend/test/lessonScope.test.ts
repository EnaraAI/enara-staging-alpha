import { afterEach, describe, expect, it } from 'vitest';
import { outOfScopeLine, OUT_OF_SCOPE_LINE } from '../src/services/groundedRefusal';
import { arabicInEnglishLessonLine, LESSON_SCOPE_LINE, lessonScopeOn } from '../src/services/lessonScope';

// lessonScope (owner, 7 Dec 2026): questions outside the lesson are never answered; an English lesson answers an Arabic speaker in
// Arabic, keeps the taught English in English and asks the learner to try it in English.
afterEach(() => { delete process.env.ENARA_ENGINE_V2; });

describe('lessonScope', () => {
  it('named-only switch, off by default and not part of "all"', () => {
    expect(lessonScopeOn()).toBe(false);
    process.env.ENARA_ENGINE_V2 = 'all';
    expect(lessonScopeOn()).toBe(false);
    process.env.ENARA_ENGINE_V2 = 'lessonScope';
    expect(lessonScopeOn()).toBe(true);
  });

  it('the scope rule refuses outright, in the learner\'s language, and brings the learner back', () => {
    expect(LESSON_SCOPE_LINE).toMatch(/do not answer any part of it/);
    expect(LESSON_SCOPE_LINE).toMatch(/not as general knowledge/);
    expect(LESSON_SCOPE_LINE).toMatch(/in the learner's language/);
    expect(LESSON_SCOPE_LINE).toMatch(/bring them back/);
  });

  it('a flagged subject turn: today\'s general-knowledge line when off, an outright refusal when on', () => {
    expect(outOfScopeLine()).toBe(OUT_OF_SCOPE_LINE);
    process.env.ENARA_ENGINE_V2 = 'lessonScope';
    expect(outOfScopeLine()).not.toMatch(/general knowledge, clearly labelled/);
    expect(outOfScopeLine()).toMatch(/Do not answer it/);
    expect(outOfScopeLine()).toMatch(/Do not cite/);
  });

  it('an Arabic speaker in an English lesson: Arabic reply, English kept, asked to try it in English', () => {
    const l = arabicInEnglishLessonLine('Modern Standard Arabic (fusha), simple and clear');
    expect(l).toMatch(/Reply in Modern Standard Arabic \(fusha\)/);
    expect(l).toMatch(/keep every English word or sentence you are teaching in English/);
    expect(l).toMatch(/try saying the key sentence in English/);
    expect(l).toMatch(/Never reply only in English to an Arabic message/);
  });
});
