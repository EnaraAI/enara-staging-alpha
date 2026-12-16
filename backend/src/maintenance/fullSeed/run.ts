// Full seed: write, remove and count (lms-test only; reached only through the maintenance router's guards: test cluster + token).
// Every document is cast and validated by its Mongoose model, then written raw (replaceOne + upsert on a fixed _id), so a re-run
// updates instead of duplicating and the backdated createdAt / submittedAt / at / day fields stay as planned. Each one is listed in
// the hidden seed_registry collection (never read by any screen); remove deletes exactly what the registry lists, then the registry rows.
import bcrypt from 'bcryptjs';
import mongoose, { type Model } from 'mongoose';
import { Institution } from '../../models/Institution';
import { User } from '../../models/User';
import { Student } from '../../models/Student';
import { Batch } from '../../models/Batch';
import { Curriculum } from '../../models/Curriculum';
import { CourseInstance } from '../../models/CourseInstance';
import { ClassEnrollment } from '../../models/ClassEnrollment';
import { LearningObjective } from '../../models/LearningObjective';
import { ParentProfile } from '../../models/ParentProfile';
import { ParentLearnerLink } from '../../models/ParentLearnerLink';
import { ParentLinkCode } from '../../models/ParentLinkCode';
import { Invitation } from '../../models/AccountToken';
import { LmsOnboarding } from '../../integrations/lms/models/onboarding';
import { Assessment, AssessmentVersion } from '../../models/Assessment';
import { Assignment } from '../../models/Assignment';
import { AssessmentAttempt } from '../../models/AssessmentAttempt';
import { GradeLedgerEntry } from '../../models/GradeLedger';
import { LessonProgress } from '../../models/LessonProgress';
import { ErrorToWorkOn } from '../../models/ErrorToWorkOn';
import { LearnerProfile, SessionSummary, StudyHabitDaily } from '../../models/LearnerMemory';
import { ReviewItem } from '../../models/ReviewItem';
import { MasteryHistory, StudentObjectiveMastery } from '../../models/StudentObjectiveMastery';
import { TutorSession } from '../../models/TutorSession';
import { TutorMessage } from '../../models/TutorMessage';
import { UsageEvent } from '../../models/UsageEvent';
import { LearningIntervention } from '../../models/LearningIntervention';
import { LearningEvidence } from '../../models/LearningEvidence';
import { DiagnosticSession } from '../../models/DiagnosticSession';
import { StudentMisconception } from '../../models/StudentMisconception';
import { StudentCredit } from '../../models/StudentCredit';
import { AvatarSession } from '../../models/AvatarSession';
import { LearningEvent } from '../../models/LearningEvent';
import { UsageLedger } from '../../models/UsageLedger';
import { ParentEmailSend } from '../../models/ParentEmailSend';
import { ParentNotification, SchoolAnnouncement, SchoolBusAssignment, SchoolBusNotice, SchoolBusRoute, SchoolConsent, SchoolConsentForm, SchoolRequest, SchoolDailyAttendance, SchoolImport, SchoolInstalment, SchoolTimetableEntry } from '../../schoolApp/models';
import { ReminderLog } from '../../models/ReminderLog';
import { BusHome } from '../../schoolApp/busHomes';
import { BusLiveSettings } from '../../schoolApp/busLive';
import { SaBehaviourNote, SaBook, SaNafsItem } from '../../saudi/models';
import { ALL_FLAGS, forgetFeatureFlags } from '../../services/featureFlags';
import { CURRENT_PRICE_VERSION } from '../../services/priceCatalog';
import { buildPlan, PRICE_VERSION_SLOT, SEED_BATCH, type ModelName, type SeedUser } from './plan';
import { SCHOOLS } from './content';
import { schoolAppSeeded, SCHOOL_APP_SECTIONS_ON } from './schoolApp';

