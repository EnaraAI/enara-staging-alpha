import { Response } from 'express';
import mongoose from 'mongoose';
import { User } from '../models/User';
import { syncAssignedBatches, syncGroupCurricula } from '../services/curriculumLinks';
import { syncClassDeleted, syncClassMember } from '../services/enrollmentSync';
import { CourseInstance } from '../models/CourseInstance';
import { Student } from '../models/Student';
import { AuthRequest } from '../middleware/auth.middleware';
import { asyncHandler, AppError } from '../middleware/errorHandler';
import { generateInstanceId } from '../utils/idGenerator';
import { toPlainObject } from '../utils/serialize';
import { Batch } from '../models/Batch';
import { Curriculum } from '../models/Curriculum';
import { assertSameInstitution, resolveWriteInstitutionId, scopedFilter } from '../auth/authorization';
import {
  ensurePlainObject,
  escapeRegex,
  getOptionalBoolean,
  getOptionalId,
  getOptionalString,
  getOptionalStringArray,
  getPagination,
  getRequiredId,
  getRequiredString,
  rejectMongoOperators,
} from '../utils/validation';
import { normalizeCourseVisibility } from '../services/courseVisibility';
import { archivedListFilter } from './archive.controller';
import { groupArchiveOn } from '../services/archive';
import { withExtraClassMembers } from '../services/multiClass';

function toInstanceResponse(doc: InstanceType<typeof CourseInstance>) {
  return toPlainObject(doc);
}

// Multi-class S5: with the switch on, rows also list the students added to the
// class outside its own list (extraStudentIds); unchanged while off.
async function instanceReply(doc: InstanceType<typeof CourseInstance>) {
  return (await withExtraClassMembers([toInstanceResponse(doc) as Record<string, unknown>]))[0];
}

export const listCourseInstances = asyncHandler(async (req: AuthRequest, res: Response) => {
  const { search, year, batchId } = req.query;
  const filter: Record<string, unknown> = scopedFilter(req, {});
  const { limit, skip } = getPagination(req.query);

  if (year && year !== 'All Years') filter.academicYear = year;
  if (batchId && batchId !== 'All Batches') filter.batchId = batchId;

  if (search) {
    const s = escapeRegex(String(search).slice(0, 80));
    filter.$or = [
      { courseName: { $regex: s, $options: 'i' } },
      { courseId: { $regex: s, $options: 'i' } },
    ];
  }

  // Step 6: archived classes are hidden unless asked for (no change while off).
  Object.assign(filter, archivedListFilter(req, groupArchiveOn));

  const instances = await CourseInstance.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit);
  res.json(await withExtraClassMembers(instances.map(toInstanceResponse) as Record<string, unknown>[]));
});

export const getCourseInstance = asyncHandler(async (req: AuthRequest, res: Response) => {
  const instance = await CourseInstance.findOne(scopedFilter(req, { id: req.params.id }));
  if (!instance) throw new AppError('Course instance not found', 404);
  res.json(await instanceReply(instance));
});

// A class shows its curriculum to students: drafts are never linked (publish it first).
function assertPublished(curriculum: { status?: string }) {
  if (curriculum.status !== 'deployed') {
    throw new AppError('Publish the curriculum before linking it to a class', 400, 'CURRICULUM_NOT_PUBLISHED');
  }
}

// Class teachers picked by a school admin must be staff who teach, in this school.
async function assertSchoolTeachers(institutionId: string | undefined, ids: string[]) {
  if (!ids.length) return;
  const valid = ids.filter((id) => mongoose.isValidObjectId(id));
  const found = valid.length
    ? await User.countDocuments({ _id: { $in: valid }, institutionId, role: { $in: ['teacher', 'admin'] } })
    : 0;
  if (found !== ids.length) throw new AppError('Pick teachers from this school', 400, 'INVALID_TEACHER');
}

export const createCourseInstance = asyncHandler(async (req: AuthRequest, res: Response) => {
  const body = ensurePlainObject(req.body);
  rejectMongoOperators(body);
  const courseId = getRequiredId(body, 'courseId');
  const courseName = getRequiredString(body, 'courseName', { max: 160 });
  const academicYear = getRequiredString(body, 'academicYear', { max: 32 });
  const batchId = getRequiredId(body, 'batchId');
  const curriculumId = getOptionalId(body, 'curriculumId');
  const groupId = getOptionalString(body, 'groupId', { max: 80 });
  const instructorIds = getOptionalStringArray(body, 'instructorIds', {
    maxItems: 100,
    maxLength: 128,
  }) || [];
  const visibility = normalizeCourseVisibility(body.visibility, 'internal');
  const isDemo = getOptionalBoolean(body, 'isDemo') ?? false;
  const institutionId = resolveWriteInstitutionId(
    req,
    getOptionalId(body, 'institutionId') || getOptionalId(body, 'schoolId')
  );

  const batch = await Batch.findOne(scopedFilter(req, { id: batchId }));
  if (!batch) throw new AppError('Batch not found', 404);
  if (curriculumId) {
    const curriculum = await Curriculum.findOne(scopedFilter(req, { id: curriculumId }));
    if (!curriculum) throw new AppError('Curriculum not found', 404);
    assertSameInstitution(req, curriculum);
    assertPublished(curriculum);
  }
  await assertSchoolTeachers(institutionId, instructorIds);

  const instance = await CourseInstance.create({
    id: generateInstanceId(),
    institutionId,
    courseId,
    courseName,
    visibility,
    isDemo,
    academicYear,
    batchId,
    curriculumId: curriculumId || undefined,
    groupId: groupId || undefined,
    studentIds: [],
    instructorIds,
  });

  if (instance.curriculumId) {
    await syncGroupCurricula(institutionId, [batchId], instance.curriculumId);
    await syncAssignedBatches(institutionId, [instance.curriculumId]);
  }
  res.status(201).json(toInstanceResponse(instance));
});

