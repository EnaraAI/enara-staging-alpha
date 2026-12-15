import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

// Mishkat7B (ALLaM-7B) + v3b, switch mishkat7b. The v3b model call (askForJson) and the proposal store are stubbed as in
// mishkatSplit.test.ts; Mishkat7B's HTTP calls are a stubbed fetch. No network, no model.

const calls: { system: string; user: string }[] = [];
let replies: unknown[] = [];
vi.mock('../../src/services/aiJson', () => ({
  askForJson: vi.fn(async (p: { system: string; user: string; validate: (v: unknown) => unknown }) => {
    calls.push({ system: p.system, user: p.user });
    const raw = replies.shift();
    if (raw instanceof Error) throw raw;
    return { value: p.validate(raw), model: 'test-model' };
  }),
  isAiConfigured: () => true,
}));
vi.mock('../../src/models/GradingProposal', () => ({ GradingProposal: { create: vi.fn(async () => ({ id: 'gp-test' })) } }));

const { gradeOpenAnswer, combineRuns } = await import('../../src/assessment/grading-engine/open');
const { rubricFor } = await import('../../src/assessment/rubrics/templates');
const M = await import('../../src/assessment/grading-engine/mishkat7b/merge');
const C = await import('../../src/assessment/grading-engine/mishkat7b/client');
const W = await import('../../src/assessment/grading-engine/mishkat7b/warm');
const { engineV2 } = await import('../../src/services/engineV2');
type RunResult = Parameters<typeof combineRuns>[0][number];

const attempt = { id: 'att-1', institutionId: 'sch-1', assignmentId: 'asg-1' };
const essay = { questionId: 'q1', stem: 'اكتب عن أسرتك.', type: 'essay' as const, domain: 'language' as const, language: 'ar' };
const rub = rubricFor('language', 'essay', 'ar')!.criteria;
const max = Object.fromEntries(rub.map((c) => [c.id, c.maxPoints]));
const levels = Object.fromEntries(rub.map((c) => [c.id, Object.fromEntries(c.levels.map((l) => [l.points, l.id]))]));
const IDS = rub.map((c) => c.id); // task_completion 0-2, grammar_accuracy 0-2, vocabulary_range 0-2, organisation 0-2, mechanics 0-2
const answer = 'أسرتي كبيرة. لي أخوان وأخت واحدة. نأكل العشاء معًا كل مساء.';
const v3bPts: Record<string, number> = { task_completion: 2, grammar_accuracy: 1, vocabulary_range: 1, organisation: 1, mechanics: 1 };
const reply = (pts = v3bPts) => ({
  criteria: IDS.map((c) => ({ criterionId: c, levelId: `p${pts[c]}`, evidence: pts[c] > 0 ? ['أسرتي كبيرة.'] : [], rationale: `v3b ${c}` })),
  errorCodes: [], confidence: 0.9, scoreExplanation: 'إجابة واضحة.', strengths: ['تجيب عن السؤال'], improvements: ['اربط الأفكار'], feedback: 'أحسنت. أضف أداة ربط.', flags: [],
});
const run = (pts = v3bPts): RunResult => ({ proposalId: 'gp-1', status: 'proposed', criterionScores: IDS.map((c) => ({ criterionId: c, levelId: `p${pts[c]}`, points: pts[c] })), points: IDS.reduce((n, c) => n + pts[c], 0), confidence: 0.9, errorCodes: [], feedback: 'أحسنت.', scoreExplanation: 'واضحة.', strengths: [], improvements: [], flags: [], modelName: 'test-model' });
const v3b = (pts = v3bPts) => combineRuns([run(pts), run(pts)], max);
const ok = (lv: Record<string, number>, conf: Record<string, number> = {}) => ({ status: 'ok' as const, version: 'r3', criteria: Object.entries(lv).map(([id, level]) => ({ id, level, reason: `allam ${id}`, confidence: conf[id] ?? 0.9 })) });
const ctx = { maxByCriterion: max, levelsByCriterion: levels };

