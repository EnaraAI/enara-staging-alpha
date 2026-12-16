import { readFileSync } from 'fs';
import { join } from 'path';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Marks on the school's education-system rubric (switch LMS_MISHKAT_SYSTEM_RUBRIC, off by default; grading-engine/systemRubric.ts).
// 1. The fixed mapping alone (pure): r3's traits -> the 4 common criteria -> each system; short-answer marks -> content; edge levels.
// 2. The short-answer calls: the per-point cutoff (default) and the answer-key wording (sub-switch), with the Mishkat service stubbed.
// 3. The switch off: no school lookup, one call, no view (today's grade). The flags-file guard.
// 4. The teacher's page in Arabic and English. 5. The real grading run (processAttempt) on an in-memory MongoDB.
// No network, no model.

vi.mock('../../src/services/aiJson', () => ({
  askForJson: vi.fn(async () => { throw Object.assign(new Error('AI unavailable'), { code: 'AI_UNAVAILABLE' }); }),
  isAiConfigured: () => false,
}));

const S = await import('../../src/assessment/grading-engine/systemRubric');
const { gradeOpenAnswer } = await import('../../src/assessment/grading-engine/open');
const { rubricFor } = await import('../../src/assessment/rubrics/templates');
type Res = import('../../src/assessment/grading-engine/mishkat7b/client').Mishkat7bResult;

const SWITCH = 'LMS_MISHKAT_SYSTEM_RUBRIC';
const SUB = 'LMS_MISHKAT_SYSTEM_RUBRIC_ANSWER_KEY';
const two = (points: number) => ({ points, max: 2 });
const traits = (t: number, g: number, v: number, o: number, m?: number) => ({ task_completion: two(t), grammar_accuracy: two(g), vocabulary_range: two(v), organisation: two(o), ...(m === undefined ? {} : { mechanics: two(m) }) });

describe('the switches', () => {
  it('off unless "true"; the answer-key sub-switch needs the main switch', () => {
    expect(S.SYSTEM_RUBRIC_SWITCH).toBe(SWITCH);
    expect(S.ANSWER_KEY_SWITCH).toBe(SUB);
    expect(S.systemRubricOn({})).toBe(false);
    for (const v of ['false', '1', 'yes', '']) expect(S.systemRubricOn({ [SWITCH]: v })).toBe(false);
    expect(S.systemRubricOn({ [SWITCH]: ' TRUE ' })).toBe(true);
    expect(S.answerKeyOn({ [SUB]: 'true' })).toBe(false);
    expect(S.answerKeyOn({ [SWITCH]: 'true' })).toBe(false);
    expect(S.answerKeyOn({ [SWITCH]: 'true', [SUB]: 'true' })).toBe(true);
  });
  it('off on lms-test: neither switch is in deploy/lms-test.flags.json; the main switch is on only in the E2E stack (scenario 85)', () => {
    const flags = readFileSync(join(__dirname, '../../../deploy/lms-test.flags.json'), 'utf8');
    expect(flags).not.toContain(SWITCH); // also covers the sub-switch, whose name starts with it
    expect(flags).not.toContain('SYSTEM_RUBRIC');
    const compose = readFileSync(join(__dirname, '../../../e2e/docker-compose.yml'), 'utf8');
    expect(compose).toMatch(/LMS_MISHKAT_SYSTEM_RUBRIC: "true"/);
    expect(compose).not.toMatch(/LMS_MISHKAT_SYSTEM_RUBRIC_ANSWER_KEY:/);
  });
});

describe('the school\'s system', () => {
  it('from the country: Qatar CAST, Egypt, Saudi Arabia, Bahrain, Morocco, Lebanon, Algeria (any case, spaces)', () => {
    const want: Record<string, string> = { QA: 'qa_cast', EG: 'eg', SA: 'sa', BH: 'bh', MA: 'ma', LB: 'lb', DZ: 'dz' };
    for (const [c, sys] of Object.entries(want)) {
      expect(S.systemOfSchool({ id: 'x', country: c }, {})).toBe(sys);
      expect(S.systemOfSchool({ id: 'x', country: ` ${c.toLowerCase()} ` }, {})).toBe(sys);
    }
  });
  it('unknown: another country, none, no school -> null (today\'s behaviour)', () => {
    for (const c of ['AE', 'JO', 'GB', '', undefined, null, 'toString', '__proto__']) expect(S.systemOfSchool({ id: 'x', country: c as never }, {})).toBeNull();
    expect(S.systemOfSchool(null, {})).toBeNull();
    expect(S.systemOfSchool(undefined, {})).toBeNull();
  });
  it('a Saudi pack school with no country is the Saudi system; a country we map wins', () => {
    const env = { LMS_SA_PACK_SCHOOLS: 'SA-RIYADH-DEMO,SA-JEDDAH-WAAD' };
    expect(S.systemOfSchool({ id: 'SA-RIYADH-DEMO' }, env)).toBe('sa');
    expect(S.systemOfSchool({ id: 'SA-RIYADH-DEMO', country: 'QA' }, env)).toBe('qa_cast');
    expect(S.systemOfSchool({ id: 'LT-SCHOOL-A' }, env)).toBeNull();
  });
});

