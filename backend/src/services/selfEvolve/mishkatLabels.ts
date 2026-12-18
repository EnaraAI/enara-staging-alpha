// Self-evolving loop 1 (switch mishkatLabels; docs/tutor/SELF_EVOLVING_PLAN.md §1): every teacher decision on a model-graded open
// answer becomes a label for Mishkat. Kept = the teacher confirmed the model's levels; changed = the teacher set other levels or another
// total (with one of the fixed reason codes). Ids, codes and numbers only: the answer text is read from the attempt at export time.
import { randomUUID } from 'crypto';
import { MishkatLabel, type ILabelCriterion, type IMishkatLabel } from '../../models/SelfEvolve';
import { logger, serializeError } from '../../utils/logging';
import { countWords, mishkatLabelsOn } from './keys';

export const LABEL_VERSION = 'labels-v1';

type Crit = { code: string; points: number; max?: number; rawPoints?: number; scoredBy?: string; rule?: string };
type Lvl = { criterionId: string; levelId?: string; points: number };

export interface LabelAnswer {
  questionId: string;
  grader?: string;
  points?: number | null;
  maxPoints?: number;
  criteria?: Crit[];
  criterionScores?: Lvl[] | null;
  mishkat?: { version?: string } | null;
  answerText?: string;
  studentAnswer?: unknown;
}

type GraderInfo = { grader?: string | null; mishkat?: { status?: string; version?: string } | null; criteria?: { scoredBy?: string; rule?: string }[] };

/**
 * The model behind an answer's engine grade: 'mishkat:<version>' or 'model:<name>', or null when no model graded it. Once a teacher
 * has scored the answer its grader reads 'teacher', but the engine's own result (criteria, mishkat) stays on it, so a later
 * correction still knows Mishkat graded it first.
 */
export function modelOf(a: GraderInfo): string | null {
  if (typeof a.grader === 'string' && (a.grader.startsWith('mishkat:') || a.grader.startsWith('model:'))) return a.grader;
  const byMishkat = (a.criteria ?? []).find((c) => c.scoredBy === 'mishkat');
  if (byMishkat) return `mishkat:${a.mishkat?.version ?? byMishkat.rule ?? 'unknown'}`;
  if ((a.criteria ?? []).some((c) => c.scoredBy === 'model')) return 'model:unknown';
  return null;
}
/** A model grade the label is about: Mishkat or another model. */
export const modelGraded = (a: GraderInfo): boolean => modelOf(a) !== null;

const sameLevels = (a: ILabelCriterion[], b: ILabelCriterion[]): boolean => {
  if (!a.length || !b.length) return true;
  return b.every((x) => {
    const y = a.find((c) => c.criterionId === x.criterionId);
    return !!y && (y.levelId !== undefined && x.levelId !== undefined ? y.levelId === x.levelId : y.points === x.points);
  });
};

/**
 * The label for one teacher decision. `before` is the answer as the teacher found it (the model's grade); `after` is the teacher's
 * final points and levels. Pure; exported for tests.
 */
