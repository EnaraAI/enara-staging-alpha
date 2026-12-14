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

// ---------- step 5: mcq_copying pooled over the class's tests (runMcq.ts)
import { MCQ_CONFIG, mcqReason, poolExam, type PoolTest } from '../src/examIntegrity/mishkat/runMcq';

/** A class of 12 over two 12-question tests: each pupil right with their own ability, wrong answers spread over the 3 wrong options;
 * pupils s1 and s2 sit together and hand in the same sheet. */
function classTests(copy = true): PoolTest[] {
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const opts = ['A', 'B', 'C', 'D'];
  return [1, 2].map((t) => {
    const questions = Array.from({ length: 12 }, (_, i) => ({ id: `q${i + 1}`, type: 'multiple-choice', options: opts, correctAnswer: opts[(i + t) % 4] }));
    const attempts = Array.from({ length: 12 }, (_, s) => {
      const ability = 0.35 + (s % 6) * 0.1;
      return { id: `att-${t}-${s}`, studentId: `s${s}`, assessmentId: `AS${t}`, assignmentId: `ASG${t}`, submittedAt: new Date(2026, 11, t, 9, s),
        answers: questions.map((q) => ({ questionId: q.id, studentAnswer: rnd() < ability ? String(q.correctAnswer) : opts.filter((o) => o !== q.correctAnswer)[Math.floor(rnd() * 3)] })) };
    });
    if (copy) attempts[2].answers = attempts[1].answers.map((a) => ({ ...a }));
    // A short-answer question is never pooled.
    questions.push({ id: 'w1', type: 'short-answer', options: [], correctAnswer: '24' } as never);
    return { assignmentId: `ASG${t}`, assessmentId: `AS${t}`, title: `Test ${t}`, subject: 'Maths', at: new Date(2026, 11, t), questions, attempts };
  });
}

describe('mcq_copying pooled over tests', () => {
  it('pools the multiple-choice questions of every test, each pupil once per test, and keeps their latest attempt', () => {
    const tests = classTests();
    tests[1].attempts.push({ ...tests[1].attempts[0], id: 'att-2-0-retake', submittedAt: new Date(2026, 11, 3) });
    const exam = poolExam(tests);
    expect(exam.items).toHaveLength(24);
    expect(exam.items.every((i) => !i.endsWith(':w1'))).toBe(true);
    expect(exam.students).toHaveLength(12);
    expect(exam.latest.get('s0')!.id).toBe('att-2-0-retake');
    expect(exam.latest.get('s5')!.id).toBe('att-2-5');
  });
  it('the copying pair is raised high, nobody else; without copying nobody is', () => {
    const flagged = mcqPairs(poolExam(classTests()), MCQ_CONFIG.thresholds).filter((p) => p.strength);
    expect(flagged.map((p) => [p.a, p.b, p.strength])).toEqual([['s1', 's2', 'high']]);
    expect(mcqPairs(poolExam(classTests(false)), MCQ_CONFIG.thresholds).filter((p) => p.strength)).toEqual([]);
  });
  it('one test alone is too short to judge (fewer than 20 questions)', () => {
    expect(poolExam(classTests().slice(0, 1)).items.length).toBeLessThan(MCQ_CONFIG.minQuestions);
  });
  it('gives the reason in fusha and English, never naming the classmate', () => {
    const r = mcqReason(7, 24, 2, 3e-6);
    expect(r.ar).toBe('تطابقت إجاباته الخاطئة مع إجابات أحد زملاء الصف في 7 أسئلة من أصل 24 سؤالًا من أسئلة الاختيار من متعدد التي أجاب عنها كلاهما، في آخر اختبارين للصف. واحتمال حدوث هذا التطابق مصادفةً أقل من 1 في 100,000.');
    expect(r.en).toBe("Gave the same wrong answer as a classmate on 7 of the 24 multiple-choice questions both answered in the class's last 2 tests. The chance of this by coincidence is below 1 in 100,000.");
    expect(mcqReason(12, 40, 4, 5e-4).ar).toContain('في 12 سؤالًا من أصل 40 سؤالًا');
    expect(mcqReason(12, 40, 4, 5e-4).ar).toContain('في آخر 4 اختبارات للصف');
    expect(mcqReason(5, 22, 1, 5e-4).en).toContain('in this test');
  });
});
