// Self-evolving loop 4 (switch mistakePatterns; docs/tutor/SELF_EVOLVING_PLAN.md §4), step 1: count the mistakes that repeat.
//   error_code    per objective: how many learners got each error code on their errors-to-work-on list (ErrorToWorkOn; dismissed
//                 rows left out), and how many still have it open.
//   wrong_option  per closed question: how many learners chose each wrong option (by its place, never its text), as a share of the
//                 question's answerers (latest final attempt per learner).
// Per school, and pooled across schools under the objective's shared key (keys.ts objectiveKeyOf) or the question's pooled key.
// A pooled row is stored only when it reaches MIN_SCHOOLS schools and MIN_LEARNERS learners, so no single school's pattern is ever
// visible under a shared key. Counts only: no learner ids, no answer text.
import { Assessment } from '../../models/Assessment';
import { AssessmentAttempt } from '../../models/AssessmentAttempt';
import { ErrorToWorkOn } from '../../models/ErrorToWorkOn';
import { LearningObjective } from '../../models/LearningObjective';
import { MistakePattern, SelfEvolveRun, type IMistakePattern } from '../../models/SelfEvolve';
import { answerRight, chosenOption, finalAttempt, objectiveKeyOf, poolKeyOf, schoolItemKey, type QuestionLike } from './keys';

export const PATTERN_VERSION = 'mistakes-v1';
export const MIN_SCHOOLS = 3;
export const MIN_LEARNERS = 30;
/** A school row is worth a teacher's look from this many learners. */
export const MIN_SCHOOL_LEARNERS = 5;

export interface Hit { school: string; learner: string; target: string; pooledTarget: string | null; code: string; objectiveId?: string; open?: boolean }

/** Groups hits into school rows and pooled rows (pooled only at or above the bar). Pure; exported for tests. */
export function groupPatterns(
  kind: IMistakePattern['kind'], hits: Hit[], answerers: Map<string, number> | null, pooledAnswerers: Map<string, number> | null, now: Date, includesDemo: boolean,
): IMistakePattern[] {
  const school = new Map<string, { h: Hit; learners: Set<string>; open: Set<string> }>();
  const pooled = new Map<string, { target: string; code: string; learners: Set<string>; schools: Set<string>; open: Set<string> }>();
  for (const h of hits) {
    const k = `${h.school}|${h.target}|${h.code}`;
    const s = school.get(k) ?? { h, learners: new Set<string>(), open: new Set<string>() };
    s.learners.add(h.learner);
    if (h.open) s.open.add(h.learner);
    school.set(k, s);
    if (h.pooledTarget) {
      const pk = `${h.pooledTarget}|${h.code}`;
      const p = pooled.get(pk) ?? { target: h.pooledTarget, code: h.code, learners: new Set<string>(), schools: new Set<string>(), open: new Set<string>() };
      p.learners.add(`${h.school}|${h.learner}`);
      p.schools.add(h.school);
      if (h.open) p.open.add(`${h.school}|${h.learner}`);
      pooled.set(pk, p);
    }
  }
  const base = { kind, computedAt: now, patternVersion: PATTERN_VERSION, includesDemo };
  const out: IMistakePattern[] = [];
  for (const { h, learners, open } of school.values()) {
    const n = answerers?.get(`${h.school}|${h.target}`);
    out.push({
      ...base, scope: 'school', institutionId: h.school === 'none' ? null : h.school, target: h.target, code: h.code,
      ...(h.objectiveId ? { objectiveId: h.objectiveId } : {}), learners: learners.size, schools: 1,
      ...(kind === 'error_code' ? { open: open.size } : {}), ...(n ? { share: Math.round((learners.size / n) * 1000) / 1000 } : {}),
      actionable: learners.size >= MIN_SCHOOL_LEARNERS,
    });
  }
  for (const p of pooled.values()) {
    if (p.schools.size < MIN_SCHOOLS || p.learners.size < MIN_LEARNERS) continue;
    const n = pooledAnswerers?.get(p.target);
    out.push({
      ...base, scope: 'pooled', institutionId: null, target: p.target, code: p.code, learners: p.learners.size, schools: p.schools.size,
      ...(kind === 'error_code' ? { open: p.open.size } : {}), ...(n ? { share: Math.round((p.learners.size / n) * 1000) / 1000 } : {}), actionable: true,
    });
  }
  return out;
}

export interface MistakeResult { errorRows: number; optionRows: number; pooledActionable: number; schoolActionable: number; dryRun: boolean; ms: number }

