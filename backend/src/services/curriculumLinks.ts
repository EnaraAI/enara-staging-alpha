import { Batch } from '../models/Batch';
import { CourseInstance } from '../models/CourseInstance';
import { Curriculum } from '../models/Curriculum';

// A class (CourseInstance) is the one place that says which curriculum its
// students get. A curriculum's group list (assignedBatches) and each group's
// curriculumId follow the classes; these keep them in step after a change.

// Recomputes, for each curriculum, the names of the groups whose classes use it.
export async function syncAssignedBatches(institutionId: string | undefined, curriculumIds: (string | undefined | null)[]) {
  for (const id of new Set(curriculumIds.filter((c): c is string => Boolean(c)))) {
    const batchIds = await CourseInstance.distinct('batchId', { institutionId, curriculumId: id });
    const names = batchIds.length ? await Batch.distinct('name', { institutionId, id: { $in: batchIds } }) : [];
    await Curriculum.updateOne({ institutionId, id }, { $set: { assignedBatches: (names as string[]).sort() } });
  }
}

// A group follows the curriculum its classes use. When its classes use more
// than one, the group keeps the one it has if a class still uses it.
export async function syncGroupCurricula(institutionId: string | undefined, batchIds: (string | undefined | null)[], preferred?: string) {
  for (const id of new Set(batchIds.filter((b): b is string => Boolean(b)))) {
    const used = (await CourseInstance.distinct('curriculumId', { institutionId, batchId: id })).filter(Boolean) as string[];
    const batch = await Batch.findOne({ institutionId, id });
    if (!batch) continue;
    const next = preferred && used.includes(preferred) ? preferred : batch.curriculumId && used.includes(batch.curriculumId) ? batch.curriculumId : used[0];
    if (batch.curriculumId !== next) {
      batch.curriculumId = next;
      await batch.save();
    }
  }
}
