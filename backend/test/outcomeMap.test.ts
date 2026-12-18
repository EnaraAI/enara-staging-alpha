import { beforeEach, describe, expect, it, vi } from 'vitest';

// Outcome map (docs/tutor/OUTCOME_MAP_PLAN.md): pure unit tests (no Mongo, no network). The run is checked with in-memory stand-ins
// for its models, a fake embedding client and a fake AI caller.

const store = vi.hoisted(() => ({
  objectives: [] as Record<string, unknown>[],
  curricula: [] as Record<string, unknown>[],
  schools: [] as Record<string, unknown>[],
  decisions: [] as Record<string, unknown>[],
  linkWrites: [] as Record<string, unknown>[],
  decisionWrites: [] as Record<string, unknown>[],
  spent: 0,
}));
const chain = (rows: () => unknown[]) => {
  const c: Record<string, unknown> = {};
  for (const m of ['select', 'sort', 'limit']) c[m] = () => c;
  c.lean = () => Promise.resolve(rows());
  return c;
};
vi.mock('../src/models/LearningObjective', () => ({ LearningObjective: { find: () => chain(() => store.objectives) } }));
vi.mock('../src/models/Curriculum', () => ({ Curriculum: { find: () => chain(() => store.curricula) } }));
vi.mock('../src/models/Institution', () => ({ Institution: { find: () => chain(() => store.schools) } }));
vi.mock('../src/models/OutcomeLink', () => ({
  OUTCOME_FRAMEWORK: 'nafs2026',
  ObjectiveOutcomeLink: { updateOne: async (f: unknown, u: unknown) => { store.linkWrites.push({ f, u }); }, deleteMany: async () => ({}), find: () => chain(() => []) },
  OutcomeMapDecision: {
    find: () => chain(() => store.decisions),
    aggregate: async () => [{ usd: store.spent }],
    updateOne: async (f: unknown, u: unknown) => { store.decisionWrites.push({ f, u }); },
  },
  ItemSkillFlag: { aggregate: async () => [] },
}));
vi.mock('../src/services/engineV2', () => ({ engineV2: () => true }));

import { bandGrade, curriculumKeyOf, fromSaMoeCode, gradeFromLevel, nafsPlacement, nafsSubjectOf, normaliseText, objectiveText } from '../src/services/outcomeMap/scope';
import { pickFramework } from '../src/services/outcomeMap/pick';
import { DEFAULT_THRESHOLDS, cosine, decide, distribution, thresholds, weights } from '../src/services/outcomeMap/match';
import { AI_MAX_TOKENS, BudgetGuard, SYSTEM_PROMPT, budgetCapUsd, buildUserPrompt, estimateCallUsd, validateAiReply } from '../src/services/outcomeMap/aiStep';
import { answerCorrect, judgeItem, MIN_GROUP } from '../src/services/outcomeMap/qmatrix';
import { nafsCandidates, runOutcomeMap } from '../src/services/outcomeMap/run';
import type { EmbedClient } from '../src/examIntegrity/mishkat/embedClient';

describe('the switch', () => {
  it('outcomeMap is named-only (not part of "all")', async () => {
    const { engineV2 } = await vi.importActual<typeof import('../src/services/engineV2')>('../src/services/engineV2');
    const prev = process.env.ENARA_ENGINE_V2;
    try {
      process.env.ENARA_ENGINE_V2 = 'all';
      expect(engineV2('outcomeMap')).toBe(false);
      process.env.ENARA_ENGINE_V2 = 'panelContext,outcomeMap';
      expect(engineV2('outcomeMap')).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.ENARA_ENGINE_V2; else process.env.ENARA_ENGINE_V2 = prev;
    }
  });
});

