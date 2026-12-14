import assert from 'node:assert/strict';
import { test } from 'node:test';
import { arabicDateTime, countAr, localeOf, studentText, zoneLabelAr } from './studentTestText.ts';

// The student's test pages in the learner's screen language: English stays as it was; Arabic is fusha, right to left.
const en = studentText('en');
const ar = studentText('ar');

test('English keeps the words the pages always had', () => {
  assert.equal(en.dir, 'ltr');
  assert.equal(en.progress(0, 2, null), '0 of 2 answered · not saved yet');
  assert.equal(en.progress(2, 2, '4:05 PM'), '2 of 2 answered · saved 4:05 PM');
  assert.equal(en.save, 'Save');
  assert.equal(en.submit, 'Submit');
  assert.equal(en.confirmBody(1, 2), "1 of 2 questions answered. You can't change answers after submitting.");
  assert.equal(en.points(1), '1 pt');
  assert.equal(en.points(3), '3 pts');
  assert.equal(en.dueLine({ when: 'Dec 14, 2026, 4:05 PM', tz: 'Asia/Riyadh', extended: false, questions: 3, points: 3, minutes: null, attempts: 1 }),
    'Due Dec 14, 2026, 4:05 PM (Asia/Riyadh) · 3 questions · 3 points · 1 attempt');
  assert.equal(en.startAssessment, 'Start Assessment');
  assert.equal(en.completed, 'Assessment Completed!');
  assert.equal(en.status.released, 'Results ready');
  assert.equal(localeOf('en'), undefined);
  assert.equal(en.pct(100), '100%');
  assert.equal(en.optionLetter(2), 'C');
});

test('Arabic: every key is there, right to left, and no English words are left', () => {
  assert.equal(ar.dir, 'rtl');
  assert.equal(ar.lang, 'ar');
  assert.deepEqual(Object.keys(ar).sort(), Object.keys(en).sort());
  assert.deepEqual(Object.keys(ar.status).sort(), Object.keys(en.status).sort());
  // Each text with sample values (numbers, or the object some of them take); content values are Arabic here.
  const args: Record<string, unknown[]> = {
    dueLine: [{ when: '14 ديسمبر', tz: 'UTC', extended: true, questions: 3, points: 3, minutes: 15, attempts: 2 }],
    weakTitle: [['الكسور', 'الجبر']],
    weakBody: [[{ topic: 'الكسور', correct: 1, total: 3 }]],
    tutorHello: [{ question: 'س', studentAnswer: 'أ', correctAnswer: 'ب', explanation: 'شرح' }],
    tutorFirstMessage: [{ question: 'س', studentAnswer: 'أ', correctAnswer: 'ب', explanation: 'شرح' }], reviewTitle: ['اختبار'],
    timeLeft: ['4:05'], due: ['14 ديسمبر'], lateUntil: ['14 ديسمبر'], opens: ['14 ديسمبر'], submittedAt: ['14 ديسمبر', true],
    greatJob: ['اختبار'], optionLetter: [0], headerLine: ['الرياضيات', 3], progress: [1, 2, '4:05 م'], tutorHelp: [true], appealAnswered: [false],
  };
  const sample = (k: string, v: unknown): string[] => {
    if (typeof v === 'string') return [v];
    if (Array.isArray(v)) return v.flatMap((x) => sample(k, x));
    if (typeof v === 'function') return [String((v as (...a: unknown[]) => unknown)(...(args[k] ?? Array.from({ length: Math.max(1, v.length) }, () => 2))))];
    if (v && typeof v === 'object') return Object.values(v).flatMap((x) => sample(k, x));
    return [];
  };
  for (const [k, v] of Object.entries(ar)) {
    if (k === 'dir' || k === 'lang') continue;
    for (const s of sample(k, v)) assert.doesNotMatch(s.replace(/Enter|Safe Exam Browser/g, ''), /[A-Za-z]{3,}|undefined/, `${k}: ${s}`);
  }
  assert.equal(localeOf('ar'), 'ar-u-nu-latn');
});

