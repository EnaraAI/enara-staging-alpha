import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startDb, stopDb } from './kt/helpers';
import { durationAr, durationEn, hardness, median, paste, scoreJump, speed, tabLeave, weakButCorrect, type PriorLevel } from '../src/examIntegrity/rules';
import { RULES } from '../src/examIntegrity/rules.config';
import { summarizeEvents, type AttemptSummary, type SummaryEvent } from '../src/examIntegrity/summary';

// Exam integrity, step 2 (docs/lms/ANTI_CHEAT.md): the rule-based flags. Pure rules first (thresholds, thin data, the reason
// sentences in Arabic and English), then the whole run on a real local MongoDB (levels before the test from knowledge tracing and
// from mastery-v1, earlier scores, classmates' times, events), re-runs and the switch.

const T0 = new Date('2026-12-14T09:00:00Z').getTime();
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
let seq = 0;
const ev = (type: string, s: number, extra: Partial<SummaryEvent> = {}): SummaryEvent => ({ type: type as SummaryEvent['type'], at: at(s), seq: seq++, pageId: 'p1', ...extra });
const emptySummary = (over: Partial<AttemptSummary> = {}): AttemptSummary => ({ events: 0, pages: 1, devices: 1, leaves: 0, hiddenLeaves: 0, blurLeaves: 0, awayMs: 0, longestAwayMs: 0, pastes: 0, pasteChars: 0, copies: 0, firstEventAt: null, lastEventAt: null, questions: [], periods: [], ...over });
const level = (objectiveId: string, over: Partial<PriorLevel> = {}): PriorLevel => ({ objectiveId, source: 'mastery', weak: true, veryWeak: false, status: 'developing', p: 0.6, evidence: 4, ...over });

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