export const REGISTRY = 'seed_registry';
const MODELS: Record<ModelName, Model<any>> = {
  Institution, User, Student, Batch, Curriculum, CourseInstance, ClassEnrollment, LearningObjective, ParentProfile, ParentLearnerLink, ParentLinkCode,
  Invitation, LmsOnboarding, Assessment, AssessmentVersion, Assignment, AssessmentAttempt, GradeLedgerEntry, LessonProgress, ErrorToWorkOn, SessionSummary,
  LearnerProfile, StudyHabitDaily, ReviewItem, StudentObjectiveMastery, TutorSession, TutorMessage, AvatarSession, LearningEvent, UsageLedger, ParentEmailSend, ReminderLog,
  SchoolTimetableEntry, SchoolDailyAttendance, SchoolAnnouncement, SchoolImport, ParentNotification, SchoolInstalment, SchoolBusRoute, SchoolBusAssignment, SchoolBusNotice, SchoolRequest, SchoolConsentForm, SchoolConsent,
  BusHome, BusLiveSettings, SaBehaviourNote, SaBook, SaNafsItem, UsageEvent, LearningIntervention, LearningEvidence, MasteryHistory, DiagnosticSession, StudentMisconception, StudentCredit,
};

export class SeedRefused extends Error {}

/** The password check, before anything is written. The value is never returned, logged or stored (only its bcrypt hash). */
export function seedPassword(env: NodeJS.ProcessEnv = process.env): string {
  const p = env.SEED_USER_PASSWORD;
  if (typeof p !== 'string' || !p.trim()) throw new SeedRefused('SEED_USER_PASSWORD is not set on the server; nothing was created');
  // Owner (22 Nov 2026): one shared password for every account, admins included, chosen by the owner; at least 8 characters.
  if (p.length < 8) throw new SeedRefused('SEED_USER_PASSWORD is shorter than 8 characters; nothing was created');
  return p;
}

export interface RunResult { batch: string; counts: Record<string, number>; total: number; users: Omit<SeedUser, 'key' | 'userId'>[] }

/** Casts and validates every planned document (no writes). Returns rows grouped by collection, or the list of problems. */
export function preparePlan(now: Date, hash: string, only?: readonly ModelName[], built?: ReturnType<typeof buildPlan>) {
  const full = built ?? buildPlan(now);
  const plan = only ? { ...full, docs: full.docs.filter((d) => only.includes(d.model)) } : full;
  const features = Object.fromEntries(ALL_FLAGS.map((f) => [f, true]));
  const byCollection = new Map<string, { model: Model<any>; rows: Record<string, any>[] }>();
  const problems: string[] = [];
  for (const p of plan.docs) {
    const model = MODELS[p.model];
    const doc: Record<string, unknown> = { ...p.doc };
    if (p.model === 'User') doc.password = hash;
    if (p.model === 'Institution') doc.features = features;
    if (doc.priceCatalogVersion === PRICE_VERSION_SLOT) doc.priceCatalogVersion = CURRENT_PRICE_VERSION;
    const m = new model(doc);
    const err = m.validateSync();
    if (err) { problems.push(`${p.model} ${p.key}: ${Object.values(err.errors).map((e) => (e as Error).message).join('; ')}`); continue; }
    const row = m.toObject({ depopulate: true, versionKey: false }) as Record<string, any>;
    for (const k of ['createdAt', 'updatedAt'] as const) { if (doc[k] instanceof Date) row[k] = doc[k]; else if (!(k in doc)) delete row[k]; }
    const coll = model.collection.collectionName;
    if (!byCollection.has(coll)) byCollection.set(coll, { model, rows: [] });
    byCollection.get(coll)!.rows.push(row);
  }
  return { plan, byCollection, problems };
}

export async function runFullSeed(now = new Date(), env: NodeJS.ProcessEnv = process.env): Promise<RunResult> {
  const hash = await bcrypt.hash(seedPassword(env), 10);
  const { plan, byCollection, problems } = preparePlan(now, hash);
  if (problems.length) throw new SeedRefused(`The plan has ${problems.length} invalid documents; nothing was written. First: ${problems.slice(0, 5).join(' | ')}`);
  const registry = mongoose.connection.collection(REGISTRY);
  const counts: Record<string, number> = {};
  for (const [coll, { model, rows }] of byCollection) {
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500);
      // Registry first, so a run cut off half way can still be removed.
      await registry.bulkWrite(
        chunk.map((r) => ({ updateOne: { filter: { _id: `${coll}:${String(r._id)}` as any }, update: { $setOnInsert: { collection: coll, ref: r._id, batch: SEED_BATCH, createdAt: new Date() } }, upsert: true } })),
        { ordered: false },
      );
      await model.collection.bulkWrite(chunk.map((r) => ({ replaceOne: { filter: { _id: r._id }, replacement: r, upsert: true } })), { ordered: false });
    }
    counts[coll] = rows.length;
  }
  for (const d of plan.docs) if (d.model === 'Institution') forgetFeatureFlags(String(d.doc.id));
  return { batch: SEED_BATCH, counts, total: plan.docs.length, users: plan.users.map(({ key: _k, userId: _u, ...u }) => u) };
}