export const updateCourseInstance = asyncHandler(async (req: AuthRequest, res: Response) => {
  const body = ensurePlainObject(req.body);
  rejectMongoOperators(body);
  const instance = await CourseInstance.findOne(scopedFilter(req, { id: req.params.id }));
  if (!instance) throw new AppError('Course instance not found', 404);
  const before = { curriculumId: instance.curriculumId, batchId: instance.batchId };

  if (body.courseId !== undefined) instance.courseId = getRequiredId(body, 'courseId');
  if (body.courseName !== undefined) instance.courseName = getRequiredString(body, 'courseName', { max: 160 });
  if (body.visibility !== undefined) instance.visibility = normalizeCourseVisibility(body.visibility, instance.visibility);
  if (body.isDemo !== undefined) instance.isDemo = getOptionalBoolean(body, 'isDemo') ?? instance.isDemo;
  if (body.academicYear !== undefined) instance.academicYear = getRequiredString(body, 'academicYear', { max: 32 });
  if (body.batchId !== undefined) {
    const batchId = getRequiredId(body, 'batchId');
    const batch = await Batch.findOne(scopedFilter(req, { id: batchId }));
    if (!batch) throw new AppError('Batch not found', 404);
    instance.batchId = batchId;
  }
  if (body.curriculumId !== undefined) {
    const curriculumId = getOptionalId(body, 'curriculumId');
    if (curriculumId && curriculumId !== instance.curriculumId) {
      const curriculum = await Curriculum.findOne(scopedFilter(req, { id: curriculumId, institutionId: instance.institutionId }));
      if (!curriculum) throw new AppError('Curriculum not found', 404);
      assertPublished(curriculum);
    }
    instance.curriculumId = curriculumId;
  }
  if (body.groupId !== undefined) instance.groupId = getOptionalString(body, 'groupId', { max: 80 });
  if (body.instructorIds !== undefined) {
    const instructorIds = getOptionalStringArray(body, 'instructorIds', {
      maxItems: 100,
      maxLength: 128,
    }) || [];
    // Teachers already on the class (e.g. from an LMS roster) may stay; new ones must be this school's staff.
    await assertSchoolTeachers(instance.institutionId, instructorIds.filter((id) => !instance.instructorIds.includes(id)));
    instance.instructorIds = instructorIds;
  }

  await instance.save();
  if (before.curriculumId !== instance.curriculumId || before.batchId !== instance.batchId) {
    await syncGroupCurricula(instance.institutionId, [before.batchId, instance.batchId], instance.curriculumId);
    await syncAssignedBatches(instance.institutionId, [before.curriculumId, instance.curriculumId]);
  }
  res.json(await instanceReply(instance));
});

export const deleteCourseInstance = asyncHandler(async (req: AuthRequest, res: Response) => {
  const instance = await CourseInstance.findOne(scopedFilter(req, { id: req.params.id }));
  if (!instance) throw new AppError('Course instance not found', 404);

  await CourseInstance.deleteOne(scopedFilter(req, { id: req.params.id }));
  await syncClassDeleted({ classId: instance.id, by: req.user?.id });
  res.json({ message: 'Course instance deleted' });
});

export const getAvailableStudents = asyncHandler(async (req: AuthRequest, res: Response) => {
  const instance = await CourseInstance.findOne(scopedFilter(req, { id: req.params.id }));
  if (!instance) throw new AppError('Course instance not found', 404);

  const filter: Record<string, unknown> = scopedFilter(req, { id: { $nin: instance.studentIds } });
  if (instance.batchId) {
    filter.batchId = instance.batchId;
  }

  const students = await Student.find(filter).sort({ name: 1 }).limit(100);
  res.json(students.map((s) => toPlainObject(s)));
});

export const assignStudent = asyncHandler(async (req: AuthRequest, res: Response) => {
  const body = ensurePlainObject(req.body);
  rejectMongoOperators(body);
  const studentId = getRequiredId(body, 'studentId');

  const instance = await CourseInstance.findOne(scopedFilter(req, { id: req.params.id }));
  if (!instance) throw new AppError('Course instance not found', 404);

  const student = await Student.findOne(scopedFilter(req, { id: studentId }));
  if (!student) throw new AppError('Student not found', 404);

  if (instance.studentIds.includes(studentId)) {
    throw new AppError('Student already assigned to this instance');
  }

  instance.studentIds.push(studentId);
  await instance.save();
  await syncClassMember({ institutionId: student.institutionId, studentId, classId: instance.id, action: 'add', by: req.user?.id });

  res.json(await instanceReply(instance));
});

export const removeStudent = asyncHandler(async (req: AuthRequest, res: Response) => {
  const instance = await CourseInstance.findOne(scopedFilter(req, { id: req.params.id }));
  if (!instance) throw new AppError('Course instance not found', 404);

  const removedId = String(req.params.studentId);
  const wasMember = instance.studentIds.includes(removedId);
  instance.studentIds = instance.studentIds.filter((id) => id !== req.params.studentId);
  await instance.save();
  if (wasMember) await syncClassMember({ institutionId: instance.institutionId, studentId: removedId, classId: instance.id, action: 'remove', by: req.user?.id });

  res.json(await instanceReply(instance));
});

export const getAssignedStudents = asyncHandler(async (req: AuthRequest, res: Response) => {
  const instance = await CourseInstance.findOne(scopedFilter(req, { id: req.params.id }));
  if (!instance) throw new AppError('Course instance not found', 404);

  const students = await Student.find(scopedFilter(req, { id: { $in: instance.studentIds } }));
  res.json(students.map((s) => toPlainObject(s)));
});
