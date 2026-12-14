import { logger } from '../utils/logging';
import { AvatarSession } from '../models/AvatarSession';
import { BudgetCounter, BudgetReservation, OrgBudget } from '../models/OrgBudget';
import { Invitation, PasswordReset } from '../models/AccountToken';
import { CommercialPlan, CurrentToolSpend } from '../models/CommercialPlan';
import { EducatorConversation } from '../models/EducatorConversation';
import { checkPriceCatalogDrift } from '../services/priceCatalogDrift';
import { CurriculumChunk, CurriculumFileJob } from '../models/CurriculumChunk';
import { Assessment } from '../models/Assessment';
import { AssessmentAttempt } from '../models/AssessmentAttempt';
import { TutorMessage } from '../models/TutorMessage';
import { TutorSession } from '../models/TutorSession';
import { LearningEvent } from '../models/LearningEvent';
import { LearningEvidence } from '../models/LearningEvidence';
import { LearningObjective } from '../models/LearningObjective';
import { MasteryHistory, StudentObjectiveMastery } from '../models/StudentObjectiveMastery';
import { DiagnosticSession } from '../models/DiagnosticSession';
import { StudentMisconception } from '../models/StudentMisconception';
import { LearningIntervention } from '../models/LearningIntervention';
import { PedagogicalDecision } from '../models/PedagogicalDecision';
import { TimeToUnderstand } from '../models/TimeToUnderstand';
import { ObjectiveRetentionState } from '../models/ObjectiveRetentionState';
import { deriveIdempotencyKey } from '../services/learningEvents';
import { LessonProgress } from '../models/LessonProgress';
import { PriceCatalogRow } from '../models/PriceCatalog';
import { UsageLedger } from '../models/UsageLedger';
import { PRICE_CATALOG, catalogRows } from '../services/priceCatalog';
import { LMS_MIC_MODELS, LMS_MODELS, LMS_P0_MODELS, LMS_PHASE1A_MODELS, LMS_PHASE1B_MODELS, LMS_ONBOARDING_MODELS, LMS_EMAIL_MODELS, LMS_MOODLE_QUIZ_MODELS, LmsAuditLog, LmsEmailLog, LmsConnectionCheck, LmsOnboarding, LmsRegistrationCode, LmsContext, LmsDeepLinkSession, LmsGradeSyncJob, LmsHandoffCode, LmsLaunchToken, LmsMicDaily, LmsOrgSettings, LmsPlatform, LmsResourceLink, LmsSuppressedIdentity, LmsToolKey } from '../integrations/lms/models';
import { ClassEnrollment } from '../models/ClassEnrollment';
import { ReminderLog } from '../models/ReminderLog';
import { SignInEvent } from '../models/SignInEvent';
import { ParentDeviceSession } from '../models/ParentDeviceSession';
import { ParentCapturedCode, ParentEmailCode } from '../models/ParentEmailCode';
import { ParentLinkCode } from '../models/ParentLinkCode';
import { ParentEmailSend } from '../models/ParentEmailSend';
import { ParentInvite } from '../models/ParentInvite';
import { ParentUsageDaily, ParentUsageEvent, USAGE_RETENTION_DAYS } from '../models/ParentUsage';
import { dataLogRetentionDays } from '../config/retention';
import type { Migration } from './runner';

// Inserts events with fixed ids, so re-running adds nothing twice.
async function upsertEvents(events: Record<string, unknown>[]) {
  if (!events.length) return;
  await LearningEvent.bulkWrite(
    events.map((e) => ({
      updateOne: { filter: { id: e.id }, update: { $setOnInsert: { conceptIds: [], ...e } }, upsert: true },
    })),
    { ordered: false },
  );
}