describe('r3\'s traits -> the 4 common criteria (fixed)', () => {
  it('content = task (never relevance), organisation = organisation, language = mean(grammar, vocabulary) half up, mechanics = mechanics', () => {
    expect(S.traitsToCommon(traits(2, 2, 2, 2, 2))).toEqual({ content: 2, organisation: 2, language: 2, mechanics: 2 });
    expect(S.traitsToCommon(traits(0, 0, 0, 0, 0))).toEqual({ content: 0, organisation: 0, language: 0, mechanics: 0 });
    expect(S.traitsToCommon(traits(1, 1, 2, 0, 1))).toEqual({ content: 1, organisation: 0, language: 2, mechanics: 1 }); // 1.5 -> 2
    expect(S.traitsToCommon(traits(2, 0, 1, 1, 0))).toEqual({ content: 2, organisation: 1, language: 1, mechanics: 0 }); // 0.5 -> 1
    expect(S.traitsToCommon(traits(0, 2, 1, 2, 2))).toEqual({ content: 0, organisation: 2, language: 2, mechanics: 2 }); // content is the task trait only
  });
  it('edge cases: mechanics absent (spoken), one of grammar/vocabulary absent, out-of-range points clamped', () => {
    expect(S.traitsToCommon(traits(2, 1, 1, 1))).toEqual({ content: 2, organisation: 1, language: 1 });
    expect(S.traitsToCommon({ task_completion: two(1), organisation: two(1), vocabulary_range: two(2) })).toEqual({ content: 1, organisation: 1, language: 2 });
    expect(S.traitsToCommon({ ...traits(2, 2, 2, 2, 2), task_completion: { points: 7, max: 2 }, organisation: { points: -1, max: 2 } })).toEqual({ content: 2, organisation: 0, language: 2, mechanics: 2 });
  });
  it('not r3\'s essay rubric -> null: task or organisation missing, no grammar and no vocabulary, or a scale other than 0-2', () => {
    expect(S.traitsToCommon({ organisation: two(1), grammar_accuracy: two(1) })).toBeNull();
    expect(S.traitsToCommon({ task_completion: two(1), grammar_accuracy: two(1) })).toBeNull();
    expect(S.traitsToCommon({ task_completion: two(1), organisation: two(1), mechanics: two(1) })).toBeNull();
    expect(S.traitsToCommon({ ...traits(1, 1, 1, 1, 1), task_completion: { points: 1, max: 4 } })).toBeNull();
    expect(S.traitsToCommon({ point_1: { points: 1, max: 1 }, reasoning: two(2) })).toBeNull();
  });
});

describe('the 4 -> each system\'s criteria and weights', () => {
  const all = (l: number) => ({ content: l, organisation: l, language: l, mechanics: l });
  it('every system: top marks 100%, bottom marks 0%, criteria at 0-2', () => {
    for (const sys of S.SYSTEM_IDS) {
      expect(S.essayView(sys, all(2)).percent).toBe(100);
      expect(S.essayView(sys, all(0)).percent).toBe(0);
      expect(S.essayView(sys, all(1)).percent).toBe(50);
      for (const c of S.essayView(sys, all(1)).criteria) expect(c).toMatchObject({ level: 1, max: 2 });
    }
  });
  it('Qatar CAST: task completion (2 points), organization (5), grammar + vocabulary + style (15), mechanics (5); development left out; CAST bands', () => {
    const v = S.essayView('qa_cast', { content: 2, organisation: 1, language: 1, mechanics: 0 });
    expect(v.criteria).toEqual([
      { code: 'cast_task', level: 2, max: 2, weight: 2 },
      { code: 'cast_organization', level: 1, max: 2, weight: 5, scaleMax: 5, band: [2, 3] },
      { code: 'cast_language', level: 1, max: 2, weight: 15, scaleMax: 5, band: [2, 3] },
      { code: 'cast_mechanics', level: 0, max: 2, weight: 5, scaleMax: 5, band: [0, 1] },
    ]);
    expect(v.percent).toBe(Math.round((100 * (2 * 1 + 5 * 0.5 + 15 * 0.5 + 5 * 0)) / 27)); // 44
    expect(v.percent).toBe(44);
    expect(S.essayView('qa_cast', { content: 0, organisation: 2, language: 2, mechanics: 2 }).percent).toBe(Math.round((100 * 25) / 27)); // 93
    expect(S.castBand(2, 5)).toEqual([4, 5]);
    expect(S.SYSTEMS.qa_cast.essay.reduce((n, c) => n + c.weight, 0)).toBe(27);
    // No CAST criterion is "relevance": content is r3's task trait.
    expect(S.SYSTEMS.qa_cast.essay.map((c) => c.code).join(',')).not.toMatch(/relevance|development/);
  });
  it('Egypt, Saudi Arabia, Bahrain, Morocco, Lebanon, Algeria: the 4 common criteria at equal weight', () => {
    for (const sys of ['eg', 'sa', 'bh', 'ma', 'lb', 'dz'] as const) {
      const v = S.essayView(sys, { content: 2, organisation: 1, language: 1, mechanics: 0 });
      expect(v.criteria).toEqual([
        { code: 'content', level: 2, max: 2, weight: 1 }, { code: 'organisation', level: 1, max: 2, weight: 1 },
        { code: 'language', level: 1, max: 2, weight: 1 }, { code: 'mechanics', level: 0, max: 2, weight: 1 },
      ]);
      expect(v.percent).toBe(50);
      expect(S.SYSTEMS[sys].weights).toBe('equal');
    }
  });
  it('mechanics absent: left out of the criteria and of the total', () => {
    expect(S.essayView('eg', { content: 2, organisation: 2, language: 1 })).toMatchObject({ percent: 83, criteria: [{ code: 'content' }, { code: 'organisation' }, { code: 'language' }] });
    expect(S.essayView('qa_cast', { content: 2, organisation: 2, language: 2 }).percent).toBe(100);
  });
});

