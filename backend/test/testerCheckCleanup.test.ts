import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

// The clean-up of the anti-cheating live checks' data on the trial learner (maintenance, lms-test only). A one-node replica set,
// so the transaction path really runs. The real demo data (a non-check assessment, its attempt and evidence) must stay.
const cfg = vi.hoisted(() => ({ mongoUri: 'mongodb://enara-lms-test.example.net/x' }));
vi.mock('../src/config/env', async (orig) => {
  const actual = await orig<typeof import('../src/config/env')>();
  return { ...actual, getConfig: () => ({ mongoUri: cfg.mongoUri }) };
});

import { applyCleanup, cleanupCandidates, CleanupRefused, planCleanup, rebuildAfterCleanup } from '../src/maintenance/testerCheckCleanup';
import { Assessment } from '../src/models/Assessment';
import { AssessmentAttempt } from '../src/models/AssessmentAttempt';
import { Assignment } from '../src/models/Assignment';
import { ErrorToWorkOn } from '../src/models/ErrorToWorkOn';
import { LearningEvent } from '../src/models/LearningEvent';
import { LearningEvidence } from '../src/models/LearningEvidence';
import { NextStepsNote } from '../src/models/NextStepsNote';
import { ReviewItem } from '../src/models/ReviewItem';
import { StudyPlan } from '../src/models/StudyPlan';
import { ExamIntegrityFlag } from '../src/examIntegrity/models';

const SID = 'STU-SA-T01';
const SCHOOL = 'SA-RIYADH-DEMO';
let rs: MongoMemoryReplSet;

beforeAll(async () => {
  rs = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(rs.getUri('cleanup'));
}, 120_000);
afterAll(async () => {
  await mongoose.disconnect();
  await rs?.stop();
});

const raw = (m: { collection: { insertMany: (d: object[]) => Promise<unknown> } }, docs: object[]) => m.collection.insertMany(docs);
const at = new Date('2026-12-14T10:00:00Z');

