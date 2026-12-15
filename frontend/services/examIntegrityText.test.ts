import assert from 'node:assert/strict';
import { test } from 'node:test';
import { duration, integrityText, pct } from './examIntegrityText.ts';

// The "Exam integrity" page's words: every English string has its Arabic one, the Arabic has no English left, numbers and
// durations read right.
const en = integrityText('en');
const ar = integrityText('ar');

const flat = (o: unknown, path = ''): [string, unknown][] => {
  if (typeof o === 'function') return [[path, o]];
  if (o && typeof o === 'object') return Object.entries(o).flatMap(([k, v]) => flat(v, path ? `${path}.${k}` : k));
  return [[path, o]];
};
// Functions are called with sample arguments; a few take numbers only.
const ARGS: Record<string, unknown[]> = { 'uc.summary': [10, 10, 0.9, true, false], 'sim.summary': [2, 'ريم', true], 'sim.wordsPair': [57, 61], 'sim.threshold': [0.29] };
const sample = (v: unknown, k = ''): string => (typeof v === 'function' ? String((v as (...a: unknown[]) => unknown)(...(ARGS[k] ?? [3, 'محمد', '14 ديسمبر']))) : String(v));

test('Arabic has every string, right to left, with no English words left', () => {
  assert.equal(ar.dir, 'rtl');
  assert.equal(en.dir, 'ltr');
  const enKeys = flat(en).map(([k]) => k).sort();
  const arKeys = flat(ar).map(([k]) => k).sort();
  assert.deepEqual(arKeys, enKeys);
  for (const [k, v] of flat(ar)) {
    if (k === 'switchTo' || k === 'lang' || k === 'dir') continue;
    const s = sample(v, k);
    assert.match(s, /[؀-ۿ]|^⁦?\+?\d/, `${k} is not Arabic: ${s}`);
    assert.doesNotMatch(s.replace(/[^A-Za-z]+/g, ' '), /[A-Za-z]{2,}/, `${k} has English: ${s}`);
    assert.doesNotMatch(s, /undefined|NaN/, k);
  }
  assert.equal(ar.switchTo, 'English');
  assert.equal(en.switchTo, 'العربية');
});

test('the words the teacher acts on', () => {
  assert.equal(ar.title, 'سلامة الاختبارات');
  assert.equal(en.title, 'Exam integrity');
  assert.equal(ar.normal, 'طبيعي');
  assert.equal(ar.followUp, 'يحتاج متابعة');
  assert.deepEqual(ar.status, { all: 'الكل', new: 'جديد', normal: 'طبيعي', needs_followup: 'يحتاج متابعة' });
  assert.deepEqual(ar.strength, { low: 'خفيف', medium: 'متوسط', high: 'قوي' });
  assert.equal(ar.reviewedBy('طبيعي', 'أ. ريم', '14 ديسمبر'), 'طبيعي، بقرار أ. ريم، 14 ديسمبر.');
  assert.equal(en.reviewedBy('Normal', 'Ms Reem', '14 Dec'), 'Normal, by Ms Reem, 14 Dec.');
  assert.equal(en.reviewedBy('Normal', null, '14 Dec'), 'Normal, 14 Dec.');
  assert.equal(ar.questionN(3), 'السؤال 3');
  assert.equal(ar.more(200, 350), 'تُعرض أحدث 200 من 350.');
  // The plain summary at the top of an unexpected_correct flag's evidence.
  assert.equal(ar.uc.summary(10, 10, 0.9, true, false), 'أجاب صحيحًا عن 10 من 10، وكان المتوقع بحسب مستواه في هذا الهدف نحو سؤالٍ واحد. هذا أعلى بكثير من المعتاد.');
  assert.equal(ar.uc.summary(30, 32, 1.8, false, true), 'أجاب صحيحًا عن 30 من 32، وكان المتوقع بحسب مستواه في هذه الأهداف نحو سؤالين. هذا أعلى من المعتاد.');
  assert.equal(ar.uc.summary(10, 10, 0.3, true, false), 'أجاب صحيحًا عن 10 من 10، وكان المتوقع بحسب مستواه في هذا الهدف أقل من سؤالٍ واحد. هذا أعلى بكثير من المعتاد.');
  assert.equal(ar.uc.summary(20, 20, 12.4, true, false), 'أجاب صحيحًا عن 20 من 20، وكان المتوقع بحسب مستواه في هذا الهدف نحو 12 سؤالًا. هذا أعلى بكثير من المعتاد.');
  assert.equal(en.uc.summary(10, 10, 0.9, true, false), 'Answered 10 of 10 correctly; from their level on this objective, about 1 was expected. This is far above what is usual.');
  assert.equal(en.uc.summary(10, 10, 3.2, false, true), 'Answered 10 of 10 correctly; from their level on these objectives, about 3 were expected. This is above what is usual.');
  assert.equal(en.uc.summary(10, 10, 0.2, true, false), 'Answered 10 of 10 correctly; from their level on this objective, fewer than 1 was expected. This is far above what is usual.');
});

