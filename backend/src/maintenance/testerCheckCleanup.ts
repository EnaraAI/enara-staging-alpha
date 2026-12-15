import type { NextFunction, Request, Response } from 'express';
import mongoose, { type ClientSession } from 'mongoose';
import { getConfig } from '../config/env';
import { Assessment } from '../models/Assessment';
import { AssessmentAttempt } from '../models/AssessmentAttempt';
import { Assignment } from '../models/Assignment';
import { ErrorToWorkOn, ErrorToWorkOnSync } from '../models/ErrorToWorkOn';
import { GradingProposal } from '../models/GradingProposal';
import { HybridShadowResult } from '../models/HybridShadowResult';
import { LearningEvent } from '../models/LearningEvent';
import { LearningEvidence } from '../models/LearningEvidence';
import { LearningIntervention } from '../models/LearningIntervention';
import { NextStepsNote } from '../models/NextStepsNote';
import { ReviewItem } from '../models/ReviewItem';
import { StudyPlan } from '../models/StudyPlan';
import { ExamIntegrityEvent, ExamIntegrityFlag } from '../examIntegrity/models';
import { recomputeMastery } from '../services/evidenceProcessor';
import { syncLearner } from '../services/kt/ktService';
import { forgetLearnerSnapshot } from '../services/learnerSnapshot';
import { logger } from '../utils/logging';
import { TEST_CLUSTER_HOST_PREFIX, mongoHost } from './guards';
import { stagingSeedAllowed } from './stagingSeed';

// Clean-up of the data the anti-cheating live checks (deploy/lms-test/anticheat/check.mjs) left on the trial learner tester01@
// (STU-SA-T01, trial class 7T) on lms-test.enara.app, so her screens look normal again for demos. Behind the maintenance auth
// (served by routes.ts on the old test cluster and by stagingSeed.ts on the KSA lms-test server, each behind its own guard), and in
// here too: lms-test's database only (the test cluster, or the isolated staging server that stagingSeedAllowed() accepts), this one
// learner only, and only the assessments named by id in the
// request, each of which must be a check assessment of her school (its title is the cross-check, never the selector).
// Dry run by default: counts per collection and the ids it would change; nothing is written. apply: one transaction. rebuild (a
// separate call, so each stays well inside the server's time limit): her mastery and knowledge tracing from what is left.
//   Deleted: her attempts on those assessments, their grading proposals and shadow results, the learning events about them (and
//   about review questions that came from them), those review questions, the exam-integrity flags and page events of those
//   attempts, the error-to-work-on sources from them (an error with no source left is deleted), study-plan items about them,
//   learning interventions on their assignments, and her cached next-steps notes.
//   Kept: evidence is invalidated with the reason, never deleted (LearningEvidence's rule), so knowledge tracing records an
//   invalidation and replays; the grade ledger and the KT ledger are append-only and stay as they are; the assessments,
//   assignments and objectives themselves stay archived (teacher side).

export const CLEANUP_STUDENT = 'STU-SA-T01';
export const CLEANUP_SCHOOL = 'SA-RIYADH-DEMO';
/** The live checks' titles, old and new: the cross-check that every id given is a check assessment. */
export const CHECK_TITLE = /^(Integrity check|Integrity rules check|Practice check)\b/;
const REASON = 'cleanup of live-check test data (anticheat checks, trial class)';

export class CleanupRefused extends Error {}

function guard(): void {
  const uri = getConfig().mongoUri;
  if ((mongoHost(uri) ?? '').startsWith(TEST_CLUSTER_HOST_PREFIX)) return;
  if (stagingSeedAllowed(process.env, uri)) return;
  throw new CleanupRefused('lms-test database only');
}

