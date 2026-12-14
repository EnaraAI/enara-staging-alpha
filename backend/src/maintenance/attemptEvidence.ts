// Evidence from released results for one school (SA demo, 14 Dec 2026). A seeded school's released attempts went straight to the
// grade ledger, so no question_answered events were recorded and the learners' progress, study plan and knowledge tracing had
// nothing to read. This records, for each released attempt of the school, one question_answered event per answer to a question
// that carries objectives, with the same idempotency key the live submit path uses (attempt:<id>:q:<questionId>), so an event is
// never stored twice. Then the normal evidence job (mastery-v1) runs for that school, and the KT sync for its learners.
// One school per call, rule-graded answers only, no AI, $0. Re-running changes nothing. dryRun (the default) counts only.
import { Assessment } from '../models/Assessment';
import { AssessmentAttempt } from '../models/AssessmentAttempt';
import { LearningEvent } from '../models/LearningEvent';
import { LearningEvidence } from '../models/LearningEvidence';
import { StudentObjectiveMastery } from '../models/StudentObjectiveMastery';
import { recordLearningEvents, type NewLearningEvent } from '../services/learningEvents';

export interface AttemptEvidenceReport {
  dryRun: boolean;
  institutionId: string;
  attempts: number;
  answersWithObjectives: number;
  eventsExisting: number;
  eventsToAdd: number;
  eventsAdded: number;
  evidence: { processed: number; failed: number; masteryUpdated: number };
  kt: { applied: number; learners: number } | null;
  /** Events still waiting for the evidence job (call again until 0). */
  pending: number;
  masteryRepaired: number;
  after: { evidenceRows: number; masteryRows: number; masteryByStatus: Record<string, number> };
}

/** The question_answered events a released attempt gives (answers to questions that carry objectives only). */
export function eventsForAttempt(
  a: { id: string; assessmentId: string; studentId: string; institutionId?: string; subject?: string; submittedAt?: Date | string | null; answers?: { questionId: string; topic?: string; isCorrect?: boolean; studentAnswer?: unknown }[] },
  objectivesByQuestion: Map<string, string[]>,
  fallbackSubject?: string,
): (NewLearningEvent & { idempotencyKey: string })[] {
  const at = a.submittedAt ? new Date(a.submittedAt) : undefined;
  return (a.answers ?? [])
    .filter((g) => typeof g.isCorrect === 'boolean' && (objectivesByQuestion.get(g.questionId)?.length ?? 0) > 0)
    .map((g) => ({
      objectiveIds: objectivesByQuestion.get(g.questionId)!,
      idempotencyKey: `attempt:${a.id}:q:${g.questionId}`,
      studentId: a.studentId,
      institutionId: a.institutionId,
      type: 'question_answered' as const,
      source: 'assessment' as const,
      verified: true,
      gradedBy: 'rule' as const,
      subject: a.subject ?? fallbackSubject,
      topic: g.topic || a.subject || fallbackSubject || undefined,
      refs: { assessmentId: a.assessmentId, attemptId: a.id, questionId: g.questionId },
      outcome: { correct: g.isCorrect as boolean, answer: String(g.studentAnswer ?? '').slice(0, 200) },
      ...(at ? { at } : {}),
    }));
}