describe('short answers: the mark out of 5 -> content (edges 1.5 / 3.5)', () => {
  it('the edges', () => {
    for (const [m, c] of [[0, 0], [1, 0], [1.5, 0], [1.51, 1], [2.5, 1], [3.5, 1], [3.51, 2], [5, 2]] as const) expect(S.markToContent(m)).toBe(c);
  });
  it('every system marks short answers against the answer key', () => {
    for (const sys of S.SYSTEM_IDS) {
      expect(S.shortAnswerView(sys, 5 / 3, 'points')).toEqual({ system: sys, kind: 'short_answer', method: 'points', common: { content: 1 }, criteria: [{ code: 'answer_key', level: 1, max: 2, weight: 1 }], percent: 33, mark: 1.67, markMax: 5 });
    }
    expect(S.shortAnswerView('eg', 9, 'answer_key')).toMatchObject({ mark: 5, percent: 100, common: { content: 2 } });
    expect(S.shortAnswerView('eg', -1, 'answer_key')).toMatchObject({ mark: 0, percent: 0, common: { content: 0 } });
  });
});

describe('the view of one graded answer (final criteria)', () => {
  const crit = (o: Record<string, [number, number]>) => Object.entries(o).map(([code, [points, max]]) => ({ code, points, max }));
  it('essay: from r3\'s traits', () => {
    const v = S.systemViewFor('dz', { type: 'essay' }, crit({ task_completion: [2, 2], grammar_accuracy: [1, 2], vocabulary_range: [1, 2], organisation: [2, 2], mechanics: [1, 2] }));
    expect(v).toMatchObject({ system: 'dz', kind: 'essay', common: { content: 2, organisation: 2, language: 1, mechanics: 1 }, percent: 75 });
  });
  it('short answer: the share of points credited; the answer-key mark when there is one; other criteria ignored', () => {
    const c = crit({ point_1: [1, 1], point_2: [0, 1], point_3: [1, 1], accuracy_vs_source: [2, 2], structure: [1, 1] });
    expect(S.systemViewFor('eg', { type: 'short_answer' }, c)).toMatchObject({ method: 'points', mark: 3.33, common: { content: 1 } });
    expect(S.systemViewFor('eg', { type: 'short_answer' }, c, 5)).toMatchObject({ method: 'answer_key', mark: 5, common: { content: 2 } });
    expect(S.systemViewFor('eg', { type: 'short_answer' }, c, null)).toMatchObject({ method: 'points' });
  });
  it('no view: a science essay, a language short answer (no answer key), maths, no criteria', () => {
    expect(S.systemViewFor('sa', { type: 'essay' }, crit({ point_1: [1, 1], reasoning: [2, 2], terminology: [1, 1] }))).toBeNull();
    expect(S.systemViewFor('sa', { type: 'short_answer' }, crit({ task_completion: [2, 2], grammar_accuracy: [1, 1], mechanics: [1, 1] }))).toBeNull();
    expect(S.systemViewFor('sa', { type: 'math_steps' }, crit({ method_choice: [2, 2] }))).toBeNull();
    expect(S.systemViewFor('sa', { type: 'essay' }, [])).toBeNull();
  });
});