describe('weak_but_correct', () => {
  const qs = [
    { id: 'q1', objectiveIds: ['O1'], difficulty: 4 },
    { id: 'q2', objectiveIds: ['O2'], cognitiveLevel: 5 },
    { id: 'q3', objectiveIds: ['O3'], difficulty: 5 },
    { id: 'q4', objectiveIds: ['O1'], difficulty: 1 },
  ];
  it('one hard question right on a weak objective: low; very weak and several: stronger; wrong or easy answers do not count', () => {
    const one = weakButCorrect({ questions: qs, answers: [{ questionId: 'q1', correct: true }, { questionId: 'q4', correct: true }], levels: [level('O1')] })!;
    expect(one).toMatchObject({ type: 'weak_but_correct', strength: 'low' });
    expect(one.reason.ar).toBe('أجاب إجابةً صحيحة عن سؤالٍ صعبٍ واحد في هدفٍ كان مستواه فيه قبل الاختبار ضعيفًا.');
    expect(one.reason.en).toBe('Answered 1 hard question correctly on 1 objective where their level before this test was weak.');
    expect((one.evidence.hits as any[]).map((h) => h.questionId)).toEqual(['q1']);
    const two = weakButCorrect({ questions: qs, answers: ['q1', 'q2'].map((questionId) => ({ questionId, correct: true })), levels: [level('O1'), level('O2', { veryWeak: true, status: 'emerging' })] })!;
    expect(two.strength).toBe('medium'); // 1 + 2 points
    expect(two.reason.ar).toBe('أجاب إجابةً صحيحة عن سؤالين صعبين في هدفين كان مستواه فيهما قبل الاختبار ضعيفًا.');
    const three = weakButCorrect({ questions: qs, answers: ['q1', 'q2', 'q3'].map((questionId) => ({ questionId, correct: true })), levels: ['O1', 'O2', 'O3'].map((o) => level(o, { veryWeak: true })) })!;
    expect(three.strength).toBe('high');
    expect(three.reason.ar).toBe('أجاب إجابةً صحيحة عن 3 أسئلةٍ صعبة في 3 أهداف كان مستواه فيها قبل الاختبار ضعيفًا.');
    expect(weakButCorrect({ questions: qs, answers: [{ questionId: 'q1', correct: false }], levels: [level('O1')] })).toBeNull();
    expect(weakButCorrect({ questions: qs, answers: [{ questionId: 'q1', correct: true }], levels: [level('O1', { weak: false })] })).toBeNull();
    expect(weakButCorrect({ questions: qs, answers: [{ questionId: 'q1', correct: true }], levels: [] })).toBeNull(); // level unknown: nothing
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
  const QUESTIONS = [
    { id: 'q1', type: 'multiple-choice', objectiveIds: ['O1'], difficulty: 4 },
    { id: 'q2', type: 'multiple-choice', objectiveIds: ['O2'], cognitiveLevel: 5 },
    { id: 'q3', type: 'short-answer', objectiveIds: ['O3'], difficulty: 2 },
    { id: 'q4', type: 'multiple-choice', objectiveIds: ['O3'], difficulty: 2 },
    { id: 'q5', type: 'multiple-choice', objectiveIds: ['O3'], difficulty: 2 },
  ];
  const right = (ids: string[]) => ids.map((questionId) => ({ questionId, questionText: '', studentAnswer: 'x', isCorrect: true, explanation: '', points: 1, maxPoints: 1 }));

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
    // O1, knowledge tracing: three pieces of evidence before the start, P(mastery) 0.2 (very weak); a later row (after the start) is ignored.
    for (const [i, p] of [0.15, 0.18, 0.2].entries()) {
      await M.KtLedgerRow.collection.insertOne({ event_id: `k${i}`, learner_id: STU, skill_id: 'O1', kind: 'evidence', replay_run_id: 'live', source_evidence_id: `ev${i}`, occurred_at: new Date(T0 - (5 - i) * 86_400_000), recorded_at: new Date(T0 - (5 - i) * 86_400_000), p_after: p });
    }
    await M.KtLedgerRow.collection.insertOne({ event_id: 'k-late', learner_id: STU, skill_id: 'O1', kind: 'evidence', replay_run_id: 'live', source_evidence_id: 'ev-late', occurred_at: new Date(T0 + 3600_000), recorded_at: new Date(), p_after: 0.9 });
    // O2, no KT rows: mastery-v1 from four wrong independent answers before the start (emerging).
    for (let i = 0; i < 4; i++) {
      await M.LearningEvidence.collection.insertOne({ id: `le${i}`, studentId: STU, objectiveId: 'O2', sourceEventId: `se${i}`, evidenceType: 'independent_assessment', result: 'incorrect', normalizedScore: 0, assistanceLevel: 'none', reliabilityWeight: 1, evidenceVersion: 'x', itemKey: `item${i}`, occurredAt: new Date(T0 - (i + 2) * 86_400_000), recordedAt: new Date() });
    }
    // Earlier tests in the subject: 40, 45, 50 (another test of the student's, graded).
    for (const [i, score] of [40, 45, 50].entries()) {
      await M.AssessmentAttempt.collection.insertOne({ id: `prior-${i}`, studentId: STU, institutionId: ON, assessmentId: `AS-P${i}`, assessmentTitle: `Quiz ${i}`, subject: 'Maths', status: 'submitted', score, startedAt: new Date(T0 - (i + 2) * 86_400_000), submittedAt: new Date(T0 - (i + 2) * 86_400_000 + 600_000), answers: [], history: [] });
    }
    // Six classmates: q1 and q2 in about 60 s each, everything right.
    for (let c = 0; c < 6; c++) {
      const id = `peer-${c}`;
      await M.AssessmentAttempt.collection.insertOne({ id, studentId: `S-P${c}`, institutionId: ON, assessmentId: 'AS-1', assignmentId: 'ASG-1', assessmentVersion: 1, subject: 'Maths', status: 'submitted', gradingStatus: 'released', score: 80, startedAt, submittedAt, answers: right(['q1', 'q2', 'q3', 'q4', 'q5']), history: [] });
      const evs = [evDoc(id, `S-P${c}`, 'attempt_opened', 0)];
      let s = 1;
      for (const q of ['q1', 'q2', 'q3', 'q4', 'q5']) { evs.push(evDoc(id, `S-P${c}`, 'question_opened', s, { questionId: q })); s += 60; evs.push(evDoc(id, `S-P${c}`, 'question_answered', s, { questionId: q })); s += 1; }
      await M.ExamIntegrityEvent.collection.insertMany(evs);
    }
    // The student: everything right, 90%; q1 in 2 s (others about 40 s), away twice for 100 s, 200 characters pasted into q3.
    await M.AssessmentAttempt.collection.insertOne({ id: 'A-1', studentId: STU, institutionId: ON, assessmentId: 'AS-1', assessmentTitle: 'Unit test', assignmentId: 'ASG-1', assessmentVersion: 1, subject: 'Maths', status: 'submitted', gradingStatus: 'released', score: 90, startedAt, submittedAt, answers: right(['q1', 'q2', 'q3', 'q4', 'q5']), history: [] });
    const mine = [
      evDoc('A-1', STU, 'attempt_opened', 0), evDoc('A-1', STU, 'question_opened', 1, { questionId: 'q1' }), evDoc('A-1', STU, 'question_answered', 3, { questionId: 'q1' }),
      evDoc('A-1', STU, 'question_opened', 4, { questionId: 'q2' }), evDoc('A-1', STU, 'page_hidden', 10, { questionId: 'q2' }), evDoc('A-1', STU, 'page_visible', 110, { questionId: 'q2', awayMs: 100_000 }),
      evDoc('A-1', STU, 'question_answered', 140, { questionId: 'q2' }),
      evDoc('A-1', STU, 'question_opened', 141, { questionId: 'q3' }), evDoc('A-1', STU, 'paste', 150, { questionId: 'q3', textLength: 200 }), evDoc('A-1', STU, 'question_answered', 181, { questionId: 'q3', answerLength: 210 }),
      evDoc('A-1', STU, 'question_opened', 182, { questionId: 'q4' }), evDoc('A-1', STU, 'window_blur', 190, { questionId: 'q4' }), evDoc('A-1', STU, 'window_focus', 290, { questionId: 'q4', awayMs: 100_000 }),
      evDoc('A-1', STU, 'question_answered', 322, { questionId: 'q4' }),
      evDoc('A-1', STU, 'question_opened', 323, { questionId: 'q5' }), evDoc('A-1', STU, 'question_answered', 363, { questionId: 'q5' }),
      evDoc('A-1', STU, 'attempt_closed', 364),
    ];
    await M.ExamIntegrityEvent.collection.insertMany(mine);
  }, 120_000);
  afterAll(async () => { for (const k of ['LMS_EXAM_INTEGRITY_SCHOOLS', 'KT_ENGINE', 'KT_ENGINE_ON_SCHOOLS']) delete process.env[k]; await stopDb(); });

  it('levels before the test: knowledge tracing where it has evidence, mastery-v1 otherwise; thin evidence is left out', async () => {
    const levels = await run.levelsBefore({ studentId: STU, institutionId: ON, startedAt }, ['O1', 'O2', 'O3']);
    expect(levels).toEqual([
      { objectiveId: 'O1', source: 'kt', p: 0.2, status: null, evidence: 3, weak: true, veryWeak: true },
      expect.objectContaining({ objectiveId: 'O2', source: 'mastery', status: 'emerging', evidence: 4, weak: true, veryWeak: true }),
    ]);
    // Knowledge tracing off for the school: mastery-v1 only (O1 has no mastery evidence: left out).
    process.env.KT_ENGINE_ON_SCHOOLS = 'OTHER';
    process.env.KT_ENGINE = 'off';
    expect((await run.levelsBefore({ studentId: STU, institutionId: ON, startedAt }, ['O1', 'O2'])).map((l) => l.objectiveId)).toEqual(['O2']);
    process.env.KT_ENGINE = 'shadow';
    process.env.KT_ENGINE_ON_SCHOOLS = ON;
  });

  it('raises all five flags with their evidence, once; a re-run updates in place and keeps a review', async () => {
    const r = await run.runIntegrityRules('A-1');
    expect(r.ran).toBe(true);
    expect(Object.fromEntries(r.raised.map((f) => [f.type, f.strength]))).toEqual({ weak_but_correct: 'high', score_jump: 'medium', speed: 'medium', tab_leave: 'medium', paste: 'medium' });
    const flags = await M.ExamIntegrityFlag.find({ attemptId: 'A-1' }).lean();
    expect(flags).toHaveLength(5);
    for (const f of flags) expect(f).toMatchObject({ institutionId: ON, studentId: STU, classId: 'CLS-1', subject: 'Maths', source: 'rules', detectorVersion: 'rules-v1', status: 'new' });
    const weak = flags.find((f: any) => f.type === 'weak_but_correct');
    expect(weak.evidence.hits.map((h: any) => [h.questionId, h.levelBefore.source, h.objectiveTitle])).toEqual([['q1', 'kt', 'M.7.1 · Fractions'], ['q2', 'mastery', null]]);
    expect(flags.find((f: any) => f.type === 'score_jump').evidence).toMatchObject({ score: 90, priorMean: 45, jump: 45 });
    expect(flags.find((f: any) => f.type === 'speed').evidence.hits).toEqual([expect.objectContaining({ questionId: 'q1', ms: 2000, classmates: 6 })]);
    expect(flags.find((f: any) => f.type === 'paste').evidence).toMatchObject({ pasteChars: 200 });
    expect(JSON.stringify(flags)).not.toMatch(/studentAnswer|questionText/);

    const { reviewFlag } = await import('../src/examIntegrity/flagStore');
    await reviewFlag(flags.find((f: any) => f.type === 'tab_leave').id, 'normal', { id: 'T-1', name: 'Teacher' });
    const again = await run.runIntegrityRules('A-1');
    expect(again.raised).toHaveLength(5);
    const after = await M.ExamIntegrityFlag.find({ attemptId: 'A-1' }).lean();
    expect(after).toHaveLength(5);
    expect(after.find((f: any) => f.type === 'tab_leave')).toMatchObject({ status: 'normal', reviewedBy: 'T-1' });
    expect(after.every((f: any) => f.history.filter((h: any) => h.action === 'raised').length === 1)).toBe(true);
  });

  it('each rule goes where the config routes it (flag_teacher by default); a route change moves the flag and is written to its history', async () => {
    const before = await M.ExamIntegrityFlag.find({ attemptId: 'A-1' }).lean();
    expect(before.every((f: any) => f.route === 'flag_teacher')).toBe(true);
    const { RULES } = await import('../src/examIntegrity/rules.config');
    const routes = RULES.routes as Record<string, string>;
    const saved = { ...routes };
    try {
      routes.weak_but_correct = 'trigger_confirmation';
      routes.tab_leave = 'signal_only';
      const r = await run.runIntegrityRules('A-1');
      expect(Object.fromEntries(r.raised.map((f) => [f.type, f.route]))).toMatchObject({ weak_but_correct: 'trigger_confirmation', tab_leave: 'signal_only', score_jump: 'flag_teacher' });
      const after = await M.ExamIntegrityFlag.find({ attemptId: 'A-1' }).lean();
      const weak = after.find((f: any) => f.type === 'weak_but_correct');
      expect(weak.route).toBe('trigger_confirmation');
      expect(weak.history.at(-1)).toMatchObject({ action: 'route_changed', from: 'flag_teacher', to: 'trigger_confirmation' });
      expect(after.find((f: any) => f.type === 'tab_leave')).toMatchObject({ route: 'signal_only', status: 'normal' }); // the review stays
    } finally {
      Object.assign(routes, saved);
    }
    await run.runIntegrityRules('A-1');
    expect((await M.ExamIntegrityFlag.find({ attemptId: 'A-1' }).lean()).every((f: any) => f.route === 'flag_teacher')).toBe(true);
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