/** Her attempts, with each assessment's title and whether it looks like a check (to choose the ids from; nothing changes). */
export async function cleanupCandidates() {
  guard();
  const attempts = await AssessmentAttempt.find({ studentId: CLEANUP_STUDENT }).select('id assessmentId assignmentId assessmentTitle status submittedAt').sort({ submittedAt: 1 }).lean();
  const byAssessment = new Map<string, { assessmentId: string; title: string; check: boolean; attempts: number; assignmentIds: string[]; first?: Date }>();
  for (const a of attempts) {
    const row = byAssessment.get(a.assessmentId) ?? { assessmentId: a.assessmentId, title: a.assessmentTitle, check: CHECK_TITLE.test(a.assessmentTitle ?? ''), attempts: 0, assignmentIds: [], first: a.submittedAt };
    row.attempts += 1;
    if (a.assignmentId && !row.assignmentIds.includes(a.assignmentId)) row.assignmentIds.push(a.assignmentId);
    byAssessment.set(a.assessmentId, row);
  }
  return { studentId: CLEANUP_STUDENT, attempts: attempts.length, assessments: [...byAssessment.values()] };
}

export interface CleanupPlan {
  studentId: string;
  assessmentIds: string[];
  transactions: boolean;
  counts: Record<string, number>;
  ids: Record<string, string[]>;
  objectiveIds: string[];
}

async function transactionsSupported(): Promise<boolean> {
  const hello = await mongoose.connection.db!.admin().command({ hello: 1 }).catch(() => null);
  return !!hello && (typeof hello.setName === 'string' || hello.msg === 'isdbgrid');
}