describe('short answers: the per-point cutoff (default) and the answer-key wording (sub-switch)', () => {
  const ok = (criteria: { id: string; level: number | null; confidence: number; reason?: string }[]): Res => ({ status: 'ok', version: 'mishkat-allam-r3-abc1234', criteria: criteria.map((c) => ({ reason: '', ...c })) });
  const down: Res = { status: 'unavailable', reason: 'timeout' };
  it('P(point) = confidence at level 1, else 1 - confidence; present at P >= 0.52 (the cutoff edge included)', () => {
    expect(S.POINT_CUTOFF).toBe(0.52);
    expect(S.pointVerdict(ok([{ id: 'point_1', level: 1, confidence: 0.9, reason: 'مذكورة' }]), 'point_3')).toEqual({ id: 'point_3', level: 1, confidence: 0.9, reason: 'مذكورة' });
    expect(S.pointVerdict(ok([{ id: 'point_1', level: 1, confidence: 0.51 }]), 'point_1')).toMatchObject({ level: 0, reason: S.V3_LEVELS[0] }); // P1 0.51 < 0.52
    expect(S.pointVerdict(ok([{ id: 'point_1', level: 0, confidence: 0.48 }]), 'point_1')).toMatchObject({ level: 1, reason: S.V3_LEVELS[1] }); // P1 0.52
    expect(S.pointVerdict(ok([{ id: 'point_1', level: 0, confidence: 0.6 }]), 'point_1')?.level).toBe(0);
    expect(S.pointVerdict(ok([{ id: 'point_1', level: 0, confidence: 0.6 }]), 'point_1')!.confidence).toBeGreaterThanOrEqual(0.5); // never the low-confidence fallback
    expect(S.pointVerdict(ok([{ id: 'point_1', level: null, confidence: 0.6 }]), 'point_1')).toBeNull();
    expect(S.pointVerdict(ok([{ id: 'point_1', level: 3, confidence: 0.6 }]), 'point_1')).toBeNull();
    expect(S.pointVerdict(down, 'point_1')).toBeNull();
  });
  it('the requests: wording v3 (the point alone as the model answer) and the answer-key wording S6s, as tested', () => {
    const base = { lang: 'ar', type: 'short_answer' as const, subject: 'social', grade_level: 12, question: 'ما أهمية قناة السويس؟', model_answer: 'كاملة', rubric: [], answer: 'جواب' };
    expect(S.pointRequest(base, 'افتتحت عام ١٨٦٩')).toEqual({ ...base, model_answer: 'افتتحت عام ١٨٦٩', rubric: [{ id: 'point_1', title: 'النقطة: افتتحت عام ١٨٦٩', levels: [{ points: 0, descriptor: 'الإجابة لا تذكر هذه النقطة ولا معناها' }, { points: 1, descriptor: 'الإجابة تذكر هذه النقطة أو معناها، ولو بكلمات أخرى أو باختصار' }] }] });
    const k = S.answerKeyRequest(base, 'كاملة');
    expect(k.question).toBe(`${S.KEY_SYS}\n\n${base.question}`);
    expect(k.rubric).toEqual([{ id: 'mark', title: 'الدرجة من 5', levels: S.KEY6.map((descriptor, points) => ({ points, descriptor })) }]);
    expect(S.KEY6).toHaveLength(6);
    expect(S.answerKeyMark(ok([{ id: 'mark', level: 3, confidence: 0.4 }]))).toBe(3);
    expect(S.answerKeyMark(ok([{ id: 'mark', level: 6, confidence: 0.4 }]))).toBeNull();
    expect(S.answerKeyMark(down)).toBeNull();
  });
  it('the plan: Arabic short answers with an answer key only', () => {
    const rub = S.shortAnswerPlan;
    const r = rubricFor('humanities', 'short_answer', 'ar', { points: ['أ', 'ب'] })!.criteria.map((c) => ({ id: c.id, title: c.title, levels: c.levels.map((l) => ({ points: l.points, descriptor: l.description })) }));
    expect(rub({ type: 'short_answer', language: 'ar-EG', points: ['أ', 'ب'] }, r, false)).toEqual({ mode: 'points', points: [{ id: 'point_1', text: 'أ' }, { id: 'point_2', text: 'ب' }] });
    expect(rub({ type: 'short_answer', language: 'ar', points: ['أ', 'ب'] }, r, true)?.mode).toBe('answer_key');
    expect(rub({ type: 'short_answer', language: 'en', points: ['a'] }, r, false)).toBeNull();
    expect(rub({ type: 'essay', language: 'ar', points: ['أ'] }, r, false)).toBeNull();
    expect(rub({ type: 'short_answer', language: 'ar' }, r.filter((c) => !c.id.startsWith('point_')), false)).toBeNull();
  });
  it('combining: the point verdicts replace the single call\'s points; a failed point call keeps the single call\'s level', () => {
    const plan = { mode: 'points' as const, points: [{ id: 'point_1', text: 'أ' }, { id: 'point_2', text: 'ب' }] };
    const single = ok([{ id: 'point_1', level: 0, confidence: 0.9 }, { id: 'point_2', level: 0, confidence: 0.9 }, { id: 'structure', level: 1, confidence: 0.8 }]);
    const out = S.combinePointCalls(single, plan, [ok([{ id: 'point_1', level: 1, confidence: 0.7 }]), down]);
    expect(out).toMatchObject({ status: 'ok', criteria: [{ id: 'point_1', level: 1, confidence: 0.7 }, { id: 'point_2', level: 0, confidence: 0.9 }, { id: 'structure', level: 1 }] });
    expect(S.combinePointCalls(down, plan, [ok([{ id: 'point_1', level: 1, confidence: 0.7 }]), down])).toMatchObject({ status: 'ok', version: 'mishkat-allam-r3-abc1234', criteria: [{ id: 'point_1', level: 1 }] });
    expect(S.combinePointCalls(down, plan, [down, down])).toBe(down);
    expect(S.combinePointCalls(single, plan, [down, down])).toBe(single);
  });
});

