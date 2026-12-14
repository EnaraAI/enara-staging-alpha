import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LearningObjective } from '../../src/models/LearningObjective';
import { KtLedgerRow, KtMasteryState } from '../../src/models/KtLedger';
import { ItemFormat, KtSubject } from '../../src/models/KtSubject';
import { ktPhase1Schema } from '../../src/migrations/ktPhase1';
import { MIGRATIONS } from '../../src/migrations';
import { ITEM_FORMAT_SEED } from '../../src/data/kt/itemFormats';
import { KT_SUBJECT_SEED } from '../../src/data/kt/subjects';
import { KT_DEFAULTS, guessFor, paramProblems, resolveParams } from '../../src/services/kt/params';
import { startDb, stopDb } from './helpers';

// Knowledge tracing PR 1: parameters and bounds, the skill fields on LearningObjective, the append-only ledger, and the migration
// (dry run first, then applied twice without harm).

beforeAll(async () => { await startDb('schema'); });
afterAll(async () => { await stopDb(); });

const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
const objective = (o: Record<string, unknown> = {}) => ({ id: `obj-${Math.random().toString(36).slice(2)}`, institutionId: 'kt-school', curriculumId: 'cur-1', code: `C${Math.random()}`, title: 'Objective', ...o });

describe('parameters', () => {
  it('defaults are the spec values and bounds are checked', () => {
    expect(KT_DEFAULTS).toEqual({ L0: 0.2, T: 0.1, S: 0.1, H: 7 });
    expect(paramProblems({ T: 0.6 })).toEqual(['T must be between 0.01 and 0.5']);
    expect(paramProblems({ T: 0.005, G: 0.31, S: 0.11, H: 0.5, L0: 1.2 })).toHaveLength(5);
    expect(paramProblems({ S: 0.15 }, { youngest: true })).toEqual([]);
    expect(paramProblems({ S: 0.16 }, { youngest: true })).toHaveLength(1);
    expect(paramProblems(undefined)).toEqual([]);
  });
  it('resolveParams fills defaults and clamps', () => {
    expect(resolveParams({})).toEqual({ L0: 0.2, T: 0.1, S: 0.1, H: 7 });
    expect(resolveParams({ T: 2, H: 500, G: 0.9 })).toEqual({ L0: 0.2, T: 0.5, S: 0.1, H: 180, G: 0.3 });
  });
  it('guess by format and option count', () => {
    const f = (id: string) => ITEM_FORMAT_SEED.find((x) => x.id === id);
    expect(guessFor(f('mcq'), 4)).toBe(0.25);
    expect(guessFor(f('mcq'), 3)).toBeCloseTo(1 / 3);
    expect(guessFor(f('mcq'))).toBe(0.25);
    expect(guessFor(f('true_false'))).toBe(0.5);
    expect(guessFor(f('ordering'), 3)).toBeCloseTo(1 / 6);
    expect(guessFor(f('ordering'), 2)).toBe(0.3); // 1/2! capped
    expect(guessFor(f('free_response'))).toBe(0.02);
    expect(guessFor(f('numeric'))).toBe(0.05);
    expect(guessFor(undefined)).toBe(0.02);
  });
});

describe('LearningObjective as the skill', () => {
  it('rejects out-of-bound parameters and kt without a subject', async () => {
    await expect(LearningObjective.create(objective({ subjectId: 'math', kt: { T: 0.9 } }))).rejects.toThrow(/T must be between/);
    await expect(LearningObjective.create(objective({ kt: { T: 0.2 } }))).rejects.toThrow(/needs a subjectId/);
    const ok = await LearningObjective.create(objective({ subjectId: 'math', kt: { T: 0.2, S: 0.15, youngest: true } }));
    expect(ok.kt?.paramVersion).toBe('kt-v1');
    expect(ok.skillType).toBe('recognition');
  });
  it('old objectives without any knowledge-tracing field stay valid', async () => {
    const o = await LearningObjective.create(objective());
    expect(o.kt).toBeUndefined();
    expect(o.prerequisites).toBeUndefined();
  });
  it('prerequisites and prerequisiteObjectiveIds stay in sync both ways', async () => {
    const a = await LearningObjective.create(objective({ prerequisiteObjectiveIds: ['p1', 'p2'] }));
    expect(plain(a.prerequisites)).toEqual([{ objectiveId: 'p1', strength: 1 }, { objectiveId: 'p2', strength: 1 }]);
    a.prerequisites = [{ objectiveId: 'p3', strength: 0.5 }];
    await a.save();
    expect([...a.prerequisiteObjectiveIds]).toEqual(['p3']);
    a.prerequisiteObjectiveIds = ['p3', 'p4'];
    await a.save();
    expect(plain(a.prerequisites)).toEqual([{ objectiveId: 'p3', strength: 0.5 }, { objectiveId: 'p4', strength: 1 }]);
    const b = await LearningObjective.create(objective({ curriculumCodes: [{ framework: 'CEFR', code: 'B1.2' }, { framework: 'EG-NC', code: 'SCI.8.2.1' }] }));
    expect(b.curriculumCodes).toHaveLength(2);
  });
});

const row = (o: Record<string, unknown> = {}) => ({
  learner_id: 'stu-1', subject_id: 'math', skill_id: 'obj-1', source: 'quiz', item_format: 'mcq', score: 1, confidence: 1, support: 0,
  occurred_at: new Date('2026-11-01T10:00:00Z'), extractor_version: 'evidence-v3', param_version: 'kt-v1',
  params: { L0: 0.2, T: 0.1, G: 0.25, S: 0.1, H: 7 }, p_before: 0.2, p_after: 0.5, half_life_before: 7, half_life_after: 7,
  source_evidence_id: 'ev-1', kind: 'evidence', ...o,
});

