// Knowledge tracing backfill (plan §2 "Wiring", §7 PR 3): replays the existing LearningEvidence into kt_ledger and kt_mastery_state
// under kt-v1, a page of learners at a time. dryRun counts first and writes nothing. The report includes the share of assessment
// items with objective tags per subject (owner change 5: untagged items produce no evidence) and the ledger size.
import { Assessment } from '../../models/Assessment';
import { LearningEvidence } from '../../models/LearningEvidence';
import { LearningObjective } from '../../models/LearningObjective';
import { KtLedgerRow, KtMasteryState, LIVE_RUN } from '../../models/KtLedger';
import { ktMode, syncLearner } from './ktService';
import { KT_PARAM_VERSION } from './params';

export interface TaggingCoverage { subject: string; items: number; tagged: number; share: number }

/** Share of assessment items (questions) that carry at least one objective id, per assessment subject. */
export async function taggingCoverage(institutionId?: string): Promise<{ bySubject: TaggingCoverage[]; overall: TaggingCoverage }> {
  const match: Record<string, unknown> = { origin: { $ne: 'demo_seed' } };
  if (institutionId) match.institutionId = institutionId;
  const rows = await Assessment.aggregate<{ _id: string | null; items: number; tagged: number }>([
    { $match: match },
    { $unwind: '$questions' },
    { $group: { _id: { $ifNull: ['$subject', '(no subject)'] }, items: { $sum: 1 }, tagged: { $sum: { $cond: [{ $gt: [{ $size: { $ifNull: ['$questions.objectiveIds', []] } }, 0] }, 1, 0] } } } },
    { $sort: { items: -1 } },
  ]);
  const share = (t: number, n: number) => (n ? Math.round((t / n) * 1000) / 1000 : 0);
  const bySubject = rows.map((r) => ({ subject: String(r._id ?? '(no subject)').slice(0, 60), items: r.items, tagged: r.tagged, share: share(r.tagged, r.items) }));
  const items = bySubject.reduce((a, r) => a + r.items, 0);
  const tagged = bySubject.reduce((a, r) => a + r.tagged, 0);
  return { bySubject, overall: { subject: 'all', items, tagged, share: share(tagged, items) } };
}

export interface BackfillReport {
  dryRun: boolean;
  paramVersion: string;
  learners: number;
  evidenceValid: number;
  evidenceInLedger: number;
  evidenceToApply: number;
  objectivesWithoutSubject: number;
  applied: number;
  late: number;
  invalidated: number;
  skipped: number;
  /** Learner id to pass as `after` for the next page, or null when done. */
  nextAfter: string | null;
  coverage?: Awaited<ReturnType<typeof taggingCoverage>>;
  size?: { ledgerRows: number; stateRows: number; ledgerByKind: Record<string, number> };
}

export async function ktBackfill(opts: { dryRun: boolean; institutionId?: string; after?: string; limit?: number; report?: boolean }): Promise<BackfillReport> {
  const limit = Math.min(Math.max(1, opts.limit ?? 200), 2000);
  const match: Record<string, unknown> = { invalidatedAt: { $exists: false }, result: { $ne: 'inconclusive' }, origin: { $ne: 'demo_seed' } };
  if (opts.institutionId) match.institutionId = opts.institutionId;
  if (opts.after) match.studentId = { $gt: opts.after };
  const page = await LearningEvidence.aggregate<{ _id: string; n: number; institutionId?: string }>([
    { $match: match },
    { $group: { _id: '$studentId', n: { $sum: 1 }, institutionId: { $first: '$institutionId' } } },
    { $sort: { _id: 1 } },
    { $limit: limit },
  ]);
  const learners = page.map((p) => p._id);
  const evidenceValid = page.reduce((a, p) => a + p.n, 0);
  const inLedger = new Set(learners.length ? await KtLedgerRow.distinct('source_evidence_id', { learner_id: { $in: learners }, kind: 'evidence', replay_run_id: LIVE_RUN, param_version: KT_PARAM_VERSION }) : []);
  const validIds = learners.length ? await LearningEvidence.distinct('id', { ...match, studentId: { $in: learners } }) : [];
  const evidenceInLedger = validIds.filter((id) => inLedger.has(id)).length;
  const report: BackfillReport = {
    dryRun: opts.dryRun, paramVersion: KT_PARAM_VERSION, learners: learners.length, evidenceValid, evidenceInLedger,
    evidenceToApply: evidenceValid - evidenceInLedger,
    objectivesWithoutSubject: await LearningObjective.countDocuments({ ...(opts.institutionId ? { institutionId: opts.institutionId } : {}), status: { $ne: 'archived' }, $and: [{ $or: [{ subjectId: { $exists: false } }, { subjectId: null }, { subjectId: '' }] }, { $or: [{ subjectKey: { $exists: false } }, { subjectKey: null }, { subjectKey: '' }] }] }),
    applied: 0, late: 0, invalidated: 0, skipped: 0,
    nextAfter: page.length === limit ? learners[learners.length - 1] : null,
  };
  if (!opts.dryRun) {
    for (const p of page) {
      if (ktMode(p.institutionId) === 'off') continue;
      const r = await syncLearner(p._id, { institutionId: p.institutionId, force: true });
      if (!r) continue;
      report.applied += r.applied; report.late += r.late; report.invalidated += r.invalidated; report.skipped += r.skipped;
    }
  }
  if (opts.report) {
    report.coverage = await taggingCoverage(opts.institutionId);
    const kinds = await KtLedgerRow.aggregate<{ _id: string; n: number }>([{ $group: { _id: '$kind', n: { $sum: 1 } } }]);
    report.size = { ledgerRows: await KtLedgerRow.estimatedDocumentCount(), stateRows: await KtMasteryState.estimatedDocumentCount(), ledgerByKind: Object.fromEntries(kinds.map((k) => [k._id, k.n])) };
  }
  return report;
}
