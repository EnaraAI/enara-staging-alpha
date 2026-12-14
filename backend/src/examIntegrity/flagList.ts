import { AppError } from '../middleware/errorHandler';
import { Assessment } from '../models/Assessment';
import { CourseInstance } from '../models/CourseInstance';
import { Student } from '../models/Student';
import { FLAG_STATUSES, FLAG_STRENGTHS, ExamIntegrityFlag, type FlagStatus, type FlagStrength } from './models';
import type { IntegrityScope } from './scope';

// Exam integrity, step 3: the list behind the "Exam integrity" page (docs/lms/ANTI_CHEAT.md "The exam integrity page").
// Only flags routed to staff (route flag_teacher). The director: every such flag of the school. The teacher: flags of assignments
// set in their classes, and flags of self-paced tests their classes may see (the rule of scope.ts attemptInScope: the learner is in
// the group of one of their classes, and the test is their own or on that class's curriculum).

/** At most this many of the newest flags in scope are read; the page shows the newest first and says when there are more. */
export const LIST_SCAN_LIMIT = 2000;
export const LIST_PAGE_LIMIT = 200;

export interface FlagFilters { classId?: string; assessmentId?: string; strength?: FlagStrength; status?: FlagStatus; type?: string }

const ID = /^[A-Za-z0-9_.:-]{1,100}$/;
const TYPE = /^[a-z][a-z0-9_]{1,39}$/;
/** 'self' = self-paced tests (no class). */
export const SELF_PACED = 'self';

/** The query string's filters, or 400. Empty values mean "all". */
export function parseFilters(q: Record<string, unknown>): FlagFilters {
  const one = (k: string) => { const v = q[k]; if (v === undefined || v === '') return undefined; if (typeof v !== 'string') throw bad(k); return v; };
  const bad = (k: string) => new AppError(`invalid ${k}`, 400, 'VALIDATION_ERROR');
  const f: FlagFilters = {};
  const classId = one('classId'); if (classId !== undefined) { if (!ID.test(classId)) throw bad('classId'); f.classId = classId; }
  const assessmentId = one('assessmentId'); if (assessmentId !== undefined) { if (!ID.test(assessmentId)) throw bad('assessmentId'); f.assessmentId = assessmentId; }
  const strength = one('strength'); if (strength !== undefined) { if (!(FLAG_STRENGTHS as readonly string[]).includes(strength)) throw bad('strength'); f.strength = strength as FlagStrength; }
  const status = one('status'); if (status !== undefined) { if (!(FLAG_STATUSES as readonly string[]).includes(status)) throw bad('status'); f.status = status as FlagStatus; }
  const type = one('type'); if (type !== undefined) { if (!TYPE.test(type)) throw bad('type'); f.type = type; }
  return f;
}

const LIST_FIELDS = '-_id id type source strength status reason evidence.reopenable evidence.reopened studentId attemptId assessmentId assessmentTitle assignmentId classId subject confirmation reviewedByName reviewedAt createdAt updatedAt';
type Row = {
  id: string; type: string; source: string; strength: FlagStrength; status: FlagStatus; reason: { ar: string; en: string }; studentId: string; attemptId: string;
  assessmentId: string; assessmentTitle?: string | null; assignmentId?: string | null; classId?: string | null; subject?: string | null;
  confirmation?: Record<string, unknown> | null; evidence?: { reopenable?: unknown; reopened?: unknown }; reviewedByName?: string | null; reviewedAt?: Date | null; createdAt?: Date; updatedAt?: Date;
};