export async function attemptEvidenceBackfill(opts: { institutionId: string; dryRun: boolean; budgetMs?: number }): Promise<AttemptEvidenceReport> {
  const institutionId = opts.institutionId;
  const attempts = await AssessmentAttempt.find({ institutionId, status: 'submitted', gradingStatus: 'released' })
    .select('id assessmentId studentId institutionId subject submittedAt answers.questionId answers.topic answers.isCorrect answers.studentAnswer')
    .lean();
  const assessments = await Assessment.find({ id: { $in: [...new Set(attempts.map((a) => a.assessmentId))] } }).select('id subject questions.id questions.objectiveIds').lean();
  const byAssessment = new Map(assessments.map((x) => [x.id, { subject: x.subject as string | undefined, q: new Map((x.questions ?? []).map((q) => [q.id, (q.objectiveIds ?? []) as string[]])) }]));
  const events = attempts.flatMap((a) => {
    const def = byAssessment.get(a.assessmentId);
    return def ? eventsForAttempt(a as never, def.q, def.subject) : [];
  });
  const keys = events.map((e) => e.idempotencyKey);
  const existing = new Set<string>();
  for (let i = 0; i < keys.length; i += 2000) {
    for (const k of await LearningEvent.distinct('idempotencyKey', { idempotencyKey: { $in: keys.slice(i, i + 2000) } })) existing.add(String(k));
  }
  const toAdd = events.filter((e) => !existing.has(e.idempotencyKey));
  const report: AttemptEvidenceReport = {
    dryRun: opts.dryRun, institutionId, attempts: attempts.length, answersWithObjectives: events.length, eventsExisting: existing.size,
    eventsToAdd: toAdd.length, eventsAdded: 0, evidence: { processed: 0, failed: 0, masteryUpdated: 0 }, kt: null, pending: 0, masteryRepaired: 0,
    after: { evidenceRows: 0, masteryRows: 0, masteryByStatus: {} },
  };
  if (!opts.dryRun) {
    for (let i = 0; i < toAdd.length; i += 500) await recordLearningEvents(toAdd.slice(i, i + 500), { throwOnError: true });
    report.eventsAdded = toAdd.length;
    // Small rounds inside a time budget (the route has 60 s): a call that stops early says what is still pending, and the
    // next call carries on. Re-running is always safe.
    const { processPendingEvidence, recomputeMastery } = await import('../services/evidenceProcessor');
    const started = Date.now();
    const budgetMs = opts.budgetMs ?? 35_000;
    for (let round = 0; round < 100 && Date.now() - started < budgetMs; round++) {
      const r = await processPendingEvidence({ institutionId, limit: 100 });
      report.evidence.processed += r.processed; report.evidence.failed += r.failed; report.evidence.masteryUpdated += r.masteryUpdated;
      if (r.processed + r.failed === 0) break;
    }
    report.pending = await LearningEvent.countDocuments({ institutionId, type: 'question_answered', 'processing.evidence': { $in: ['pending', 'failed'] }, 'processing.attempts': { $lt: 5 } });
    if (report.pending === 0 && Date.now() - started < budgetMs) {
      // Repair: evidence whose mastery was never computed (a call cut off between the two steps).
      const pairs = await LearningEvidence.aggregate<{ _id: { s: string; o: string } }>([{ $match: { institutionId } }, { $group: { _id: { s: '$studentId', o: '$objectiveId' } } }]);
      const have = new Set((await StudentObjectiveMastery.find({ institutionId }).select('studentId objectiveId').lean()).map((m) => `${m.studentId}|${m.objectiveId}`));
      for (const p of pairs) {
        if (have.has(`${p._id.s}|${p._id.o}`) || Date.now() - started >= budgetMs) continue;
        await recomputeMastery(p._id.s, p._id.o, 'attempt-evidence-backfill', institutionId);
        report.masteryRepaired += 1;
      }
    }
    // KT (shadow or on for the school): the evidence job above syncs each learner it touched; this catches up the rest
    // (incremental: evidence already in the ledger is skipped).
    const { ktBackfill } = await import('../services/kt/backfill');
    let after: string | undefined; let applied = 0; let learners = 0;
    for (let page = 0; page < 20 && Date.now() - started < budgetMs + 10_000; page++) {
      const r = await ktBackfill({ dryRun: false, institutionId, after, limit: 50 });
      applied += r.applied; learners += r.learners;
      if (!r.nextAfter) break;
      after = r.nextAfter;
    }
    report.kt = { applied, learners };
  }
  if (opts.dryRun) report.pending = await LearningEvent.countDocuments({ institutionId, type: 'question_answered', 'processing.evidence': { $in: ['pending', 'failed'] }, 'processing.attempts': { $lt: 5 } });
  report.after.evidenceRows = await LearningEvidence.countDocuments({ institutionId });
  const states = await StudentObjectiveMastery.aggregate<{ _id: string; n: number }>([{ $match: { institutionId } }, { $group: { _id: '$masteryStatus', n: { $sum: 1 } } }]);
  report.after.masteryRows = states.reduce((s, x) => s + x.n, 0);
  report.after.masteryByStatus = Object.fromEntries(states.map((x) => [x._id, x.n]));
  return report;
}