async function seed() {
  await mongoose.connection.dropDatabase();
  await raw(Assessment, [
    { id: 'ASM-CHECK', title: 'Practice check 1 (202612150101)', institutionId: SCHOOL, questions: [] },
    { id: 'ASM-OLD', title: 'Integrity check typed answers (202612150102)', institutionId: SCHOOL, questions: [] },
    { id: 'ASM-REAL', title: 'Unit 1: Greetings', institutionId: SCHOOL, questions: [] },
    { id: 'ASM-OTHER', title: 'Practice check 9', institutionId: 'OTHER-SCHOOL', questions: [] },
  ]);
  await raw(Assignment, [{ id: 'ASG-CHECK', assessmentId: 'ASM-CHECK', institutionId: SCHOOL }, { id: 'ASG-REAL', assessmentId: 'ASM-REAL', institutionId: SCHOOL }]);
  await raw(AssessmentAttempt, [
    { id: 'ATT-CHECK', assessmentId: 'ASM-CHECK', assessmentTitle: 'Practice check 1 (202612150101)', studentId: SID, assignmentId: 'ASG-CHECK', status: 'submitted', submittedAt: at },
    { id: 'ATT-REAL', assessmentId: 'ASM-REAL', assessmentTitle: 'Unit 1: Greetings', studentId: SID, assignmentId: 'ASG-REAL', status: 'submitted', submittedAt: at },
    { id: 'ATT-ELSE', assessmentId: 'ASM-CHECK', assessmentTitle: 'Practice check 1 (202612150101)', studentId: 'STU-OTHER', status: 'submitted', submittedAt: at },
  ]);
  await raw(ExamIntegrityFlag, [{ id: 'FLAG-1', studentId: SID, attemptId: 'ATT-CHECK', institutionId: SCHOOL }]);
  await raw(ReviewItem, [
    { id: 'RV-CHECK', studentId: SID, sourceKey: 'ASM-CHECK:q1' },
    { id: 'RV-CONFIRM', studentId: SID, sourceKey: 'integrity-confirm:FLAG-1:q2' },
    { id: 'RV-REAL', studentId: SID, sourceKey: 'ASM-REAL:q1' },
  ]);
  await raw(LearningEvent, [
    { id: 'EV-CHECK', studentId: SID, refs: { attemptId: 'ATT-CHECK', assessmentId: 'ASM-CHECK' }, at },
    { id: 'EV-REVIEW', studentId: SID, refs: { reviewItemId: 'RV-CHECK' }, at },
    { id: 'EV-REAL', studentId: SID, refs: { attemptId: 'ATT-REAL', assessmentId: 'ASM-REAL' }, at },
  ]);
  const ev = (id: string, src: string, obj: string, result: string) => ({ id, studentId: SID, institutionId: SCHOOL, objectiveId: obj, sourceEventId: src, evidenceType: 'independent_assessment', result, normalizedScore: result === 'correct' ? 1 : 0, reliabilityWeight: 1, evidenceVersion: 'v1', occurredAt: at, recordedAt: at, history: [] });
  await raw(LearningEvidence, [ev('LE-CHECK', 'EV-CHECK', 'OBJ-CHECK', 'incorrect'), ev('LE-REVIEW', 'EV-REVIEW', 'OBJ-CHECK', 'incorrect'), ev('LE-REAL', 'EV-REAL', 'OBJ-REAL', 'correct')]);
  await raw(ErrorToWorkOn, [
    { id: 'ERR-CHECK', studentId: SID, objectiveId: 'OBJ-CHECK', errorCode: 'x', sources: [{ kind: 'assignment_attempt', attemptId: 'ATT-CHECK', assessmentId: 'ASM-CHECK', questionId: 'q1', at }], firstSeenAt: at, lastSeenAt: at },
    { id: 'ERR-BOTH', studentId: SID, objectiveId: 'OBJ-REAL', errorCode: 'y', sources: [{ kind: 'assignment_attempt', attemptId: 'ATT-CHECK', assessmentId: 'ASM-CHECK', questionId: 'q1', at }, { kind: 'assignment_attempt', attemptId: 'ATT-REAL', assessmentId: 'ASM-REAL', questionId: 'q1', at }], firstSeenAt: at, lastSeenAt: at },
  ]);
  await raw(StudyPlan, [{ id: 'SP-1', studentId: SID, items: [
    { key: 'feedback:ATT-CHECK', kind: 'feedback', attemptId: 'ATT-CHECK' },
    { key: 'weak:OBJ-CHECK', kind: 'practice', evidenceIds: ['LE-CHECK', 'LE-REVIEW'] },
    { key: 'feedback:ATT-REAL', kind: 'feedback', attemptId: 'ATT-REAL' },
    { key: 'mixed', kind: 'practice', evidenceIds: ['LE-CHECK', 'LE-REAL'] },
  ] }]);
  await raw(NextStepsNote, [{ _id: `${SID}:2026-12-15:x` }, { _id: 'STU-OTHER:2026-12-15:x' }] as object[]);
}