describe('the switch and what Mishkat7B grades', () => {
  const env = process.env.ENARA_ENGINE_V2;
  afterEach(() => { process.env.ENARA_ENGINE_V2 = env; });
  it('is named only: "all" does not turn it on', () => {
    process.env.ENARA_ENGINE_V2 = 'all';
    expect(engineV2('mishkat7b')).toBe(false);
    process.env.ENARA_ENGINE_V2 = 'assessGrading,mishkat7b';
    expect(engineV2('mishkat7b')).toBe(true);
  });
  it('written essays and short answers in any domain; never maths steps, spoken answers or answers judged against a source', () => {
    expect(M.mishkat7bTarget(essay)).toEqual({ type: 'essay' });
    expect(M.mishkat7bTarget({ ...essay, type: 'short_answer', domain: 'science' })).toEqual({ type: 'short_answer' });
    expect(M.mishkat7bTarget({ ...essay, type: 'math_steps', domain: 'math' })).toBeNull();
    expect(M.mishkat7bTarget({ ...essay, spoken: true })).toBeNull();
    expect(M.mishkat7bTarget({ ...essay, domain: 'listening' })).toBeNull();
    expect(M.mishkat7bTarget({ ...essay, domain: 'humanities', source: 'نص القراءة' })).toBeNull();
  });
  it('source-grounded items only with sources on (switch mishkat7bSource), and then with the source: passage or transcript', () => {
    const hum = { ...essay, domain: 'humanities' as const, source: '  نص القراءة  ' };
    const lis = { ...essay, type: 'short_answer' as const, domain: 'listening' as const, source: 'نص التسجيل' };
    expect(M.mishkat7bTarget(hum)).toBeNull();
    expect(M.mishkat7bTarget(lis)).toBeNull();
    expect(M.mishkat7bTarget(hum, { sources: true })).toEqual({ type: 'essay', source: { kind: 'passage', text: 'نص القراءة' } });
    expect(M.mishkat7bTarget(lis, { sources: true })).toEqual({ type: 'short_answer', source: { kind: 'transcript', text: 'نص التسجيل' } });
    expect(M.mishkat7bTarget({ ...lis, source: undefined }, { sources: true })).toBeNull(); // no transcript: never sent
    expect(M.mishkat7bTarget(essay, { sources: true })).toEqual({ type: 'essay' }); // no source: no source field
    expect(M.mishkat7bTarget({ ...hum, spoken: true }, { sources: true })).toBeNull();
  });
  it('the request rubric: id, title, levels as points + descriptor', () => {
    const r = M.rubricForMishkat7b(rub);
    expect(r[0]).toEqual({ id: rub[0].id, title: rub[0].title, levels: rub[0].levels.map((l) => ({ points: l.points, descriptor: l.description })) });
    expect(M.rubricForMishkat7b([{ id: 'x', levels: [{ points: 0 }] }])).toEqual([]); // one level: nothing to choose
  });
});

