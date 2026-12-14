// Anti-cheating track B detectors (backend/src/examIntegrity/mishkat/): pure functions, measured in docs/lms/ANTI_CHEAT_ACCURACY.md.
import { describe, expect, it } from 'vitest';
import { normalizeText, sentences, wordCount, words } from '../src/examIntegrity/mishkat/text';
import { comparePairs, levelOf, sharedMaterial, type SimAnswer } from '../src/examIntegrity/mishkat/similarity';
import { mcqPairs, poissonBinomialTail, type McqExamInput } from '../src/examIntegrity/mishkat/mcqCopying';

describe('Arabic normalisation', () => {
  it('folds alef forms, taa marbuta, alef maqsura, diacritics, tatweel and Arabic-Indic digits', () => {
    expect(normalizeText('أَحْمَدُ إلى آخِرِ المدرســة ٣')).toBe(normalizeText('احمد الي اخر المدرسه 3'));
    expect(normalizeText('مَدْرَسَة')).toBe('مدرسه');
  });
  it('light stemming lets "the school" and "and in the school" share a word', () => {
    expect(words('المدرسة')).toEqual(words('وبالمدرسة'));
  });
  it('counts words and splits sentences on Arabic and Latin punctuation', () => {
    expect(wordCount('ذهب الولد إلى المدرسة.')).toBe(4);
    const s = sentences('ذهب الولد إلى المدرسة مبكرا اليوم؟ ثم عاد إلى البيت بعد الظهر. The end of the long day came.');
    expect(s.length).toBe(3);
  });
});

describe('poissonBinomialTail', () => {
  it('matches the binomial when every chance is the same', () => {
    // P(X >= 2) for 3 fair coins = 4/8
    expect(poissonBinomialTail([0.5, 0.5, 0.5], 2)).toBeCloseTo(0.5, 10);
    expect(poissonBinomialTail([0.2, 0.2], 0)).toBe(1);
    expect(poissonBinomialTail([0.2, 0.2], 3)).toBe(0);
  });
});

function seeded(seed: number) { let x = seed; return () => { x = (x * 1103515245 + 12345) % 2 ** 31; return x / 2 ** 31; }; }

describe('mcq_copying', () => {
  const items = Array.from({ length: 30 }, (_, i) => `q${i}`);
  const correct = Object.fromEntries(items.map((q) => [q, 'A']));
  const rnd = seeded(7);
  const students = Array.from({ length: 25 }, (_, s) => ({
    id: `s${s}`,
    answers: Object.fromEntries(items.map((q) => [q, rnd() < 0.55 ? 'A' : ['B', 'C', 'D'][Math.floor(rnd() * 3)]])),
  }));
  // s1 copies s0 completely
  students[1].answers = { ...students[0].answers };
  const exam: McqExamInput = { items, correct, options: 4, students };
  const t = { alpha: 1, model: 'joint' as const, levels: [{ strength: 'high' as const, minSame: 5, maxP: 1e-4 }, { strength: 'medium' as const, minSame: 4, maxP: 1e-3 }] };

  it('raises a full copy and nobody else in a random class', () => {
    const pairs = mcqPairs(exam, t);
    const raised = pairs.filter((p) => p.strength);
    expect(raised.map((p) => [p.a, p.b])).toEqual([['s0', 's1']]);
    expect(raised[0].strength).toBe('high');
    expect(raised[0].sameWrong).toBeGreaterThanOrEqual(5);
  });
  it('a wrong option everyone picks is not evidence', () => {
    const all = students.map((s) => ({ ...s, answers: { ...s.answers, q0: 'B', q1: 'B' } }));
    const pairs = mcqPairs({ ...exam, students: all.slice(2) }, t);
    expect(pairs.filter((p) => p.strength)).toEqual([]);
  });
});

describe('semantic_similarity', () => {
  const unit = (v: number[]) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
  const rnd = seeded(3);
  const base = Array.from({ length: 16 }, () => rnd());
  // a class of 12 answers on the same topic: shared direction plus each student's own direction
  const answers: SimAnswer[] = Array.from({ length: 12 }, (_, i) => ({
    id: `a${i}`, studentId: `s${i}`,
    text: `الطالب رقم ${i} يكتب جوابا خاصا به عن الموضوع ويذكر أفكارا مختلفة ${'كلمة'.repeat(1)} ${i * 7} ${i * 13}`,
    vec: unit(base.map((b) => b + 0.6 * (rnd() - 0.5))),
  }));
  // a11 is a reworded copy of a0: almost the same vector
  answers[11] = { ...answers[11], text: answers[0].text.replace('يكتب', 'يدون'), vec: unit((answers[0].vec as number[]).map((x) => x + 0.01 * (rnd() - 0.5))) };
  it('the copied pair stands out on every feature', () => {
    const t = { rareWeight: 0.25, bands: [{ minWords: 5, high: 0.1 }] };
    const pairs = comparePairs(answers, sharedMaterial(['ما رأيك في الموضوع؟']), t);
    const top = [...pairs].sort((x, y) => y.score - x.score)[0];
    expect([top.a, top.b].sort()).toEqual(['a0', 'a11']);
    expect(top.margin).toBeGreaterThan(0);
    expect(top.strength).toBe('high');
    for (const p of pairs) if (p !== top) { expect(p.excess).toBeLessThan(top.excess); expect(p.strength).toBeNull(); }
  });
  it('picks the band of the shorter answer; no band means no flag', () => {
    const t = { rareWeight: 0.25, bands: [{ minWords: 15, maxWords: 39, high: 0.4, medium: 0.3 }, { minWords: 40, high: 0.1 }] };
    expect(levelOf(0.35, 20, t)).toBe('medium');
    expect(levelOf(0.45, 20, t)).toBe('high');
    expect(levelOf(0.2, 60, t)).toBe('high');
    expect(levelOf(5, 10, t)).toBeNull();
  });
  it('never compares a student with themself and needs 4 answers', () => {
    const t = { rareWeight: 0.25, bands: [] };
    expect(comparePairs(answers.slice(0, 3), sharedMaterial([]), t)).toEqual([]);
    const same = answers.map((a) => ({ ...a, studentId: 'one' }));
    expect(comparePairs(same, sharedMaterial([]), t)).toEqual([]);
  });
});