/** Parents school app (a5): writes only the school app part of the plan (no users, no passwords touched) and turns the sections on for
 * the seeded schools with parent access. Same registry, so the full-seed remove clears it. For a database that already has the full seed. */
export const SCHOOL_APP_MODELS: readonly ModelName[] = ['SchoolTimetableEntry', 'SchoolDailyAttendance', 'SchoolAnnouncement', 'SchoolImport', 'ParentNotification', 'SchoolInstalment', 'SchoolBusRoute', 'SchoolBusAssignment', 'SchoolBusNotice', 'SchoolRequest', 'SchoolConsentForm', 'SchoolConsent'];
export async function runSchoolAppSeed(now = new Date()): Promise<{ batch: string; counts: Record<string, number>; schools: string[] }> {
  const seeded = await Institution.find({ id: { $in: SCHOOLS.filter(schoolAppSeeded).map((s) => s.id) } }).select('id').lean();
  if (seeded.length !== SCHOOLS.filter(schoolAppSeeded).length) throw new SeedRefused('Run the full seed first: the seeded schools are not all here; nothing was written');
  const { byCollection, problems } = preparePlan(now, '-', SCHOOL_APP_MODELS);
  if (problems.length) throw new SeedRefused(`The plan has ${problems.length} invalid documents; nothing was written. First: ${problems.slice(0, 5).join(' | ')}`);
  const registry = mongoose.connection.collection(REGISTRY);
  const counts: Record<string, number> = {};
  for (const [coll, { model, rows }] of byCollection) {
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500);
      await registry.bulkWrite(chunk.map((r) => ({ updateOne: { filter: { _id: `${coll}:${String(r._id)}` as any }, update: { $setOnInsert: { collection: coll, ref: r._id, batch: SEED_BATCH, createdAt: new Date() } }, upsert: true } })), { ordered: false });
      await model.collection.bulkWrite(chunk.map((r) => ({ replaceOne: { filter: { _id: r._id }, replacement: r, upsert: true } })), { ordered: false });
    }
    counts[coll] = rows.length;
  }
  const ids = seeded.map((s) => s.id);
  await Institution.updateMany({ id: { $in: ids } }, { $set: { 'schoolApp.sections': SCHOOL_APP_SECTIONS_ON, 'schoolApp.updatedAt': now, 'schoolApp.updatedBy': 'full-seed' } });
  return { batch: SEED_BATCH, counts, schools: ids };
}

export async function removeFullSeed(batch: string = SEED_BATCH): Promise<{ batch: string; deleted: Record<string, number>; registryRowsDeleted: number }> {
  const registry = mongoose.connection.collection(REGISTRY);
  const rows = await registry.find({ batch }, { projection: { collection: 1, ref: 1 } }).toArray();
  const grouped = new Map<string, unknown[]>();
  for (const r of rows) { const c = String(r.collection); if (!grouped.has(c)) grouped.set(c, []); grouped.get(c)!.push(r.ref); }
  const deleted: Record<string, number> = {};
  // Raw driver deletes. This also removes the seed's own grade_ledger rows (append-only in the app; owner-approved for lms-test).
  for (const [c, ids] of grouped) {
    let n = 0;
    for (let i = 0; i < ids.length; i += 1000) n += (await mongoose.connection.collection(c).deleteMany({ _id: { $in: ids.slice(i, i + 1000) } } as any)).deletedCount;
    deleted[c] = n;
  }
  const reg = await registry.deleteMany({ batch });
  if (grouped.has(Institution.collection.collectionName)) forgetFeatureFlags(); // clears the flag cache
  return { batch, deleted, registryRowsDeleted: reg.deletedCount };
}