describe('kt_ledger is append-only', () => {
  it('every update, replace and delete throws; saving an existing row throws', async () => {
    const r = await KtLedgerRow.create(row());
    expect(r.replay_run_id).toBe('live');
    const m = KtLedgerRow;
    await expect(m.updateOne({ event_id: r.event_id }, { $set: { score: 0 } })).rejects.toThrow(/append-only/);
    await expect(m.updateMany({}, { $set: { score: 0 } })).rejects.toThrow(/append-only/);
    await expect(m.findOneAndUpdate({ event_id: r.event_id }, { $set: { score: 0 } })).rejects.toThrow(/append-only/);
    await expect(m.replaceOne({ event_id: r.event_id }, row() as never)).rejects.toThrow(/append-only/);
    await expect(m.findOneAndReplace({ event_id: r.event_id }, row() as never)).rejects.toThrow(/append-only/);
    await expect(m.deleteOne({ event_id: r.event_id })).rejects.toThrow(/append-only/);
    await expect(m.deleteMany({})).rejects.toThrow(/append-only/);
    await expect(m.findOneAndDelete({ event_id: r.event_id })).rejects.toThrow(/append-only/);
    await expect(m.bulkWrite([{ deleteOne: { filter: { event_id: r.event_id } } }] as never)).rejects.toThrow(/append-only/);
    const doc = await m.findOne({ event_id: r.event_id });
    doc!.score = 0;
    await expect(doc!.save()).rejects.toThrow(/append-only/);
    await expect(doc!.deleteOne()).rejects.toThrow(/append-only/);
    expect(await m.countDocuments({})).toBe(1);
  });
  it('the key includes replay_run_id: re-applying the same evidence collides, two invalidations do not', async () => {
    await KtLedgerRow.createIndexes();
    await expect(KtLedgerRow.create(row())).rejects.toThrow(/duplicate key/);
    await KtLedgerRow.create(row({ kind: 'invalidation', replay_run_id: 'run-a' }));
    await KtLedgerRow.create(row({ kind: 'invalidation', replay_run_id: 'run-b' }));
    expect(await KtLedgerRow.countDocuments({ source_evidence_id: 'ev-1' })).toBe(3);
  });
});

describe('migration 2026-12-11-kt-phase1-schema', () => {
  it('is registered after every earlier migration (followed by the SA-MOE framework, Saudi pack PR 11, then only later ones)', () => {
    const ids = MIGRATIONS.map((m) => m.id);
    const at = ids.indexOf('2026-12-11-kt-phase1-schema');
    expect(at).toBeGreaterThan(0);
    expect(ids[at + 1]).toBe('2026-12-12-kt-sa-moe-framework');
    for (const id of ids.slice(0, at)) expect(id < '2026-12-11-kt-phase1-schema').toBe(true);
    for (const id of ids.slice(at + 2)) expect(id > '2026-12-12-kt-sa-moe-framework').toBe(true);
  });
  it('the dry run reports and writes nothing; the real run seeds, fills prerequisites and is safe twice', async () => {
    await ItemFormat.deleteMany({});
    await KtSubject.deleteMany({});
    await LearningObjective.collection.insertOne({ id: 'legacy-1', institutionId: 'kt-school', curriculumId: 'cur-legacy', code: 'L1', title: 'Old', prerequisiteObjectiveIds: ['x', 'y'] });
    const before = await LearningObjective.collection.findOne({ id: 'legacy-1' });
    const dry = await ktPhase1Schema({ dryRun: true });
    expect(dry.itemFormatsToAdd).toEqual(ITEM_FORMAT_SEED.map((f) => f.id));
    expect(dry.subjectsToAdd).toEqual(KT_SUBJECT_SEED.map((s) => s.id));
    expect(dry.objectivesPrerequisitesToFill).toBeGreaterThanOrEqual(1);
    expect(await ItemFormat.countDocuments({})).toBe(0);
    expect(await LearningObjective.collection.findOne({ id: 'legacy-1' })).toEqual(before);

    await ktPhase1Schema({ dryRun: false });
    const after = await LearningObjective.collection.findOne({ id: 'legacy-1' });
    expect(after!.prerequisites).toEqual([{ objectiveId: 'x', strength: 1 }, { objectiveId: 'y', strength: 1 }]);
    expect(after!.prerequisiteObjectiveIds).toEqual(['x', 'y']);
    expect(await ItemFormat.countDocuments({})).toBe(ITEM_FORMAT_SEED.length);
    expect((await KtSubject.findOne({ id: 'shared' }).lean())?.institutionId).toBeNull();
    // A school's edit of a seeded row is never overwritten by a re-run.
    await ItemFormat.updateOne({ id: 'mcq' }, { $set: { name: 'Edited' } });
    const again = await ktPhase1Schema({ dryRun: false });
    expect(again.itemFormatsToAdd).toEqual([]);
    expect(again.objectivesPrerequisitesToFill).toBe(0);
    expect((await ItemFormat.findOne({ id: 'mcq' }).lean())?.name).toBe('Edited');
    const idx = await KtMasteryState.collection.indexes();
    expect(idx.some((i) => i.unique && i.key.learner_id === 1 && i.key.skill_id === 1)).toBe(true);
    const lidx = await KtLedgerRow.collection.indexes();
    expect(lidx.some((i) => i.key.learner_id === 1 && i.key.skill_id === 1 && i.key.occurred_at === 1)).toBe(true);
    expect(lidx.some((i) => i.unique && i.key.replay_run_id === 1)).toBe(true);
  });
});
