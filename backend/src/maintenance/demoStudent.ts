import bcrypt from 'bcryptjs';
import { randomInt } from 'crypto';
import { ClassEnrollment } from '../models/ClassEnrollment';
import { CourseInstance } from '../models/CourseInstance';
import { LessonProgress } from '../models/LessonProgress';
import { Student } from '../models/Student';
import { User } from '../models/User';
import { recordAudit } from '../services/auditTrail';
import { refreshGroupCounts } from '../services/groupCounts';
import { permanentlyDeleteStudent } from '../services/studentErasure';

// ONE temporary demo student on the lms-test server (owner, 8 Dec 2026: "a temporary student account with the simplest possible
// credentials, so I can try the live avatar tutor call myself"; he will ask for it to be deleted). Served only by the staging router
// (stagingSeed.ts: an isolated staging server and the maintenance token), run by .github/workflows/lms-demo-student.yml.
//   create  the demo student in the same school, group and classes as the seed learner nadine.nasser (her Student fields that decide
//           what she sees, her active enrollments and her extra-class memberships), so her Science course, its "States of matter"
//           lesson and the Tutor tab show the same; her completed lessons are copied too, so the same lessons are open. A fresh short password ("demo" + 4 random digits, the app's 8-character minimum)
//           is generated here and returned ONCE in the reply (the workflow writes it to a run artifact, never to the log). If the
//           demo student already exists, create only resets that password (and bumps tokenVersion, so old sign-ins end).
//   status  whether it exists, with its school, group and class counts. Never a password.
//   delete  removes exactly that student with the app's own permanent deletion (services/studentErasure.ts: enrollments, class
//           lists, sessions, sign-in events, personal records, the login account). Refuses unless every record it would remove is
//           marked as this demo account (assertDemoOnly).
// The demo account is NOT a seed account (not in seed_registry, not @lms-test.example), so the seed password sync never touches it.

export const DEMO_EMAIL = 'demo@lms-test.enara.app';
export const DEMO_NAME = 'Demo Student';
export const DEMO_STUDENT_ID = 'STU-TEMP-DEMO';
/** The marker on both the users and the students row; delete finds and checks it. */
export const DEMO_MARK_FIELD = 'tempDemoAccount';
export const DEMO_MARK = 'maintenance:demo-student';
export const DEMO_TEMPLATE_EMAIL = 'nadine.nasser@school.enara.app';
const ACTOR = { id: DEMO_MARK, role: 'maintenance' };

export class DemoStudentRefused extends Error {}

/** "demo" + 4 random digits: short, simple, and at the app's 8-character password minimum. */
export const demoPassword = () => `demo${String(randomInt(0, 10_000)).padStart(4, '0')}`;

type Row = Record<string, unknown> & { _id?: unknown };

/**
 * The delete guard: the student row and every login account linked to it must be this demo account, by id, email and marker.
 * Anything else (a real or seed account, a missing marker, an extra linked account) refuses the whole delete.
 */
export function assertDemoOnly(student: Row | null, users: Row[]): void {
  if (!student) throw new DemoStudentRefused('no demo student to delete');
  if (student.id !== DEMO_STUDENT_ID) throw new DemoStudentRefused('refused: the student is not the demo student');
  if (String(student.email ?? '').toLowerCase() !== DEMO_EMAIL) throw new DemoStudentRefused('refused: the student email is not the demo email');
  if (student[DEMO_MARK_FIELD] !== DEMO_MARK) throw new DemoStudentRefused('refused: the student is not marked as the temporary demo account');
  if (users.length > 1) throw new DemoStudentRefused('refused: more than one login account is linked to the demo student');
  for (const u of users) {
    if (String(u.email ?? '').toLowerCase() !== DEMO_EMAIL) throw new DemoStudentRefused('refused: a linked login account is not the demo account');
    if (u.role !== 'student') throw new DemoStudentRefused('refused: the linked login account is not a student');
    if (u.studentId !== DEMO_STUDENT_ID) throw new DemoStudentRefused('refused: the linked login account belongs to another student');
    if (u[DEMO_MARK_FIELD] !== DEMO_MARK) throw new DemoStudentRefused('refused: the login account is not marked as the temporary demo account');
  }
}

const rawStudent = () => Student.collection.findOne({ id: DEMO_STUDENT_ID }) as Promise<Row | null>;
// Every account the app's deletion would remove (studentUserFilter in services/archive.ts), plus anything holding the demo email.
const linkedUsers = () => User.collection.find({ $or: [{ studentId: DEMO_STUDENT_ID }, { email: DEMO_EMAIL }] }).toArray() as Promise<Row[]>;

async function describe() {
  const s = await rawStudent();
  if (!s) return { exists: false as const, email: DEMO_EMAIL };
  const users = await linkedUsers();
  return {
    exists: true as const,
    email: DEMO_EMAIL,
    name: s.name,
    studentId: DEMO_STUDENT_ID,
    institutionId: s.institutionId,
    groupId: s.batchId,
    loginAccount: users.length === 1,
    activeEnrollments: await ClassEnrollment.countDocuments({ studentId: DEMO_STUDENT_ID, status: 'active' }),
    extraClasses: await CourseInstance.countDocuments({ studentIds: DEMO_STUDENT_ID }),
    completedLessons: await LessonProgress.countDocuments({ studentId: DEMO_STUDENT_ID, status: 'completed' }),
    createdAt: s.createdAt,
  };
}

export async function demoStudentStatus() {
  return describe();
}