// ---------------------------------------------------- gradeOpenAnswer with the service stubbed ----------------------------------------------
describe('grading one answer (gradeOpenAnswer, Mishkat stubbed; no v3b)', () => {
  const env = { ...process.env };
  let bodies: any[] = [];
  const reply = (b: any) => {
    const r = b.rubric as { id: string; levels: { points: number }[] }[];
    // The single call: every criterion its top level. A point call: absent for "ب" (P1 0.2), present otherwise (P1 0.8). Answer key: 3.
    if (r.length === 1 && r[0].id === 'mark') return { version: 'mishkat-allam-r3-abc1234', criteria: [{ id: 'mark', level: 3, reason: 'جزئية', confidence: 0.7 }] };
    if (r.length === 1 && r[0].id === 'point_1') return { version: 'mishkat-allam-r3-abc1234', criteria: [{ id: 'point_1', level: b.model_answer === 'ب' ? 0 : 1, reason: 'سبب', confidence: 0.8 }] };
    return { version: 'mishkat-allam-r3-abc1234', criteria: r.map((c) => ({ id: c.id, level: Math.max(...c.levels.map((l) => l.points)), reason: 'سبب', confidence: 0.9 })) };
  };
  beforeEach(() => {
    bodies = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: { body: string }) => { const b = JSON.parse(init.body); bodies.push(b); return new Response(JSON.stringify(reply(b)), { status: 200, headers: { 'Content-Type': 'application/json' } }); }));
    process.env.ENARA_ENGINE_V2 = 'assessGrading,mishkat7b';
    process.env.MISHKAT7B_ENDPOINT = 'https://allam.test';
    process.env.MISHKAT7B_TOKEN = 'tok';
    delete process.env.MAINTENANCE_CI_TOKEN;
    delete process.env[SWITCH]; delete process.env[SUB];
  });
  afterEach(() => { vi.unstubAllGlobals(); process.env = { ...env }; });

  const short = { questionId: 'q1', stem: 'ما أهمية قناة السويس؟', type: 'short_answer' as const, domain: 'humanities' as const, language: 'ar', solution: 'أ، ب، ج', points: ['أ', 'ب', 'ج'] };
  const essay = { questionId: 'q2', stem: 'اكتب عن أسرتك.', type: 'essay' as const, domain: 'language' as const, language: 'ar' };
  const run = (item: typeof short | typeof essay, system?: import('../../src/assessment/grading-engine/systemRubric').SystemId) => {
    const extras = 'points' in item ? { points: item.points } : undefined;
    const rubric = rubricFor(item.domain, item.type, 'ar', extras)!.criteria;
    return gradeOpenAnswer({ attempt: { id: 'att-1' }, item, answer: 'إجابة الطالب', uiLanguage: 'ar', maxByCriterion: Object.fromEntries(rubric.map((c) => [c.id, c.maxPoints])), modelReady: false, rubric, ...(system ? { system } : {}) });
  };

  it('no system (switch off, or an unknown system): one call with the question\'s own rubric, no view, the same grade as before', async () => {
    const g = await run(short);
    expect(bodies).toHaveLength(1);
    expect(bodies[0].rubric.map((c: { id: string }) => c.id)).toEqual(['point_1', 'point_2', 'point_3', 'accuracy_vs_source', 'structure']);
    expect(g.systemRubric).toBeUndefined();
    expect(g.criteria.filter((c) => c.code.startsWith('point_')).map((c) => c.points)).toEqual([1, 1, 1]); // the single call's levels
    const e = await run(essay);
    expect(e.systemRubric).toBeUndefined();
    expect(bodies).toHaveLength(2);
  });

  it('a known system, short answer: the single call plus one call per point (wording v3); points by the cutoff; the view 3.33 of 5', async () => {
    const g = await run(short, 'eg');
    expect(bodies).toHaveLength(4);
    expect(bodies.slice(1).map((b) => [b.model_answer, b.rubric[0].title])).toEqual([['أ', 'النقطة: أ'], ['ب', 'النقطة: ب'], ['ج', 'النقطة: ج']]);
    expect(g.criteria.filter((c) => c.code.startsWith('point_')).map((c) => c.points)).toEqual([1, 0, 1]);
    expect(g.criteria.find((c) => c.code === 'accuracy_vs_source')?.points).toBe(2); // the single call's, unchanged
    expect(g.systemRubric).toMatchObject({ system: 'eg', kind: 'short_answer', method: 'points', mark: 3.33, common: { content: 1 } });
  });

  it('the sub-switch: the single call plus the answer-key call (S6s wording); the points keep the single call\'s levels; the view is the answer-key mark', async () => {
    process.env[SWITCH] = 'true'; process.env[SUB] = 'true';
    const g = await run(short, 'dz');
    expect(bodies).toHaveLength(2);
    expect(bodies[1].question.startsWith(S.KEY_SYS)).toBe(true);
    expect(bodies[1].model_answer).toBe('أ، ب، ج');
    expect(g.criteria.filter((c) => c.code.startsWith('point_')).map((c) => c.points)).toEqual([1, 1, 1]);
    expect(g.systemRubric).toMatchObject({ system: 'dz', method: 'answer_key', mark: 3, common: { content: 1 } });
  });

  it('a known system, essay: one call as today (r3\'s own traits), and the converted view', async () => {
    const g = await run(essay, 'qa_cast');
    expect(bodies).toHaveLength(1);
    expect(bodies[0].rubric.map((c: { id: string }) => c.id)).toEqual(['task_completion', 'grammar_accuracy', 'vocabulary_range', 'organisation', 'mechanics']);
    expect(g.systemRubric).toMatchObject({ system: 'qa_cast', kind: 'essay', percent: 100 });
    expect(g.criteria.map((c) => c.code)).toEqual(['task_completion', 'grammar_accuracy', 'vocabulary_range', 'organisation', 'mechanics']);
  });

  it('an English short answer: no point calls (wording tested in Arabic only); the view from the single call\'s points', async () => {
    const en = { ...short, language: 'en', stem: 'Why does the Suez Canal matter?', points: ['a', 'b'] };
    const rubric = rubricFor('humanities', 'short_answer', 'en', { points: en.points })!.criteria;
    const g = await gradeOpenAnswer({ attempt: { id: 'att-1' }, item: en, answer: 'x', uiLanguage: 'en', maxByCriterion: Object.fromEntries(rubric.map((c) => [c.id, c.maxPoints])), modelReady: false, rubric, system: 'lb' });
    expect(bodies).toHaveLength(1);
    expect(g.systemRubric).toMatchObject({ system: 'lb', method: 'points', mark: 5 });
  });
});

