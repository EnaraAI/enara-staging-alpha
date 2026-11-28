// Knowledge tracing Phase 1 schema (docs/specs/knowledge-tracing-phase1-plan.md §1). Additive only: no existing field is changed or
// removed, and old documents stay valid.
//   - indexes of kt_ledger, kt_mastery_state, kt_subjects, item_formats (new collections)
//   - item_formats and kt_subjects seeded (inserted when missing; an existing row is never overwritten)
//   - learning_objectives: `prerequisites` (strength 1) filled from prerequisiteObjectiveIds where it is missing
// dryRun: counts what would change and writes nothing (npm run kt:migrate -- --dry-run).
import { ITEM_FORMAT_SEED } from '../data/kt/itemFormats';
import { KT_SUBJECT_SEED } from '../data/kt/subjects';
import { LearningObjective } from '../models/LearningObjective';
import { KtLedgerRow, KtMasteryState } from '../models/KtLedger';
import { ItemFormat, KtSubject } from '../models/KtSubject';

export interface KtSchemaReport {
  dryRun: boolean;
  itemFormatsToAdd: string[];
  subjectsToAdd: string[];
  objectivesPrerequisitesToFill: number;
  objectivesTotal: number;
  indexes: string[];
}

export async function ktPhase1Schema(opts: { dryRun: boolean }): Promise<KtSchemaReport> {
  const haveFormats = new Set((await ItemFormat.find({}).select('id').lean()).map((f) => f.id));
  const haveSubjects = new Set((await KtSubject.find({}).select('id').lean()).map((s) => s.id));
  const itemFormatsToAdd = ITEM_FORMAT_SEED.filter((f) => !haveFormats.has(f.id)).map((f) => f.id);
  const subjectsToAdd = KT_SUBJECT_SEED.filter((s) => !haveSubjects.has(s.id)).map((s) => s.id);
  const missing = { prerequisites: { $exists: false } };
  const objectivesPrerequisitesToFill = await LearningObjective.countDocuments(missing);
  const objectivesTotal = await LearningObjective.estimatedDocumentCount();
  const indexes = ['kt_ledger', 'kt_mastery_state', 'kt_subjects', 'item_formats'];
  if (!opts.dryRun) {
    await Promise.all([KtLedgerRow.createIndexes(), KtMasteryState.createIndexes(), KtSubject.createIndexes(), ItemFormat.createIndexes()]);
    if (itemFormatsToAdd.length) {
      await ItemFormat.bulkWrite(ITEM_FORMAT_SEED.filter((f) => itemFormatsToAdd.includes(f.id)).map((f) => ({ updateOne: { filter: { id: f.id }, update: { $setOnInsert: f }, upsert: true } })));
    }
    if (subjectsToAdd.length) {
      await KtSubject.bulkWrite(KT_SUBJECT_SEED.filter((s) => subjectsToAdd.includes(s.id)).map((s) => ({ updateOne: { filter: { id: s.id }, update: { $setOnInsert: { ...s, institutionId: null } }, upsert: true } })));
    }
    // Raw pipeline update (no save hooks, no version bump): strength 1 for every existing prerequisite id.
    await LearningObjective.collection.updateMany(missing, [
      { $set: { prerequisites: { $map: { input: { $ifNull: ['$prerequisiteObjectiveIds', []] }, as: 'p', in: { objectiveId: '$$p', strength: 1 } } } } },
    ]);
  }
  return { dryRun: opts.dryRun, itemFormatsToAdd, subjectsToAdd, objectivesPrerequisitesToFill, objectivesTotal, indexes };
}