describe('grade and subject mapping', () => {
  it('reads grades from levels in English, codes and Arabic', () => {
    expect(gradeFromLevel('G4')).toBe(4);
    expect(gradeFromLevel('9')).toBe(9);
    expect(gradeFromLevel('Grade 3')).toBe(3);
    expect(gradeFromLevel('الصف الثالث الابتدائي')).toBe(3);
    expect(gradeFromLevel('الصف السادس الابتدائي')).toBe(6);
    expect(gradeFromLevel('الصف الأول المتوسط')).toBe(7);
    expect(gradeFromLevel('الصف الثالث المتوسط')).toBe(9);
    expect(gradeFromLevel('الصف الثاني الثانوي')).toBe(11);
    expect(gradeFromLevel('الصف ٣')).toBeNull();
    expect(gradeFromLevel('A1')).toBeNull();
    expect(gradeFromLevel(undefined)).toBeNull();
  });
  it('reads the SA-MOE ENARA code', () => {
    expect(fromSaMoeCode([{ framework: 'SA-MOE', code: 'ENR-SA.MATH.G9.S1.U2.L3' }])).toEqual({ subject: 'MATH', grade: 9 });
    expect(fromSaMoeCode([{ framework: 'OTHER', code: 'ENR-SA.MATH.G9.S1.U2' }])).toBeNull();
  });
  it('maps subjects; Arabic language counts as NAFS reading, English does not', () => {
    expect(nafsSubjectOf('MATH')).toBe('math');
    expect(nafsSubjectOf('science')).toBe('science');
    expect(nafsSubjectOf('physics')).toBe('science');
    expect(nafsSubjectOf('ARB')).toBe('reading');
    expect(nafsSubjectOf('arabic')).toBe('reading');
    expect(nafsSubjectOf('ENG')).toBeNull();
    expect(nafsSubjectOf('SOC')).toBeNull();
  });
  it('places Saudi objectives for NAFS exactly as before; nothing is "outside"', () => {
    const o = { id: 'o1', title: 'جمع الأعداد', language: 'ar' as const };
    expect(nafsPlacement(o, { level: 'الصف الثالث الابتدائي', courseName: 'الرياضيات' }, {})).toEqual({ ok: true, grade: 3, nafsGrade: 3, subject: 'math' });
    expect(nafsPlacement(o, { level: 'الصف الأول المتوسط', courseName: 'الرياضيات' }, {})).toMatchObject({ ok: false, reason: 'grade_not_in_nafs' });
    expect(nafsPlacement(o, { level: 'الصف الأول المتوسط', courseName: 'الرياضيات' }, { gradeBands: true })).toEqual({ ok: true, grade: 7, nafsGrade: 9, subject: 'math' });
    expect(nafsPlacement(o, { level: 'الصف السادس الابتدائي', courseName: 'اللغة الإنجليزية' }, {})).toMatchObject({ ok: false, reason: 'subject_not_in_nafs' });
    expect(nafsPlacement(o, { courseName: 'الرياضيات' }, {})).toMatchObject({ ok: false, reason: 'no_grade' });
    // The picker: a Saudi school goes to nafs2026; a school elsewhere waits for its own list, never "not_saudi".
    expect(pickFramework(o, { level: 'الصف الثالث الابتدائي', courseName: 'الرياضيات' }, { country: 'SA' })).toEqual({ ok: true, framework: 'nafs2026', subject: 'math', level: '3', grade: 3, nafsGrade: 3, nafsSubject: 'math' });
    expect(pickFramework(o, { level: 'الصف الثالث الابتدائي', courseName: 'الرياضيات' }, { country: null })).toMatchObject({ ok: false, waiting: 'no_list_yet:unknown:math' });
    // An SA-MOE code makes it Saudi and gives grade and subject.
    expect(pickFramework({ ...o, curriculumCodes: [{ framework: 'SA-MOE', code: 'ENR-SA.SCI.G6.S1.U1.L1' }] }, null, {})).toMatchObject({ ok: true, framework: 'nafs2026', grade: 6, nafsGrade: 6, nafsSubject: 'science' });
    expect([bandGrade(1), bandGrade(5), bandGrade(8), bandGrade(10)]).toEqual([3, 6, 9, null]);
  });
  it('shares one key across schools with the same objective text; seeded curricula use their code', () => {
    const a = { id: 'a', institutionId: 's1', title: 'يُحدِّد القيمة المنزلية', language: 'ar' as const };
    const b = { id: 'b', institutionId: 's2', title: 'يحدد  القيمة المنزلية', language: 'ar' as const };
    const s = { nafsGrade: 3, subject: 'math' as const };
    expect(curriculumKeyOf(a, s)).toBe(curriculumKeyOf(b, s));
    expect(curriculumKeyOf(a, s)).toMatch(/^tx:g3:math:[0-9a-f]{24}$/);
    expect(curriculumKeyOf({ id: 'c', curriculumKey: 'sa-moe', level: 'G3', subjectKey: 'math', code: 'M1', title: 'x' }, s)).toBe('ck:sa-moe:G3:math:M1');
    expect(normaliseText('إِعْرَابُ')).toBe('اعراب');
  });
  it('compares the Arabic text when there is one', () => {
    expect(objectiveText({ id: 'x', title: 'Add numbers', language: 'en', translations: { ar: { title: 'جمع الأعداد' } } })).toBe('جمع الأعداد');
    expect(objectiveText({ id: 'x', title: 'جمع', description: 'جمع', language: 'ar' })).toBe('جمع');
  });
});