export async function fullSeedStatus(batch: string = SEED_BATCH): Promise<{ batch: string; counts: Record<string, number>; total: number }> {
  const out = await mongoose.connection
    .collection(REGISTRY)
    .aggregate<{ _id: string; n: number }>([{ $match: { batch } }, { $group: { _id: '$collection', n: { $sum: 1 } } }, { $sort: { _id: 1 } }])
    .toArray();
  return { batch, counts: Object.fromEntries(out.map((r) => [r._id, r.n])), total: out.reduce((a, r) => a + r.n, 0) };
}

/** The family account (familyPlan.ts): its own batch, so it is removed on its own. The password is the one the owner sets for the
 *  family's parent (at least 8 characters); it is never returned, logged or stored (only its bcrypt hash). */
export async function runFamilySeed(password: string, now = new Date()): Promise<{ batch: string; counts: Record<string, number>; total: number; parentEmail: string; children: string[] }> {
  if (typeof password !== 'string' || password.length < 8) throw new SeedRefused('password (at least 8 characters) is required; nothing was created');
  const { buildFamilyPlan, FAMILY_BATCH, FAMILY_PARENT_EMAIL } = await import('./familyPlan');
  const hash = await bcrypt.hash(password, 10);
  const built = buildFamilyPlan(now);
  const { byCollection, problems } = preparePlan(now, hash, undefined, built);
  if (problems.length) throw new SeedRefused(`The plan has ${problems.length} invalid documents; nothing was written. First: ${problems.slice(0, 5).join(' | ')}`);
  const registry = mongoose.connection.collection(REGISTRY);
  const counts: Record<string, number> = {};
  for (const [coll, { model, rows }] of byCollection) {
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500);
      await registry.bulkWrite(chunk.map((r) => ({ updateOne: { filter: { _id: `${coll}:${String(r._id)}` as any }, update: { $setOnInsert: { collection: coll, ref: r._id, batch: FAMILY_BATCH, createdAt: new Date() } }, upsert: true } })), { ordered: false });
      await model.collection.bulkWrite(chunk.map((r) => ({ replaceOne: { filter: { _id: r._id }, replacement: r, upsert: true } })), { ordered: false });
    }
    counts[coll] = rows.length;
  }
  for (const d of built.docs) if (d.model === 'Institution') forgetFeatureFlags(String(d.doc.id));
  const kids = built.docs.filter((d) => d.model === 'Student' && String(d.doc.name).endsWith(' Hassan') && ['Youssef', 'Laila', 'Omar'].includes(String(d.doc.name).split(' ')[0])).map((d) => `${d.doc.name} (${d.doc.grade})`);
  return { batch: FAMILY_BATCH, counts, total: built.docs.length, parentEmail: FAMILY_PARENT_EMAIL, children: kids };
}

/** The Saudi school (saudiPlan.ts): its own batch, removed on its own. The password is the one in the body (at least 8 characters)
 *  or, without one, the server's SEED_USER_PASSWORD; it is never returned, logged or stored (only its bcrypt hash). */
export async function runSaudiSeed(password?: string, now = new Date(), env: NodeJS.ProcessEnv = process.env): Promise<{ batch: string; school: string; counts: Record<string, number>; total: number; users: Omit<SeedUser, 'key' | 'userId'>[] }> {
  const pw = typeof password === 'string' && password.length ? password : seedPassword(env);
  if (pw.length < 8) throw new SeedRefused('password (at least 8 characters) is required; nothing was created');
  const { buildSaudiPlan, SAUDI_BATCH, SAUDI_SCHOOL_ID } = await import('./saudiPlan');
  const hash = await bcrypt.hash(pw, 10);
  const built = buildSaudiPlan(now);
  const { byCollection, problems } = preparePlan(now, hash, undefined, built);
  if (problems.length) throw new SeedRefused(`The plan has ${problems.length} invalid documents; nothing was written. First: ${problems.slice(0, 5).join(' | ')}`);
  const registry = mongoose.connection.collection(REGISTRY);
  const counts: Record<string, number> = {};
  for (const [coll, { model, rows }] of byCollection) {
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500);
      await registry.bulkWrite(chunk.map((r) => ({ updateOne: { filter: { _id: `${coll}:${String(r._id)}` as any }, update: { $setOnInsert: { collection: coll, ref: r._id, batch: SAUDI_BATCH, createdAt: new Date() } }, upsert: true } })), { ordered: false });
      await model.collection.bulkWrite(chunk.map((r) => ({ replaceOne: { filter: { _id: r._id }, replacement: r, upsert: true } })), { ordered: false });
    }
    counts[coll] = rows.length;
  }
  forgetFeatureFlags(SAUDI_SCHOOL_ID);
  return { batch: SAUDI_BATCH, school: SAUDI_SCHOOL_ID, counts, total: built.docs.length, users: built.users.map(({ key: _k, userId: _u, ...u }) => u) };
}