describe('the merge', () => {
  it('Mishkat7B levels are final; v3b keeps the feedback and its own points (modelPoints); engine recorded; totals recomputed', () => {
    const { grade, log } = M.mergeMishkat7b(v3b(), ok({ task_completion: 2, grammar_accuracy: 2, vocabulary_range: 1, organisation: 0, mechanics: 1 }), ctx);
    expect(log).toMatchObject({ status: 'used', version: 'r3', used: IDS, lowConf: [], disagree: [], raised: ['grammar_accuracy'], lowered: ['organisation'] });
    expect(grade.points).toBe(2 + 2 + 1 + 0 + 1);
    expect(grade.engine).toBe('mishkat@r3');
    expect(grade.criteria.find((c) => c.code === 'grammar_accuracy')).toMatchObject({ points: 2, scoredBy: 'mishkat', rule: 'mishkat@r3', modelPoints: 1, reason: 'allam grammar_accuracy' });
    expect(grade.feedback).toBe('أحسنت.');
    expect(grade.flagged).toBe(false); // 1 level apart is not a disagreement here
  });
  it('low confidence (< 0.5) on a criterion keeps v3b there, reason mishkat_low_conf', () => {
    const { grade, log } = M.mergeMishkat7b(v3b(), ok({ task_completion: 0, grammar_accuracy: 2, vocabulary_range: 1, organisation: 1, mechanics: 1 }, { task_completion: 0.49, grammar_accuracy: 0.5 }), ctx);
    expect(log.lowConf).toEqual(['task_completion']);
    expect(grade.criteria.find((c) => c.code === 'task_completion')).toMatchObject({ points: 2, scoredBy: 'model', reason: 'mishkat_low_conf' });
    expect(grade.criteria.find((c) => c.code === 'task_completion')).not.toHaveProperty('modelPoints');
    expect(grade.criteria.find((c) => c.code === 'grammar_accuracy')).toMatchObject({ points: 2, scoredBy: 'mishkat' }); // 0.5 is enough
    expect(log.disagree).toEqual(['task_completion']); // 2 levels apart still goes to the teacher
    expect(grade.flagReasons).toContain('graders_disagree');
  });
  it('2 or more levels apart flags graders_disagree; Mishkat7B\'s level still stands', () => {
    const { grade, log } = M.mergeMishkat7b(v3b(), ok({ task_completion: 0, grammar_accuracy: 1, vocabulary_range: 1, organisation: 1, mechanics: 1 }), ctx);
    expect(log.disagree).toEqual(['task_completion']);
    expect(grade.flagged).toBe(true);
    expect(grade.flagReasons).toEqual(['graders_disagree']);
    expect(grade.criteria.find((c) => c.code === 'task_completion')).toMatchObject({ points: 0, scoredBy: 'mishkat', modelPoints: 2 });
    expect(M.DISAGREE_LEVELS).toBe(2);
  });
  it('a missing criterion or a level that is not one of the rubric\'s keeps v3b, reason mishkat_missing', () => {
    const { grade, log } = M.mergeMishkat7b(v3b(), ok({ task_completion: 2, grammar_accuracy: 7, vocabulary_range: 1.5, organisation: 1 }), ctx);
    expect(log.missing.sort()).toEqual(['grammar_accuracy', 'mechanics', 'vocabulary_range']);
    expect(grade.criteria.find((c) => c.code === 'grammar_accuracy')).toMatchObject({ points: 1, scoredBy: 'model', reason: 'mishkat_missing' });
  });
  it('a null level (the model\'s output for it could not be read) is no mark: v3b\'s stays, reason mishkat_missing; the rest is used', () => {
    const r = { status: 'ok' as const, version: 'r3', criteria: [...ok({ task_completion: 2, grammar_accuracy: 2, vocabulary_range: 1, organisation: 1 }).criteria, { id: 'mechanics', level: null, reason: '', confidence: 0 }] };
    const { grade, log } = M.mergeMishkat7b(v3b(), r, ctx);
    expect(log).toMatchObject({ status: 'used', missing: ['mechanics'] });
    expect(grade.criteria.find((c) => c.code === 'mechanics')).toMatchObject({ points: 1, scoredBy: 'model', reason: 'mishkat_missing' });
    expect(grade.criteria.find((c) => c.code === 'grammar_accuracy')).toMatchObject({ points: 2, scoredBy: 'mishkat' });
  });
  it('unavailable (timeout on a cold start, error): v3b\'s grade unchanged, the same object', () => {
    const g = v3b();
    const { grade, log } = M.mergeMishkat7b(g, { status: 'unavailable', reason: 'timeout' }, ctx);
    expect(grade).toBe(g);
    expect(log).toMatchObject({ status: 'unavailable', reason: 'timeout' });
  });
  it('nothing usable (every criterion low confidence): no engine id, v3b scores with the fallback reasons', () => {
    const lv = Object.fromEntries(IDS.map((c) => [c, 1]));
    const { grade, log } = M.mergeMishkat7b(v3b(), ok(lv, Object.fromEntries(IDS.map((c) => [c, 0.2]))), ctx);
    expect(log.status).toBe('unchanged');
    expect(grade.engine).toBeUndefined();
    expect(grade.points).toBe(v3b().points);
  });
  it('level ids come from the question\'s own rubric (a teacher\'s rubric need not use p<points>), also for the no-v3b zero', () => {
    const custom = Object.fromEntries(IDS.map((c) => [c, { 0: `${c}-none`, 1: `${c}-some`, 2: `${c}-full` }]));
    const { grade } = M.mergeMishkat7b(v3b(), ok({ task_completion: 2, grammar_accuracy: 1, vocabulary_range: 1, organisation: 1, mechanics: 0 }), { maxByCriterion: max, levelsByCriterion: custom });
    expect(grade.criterionScores.find((s) => s.criterionId === 'task_completion')!.levelId).toBe('task_completion-full');
    expect(grade.criterionScores.find((s) => s.criterionId === 'mechanics')!.levelId).toBe('mechanics-none');
    const blank = combineRuns([{ proposalId: '', status: 'failed', criterionScores: [], points: 0, confidence: 0, errorCodes: [], feedback: '', scoreExplanation: '', strengths: [], improvements: [], flags: [], error: 'AI_UNAVAILABLE' }], max);
    const low = M.mergeMishkat7b(blank, ok({ task_completion: 2, grammar_accuracy: 1, vocabulary_range: 1, organisation: 1, mechanics: 2 }, { mechanics: 0.2 }), { maxByCriterion: max, levelsByCriterion: custom }).grade;
    expect(low.criterionScores.find((s) => s.criterionId === 'mechanics')).toMatchObject({ levelId: 'mechanics-none', points: 0 });
  });
  it('a criterion decided by code rules is never touched', () => {
    const g = v3b();
    g.criterionScores = g.criterionScores.map((s) => (s.criterionId === 'mechanics' ? { ...s, points: 0, scoredBy: 'code', rule: 'blank' } : s));
    const { grade } = M.mergeMishkat7b(g, ok({ task_completion: 2, grammar_accuracy: 1, vocabulary_range: 1, organisation: 1, mechanics: 2 }), ctx);
    expect(grade.criteria.find((c) => c.code === 'mechanics')).toMatchObject({ points: 0, scoredBy: 'code', rule: 'blank' });
  });
  it('v3b unavailable: Mishkat7B\'s confident levels stand, the answer stays flagged for the teacher, low confidence scores 0 with its reason', () => {
    const blank = combineRuns([{ proposalId: '', status: 'failed', criterionScores: [], points: 0, confidence: 0, errorCodes: [], feedback: '', scoreExplanation: '', strengths: [], improvements: [], flags: [], error: 'AI_UNAVAILABLE' }], max);
    const { grade, log } = M.mergeMishkat7b(blank, ok({ task_completion: 2, grammar_accuracy: 1, vocabulary_range: 1, organisation: 1, mechanics: 2 }, { mechanics: 0.3 }), ctx);
    expect(log).toMatchObject({ status: 'used', v3bMissing: true, lowConf: ['mechanics'] });
    expect(grade.points).toBe(5);
    expect(grade.flagReasons).toEqual(['model_unavailable']);
    expect(grade.flagged).toBe(true);
    expect(grade.grader).toBe('mishkat:mishkat@r3');
    expect(grade.feedback).toBe('');
    expect(grade.criteria.find((c) => c.code === 'mechanics')).toMatchObject({ points: 0, reason: 'mishkat_low_conf_no_v3b' });
    // And Mishkat7B down too: today's flagged blank, untouched.
    expect(M.mergeMishkat7b(blank, { status: 'unavailable', reason: 'timeout' }, ctx).grade).toBe(blank);
  });
});