// ---------------------------------------------------- the teacher's page (frontend React, as gradingReviewClarity.test.ts) ----------------------
describe('the teacher\'s page (GradingReview.tsx): the school\'s criteria and converted marks, in the page\'s language', () => {
  const render = async (lang: 'ar' | 'en', systemRubric: unknown, type = 'essay') => {
    const React = (await import('../../../frontend/node_modules/react')).default;
    const { renderToStaticMarkup } = await import('../../../frontend/node_modules/react-dom/server');
    const T = await import('../../../frontend/services/gradingReviewText');
    const G = await import('../../../frontend/pages/teaching/GradingReview');
    const rub = rubricFor('language', 'essay', 'ar')!.criteria;
    const item = {
      question: { id: 'q1', type: 'engine', text: 'اكتب مقالًا عن أسرتك.', engine: { type }, rubric: { criteria: rub } },
      answerText: 'أسرتي كبيرة.',
      answer: { points: 8, maxPoints: 10, method: 'ai', grader: 'model:test-model', flagged: false, flagReasons: [], criterionScores: [], criteria: rub.map((c) => ({ code: c.id, points: 2, max: 2, scoredBy: 'mishkat', reason: 'سبب' })), ...(systemRubric ? { systemRubric } : {}) },
    };
    return renderToStaticMarkup(React.createElement(G.AnswerReview as never, { item, attemptId: 'att-1', mode: 'view', onChanged: () => undefined, t: T.gradingText(lang) } as never));
  };
  it('Qatar CAST in Arabic: the CAST criteria, levels, bands, total and the development note; never a code', async () => {
    const html = await render('ar', S.essayView('qa_cast', { content: 2, organisation: 1, language: 1, mechanics: 0 }));
    expect(html).toContain('data-testid="system-rubric-title">وفق سلّم مدرستك: قطر (CAST)</p>');
    for (const t of ['إنجاز المطلوب', 'التنظيم', 'التراكيب النحوية والمفردات والأسلوب', 'الإملاء وعلامات الترقيم والتنسيق', '2 من 2', '1 من 2', 'في سلّم CAST: 2–3 من 5', 'في سلّم CAST: 0–1 من 5']) expect(html).toContain(t);
    expect(html).toContain('data-testid="system-rubric-total">المجموع وفق هذا السلّم: 44٪</p>');
    expect(html).toContain('لا تُقدَّر هنا سمة التطوير');
    const text = html.replace(/<[^>]*>/g, ' ');
    expect(text).not.toMatch(/cast_|qa_cast|answer_key|systemRubric|relevance|الصلة بالموضوع/);
    expect(html).not.toContain('في سلّم CAST: 2 من 2'); // task completion has no CAST band
  });
  it('Egypt in English: the 4 common criteria, the equal-weights note', async () => {
    const html = await render('en', S.essayView('eg', { content: 2, organisation: 2, language: 1, mechanics: 1 }));
    expect(html).toContain('On your school’s rubric: Egypt');
    for (const t of ['Content and ideas', 'Organisation and coherence', 'Language accuracy (grammar, vocabulary and style)', 'Spelling and punctuation', 'Total on this rubric: 75%', 'The four criteria count equally']) expect(html).toContain(t);
    expect(html).not.toMatch(/CAST/);
  });
  it('a short answer: the mark against the model answer; the answer-key note states the harsh bias', async () => {
    const ar = await render('ar', S.shortAnswerView('sa', 10 / 3, 'points'), 'short_answer');
    expect(ar).toContain('data-testid="system-rubric-mark">الدرجة وفق نموذج الإجابة: 3.3 من 5</p>');
    expect(ar).toContain('المحتوى وفق نموذج الإجابة');
    expect(ar).not.toContain('system-rubric-total');
    expect(ar.replace(/<[^>]*>/g, ' ')).not.toMatch(/answer_key|points|systemRubric/);
    const en = await render('en', S.shortAnswerView('bh', 3, 'answer_key'), 'short_answer');
    expect(en).toContain('Mark against the model answer: 3 of 5');
    expect(en).toContain('about half a mark less than teachers');
  });
  it('no view (switch off, unknown system): no box', async () => {
    expect(await render('en', undefined)).not.toContain('system-rubric');
    expect(await render('en', { system: 'xx', criteria: [] })).not.toContain('system-rubric');
  });
});