export function buildLabel(p: {
  answer: LabelAnswer;
  after: { points: number; criterionScores?: Lvl[] | null };
  stage: 'review' | 'correction';
  reasonCode?: string;
  ids: { institutionId?: string; studentId: string; attemptId: string; assessmentId: string; assessmentVersion?: number; teacherId: string };
  question: { type?: string; engine?: { type?: string; language?: string; domain?: string } | null };
  submittedAt?: Date | null;
  now: Date;
}): Omit<IMishkatLabel, 'id'> {
  const a = p.answer;
  const maxOf = new Map((a.criteria ?? []).map((c) => [c.code, c.max]));
  // The model's levels: the engine's per-criterion result (criteria), Mishkat's RAW level when a school table moved it (so training and
  // the next table learn from what Mishkat itself said); for a review, the pre-selected levels carry the level ids.
  const fromCriteria: ILabelCriterion[] = (a.criteria ?? []).map((c) => ({ criterionId: c.code, points: typeof c.rawPoints === 'number' ? c.rawPoints : c.points, ...(typeof c.max === 'number' ? { max: c.max } : {}) }));
  const preselected = p.stage === 'review' ? (a.criterionScores ?? []) : [];
  const model: ILabelCriterion[] = fromCriteria.map((c) => {
    const lv = preselected.find((s) => s.criterionId === c.criterionId);
    return lv?.levelId && lv.points === c.points ? { ...c, levelId: lv.levelId } : c;
  });
  const teacher: ILabelCriterion[] = (p.after.criterionScores ?? []).map((s) => ({
    criterionId: s.criterionId, ...(s.levelId ? { levelId: s.levelId } : {}), points: s.points, ...(typeof maxOf.get(s.criterionId) === 'number' ? { max: maxOf.get(s.criterionId) } : {}),
  }));
  const modelTotal = model.length ? model.reduce((n, c) => n + c.points, 0) : typeof a.points === 'number' ? a.points : null;
  const kept = modelTotal === p.after.points && sameLevels(model, teacher);
  const text = typeof a.answerText === 'string' && a.answerText ? a.answerText : typeof a.studentAnswer === 'string' ? a.studentAnswer : '';
  const eng = p.question.engine ?? undefined;
  return {
    institutionId: p.ids.institutionId,
    studentId: p.ids.studentId,
    attemptId: p.ids.attemptId,
    assessmentId: p.ids.assessmentId,
    ...(typeof p.ids.assessmentVersion === 'number' ? { assessmentVersion: p.ids.assessmentVersion } : {}),
    questionId: a.questionId,
    grader: modelOf(a as GraderInfo) ?? String(a.grader ?? ''),
    ...(a.mishkat?.version ? { mishkatVersion: a.mishkat.version } : {}),
    ...(eng?.language ? { language: eng.language } : {}),
    ...(eng?.domain ? { domain: eng.domain } : {}),
    questionType: eng?.type ?? p.question.type,
    wordCount: countWords(text),
    model,
    teacher,
    modelTotal,
    teacherTotal: p.after.points,
    ...(typeof a.maxPoints === 'number' ? { maxPoints: a.maxPoints } : {}),
    decision: kept ? 'kept' : 'changed',
    ...(p.reasonCode && !kept ? { reasonCode: p.reasonCode } : {}),
    stage: p.stage,
    teacherId: p.ids.teacherId,
    ...(p.submittedAt ? { secondsAfterSubmit: Math.max(0, Math.round((p.now.getTime() - new Date(p.submittedAt).getTime()) / 1000)) } : {}),
    at: p.now,
    labelVersion: LABEL_VERSION,
  };
}

/** Records one label when the switch is on and the answer was model-graded. Never throws: grading must not fail because of it. */
export async function recordMishkatLabel(p: Parameters<typeof buildLabel>[0]): Promise<void> {
  if (!mishkatLabelsOn() || !modelGraded(p.answer)) return;
  try {
    await MishkatLabel.create({ id: `ml_${randomUUID()}`, ...buildLabel(p) });
  } catch (error) {
    logger.warn('mishkat_label_failed', { attemptId: p.ids.attemptId, questionId: p.answer.questionId, error: serializeError(error) });
  }
}

export interface LabelReport { total: number; kept: number; changed: number; byReason: Record<string, number>; bySchool: Record<string, number>; byStage: Record<string, number> }

/** Counts only (no learner ids): for the maintenance report. */
export async function labelReport(p: { institutionId?: string } = {}): Promise<LabelReport> {
  const match = p.institutionId ? { institutionId: p.institutionId } : {};
  const rows = await MishkatLabel.aggregate([{ $match: match }, { $group: { _id: { d: '$decision', r: '$reasonCode', s: '$institutionId', st: '$stage' }, n: { $sum: 1 } } }]);
  const out: LabelReport = { total: 0, kept: 0, changed: 0, byReason: {}, bySchool: {}, byStage: {} };
  for (const r of rows as { _id: { d: string; r?: string; s?: string; st: string }; n: number }[]) {
    out.total += r.n;
    if (r._id.d === 'kept') out.kept += r.n; else out.changed += r.n;
    if (r._id.r) out.byReason[r._id.r] = (out.byReason[r._id.r] ?? 0) + r.n;
    const s = r._id.s ?? 'none';
    out.bySchool[s] = (out.bySchool[s] ?? 0) + r.n;
    out.byStage[r._id.st] = (out.byStage[r._id.st] ?? 0) + r.n;
  }
  return out;
}