/** The Saudi school's registry batches (saudi-v1, saudi-v2 ...). */
export async function saudiBatches(): Promise<string[]> {
  const found = (await mongoose.connection.collection(REGISTRY).distinct('batch', { batch: { $regex: '^saudi-v[0-9]+$' } })) as string[];
  const { SAUDI_BATCH } = await import('./saudiPlan');
  return [...new Set([...found, SAUDI_BATCH])].sort();
}

/** The deploy step: writes the Saudi school only when this batch is not in the database yet (so a school's own edits stay). */
export async function ensureSaudiSeed(now = new Date(), env: NodeJS.ProcessEnv = process.env): Promise<{ batch: string; ran: boolean; total: number }> {
  const { SAUDI_BATCH } = await import('./saudiPlan');
  const st = await fullSeedStatus(SAUDI_BATCH);
  // Rows an earlier batch wrote keep that batch, so this batch alone may count only its new rows: report the school's whole size.
  const all = await Promise.all((await saudiBatches()).map((b) => fullSeedStatus(b)));
  if (st.total > 0) return { batch: SAUDI_BATCH, ran: false, total: all.reduce((n, b) => n + b.total, 0) };
  const out = await runSaudiSeed(undefined, now, env);
  return { batch: SAUDI_BATCH, ran: true, total: out.total };
}

/** The Waad Academy demo school (waadPlan.ts): its own batch, removed on its own; the same password rule as the Saudi school. */
export async function runWaadSeed(password?: string, now = new Date(), env: NodeJS.ProcessEnv = process.env): Promise<{ batch: string; school: string; counts: Record<string, number>; total: number; users: Omit<SeedUser, 'key' | 'userId'>[] }> {
  const pw = typeof password === 'string' && password.length ? password : seedPassword(env);
  if (pw.length < 8) throw new SeedRefused('password (at least 8 characters) is required; nothing was created');
  const { buildWaadPlan, WAAD_BATCH, WAAD_SCHOOL_ID } = await import('./waadPlan');
  const hash = await bcrypt.hash(pw, 10);
  const built = buildWaadPlan(now);
  const { byCollection, problems } = preparePlan(now, hash, undefined, built);
  if (problems.length) throw new SeedRefused(`The plan has ${problems.length} invalid documents; nothing was written. First: ${problems.slice(0, 5).join(' | ')}`);
  const registry = mongoose.connection.collection(REGISTRY);
  const counts: Record<string, number> = {};
  for (const [coll, { model, rows }] of byCollection) {
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500);
      await registry.bulkWrite(chunk.map((r) => ({ updateOne: { filter: { _id: `${coll}:${String(r._id)}` as any }, update: { $setOnInsert: { collection: coll, ref: r._id, batch: WAAD_BATCH, createdAt: new Date() } }, upsert: true } })), { ordered: false });
      await model.collection.bulkWrite(chunk.map((r) => ({ replaceOne: { filter: { _id: r._id }, replacement: r, upsert: true } })), { ordered: false });
    }
    counts[coll] = rows.length;
  }
  // Documents an earlier Waad batch wrote that this plan no longer has (e.g. waad-v1's grade-7 lessons on the KG courses) are
  // removed, so a new batch replaces the old data instead of adding to it. Only seed-registered documents are touched.
  const keep = new Set<string>(); for (const [coll, { rows }] of byCollection) for (const r of rows) keep.add(`${coll}:${String(r._id)}`);
  const stale = (await registry.find({ batch: { $regex: '^waad-v[0-9]+$', $ne: WAAD_BATCH } }, { projection: { collection: 1, ref: 1 } }).toArray()).filter((r) => !keep.has(String(r._id)));
  const staleBy = new Map<string, unknown[]>(); for (const r of stale) { const c = String(r.collection); if (!staleBy.has(c)) staleBy.set(c, []); staleBy.get(c)!.push(r.ref); }
  let removed = 0;
  for (const [c, ids] of staleBy) for (let i = 0; i < ids.length; i += 1000) removed += (await mongoose.connection.collection(c).deleteMany({ _id: { $in: ids.slice(i, i + 1000) } } as any)).deletedCount;
  if (stale.length) await registry.deleteMany({ _id: { $in: stale.map((r) => r._id) } } as any);
  if (removed) counts.staleRemoved = removed;
  forgetFeatureFlags(WAAD_SCHOOL_ID);
  return { batch: WAAD_BATCH, school: WAAD_SCHOOL_ID, counts, total: built.docs.length, users: built.users.map(({ key: _k, userId: _u, ...u }) => u) };
}

