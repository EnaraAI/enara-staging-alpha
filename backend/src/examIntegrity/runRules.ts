import { Assessment, AssessmentVersion } from '../models/Assessment';
import { AssessmentAttempt } from '../models/AssessmentAttempt';
import { KtLedgerRow } from '../models/KtLedger';
import { LearningEvidence } from '../models/LearningEvidence';
import { LearningObjective } from '../models/LearningObjective';
import { estimateMastery } from '../services/masteryModel';
import { ktMode } from '../services/kt/ktService';
import { logger, serializeError } from '../utils/logging';
import { raiseFlag } from './flagStore';
import { ExamIntegrityEvent, type FlagRoute } from './models';
import { RULES, RULES_VERSION } from './rules.config';
import { paste, scoreJump, speed, tabLeave, weakButCorrect, type Peers, type PriorLevel, type RuleAnswer, type RuleFlag, type RuleQuestion } from './rules';
import { classOfAttempt } from './scope';
import { summarizeEvents, type SummaryEvent } from './summary';
import { examIntegrityOn, examIntegritySchools } from './switch';

// Exam integrity, step 2: gathers the facts about one graded attempt and raises the rule-based flags (rules.ts; numbers in
// rules.config.ts). Runs when a grade is final (grading.ts updateLearningIntelligence; self-paced tests at submit), again when
// the page's last batch of events arrives (events.ts), and in the daily sweep (classmates who submit later change the class
// medians). Re-running is safe: one flag per (attempt, type, source 'rules'), updated in place; a review is never reset. A rule
// that no longer finds anything leaves an existing flag as it is. Nothing here changes a grade or tells the student anything.

export const RULES_SOURCE = 'rules';
const GRADED = ['finalized', 'released'];
const PEER_LIMIT = 60;
const TIMING_TYPES = ['attempt_opened', 'question_opened', 'question_answered', 'page_hidden', 'page_visible', 'window_blur', 'window_focus'];

type AttemptDoc = {
  id: string; studentId: string; institutionId?: string | null; assessmentId: string; assessmentTitle?: string; assignmentId?: string | null; assessmentVersion?: number;
  subject?: string; status: string; gradingStatus?: string; score?: number; startedAt: Date; submittedAt?: Date;
  answers?: { questionId: string; isCorrect?: boolean; points?: number | null; maxPoints?: number }[];
};

/** The rule's route from the config (flag_teacher for a type it does not name). */
export const routeOf = (type: string): FlagRoute => (RULES.routes as Record<string, FlagRoute>)[type] ?? 'flag_teacher';

const isGraded = (a: Pick<AttemptDoc, 'status' | 'assignmentId' | 'gradingStatus' | 'score'>) =>
  a.status === 'submitted' && (a.assignmentId ? GRADED.includes(a.gradingStatus ?? '') : typeof a.score === 'number');
/** Right: marked correct, or full points (written answers graded by points). */
export const answerCorrect = (a: { isCorrect?: boolean; points?: number | null; maxPoints?: number }) =>
  a.isCorrect === true || (typeof a.points === 'number' && typeof a.maxPoints === 'number' && a.maxPoints > 0 && a.points >= a.maxPoints);

async function questionsOf(a: AttemptDoc): Promise<RuleQuestion[]> {
  const pick = 'questions.id questions.type questions.objectiveIds questions.difficulty questions.cognitiveLevel';
  const doc = a.assessmentVersion
    ? await AssessmentVersion.findOne({ assessmentId: a.assessmentId, version: a.assessmentVersion }).select(pick).lean()
    : await Assessment.findOne({ id: a.assessmentId }).select(pick).lean();
  return ((doc?.questions ?? []) as RuleQuestion[]).map((q) => ({ id: q.id, type: q.type, objectiveIds: q.objectiveIds ?? [], difficulty: q.difficulty ?? null, cognitiveLevel: q.cognitiveLevel ?? null }));
}

