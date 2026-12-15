import assert from 'node:assert/strict';
import { test } from 'node:test';
import { quickReviewText } from './quickReviewText.ts';

// The Quick review window in the learner's screen language: English stays as it was; Arabic is fusha, right to left.
const en = quickReviewText('en');
const ar = quickReviewText('ar');
const sample = (k: string, v: unknown): string[] => {
  if (typeof v !== 'function') return [String(v)];
  const f = v as (...a: unknown[]) => string;
  if (k === 'position') return [f(1, 2)];
  if (k === 'right') return [f(null, false), f(null, true), f(3, false)];
  return [f(true), f(false)];
};

test('English keeps the words the window always had', () => {
  assert.equal(en.dir, 'ltr');
  assert.equal(en.title, 'Quick review');
  assert.equal(en.position(1, 2), 'Question 1 of 2');
  assert.equal(en.check, 'Check');
  assert.equal(en.answerLabel, 'Your answer');
  assert.equal(en.right(null, false), 'Right, and you have this one now.');
  assert.equal(en.right(3, false), 'Right! It comes back in 3 days.');
  assert.equal(en.wrong(true), 'Not quite. It comes back tomorrow.');
  assert.equal(en.done(true), 'Done for today. Questions you missed come back tomorrow; the ones you got right come back later.');
});

test('a practice question is called practice, never "missed before", and never promises to come back', () => {
  assert.equal(en.practice, 'Practice');
  assert.equal(ar.practice, 'تدريب');
  assert.equal(en.right(null, true), 'Right!');
  assert.equal(en.wrong(false), 'Not quite.');
  assert.equal(ar.wrong(false), 'إجابة غير صحيحة.');
  assert.equal(en.done(false), 'Done for today.');
  assert.equal(ar.done(false), 'انتهيت لهذا اليوم.');
  for (const t of [en, ar]) {
    for (const [k, v] of Object.entries(t)) for (const s of sample(k, v)) assert.doesNotMatch(s, /integrity|cheat|confirm|flag|غش|سلامة|تأكيد|تنبيه/i, k);
  }
});

test('Arabic: every key is there, right to left, Western digits, and no English words are left', () => {
  assert.equal(ar.dir, 'rtl');
  assert.equal(ar.lang, 'ar');
  assert.deepEqual(Object.keys(ar).sort(), Object.keys(en).sort());
  assert.equal(ar.title, 'مراجعة سريعة');
  assert.equal(ar.position(1, 2), 'السؤال 1 من 2');
  assert.equal(ar.check, 'تحقّق');
  assert.equal(ar.right(1, false), 'إجابة صحيحة! يعود إليك بعد يوم واحد.');
  assert.equal(ar.right(3, false), 'إجابة صحيحة! يعود إليك بعد 3 أيام.');
  assert.equal(ar.right(14, false), 'إجابة صحيحة! يعود إليك بعد 14 يومًا.');
  assert.equal(ar.wrong(true), 'إجابة غير صحيحة. يعود إليك غدًا.');
  for (const [k, v] of Object.entries(ar)) {
    if (k === 'lang' || k === 'dir') continue;
    for (const s of sample(k, v)) {
      assert.doesNotMatch(s, /[A-Za-z]/, `${k}: ${s}`);
      assert.doesNotMatch(s, /[٠-٩]/, `${k}: Western digits`);
    }
  }
});