/** The Waad school's registry batches (waad-v1 ...). */
export async function waadBatches(): Promise<string[]> {
  const found = (await mongoose.connection.collection(REGISTRY).distinct('batch', { batch: { $regex: '^waad-v[0-9]+$' } })) as string[];
  const { WAAD_BATCH } = await import('./waadPlan');
  return [...new Set([...found, WAAD_BATCH])].sort();
}

/** The deploy step (with ensure-saudi): writes the Waad school only when this batch is not in the database yet. */
export async function ensureWaadSeed(now = new Date(), env: NodeJS.ProcessEnv = process.env): Promise<{ batch: string; ran: boolean; total: number }> {
  const { WAAD_BATCH } = await import('./waadPlan');
  const st = await fullSeedStatus(WAAD_BATCH);
  if (st.total > 0) return { batch: WAAD_BATCH, ran: false, total: st.total };
  const out = await runWaadSeed(undefined, now, env);
  return { batch: WAAD_BATCH, ran: true, total: out.total };
}

/** Guide accounts (guidePlan.ts; docs/lms/GUIDE_TOUR.md): a student, a teacher and an admin of the full-seed school SCH-NVIS, with
 *  their own batch (guide-v1), removed on their own. The school must be there already (the full seed); `withSchool` (the E2E stack
 *  only, which has no full seed) first writes that one school exactly as the full seed does. Password: the one in the body (at least
 *  8 characters) or, without one, the server's SEED_USER_PASSWORD; never returned, logged or stored (only its bcrypt hash). Besides
 *  its own documents it changes one thing: the guide teacher is added to the instructors of Grade 7A's three classes. */