test('nearly identical written answers: the plain summary and the teacher\'s option', () => {
  assert.equal(ar.type.semantic_similarity, 'إجابتان مكتوبتان متطابقتان تقريبًا');
  assert.equal(en.type.semantic_similarity, 'Nearly identical written answers');
  assert.equal(ar.sim.summary(2, 'ريم', true), 'السؤال 2: إجابته وإجابة ريم شبه متطابقتين، ونادرًا ما تتقارب إجابتان كُتبت كلٌّ منهما على حدة إلى هذا الحد.');
  assert.equal(ar.sim.summary(2, null, false), 'السؤال 2: إجابته وإجابة أحد زملائه متقاربتان في المعنى تقاربًا أكبر بكثير مما تكون عليه إجابات هذا الصف عادةً.');
  assert.equal(en.sim.summary(2, 'Reem', true), "Question 2: this answer and Reem's are near-identical. Answers written separately are rarely this close.");
  assert.equal(en.sim.summary(2, null, false), "Question 2: this answer and a classmate's are much closer in meaning than answers in this class usually are to each other.");
  assert.equal(ar.option.label, 'نبّهني إذا تطابقت إجابتان مكتوبتان تقريبًا');
  assert.equal(en.option.label, 'Alert me when two written answers are nearly identical');
  for (const t of [ar, en]) assert.match(t.option.help, /15/);
});

test('durations agree with the number in Arabic; percentages keep their sign after the number', () => {
  assert.equal(duration(1000, 'ar'), 'ثانية واحدة');
  assert.equal(duration(2000, 'ar'), 'ثانيتان');
  assert.equal(duration(7000, 'ar'), '7 ثوانٍ');
  assert.equal(duration(45_000, 'ar'), '45 ثانية');
  assert.equal(duration(120_000, 'ar'), 'دقيقتان');
  assert.equal(duration(200_000, 'ar'), '3 دقائق و20 ثانية');
  assert.equal(duration(200, 'ar'), 'ثانية واحدة');
  assert.equal(duration(200_000, 'en'), '3 min 20 s');
  assert.equal(duration(60_000, 'en'), '1 min');
  assert.equal(pct(99.6, 'en'), '100%');
  assert.equal(pct(35, 'ar'), '⁦35٪⁩');
  assert.equal(ar.ktLevel(0.32), 'احتمال الإتقان ⁦32٪⁩');
  assert.equal(en.hard.classmates(0.3), '30% of classmates got it right');
});

test('unexpected_correct: the model facts in plain words; counted nouns agree in Arabic', () => {
  assert.equal(ar.type.unexpected_correct, 'إجاباتٌ صحيحة غير متوقعة');
  assert.equal(en.type.unexpected_correct, 'Unexpectedly right answers');
  assert.equal(ar.uc.classmates(0.1, 6), 'أجاب ⁦10٪⁩ من 6 زملاء صحيحًا');
  assert.equal(ar.uc.classmates(0.5, 12), 'أجاب ⁦50٪⁩ من 12 زميلًا صحيحًا');
  assert.equal(en.uc.classmates(0.1, 6), '10% of 6 classmates right');
  assert.equal(ar.uc.confirmPlan(2, 'الضرب'), 'سؤالان قصيران في «الضرب» تُطرح عليه بهدوء بعد الاختبار');
  assert.equal(en.uc.confirmPlan(2, null), '2 short questions, asked quietly after the test');
  assert.equal(ar.uc.confirmAsked(2, 'الضرب'), 'طُرح عليه سؤالان قصيران في «الضرب» بعد الاختبار');
  assert.equal(en.uc.confirmAsked(2, 'Fractions'), '2 short questions on “Fractions” were asked after the test');
  assert.equal(ar.uc.confirmOn('الضرب'), 'أسئلة التأكيد في «الضرب»');
  assert.equal(en.uc.confirmOn(null), 'Confirmation questions');
  assert.equal(ar.uc.threshold(6.13, 'flag'), 'التنبيه من 6.13');
  assert.equal(en.uc.threshold(4.72, 'review'), 'review level from 4.72');
  assert.equal(ar.uc.unknownLevel(0.5), 'غير معروف بعد (يُفترض ⁦50٪⁩)');
  assert.equal(ar.uc.confirmState.both_wrong, 'أخطأ في الاثنين');
});