describe('the client', () => {
  const env = { MISHKAT7B_ENDPOINT: 'https://allam.test/', MISHKAT7B_TOKEN: 'tok' };
  const req = { lang: 'ar', type: 'essay' as const, subject: 'لغتي', grade_level: '4', question: 'س', rubric: M.rubricForMishkat7b(rub), answer: 'ج' };
  it('missing endpoint or token: unavailable, no call', async () => {
    const f = vi.fn();
    expect(await C.gradeWithMishkat7b(req, { env: { MISHKAT7B_ENDPOINT: 'https://a' }, fetchImpl: f })).toEqual({ status: 'unavailable', reason: 'not_configured' });
    expect(f).not.toHaveBeenCalled();
  });
  it('POSTs the contract to <endpoint>/grade with the bearer token and reads the reply', async () => {
    const f = vi.fn(async () => ({ ok: true, json: async () => ({ version: 'r3', criteria: [{ id: 'mechanics', level: 1, reason: 'r', confidence: 0.8 }], latency_ms: 812.4 }) }));
    const r = await C.gradeWithMishkat7b(req, { env, fetchImpl: f as never });
    expect(r).toEqual({ status: 'ok', version: 'r3', criteria: [{ id: 'mechanics', level: 1, reason: 'r', confidence: 0.8 }], serverMs: 812 });
    const [url, init] = (f.mock.calls[0] as unknown) as [string, RequestInit];
    expect(url).toBe('https://allam.test/grade');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(JSON.parse(String(init.body))).toEqual(req);
    expect(C.mishkat7bConfig({ MISHKAT7B_ENDPOINT: 'https://allam.test/grade', MISHKAT7B_TOKEN: 't' })!.base).toBe('https://allam.test');
  });
  it('the timeout is 10 s; a cold start (no answer in time) is unavailable, with no retry', async () => {
    expect(C.MISHKAT7B_TIMEOUT_MS).toBe(10_000);
    const f = vi.fn((_u: string, init: RequestInit) => new Promise((_r, rej) => init.signal!.addEventListener('abort', () => rej(new Error('aborted')))));
    expect(await C.gradeWithMishkat7b(req, { env, fetchImpl: f as never, timeoutMs: 20 })).toEqual({ status: 'unavailable', reason: 'timeout' });
    expect(f).toHaveBeenCalledTimes(1);
  });
  it('an HTTP error, a network error or a reply off the contract: unavailable', async () => {
    expect(await C.gradeWithMishkat7b(req, { env, fetchImpl: (async () => ({ ok: false })) as never })).toMatchObject({ reason: 'http_error' });
    expect(await C.gradeWithMishkat7b(req, { env, fetchImpl: (async () => { throw new Error('down'); }) as never })).toMatchObject({ reason: 'network_error' });
    const withNull = await C.gradeWithMishkat7b(req, { env, fetchImpl: (async () => ({ ok: true, json: async () => ({ version: 'r3', criteria: [{ id: 'x', level: null, reason: '', confidence: 0 }] }) })) as never });
    expect(withNull).toEqual({ status: 'ok', version: 'r3', criteria: [{ id: 'x', level: null, reason: '', confidence: 0 }] });
    for (const bad of [{}, { version: 'r3' }, { version: 'r3', criteria: [{ id: 'x', level: 'one', confidence: 0.9 }] }, { version: 'r3', criteria: [{ id: 'x', level: 1, confidence: 1.4 }] }]) {
      expect(await C.gradeWithMishkat7b(req, { env, fetchImpl: (async () => ({ ok: true, json: async () => bad })) as never })).toMatchObject({ reason: 'bad_response' });
    }
  });
});