export async function runGuideSeed(password?: string, { withSchool = false }: { withSchool?: boolean } = {}, now = new Date(), env: NodeJS.ProcessEnv = process.env): Promise<{ batch: string; school: string; counts: Record<string, number>; total: number; schoolWritten: number; teacherClasses: number; users: Omit<SeedUser, 'key' | 'userId'>[]; copiedFrom: string }> {
  const pw = typeof password === 'string' && password.length ? password : seedPassword(env);
  if (pw.length < 8) throw new SeedRefused('password (at least 8 characters) is required; nothing was created');
  const { buildGuidePlan, fullSeedRunTime, GUIDE_BATCH, GUIDE_CLASSES, GUIDE_SCHOOL, GUIDE_SCHOOL_ID, guideUserId } = await import('./guidePlan');
  const hash = await bcrypt.hash(pw, 10);
  const registry = mongoose.connection.collection(REGISTRY);
  const write = async (byCollection: Map<string, { model: Model<any>; rows: Record<string, any>[] }>, batch: string) => {
    const counts: Record<string, number> = {};
    for (const [coll, { model, rows }] of byCollection) {
      for (let i = 0; i < rows.length; i += 500) {
        const chunk = rows.slice(i, i + 500);
        await registry.bulkWrite(chunk.map((r) => ({ updateOne: { filter: { _id: `${coll}:${String(r._id)}` as any }, update: { $setOnInsert: { collection: coll, ref: r._id, batch, createdAt: new Date() } }, upsert: true } })), { ordered: false });
        await model.collection.bulkWrite(chunk.map((r) => ({ replaceOne: { filter: { _id: r._id }, replacement: r, upsert: true } })), { ordered: false });
      }
      counts[coll] = rows.length;
    }
    return counts;
  };
  let school = await Institution.findOne({ id: GUIDE_SCHOOL_ID }).select('createdAt').lean<{ createdAt?: Date }>();
  let schoolWritten = 0;
  if (!school) {
    if (!withSchool) throw new SeedRefused(`Run the full seed first: the school ${GUIDE_SCHOOL_ID} is not here; nothing was written`);
    // The full seed's own documents for this one school (same ids, same batch), so the guide accounts have their 8 weeks.
    const { byCollection, problems } = preparePlan(now, hash, undefined, buildPlan(now, { schools: [GUIDE_SCHOOL] }));
    if (problems.length) throw new SeedRefused(`The school plan has ${problems.length} invalid documents; nothing was written. First: ${problems.slice(0, 5).join(' | ')}`);
    schoolWritten = Object.values(await write(byCollection, SEED_BATCH)).reduce((a, n) => a + n, 0);
    forgetFeatureFlags(GUIDE_SCHOOL_ID);
    school = await Institution.findOne({ id: GUIDE_SCHOOL_ID }).select('createdAt').lean<{ createdAt?: Date }>();
  }
  const runAt = school?.createdAt ? fullSeedRunTime(school.createdAt) : now;
  const built = buildGuidePlan(runAt > now ? now : runAt);
  const { byCollection, problems } = preparePlan(now, hash, undefined, built);
  if (problems.length) throw new SeedRefused(`The guide plan has ${problems.length} invalid documents; nothing was written. First: ${problems.slice(0, 5).join(' | ')}`);
  const counts = await write(byCollection, GUIDE_BATCH);
  const teacher = guideUserId('teacher');
  const r = await CourseInstance.collection.updateMany({ id: { $in: [...GUIDE_CLASSES] }, institutionId: GUIDE_SCHOOL_ID }, { $addToSet: { instructorIds: teacher } } as any);
  return { batch: GUIDE_BATCH, school: GUIDE_SCHOOL_ID, counts, total: built.docs.length, schoolWritten, teacherClasses: r.matchedCount, users: built.users.map(({ key: _k, userId: _u, ...u }) => u), copiedFrom: built.source.studentId };
}

/** The deploy step (with ensure-saudi): writes the guide accounts only when their batch is not in the database yet; when it is, it
 *  only makes sure the guide teacher still teaches Grade 7A (a re-run of the full seed rewrites those classes). Never writes the school. */
export async function ensureGuideSeed(now = new Date(), env: NodeJS.ProcessEnv = process.env): Promise<{ batch: string; ran: boolean; total: number; teacherClasses?: number }> {
  const { GUIDE_BATCH, GUIDE_CLASSES, GUIDE_SCHOOL_ID, guideUserId } = await import('./guidePlan');
  const st = await fullSeedStatus(GUIDE_BATCH);
  if (st.total > 0) {
    const r = await CourseInstance.collection.updateMany({ id: { $in: [...GUIDE_CLASSES] }, institutionId: GUIDE_SCHOOL_ID }, { $addToSet: { instructorIds: guideUserId('teacher') } } as any);
    return { batch: GUIDE_BATCH, ran: false, total: st.total, teacherClasses: r.matchedCount };
  }
  const out = await runGuideSeed(undefined, {}, now, env);
  return { batch: GUIDE_BATCH, ran: true, total: out.total, teacherClasses: out.teacherClasses };
}

/** Removes exactly the guide batch, and the guide teacher from Grade 7A's instructors. The school and everyone else stay. */
export async function removeGuideSeed(): Promise<{ batch: string; deleted: Record<string, number>; registryRowsDeleted: number; teacherClasses: number }> {
  const { GUIDE_BATCH, GUIDE_CLASSES, GUIDE_SCHOOL_ID, guideUserId } = await import('./guidePlan');
  const r = await CourseInstance.collection.updateMany({ id: { $in: [...GUIDE_CLASSES] }, institutionId: GUIDE_SCHOOL_ID }, { $pull: { instructorIds: guideUserId('teacher') } } as any);
  return { ...(await removeFullSeed(GUIDE_BATCH)), teacherClasses: r.modifiedCount };
}
