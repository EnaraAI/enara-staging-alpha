import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Prediction, database side (predictionService.ts) with the models replaced by in-memory stand-ins, so the joins, the teacher
// view, the freeze and the calibration report run without a database. Each stand-in returns its fixed rows for any filter.

const db = vi.hoisted(() => ({
  kt: [] as Record<string, unknown>[],
  objectives: [] as Record<string, unknown>[],
  mastery: [] as Record<string, unknown>[],
  assignment: null as Record<string, unknown> | null,
  version: null as Record<string, unknown> | null,
  versions: [] as Record<string, unknown>[],
  attempts: [] as Record<string, unknown>[],
  calib: [] as Record<string, unknown>[],
  links: null as Record<string, unknown>[] | null,
}));

const chain = (get: () => unknown) => {
  const o: Record<string, unknown> = {};
  for (const k of ['select', 'sort', 'limit', 'lean', 'project']) o[k] = () => o;
  o.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(get()).then(res, rej);
  o.toArray = () => Promise.resolve(get());
  return o;
};

vi.mock('../src/models/KtLedger', () => ({ KtMasteryState: { find: () => chain(() => db.kt) }, KtLedgerRow: {}, KtLearnerProfile: {} }));
vi.mock('../src/models/LearningObjective', () => ({ LearningObjective: { find: () => chain(() => db.objectives) } }));
vi.mock('../src/models/StudentObjectiveMastery', () => ({ StudentObjectiveMastery: { find: () => chain(() => db.mastery) } }));
vi.mock('../src/models/Assignment', () => ({ Assignment: { findOne: () => chain(() => db.assignment) } }));
vi.mock('../src/models/Assessment', () => ({ AssessmentVersion: { findOne: () => chain(() => db.version), find: () => chain(() => db.versions) }, Assessment: {} }));
vi.mock('../src/models/AssessmentAttempt', () => ({ AssessmentAttempt: { find: () => chain(() => db.attempts) } }));
vi.mock('../src/models/PredictionCalibration', () => ({
  PredictionCalibration: {
    create: async (row: Record<string, unknown>) => {
      if (db.calib.some((r) => r.attemptId === row.attemptId)) throw Object.assign(new Error('dup'), { code: 11000 });
      db.calib.push(JSON.parse(JSON.stringify(row)));
      return row;
    },
    find: () => chain(() => db.calib),
  },
}));

import mongoose from 'mongoose';
import { calibrationReport, classPrediction, freezePredictionSafely, outcomeLinksFor } from '../src/services/prediction/predictionService';

const prev = process.env.ENARA_ENGINE_V2;
const NOW = new Date('2026-12-18T10:00:00Z');
const day = (n: number) => new Date(+NOW + n * 86_400_000);

// The outcome map's collection, read by name through mongoose.connection.db.
Object.defineProperty(mongoose.connection, 'db', {
  configurable: true,
  get: () => ({
    listCollections: () => ({ toArray: async () => (db.links ? [{ name: 'objective_outcome_links' }] : []) }),
    collection: () => ({ find: () => chain(() => db.links ?? []) }),
  }),
});