// ---------------------------------------------------- the real grading run (processAttempt) ----------------------------------------------------
describe('the grading run (processAttempt): the view is stored only with the switch on and a known system', () => {
  let mongo: MongoMemoryServer;
  let M: Record<string, mongoose.Model<any>>;
  const env = { ...process.env };
  let calls = 0;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    Object.assign(process.env, {
      NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h',
      JWT_ISSUER: 'enara-backend', JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
      CORS_ALLOWED_ORIGINS: 'http://localhost:5173', AWS_S3_BUCKET: '', TRUST_PROXY: 'false',
    });
    (await import('../../src/config/env')).resetConfigForTests();
    await mongoose.connect(mongo.getUri());
    M = {
      Institution: (await import('../../src/models/Institution')).Institution,
      Assignment: (await import('../../src/models/Assignment')).Assignment,
      AssessmentAttempt: (await import('../../src/models/AssessmentAttempt')).AssessmentAttempt,
      AssessmentVersion: (await import('../../src/models/Assessment')).AssessmentVersion,
    } as Record<string, mongoose.Model<any>>;
  }, 120_000);
  afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
  beforeEach(async () => {
    await Promise.all(Object.values(M).map((m) => m.deleteMany({})));
    (await import('../../src/services/featureFlags')).forgetFeatureFlags();
    calls = 0;
    vi.stubGlobal('fetch', vi.fn(async (u: string, init: { body?: string }) => {
      if (String(u).endsWith('/warm')) return new Response('{}', { status: 200 });
      calls++;
      const b = JSON.parse(init.body!);
      return new Response(JSON.stringify({ version: 'mishkat-allam-r3-abc1234', criteria: b.rubric.map((c: { id: string; levels: { points: number }[] }) => ({ id: c.id, level: Math.max(...c.levels.map((l) => l.points)), reason: 'سبب', confidence: 0.9 })) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }));
    Object.assign(process.env, { ENARA_ENGINE_V2: 'assessGrading,mishkat7b', MISHKAT7B_ENDPOINT: 'https://allam.test', MISHKAT7B_TOKEN: 'tok' });
    delete process.env.MAINTENANCE_CI_TOKEN;
    delete process.env[SWITCH];
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const k of ['ENARA_ENGINE_V2', 'MISHKAT7B_ENDPOINT', 'MISHKAT7B_TOKEN', SWITCH, 'MAINTENANCE_CI_TOKEN']) { if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; }
  });

  async function submitted(id: string, country: string | undefined) {
    const { questionPoints } = await import('../../src/services/assessmentVersions');
    const q1 = { id: 'q1', type: 'engine', text: 'اكتب عن أسرتك.', engine: { type: 'essay', domain: 'language', language: 'ar' }, rubric: { criteria: rubricFor('language', 'essay', 'ar')!.criteria } };
    const q2 = { id: 'q2', type: 'engine', text: 'ما أهمية قناة السويس؟', engine: { type: 'short_answer', domain: 'humanities', language: 'ar', answer_key: { required_points: ['أ', 'ب'] } }, rubric: { criteria: rubricFor('humanities', 'short_answer', 'ar', { points: ['أ', 'ب'] })!.criteria } };
    await M.Institution.create({ id: `school-${id}`, name: 'A', ...(country ? { country } : {}), features: { teaching_workflow_enabled: true, ai_grading_enabled: true } });
    await M.AssessmentVersion.create({ assessmentId: `as-${id}`, institutionId: `school-${id}`, version: 1, title: 'T', subject: 'Arabic', questions: [q1, q2], totalPoints: questionPoints(q1 as never) + questionPoints(q2 as never) });
    await M.Assignment.create({ id: `asg-${id}`, institutionId: `school-${id}`, assessmentId: `as-${id}`, assessmentVersion: 1, title: 'T', classId: 'cls', state: 'published',
      opensAt: new Date(Date.now() - 3_600_000), dueAt: new Date(Date.now() + 3_600_000), createdBy: 't', releasePolicy: 'auto' });
    await M.AssessmentAttempt.create({ id, assessmentId: `as-${id}`, assessmentTitle: 'T', subject: 'Arabic', studentId: 'stu', institutionId: `school-${id}`, status: 'submitted',
      assignmentId: `asg-${id}`, assessmentVersion: 1, gradingStatus: 'grading_queued', submittedAt: new Date(), startedAt: new Date(),
      answers: [{ questionId: 'q1', studentAnswer: 'أسرتي كبيرة ونحبها.', maxPoints: questionPoints(q1 as never) }, { questionId: 'q2', studentAnswer: 'أ و ب', maxPoints: questionPoints(q2 as never) }] });
  }
  const grade = async (id: string) => (await import('../../src/services/autoGrading')).processAttempt(id);
  const read = (id: string) => M.AssessmentAttempt.findOne({ id }).lean() as Promise<any>;
  const strip = (a: any) => ({ ...a, mishkat: { ...a.mishkat, ms: 0 } });

  it('switch off, Qatari school: no view and one call per answer (today\'s grading)', async () => {
    await submitted('att-off', 'QA');
    await grade('att-off');
    const t = await read('att-off');
    expect(calls).toBe(2);
    for (const a of t.answers) expect(a.systemRubric).toBeUndefined();
  });

  it('switch on, unknown system: the same answers as with the switch off (no view, no extra call)', async () => {
    await submitted('att-a', undefined);
    await grade('att-a');
    const off = await read('att-a');
    process.env[SWITCH] = 'true';
    await submitted('att-b', 'AE');
    calls = 0;
    await grade('att-b');
    const on = await read('att-b');
    expect(calls).toBe(2);
    expect(on.answers.map(strip)).toEqual(off.answers.map(strip));
    expect(on.gradingStatus).toBe(off.gradingStatus);
  });

  it('switch on, Qatari school: the essay\'s CAST view and the short answer\'s per-point view are stored; the score is unchanged', async () => {
    await submitted('att-off2', 'QA');
    await grade('att-off2');
    const off = await read('att-off2');
    process.env[SWITCH] = 'true';
    await submitted('att-qa', 'QA');
    calls = 0;
    await grade('att-qa');
    const t = await read('att-qa');
    expect(calls).toBe(1 + 1 + 2); // the essay; the short answer's single call and its two points
    expect(t.answers[0].systemRubric).toMatchObject({ system: 'qa_cast', kind: 'essay', percent: 100, criteria: [{ code: 'cast_task' }, { code: 'cast_organization' }, { code: 'cast_language' }, { code: 'cast_mechanics' }] });
    expect(t.answers[1].systemRubric).toMatchObject({ system: 'qa_cast', kind: 'short_answer', method: 'points', mark: 5 });
    expect(t.answers.map((a: any) => a.points)).toEqual(off.answers.map((a: any) => a.points));
    expect(t.totalPoints).toBe(off.totalPoints);
  });
});
