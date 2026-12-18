// Outcome map, Q-matrix refinement (docs/tutor/OUTCOME_MAP_PLAN.md §Q-matrix): flags question -> objective links whose answers do
// not fit the skill. Flags only (item_skill_flags: flag, reason, counts and rates); no link is removed automatically and nothing is
// shown to teachers. Stored stats are counts and rates only, never learner ids.
//
// Data: answers are the real per-question correctness record, AssessmentAttempt.answers (submitted attempts; one answer per learner
// and question, the latest attempt). Mastery is the learner's knowledge-tracing state for the objective (kt_mastery_state, skill_id =
// objective id). The question -> objective link is Assessment.questions[].objectiveIds.
//
// Rule (an item needs at least minAnswers answers from learners with a mastery state, default 30):
//   high = p_mastery >= HIGH_P, low = p_mastery <= LOW_P (the middle is left out); each group needs MIN_GROUP learners to be judged.
//   masters_fail    high-mastery learners mostly get the item wrong (accHigh < MASTERS_FAIL_ACC).
//   no_mastery_gap  high-mastery learners do not do clearly better than low-mastery learners (accHigh - accLow < MIN_GAP).
// Caveat: the mastery state already includes this item's own answers, which pushes high and low apart on the item; an item that
// still shows no gap is therefore a strong sign, and the rule errs toward not flagging.
import { Assessment } from '../../models/Assessment';
import { AssessmentAttempt } from '../../models/AssessmentAttempt';
import { KtMasteryState } from '../../models/KtLedger';
import { ItemSkillFlag } from '../../models/OutcomeLink';

export const QM_MIN_ANSWERS = 30;
export const HIGH_P = 0.7;
export const LOW_P = 0.4;
export const MIN_GROUP = 8;
export const MASTERS_FAIL_ACC = 0.35;
export const MIN_GAP = 0.1;

export interface ItemAnswer { mastery: number; correct: boolean }
export interface ItemStats { n: number; nHigh: number; nLow: number; accHigh: number; accLow: number }
export type FlagVerdict = { judged: false; why: 'too_few_answers' | 'too_few_per_group'; stats: ItemStats } | { judged: true; flag: null | 'masters_fail' | 'no_mastery_gap'; stats: ItemStats };

const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** The rule for one question -> objective link. */
export function judgeItem(answers: ItemAnswer[], minAnswers = QM_MIN_ANSWERS): FlagVerdict {
  const high = answers.filter((a) => a.mastery >= HIGH_P);
  const low = answers.filter((a) => a.mastery <= LOW_P);
  const acc = (xs: ItemAnswer[]) => (xs.length ? xs.filter((a) => a.correct).length / xs.length : 0);
  const stats: ItemStats = { n: answers.length, nHigh: high.length, nLow: low.length, accHigh: r3(acc(high)), accLow: r3(acc(low)) };
  if (answers.length < minAnswers) return { judged: false, why: 'too_few_answers', stats };
  if (high.length < MIN_GROUP) return { judged: false, why: 'too_few_per_group', stats };
  if (acc(high) < MASTERS_FAIL_ACC) return { judged: true, flag: 'masters_fail', stats };
  if (low.length < MIN_GROUP) return { judged: false, why: 'too_few_per_group', stats };
  if (acc(high) - acc(low) < MIN_GAP) return { judged: true, flag: 'no_mastery_gap', stats };
  return { judged: true, flag: null, stats };
}

/** Right or wrong for one stored answer: points over max points when graded with points, else isCorrect. */
export function answerCorrect(a: { isCorrect?: boolean; points?: number | null; maxPoints?: number }): boolean | null {
  if (typeof a.points === 'number' && typeof a.maxPoints === 'number' && a.maxPoints > 0) return a.points / a.maxPoints >= 0.5;
  return typeof a.isCorrect === 'boolean' ? a.isCorrect : null;
}