/** What the clean-up would change (nothing is written). Refuses unless every id is one of her school's check assessments. */
export async function planCleanup(assessmentIds: unknown): Promise<CleanupPlan> {
  guard();
  if (!Array.isArray(assessmentIds) || !assessmentIds.length || assessmentIds.length > 200 || !assessmentIds.every((x) => typeof x === 'string' && /^[\w-]{1,80}$/.test(x))) {
    throw new CleanupRefused('assessmentIds: 1 to 200 ids');
  }
  const ids = [...new Set(assessmentIds as string[])];
  const tests = await Assessment.find({ id: { $in: ids } }).select('id title institutionId questions.objectiveIds').lean();
  const bad = ids.filter((id) => { const t = tests.find((x) => x.id === id); return !t || t.institutionId !== CLEANUP_SCHOOL || !CHECK_TITLE.test(t.title ?? ''); });
  if (bad.length) throw new CleanupRefused(`not a check assessment of the trial school: ${bad.join(', ')}`);
  const sid = CLEANUP_STUDENT;

  const attempts = await AssessmentAttempt.find({ studentId: sid, assessmentId: { $in: ids } }).select('id assignmentId').lean();
  const attemptIds = attempts.map((a) => a.id);
  const assignmentIds = [...new Set([
    ...attempts.map((a) => a.assignmentId).filter((x): x is string => !!x),
    ...(await Assignment.find({ assessmentId: { $in: ids }, institutionId: CLEANUP_SCHOOL }).select('id').lean()).map((a) => a.id),
  ])];
  const flags = await ExamIntegrityFlag.find({ studentId: sid, attemptId: { $in: attemptIds } }).select('id').lean();
  const flagIds = flags.map((f) => f.id);
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');
  const reviewKeys = [...ids.map((id) => `^${esc(id)}:`), ...flagIds.map((id) => `^integrity-confirm:${esc(id)}:`)];
  const reviews = reviewKeys.length ? await ReviewItem.find({ studentId: sid, sourceKey: { $regex: reviewKeys.join('|') } }).select('id').lean() : [];
  const reviewIds = reviews.map((r) => r.id);
  const events = await LearningEvent.find({ studentId: sid, $or: [
    { 'refs.attemptId': { $in: attemptIds } }, { 'refs.assessmentId': { $in: ids } }, { 'refs.assignmentId': { $in: assignmentIds } }, { 'refs.reviewItemId': { $in: reviewIds } },
  ] }).select('id').lean();
  const eventIds = events.map((e) => e.id);
  const evidence = eventIds.length ? await LearningEvidence.find({ studentId: sid, sourceEventId: { $in: eventIds }, invalidatedAt: { $exists: false } }).select('id objectiveId').lean() : [];
  const errors = await ErrorToWorkOn.find({ studentId: sid, 'sources.attemptId': { $in: attemptIds } }).select('id sources.attemptId').lean();
  const errorsGone = errors.filter((e) => (e.sources ?? []).every((s) => attemptIds.includes(s.attemptId)));
  const plans = await StudyPlan.find({ studentId: sid }).select('items.key items.attemptId items.assignmentId items.evidenceIds').lean();
  const evidenceIds = new Set(evidence.map((e) => e.id));
  const planItems = plans.flatMap((p) => (p.items ?? []).filter((i) => (i.attemptId && attemptIds.includes(i.attemptId)) || (i.assignmentId && assignmentIds.includes(i.assignmentId))
    || ((i.evidenceIds ?? []).length > 0 && (i.evidenceIds ?? []).every((e) => evidenceIds.has(e)))).map((i) => i.key));
  const interventions = await LearningIntervention.find({ studentId: sid, assignmentId: { $in: assignmentIds } }).select('id').lean();
  const proposals = await GradingProposal.find({ attemptId: { $in: attemptIds } }).select('id').lean();
  const shadows = await HybridShadowResult.countDocuments({ attemptId: { $in: attemptIds } });
  const pageEvents = await ExamIntegrityEvent.countDocuments({ studentId: sid, attemptId: { $in: attemptIds } });
  const notes = await NextStepsNote.find({ _id: { $regex: `^${sid}:` } }).select('_id').lean();
  const objectiveIds = [...new Set(evidence.map((e) => e.objectiveId))];

  return {
    studentId: sid,
    assessmentIds: ids,
    transactions: await transactionsSupported(),
    counts: {
      assessment_attempts: attemptIds.length, grading_proposals: proposals.length, hybrid_shadow_results: shadows, learning_events: eventIds.length,
      learning_evidence_invalidated: evidence.length, review_items: reviewIds.length, exam_integrity_flags: flagIds.length, exam_integrity_events: pageEvents,
      errors_to_work_on_deleted: errorsGone.length, errors_to_work_on_sources_trimmed: errors.length - errorsGone.length, study_plan_items: planItems.length,
      learning_interventions: interventions.length, next_steps_notes: notes.length, objectives_rebuilt: objectiveIds.length,
    },
    ids: {
      attempts: attemptIds, assignments: assignmentIds, flags: flagIds, reviewItems: reviewIds, events: eventIds, evidence: [...evidenceIds],
      errorsDeleted: errorsGone.map((e) => e.id), studyPlanItems: planItems, interventions: interventions.map((i) => i.id), proposals: proposals.map((p) => p.id),
    },
    objectiveIds,
  };
}

