// Guide accounts (owner GO, 16 Dec 2026; docs/lms/GUIDE_TOUR.md): a student, a teacher and an admin inside the full-seed school
// Nile Valley International School (SCH-NVIS, @school.enara.app), so every page they open already has 8 weeks of data. Each one
// gets an on-screen guided tour (switch LMS_GUIDE_TOUR, backend/src/guideTour/gate.ts). lms-test only.
//
//   - guide.student: a learner of Grade 7A (age 12, the standard app, not Enara Kids). Their history is a copy of one Grade 7A
//     classmate's 8 weeks (lessons, tests and released results, errors to work on, mastery, tutor chats, reviews, study days), with
//     every id moved to the guide student's own, so their pages read like any learner's. No parent, no link code.
//   - guide.teacher: a teacher who also teaches Grade 7A's classes (English, Maths, Science): their user id is added to those
//     classes' instructors (the only change to a document the guide seed did not write; remove takes it out again).
//   - guide.admin: a second school admin of SCH-NVIS.
//
// Pure: given the run time of the full seed already in the database (or of this run) it returns the documents to write, with fixed
// ids, so a re-run rewrites the same documents. Users carry no password here: run.ts adds the bcrypt hash of the seed password.
import { createHash } from 'crypto';
import { GUIDE_TOUR_EMAILS } from '../../guideTour/gate';
import { SCHOOLS } from './content';
import { buildPlan, type FullSeedPlan, type ModelName, type PlannedDoc, type SeedUser } from './plan';

export const GUIDE_BATCH = 'guide-v1';
export const GUIDE_SCHOOL = SCHOOLS[0];
export const GUIDE_SCHOOL_ID = GUIDE_SCHOOL.id; // SCH-NVIS
export const GUIDE_GROUP = 'GRP-NVIS-G7A';
export const GUIDE_STUDENT_ID = 'STU-NVIS-GUIDE';
/** The classes of the guide student's group; the guide teacher teaches all three. */
export const GUIDE_CLASSES = ['CLS-NVIS-G7A-ENG', 'CLS-NVIS-G7A-MATH', 'CLS-NVIS-G7A-SCI'] as const;
export const GUIDE_EMAILS = GUIDE_TOUR_EMAILS;

/** The learner history the guide student gets a copy of (only documents about that one learner). */
export const HISTORY_MODELS: readonly ModelName[] = [
  'LessonProgress', 'LearningEvent', 'AssessmentAttempt', 'GradeLedgerEntry', 'ErrorToWorkOn', 'StudentObjectiveMastery', 'TutorSession', 'TutorMessage',
  'SessionSummary', 'UsageLedger', 'AvatarSession', 'ReviewItem', 'StudyHabitDaily', 'LearnerProfile',
];

const goid = (key: string) => createHash('sha1').update(`enara-guide-v1:${key}`).digest('hex').slice(0, 24);
export const guideUserId = (role: keyof typeof GUIDE_TOUR_EMAILS) => goid(`User:guide.${role}`);

/** The run time of the full seed from its school's stored creation date (the plan writes it as createdDaysAgo days before the run,
 *  at 09:00 UTC), so the copied history lines up with the assignments already in the database. */
export function fullSeedRunTime(schoolCreatedAt: Date): Date {
  return new Date(new Date(schoolCreatedAt).getTime() + GUIDE_SCHOOL.createdDaysAgo * 86_400_000);
}

export interface GuidePlan extends FullSeedPlan { source: { studentId: string; name: string } }

type Json = unknown;
function deepMap(v: Json, f: (s: string) => string): Json {
  if (typeof v === 'string') return f(v);
  if (v instanceof Date) return v;
  if (Array.isArray(v)) return v.map((x) => deepMap(x, f));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, Json>).map(([k, x]) => [k, deepMap(x, f)]));
  return v;
}