/** Every staff-routed flag this scope may see, newest first (at most LIST_SCAN_LIMIT). */
export async function flagsInScope(scope: IntegrityScope, actorId: string): Promise<{ rows: Row[]; truncated: boolean }> {
  const base = { institutionId: scope.institutionId, route: 'flag_teacher' };
  if (scope.whole) {
    const rows = (await ExamIntegrityFlag.find(base).sort({ createdAt: -1, id: 1 }).limit(LIST_SCAN_LIMIT + 1).select(LIST_FIELDS).lean()) as unknown as Row[];
    return { rows: rows.slice(0, LIST_SCAN_LIMIT), truncated: rows.length > LIST_SCAN_LIMIT };
  }
  if (!scope.classIds.length) return { rows: [], truncated: false };
  // Self-paced flags: learners of the teacher's groups only (then the test check below).
  const learners = scope.batchIds.length
    ? await Student.find({ institutionId: scope.institutionId, batchId: { $in: scope.batchIds } }).select('-_id id batchId').lean()
    : [];
  const batchOf = new Map(learners.map((s) => [s.id, s.batchId as string]));
  const rows = (await ExamIntegrityFlag.find({
    ...base,
    $or: [{ classId: { $in: scope.classIds } }, ...(learners.length ? [{ classId: null, studentId: { $in: [...batchOf.keys()] } }] : [])],
  }).sort({ createdAt: -1, id: 1 }).limit(LIST_SCAN_LIMIT + 1).select(LIST_FIELDS).lean()) as unknown as Row[];
  const selfPaced = rows.filter((r) => !r.classId);
  let allowed = new Set<string>();
  if (selfPaced.length) {
    const tests = await Assessment.find({ institutionId: scope.institutionId, id: { $in: [...new Set(selfPaced.map((r) => r.assessmentId))] } })
      .select('-_id id createdBy curriculumId').lean();
    const testOf = new Map(tests.map((t) => [t.id, t]));
    allowed = new Set(selfPaced.filter((r) => {
      const test = testOf.get(r.assessmentId);
      const batchId = batchOf.get(r.studentId);
      if (!test || !batchId) return false;
      const theirs = scope.classes.filter((c) => c.batchId === batchId);
      if (!theirs.length) return false;
      return test.createdBy === actorId || (!!test.curriculumId && theirs.some((c) => c.curriculumId === test.curriculumId));
    }).map((r) => r.id));
  }
  const visible = rows.filter((r) => !!r.classId || allowed.has(r.id));
  return { rows: visible.slice(0, LIST_SCAN_LIMIT), truncated: rows.length > LIST_SCAN_LIMIT };
}

const matches = (r: Row, f: FlagFilters) =>
  (!f.classId || (f.classId === SELF_PACED ? !r.classId : r.classId === f.classId))
  && (!f.assessmentId || r.assessmentId === f.assessmentId)
  && (!f.strength || r.strength === f.strength)
  && (!f.status || r.status === f.status)
  && (!f.type || r.type === f.type);

/** The page's list: the filtered flags (newest first, at most LIST_PAGE_LIMIT) with names, the filter choices (from every flag in
 * scope, so a choice never disappears while it is picked) and the counts by status. */
export async function listFlags(scope: IntegrityScope, actorId: string, filters: FlagFilters) {
  const { rows, truncated } = await flagsInScope(scope, actorId);
  const shown = rows.filter((r) => matches(r, filters));
  const page = shown.slice(0, LIST_PAGE_LIMIT);
  const classIds = [...new Set(rows.map((r) => r.classId).filter((c): c is string => !!c))];
  const studentIds = [...new Set(page.map((r) => r.studentId))];
  const [classes, students] = await Promise.all([
    classIds.length ? CourseInstance.find({ institutionId: scope.institutionId, id: { $in: classIds } }).select('-_id id courseName').lean() : [],
    studentIds.length ? Student.find({ institutionId: scope.institutionId, id: { $in: studentIds } }).select('-_id id name').lean() : [],
  ]);
  const className = new Map(classes.map((c) => [c.id, c.courseName]));
  const studentName = new Map(students.map((s) => [s.id, s.name]));
  const tests = new Map<string, string | null>();
  for (const r of rows) if (!tests.has(r.assessmentId) || (!tests.get(r.assessmentId) && r.assessmentTitle)) tests.set(r.assessmentId, r.assessmentTitle ?? null);
  const counts = { all: rows.length, new: 0, normal: 0, needs_followup: 0 } as Record<'all' | FlagStatus, number>;
  for (const r of rows) counts[r.status] += 1;
  return {
    flags: page.map(({ evidence, ...r }) => ({
      ...r, studentName: studentName.get(r.studentId) ?? null, className: r.classId ? className.get(r.classId) ?? null : null,
      // Locked exam (track C): whether the platform-closed attempt can still be reopened, or who reopened it.
      ...(r.source === 'platform_lock' ? { lock: { reopenable: evidence?.reopenable === true, reopened: evidence?.reopened ?? null } } : {}),
      confirmation: r.confirmation ? { state: (r.confirmation as { state?: unknown }).state ?? null } : null,
    })),
    total: shown.length,
    more: shown.length > page.length || truncated,
    counts,
    filters: {
      classes: [
        ...classIds.map((id) => ({ id, name: className.get(id) ?? id })).sort((a, b) => a.name.localeCompare(b.name)),
        ...(rows.some((r) => !r.classId) ? [{ id: SELF_PACED, name: null as string | null }] : []),
      ],
      assessments: [...tests].map(([id, title]) => ({ id, title })).sort((a, b) => (a.title ?? a.id).localeCompare(b.title ?? b.id)),
      types: [...new Set(rows.map((r) => r.type))].sort(),
    },
  };
}
