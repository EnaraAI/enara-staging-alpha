import { AppError } from '../middleware/errorHandler';
import { Assessment } from '../models/Assessment';
import { Assignment } from '../models/Assignment';
import { CourseInstance } from '../models/CourseInstance';
import { Student } from '../models/Student';
import { examIntegrityOn } from './switch';

// Who may see exam integrity data (owner, 14 Dec 2026): the teacher, for the classes they teach, and the director (the school
// admin), for the whole school. Nobody else: not parents, not students, not academic managers, not ENARA staff. A school with the
// switch off has nothing to show (404, as if the route did not exist).
export const INTEGRITY_ROLES = ['teacher', 'admin'] as const;

export type IntegrityActor = { id: string; role: string; institutionId?: string | null };
export interface IntegrityScope {
  institutionId: string;
  whole: boolean;
  /** The teacher's classes (CourseInstance ids); empty for the director (whole school). */
  classIds: string[];
  /** The groups (batches) of the teacher's classes. */
  batchIds: string[];
  /** The teacher's classes as (group, curriculum) pairs: a self-paced test on a class's curriculum, taken by a learner of that
   * class's group, counts as theirs (the rule of the assessment results view, assessment.controller.ts teacherFilter). */
  classes: { batchId: string; curriculumId: string | null }[];
}

const notFound = () => new AppError('Not found', 404, 'NOT_FOUND');

/** The caller's scope, or 404/403. */
export async function scopeOf(actor: IntegrityActor): Promise<IntegrityScope> {
  if (!(INTEGRITY_ROLES as readonly string[]).includes(actor.role)) throw new AppError('Access denied', 403, 'FORBIDDEN');
  const institutionId = actor.institutionId ?? '';
  if (!examIntegrityOn(institutionId)) throw notFound();
  if (actor.role === 'admin') return { institutionId, whole: true, classIds: [], batchIds: [], classes: [] };
  const classes = await CourseInstance.find({ institutionId, instructorIds: actor.id }).select('id batchId curriculumId').lean();
  return {
    institutionId, whole: false, classIds: classes.map((c) => c.id), batchIds: [...new Set(classes.map((c) => c.batchId).filter(Boolean))],
    classes: classes.map((c) => ({ batchId: c.batchId, curriculumId: c.curriculumId ?? null })),
  };
}

type AttemptLike = { institutionId?: string | null; assignmentId?: string | null; assessmentId: string; studentId: string };

/** The class an attempt belongs to (its assignment's class), or null for a self-paced test. */
export async function classOfAttempt(a: Pick<AttemptLike, 'assignmentId'>): Promise<string | null> {
  if (!a.assignmentId) return null;
  return (await Assignment.findOne({ id: a.assignmentId }).select('classId').lean())?.classId ?? null;
}

/** May this scope see this attempt? Assignment: its class is the teacher's. Self-paced: the learner is in the group of one of the
 * teacher's classes, and the test is the teacher's own or on that class's curriculum (so the science teacher of 7A does not see a
 * maths test of 7A). The director: any attempt of the school. */
export async function attemptInScope(scope: IntegrityScope, a: AttemptLike, actorId: string): Promise<boolean> {
  if (a.institutionId !== scope.institutionId) return false;
  if (scope.whole) return true;
  if (a.assignmentId) {
    const classId = await classOfAttempt(a);
    return !!classId && scope.classIds.includes(classId);
  }
  const [assessment, student] = await Promise.all([
    Assessment.findOne({ id: a.assessmentId, institutionId: scope.institutionId }).select('createdBy curriculumId').lean(),
    Student.findOne({ id: a.studentId, institutionId: scope.institutionId }).select('batchId').lean(),
  ]);
  if (!assessment || !student?.batchId) return false;
  const theirClasses = scope.classes.filter((c) => c.batchId === student.batchId);
  if (!theirClasses.length) return false;
  if (assessment.createdBy === actorId) return true;
  return !!assessment.curriculumId && theirClasses.some((c) => c.curriculumId === assessment.curriculumId);
}