describe('waiting for a cold service before grading (waitForMishkat7b)', () => {
  const env = { MISHKAT7B_ENDPOINT: 'https://allam.test/', MISHKAT7B_TOKEN: 'tok' };
  // A fake clock: sleep() and each call move it on; nothing really waits.
  const clock = () => { let t = 0; return { now: () => t, sleep: async (ms: number) => { t += ms; }, add: (ms: number) => { t += ms; } }; };
  it('a warm service: ready on the first call, no pause', async () => {
    const k = clock();
    const f = vi.fn(async () => ({ ok: true }));
    const r = await C.waitForMishkat7b({ env, fetchImpl: f as never, now: k.now, sleep: k.sleep });
    expect(r).toEqual({ ready: true, waitedMs: 0, calls: 1, configured: true });
    const [url, init] = (f.mock.calls[0] as unknown) as [string, RequestInit];
    expect(url).toBe('https://allam.test/warm');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });
  it('a cold service: calls again with growing pauses until it answers (here after ~2.5 minutes)', async () => {
    const k = clock();
    // Each call to a cold service is held until it is aborted (here 30 s); the service is up after 150 s.
    const f = vi.fn(async (_u: string, init: RequestInit) => {
      if (k.now() >= 150_000) return { ok: true };
      k.add(30_000); void init; throw new Error('aborted');
    });
    const r = await C.waitForMishkat7b({ env, fetchImpl: f as never, now: k.now, sleep: k.sleep });
    expect(r.ready).toBe(true);
    expect(r.waitedMs).toBeGreaterThanOrEqual(150_000);
    expect(r.waitedMs).toBeLessThanOrEqual(C.READY_WAIT_MS);
    expect(r.calls).toBe(f.mock.calls.length);
    expect(r.calls).toBeLessThanOrEqual(6);
  });
  it('never up: stops at the ~3 minute window with a bounded number of calls (then v3b alone)', async () => {
    const k = clock();
    const f = vi.fn(async () => { k.add(1_000); return { ok: false }; });
    const r = await C.waitForMishkat7b({ env, fetchImpl: f as never, now: k.now, sleep: k.sleep });
    expect(C.READY_WAIT_MS).toBe(180_000);
    expect(r.ready).toBe(false);
    expect(r.waitedMs).toBeLessThanOrEqual(180_000);
    expect(r.waitedMs).toBeGreaterThanOrEqual(170_000);
    expect(r.calls).toBeLessThanOrEqual(15);
  });
  it('the per-call timeout never runs past the window', async () => {
    const k = clock();
    const timeouts: number[] = [];
    const spy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => { timeouts.push(ms); return new AbortController().signal; });
    const f = vi.fn(async () => { k.add(timeouts[timeouts.length - 1]); throw new Error('aborted'); });
    await C.waitForMishkat7b({ env, fetchImpl: f as never, now: k.now, sleep: k.sleep, totalMs: 90_000 });
    spy.mockRestore();
    expect(timeouts[0]).toBe(60_000);
    expect(timeouts).toHaveLength(2);
    expect(timeouts[1]).toBe(28_000); // 90 s - 60 s held - 2 s pause
  });
  it('not configured: no call, not ready', async () => {
    const f = vi.fn();
    expect(await C.waitForMishkat7b({ env: {}, fetchImpl: f as never })).toEqual({ ready: false, waitedMs: 0, calls: 0, configured: false });
    expect(f).not.toHaveBeenCalled();
  });
});