describe('match thresholds', () => {
  const t = DEFAULT_THRESHOLDS;
  it('applies a clear single outcome', () => {
    expect(decide([{ code: 'A', score: 0.91 }, { code: 'B', score: 0.86 }], t)).toEqual({ kind: 'clear', codes: ['A'], scores: [0.91] });
  });
  it('applies two outcomes when both are above HI and close', () => {
    expect(decide([{ code: 'A', score: 0.905 }, { code: 'B', score: 0.9 }, { code: 'C', score: 0.8 }], t)).toEqual({ kind: 'clear', codes: ['A', 'B'], scores: [0.905, 0.9] });
  });
  it('leaves a small margin or a middling top score unclear, and a low one unmatched', () => {
    expect(decide([{ code: 'A', score: 0.9 }, { code: 'B', score: 0.88 - 0.001 }], t)).toEqual({ kind: 'unclear', reason: 'small_margin' });
    expect(decide([{ code: 'A', score: 0.92 }, { code: 'B', score: 0.9 }], t)).toEqual({ kind: 'unclear', reason: 'small_margin' });
    expect(decide([{ code: 'A', score: 0.85 }, { code: 'B', score: 0.7 }], t)).toEqual({ kind: 'unclear', reason: 'below_hi' });
    expect(decide([{ code: 'A', score: 0.7 }], t)).toEqual({ kind: 'none', reason: 'no_close_outcome' });
    expect(decide([], t)).toEqual({ kind: 'none', reason: 'no_candidates' });
  });
  it('reads thresholds from env and refuses inconsistent ones', () => {
    expect(thresholds({ OUTCOME_MAP_HI: '0.9' } as NodeJS.ProcessEnv).hi).toBe(0.9);
    expect(thresholds({ OUTCOME_MAP_TWO_GAP: '0.05', OUTCOME_MAP_MARGIN: '0.02' } as NodeJS.ProcessEnv)).toEqual(DEFAULT_THRESHOLDS);
    expect(thresholds({ OUTCOME_MAP_HI: 'abc' } as NodeJS.ProcessEnv)).toEqual(DEFAULT_THRESHOLDS);
  });
  it('cosine, weights and the distribution summary', () => {
    expect(cosine([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosine([1, 0], [0, 1])).toBeCloseTo(0);
    expect([weights(1), weights(2)]).toEqual([1, 0.5]);
    const d = distribution([[{ code: 'A', score: 0.9 }, { code: 'B', score: 0.8 }], [{ code: 'A', score: 0.81 }]]);
    expect(d.n).toBe(2);
    expect(d.top1.max).toBe(0.9);
    expect(d.margin.median).toBe(0.1);
  });
});

describe('budget guard', () => {
  it('estimates input as chars / 3 plus the whole output budget', () => {
    expect(estimateCallUsd('a'.repeat(300), '', 150, { input: 1, output: 4 })).toBeCloseTo((100 * 1 + 150 * 4) / 1e6);
  });
  it('stops before a call that would exceed the cap', () => {
    const g = new BudgetGuard(0.001, 0.0006);
    expect(g.allows(0.0004)).toBe(true);
    g.record(0.0004);
    expect(g.allows(0.0000001)).toBe(false);
    expect(g.remainingUsd).toBe(0);
  });
  it('defaults to a $1 cap and reads OUTCOME_MAP_AI_BUDGET_USD', () => {
    expect(budgetCapUsd({} as NodeJS.ProcessEnv)).toBe(1);
    expect(budgetCapUsd({ OUTCOME_MAP_AI_BUDGET_USD: '0.25' } as NodeJS.ProcessEnv)).toBe(0.25);
    expect(budgetCapUsd({ OUTCOME_MAP_AI_BUDGET_USD: '-1' } as NodeJS.ProcessEnv)).toBe(1);
  });
});

describe('AI answer validation', () => {
  const cands = ['3-4-1-1-1', '3-4-1-1-2', '3-4-1-2-1'];
  it('accepts candidate codes with enough confidence', () => {
    expect(validateAiReply('```json\n{"codes":["3-4-1-1-2"],"confidence":0.8}\n```', cands)).toEqual({ ok: true, codes: ['3-4-1-1-2'], confidence: 0.8 });
  });
  it('refuses codes outside the candidates, more than two, low confidence, empty and unreadable replies', () => {
    expect(validateAiReply('{"codes":["9-9-9-9-9"],"confidence":0.9}', cands)).toEqual({ ok: false, reason: 'invalid_code' });
    expect(validateAiReply('{"codes":["3-4-1-1-1","3-4-1-1-2","3-4-1-2-1"],"confidence":0.9}', cands)).toEqual({ ok: false, reason: 'invalid_code' });
    expect(validateAiReply('{"codes":["3-4-1-1-1"],"confidence":0.4}', cands)).toEqual({ ok: false, reason: 'low_confidence' });
    expect(validateAiReply('{"codes":[],"confidence":0.9}', cands)).toEqual({ ok: false, reason: 'no_fitting_outcome' });
    expect(validateAiReply('no json here', cands)).toEqual({ ok: false, reason: 'unreadable' });
    expect(validateAiReply('{"codes":"3-4-1-1-1","confidence":0.9}', cands)).toEqual({ ok: false, reason: 'unreadable' });
  });
  it('shows at most five candidates', () => {
    const p = buildUserPrompt('هدف', Array.from({ length: 8 }, (_, i) => ({ code: `3-4-1-1-${i + 1}`, text: 'نص' })));
    expect(p.match(/^- /gm)?.length).toBe(5);
  });
});

describe('Q-matrix flag rule', () => {
  const answers = (nHigh: number, accHigh: number, nLow: number, accLow: number) => [
    ...Array.from({ length: nHigh }, (_, i) => ({ mastery: 0.9, correct: i < Math.round(nHigh * accHigh) })),
    ...Array.from({ length: nLow }, (_, i) => ({ mastery: 0.2, correct: i < Math.round(nLow * accLow) })),
  ];
  it('does not judge an item with too few answers', () => {
    expect(judgeItem(answers(10, 0.1, 10, 0.1), 30)).toMatchObject({ judged: false, why: 'too_few_answers' });
    expect(judgeItem(answers(MIN_GROUP - 1, 0.9, 30, 0.2), 30)).toMatchObject({ judged: false, why: 'too_few_per_group' });
  });
  it('flags when high-mastery learners mostly fail', () => {
    expect(judgeItem(answers(20, 0.2, 20, 0.1), 30)).toMatchObject({ judged: true, flag: 'masters_fail' });
  });
  it('flags when high-mastery learners do no better than low-mastery learners', () => {
    expect(judgeItem(answers(20, 0.6, 20, 0.6), 30)).toMatchObject({ judged: true, flag: 'no_mastery_gap', stats: { n: 40, nHigh: 20, nLow: 20, accHigh: 0.6, accLow: 0.6 } });
  });
  it('does not flag an item that separates learners', () => {
    expect(judgeItem(answers(20, 0.85, 20, 0.3), 30)).toMatchObject({ judged: true, flag: null });
  });
  it('reads right or wrong from points when graded with points', () => {
    expect(answerCorrect({ isCorrect: false, points: 2, maxPoints: 3 })).toBe(true);
    expect(answerCorrect({ isCorrect: true })).toBe(true);
    expect(answerCorrect({})).toBeNull();
  });
});

describe('the run (in-memory models, fake embeddings and AI)', () => {
  // A fake embedder: the objective text names the outcome code(s) it should sit closest to, e.g. "near:3-4-1-1-1".
  const cands = nafsCandidates('math', 3);
  const codeIdx = new Map(cands.map((c, i) => [c.passage, i]));
  const dim = cands.length + 1;
  const vec = (weightsByIdx: Record<number, number>) => { const v = new Float32Array(dim); v[dim - 1] = 1; for (const [i, w] of Object.entries(weightsByIdx)) v[Number(i)] = w; return v; };
  const fakeEmbed: EmbedClient = {
    model: 'fake-e5',
    embed: async (texts) => texts.map((t) => {
      if (codeIdx.has(t)) return vec({ [codeIdx.get(t)!]: 1 });
      const m = [...t.matchAll(/near:(\S+?)@([\d.]+)/g)];
      return vec(Object.fromEntries(m.map((x) => [cands.findIndex((c) => c.code === x[1]), Number(x[2])])));
    }),
  };
  const obj = (id: string, title: string) => ({ id, institutionId: 'SA1', curriculumId: 'CUR1', title, language: 'ar' });

  beforeEach(() => {
    Object.assign(store, { objectives: [], curricula: [{ id: 'CUR1', level: 'الصف الثالث الابتدائي', courseName: 'الرياضيات' }], schools: [{ id: 'SA1', country: 'SA' }], decisions: [], linkWrites: [], decisionWrites: [], spent: 0 });
  });

  it('a dry run writes nothing and never calls the AI, but estimates the AI cost', async () => {
    // clear: the same direction as one outcome; unclear: half-way between two.
    store.objectives = [obj('o1', 'near:3-4-1-1-1@1'), obj('o2', 'near:3-4-1-1-1@1 near:3-4-1-1-2@1'), obj('o3', 'نص')];
    const ai = vi.fn();
    const r = await runOutcomeMap({ dryRun: true, useAi: true }, { embed: fakeEmbed, ai, prices: { input: 1, output: 4 } });
    expect(ai).not.toHaveBeenCalled();
    expect(store.linkWrites).toEqual([]);
    expect(store.decisionWrites).toEqual([]);
    expect(r.appliedByEmbedding).toBe(1);
    expect(r.unclear).toBe(1);
    expect(r.noCloseOutcome).toBe(1);
    expect(r.ai.status).toBe('dry_run_not_called');
    expect(r.ai.wouldSend).toBe(1);
    expect(r.ai.estimatedAllUsd).toBeGreaterThan(0);
  });

  it('applies clear links, sends unclear ones to AI and stops before the cap', async () => {
    store.objectives = [obj('o1', 'near:3-4-1-1-1@1'), obj('u1', 'near:3-4-1-1-1@1 near:3-4-1-1-2@1 a'), obj('u2', 'near:3-4-1-1-1@1 near:3-4-1-1-2@1 b')];
    const user = buildUserPrompt('near:3-4-1-1-1@1 near:3-4-1-1-2@1 a', cands.slice(0, 5));
    const est = estimateCallUsd(SYSTEM_PROMPT, user, AI_MAX_TOKENS, { input: 1, output: 4 });
    // Room for one call only: the spend so far leaves 1.5 estimates.
    store.spent = 1 - est * 1.5;
    const ai = vi.fn(async () => ({ text: '{"codes":["3-4-1-1-2"],"confidence":0.9}', inputTokens: 1000, outputTokens: 150, model: 'ds' }));
    const r = await runOutcomeMap({ dryRun: false, useAi: true }, { embed: fakeEmbed, ai, prices: { input: 1, output: 4 }, env: {} as NodeJS.ProcessEnv });
    expect(r.appliedByEmbedding).toBe(1);
    expect(ai).toHaveBeenCalledTimes(1);
    expect(r.appliedByAi).toBe(1);
    expect(r.notSentBudget).toBe(1);
    expect(r.ai.status).toBe('stopped_at_cap');
    expect(r.ai.actualUsd).toBeCloseTo((1000 * 1 + 150 * 4) / 1e6);
    expect(store.linkWrites.length).toBe(2);
  });

  it('counts objectives without a list yet as waiting, with reasons (never "outside")', async () => {
    store.schools = [{ id: 'SA1', country: 'EG' }];
    store.objectives = [obj('o1', 'near:3-4-1-1-1@1')];
    const r = await runOutcomeMap({}, { embed: fakeEmbed });
    expect(r.waiting).toEqual({ 'no_list_yet:eg-national:math': 1 });
    expect(r.skipped).toEqual({});
    store.schools = [{ id: 'SA1', country: 'SA' }];
    store.curricula = [{ id: 'CUR1', level: 'الصف الأول المتوسط', courseName: 'الرياضيات' }];
    const r2 = await runOutcomeMap({}, { embed: fakeEmbed });
    expect(r2.waiting).toEqual({ 'no_list_yet:nafs2026:math:g7': 1 });
  });
});