/**
 * Her completed lessons, so the same lessons are open (a lesson opens when the one before it is completed:
 * services/studentCourseService.ts). Upserted, so a re-run repairs an existing demo student. Deleted with the student
 * (lesson_progress in services/studentErasure.ts).
 */
async function copyLessonProgress(templateStudentId: string, now: Date): Promise<number> {
  const rows = await LessonProgress.find({ studentId: templateStudentId, status: 'completed' }).select('institutionId courseId lessonId').lean();
  for (const r of rows) {
    await LessonProgress.updateOne(
      { studentId: DEMO_STUDENT_ID, courseId: r.courseId, lessonId: r.lessonId },
      { $set: { status: 'completed' }, $setOnInsert: { ...(r.institutionId ? { institutionId: r.institutionId } : {}), completedAt: now } },
      { upsert: true },
    );
  }
  return rows.length;
}

export async function createDemoStudent(now = new Date()): Promise<{ created: boolean; passwordReset: boolean; password: string; status: Awaited<ReturnType<typeof describe>> }> {
  const tplUser = await User.collection.findOne({ email: DEMO_TEMPLATE_EMAIL, role: 'student' });
  if (!tplUser?.studentId) throw new DemoStudentRefused(`the template learner ${DEMO_TEMPLATE_EMAIL} was not found; nothing was created`);
  const tpl = await Student.collection.findOne({ id: tplUser.studentId });
  if (!tpl) throw new DemoStudentRefused('the template learner has no student record; nothing was created');

  const existing = await rawStudent();
  const users = await linkedUsers();
  // Never take over an account that is not ours (a real user who happens to hold the email, or an unmarked student id).
  if (!existing && users.length) throw new DemoStudentRefused('refused: the demo email is held by an account that is not the demo student; nothing was changed');
  if (existing) assertDemoOnly(existing, users);

  const password = demoPassword();
  const hash = await bcrypt.hash(password, 10);
  const mark = { [DEMO_MARK_FIELD]: DEMO_MARK };

  if (existing && users.length === 1) {
    await User.collection.updateOne({ _id: users[0]._id as never, ...mark }, { $set: { password: hash, status: 'active', updatedAt: now }, $inc: { tokenVersion: 1 } });
    await copyLessonProgress(tpl.id as string, now);
    await recordAudit('maintenance.demo_student_password_reset', ACTOR, { institutionId: existing.institutionId as string, type: 'student', id: DEMO_STUDENT_ID });
    return { created: false, passwordReset: true, password, status: await describe() };
  }

  // What decides what the learner sees: school, group, classes, interface, age band and goal (no onboarding question).
  const copy = ['grade', 'uiMode', 'uiLanguage', 'institutionId', 'batchId', 'academicYear', 'groupId', 'learnerAgeBand', 'birthDate', 'learningGoal', 'learningGoalSetBy'] as const;
  const studentDoc: Row = { id: DEMO_STUDENT_ID, name: DEMO_NAME, email: DEMO_EMAIL, avatar: 'DS', progress: 0, avgScore: 0, studyTime: '0h/week', streak: 0, status: 'on track', currentModule: '', nextBestActions: [], subjects: [], origin: 'live', learningGoalSetAt: now, ...mark, createdAt: now, updatedAt: now };
  for (const k of copy) if (tpl[k] !== undefined && tpl[k] !== null) studentDoc[k] = tpl[k];
  if (!existing) await Student.collection.insertOne(studentDoc as never);

  if (!users.length) {
    await User.collection.insertOne({
      email: DEMO_EMAIL, password: hash, role: 'student', name: DEMO_NAME, studentId: DEMO_STUDENT_ID, institutionId: tplUser.institutionId,
      status: 'active', origin: 'live', tokenVersion: 0, tourCompletedAt: now, ...mark, createdAt: now, updatedAt: now,
    } as never);
  }

  // Her active enrollments (group and classes), as new rows for the demo student.
  const rows = await ClassEnrollment.find({ studentId: tpl.id, status: 'active' }).lean();
  for (const r of rows) {
    await ClassEnrollment.updateOne(
      { studentId: DEMO_STUDENT_ID, scope: r.scope, targetId: r.targetId },
      { $setOnInsert: { institutionId: r.institutionId, role: r.role, status: 'active', source: 'manual', ...(r.extraVia ? { extraVia: r.extraVia } : {}), startedAt: now, createdBy: DEMO_MARK } },
      { upsert: true },
    );
  }
  // Her explicit class memberships (extra classes outside her group).
  await CourseInstance.updateMany({ studentIds: tpl.id, institutionId: tpl.institutionId }, { $addToSet: { studentIds: DEMO_STUDENT_ID } });
  const lessons = await copyLessonProgress(tpl.id as string, now);
  await refreshGroupCounts([tpl.batchId as string]);
  await recordAudit('maintenance.demo_student_created', ACTOR, { institutionId: tpl.institutionId as string, type: 'student', id: DEMO_STUDENT_ID }, { enrollments: rows.length, completedLessons: lessons });
  return { created: true, passwordReset: false, password, status: await describe() };
}

export async function deleteDemoStudent() {
  const s = await rawStudent();
  const users = await linkedUsers();
  if (!s && !users.length) return { deleted: false, reason: 'no demo student exists' };
  assertDemoOnly(s, users);
  const out = await permanentlyDeleteStudent(s as never, ACTOR);
  // Rows the erasure does not key by studentId (none expected): the demo enrollments, by id.
  const leftover = (await ClassEnrollment.deleteMany({ studentId: DEMO_STUDENT_ID })).deletedCount;
  return { deleted: true, removed: out.removed, leftoverEnrollments: leftover, status: await describe() };
}