/** Applies the plan in one transaction (then call rebuildAfterCleanup). Refuses without transactions. */
export async function applyCleanup(assessmentIds: unknown): Promise<{ plan: CleanupPlan }> {
  const plan = await planCleanup(assessmentIds);
  if (!plan.transactions) throw new CleanupRefused('the database does not support transactions; nothing was changed');
  const sid = CLEANUP_STUDENT;
  const { attempts, assignments, flags, reviewItems, events, evidence, errorsDeleted, interventions, proposals } = plan.ids;
  const now = new Date();
  const session: ClientSession = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const o = { session };
      await AssessmentAttempt.deleteMany({ studentId: sid, id: { $in: attempts } }, o);
      await GradingProposal.deleteMany({ id: { $in: proposals } }, o);
      await HybridShadowResult.deleteMany({ attemptId: { $in: attempts } }, o);
      await LearningEvent.deleteMany({ studentId: sid, id: { $in: events } }, o);
      await LearningEvidence.updateMany({ studentId: sid, id: { $in: evidence }, invalidatedAt: { $exists: false } },
        { $set: { invalidatedAt: now, invalidatedBy: 'maintenance', invalidationReason: REASON }, $push: { history: { at: now, by: 'maintenance', action: 'invalidated', note: REASON } } }, o);
      await ReviewItem.deleteMany({ studentId: sid, id: { $in: reviewItems } }, o);
      await ExamIntegrityFlag.deleteMany({ studentId: sid, id: { $in: flags } }, o);
      await ExamIntegrityEvent.deleteMany({ studentId: sid, attemptId: { $in: attempts } }, o);
      await ErrorToWorkOn.deleteMany({ studentId: sid, id: { $in: errorsDeleted } }, o);
      await ErrorToWorkOn.updateMany({ studentId: sid, 'sources.attemptId': { $in: attempts } }, { $pull: { sources: { attemptId: { $in: attempts } } } }, o);
      await ErrorToWorkOnSync.updateMany({ studentId: sid }, { $pull: { attemptIds: { $in: attempts } } }, o);
      await StudyPlan.updateMany({ studentId: sid }, { $pull: { items: { key: { $in: plan.ids.studyPlanItems } } } }, o);
      await LearningIntervention.deleteMany({ studentId: sid, id: { $in: interventions } }, o);
      await NextStepsNote.deleteMany({ _id: { $regex: `^${sid}:` } }, o);
      void assignments;
    });
  } finally {
    await session.endSession();
  }
  forgetLearnerSnapshot(sid);
  return { plan };
}

/** Her mastery on every objective whose evidence this clean-up invalidated, then her knowledge tracing (which records each
 *  invalidation once and replays). Idempotent: run again, it recomputes the same and KT has no new invalidations. */
export async function rebuildAfterCleanup(): Promise<{ mastery: number; kt: unknown }> {
  guard();
  const sid = CLEANUP_STUDENT;
  const objectiveIds = (await LearningEvidence.distinct('objectiveId', { studentId: sid, invalidationReason: REASON })) as string[];
  for (const objectiveId of objectiveIds) await recomputeMastery(sid, objectiveId, 'maintenance:check-cleanup', CLEANUP_SCHOOL);
  const kt = await syncLearner(sid, { institutionId: CLEANUP_SCHOOL, force: true });
  forgetLearnerSnapshot(sid);
  return { mastery: objectiveIds.length, kt };
}

/** POST /api/maintenance/tester-check-cleanup (both maintenance routers, after their guard and token check). Body:
 *   { action: 'candidates' }                   her attempts by assessment, with titles (nothing changes)
 *   { action: 'plan', assessmentIds: [...] }   dry run: counts and ids per collection (nothing changes)
 *   { action: 'apply', assessmentIds: [...] }  one transaction
 *   { action: 'rebuild' }                      then her mastery and knowledge tracing from what is left (idempotent)
 * Run only by .github/workflows/lms-test-anticheat-a-check.yml (its clean-up modes). */
export async function testerCheckCleanupRoute(req: Request, res: Response, next: NextFunction): Promise<void> {
  const b = (req.body ?? {}) as { action?: unknown; assessmentIds?: unknown };
  res.set('Cache-Control', 'no-store');
  try {
    if (b.action === 'candidates') { res.json(await cleanupCandidates()); return; }
    if (b.action === 'plan') { res.json(await planCleanup(b.assessmentIds)); return; }
    if (b.action === 'apply') {
      const out = await applyCleanup(b.assessmentIds);
      logger.info('maintenance_tester_check_cleanup', { studentId: out.plan.studentId, counts: out.plan.counts });
      res.json(out);
      return;
    }
    if (b.action === 'rebuild') {
      const out = await rebuildAfterCleanup();
      logger.info('maintenance_tester_check_rebuild', { mastery: out.mastery });
      res.json(out);
      return;
    }
    res.status(400).json({ error: 'action: candidates, plan, apply or rebuild' });
  } catch (e) {
    if (e instanceof CleanupRefused) { res.status(409).json({ error: e.message }); return; }
    next(e);
  }
}
