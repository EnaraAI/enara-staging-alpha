import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Prediction, database side (predictionService.ts) with the models replaced by in-memory stand-ins, so the joins, the teacher
// view, the freeze and the calibration report run without a database. Each stand-in returns its fixed rows for any filter.

const db = vi.hoisted(() => ({
  kt: [] as Record<string, unknown>[],
  objectives: [] as Record<string, unknown>[],
  mastery: [] as Record<string, unknown>[],
  assignment: null as Record<string, unknown> | null,
  version: null as Record<string, unknown> | null,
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
vi.mock('../src/models/Assessment', () => ({ AssessmentVersion: { findOne: () => chain(() => db.version) }, Assessment: {} }));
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
  db.attempts = [];
  db.calib = [];
  db.links = null;
});
afterEach(() => { process.env.ENARA_ENGINE_V2 = prev; });

const cls = { id: 'c1', institutionId: 'sch', curriculumId: 'cur' };
const students = [{ id: 's1', name: 'One' }, { id: 's2', name: 'Two' }];

describe('teacher view', () => {
  it('predicts each learner from their skills: strong near the top, weak far below, with ranges and the warning', async () => {
    const r = await classPrediction(cls, students, { now: NOW });
    expect(r.assessment).toMatchObject({ assignmentId: 'asg1', which: 'upcoming', items: 10, maxPoints: 14 });
    const [s1, s2] = r.students;
    const p1 = s1.prediction as { predicted: number; low: number; high: number; warning: string };
    const p2 = s2.prediction as { predicted: number; low: number; high: number; warning: string };
    expect(p1.predicted).toBeGreaterThan(85);
    // A at 0.35 on 6 of 14 points; B (no evidence) takes the class mean, which here is s1's 0.95, on the other 8.
    expect(p2.predicted).toBeLessThan(80);
    expect(p2.predicted).toBeLessThan(p1.predicted - 15);
    expect(p2.warning).not.toBe('on_track');
    for (const p of [p1, p2]) { expect(p.low).toBeLessThanOrEqual(p.predicted); expect(p.high).toBeGreaterThanOrEqual(p.predicted); }
    // s2's B level is the class mean with the widest range
    const b2 = s2.skills.find((k) => k.objectiveId === 'B')!;
    expect(b2.source).toBe('class_mean');
    const b1 = s1.skills.find((k) => k.objectiveId === 'B')!;
    expect(b2.high - b2.low).toBeGreaterThan(1.5 * (b1.high - b1.low));
    expect(s2.weakSkills[0].code).toBe('M6.1');
    expect(r.outcomeLinks).toBe('none');
    expect(s1.outcomes).toEqual([]);
    expect(r.summary).toMatchObject({ learners: 2, predicted: 2, onTrack: p1.warning === 'on_track' ? 1 : 0 });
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