describe('pre-warm', () => {
  const env = { ...process.env };
  beforeEach(() => { W.resetMishkat7bWarmForTests(); process.env.ENARA_ENGINE_V2 = 'mishkat7b'; process.env.MISHKAT7B_ENDPOINT = 'https://allam.test'; process.env.MISHKAT7B_TOKEN = 'tok'; });
  afterEach(() => { vi.unstubAllGlobals(); process.env = { ...env }; });
  const essayQ = { type: 'engine', engine: { type: 'essay', domain: 'language', language: 'ar' } };
  it('POST /warm once for work with a Mishkat7B item, then not again for 1 minute; never for other work or with the switch off', async () => {
    const f = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('fetch', f);
    const t = 1_000_000_000_000;
    expect(W.prewarmMishkat7b([{ type: 'multiple-choice' }], t)).toBe(false);
    expect(W.prewarmMishkat7b([{ type: 'engine', engine: { type: 'math_steps', domain: 'math' } }], t)).toBe(false);
    expect(W.prewarmMishkat7b([essayQ], t)).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(f).toHaveBeenCalledTimes(1);
    expect((f.mock.calls[0] as unknown as [string])[0]).toBe('https://allam.test/warm');
    expect(W.WARM_EVERY_MS).toBe(60_000);
    expect(W.mishkat7bWarmDue(t + 59_000)).toBe(false);
    expect(W.prewarmMishkat7b([essayQ], t + 59_000)).toBe(false);
    expect(W.mishkat7bWarmDue(t + 60_000)).toBe(true);
    expect(W.prewarmMishkat7b([essayQ], t + 60_000)).toBe(true);
    // A learner saving a draft every few seconds for 10 minutes: at most one call a minute.
    W.resetMishkat7bWarmForTests(); f.mockClear();
    let sent = 0;
    for (let s = 0; s < 600; s += 5) if (W.mishkat7bWarmDue(t + s * 1000) && W.prewarmMishkat7b([essayQ], t + s * 1000)) sent++;
    expect(sent).toBe(10);
    process.env.ENARA_ENGINE_V2 = 'assessGrading';
    expect(W.mishkat7bWarmDue(t + 20 * 60_000)).toBe(false);
    expect(W.prewarmMishkat7b([essayQ], t + 20 * 60_000)).toBe(false);
  });
  it('spoken items and items judged against a source are not Mishkat7B\'s', () => {
    expect(W.gradedByMishkat7b({ type: 'engine', engine: { type: 'essay', domain: 'language', flags: { spoken: true } } })).toBe(false);
    expect(W.gradedByMishkat7b({ type: 'engine', engine: { type: 'short_answer', domain: 'listening', audio: { transcript: 'x' } } })).toBe(false);
    expect(W.gradedByMishkat7b({ type: 'engine', engine: { type: 'short_answer', domain: 'science' } })).toBe(true);
  });
});

