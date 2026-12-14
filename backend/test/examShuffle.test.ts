import { describe, expect, it } from 'vitest';
import { orderForAttempt, permutation, pointsAtOtherQuestions, shuffleChoices } from '../src/services/examShuffle';
import { gradeAnswers, totals } from '../src/services/grading';
import type { IQuestion } from '../src/models/Assessment';

// Anti-cheating step 6 (services/examShuffle.ts): a different order of questions and choices for each attempt, fixed by
// the attempt id. Grading never depends on the order: answers are by question id and by the choice's own text.

const mc = (id: string, text: string, options: string[], correctAnswer: string, extra: Partial<IQuestion> = {}): IQuestion =>
  ({ id, type: 'multiple-choice', text, options, correctAnswer, explanation: '', points: 1, ...extra }) as IQuestion;
const QUESTIONS: IQuestion[] = [
  mc('q1', 'Water boils at sea level at…', ['50 °C', '100 °C', '150 °C', '200 °C'], '100 °C'),
  mc('q2', 'ما الحالة التي يكون عليها الثلج؟', ['سائلة', 'صلبة', 'غازية', 'بلازما'], 'صلبة'),
  mc('q3', 'Which is a mammal?', ['Shark', 'Whale', 'Trout', 'All of the above'], 'Whale'),
  mc('q4', 'أيّ مما يلي من الثدييات؟', ['القرش', 'الحوت', 'السلمون', 'كل ما سبق'], 'الحوت'),
  { id: 'q5', type: 'true-false', text: 'The Sun is a star.', options: ['True', 'False'], correctAnswer: 'True', explanation: '', points: 1 } as IQuestion,
  mc('q6', 'Plants make food by…', ['photosynthesis', 'respiration', 'digestion'], 'photosynthesis'),
  { id: 'q7', type: 'short-answer', text: 'اكتب اسم أكبر كوكب.', correctAnswer: 'المشتري', explanation: '', points: 1 } as IQuestion,
];
const ids = (qs: { id: string }[]) => qs.map((q) => q.id).join(',');
const key = (qs: IQuestion[]) => Object.fromEntries(qs.map((q) => [q.id, String(q.correctAnswer)]));