beforeEach(() => {
  process.env.ENARA_ENGINE_V2 = 'prediction';
  db.objectives = [
    { id: 'A', code: 'M6.1', title: 'Fractions', curriculumKey: 'sa-moe', level: 'G6', subjectKey: 'math', kt: { L0: 0.2 } },
    { id: 'B', code: 'M6.2', title: 'Decimals', curriculumKey: 'sa-moe', level: 'G6', subjectKey: 'math' },
  ];
  // s1 strong on A and B; s2 weak on A, no evidence on B (the class mean, here s1's level, fills it with m = 2: wide).
  db.kt = [
    { learner_id: 's1', skill_id: 'A', p_mastery: 0.97, l0: 0.2, half_life: 30, last_evidence_at: day(-1), evidence_count: 20 },
    { learner_id: 's1', skill_id: 'B', p_mastery: 0.95, l0: 0.2, half_life: 30, last_evidence_at: day(-1), evidence_count: 20 },
    { learner_id: 's2', skill_id: 'A', p_mastery: 0.35, l0: 0.2, half_life: 30, last_evidence_at: day(-1), evidence_count: 12 },
  ];
  db.mastery = [];
  const questions = [
    ...Array.from({ length: 6 }, (_, i) => ({ id: `qa${i}`, type: 'multiple-choice', options: ['a', 'b', 'c', 'd'], objectiveIds: ['A'] })),
    ...Array.from({ length: 4 }, (_, i) => ({ id: `qb${i}`, type: 'short-answer', objectiveIds: ['B'], points: 2 })),
  ];
  db.version = { assessmentId: 'as1', version: 1, questions };
  db.assignment = { id: 'asg1', assessmentId: 'as1', assessmentVersion: 1, title: 'Unit test', classId: 'c1', opensAt: day(-1), dueAt: day(3), state: 'published' };
  db.versions = [];
  db.attempts = [];
  db.calib = [];
  db.links = null;
});
afterEach(() => { process.env.ENARA_ENGINE_V2 = prev; });

const cls = { id: 'c1', institutionId: 'sch', curriculumId: 'cur' };
const students = [{ id: 's1', name: 'One' }, { id: 's2', name: 'Two' }];

// Earlier released attempts on another assessment: s1 got 19 of 20 right, s2 6 of 20 (the blend's running term; also the school's g).
const history = () => [
  { id: 'h1', studentId: 's1', status: 'submitted', gradingStatus: 'released', score: 95, submittedAt: day(-5), answers: Array.from({ length: 20 }, (_, i) => ({ questionId: `old${i}`, isCorrect: i > 0 })) },
  { id: 'h2', studentId: 's2', status: 'submitted', gradingStatus: 'released', score: 30, submittedAt: day(-5), answers: Array.from({ length: 20 }, (_, i) => ({ questionId: `old${i}`, isCorrect: i < 6 })) },
];