describe('in the engine (gradeOpenAnswer)', () => {
  const env = { ...process.env };
  const fetchMock = vi.fn();
  const grade = (over: Partial<Parameters<typeof gradeOpenAnswer>[0]> = {}) =>
    gradeOpenAnswer({ attempt, item: essay, answer, uiLanguage: 'ar', maxByCriterion: max, modelReady: true, options: { store: false }, rubric: rub, context: { subject: 'لغتي', gradeLevel: '4' }, ...over });
  const allam = (lv: Record<string, number>) => ({ ok: true, json: async () => ({ version: 'r3', criteria: Object.entries(lv).map(([id, level]) => ({ id, level, reason: 'ok', confidence: 0.9 })), latency_ms: 900 }) });
  beforeEach(() => {
    calls.length = 0; replies = []; fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    process.env.MISHKAT7B_ENDPOINT = 'https://allam.test';
    process.env.MISHKAT7B_TOKEN = 'tok';
    process.env.MISHKAT_ENDPOINT = 'https://camelbert.test/score';
    process.env.MISHKAT_TOKEN = 'tok';
  });
  afterEach(() => { vi.unstubAllGlobals(); process.env = { ...env }; });

  it('switch on: one Mishkat7B call with the contract, in parallel with v3b; its levels final; the old split never called', async () => {
    process.env.ENARA_ENGINE_V2 = 'assessGrading,mishkatSplit,mishkat7b';
    fetchMock.mockResolvedValue(allam({ task_completion: 2, grammar_accuracy: 2, vocabulary_range: 1, organisation: 1, mechanics: 0 }));
    replies = [reply(), reply()];
    const g = await grade();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://allam.test/grade'); // never the old CAMeLBERT service
    expect(JSON.parse(String(init.body))).toMatchObject({ lang: 'ar', type: 'essay', subject: 'لغتي', grade_level: 4, question: essay.stem, answer, rubric: M.rubricForMishkat7b(rub) });
    expect(g.points).toBe(2 + 2 + 1 + 1 + 0);
    expect(g.engine).toBe('mishkat@r3');
    expect(g.mishkat).toEqual({ status: 'used', ms: expect.any(Number), version: 'mishkat@r3' });
    expect(g.feedback).toBe('أحسنت. أضف أداة ربط.');
    expect(calls).toHaveLength(2); // v3b still runs (feedback, fallback, the teacher's view)
  });
  it('switch on, Mishkat7B cold (timeout) or down: exactly v3b\'s grade', async () => {
    process.env.ENARA_ENGINE_V2 = 'assessGrading,mishkat7b';
    replies = [reply(), reply()];
    fetchMock.mockRejectedValue(new Error('down'));
    const g = await grade();
    expect(g.points).toBe(6);
    expect(g.engine).toBeUndefined();
    expect(g.mishkat).toMatchObject({ status: 'unavailable', reason: 'network_error' });
  });
  it('switch on, v3b not available (rate-limited, paused): Mishkat7B still grades; flagged for the teacher, no feedback', async () => {
    process.env.ENARA_ENGINE_V2 = 'assessGrading,mishkat7b';
    fetchMock.mockResolvedValue(allam({ task_completion: 2, grammar_accuracy: 1, vocabulary_range: 1, organisation: 1, mechanics: 1 }));
    const g = await grade({ modelReady: false });
    expect(calls).toHaveLength(0);
    expect(g).toMatchObject({ points: 6, flagged: true, flagReasons: ['model_unavailable'], engine: 'mishkat@r3', feedback: '' });
  });
  it('a humanities essay: not sent with mishkat7b alone; with mishkat7bSource the passage goes with the request', async () => {
    const hum = { ...essay, domain: 'humanities' as const, source: 'افتتحت قناة السويس عام ١٨٦٩.' };
    process.env.ENARA_ENGINE_V2 = 'assessGrading,mishkat7b';
    replies = [reply(), reply()];
    await grade({ item: hum });
    expect(fetchMock).not.toHaveBeenCalled();
    process.env.ENARA_ENGINE_V2 = 'assessGrading,mishkat7b,mishkat7bSource';
    fetchMock.mockResolvedValue(allam({ task_completion: 2, grammar_accuracy: 1, vocabulary_range: 1, organisation: 1, mechanics: 1 }));
    replies = [reply(), reply()];
    const g = await grade({ item: hum });
    expect(JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body)).source).toEqual({ kind: 'passage', text: hum.source });
    expect(g.engine).toBe('mishkat@r3');
  });
  it('the source switch is named only, and pre-warm counts source items only with it on', () => {
    process.env.ENARA_ENGINE_V2 = 'all';
    expect(engineV2('mishkat7bSource')).toBe(false);
    const q = { type: 'engine', engine: { type: 'short_answer', domain: 'listening', audio: { transcript: 'نص' } } };
    process.env.ENARA_ENGINE_V2 = 'mishkat7b';
    expect(W.gradedByMishkat7b(q)).toBe(false);
    process.env.ENARA_ENGINE_V2 = 'mishkat7b,mishkat7bSource';
    expect(W.gradedByMishkat7b(q)).toBe(true);
  });
  it('switch on but no rubric given, or an item it does not grade: no Mishkat7B call', async () => {
    process.env.ENARA_ENGINE_V2 = 'assessGrading,mishkat7b';
    replies = [reply(), reply()];
    await grade({ rubric: undefined });
    replies = [reply(), reply()];
    await grade({ item: { ...essay, spoken: true } });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('switch off: no Mishkat7B call, the old split as before', async () => {
    process.env.ENARA_ENGINE_V2 = 'assessGrading,mishkatSplit';
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ version: 'ar-1', scores: {}, criteria: [] }) });
    replies = [reply(), reply()];
    await grade();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('https://camelbert.test/score');
  });
});

