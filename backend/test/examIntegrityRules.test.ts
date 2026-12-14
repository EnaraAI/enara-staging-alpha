import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startDb, stopDb } from './kt/helpers';
import { bandFor, durationAr, durationEn, hardness, median, paste, scoreJump, speed, tabLeave, unexpectedCorrect, type PriorLevel, type RuleQuestion } from '../src/examIntegrity/rules';
import { RULES } from '../src/examIntegrity/rules.config';
import { summarizeEvents, type AttemptSummary, type SummaryEvent } from '../src/examIntegrity/summary';

// Exam integrity, step 2 (docs/lms/ANTI_CHEAT.md): the rule-based flags. Pure rules first (thresholds, thin data, the reason
// sentences in Arabic and English), then the whole run on a real local MongoDB (levels before the test from the knowledge tracing
// ledger and from a kt-v1 replay of the evidence, earlier scores, classmates' times, events), routes, re-runs and the switch.

const T0 = new Date('2026-12-14T09:00:00Z').getTime();
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
let seq = 0;
const ev = (type: string, s: number, extra: Partial<SummaryEvent> = {}): SummaryEvent => ({ type: type as SummaryEvent['type'], at: at(s), seq: seq++, pageId: 'p1', ...extra });
const emptySummary = (over: Partial<AttemptSummary> = {}): AttemptSummary => ({ events: 0, pages: 1, devices: 1, leaves: 0, hiddenLeaves: 0, blurLeaves: 0, awayMs: 0, longestAwayMs: 0, pastes: 0, pasteChars: 0, copies: 0, firstEventAt: null, lastEventAt: null, questions: [], periods: [], ...over });
const level = (objectiveId: string, over: Partial<PriorLevel> = {}): PriorLevel => ({ objectiveId, source: 'kt_replay', p: 0.11, evidence: 4, ...over });