/** Classmates' results on the same test: the same assignment, or (self-paced) the same assessment in the school. */
async function peersOf(a: AttemptDoc): Promise<Peers> {
  const filter: Record<string, unknown> = a.assignmentId
    ? { assignmentId: a.assignmentId, gradingStatus: { $in: GRADED } }
    : { assessmentId: a.assessmentId, institutionId: a.institutionId, assignmentId: { $in: [null] }, score: { $type: 'number' } };
  const all = await AssessmentAttempt.find({ ...filter, status: 'submitted', studentId: { $ne: a.studentId } })
    .sort({ submittedAt: -1 }).limit(PEER_LIMIT * 2).select('id studentId answers.questionId answers.isCorrect answers.points answers.maxPoints submittedAt').lean();
  // One attempt per classmate: their latest (the sort above).
  const seen = new Set<string>();
  const siblings = all.filter((s) => !seen.has(s.studentId) && seen.add(s.studentId)).slice(0, PEER_LIMIT);
  const peers: Peers = {};
  const P = (id: string) => (peers[id] ??= { answers: 0, correct: 0, times: [] });
  for (const s of siblings) {
    for (const ans of s.answers ?? []) { const p = P(ans.questionId); p.answers += 1; if (answerCorrect(ans)) p.correct += 1; }
  }
  if (!siblings.length) return peers;
  const events = await ExamIntegrityEvent.find({ attemptId: { $in: siblings.map((s) => s.id) }, type: { $in: TIMING_TYPES } })
    .select('-_id attemptId type at seq pageId questionId awayMs').lean();
  const byAttempt = new Map<string, SummaryEvent[]>();
  for (const e of events) { const l = byAttempt.get(e.attemptId) ?? []; l.push(e as unknown as SummaryEvent); byAttempt.set(e.attemptId, l); }
  const submitted = new Map(siblings.map((s) => [s.id, s.submittedAt ?? null]));
  for (const [attemptId, list] of byAttempt) {
    for (const q of summarizeEvents(list, { endAt: submitted.get(attemptId) }).questions) if (typeof q.viewToAnswerMs === 'number') P(q.questionId).times.push(q.viewToAnswerMs);
  }
  return peers;
}

/** The student's level on each objective BEFORE the test started: knowledge tracing where it is on and has enough evidence, else
 * mastery-v1 recomputed from the evidence recorded before the start. Objectives with too little evidence are left out. */
export async function levelsBefore(a: Pick<AttemptDoc, 'studentId' | 'institutionId' | 'startedAt'>, objectiveIds: string[]): Promise<PriorLevel[]> {
  const cfg = RULES.weakButCorrect;
  const out: PriorLevel[] = [];
  const kt = ktMode(a.institutionId) === 'on';
  for (const objectiveId of [...new Set(objectiveIds)]) {
    if (kt) {
      const before = { learner_id: a.studentId, skill_id: objectiveId, occurred_at: { $lt: a.startedAt } };
      const evidence = (await KtLedgerRow.distinct('source_evidence_id', { ...before, kind: 'evidence' })).length;
      if (evidence >= cfg.kt.minEvidence) {
        // The newest computation for the last evidence before the start (a replay supersedes the first live row).
        const last = await KtLedgerRow.findOne({ ...before, kind: { $in: ['evidence', 'replay'] } }).sort({ occurred_at: -1, recorded_at: -1 }).select('p_after').lean();
        if (last) {
          const p = Math.round(last.p_after * 1000) / 1000;
          out.push({ objectiveId, source: 'kt', p, status: null, evidence, weak: p < cfg.kt.weakBelow, veryWeak: p < cfg.kt.veryWeakBelow });
          continue;
        }
      }
    }
    const rows = await LearningEvidence.find({ studentId: a.studentId, objectiveId, occurredAt: { $lt: a.startedAt } })
      .select('id normalizedScore result reliabilityWeight assistanceLevel itemKey occurredAt invalidatedAt').lean();
    const m = estimateMastery(rows as never);
    if (m.independentEvidenceCount < cfg.mastery.minIndependentEvidence) continue;
    out.push({ objectiveId, source: 'mastery', p: m.masteryEstimate, status: m.masteryStatus, evidence: m.independentEvidenceCount,
      weak: cfg.mastery.weakStatuses.includes(m.masteryStatus), veryWeak: cfg.mastery.veryWeakStatuses.includes(m.masteryStatus) });
  }
  return out;
}

/** The student's earlier graded tests in the same subject (other tests only), newest first. */
async function priorScores(a: AttemptDoc) {
  const rows = await AssessmentAttempt.find({
    studentId: a.studentId, institutionId: a.institutionId, subject: a.subject, status: 'submitted', id: { $ne: a.id }, assessmentId: { $ne: a.assessmentId },
    submittedAt: { $lt: a.startedAt }, score: { $type: 'number' },
    $or: [{ assignmentId: { $in: [null] } }, { gradingStatus: { $in: GRADED } }],
  }).sort({ submittedAt: -1 }).limit(RULES.scoreJump.lookback).select('id score submittedAt assessmentTitle').lean();
  return rows.map((r) => ({ attemptId: r.id, score: r.score as number, at: (r.submittedAt as Date).toISOString(), title: r.assessmentTitle ?? null }));
}

export interface RulesRun { ran: boolean; skipped?: string; raised: { type: string; strength: string; route: FlagRoute }[] }