describe('examShuffle', () => {
  it('permutation: a permutation, fixed for a seed, different across seeds', () => {
    for (const n of [1, 2, 3, 7, 30]) expect([...permutation(n, 's')].sort((a, b) => a - b)).toEqual([...Array(n).keys()]);
    expect(permutation(10, 'att-1')).toEqual(permutation(10, 'att-1'));
    const distinct = new Set(Array.from({ length: 50 }, (_, i) => permutation(10, `att-${i}`).join(',')));
    expect(distinct.size).toBeGreaterThan(45);
  });

  it('the same attempt gets the same order every time (reload, resume); other attempts mostly differ', () => {
    const a = orderForAttempt(QUESTIONS, 'att-aaa');
    expect(orderForAttempt(QUESTIONS, 'att-aaa')).toEqual(a);
    const orders = new Set(Array.from({ length: 40 }, (_, i) => JSON.stringify(orderForAttempt(QUESTIONS, `att-${i}`).map((q) => [q.id, q.options]))));
    expect(orders.size).toBeGreaterThan(35);
  });

  it('never adds, drops or edits a question: same ids, texts, points, keys; choices are the same set', () => {
    for (let s = 0; s < 30; s++) {
      const out = orderForAttempt(QUESTIONS, `att-${s}`);
      expect(out.map((q) => q.id).sort()).toEqual(QUESTIONS.map((q) => q.id).sort());
      for (const q of out) {
        const orig = QUESTIONS.find((x) => x.id === q.id)!;
        expect({ ...q, options: undefined }).toEqual({ ...orig, options: undefined });
        expect([...(q.options ?? [])].sort()).toEqual([...(orig.options ?? [])].sort());
      }
    }
    // The stored questions are not changed in place.
    expect(QUESTIONS[0].options).toEqual(['50 °C', '100 °C', '150 °C', '200 °C']);
  });

  it('grading is the same in every order, in English and Arabic: right answers full marks, wrong answers zero', () => {
    const right = key(QUESTIONS);
    const wrong = { q1: '50 °C', q2: 'سائلة', q3: 'All of the above', q4: 'كل ما سبق', q5: 'False', q6: 'digestion', q7: 'زحل' };
    const base = totals(gradeAnswers(QUESTIONS, right));
    for (let s = 0; s < 30; s++) {
      const shown = orderForAttempt(QUESTIONS, `att-${s}`);
      // The student picks by the text they see; grading uses the stored questions, as the server does.
      const picked = Object.fromEntries(shown.map((q) => [q.id, q.options ? q.options.find((o) => o === right[q.id])! : right[q.id]]));
      expect(totals(gradeAnswers(QUESTIONS, picked))).toEqual(base);
      expect(totals(gradeAnswers(QUESTIONS, wrong)).totalPoints).toBe(0);
      // Grading the shown copy gives the same marks too (the key travels with the text, not the position).
      expect(totals(gradeAnswers(shown as IQuestion[], picked))).toEqual(base);
    }
  });

  it('true / false and two-choice lists never move; "all / none of the above" stays last (English and Arabic)', () => {
    for (let s = 0; s < 30; s++) {
      const out = orderForAttempt(QUESTIONS, `att-${s}`);
      expect(out.find((q) => q.id === 'q5')!.options).toEqual(['True', 'False']);
      expect(out.find((q) => q.id === 'q3')!.options!.at(-1)).toBe('All of the above');
      expect(out.find((q) => q.id === 'q4')!.options!.at(-1)).toBe('كل ما سبق');
    }
    expect(shuffleChoices(['x', 'y', 'z', 'None of these'], 's').at(-1)).toBe('None of these');
    expect(shuffleChoices(['أ', 'ب', 'ج', 'لا شيء مما سبق'], 's').at(-1)).toBe('لا شيء مما سبق');
  });

  it('choices that name other choices keep the list as written', () => {
    const keep = [
      ['A cat', 'A dog', 'Both A and B'], ['Red', 'Blue', 'A and B', 'Neither'], ['1', '2', '1 and 2'], ['قط', 'كلب', 'أ و ب'],
      ['قط', 'كلب', '(أ) و(ب)'], ['قط', 'كلب', 'كلاهما'], ['All of the above', 'Red', 'Blue'], ['Red', 'none of the above', 'Blue'],
      ['above 100', 'below 0', 'at 50'],
    ];
    for (const c of keep) for (let s = 0; s < 10; s++) expect(shuffleChoices(c, `s${s}`)).toBe(c);
  });

  it('ordinary Arabic choices still move (no false "أ و ب" match on words like أبيض)', () => {
    const c = ['أبيض', 'أبريل', 'أخضر', 'بوابة'];
    const seen = new Set(Array.from({ length: 20 }, (_, s) => shuffleChoices(c, `s${s}`).join('|')));
    expect(seen.size).toBeGreaterThan(5);
  });

  it('questions on one reading passage stay together and in order', () => {
    const P = { url: '/uploads/passage-1.png', alt: 'passage' };
    const qs = [mc('a', 'A', ['1', '2', '3'], '1'), mc('p1', 'P1', ['1', '2', '3'], '1', { passageImage: P }), mc('b', 'B', ['1', '2', '3'], '1'),
      mc('p2', 'P2', ['1', '2', '3'], '1', { passageImage: P }), mc('c', 'C', ['1', '2', '3'], '1'), mc('p3', 'P3', ['1', '2', '3'], '1', { passageImage: P })];
    for (let s = 0; s < 30; s++) {
      const order = ids(orderForAttempt(qs, `att-${s}`));
      expect(order).toMatch(/p1,p2,p3/);
    }
  });

  it('a test whose questions point at others by place keeps its question order (choices still move)', () => {
    const qs = [mc('a', 'Read the text.', ['1', '2', '3'], '1'), mc('b', 'In question 1, which word…', ['x', 'y', 'z'], 'x'), mc('c', 'C', ['1', '2', '3'], '1')];
    expect(pointsAtOtherQuestions(qs)).toBe(true);
    expect(pointsAtOtherQuestions([{ text: 'ارجع إلى السؤال السابق' }])).toBe(true);
    expect(pointsAtOtherQuestions([{ text: 'أجب عن السؤال ٣' }])).toBe(true);
    expect(pointsAtOtherQuestions([{ text: 'What is the question asking?' }])).toBe(false);
    for (let s = 0; s < 10; s++) expect(ids(orderForAttempt(qs, `att-${s}`))).toBe('a,b,c');
  });

  it('modes: nothing moves when both are off; only what is switched on moves', () => {
    expect(orderForAttempt(QUESTIONS, 'att-1', { questions: false, choices: false })).toEqual(QUESTIONS);
    const onlyQ = orderForAttempt(QUESTIONS, 'att-1', { questions: true, choices: false });
    for (const q of onlyQ) expect(q.options).toEqual(QUESTIONS.find((x) => x.id === q.id)!.options);
    expect(ids(orderForAttempt(QUESTIONS, 'att-1', { questions: false, choices: true }))).toBe(ids(QUESTIONS));
  });

  it('engine choice items move by option id (graded by id); ordering and matching are left to the engine', () => {
    const eq = { id: 'e1', type: 'engine', text: 'Pick', explanation: '', points: 1,
      engine: { type: 'mcq', language: 'en', options: [{ id: 'o1', text: 'one' }, { id: 'o2', text: 'two' }, { id: 'o3', text: 'three' }, { id: 'o4', text: 'four' }], answer_key: { correct: ['o2'], multi: false } } } as unknown as IQuestion;
    const ord = { id: 'e2', type: 'engine', text: 'Order', explanation: '', points: 1, engine: { type: 'ordering', language: 'en', options: [{ id: 'a', text: 'a' }, { id: 'b', text: 'b' }, { id: 'c', text: 'c' }], answer_key: { order: ['a', 'b', 'c'] } } } as unknown as IQuestion;
    const seen = new Set<string>();
    for (let s = 0; s < 20; s++) {
      const out = orderForAttempt([eq, ord], `att-${s}`, { questions: false, choices: true });
      seen.add(JSON.stringify((out[0].engine as any).options.map((o: any) => o.id)));
      expect(out[1]).toBe(ord);
      expect(totals(gradeAnswers([eq], { e1: 'o2' })).totalPoints).toBe(1);
    }
    expect(seen.size).toBeGreaterThan(3);
  });
});