test('Arabic: the counter, the buttons and the confirm dialog', () => {
  assert.equal(ar.progress(0, 2, null), 'أُجيب عن 0 من 2 · لم يُحفظ بعد');
  assert.equal(ar.progress(2, 2, '4:05 م'), 'أُجيب عن 2 من 2 · حُفظ الساعة 4:05 م');
  assert.equal(ar.save, 'حفظ');
  assert.equal(ar.submit, 'تسليم');
  assert.equal(ar.start, 'ابدأ');
  assert.equal(ar.keepWorking, 'متابعة الحل');
  assert.equal(ar.pct(100), '\u2066100٪\u2069'); // isolated: the same look after Arabic words
  assert.equal(ar.complete(50), 'أُنجز \u206650٪\u2069');
  assert.deepEqual([0, 1, 2, 3, 4].map(ar.optionLetter), ['أ', 'ب', 'ج', 'د', 'هـ']);
  assert.equal(ar.confirmTitle, 'هل تريد تسليم إجاباتك؟');
  assert.equal(ar.confirmBody(1, 2), 'أُجيب عن 1 من 2 من الأسئلة. لا يمكن تغيير الإجابات بعد التسليم.');
  assert.equal(ar.notSubmittedBody('Server said no'), 'تعذّر التسليم، وإجاباتك المحفوظة باقية. حاول مرة أخرى.');
  assert.equal(ar.notSubmittedBody(ar.somethingWrong), 'تعذّر التسليم، وإجاباتك المحفوظة باقية. حاول مرة أخرى.');
  assert.equal(ar.notSubmittedBody('افتح الامتحان في المتصفح المقفل.'), 'افتح الامتحان في المتصفح المقفل. إجاباتك المحفوظة باقية.');
  assert.equal(en.notSubmittedBody('Open it in Safe Exam Browser.'), 'Open it in Safe Exam Browser. Your saved answers are kept.');
  assert.equal(en.notSubmittedBody('Network error'), 'Network error. Your saved answers are kept.');
});

test('Arabic counted nouns agree with the number', () => {
  assert.equal(countAr(1, 'سؤال واحد', 'سؤالان', 'أسئلة', 'سؤالًا'), 'سؤال واحد');
  assert.equal(countAr(2, 'سؤال واحد', 'سؤالان', 'أسئلة', 'سؤالًا'), 'سؤالان');
  assert.equal(countAr(3, 'سؤال واحد', 'سؤالان', 'أسئلة', 'سؤالًا'), '3 أسئلة');
  assert.equal(countAr(10, 'سؤال واحد', 'سؤالان', 'أسئلة', 'سؤالًا'), '10 أسئلة');
  assert.equal(countAr(11, 'سؤال واحد', 'سؤالان', 'أسئلة', 'سؤالًا'), '11 سؤالًا');
  assert.equal(countAr(103, 'سؤال واحد', 'سؤالان', 'أسئلة', 'سؤالًا'), '103 أسئلة');
  assert.equal(ar.points(1), 'درجة واحدة');
  assert.equal(ar.points(2), 'درجتان');
  assert.equal(ar.points(5), '5 درجات');
  assert.equal(ar.points(20), '20 درجة');
  assert.equal(ar.points(1.5), '1.5 درجة');
  assert.equal(ar.dueLine({ when: '14 ديسمبر 2026، 4:05 م', tz: 'Asia/Riyadh', extended: true, questions: 3, points: 3, minutes: 15, attempts: 1 }),
    'موعد التسليم 14 ديسمبر 2026، 4:05 م (توقيت الرياض) · مُدِّد لك · 3 أسئلة · 3 درجات · 15 دقيقة من بدء الحل · محاولة واحدة');
  assert.equal(ar.minutes(2), 'دقيقتان');
  assert.equal(ar.questionsCount(1), 'سؤال واحد');
});

test("Arabic dates are in the school's clock, in Arabic words", () => {
  assert.equal(zoneLabelAr('Asia/Riyadh'), 'توقيت الرياض');
  assert.equal(zoneLabelAr('Africa/Cairo'), 'توقيت القاهرة');
  assert.equal(zoneLabelAr('UTC'), 'بالتوقيت العالمي');
  assert.equal(zoneLabelAr('America/New_York'), 'توقيت New York'); // a zone with no Arabic name keeps its city
  // 20:59 UTC is 11:59 PM in Riyadh (UTC+3): the school's time, Gregorian, Western digits, 12-hour clock.
  const riyadh = arabicDateTime('2026-12-15T20:59:00Z', 'Asia/Riyadh');
  assert.match(riyadh, /15 ديسمبر 2026/);
  assert.match(riyadh, /11:59/);
  assert.match(riyadh, /م$/);
  assert.doesNotMatch(riyadh, /[A-Za-z٠-٩]/);
  assert.match(arabicDateTime('2026-12-15T20:59:00Z', 'UTC'), /8:59/);
  assert.equal(ar.dueLine({ when: riyadh, tz: 'Asia/Riyadh', extended: false, questions: 2, points: 2, minutes: null, attempts: 1 }), `موعد التسليم ${riyadh} (توقيت الرياض) · سؤالان · درجتان · محاولة واحدة`);
});

test('the question number follows its question: right to left for Arabic, left to right for English; the page language otherwise', async () => {
  const { textDir } = await import('./studentTestText.ts');
  assert.equal(textDir('كم يساوي ٣ × ٤؟', 'ltr'), 'rtl');
  assert.equal(textDir('12 + 5 = ? اكتب الناتج', 'ltr'), 'rtl'); // the first letter decides, not the digits
  assert.equal(textDir('Water boils at…', 'rtl'), 'ltr');
  assert.equal(textDir('3 × 4 = ?', 'rtl'), 'rtl');
  assert.equal(textDir('', 'ltr'), 'ltr');
  assert.equal(textDir(null, 'rtl'), 'rtl');
});