/** The nightly job. Writes only mistake_patterns unless dryRun. */
export async function runMistakePatterns(opts: { institutionId?: string; includeDemo?: boolean; dryRun?: boolean; now?: Date } = {}): Promise<MistakeResult> {
  const t0 = Date.now();
  const now = opts.now ?? new Date();
  const includeDemo = opts.includeDemo === true;
  const dryRun = opts.dryRun === true;
  // error_code: errors to work on.
  const errs = await ErrorToWorkOn.find({ status: { $ne: 'dismissed' }, ...(opts.institutionId ? { institutionId: opts.institutionId } : {}) })
    .select('institutionId studentId objectiveId errorCode status').limit(200_000).lean();
  const objIds = [...new Set(errs.map((e) => e.objectiveId))];
  const objs = objIds.length ? await LearningObjective.find({ id: { $in: objIds } }).select('id curriculumKey level subjectKey code title description language').lean() : [];
  const keyOf = new Map(objs.map((o) => [o.id, objectiveKeyOf(o as never)]));
  const errHits: Hit[] = errs.map((e) => ({
    school: String(e.institutionId ?? 'none'), learner: String(e.studentId), target: e.objectiveId, pooledTarget: keyOf.get(e.objectiveId) ?? null,
    code: e.errorCode, objectiveId: e.objectiveId, open: e.status === 'open',
  }));
  const errRows = groupPatterns('error_code', errHits, null, null, now, includeDemo);
  // wrong_option: closed questions with options.
  const filter: Record<string, unknown> = { 'questions.options.1': { $exists: true } };
  if (!includeDemo) filter.origin = { $ne: 'demo_seed' };
  if (opts.institutionId) filter.institutionId = opts.institutionId;
  const assessments = await Assessment.find(filter)
    .select('id institutionId questions.id questions.type questions.text questions.options questions.correctAnswer questions.objectiveIds questions.itemId questions.itemVersion questions.engine.type questions.engine.options questions.engine.answer_key')
    .limit(3000).lean();
  const optHits: Hit[] = [];
  const answerers = new Map<string, number>();
  const pooledAnswerers = new Map<string, number>();
  for (const as of assessments) {
    const school = String(as.institutionId ?? 'none');
    const attempts = await AssessmentAttempt.find({ assessmentId: as.id, status: 'submitted' })
      .select('studentId status gradingStatus submittedAt answers.questionId answers.isCorrect answers.points answers.maxPoints answers.studentAnswer').sort({ submittedAt: 1 }).lean();
    const latest = new Map<string, (typeof attempts)[number]>();
    for (const a of attempts) if (finalAttempt(a)) latest.set(String(a.studentId), a);
    for (const q of (as.questions ?? []) as unknown as QuestionLike[]) {
      if (!Array.isArray(q.options) || q.options.length < 2) continue;
      const target = schoolItemKey(as.id, q.id);
      const pk = poolKeyOf(q);
      for (const [learner, at] of latest) {
        const a = (at.answers ?? []).find((x) => x.questionId === q.id);
        const right = a ? answerRight(a) : null;
        if (right === null) continue;
        answerers.set(`${school}|${target}`, (answerers.get(`${school}|${target}`) ?? 0) + 1);
        if (pk) pooledAnswerers.set(pk, (pooledAnswerers.get(pk) ?? 0) + 1);
        if (right) continue;
        const i = chosenOption(q, (a as { studentAnswer?: unknown }).studentAnswer);
        if (i === null) continue;
        optHits.push({ school, learner, target, pooledTarget: pk, code: `opt:${i}` });
      }
    }
  }
  const optRows = groupPatterns('wrong_option', optHits, answerers, pooledAnswerers, now, includeDemo);
  const rows = [...errRows, ...optRows];
  if (!dryRun) {
    if (rows.length) {
      await MistakePattern.bulkWrite(rows.map((r) => ({
        updateOne: { filter: { scope: r.scope, institutionId: r.institutionId, kind: r.kind, target: r.target, code: r.code }, update: { $set: r }, upsert: true },
      })), { ordered: false });
    }
    await MistakePattern.deleteMany({ computedAt: { $lt: now }, ...(opts.institutionId ? { scope: 'school', institutionId: opts.institutionId } : {}) });
  }
  const out: MistakeResult = {
    errorRows: errRows.length, optionRows: optRows.length, pooledActionable: rows.filter((r) => r.scope === 'pooled').length,
    schoolActionable: rows.filter((r) => r.scope === 'school' && r.actionable).length, dryRun, ms: Date.now() - t0,
  };
  if (!dryRun) await SelfEvolveRun.updateOne({ job: 'mistakePatterns' }, { $set: { lastRunAt: now, lastResult: out } }, { upsert: true });
  return out;
}