describe('tester check clean-up (maintenance)', () => {
  beforeEach(async () => { cfg.mongoUri = 'mongodb://enara-lms-test.example.net/x'; await seed(); });

  it('refuses outside the lms-test database', async () => {
    cfg.mongoUri = 'mongodb+srv://user:pw@enara-prod.example.net/x';
    await expect(planCleanup(['ASM-CHECK'])).rejects.toBeInstanceOf(CleanupRefused);
    await expect(cleanupCandidates()).rejects.toBeInstanceOf(CleanupRefused);
    await expect(applyCleanup(['ASM-CHECK'])).rejects.toBeInstanceOf(CleanupRefused);
    await expect(rebuildAfterCleanup()).rejects.toBeInstanceOf(CleanupRefused);
  });

  it('refuses ids that are not check assessments of the trial school, and bad input', async () => {
    await expect(planCleanup(['ASM-REAL'])).rejects.toThrow(/ASM-REAL/);
    await expect(planCleanup(['ASM-OTHER'])).rejects.toThrow(/ASM-OTHER/);
    await expect(planCleanup(['ASM-MISSING'])).rejects.toThrow(/ASM-MISSING/);
    await expect(planCleanup(['ASM-CHECK', 'ASM-REAL'])).rejects.toBeInstanceOf(CleanupRefused);
    await expect(planCleanup([])).rejects.toBeInstanceOf(CleanupRefused);
    await expect(planCleanup('ASM-CHECK')).rejects.toBeInstanceOf(CleanupRefused);
    await expect(planCleanup(['^.*'])).rejects.toBeInstanceOf(CleanupRefused);
  });

  it('lists her assessments with the check cross-check', async () => {
    const c = await cleanupCandidates();
    expect(c.attempts).toBe(2);
    expect(c.assessments.map((a) => [a.assessmentId, a.check])).toEqual(expect.arrayContaining([['ASM-CHECK', true], ['ASM-REAL', false]]));
  });

  it('dry run lists only check data and writes nothing', async () => {
    const before = await AssessmentAttempt.countDocuments();
    const p = await planCleanup(['ASM-CHECK']);
    expect(p.transactions).toBe(true);
    expect(p.ids.attempts).toEqual(['ATT-CHECK']);
    expect(p.ids.reviewItems.sort()).toEqual(['RV-CHECK', 'RV-CONFIRM']);
    expect(p.ids.events.sort()).toEqual(['EV-CHECK', 'EV-REVIEW']);
    expect(p.ids.evidence.sort()).toEqual(['LE-CHECK', 'LE-REVIEW']);
    expect(p.ids.errorsDeleted).toEqual(['ERR-CHECK']);
    expect(p.counts.errors_to_work_on_sources_trimmed).toBe(1);
    expect(p.ids.studyPlanItems.sort()).toEqual(['feedback:ATT-CHECK', 'weak:OBJ-CHECK']);
    expect(p.ids.flags).toEqual(['FLAG-1']);
    expect(p.objectiveIds).toEqual(['OBJ-CHECK']);
    expect(JSON.stringify(p.ids)).not.toMatch(/REAL|ELSE/);
    expect(await AssessmentAttempt.countDocuments()).toBe(before);
    expect(await LearningEvidence.countDocuments({ invalidatedAt: { $exists: true } })).toBe(0);
  });

  it('apply removes the check data in one go and keeps her real data', async () => {
    const r = await applyCleanup(['ASM-CHECK']);
    expect(r.plan.counts.assessment_attempts).toBe(1);
    expect((await AssessmentAttempt.find().lean()).map((a) => a.id).sort()).toEqual(['ATT-ELSE', 'ATT-REAL']);
    expect((await ReviewItem.find().lean()).map((x) => x.id)).toEqual(['RV-REAL']);
    expect((await LearningEvent.find().lean()).map((x) => x.id)).toEqual(['EV-REAL']);
    expect(await ExamIntegrityFlag.countDocuments()).toBe(0);
    const evidence = await LearningEvidence.find().lean();
    expect(evidence).toHaveLength(3); // invalidated with the reason, never deleted
    for (const e of evidence) {
      if (e.id === 'LE-REAL') expect(e.invalidatedAt).toBeUndefined();
      else expect(e.invalidationReason).toMatch(/live-check test data/);
    }
    const errors = await ErrorToWorkOn.find().lean();
    expect(errors.map((e) => e.id)).toEqual(['ERR-BOTH']);
    expect(errors[0].sources.map((s) => s.attemptId)).toEqual(['ATT-REAL']);
    const plan = await StudyPlan.findOne({ studentId: SID }).lean();
    expect(plan!.items.map((i) => i.key)).toEqual(['feedback:ATT-REAL', 'mixed']);
    expect((await NextStepsNote.find().lean()).map((n) => n._id)).toEqual(['STU-OTHER:2026-12-15:x']);
    expect(await Assessment.countDocuments()).toBe(4); // the assessments themselves stay (archived, teacher side)
    // Applying again finds nothing left to change.
    const again = await planCleanup(['ASM-CHECK']);
    expect(again.counts.assessment_attempts + again.counts.learning_events + again.counts.learning_evidence_invalidated + again.counts.review_items).toBe(0);
    // Then the rebuild: mastery on the objective whose evidence was invalidated (not the real one); idempotent.
    const rebuilt = await rebuildAfterCleanup();
    expect(rebuilt.mastery).toBe(1);
    expect((await rebuildAfterCleanup()).mastery).toBe(1);
    expect((await LearningEvidence.findOne({ id: 'LE-REAL' }).lean())!.invalidatedAt).toBeUndefined();
  });
});