export interface QmatrixResult {
  dryRun: boolean; minAnswers: number; assessments: number; links: number; judged: number;
  notJudged: { too_few_answers: number; too_few_per_group: number };
  flagged: { masters_fail: number; no_mastery_gap: number }; cleared: number;
  sample: { assessmentId: string; questionId: string; objectiveId: string; reason: string; stats: ItemStats }[];
}

/** The Q-matrix job over one school's (or every) assessment. Writes flags only when dryRun is false. */
export async function runQmatrix(opts: { institutionId?: string; minAnswers?: number; dryRun?: boolean; maxAssessments?: number } = {}): Promise<QmatrixResult> {
  const minAnswers = Math.max(10, Math.min(1000, Math.floor(opts.minAnswers ?? QM_MIN_ANSWERS)));
  const dryRun = opts.dryRun !== false;
  const out: QmatrixResult = { dryRun, minAnswers, assessments: 0, links: 0, judged: 0, notJudged: { too_few_answers: 0, too_few_per_group: 0 }, flagged: { masters_fail: 0, no_mastery_gap: 0 }, cleared: 0, sample: [] };
  const filter: Record<string, unknown> = { 'questions.objectiveIds.0': { $exists: true }, origin: { $ne: 'demo_seed' } };
  if (opts.institutionId) filter.institutionId = opts.institutionId;
  const assessments = await Assessment.find(filter).select('id institutionId questions.id questions.objectiveIds').limit(Math.min(5000, opts.maxAssessments ?? 2000)).lean();
  const now = new Date();
  for (const as of assessments) {
    const links = (as.questions ?? []).flatMap((q) => (q.objectiveIds ?? []).map((objectiveId) => ({ questionId: q.id, objectiveId })));
    if (!links.length) continue;
    out.assessments++;
    out.links += links.length;
    // The latest submitted attempt per learner.
    const attempts = await AssessmentAttempt.find({ assessmentId: as.id, status: 'submitted', anonymised: { $ne: true } })
      .select('studentId submittedAt answers.questionId answers.isCorrect answers.points answers.maxPoints').sort({ submittedAt: 1 }).lean();
    const latest = new Map<string, (typeof attempts)[number]>();
    for (const a of attempts) latest.set(a.studentId, a);
    const learners = [...latest.keys()];
    const objectives = [...new Set(links.map((l) => l.objectiveId))];
    const states = learners.length ? await KtMasteryState.find({ learner_id: { $in: learners }, skill_id: { $in: objectives } }).select('learner_id skill_id p_mastery').lean() : [];
    const mastery = new Map(states.map((s) => [`${s.learner_id}|${s.skill_id}`, s.p_mastery]));
    for (const l of links) {
      const answers: ItemAnswer[] = [];
      for (const [learner, at] of latest) {
        const p = mastery.get(`${learner}|${l.objectiveId}`);
        const a = (at.answers ?? []).find((x) => x.questionId === l.questionId);
        const c = a ? answerCorrect(a) : null;
        if (typeof p === 'number' && c !== null) answers.push({ mastery: p, correct: c });
      }
      const v = judgeItem(answers, minAnswers);
      const where = { assessmentId: as.id, questionId: l.questionId, objectiveId: l.objectiveId };
      if (!v.judged) { out.notJudged[v.why]++; continue; }
      out.judged++;
      if (v.flag) {
        out.flagged[v.flag]++;
        if (out.sample.length < 20) out.sample.push({ ...where, reason: v.flag, stats: v.stats });
        if (!dryRun) await ItemSkillFlag.updateOne(where, { $set: { ...where, institutionId: as.institutionId, stats: v.stats, reason: v.flag, status: 'open', computedAt: now } }, { upsert: true });
      } else if (!dryRun) {
        const r = await ItemSkillFlag.updateOne({ ...where, status: 'open' }, { $set: { status: 'cleared', stats: v.stats, computedAt: now } });
        out.cleared += r.modifiedCount ?? 0;
      }
    }
  }
  return out;
}