// In order. Never edit or reorder a migration once it has shipped; add a new one.
export const MIGRATIONS: Migration[] = [
  {
    id: '2026-10-24-assessment-attempt-settings',
    description: 'Set attempt limit and answer-reveal defaults on existing assessments',
    up: async () => {
      await Assessment.updateMany({ maxAttempts: { $exists: false } }, { $set: { maxAttempts: 1 } });
      await Assessment.updateMany({ answerReveal: { $exists: false } }, { $set: { answerReveal: 'after-submit' } });
    },
  },
  {
    id: '2026-10-24-one-open-attempt',
    description: 'Mark duplicate open attempts abandoned, then add the one-open-attempt index',
    up: async () => {
      // Keep the newest open attempt of each pair; mark the others abandoned
      // (nothing is deleted). Open attempts hold no answers until submitted.
      const duplicates = await AssessmentAttempt.aggregate<{ ids: string[] }>([
        { $match: { status: 'in-progress' } },
        { $sort: { createdAt: -1 } },
        { $group: { _id: { studentId: '$studentId', assessmentId: '$assessmentId' }, ids: { $push: '$id' }, n: { $sum: 1 } } },
        { $match: { n: { $gt: 1 } } },
      ]);
      const extra = duplicates.flatMap((d) => d.ids.slice(1));
      if (extra.length) {
        await AssessmentAttempt.updateMany({ id: { $in: extra }, status: 'in-progress' }, { $set: { status: 'abandoned' } });
      }
      await AssessmentAttempt.createIndexes();
    },
  },
  {
    id: '2026-10-24-tutor-messages-collection',
    description: 'Copy embedded tutor messages into tutor_messages (embedded copies are kept)',
    up: async () => {
      await TutorMessage.createIndexes();
      const cursor = TutorSession.find({ 'messages.0': { $exists: true } })
        .select('id studentId institutionId messages')
        .lean()
        .cursor();
      for await (const session of cursor) {
        const ops = (session.messages || []).map((m) => ({
          updateOne: {
            filter: { sessionId: session.id, id: m.id },
            update: {
              $setOnInsert: {
                id: m.id,
                sessionId: session.id,
                studentId: session.studentId,
                institutionId: session.institutionId,
                role: m.role,
                text: m.text,
                timestamp: m.timestamp,
                imageUrl: m.imageUrl,
                imagePrompt: m.imagePrompt,
                meta: m.meta,
              },
            },
            upsert: true,
          },
        }));
        if (ops.length) await TutorMessage.bulkWrite(ops, { ordered: false });
        const count = await TutorMessage.countDocuments({ sessionId: session.id });
        await TutorSession.updateOne({ id: session.id }, { $set: { messageCount: count } });
      }
    },
  },
  {
    id: '2026-10-25-backfill-learning-events',
    description: 'Create learning events from past submitted attempts, completed lessons and tutor chats',
    up: async () => {
      await LearningEvent.createIndexes();
      for await (const a of AssessmentAttempt.find({ status: 'submitted' }).lean().cursor()) {
        const at = a.submittedAt || a.startedAt || new Date();
        await upsertEvents([
          ...(a.answers || []).map((g) => ({
            id: `le-bf-${a.id}-${g.questionId}`,
            institutionId: a.institutionId,
            studentId: a.studentId,
            type: 'question_answered',
            source: 'assessment',
            verified: true,
            gradedBy: 'rule',
            subject: a.subject,
            topic: g.topic || a.subject || undefined,
            refs: { assessmentId: a.assessmentId, attemptId: a.id, questionId: g.questionId },
            outcome: { correct: Boolean(g.isCorrect) },
            at,
          })),
          {
            id: `le-bf-${a.id}-submitted`,
            institutionId: a.institutionId,
            studentId: a.studentId,
            type: 'assessment_submitted',
            source: 'assessment',
            verified: true,
            gradedBy: 'rule',
            subject: a.subject,
            refs: { assessmentId: a.assessmentId, attemptId: a.id },
            outcome: { score: a.score },
            ...(typeof a.timeSpentSec === 'number' ? { durationMs: a.timeSpentSec * 1000 } : {}),
            at,
          },
        ]);
      }
      for await (const p of LessonProgress.find({ status: 'completed' }).lean().cursor()) {
        await upsertEvents([
          {
            id: `le-bf-lesson-${p.studentId}-${p.courseId}-${p.lessonId}`,
            institutionId: p.institutionId,
            studentId: p.studentId,
            type: 'lesson_completed',
            source: 'lesson',
            verified: true,
            refs: { courseId: p.courseId, lessonId: p.lessonId },
            at: p.completedAt || new Date(),
          },
        ]);
      }
      for await (const m of TutorMessage.find({}).lean().cursor()) {
        await upsertEvents([
          {
            id: `le-bf-msg-${m.sessionId}-${m.id}`,
            institutionId: m.institutionId,
            studentId: m.studentId,
            type: m.role === 'user' ? 'tutor_question' : 'tutor_reply',
            source: 'tutor_chat',
            verified: m.role === 'user',
            refs: { sessionId: m.sessionId, messageId: m.id },
            at: m.timestamp,
          },
        ]);
      }
    },
  },
  {
    id: '2026-10-25-elie-foundations',
    description: 'Learning objectives and evidence indexes; idempotency keys on existing events (duplicates marked, not deleted)',
    up: async () => {
      await LearningObjective.createIndexes();
      await LearningEvidence.createIndexes();
      await LearningEvent.createIndexes();
      const cursor = LearningEvent.find({ idempotencyKey: { $exists: false }, supersededBy: { $exists: false } })
        .sort({ at: 1, _id: 1 })
        .lean()
        .cursor();
      for await (const e of cursor) {
        const key = deriveIdempotencyKey(e);
        const evidenceEligible = e.verified && (e.type === 'question_answered' || e.type === 'review_answered');
        const processing = { evidence: evidenceEligible ? 'pending' : 'not_applicable', attempts: 0 };
        try {
          await LearningEvent.updateOne(
            { id: e.id },
            {
              $set: {
                ...(key ? { idempotencyKey: key } : {}),
                processing,
                ...(e.recordedAt ? {} : { recordedAt: e.at }),
                ...(Array.isArray(e.objectiveIds) ? {} : { objectiveIds: [] }),
              },
            },
          );
        } catch (error) {
          if ((error as { code?: number }).code !== 11000 || !key) throw error;
          // An earlier event already holds this key: this one is a duplicate.
          const holder = await LearningEvent.findOne({ idempotencyKey: key }).select('id').lean();
          await LearningEvent.updateOne(
            { id: e.id },
            { $set: { supersededBy: holder?.id || 'unknown', processing: { evidence: 'not_applicable', attempts: 0 } } },
          );
        }
      }
    },
  },
  {
    id: '2026-10-25-elie-mastery-indexes',
    description: 'Indexes for mastery state and history',
    up: async () => {
      await StudentObjectiveMastery.createIndexes();
      await MasteryHistory.createIndexes();
    },
  },
  {
    id: '2026-10-25-elie-diagnostics-indexes',
    description: 'Indexes for diagnostic sessions and misconceptions',
    up: async () => {
      await DiagnosticSession.createIndexes();
      await StudentMisconception.createIndexes();
    },
  },
  {
    id: '2026-10-25-elie-pedagogy-indexes',
    description: 'Indexes for interventions, pedagogical decisions and time to understand',
    up: async () => {
      await LearningIntervention.createIndexes();
      await PedagogicalDecision.createIndexes();
      await TimeToUnderstand.createIndexes();
    },
  },
  {
    id: '2026-10-25-elie-retention-indexes',
    description: 'Indexes for objective retention states',
    up: async () => {
      await ObjectiveRetentionState.createIndexes();
    },
  },
  {
    id: '2026-10-25-elie-curriculum-indexes',
    description: 'Indexes for curriculum passages and file processing jobs',
    up: async () => {
      await CurriculumChunk.createIndexes();
      await CurriculumFileJob.createIndexes();
    },
  },
  {
    id: '2026-10-26-phase3-assessment-versions',
    description: 'Phase 3: indexes for assignments and assessment versions; version 1 snapshot of every existing assessment',
    up: async () => {
      const { Assessment, AssessmentVersion } = await import('../models/Assessment');
      const { Assignment } = await import('../models/Assignment');
      const { AssessmentAttempt } = await import('../models/AssessmentAttempt');
      const { questionPoints } = await import('../services/assessmentVersions');
      await AssessmentVersion.createIndexes();
      await Assignment.createIndexes();
      await AssessmentAttempt.createIndexes();
      await Assessment.createIndexes();
      // Existing assessments become version 1 exactly as they are now. Nothing
      // is changed or removed; already-versioned ones are skipped.
      const cursor = Assessment.find({ $or: [{ publishedVersion: { $exists: false } }, { publishedVersion: 0 }], lifecycle: { $ne: 'draft' } }).lean().cursor();
      for await (const a of cursor) {
        await AssessmentVersion.updateOne(
          { assessmentId: a.id, version: 1 },
          {
            $setOnInsert: {
              institutionId: a.institutionId,
              title: a.title,
              subject: a.subject,
              instructions: a.instructions,
              duration: a.duration,
              questions: a.questions,
              totalPoints: (a.questions || []).reduce((n: number, q: any) => n + questionPoints(q), 0),
              publishedBy: 'migration',
              publishedAt: new Date(),
            },
          },
          { upsert: true },
        );
        await Assessment.updateOne({ id: a.id }, { $set: { publishedVersion: 1, lifecycle: a.lifecycle ?? 'published', hasUnpublishedChanges: false } });
      }
    },
  },
  {
    id: '2026-10-28-price-catalog-v1',
    description: 'Create usage_ledger and price_catalog indexes; store price catalogue versions (additive)',
    up: async () => {
      await UsageLedger.createIndexes();
      await PriceCatalogRow.createIndexes();
      // Insert-only: an existing row for a version is never changed.
      for (const v of PRICE_CATALOG) {
        const rows = catalogRows(v.version);
        await PriceCatalogRow.bulkWrite(
          rows.map((r) => ({
            updateOne: { filter: { version: r.version, provider: r.provider, modelName: r.modelName, unit: r.unit }, update: { $setOnInsert: r }, upsert: true },
          })),
          { ordered: false },
        );
      }
      // Stored rows that differ from the code are reported, never overwritten.
      const drift = await checkPriceCatalogDrift();
      if (drift.length) logger.warn('price_catalog_drift', { drift });
    },
  },
  {
    id: '2026-10-29-avatar-session-retention',
    description: 'Avatar sessions: replace the 24 h createdAt TTL with a retentionExpiresAt TTL set after metering',
    up: async () => {
      const collection = AvatarSession.collection;
      const existing = await collection.indexes().catch(() => []);
      // Only the old TTL: key exactly { createdAt: 1 } with expireAfterSeconds.
      for (const index of existing) {
        const keys = Object.keys(index.key);
        if (keys.length === 1 && index.key.createdAt === 1 && index.expireAfterSeconds !== undefined && index.name) {
          await collection.dropIndex(index.name);
        }
      }
      await collection.createIndex({ retentionExpiresAt: 1 }, { expireAfterSeconds: 0 });
    },
  },
  {
    id: '2026-10-29-p0d-budget-indexes',
    description: 'AI budgets: unique org_budgets.institutionId, counter TTL and reservation lookup indexes (additive)',
    up: async () => {
      // Mongoose builds these in the background at start-up without waiting,
      // so the one P0d relies on (one budget per school) is created here and
      // verified. A duplicate row makes this fail loudly instead of leaving
      // the index missing; the budget code also refuses duplicates.
      await OrgBudget.createIndexes();
      await BudgetCounter.createIndexes();
      await BudgetReservation.createIndexes();
      const unique = (await OrgBudget.collection.indexes()).find((i) => i.key.institutionId === 1 && Object.keys(i.key).length === 1);
      if (!unique?.unique) throw new Error('org_budgets.institutionId unique index missing');
    },
  },
  {
    id: '2026-10-29-p1-account-token-indexes',
    description: 'Invitations and password resets: unique token hashes, expiry TTL (additive)',
    up: async () => {
      // Single use is enforced by atomic claims; the unique hash index keeps a
      // token from ever matching two rows. Built here, not left to Mongoose's
      // background build.
      await Invitation.createIndexes();
      await PasswordReset.createIndexes();
      for (const model of [Invitation, PasswordReset]) {
        const idx = (await model.collection.indexes()).find((i) => i.key.tokenHash === 1);
        if (!idx?.unique) throw new Error(`${model.collection.name}.tokenHash unique index missing`);
      }
    },
  },
  {
    id: '2026-10-29-p2-document-indexes',
    description: 'Documents: passage uploadId and document scan-state indexes (additive)',
    up: async () => {
      // Existing passages keep no uploadId; they are never attributed to a document.
      await CurriculumChunk.createIndexes();
      await CurriculumFileJob.createIndexes();
    },
  },
  {
    id: '2026-10-29-p3-educator-chat-indexes',
    description: 'Educator chat conversations: owner index and retention TTL (additive)',
    up: async () => {
      await EducatorConversation.createIndexes();
    },
  },
  {
    id: '2026-10-29-p5-usage-indexes',
    description: 'Commercial plans, current tool spend, and a usage-ledger index for per-request usage (additive; no rows changed)',
    up: async () => {
      await CommercialPlan.createIndexes();
      await CurrentToolSpend.createIndexes();
      await UsageLedger.createIndexes();
    },
  },
  {
    id: '2026-11-16-lms-phase0-indexes',
    description: 'LMS integration: create the 14 LMS collections and their indexes (additive; no existing rows touched)',
    up: async () => {
      // Built here and verified, not left to Mongoose's background build: the
      // outbox and key rotation rely on these unique indexes.
      for (const model of LMS_MODELS) await (model as { createIndexes(): Promise<unknown> }).createIndexes();
      const names = async (m: { collection: { indexes(): Promise<Array<{ name?: string; unique?: boolean; key: Record<string, unknown> }>> } }) =>
        m.collection.indexes();
      if (!(await names(LmsToolKey)).some((i) => i.name === 'one_active_key' && i.unique)) throw new Error('lms_tool_keys one_active_key index missing');
      if (!(await names(LmsGradeSyncJob)).some((i) => i.key.idempotencyKey === 1 && i.unique)) throw new Error('lms_grade_sync_jobs idempotencyKey unique index missing');
      if (!(await names(LmsPlatform)).some((i) => i.key.issuer === 1 && i.key.clientId === 1 && i.unique)) throw new Error('lms_platforms issuer+clientId unique index missing');
    },
  },
  {
    id: '2026-11-17-class-enrollments-step1',
    description: 'Multi-class step 1: create the empty class_enrollments collection and its indexes (additive; no rows written or changed)',
    up: async () => {
      await ClassEnrollment.createIndexes();
      const idx = await ClassEnrollment.collection.indexes();
      if (!idx.some((i) => i.name === 'one_enrollment_per_target' && i.unique)) throw new Error('class_enrollments unique index missing');
    },
  },
  {
    id: '2026-11-17-lms-phase1a-indexes',
    description: 'LMS Phase 1a: launch tokens and per-school seat settings, plus new platform index (additive; no existing rows touched)',
    up: async () => {
      for (const model of LMS_PHASE1A_MODELS) await (model as { createIndexes(): Promise<unknown> }).createIndexes();
      await LmsPlatform.createIndexes();
      if (!(await LmsLaunchToken.collection.indexes()).some((i) => i.key.jtiHash === 1 && i.unique)) throw new Error('lms_launch_tokens jtiHash unique index missing');
      if (!(await LmsOrgSettings.collection.indexes()).some((i) => i.key.institutionId === 1 && i.unique)) throw new Error('lms_org_settings institutionId unique index missing');
    },
  },
  {
    id: '2026-11-17-pdpl-data-log-retention',
    description: 'PDPL P5: sign-in history and the sent-email log expire after DATA_LOG_RETENTION_DAYS (default 30; the email log was 90)',
    up: async () => {
      await setLogRetention([[SignInEvent.collection, 'at'], [ReminderLog.collection, 'createdAt']], dataLogRetentionDays());
    },
  },
  {
    id: '2026-11-18-lms-phase3-indexes',
    description: 'LMS Phase 3 (grades): outbox slot and per-platform indexes, resource link -> assignment index (additive; no existing rows touched)',
    up: async () => {
      await LmsGradeSyncJob.createIndexes();
      await LmsResourceLink.createIndexes();
      const jobs = await LmsGradeSyncJob.collection.indexes();
      if (!jobs.some((i) => i.key.resourceLinkId === 1 && i.key.lmsUserId === 1)) throw new Error('lms_grade_sync_jobs slot index missing');
      if (!(await LmsResourceLink.collection.indexes()).some((i) => i.key.enaraActivityId === 1)) throw new Error('lms_resource_links enaraActivityId index missing');
    },
  },
  {
    id: '2026-11-18-grade-ledger-indexes',
    description: 'Grade ledger: grade_ledger, grade_sync_log (append-only) and grade_lms_slots collections and indexes (additive; no existing rows touched)',
    up: async () => {
      const { GRADE_LEDGER_MODELS } = await import('../models/GradeLedger');
      for (const m of GRADE_LEDGER_MODELS) await (m as unknown as { createIndexes(): Promise<unknown> }).createIndexes();
      const { GradeLmsSlot } = await import('../models/GradeLedger');
      if (!(await GradeLmsSlot.collection.indexes()).some((i) => i.key.resourceLinkId === 1 && i.key.lmsUserId === 1 && i.unique)) throw new Error('grade_lms_slots slot index missing');
    },
  },
  {
    id: '2026-11-19-lms-phase4-indexes',
    description: 'LMS Phase 4 (roster sync): lms_contexts (status, lastRosterSyncAt) for the nightly sync (additive; no existing rows touched)',
    up: async () => {
      await LmsContext.createIndexes();
      if (!(await LmsContext.collection.indexes()).some((i) => i.key.status === 1 && i.key.lastRosterSyncAt === 1)) throw new Error('lms_contexts roster sync index missing');
    },
  },
  {
    id: '2026-11-20-lms-phase2-deep-linking',
    description: 'LMS Phase 2 (activity picker): lms_deep_link_sessions indexes (new collection; nothing existing touched)',
    up: async () => {
      await LmsDeepLinkSession.createIndexes();
    },
  },
  {
    id: '2026-11-21-lms-p0-suppressed-identities',
    description: 'LMS Priority 0 (PDPL suppression list): lms_suppressed_identities indexes (new collection; nothing existing touched)',
    up: async () => {
      for (const model of LMS_P0_MODELS) await (model as { createIndexes(): Promise<unknown> }).createIndexes();
      if (!(await LmsSuppressedIdentity.collection.indexes()).some((i) => i.key.platformId === 1 && i.key.identityHash === 1 && i.unique)) {
        throw new Error('lms_suppressed_identities platformId+identityHash unique index missing');
      }
    },
  },
  {
    id: '2026-11-22-lms-mic-handoff',
    description: 'LMS mic / new tab: lms_handoff_codes (one-time "Open in new tab" codes) and lms_mic_daily (daily mic counters) indexes (new collections; nothing existing touched)',
    up: async () => {
      for (const model of LMS_MIC_MODELS) await (model as { createIndexes(): Promise<unknown> }).createIndexes();
      if (!(await LmsHandoffCode.collection.indexes()).some((i) => i.key.codeHash === 1 && i.unique)) throw new Error('lms_handoff_codes codeHash unique index missing');
      if (!(await LmsMicDaily.collection.indexes()).some((i) => i.name === 'one_counter' && i.unique)) throw new Error('lms_mic_daily one_counter unique index missing');
    },
  },
  {
    id: '2026-11-23-lms-phase1b-registration',
    description: 'LMS Phase 1b (one-URL Dynamic Registration): lms_registration_codes indexes (new collection; nothing existing touched)',
    up: async () => {
      for (const model of LMS_PHASE1B_MODELS) await (model as { createIndexes(): Promise<unknown> }).createIndexes();
      if (!(await LmsRegistrationCode.collection.indexes()).some((i) => i.key.codeHash === 1 && i.unique)) throw new Error('lms_registration_codes codeHash unique index missing');
    },
  },
  {
    id: '2026-11-24-lms-onboarding',
    description: 'LMS step 2 (self-serve onboarding): lms_onboardings and lms_connection_checks indexes (new collections; nothing existing touched)',
    up: async () => {
      for (const model of LMS_ONBOARDING_MODELS) await (model as { createIndexes(): Promise<unknown> }).createIndexes();
      if (!(await LmsOnboarding.collection.indexes()).some((i) => i.key.institutionId === 1 && i.unique)) throw new Error('lms_onboardings institutionId unique index missing');
      if (!(await LmsConnectionCheck.collection.indexes()).some((i) => i.key.platformId === 1 && i.unique)) throw new Error('lms_connection_checks platformId unique index missing');
    },
  },
  {
    id: '2026-11-25-lms-emails',
    description: 'LMS emails: lms_email_log, lms_email_claims and lms_email_optins indexes (new collections) and an { event: 1, createdAt: 1 } index on lms_audit_log (added, nothing removed)',
    up: async () => {
      for (const model of LMS_EMAIL_MODELS) await (model as { createIndexes(): Promise<unknown> }).createIndexes();
      await LmsAuditLog.collection.createIndex({ event: 1, createdAt: 1 });
      if (!(await LmsEmailLog.collection.indexes()).some((i) => i.key.key === 1 && i.unique)) throw new Error('lms_email_log key unique index missing');
    },
  },
  {
    id: '2026-11-26-parents-p1',
    description: 'Parents P1: parent_usage_events and parent_usage_daily (13-month TTL on at), parent_device_sessions (unique token hash, TTL on expiresAt); new collections, nothing removed',
    up: async () => {
      for (const model of [ParentUsageEvent, ParentUsageDaily, ParentDeviceSession]) await (model as { createIndexes(): Promise<unknown> }).createIndexes();
      const ttl = (await ParentUsageEvent.collection.indexes()).find((i) => i.key.at === 1 && i.expireAfterSeconds !== undefined);
      if (ttl?.expireAfterSeconds !== USAGE_RETENTION_DAYS * 86400) throw new Error('parent_usage_events 13-month TTL index missing');
    },
  },
  {
    id: '2026-11-27-parents-p2',
    description: 'Parents P2: parent_email_codes (TTL), parent_captured_codes (E2E capture only, 15-minute TTL), and a classId index on parent_link_codes (added, nothing removed)',
    up: async () => {
      for (const model of [ParentEmailCode, ParentCapturedCode]) await (model as { createIndexes(): Promise<unknown> }).createIndexes();
      await ParentLinkCode.collection.createIndex({ classId: 1 });
    },
  },
  {
    id: '2026-11-28-parents-p4',
    description: 'Parents P4: parent_email_sends (unique key, 13-month TTL); new collection, nothing removed',
    up: async () => {
      await (ParentEmailSend as { createIndexes(): Promise<unknown> }).createIndexes();
    },
  },
  {
    id: '2026-11-29-parents-p5',
    description: 'Parents P5: parent_invites (13-month TTL; the address hidden, with a hash); new collection, nothing removed',
    up: async () => {
      await (ParentInvite as { createIndexes(): Promise<unknown> }).createIndexes();
    },
  },
  {
    id: '2026-11-30-lms-moodle-quiz',
    description: "Errors to work on from Moodle's own quizzes: lms_moodle_quiz_settings, lms_moodle_quiz_maps and lms_moodle_quiz_seen indexes (new collections; nothing existing touched)",
    up: async () => {
      for (const model of LMS_MOODLE_QUIZ_MODELS) await (model as { createIndexes(): Promise<unknown> }).createIndexes();
    },
  },
  {
    id: '2026-12-01-assessment-engine-p1a',
    description: 'Assessment engine P1a: bank_items, bank_rubrics and review_decisions indexes (new collections), and the curriculum seed objectives (shared space ENARA-SHARED; CEFR from the outcome bank, other files only when verified). Nothing existing removed.',
    up: async () => {
      const { BankItem } = await import('../models/BankItem');
      const { BankRubric } = await import('../models/BankRubric');
      const { ReviewDecision } = await import('../models/ReviewDecision');
      for (const model of [BankItem, BankRubric, ReviewDecision]) await (model as { createIndexes(): Promise<unknown> }).createIndexes();
      const { applySeeds } = await import('../assessment/curricula');
      const r = await applySeeds();
      logger.info('assessment_seeds_applied', r);
    },
  },
  {
    id: '2026-12-02-school-app-a',
    description: 'Parents school app, step (a): indexes of school_timetable, school_attendance, school_announcements, school_imports and parent_notifications (new collections). Nothing existing changed.',
    up: async () => {
      const m = await import('../schoolApp/models');
      for (const model of [m.SchoolTimetableEntry, m.SchoolDailyAttendance, m.SchoolAnnouncement, m.SchoolImport, m.ParentNotification]) await (model as { createIndexes(): Promise<unknown> }).createIndexes();
    },
  },  {
    id: '2026-12-03-school-app-b',
    description: 'Parents school app, step (b): indexes of school_instalments (new collection). Nothing existing changed.',
    up: async () => {
      const m = await import('../schoolApp/models');
      await m.SchoolInstalment.createIndexes();
    },
  },  {
    id: '2026-12-04-school-app-c',
    description: 'Parents school app, step (c): indexes of school_bus_routes, school_bus_assignments and school_bus_notices (new collections). Nothing existing changed.',
    up: async () => {
      const m = await import('../schoolApp/models');
      for (const model of [m.SchoolBusRoute, m.SchoolBusAssignment, m.SchoolBusNotice]) await (model as { createIndexes(): Promise<unknown> }).createIndexes();
    },
  },  {
    id: '2026-12-05-school-app-d',
    description: 'Parents school app, step (d): indexes of school_requests, school_consent_forms and school_consents (new collections). Nothing existing changed.',
    up: async () => {
      const m = await import('../schoolApp/models');
      for (const model of [m.SchoolRequest, m.SchoolConsentForm, m.SchoolConsent]) await (model as { createIndexes(): Promise<unknown> }).createIndexes();
    },
  },  {
    id: '2026-12-06-school-app-e',
    description: "Parents school app, step (e): indexes of school_chat_logs (new collection), including the 90-day expiry of the assistant's logs. Nothing existing changed.",
    up: async () => {
      const m = await import('../schoolApp/models');
      await m.SchoolChatLog.createIndexes();
    },
  },  {
    id: '2026-12-07-school-app-retention',
    description: "Parents school app: the assistant's logs are kept by the 'chat' retention setting (daily job), so the fixed 90-day expiry index on school_chat_logs is replaced by a plain index. Nothing else changed.",
    up: async () => {
      const m = await import('../schoolApp/models');
      const coll = m.SchoolChatLog.collection;
      const idx = await coll.indexes().catch(() => [] as { name?: string; expireAfterSeconds?: number }[]);
      for (const i of idx) if (i.expireAfterSeconds !== undefined && i.name) await coll.dropIndex(i.name);
      await m.SchoolChatLog.createIndexes();
    },
  },  {
    id: '2026-12-08-school-app-moodle',
    description: 'Parents school app, Moodle connector: indexes of school_moodle_sync (new collection) and the unique external id of connector announcements (school_announcements). Nothing existing changed.',
    up: async () => {
      const m = await import('../schoolApp/models');
      await m.SchoolMoodleSync.createIndexes();
      await m.SchoolAnnouncement.createIndexes();
    },
  },
  {
    id: '2026-12-09-school-app-column-mappings',
    description: 'Parents school app, imports: unique index of school_column_mappings (new collection: saved column names per school and section). Nothing existing changed.',
    up: async () => {
      const m = await import('../schoolApp/models');
      await m.SchoolColumnMapping.createIndexes();
    },
  },
  {
    id: '2026-12-10-speed-upload-lookup-indexes',
    description: 'Speed (lms-speed-5): indexes for the file lookups behind course, dashboard and lesson reads: curriculum_file_jobs.fileUrl, students.photoUrl and students.pendingPhotoUrl (sparse), curricula.chapters.uploads; and the expiry index of next_steps_notes (new collection, the shared home-page note). Indexes only; no document is changed.',
    up: async () => {
      const { Student } = await import('../models/Student');
      const { Curriculum } = await import('../models/Curriculum');
      await CurriculumFileJob.createIndexes();
      await Student.createIndexes();
      await Curriculum.createIndexes();
      const { NextStepsNote } = await import('../models/NextStepsNote');
      await NextStepsNote.createIndexes();
    },
  },
  {
    id: '2026-12-11-kt-phase1-schema',
    description: 'Knowledge tracing Phase 1 (docs/specs/knowledge-tracing-phase1-plan.md §1): indexes of kt_ledger (append-only), kt_mastery_state, kt_subjects and item_formats (new collections); item formats and subjects seeded when missing; learning_objectives.prerequisites (strength 1) filled from prerequisiteObjectiveIds where missing. Additive; nothing existing is changed or removed.',
    up: async () => {
      const { ktPhase1Schema } = await import('./ktPhase1');
      await ktPhase1Schema({ dryRun: false });
    },
  },
  {
    id: '2026-12-12-kt-sa-moe-framework',
    description: 'Saudi pack PR 11: the Saudi curriculum framework SA-MOE added to the knowledge-tracing subjects ar-l1, math and sci-physics (kt_subjects.frameworks, $addToSet). Additive; nothing is removed.',
    up: async () => {
      const { KtSubject } = await import('../models/KtSubject');
      await KtSubject.collection.updateMany({ id: { $in: ['ar-l1', 'math', 'sci-physics'] } }, { $addToSet: { frameworks: 'SA-MOE' } });
    },
  },
  {
    id: '2026-12-14-exam-integrity-stores',
    description: 'Anti-cheating track A, step 1 (docs/lms/ANTI_CHEAT.md): indexes of exam_integrity_events (new collection, 180-day expiry of raw events) and exam_integrity_flags (new collection). Nothing existing changed.',
    up: async () => {
      const m = await import('../examIntegrity/models');
      await m.ExamIntegrityEvent.createIndexes();
      await m.ExamIntegrityFlag.createIndexes();
    },
  },
];

type TtlCollection = { collectionName: string; indexes(): Promise<{ key: Record<string, unknown>; expireAfterSeconds?: number }[]>; createIndex(key: Record<string, 1>, opts: { expireAfterSeconds: number }): Promise<unknown> };

// Moves each collection's single-field TTL index to `days` (collMod keeps the
// index and its name; nothing is rebuilt), or creates it if missing. Idempotent.
export async function setLogRetention(targets: [TtlCollection, string][], days: number) {
  const seconds = days * 86400;
  const db = (await import('mongoose')).default.connection.db!;
  for (const [collection, field] of targets) {
    const ttl = (await collection.indexes().catch(() => [])).find((i) => Object.keys(i.key).length === 1 && i.key[field] === 1 && i.expireAfterSeconds !== undefined);
    if (!ttl) await collection.createIndex({ [field]: 1 }, { expireAfterSeconds: seconds });
    else if (ttl.expireAfterSeconds !== seconds) await db.command({ collMod: collection.collectionName, index: { keyPattern: { [field]: 1 }, expireAfterSeconds: seconds } });
  }
}