describe('words', () => {
  it('Arabic durations agree with the number; English is short', () => {
    expect(durationAr(1000)).toBe('ثانية واحدة');
    expect(durationAr(2000)).toBe('ثانيتين');
    expect(durationAr(2000, 'nom')).toBe('ثانيتان');
    expect(durationAr(7000)).toBe('7 ثوانٍ');
    expect(durationAr(45_000)).toBe('45 ثانية');
    expect(durationAr(120_000)).toBe('دقيقتين');
    expect(durationAr(200_000)).toBe('3 دقائق و20 ثانية');
    expect(durationAr(15 * 60_000)).toBe('15 دقيقة');
    expect(durationEn(200_000)).toBe('3 min 20 s');
    expect(durationEn(4000)).toBe('4 s');
    expect(durationEn(120_000)).toBe('2 min');
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});

describe('hard questions', () => {
  it('by difficulty, by Bloom level, or by few classmates right (only with enough classmates)', () => {
    expect(hardness({ id: 'a', difficulty: 4 }, undefined)).toEqual(['difficulty']);
    expect(hardness({ id: 'a', difficulty: 3, cognitiveLevel: 5 }, undefined)).toEqual(['bloom']);
    expect(hardness({ id: 'a', difficulty: 3, cognitiveLevel: 3 }, { answers: 10, correct: 3, times: [] })).toEqual(['classmates']);
    expect(hardness({ id: 'a', difficulty: 3 }, { answers: 4, correct: 0, times: [] })).toEqual([]); // too few classmates
    expect(hardness({ id: 'a', difficulty: 2 }, { answers: 10, correct: 6, times: [] })).toEqual([]);
  });
});

describe('unexpected_correct (track B model)', () => {
  // The model by hand: p = sigmoid(logit(L) + logit(d) - logit(0.65)), clipped to [0.02, 0.98].
  const logit = (x: number) => Math.log(x / (1 - x));
  const pOf = (L: number, d: number) => Math.min(0.98, Math.max(0.02, 1 / (1 + Math.exp(-(logit(L) + logit(d) - logit(0.65))))));
  const zOf = (ps: number[], right: number) => (right - ps.reduce((a, b) => a + b, 0)) / Math.sqrt(ps.reduce((a, p) => a + p * (1 - p), 0));
  const typed = (n: number, objectiveIds = ['O1'], format = 'fill_blank'): RuleQuestion[] => Array.from({ length: n }, (_, i) => ({ id: `t${i + 1}`, format, objectiveIds }));
  const allRight = (qs: RuleQuestion[]) => qs.map((q) => ({ questionId: q.id, correct: true }));

  it('10 typed answers right on an objective she was weak in: a medium flag with the model in the evidence', () => {
    const qs = typed(10);
    const f = unexpectedCorrect({ questions: qs, answers: allRight(qs), levels: [level('O1')], objectiveTitles: { O1: 'M.7.1 · Fractions' } })!;
    const p = pOf(0.11, 0.6);
    expect(f).toMatchObject({ type: 'unexpected_correct', routeKey: 'unexpected_correct', strength: 'medium' });
    expect(f.evidence).toMatchObject({ level: 'flag', items: 10, right: 10, expected: Math.round(10 * p * 10) / 10, thresholds: { flag: 6.13, review: 3.71, fromItems: 10 } });
    expect(f.evidence.z).toBeCloseTo(zOf(Array(10).fill(p), 10), 1);
    expect((f.evidence.questions as any[])[0]).toMatchObject({ questionId: 't1', right: true, level: 0.11, levelSource: 'kt_replay', levelEvidence: 4, objectiveId: 'O1', classmatesRightRate: 0.6, classmates: 0 });
    expect(f.evidence.confirm).toMatchObject({ questions: 2, objectiveId: 'O1', objectiveTitle: 'M.7.1 · Fractions' });
    expect(f.reason.ar).toBe('أجاب إجابةً صحيحة عن 10 من 10 أسئلةٍ مكتوبة، والمتوقع بحسب مستواه قبل الاختبار نحو سؤالٍ واحد.');
    expect(f.reason.en).toBe('Answered 10 of 10 written-answer questions correctly; from their level before this test, about 1 was expected.');
    // 8 of 10 still far above: the Arabic noun after "من" agrees with 30 too.
    const eight = unexpectedCorrect({ questions: qs, answers: qs.map((q, i) => ({ questionId: q.id, correct: i < 8 })), levels: [level('O1')] })!;
    expect(eight.evidence).toMatchObject({ right: 8, level: 'flag' });
    const many = typed(30);
    const thirty = unexpectedCorrect({ questions: many, answers: many.map((q, i) => ({ questionId: q.id, correct: i < 25 })), levels: [level('O1', { p: 0.2 })] })!;
    expect(thirty.reason.ar).toBe(`أجاب إجابةً صحيحة عن 25 من 30 سؤالًا مكتوبًا، والمتوقع بحسب مستواه قبل الاختبار نحو ${Math.round(30 * pOf(0.2, 0.6))}.`);
  });

  it('only questions that cannot be guessed count, from 10 of them; MCQ and true/false never', () => {
    const nine = typed(9);
    expect(unexpectedCorrect({ questions: nine, answers: allRight(nine), levels: [level('O1')] })).toBeNull();
    const mixed = [...nine, { id: 'm1', format: 'mcq', objectiveIds: ['O1'] }, { id: 'm2', format: 'true_false', objectiveIds: ['O1'] }];
    expect(unexpectedCorrect({ questions: mixed, answers: allRight(mixed), levels: [level('O1')] })).toBeNull();
    const ten = [...nine, { id: 'n1', format: 'numeric', objectiveIds: ['O1'] }];
    expect(unexpectedCorrect({ questions: ten, answers: allRight(ten), levels: [level('O1')] })?.evidence.items).toBe(10);
    const written = typed(10, ['O1'], 'free_response');
    expect(unexpectedCorrect({ questions: written, answers: allRight(written), levels: [level('O1')] })?.evidence.items).toBe(10);
    expect(bandFor(9)).toBeNull();
    expect([10, 14, 15, 29, 30, 39, 40, 99].map((n) => bandFor(n)!.flagZ)).toEqual([6.13, 6.13, 6.14, 5.99, 6.42, 6.42, 6.41, 6.41]);
  });

  it('a student with no known level (default 0.5) who gets everything right is not flagged; a level needs 3 pieces of evidence', () => {
    const qs = typed(10);
    expect(unexpectedCorrect({ questions: qs, answers: allRight(qs), levels: [] })).toBeNull();
    expect(unexpectedCorrect({ questions: qs, answers: allRight(qs), levels: [level('O1', { evidence: 2 })] })).toBeNull();
    // The weakest of a question's objectives counts.
    const two = typed(10, ['O1', 'O2']);
    const f = unexpectedCorrect({ questions: two, answers: allRight(two), levels: [level('O1', { p: 0.9 }), level('O2', { p: 0.05, source: 'kt_ledger' })] })!;
    expect((f.evidence.questions as any[])[0]).toMatchObject({ objectiveId: 'O2', level: 0.05, levelSource: 'kt_ledger' });
  });

  it('classmates set the difficulty from 5 of them (the student left out); most classmates right makes her right answers expected', () => {
    const qs = typed(10);
    const peers = (answers: number, correct: number) => Object.fromEntries(qs.map((q) => [q.id, { answers, correct, times: [] }]));
    const easy = unexpectedCorrect({ questions: qs, answers: allRight(qs), levels: [level('O1', { p: 0.3 })], peers: peers(10, 10) });
    expect(easy).toBeNull(); // everyone got them right
    const hard = unexpectedCorrect({ questions: qs, answers: allRight(qs), levels: [level('O1', { p: 0.3 })], peers: peers(10, 1) })!;
    expect((hard.evidence.questions as any[])[0]).toMatchObject({ classmatesRightRate: 0.1, classmates: 10 });
    const few = unexpectedCorrect({ questions: qs, answers: allRight(qs), levels: [level('O1')], peers: peers(4, 0) })!;
    expect((few.evidence.questions as any[])[0]).toMatchObject({ classmatesRightRate: 0.6, classmates: 0 });
  });

  it('the review level: only from 30 questions (hidden at first, route unexpected_correct_review); 10-29 questions skip it', () => {
    const at30 = typed(30);
    const r = unexpectedCorrect({ questions: at30, answers: allRight(at30), levels: [] })!; // z about 6.1: below 6.42, above 4.72
    expect(r).toMatchObject({ routeKey: 'unexpected_correct_review', strength: 'medium', evidence: { level: 'review', items: 30 } });
    expect(r.evidence.z).toBeCloseTo(zOf(Array(30).fill(pOf(0.5, 0.6)), 30), 1);
    const at25 = typed(25);
    expect(unexpectedCorrect({ questions: at25, answers: allRight(at25), levels: [] })).toBeNull(); // z about 5.6 < 5.99, no review level
    // Confirmation: the skill of the right answer the model expected least.
    const mixed = [...typed(29, ['O1']), { id: 'x1', format: 'fill_blank', objectiveIds: ['O9'] }];
    const c = unexpectedCorrect({ questions: mixed, answers: allRight(mixed), levels: [level('O9', { p: 0.02 })] })!;
    expect(c.evidence.confirm).toMatchObject({ questionId: 'x1', objectiveId: 'O9' });
  });
});

describe('score_jump', () => {
  const prior = (...scores: number[]) => scores.map((score, i) => ({ attemptId: `p${i}`, score, at: at(-86_400 * (i + 1)) }));
  it('far above the recent average: by size of the jump; never with too few earlier tests, a middling score, or a jumpy student', () => {
    const f = scoreJump({ score: 96, prior: prior(40, 45, 50, 41) })!;
    expect(f).toMatchObject({ type: 'score_jump', strength: 'high' });
    expect(f.reason.ar).toBe('حصل على 96٪ في هذا الاختبار، ومتوسطه في آخر 4 اختبارات في المادة نفسها 44٪.');
    expect(f.reason.en).toBe('Scored 96% on this test; their average over the last 4 tests in this subject was 44%.');
    expect(scoreJump({ score: 80, prior: prior(45, 45, 45) })!.strength).toBe('medium');
    expect(scoreJump({ score: 75, prior: prior(48, 50, 52) })!.strength).toBe('low');
    expect(scoreJump({ score: 92, prior: prior(40, 45) })).toBeNull(); // too few
    expect(scoreJump({ score: 55, prior: prior(10, 12, 14) })).toBeNull(); // below minScore
    expect(scoreJump({ score: 90, prior: prior(20, 90, 30, 85, 25) })).toBeNull(); // jumpy: jump < 2 sd
    expect(scoreJump({ score: 70, prior: prior(60, 62, 64) })).toBeNull(); // small jump
    expect(scoreJump({ score: null, prior: prior(40, 40, 40) })).toBeNull();
  });
});

describe('speed', () => {
  const qs = [{ id: 'q1', difficulty: 4 }, { id: 'q2', difficulty: 4 }, { id: 'q3' }, { id: 'q4' }, { id: 'q5' }];
  const answers = qs.map((q) => ({ questionId: q.id, correct: true }));
  const times = (map: Record<string, number>) => emptySummary({ questions: Object.entries(map).map(([questionId, ms]) => ({ questionId, viewToAnswerMs: ms, firstOpenedAt: null, firstAnsweredAt: null, lastAnsweredAt: null, leaves: 0, awayMs: 0, pastes: 0, pasteChars: 0, copies: 0, answerLength: null })) });
  const peers = (n: number, ms: number) => Object.fromEntries(qs.map((q) => [q.id, { answers: n, correct: n, times: Array(n).fill(ms) }]));
  it('a hard right answer much faster than the class and than the student: flagged; thin data or slow answers: nothing', () => {
    const f = speed({ questions: qs, answers, summary: times({ q1: 5000, q2: 40_000, q3: 40_000, q4: 40_000, q5: 40_000 }), peers: peers(6, 50_000) })!;
    expect(f).toMatchObject({ type: 'speed', strength: 'low' });
    expect(f.reason.ar).toBe('أجاب إجابةً صحيحة عن سؤالٍ صعبٍ واحد في وقتٍ أقصر بكثير من وسيط زملائه ومن وقته المعتاد (أسرعها في 5 ثوانٍ، ووسيط الصف 50 ثانية).');
    expect(f.reason.en).toBe('Answered 1 hard question correctly much faster than the class median and their own usual time (fastest 5 s; class median 50 s).');
    // Under 3 s counts twice: medium.
    expect(speed({ questions: qs, answers, summary: times({ q1: 2000, q2: 40_000, q3: 40_000, q4: 40_000, q5: 40_000 }), peers: peers(6, 50_000) })!.strength).toBe('medium');
    expect(speed({ questions: qs, answers, summary: times({ q1: 2000, q2: 3000, q3: 40_000, q4: 40_000, q5: 40_000 }), peers: peers(6, 50_000) })!.strength).toBe('high');
    // Too few classmates, too few own questions, an easy question, a wrong answer, or not much faster than the class: nothing.
    expect(speed({ questions: qs, answers, summary: times({ q1: 5000, q2: 40_000, q3: 40_000, q4: 40_000 }), peers: peers(4, 50_000) })).toBeNull();
    expect(speed({ questions: qs, answers, summary: times({ q1: 5000, q3: 40_000, q4: 40_000 }), peers: peers(6, 50_000) })).toBeNull();
    expect(speed({ questions: qs, answers, summary: times({ q3: 1000, q1: 40_000, q2: 40_000, q4: 40_000 }), peers: peers(6, 50_000) })).toBeNull();
    expect(speed({ questions: qs, answers: answers.map((a) => ({ ...a, correct: a.questionId !== 'q1' })), summary: times({ q1: 5000, q2: 40_000, q3: 40_000, q4: 40_000 }), peers: peers(6, 50_000) })).toBeNull();
    expect(speed({ questions: qs, answers, summary: times({ q1: 20_000, q2: 40_000, q3: 40_000, q4: 40_000 }), peers: peers(6, 50_000) })).toBeNull();
    // A fast student overall (fast on everything): not much faster than their own usual time.
    expect(speed({ questions: qs, answers, summary: times({ q1: 5000, q2: 6000, q3: 6000, q4: 6000 }), peers: peers(6, 50_000) })).toBeNull();
    expect(speed({ questions: qs, answers, summary: null, peers: peers(6, 50_000) })).toBeNull();
  });
});

describe('tab_leave and paste (from the recorded events)', () => {
  it('counts leaves of at least 2 s and the time away; strength by count or time', () => {
    seq = 0;
    const s = summarizeEvents([
      ev('attempt_opened', 0), ev('question_opened', 1, { questionId: 'q1' }),
      ev('page_hidden', 10), ev('page_visible', 70, { awayMs: 60_000 }),
      ev('window_blur', 80), ev('window_focus', 81, { awayMs: 1000 }), // under 2 s: not counted
      ev('question_opened', 90, { questionId: 'q2' }),
      ev('page_hidden', 100), ev('page_visible', 160, { awayMs: 60_000 }),
      ev('window_blur', 170), ev('window_focus', 240, { awayMs: 70_000 }),
    ], { endAt: at(300) });
    expect(s.periods).toHaveLength(4);
    expect(s.periods[0]).toMatchObject({ kind: 'hidden', ms: 60_000, questionId: 'q1', open: false });
    const f = tabLeave(s)!;
    expect(f).toMatchObject({ type: 'tab_leave', strength: 'medium' }); // 3 leaves, 190 s
    expect(f.evidence).toMatchObject({ leaves: 3, awayMs: 190_000, longestMs: 70_000, hiddenLeaves: 2, windowLeaves: 1, byQuestion: { q1: { leaves: 1, awayMs: 60_000 }, q2: { leaves: 2, awayMs: 130_000 } } });
    expect(f.reason.ar).toBe('ابتعد عن صفحة الاختبار (إلى تبويبٍ أو تطبيقٍ أو نافذةٍ أخرى) 3 مرات لمدة 3 دقائق و10 ثوانٍ إجمالًا، أطولها دقيقة واحدة و10 ثوانٍ.');
    expect(f.reason.en).toBe('Left the test page (another tab, app or window) 3 times for 3 min 10 s in total (longest 1 min 10 s).');
    // Two short leaves: below the low line.
    seq = 0;
    expect(tabLeave(summarizeEvents([ev('question_opened', 0, { questionId: 'q1' }), ev('page_hidden', 5), ev('page_visible', 15, { awayMs: 10_000 }), ev('page_hidden', 20), ev('page_visible', 30, { awayMs: 10_000 })]))).toBeNull();
    // Still away when the attempt ended (time ran out away): counted to the end.
    seq = 0;
    const open = summarizeEvents([ev('question_opened', 0, { questionId: 'q1' }), ev('page_hidden', 10)], { endAt: at(500) });
    expect(open.periods[0]).toMatchObject({ open: true, ms: 490_000 });
    expect(tabLeave(open)!.strength).toBe('high');
    expect(tabLeave(null)).toBeNull();
  });

  it('pastes of 20 characters or more into written answers; strength by characters or answers', () => {
    seq = 0;
    const s = summarizeEvents([
      ev('question_opened', 0, { questionId: 'q1' }), ev('paste', 5, { questionId: 'q1', textLength: 12 }), // short: ignored
      ev('question_opened', 10, { questionId: 'q2' }), ev('paste', 15, { questionId: 'q2', textLength: 160 }), ev('question_answered', 20, { questionId: 'q2', answerLength: 200 }),
    ]);
    const f = paste(s)!;
    expect(f).toMatchObject({ type: 'paste', strength: 'medium', evidence: { pasteChars: 160, answers: [{ questionId: 'q2', pastes: 1, pasteChars: 160, answerLength: 200, shareOfAnswer: 0.8 }] } });
    expect(f.reason.ar).toBe('لصق نصًّا في إجابةٍ مكتوبة واحدة (عدد الأحرف الملصقة 160).');
    expect(f.reason.en).toBe('Pasted text into 1 written answer (160 characters pasted).');
    seq = 0;
    expect(paste(summarizeEvents([ev('question_opened', 0, { questionId: 'q1' }), ev('paste', 5, { questionId: 'q1', textLength: 8 })]))).toBeNull();
    seq = 0;
    const two = paste(summarizeEvents([ev('paste', 5, { questionId: 'a', textLength: 30 }), ev('paste', 6, { questionId: 'b', textLength: 30 })]))!;
    expect(two.strength).toBe('medium');
    expect(two.reason.ar).toBe('لصق نصًّا في إجابتين مكتوبتين (عدد الأحرف الملصقة 60).');
  });
});

describe('the whole run (database)', () => {
  const ON = 'EIR-ON';
  const STU = 'S-1';
  const startedAt = new Date(T0);
  const submittedAt = new Date(T0 + 30 * 60_000);
  type Models = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  let M: Models;
  let run: typeof import('../src/examIntegrity/runRules');
  const evDoc = (attemptId: string, studentId: string, type: string, s: number, extra: Record<string, unknown> = {}) =>
    ({ id: `e-${attemptId}-${seq}`, institutionId: ON, studentId, attemptId, kind: 'assignment', assessmentId: 'AS-1', type, at: new Date(T0 + s * 1000), receivedAt: new Date(), deviceHash: 'd', pageId: `pg-${attemptId}`, seq: seq++, ...extra });
  // Ten typed questions (q1-q5 on O1, q6-q10 on O2; q1 hard) and one multiple-choice question (q11, not counted by
  // unexpected_correct).
  const TYPED = Array.from({ length: 10 }, (_, i) => `q${i + 1}`);
  const ALL = [...TYPED, 'q11'];
  const QUESTIONS = [
    ...TYPED.map((id, i) => ({ id, type: 'short-answer', objectiveIds: [i < 5 ? 'O1' : 'O2'], difficulty: i === 0 ? 4 : 2 })),
    { id: 'q11', type: 'multiple-choice', options: ['a', 'b', 'c', 'd'], objectiveIds: ['O3'], difficulty: 2 },
  ];
  const right = (ids: string[]) => ids.map((questionId) => ({ questionId, questionText: '', studentAnswer: 'x', isCorrect: true, explanation: '', points: 1, maxPoints: 1 }));
  const wrong = (ids: string[]) => ids.map((questionId) => ({ questionId, questionText: '', studentAnswer: 'y', isCorrect: false, explanation: '', points: 0, maxPoints: 1 }));
  const KT_PARAMS = { L0: 0.2, T: 0.1, S: 0.1, G: 0.25, H: 7, H0: 7 };

  beforeAll(async () => {
    await startDb('examintegrityrules');
    process.env.LMS_EXAM_INTEGRITY_SCHOOLS = ON;
    process.env.KT_ENGINE = 'shadow';
    process.env.KT_ENGINE_ON_SCHOOLS = ON;
    M = {
      ...(await import('../src/models/AssessmentAttempt')), ...(await import('../src/models/Assessment')), ...(await import('../src/models/Assignment')),
      ...(await import('../src/models/KtLedger')), ...(await import('../src/models/LearningEvidence')), ...(await import('../src/models/LearningObjective')),
      ...(await import('../src/examIntegrity/models')),
    };
    run = await import('../src/examIntegrity/runRules');
    await M.AssessmentVersion.collection.insertOne({ assessmentId: 'AS-1', version: 1, title: 'Unit test', subject: 'Maths', questions: QUESTIONS });
    await M.Assignment.collection.insertOne({ id: 'ASG-1', institutionId: ON, classId: 'CLS-1', assessmentId: 'AS-1', assessmentVersion: 1, title: 'Unit test', dueAt: new Date(), createdBy: 'T-1' });
    await M.LearningObjective.collection.insertOne({ id: 'O1', code: 'M.7.1', title: 'Fractions', curriculumId: 'C', institutionId: ON });
    // O1, knowledge tracing: three pieces of evidence before the start, the last P(mastery) 0.1 three days before (forgetting moves it
    // towards L0 by the start); a later row (after the start) is ignored.
    for (const [i, p] of [0.15, 0.12, 0.1].entries()) {
      await M.KtLedgerRow.collection.insertOne({ event_id: `k${i}`, learner_id: STU, skill_id: 'O1', kind: 'evidence', replay_run_id: 'live', source_evidence_id: `ev${i}`, occurred_at: new Date(T0 - (5 - i) * 86_400_000), recorded_at: new Date(T0 - (5 - i) * 86_400_000), p_after: p, half_life_after: 7, params: KT_PARAMS });
    }
    await M.KtLedgerRow.collection.insertOne({ event_id: 'k-late', learner_id: STU, skill_id: 'O1', kind: 'evidence', replay_run_id: 'live', source_evidence_id: 'ev-late', occurred_at: new Date(T0 + 3600_000), recorded_at: new Date(), p_after: 0.9, half_life_after: 7, params: KT_PARAMS });
    // O2, no KT rows: a kt-v1 replay of four wrong independent answers before the start.
    for (let i = 0; i < 4; i++) {
      await M.LearningEvidence.collection.insertOne({ id: `le${i}`, studentId: STU, objectiveId: 'O2', sourceEventId: `se${i}`, evidenceType: 'independent_assessment', result: 'incorrect', normalizedScore: 0, assistanceLevel: 'none', reliabilityWeight: 1, evidenceVersion: 'x', itemKey: `item${i}`, occurredAt: new Date(T0 - (i + 2) * 86_400_000), recordedAt: new Date() });
    }
    // Earlier tests in the subject: 40, 45, 50 (another test of the student's, graded).
    for (const [i, score] of [40, 45, 50].entries()) {
      await M.AssessmentAttempt.collection.insertOne({ id: `prior-${i}`, studentId: STU, institutionId: ON, assessmentId: `AS-P${i}`, assessmentTitle: `Quiz ${i}`, subject: 'Maths', status: 'submitted', score, startedAt: new Date(T0 - (i + 2) * 86_400_000), submittedAt: new Date(T0 - (i + 2) * 86_400_000 + 600_000), answers: [], history: [] });
    }
    // Six classmates: every question in about 60 s; the typed ones wrong, q11 right.
    for (let c = 0; c < 6; c++) {
      const id = `peer-${c}`;
      await M.AssessmentAttempt.collection.insertOne({ id, studentId: `S-P${c}`, institutionId: ON, assessmentId: 'AS-1', assignmentId: 'ASG-1', assessmentVersion: 1, subject: 'Maths', status: 'submitted', gradingStatus: 'released', score: 80, startedAt, submittedAt, answers: [...wrong(TYPED), ...right(['q11'])], history: [] });
      const evs = [evDoc(id, `S-P${c}`, 'attempt_opened', 0)];
      let s = 1;
      for (const q of ALL) { evs.push(evDoc(id, `S-P${c}`, 'question_opened', s, { questionId: q })); s += 60; evs.push(evDoc(id, `S-P${c}`, 'question_answered', s, { questionId: q })); s += 1; }
      await M.ExamIntegrityEvent.collection.insertMany(evs);
    }
    // The student: everything right, 90%; q1 in 2 s (others about 40 s), away twice for 100 s, 200 characters pasted into q3.
    await M.AssessmentAttempt.collection.insertOne({ id: 'A-1', studentId: STU, institutionId: ON, assessmentId: 'AS-1', assessmentTitle: 'Unit test', assignmentId: 'ASG-1', assessmentVersion: 1, subject: 'Maths', status: 'submitted', gradingStatus: 'released', score: 90, startedAt, submittedAt, answers: right(ALL), history: [] });
    const mine = [
      evDoc('A-1', STU, 'attempt_opened', 0), evDoc('A-1', STU, 'question_opened', 1, { questionId: 'q1' }), evDoc('A-1', STU, 'question_answered', 3, { questionId: 'q1' }),
      evDoc('A-1', STU, 'question_opened', 4, { questionId: 'q2' }), evDoc('A-1', STU, 'page_hidden', 10, { questionId: 'q2' }), evDoc('A-1', STU, 'page_visible', 110, { questionId: 'q2', awayMs: 100_000 }),
      evDoc('A-1', STU, 'question_answered', 140, { questionId: 'q2' }),
      evDoc('A-1', STU, 'question_opened', 141, { questionId: 'q3' }), evDoc('A-1', STU, 'paste', 150, { questionId: 'q3', textLength: 200 }), evDoc('A-1', STU, 'question_answered', 181, { questionId: 'q3', answerLength: 210 }),
      evDoc('A-1', STU, 'question_opened', 182, { questionId: 'q4' }), evDoc('A-1', STU, 'window_blur', 190, { questionId: 'q4' }), evDoc('A-1', STU, 'window_focus', 290, { questionId: 'q4', awayMs: 100_000 }),
      evDoc('A-1', STU, 'question_answered', 322, { questionId: 'q4' }),
    ];
    let t = 323;
    for (const q of ALL.slice(4)) { mine.push(evDoc('A-1', STU, 'question_opened', t, { questionId: q }), evDoc('A-1', STU, 'question_answered', t + 40, { questionId: q })); t += 41; }
    mine.push(evDoc('A-1', STU, 'attempt_closed', t));
    await M.ExamIntegrityEvent.collection.insertMany(mine);
  }, 120_000);
  afterAll(async () => { for (const k of ['LMS_EXAM_INTEGRITY_SCHOOLS', 'KT_ENGINE', 'KT_ENGINE_ON_SCHOOLS']) delete process.env[k]; await stopDb(); });

  it('levels before the test: the KT ledger with forgetting where KT is on, a kt-v1 replay of the evidence otherwise; thin evidence is left out', async () => {
    const levels = await run.levelsBefore({ studentId: STU, institutionId: ON, startedAt }, ['O1', 'O2', 'O3']);
    // O1: 0.1 three days before the start, half-life 7 days: 0.2 - 0.1 * 2^(-3/7).
    expect(levels[0]).toEqual({ objectiveId: 'O1', source: 'kt_ledger', p: Math.round((0.2 - 0.1 * 2 ** (-3 / 7)) * 1000) / 1000, evidence: 3 });
    expect(levels[1]).toMatchObject({ objectiveId: 'O2', source: 'kt_replay', evidence: 4 });
    expect(levels[1].p).toBeLessThan(0.2);
    expect(levels).toHaveLength(2); // O3: no evidence
    // Knowledge tracing off for the school: the replay only (O1 has no LearningEvidence: left out).
    process.env.KT_ENGINE_ON_SCHOOLS = 'OTHER';
    process.env.KT_ENGINE = 'off';
    expect((await run.levelsBefore({ studentId: STU, institutionId: ON, startedAt }, ['O1', 'O2'])).map((l) => [l.objectiveId, l.source])).toEqual([['O2', 'kt_replay']]);
    process.env.KT_ENGINE = 'shadow';
    process.env.KT_ENGINE_ON_SCHOOLS = ON;
  });

  it('raises unexpected_correct for the teacher and the four context signals, once; a re-run updates in place and keeps a review', async () => {
    const r = await run.runIntegrityRules('A-1');
    expect(r.ran).toBe(true);
    expect(Object.fromEntries(r.raised.map((f) => [f.type, [f.strength, f.route]]))).toEqual({
      unexpected_correct: ['medium', 'flag_teacher'], score_jump: ['medium', 'signal_only'], speed: ['medium', 'signal_only'], tab_leave: ['medium', 'signal_only'], paste: ['medium', 'signal_only'],
    });
    const flags = await M.ExamIntegrityFlag.find({ attemptId: 'A-1' }).lean();
    expect(flags).toHaveLength(5);
    for (const f of flags) expect(f).toMatchObject({ institutionId: ON, studentId: STU, classId: 'CLS-1', subject: 'Maths', source: 'rules', detectorVersion: 'rules-v2', status: 'new' });
    const uc = flags.find((f: any) => f.type === 'unexpected_correct');
    expect(uc.evidence).toMatchObject({ level: 'flag', items: 10, right: 10, model: 'unexpected-correct-v1' });
    expect(uc.evidence.questions.find((q: any) => q.questionId === 'q1')).toMatchObject({ levelSource: 'kt_ledger', objectiveId: 'O1', classmatesRightRate: 0.02, classmates: 6 });
    expect(uc.evidence.questions.find((q: any) => q.questionId === 'q6')).toMatchObject({ levelSource: 'kt_replay', objectiveId: 'O2' });
    expect(uc.evidence.questions.map((q: any) => q.questionId)).not.toContain('q11');
    expect(uc.reason.ar).toMatch(/^أجاب إجابةً صحيحة عن 10 من 10 أسئلةٍ مكتوبة، والمتوقع بحسب مستواه قبل الاختبار (أقل من سؤالٍ واحد|نحو سؤالٍ واحد)\.$/);
    expect(flags.find((f: any) => f.type === 'score_jump').evidence).toMatchObject({ score: 90, priorMean: 45, jump: 45 });
    expect(flags.find((f: any) => f.type === 'speed').evidence.hits).toEqual([expect.objectContaining({ questionId: 'q1', ms: 2000, classmates: 6 })]);
    expect(flags.find((f: any) => f.type === 'paste').evidence).toMatchObject({ pasteChars: 200 });
    expect(JSON.stringify(flags)).not.toMatch(/studentAnswer|questionText/);

    const { reviewFlag } = await import('../src/examIntegrity/flagStore');
    await reviewFlag(uc.id, 'normal', { id: 'T-1', name: 'Teacher' });
    const again = await run.runIntegrityRules('A-1');
    expect(again.raised).toHaveLength(5);
    const after = await M.ExamIntegrityFlag.find({ attemptId: 'A-1' }).lean();
    expect(after).toHaveLength(5);
    expect(after.find((f: any) => f.type === 'unexpected_correct')).toMatchObject({ status: 'normal', reviewedBy: 'T-1' });
    expect(after.every((f: any) => f.history.filter((h: any) => h.action === 'raised').length === 1)).toBe(true);
  });

  it('each rule goes where the config routes it; a route change moves the flag and is written to its history', async () => {
    const { RULES } = await import('../src/examIntegrity/rules.config');
    const routes = RULES.routes as Record<string, string>;
    const saved = { ...routes };
    try {
      routes.unexpected_correct = 'trigger_confirmation';
      routes.tab_leave = 'flag_teacher';
      const r = await run.runIntegrityRules('A-1');
      expect(Object.fromEntries(r.raised.map((f) => [f.type, f.route]))).toMatchObject({ unexpected_correct: 'trigger_confirmation', tab_leave: 'flag_teacher', score_jump: 'signal_only' });
      const after = await M.ExamIntegrityFlag.find({ attemptId: 'A-1' }).lean();
      const uc = after.find((f: any) => f.type === 'unexpected_correct');
      expect(uc).toMatchObject({ route: 'trigger_confirmation', status: 'normal' }); // the review stays
      expect(uc.history.at(-1)).toMatchObject({ action: 'route_changed', from: 'flag_teacher', to: 'trigger_confirmation' });
    } finally {
      Object.assign(routes, saved);
    }
    await run.runIntegrityRules('A-1');
    expect(Object.fromEntries((await M.ExamIntegrityFlag.find({ attemptId: 'A-1' }).lean()).map((f: any) => [f.type, f.route]))).toEqual({
      unexpected_correct: 'flag_teacher', score_jump: 'signal_only', speed: 'signal_only', tab_leave: 'signal_only', paste: 'signal_only',
    });
    // The review level stays hidden until both confirmation questions are wrong (step 8); a re-run then keeps it a teacher flag.
    expect(run.routeFor({ routeKey: 'unexpected_correct_review' })).toBe('trigger_confirmation');
    expect(run.routeFor({ routeKey: 'unexpected_correct_review' }, { bothWrong: false })).toBe('trigger_confirmation');
    expect(run.routeFor({ routeKey: 'unexpected_correct_review' }, { bothWrong: true })).toBe('flag_teacher');
    expect(run.routeFor({ routeKey: 'unexpected_correct' }, null)).toBe('flag_teacher');
    const { raiseFlag } = await import('../src/examIntegrity/flagStore');
    await expect(raiseFlag({ institutionId: ON, studentId: STU, attemptId: 'A-1', assessmentId: 'AS-1', type: 'paste', source: 'rules', strength: 'low', route: 'nowhere' as never, reason: { ar: 'س', en: 'x' }, evidence: {}, detectorVersion: 'v' })).rejects.toThrow(/route/);
  });

  it('a retake of the same test: no score_jump; not graded yet or the switch off: nothing runs', async () => {
    await M.AssessmentAttempt.collection.insertOne({ id: 'A-0', studentId: STU, institutionId: ON, assessmentId: 'AS-1', assignmentId: 'ASG-1', assessmentVersion: 1, subject: 'Maths', status: 'submitted', gradingStatus: 'released', score: 30, startedAt: new Date(T0 - 86_400_000), submittedAt: new Date(T0 - 86_400_000 + 600_000), answers: [], history: [] });
    await M.ExamIntegrityFlag.deleteMany({ attemptId: 'A-1' });
    expect((await run.runIntegrityRules('A-1')).raised.map((f) => f.type)).not.toContain('score_jump');
    await M.AssessmentAttempt.collection.deleteOne({ id: 'A-0' });

    await M.AssessmentAttempt.collection.insertOne({ id: 'A-2', studentId: STU, institutionId: ON, assessmentId: 'AS-1', assignmentId: 'ASG-1', assessmentVersion: 1, subject: 'Maths', status: 'submitted', gradingStatus: 'needs_review', score: 90, startedAt, submittedAt, answers: right(['q1']), history: [] });
    expect(await run.runIntegrityRules('A-2')).toMatchObject({ ran: false, skipped: 'not_graded' });
    process.env.LMS_EXAM_INTEGRITY_SCHOOLS = 'SOMEWHERE-ELSE';
    expect(await run.runIntegrityRules('A-1')).toMatchObject({ ran: false, skipped: 'switch_off' });
    expect(await run.sweepIntegrityRules({ now: submittedAt })).toMatchObject({ checked: 0 });
    process.env.LMS_EXAM_INTEGRITY_SCHOOLS = ON;
    expect(await run.runIntegrityRules('NOPE')).toMatchObject({ ran: false, skipped: 'no_attempt' });
  });

  it('the daily sweep re-checks recent graded attempts of the schools that have it on', async () => {
    const r = await run.sweepIntegrityRules({ now: new Date(submittedAt.getTime() + 86_400_000) });
    expect(r.failed).toBe(0);
    expect(r.checked).toBeGreaterThanOrEqual(8); // A-1, A-2, six classmates
    expect(r.raised).toBeGreaterThanOrEqual(5);
    expect(await run.sweepIntegrityRules({ now: new Date(submittedAt.getTime() + (RULES.sweep.days + 1) * 86_400_000) })).toMatchObject({ checked: 0 });
  });
});