describe('the attempt check (validateGrading) for an answer Mishkat7B scored while v3b was unavailable', () => {
  it('passes when flagged and the criterion scores fit the rubric and add up; refused when not flagged or off the rubric', async () => {
    const { validateGrading } = await import('../../src/services/autoGrading');
    const { questionPoints } = await import('../../src/services/assessmentVersions');
    const q = { id: 'q1', type: 'engine', text: essay.stem, points: 10, engine: { type: 'essay', domain: 'language', language: 'ar' }, rubric: { criteria: rub } } as never;
    const scores = rub.map((c) => ({ criterionId: c.id, levelId: c.id === 'mechanics' ? 'p0' : 'p2', points: c.id === 'mechanics' ? 0 : 2 }));
    const a = { questionId: 'q1', studentAnswer: answer, points: 8, maxPoints: questionPoints(q), method: 'ai', flagged: true, needsReview: true, grader: 'mishkat:mishkat@r3', criterionScores: scores, feedback: 'Your teacher will check this answer.', scoreExplanation: 'Waiting for your teacher.' };
    const base = { attempt: { id: 'att-1', assignmentId: 'asg-1', assessmentId: 'as-1', assessmentVersion: 1 } as never, assignment: { id: 'asg-1' }, version: { assessmentId: 'as-1', version: 1 }, questions: [q], evaluations: new Map() };
    expect(() => validateGrading({ ...base, answers: [a as never] })).not.toThrow();
    expect(() => validateGrading({ ...base, answers: [{ ...a, flagged: false } as never] })).toThrow(/without going to the teacher/);
    expect(() => validateGrading({ ...base, answers: [{ ...a, points: 9 } as never] })).toThrow(/add up/);
    expect(() => validateGrading({ ...base, answers: [{ ...a, criterionScores: scores.map((s) => (s.criterionId === 'mechanics' ? { ...s, levelId: 'p7', points: 7 } : s)) } as never] })).toThrow(/out of range/);
  });
});