/** `seedRunAt`: when the full seed in the database was written (fullSeedRunTime), or now for a fresh school. */
export function buildGuidePlan(seedRunAt: Date): GuidePlan {
  // The school's part of the full seed is the same whether or not the other schools follow it (it is first, one random stream).
  const school = buildPlan(seedRunAt, { schools: [GUIDE_SCHOOL] });
  const docs: PlannedDoc[] = [];
  const users: SeedUser[] = [];
  const add = (model: ModelName, key: string, doc: Record<string, unknown>) => docs.push({ model, key, doc: { _id: goid(`${model}:${key}`), ...doc } });

  // The classmate whose history is copied: Grade 7A, on track, active, one group only; the best score among them (fixed per plan).
  const students = school.docs.filter((d) => d.model === 'Student' && d.doc.batchId === GUIDE_GROUP).map((d) => d.doc as Record<string, any>);
  const userOf = (sid: string) => school.docs.find((d) => d.model === 'User' && (d.doc as any).studentId === sid);
  const stateOf = (sid: string) => school.users.find((u) => u.userId === String(userOf(sid)?.doc._id))?.state ?? '';
  const eligible = students.filter((s) => s.status === 'on track' && !s.archivedAt && /\bactive$/.test(stateOf(s.id)) && !/moved|paused|2 groups/.test(stateOf(s.id)));
  const src = eligible.sort((a, b) => b.avgScore - a.avgScore || String(a.id).localeCompare(String(b.id)))[0];
  if (!src) throw new Error('guide seed: no Grade 7A learner to copy');
  const srcUserId = String(userOf(src.id)!.doc._id);
  const created = new Date(seedRunAt.getTime() - 40 * 86_400_000);

  // ---------------------------------------------------------------- the three accounts
  const ids = { student: guideUserId('student'), teacher: guideUserId('teacher'), admin: guideUserId('admin') };
  const person = (role: 'student' | 'teacher' | 'admin', name: string, extra: Record<string, unknown> = {}) => {
    const email = GUIDE_TOUR_EMAILS[role];
    docs.push({ model: 'User', key: `guide.${role}`, doc: { _id: ids[role], email, role, name, status: 'active', origin: 'live', tokenVersion: 0, institutionId: GUIDE_SCHOOL_ID, createdAt: created, updatedAt: created, ...extra,
      // The guided tour replaces the short product tour for these accounts (it would otherwise start by itself on top of it).
      tourCompletedAt: created } });
    users.push({ key: `guide.${role}`, role, name, email, schoolId: GUIDE_SCHOOL_ID, school: GUIDE_SCHOOL.name, state: `guide account (${role}), guided tour`, userId: ids[role] });
  };
  person('student', 'Guide Student', { studentId: GUIDE_STUDENT_ID });
  person('teacher', 'Guide Teacher');
  person('admin', 'Guide Admin');

  // ---------------------------------------------------------------- the student record and enrollment (Grade 7A)
  const { _id: _drop, ...srcStudent } = src;
  add('Student', GUIDE_STUDENT_ID, { ...srcStudent, id: GUIDE_STUDENT_ID, name: 'Guide Student', email: GUIDE_TOUR_EMAILS.student, avatar: 'GS', createdAt: created, updatedAt: created });
  add('ClassEnrollment', `${GUIDE_STUDENT_ID}:${GUIDE_GROUP}`, {
    id: `enr-${GUIDE_STUDENT_ID.toLowerCase()}-${GUIDE_GROUP.toLowerCase()}`, institutionId: GUIDE_SCHOOL_ID, studentId: GUIDE_STUDENT_ID, scope: 'group', targetId: GUIDE_GROUP, role: 'learner',
    status: 'active', source: 'manual', startedAt: created, createdBy: ids.admin, createdAt: created, updatedAt: created,
  });

  // ---------------------------------------------------------------- the classmate's 8 weeks, moved to the guide student
  const history = school.docs.filter((d) => HISTORY_MODELS.includes(d.model) && ((d.doc as any).studentId === src.id || (d.doc as any).userId === srcUserId));
  // Unique ids that do not name the learner (lev-…, gl-…, m-…, ul-…, op-…, av-…) get a "-guide" ending; every reference follows.
  const renamed = new Map<string, string>();
  const srcLower = String(src.id).toLowerCase();
  for (const d of history) for (const k of ['id', 'operationKey'] as const) {
    const v = (d.doc as any)[k];
    if (typeof v === 'string' && !v.toLowerCase().includes(srcLower)) renamed.set(v, `${v}-guide`);
  }
  const move = (s: string) => renamed.get(s) ?? s.split(src.id).join(GUIDE_STUDENT_ID).split(srcLower).join(GUIDE_STUDENT_ID.toLowerCase()).split(srcUserId).join(ids.student);
  for (const d of history) {
    const { _id: _old, ...rest } = d.doc;
    add(d.model, move(d.key), deepMap(rest, move) as Record<string, unknown>);
  }
  return { docs, users, codes: [], source: { studentId: String(src.id), name: String(src.name) } };
}