describe('teacher view', () => {
  it('predicts each learner from their skills: strong near the top, weak far below, with ranges and the warning', async () => {
    db.attempts = history();
    const r = await classPrediction(cls, students, { now: NOW });
    // g = (25 + 20 * 0.64) / (40 + 20): the school's right rate pulled toward the cold start
    expect((r.assessment as { schoolRightRate: number }).schoolRightRate).toBeCloseTo((25 + 20 * 0.64) / 60, 3);
    expect(r.assessment).toMatchObject({ assignmentId: 'asg1', which: 'upcoming', items: 10, maxPoints: 14 });
    const [s1, s2] = r.students;
    const p1 = s1.prediction as { predicted: number; low: number; high: number; warning: string };
    const p2 = s2.prediction as { predicted: number; low: number; high: number; warning: string };
    // Every unit has a skill: the boosted trees (pred-gbdt-v1) predict; the point is the median of the draws.
    expect(r.modelVersion).toBe('pred-gbdt-v1');
    expect(r).not.toHaveProperty('fallbackReason');
    expect(p1.predicted).toBeGreaterThan(70);
    expect(p2.predicted).toBeLessThan(50);
    expect(p2.predicted).toBeLessThan(p1.predicted - 25);
    expect((p1 as unknown as { median: number }).median).toBe(p1.predicted);
    expect(p2.warning).not.toBe('on_track');
    for (const p of [p1, p2]) { expect(p.low).toBeLessThanOrEqual(p.predicted); expect(p.high).toBeGreaterThanOrEqual(p.predicted); }
    // s2's B level is the class mean with the widest range
    const b2 = s2.skills.find((k) => k.objectiveId === 'B')!;
    expect(b2.source).toBe('class_mean');
    const b1 = s1.skills.find((k) => k.objectiveId === 'B')!;
    expect(b2.high - b2.low).toBeGreaterThan(1.5 * (b1.high - b1.low));
    // points expected to be lost, largest first (B carries 8 of the 14 points)
    expect(s2.weakSkills.map((w) => w.code).sort()).toEqual(['M6.1', 'M6.2']);
    expect(s2.weakSkills[0].pointsLost).toBeGreaterThanOrEqual(s2.weakSkills[1].pointsLost);
    expect(r.outcomeLinks).toBe('none');
    expect(s1.outcomes).toEqual([]);
    expect(r.summary).toMatchObject({ learners: 2, predicted: 2, onTrack: p1.warning === 'on_track' ? 1 : 0 });
  });

  it('falls back to the blend when a scored unit has no linked skill (predicted = the mean of the draws)', async () => {
    db.attempts = history();
    (db.version as { questions: Record<string, unknown>[] }).questions.push({ id: 'free', type: 'true-false' });
    const r = await classPrediction(cls, students, { now: NOW });
    expect(r.modelVersion).toBe('pred-blend-v2');
    expect(r.fallbackReason).toBe('unit_without_skill');
    const [s1, s2] = r.students;
    const p1 = s1.prediction as { predicted: number; mean: number };
    expect(p1.predicted).toBe(p1.mean);
    expect(p1.predicted).toBeGreaterThan(85); // the blend reads s1's KT levels (0.97, 0.95) and 19 of 20 right
    expect((s2.prediction as { predicted: number }).predicted).toBeLessThan(p1.predicted - 15);
  });

  it("question accuracy: a question most of the school missed is predicted lower for the same learner", async () => {
    // qa0 (skill A): 10 earlier released attempts in the school, all wrong; qa1 (same skill, same format): all right.
    db.attempts = [...history(), ...Array.from({ length: 10 }, (_, i) => ({
      id: `p${i}`, studentId: `x${i}`, status: 'submitted', gradingStatus: 'released', score: 50, submittedAt: day(-2),
      answers: [{ questionId: 'qa0', isCorrect: false }, { questionId: 'qa1', isCorrect: true }],
    }))];
    const questions = (db.version as { questions: never[] }).questions;
    expect(await freezePredictionSafely({ attemptId: 'fq', studentId: 's1', institutionId: 'sch', assessmentId: 'as1', questions, startedAt: NOW })).toBe(true);
    const row = db.calib[0] as { running: number; globalAcc: number; items: { key: string; q: number; qa: number; pKt?: number }[] };
    const it = (k: string) => row.items.find((x) => x.key === k)!;
    expect(it('qa0').qa).toBeLessThan(row.globalAcc);
    expect(it('qa1').qa).toBeGreaterThan(row.globalAcc);
    expect(it('qa0').q).toBeLessThan(it('qa1').q);
    expect(it('qa0').pKt).toBeCloseTo(it('qa1').pKt!, 6); // same skill: same KT term
    expect(it('qa2').qa).toBeCloseTo(row.globalAcc, 3); // no history: g
    expect(row.running).toBeGreaterThan(0.85); // s1: 19 of 20 right, prior 2 toward g
  });

  it('pred-gbdt-v1 row: features as defined, the learner\'s own earlier answers left out, skills and topics from history', async () => {
    const g0 = 0.6429568023864521;
    const L = (p: number) => Math.log(p / (1 - p));
    // s1's earlier attempt on another assessment (version 2): old0-old9 test skill A, old10-old19 skill B (subject math, so both
    // share the topic). s1 also sat as1 before (qa0 right); 4 other learners got qa0 wrong.
    db.versions = [{ assessmentId: 'old', version: 2, questions: Array.from({ length: 20 }, (_, i) => ({ id: `old${i}`, objectiveIds: [i < 10 ? 'A' : 'B'] })) }];
    db.objectives = db.objectives.map((o) => ({ ...o, curriculumId: 'cur' }));
    db.attempts = [
      { ...history()[0], assessmentId: 'old', assessmentVersion: 2, institutionId: 'sch' },
      { id: 'own', studentId: 's1', status: 'submitted', gradingStatus: 'released', score: 100, submittedAt: day(-3), assessmentId: 'as1', answers: [{ questionId: 'qa0', isCorrect: true }] },
      ...Array.from({ length: 4 }, (_, i) => ({ id: `o${i}`, studentId: `x${i}`, status: 'submitted', gradingStatus: 'released', score: 0, submittedAt: day(-2), answers: [{ questionId: 'qa0', isCorrect: false }] })),
    ];
    const questions = (db.version as { questions: never[] }).questions;
    expect(await freezePredictionSafely({ attemptId: 'fg', studentId: 's1', institutionId: 'sch', assessmentId: 'as1', questions, startedAt: NOW })).toBe(true);
    const row = db.calib[0] as {
      modelVersion: string; predicted: number; median: number; mean: number; rangeSigma: number; fallbackReason?: string;
      alt: { modelVersion: string; predicted: number }; features: { answers: number; streak: number; g0: number };
      items: { key: string; q: number; qBlend: number; x: number[] }[];
    };
    expect(row.modelVersion).toBe('pred-gbdt-v1');
    expect(row.fallbackReason).toBeUndefined();
    expect(row.predicted).toBe(row.median);
    expect(typeof row.mean).toBe('number');
    expect(row.rangeSigma).toBe(0.947); // the fitted table (Eedi Range fix): one sitting, 20-99 earlier answers
    expect(row.alt.modelVersion).toBe('pred-blend-v2');
    // mock reads return every row for any filter, so the history holds all six attempts; s1's own: 'h1' (20 answers) and 'own' (1)
    expect(row.features.g0).toBeCloseTo(g0, 4);
    const x = row.items.find((i) => i.key === 'qa0')!.x;
    expect(x).toHaveLength(15);
    // question accuracy over OTHER learners: 4 wrong (s1's own right answer left out)
    expect(x[1]).toBeCloseTo(L((0 + 5 * g0) / (4 + 5)), 3);
    expect(x[2]).toBeCloseTo(Math.log1p(4), 3);
    // skill A from the old version's question map: 10 answers, old0 wrong (qa0 on as1 has no version row here: skills unknown)
    expect(x[6]).toBeCloseTo(Math.log1p(10), 3);
    expect(x[5]).toBeCloseTo(L((9 + 2 * g0) / 12), 3);
    // topic = the curriculum subject (sa-moe math): A and B answers, 19 of 20
    expect(x[8]).toBeCloseTo(Math.log1p(20), 3);
    expect(x[7]).toBeCloseTo(L((19 + 2 * g0) / 22), 3);
    // live KT: P(L) 0.97 decayed 1 day toward L0 0.2 (half-life 30 days), slip 0.1, guess 1/4 (four options)
    const pL = 0.2 + 0.77 * 2 ** (-1 / 30);
    expect(x[0]).toBeCloseTo(L(pL * 0.9 + (1 - pL) * 0.25), 3);
    const qb = row.items.find((i) => i.key === 'qb0')!.x;
    expect(qb[6]).toBeCloseTo(Math.log1p(10), 3); // skill B
    expect(qb[2]).toBe(0); // nobody answered qb0
  });

  it('rolls skills up to outcomes when the outcome map has active links (flagged ones ignored)', async () => {
    db.links = [
      { key: 'ck:sa-moe:G6:math:M6.1', outcomeCode: '6-2-1-1-1', weight: 1, status: 'active' },
      { key: 'ck:sa-moe:G6:math:M6.2', outcomeCode: '6-2-1-1-1', weight: 1, status: 'active' },
      { key: 'ck:sa-moe:G6:math:M6.2', outcomeCode: '6-9-9-9-9', weight: 1, status: 'flagged' },
    ];
    const r = await classPrediction(cls, students, { now: NOW });
    expect(r.outcomeLinks).toBe('available');
    const o = r.students[0].outcomes;
    expect(o.map((x) => x.code)).toEqual(['6-2-1-1-1']);
    expect(o[0].skills).toBe(2);
    expect(r.students[1].weakOutcomes[0].code).toBe('6-2-1-1-1');
  });

  it('a missing collection skips the rollup; no assignment gives levels only', async () => {
    expect((await outcomeLinksFor(db.objectives as never)).available).toBe(false);
    db.assignment = null;
    const r = await classPrediction(cls, students, { now: NOW });
    expect(r.assessment).toBeNull();
    expect(r.students[0].prediction).toBeNull();
    expect(r.students[0].skills.length).toBe(2);
  });
});