export async function runIntegrityRules(attemptId: string): Promise<RulesRun> {
  const a = await AssessmentAttempt.findOne({ id: attemptId })
    .select('id studentId institutionId assessmentId assessmentTitle assignmentId assessmentVersion subject status gradingStatus score startedAt submittedAt answers.questionId answers.isCorrect answers.points answers.maxPoints')
    .lean() as AttemptDoc | null;
  if (!a) return { ran: false, skipped: 'no_attempt', raised: [] };
  if (!a.institutionId || !examIntegrityOn(a.institutionId)) return { ran: false, skipped: 'switch_off', raised: [] };
  if (!isGraded(a)) return { ran: false, skipped: 'not_graded', raised: [] };

  const [questions, events, peers, classId] = await Promise.all([
    questionsOf(a),
    ExamIntegrityEvent.find({ attemptId: a.id }).select('-_id type at seq pageId questionId awayMs textLength answerLength deviceHash').lean(),
    peersOf(a),
    classOfAttempt(a),
  ]);
  const answers: RuleAnswer[] = (a.answers ?? []).map((x) => ({ questionId: x.questionId, correct: answerCorrect(x) }));
  const summary = events.length ? summarizeEvents(events as unknown as SummaryEvent[], { endAt: a.submittedAt ?? null }) : null;
  const right = new Set(answers.filter((x) => x.correct).map((x) => x.questionId));
  const objectiveIds = questions.filter((q) => right.has(q.id)).flatMap((q) => q.objectiveIds ?? []);
  const levels = objectiveIds.length ? await levelsBefore(a, objectiveIds) : [];
  const weakIds = levels.filter((l) => l.weak).map((l) => l.objectiveId);
  const titles = weakIds.length
    ? Object.fromEntries((await LearningObjective.find({ id: { $in: weakIds } }).select('id code title').lean()).map((o) => [o.id, [o.code, o.title].filter(Boolean).join(' · ')]))
    : {};
  // A retake of the same test naturally scores higher: no score_jump then.
  const retake = await AssessmentAttempt.exists({ studentId: a.studentId, assessmentId: a.assessmentId, status: 'submitted', id: { $ne: a.id }, submittedAt: { $lt: a.startedAt } });

  const flags: RuleFlag[] = [
    weakButCorrect({ questions, answers, levels, peers, objectiveTitles: titles }),
    retake ? null : scoreJump({ score: a.score, prior: await priorScores(a) }),
    speed({ questions, answers, summary, peers }),
    tabLeave(summary),
    paste(summary),
  ].filter((f): f is RuleFlag => !!f);

  const raised: RulesRun['raised'] = [];
  for (const f of flags) {
    await raiseFlag({
      institutionId: a.institutionId, studentId: a.studentId, attemptId: a.id, assessmentId: a.assessmentId, assignmentId: a.assignmentId ?? null, classId,
      subject: a.subject ?? null, assessmentTitle: a.assessmentTitle ?? null, type: f.type, source: RULES_SOURCE, strength: f.strength, route: routeOf(f.type), score: f.score,
      reason: f.reason, evidence: f.evidence, detectorVersion: RULES_VERSION,
    });
    raised.push({ type: f.type, strength: f.strength, route: routeOf(f.type) });
  }
  return { ran: true, raised };
}

/** Fire and forget from the grading and submit paths: never delays or fails them. Nothing at all for schools with the switch off. */
export function scheduleIntegrityRules(attemptId: string, institutionId: string | null | undefined): void {
  if (!institutionId || !examIntegrityOn(institutionId)) return;
  void runIntegrityRules(attemptId).catch((error) => logger.warn('exam_integrity_rules_failed', { attemptId, error: serializeError(error) }));
}

/** Daily: re-check graded attempts of the last days in schools with the switch on. */
export async function sweepIntegrityRules(opts: { now?: Date; limit?: number; budgetMs?: number } = {}): Promise<{ checked: number; raised: number; failed: number; stoppedEarly?: boolean }> {
  const schools = examIntegritySchools();
  if (!schools.length) return { checked: 0, raised: 0, failed: 0 };
  const started = Date.now();
  const since = new Date((opts.now ?? new Date()).getTime() - RULES.sweep.days * 86_400_000);
  const rows = await AssessmentAttempt.find({ institutionId: { $in: schools }, status: 'submitted', submittedAt: { $gte: since } })
    .sort({ submittedAt: -1 }).limit(opts.limit ?? RULES.sweep.limit).select('id').lean();
  let raised = 0; let failed = 0; let checked = 0;
  for (const r of rows) {
    if (opts.budgetMs !== undefined && Date.now() - started > opts.budgetMs) return { checked, raised, failed, stoppedEarly: true };
    checked += 1;
    try { raised += (await runIntegrityRules(r.id)).raised.length; } catch (error) { failed += 1; logger.warn('exam_integrity_rules_failed', { attemptId: r.id, error: serializeError(error) }); }
  }
  return { checked, raised, failed };
}