describe('calibration', () => {
  it('freezes once per attempt and reports MAE and coverage against the released result', async () => {
    const questions = (db.version as { questions: never[] }).questions;
    const args = { attemptId: 't1', studentId: 's1', institutionId: 'sch', assessmentId: 'as1', questions, startedAt: NOW };
    expect(await freezePredictionSafely(args)).toBe(true);
    expect(await freezePredictionSafely(args)).toBe(false); // already frozen
    expect(db.calib).toHaveLength(1);
    const row = db.calib[0] as { predicted: number; low: number; high: number; skills: { skillId: string }[]; items: unknown[] };
    expect(row.items).toHaveLength(10);
    expect(row.skills.map((s) => s.skillId).sort()).toEqual(['A', 'B']);
    // not released yet: pending
    db.attempts = [{ id: 't1', studentId: 's1', status: 'submitted', gradingStatus: 'grading_queued', answers: [] }];
    expect((await calibrationReport({ institutionId: 'sch' })).pending).toBe(1);
    // released: every answer right -> actual 100
    db.attempts = [{
      id: 't1', studentId: 's1', status: 'submitted', gradingStatus: 'released', score: 100, submittedAt: NOW,
      answers: questions.map((q: { id: string }) => ({ questionId: q.id, isCorrect: true })),
    }];
    const rep = await calibrationReport({ institutionId: 'sch' });
    expect(rep.scored).toBe(1);
    // running-accuracy baseline: no earlier answers -> g = the cold start pulled by this attempt's 10 right answers
    const g = (10 + 20 * 0.64) / (10 + 20);
    expect(rep.overall.runningAccuracyBaselineN).toBe(1);
    expect(rep.overall.runningAccuracyBaselineMae).toBeCloseTo(100 - 100 * g, 2);
    expect(rep.rowsByModelVersion).toEqual({ 'pred-gbdt-v1': 1 });
    expect(rep.modelVersion).toBe('pred-gbdt-v1');
    // both models on the same row, and the running-accuracy baseline beside them
    expect(Object.keys(rep.byModel).sort()).toEqual(['pred-blend-v2', 'pred-gbdt-v1']);
    expect(rep.byModel['pred-gbdt-v1'].mae).toBeCloseTo(100 - row.predicted, 3);
    expect(rep.paired.n).toBe(1);
    expect(rep.paired.runningAccuracyBaselineMae).toBeCloseTo(100 - 100 * g, 2);
    expect(rep.paired.answers.n).toBe(6);
    expect(rep.answers.n).toBe(6); // the six 1-point multiple-choice units
    expect(rep.answers.auc).toBeNull(); // all right: one class only
    expect(rep.overall.mae).toBeCloseTo(100 - row.predicted, 3);
    expect(rep.overall.coverage).toBe(row.high >= 100 ? 1 : 0);
    expect(rep.byAssessment[0]).toMatchObject({ assessmentId: 'as1', n: 1 });
    expect(rep.bySkill.map((s) => s.skillId).sort()).toEqual(['A', 'B']);
    expect(JSON.stringify(rep)).not.toMatch(/studentId|"s1"/); // no learner ids in the report
  });

  it('does nothing while the switch is off', async () => {
    process.env.ENARA_ENGINE_V2 = 'methodBandit';
    expect(await freezePredictionSafely({ attemptId: 't2', studentId: 's1', assessmentId: 'as1', questions: (db.version as { questions: never[] }).questions })).toBe(false);
    expect(db.calib).toHaveLength(0);
  });
});
