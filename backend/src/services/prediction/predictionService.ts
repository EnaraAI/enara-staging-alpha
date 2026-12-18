// Prediction, database side (docs/tutor/PREDICTION_PLAN.md option (a), switch `prediction`, lms-test only). Reads only, except the
// append-only calibration rows. No AI, no model training, no notifications: nothing here changes the tutor or what students see.
//   levelsFor           skill levels per learner: KT state (decayed), else the mastery record, else the class mean / L0 (wide)
//   itemsFromQuestions  an assessment's scored units: each question, or each rubric criterion, with points, skills, guess, difficulty
//   outcomeLinksFor     the outcome map's links (collection objective_outcome_links, read by name; missing or empty = no rollup)
//   freezePredictionSafely  at submit: the prediction from the state before this attempt, stored next to the attempt for calibration
//   classPrediction     the teacher view: per learner, per-skill and per-outcome level, the next assessment's score and range, warning
//   calibrationReport   MAE, bias and 80%-range coverage per assessment and per skill, against released results
import mongoose from 'mongoose';
import { randomUUID } from 'crypto';
import { engineV2 } from '../engineV2';
import { logger, serializeError } from '../../utils/logging';
import { AssessmentAttempt } from '../../models/AssessmentAttempt';
import { AssessmentVersion, type IQuestion } from '../../models/Assessment';
import { Assignment } from '../../models/Assignment';
import { KtMasteryState } from '../../models/KtLedger';
import { LearningObjective } from '../../models/LearningObjective';
import { StudentObjectiveMastery } from '../../models/StudentObjectiveMastery';
import { PredictionCalibration } from '../../models/PredictionCalibration';
import { ITEM_FORMAT_SEED } from '../../data/kt/itemFormats';
import { guessFor, KT_DEFAULTS } from '../kt/params';
import { formatOfQuestion } from '../kt/evidenceInputs';
import { ktMode } from '../kt/ktService';
import { questionPoints } from '../assessmentVersions';
import {
  DEFAULT_TARGET,
  ITEM_RATE,
  PREDICTION_MODEL_VERSION,
  calibrationStats,
  difficultyB,
  earlyWarning,
  itemRateLevel,
  levelFromKt,
  levelNoEvidence,
  outcomeLevel,
  predictScore,
  seedOf,
  skillRange,
  strengthOf,
  type CalibrationPair,
  type PredItem,
  type SkillLevel,
} from './predictMath';
import { OUTCOME_FRAMEWORK, candidateKeys, joinLinks, type ObjectiveKeyFields } from './outcomeKeys';

export const predictionOn = (): boolean => engineV2('prediction');

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const r1 = (x: number) => Math.round(x * 10) / 10;

// ------------------------------------------------------------------------------------------------ items

const FORMATS = new Map(ITEM_FORMAT_SEED.map((f) => [f.id, f]));

/** An assessment's scored units. A rubric question gives one unit per criterion (its points and its own objectiveIds, else the
 * question's); any other question one unit worth questionPoints. Units worth 0 points are left out. */
export function itemsFromQuestions(questions: Pick<IQuestion, 'id' | 'type' | 'options' | 'engine' | 'points' | 'rubric' | 'objectiveIds' | 'difficulty'>[]): PredItem[] {
  const out: PredItem[] = [];
  for (const q of questions ?? []) {
    const f = formatOfQuestion(q as never);
    const G = guessFor(FORMATS.get(f.format) ?? FORMATS.get('mcq'), f.options);
    const b = difficultyB(q.difficulty);
    const qSkills = [...new Set((q.objectiveIds ?? []).filter(Boolean))];
    const criteria = q.rubric?.criteria ?? [];
    if ((q.type === 'open-response' || (q.type === 'engine' && criteria.length)) && criteria.length) {
      for (const c of criteria) {
        const pts = Number(c.maxPoints) || 0;
        if (pts <= 0) continue;
        const cs = [...new Set((c.objectiveIds ?? []).filter(Boolean))];
        out.push({ key: `${q.id}#${c.id}`, questionId: q.id, criterionId: c.id, pts, skills: cs.length ? cs : qSkills, G: FORMATS.get('free_response')!.defaultGuess, b });
      }
      continue;
    }
    const pts = questionPoints(q as never);
    if (pts > 0) out.push({ key: q.id, questionId: q.id, pts, skills: qSkills, G, b });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ levels

type Levels = Map<string, Map<string, SkillLevel>>;

/**
 * Skill levels at date t for each learner and skill (plan §1): the KT state decayed to t when there is one; else the mastery record's
 * estimate with its evidence count; else, with classMean, the mean of the other learners' levels for that skill (m = 2); else the
 * skill's L0 (m = 2). Missing levels are filled for every requested skill.
 */
export async function levelsFor(studentIds: string[], skillIds: string[], t: Date, opts: { classMean?: boolean } = {}): Promise<Levels> {
  const out: Levels = new Map(studentIds.map((s) => [s, new Map()]));
  const skills = [...new Set(skillIds)].filter((s) => s && s !== ITEM_RATE);
  if (!studentIds.length || !skills.length) return out;
  const [kt, objectives] = await Promise.all([
    KtMasteryState.find({ learner_id: { $in: studentIds }, skill_id: { $in: skills } }).select('learner_id skill_id p_mastery l0 half_life last_evidence_at evidence_count').lean(),
    LearningObjective.find({ id: { $in: skills } }).select('id kt').lean(),
  ]);
  for (const r of kt) out.get(r.learner_id)?.set(r.skill_id, levelFromKt(r, t));
  const missingStudents = studentIds.filter((s) => skills.some((k) => !out.get(s)!.has(k)));
  if (missingStudents.length) {
    const rows = await StudentObjectiveMastery.find({ studentId: { $in: missingStudents }, objectiveId: { $in: skills }, masteryEstimate: { $ne: null } })
      .select('studentId objectiveId masteryEstimate evidenceCount').lean();
    for (const r of rows) {
      const m = out.get(r.studentId);
      if (m && !m.has(r.objectiveId) && typeof r.masteryEstimate === 'number') {
        const n = r.evidenceCount ?? 0;
        m.set(r.objectiveId, { p: Math.min(1, Math.max(0, r.masteryEstimate)), m: strengthOf(n), n, source: 'mastery' });
      }
    }
  }
  const l0Of = new Map(objectives.map((o) => [o.id, typeof o.kt?.L0 === 'number' ? o.kt.L0 : KT_DEFAULTS.L0]));
  for (const k of skills) {
    const known = studentIds.map((s) => out.get(s)!.get(k)).filter((x): x is SkillLevel => Boolean(x));
    const mean = opts.classMean && known.length ? known.reduce((a, x) => a + x.p, 0) / known.length : null;
    for (const s of studentIds) {
      const m = out.get(s)!;
      if (!m.has(k)) m.set(k, mean !== null ? levelNoEvidence(mean, 'class_mean') : levelNoEvidence(l0Of.get(k) ?? KT_DEFAULTS.L0, 'prior'));
    }
  }
  return out;
}

const isReleased = (a: { status?: string; gradingStatus?: string; score?: number | null; anonymised?: boolean }) =>
  a.status === 'submitted' && !a.anonymised && (a.gradingStatus === 'released' || (!a.gradingStatus && typeof a.score === 'number'));

/** The "no linked skill" level per learner: their smoothed right rate over the answers of their last 10 released attempts. */
async function itemRates(studentIds: string[], before?: Date): Promise<Map<string, SkillLevel>> {
  const rows = await AssessmentAttempt.find({ studentId: { $in: studentIds }, status: 'submitted', ...(before ? { submittedAt: { $lt: before } } : {}) })
    .sort({ submittedAt: -1 }).limit(Math.min(5000, studentIds.length * 10)).select('studentId status gradingStatus score anonymised answers.isCorrect').lean();
  const tally = new Map(studentIds.map((s) => [s, { right: 0, n: 0, attempts: 0 }]));
  for (const r of rows) {
    const t = tally.get(r.studentId);
    if (!t || t.attempts >= 10 || !isReleased(r as never)) continue;
    t.attempts += 1;
    for (const a of r.answers ?? []) { t.n += 1; if (a.isCorrect) t.right += 1; }
  }
  return new Map([...tally.entries()].map(([s, t]) => [s, itemRateLevel(t.right, t.n)]));
}

// ------------------------------------------------------------------------------------------------ outcome links

/**
 * Outcome code -> skills with raw weights, from the outcome map's collection read by name (the model is in another PR). A missing
 * or empty collection, or no link for these objectives, gives available = false or an empty map: the rollup is skipped.
 */
export async function outcomeLinksFor(objectives: ObjectiveKeyFields[]): Promise<{ available: boolean; byOutcome: Map<string, { skillId: string; weight: number }[]> }> {
  const none = { available: false, byOutcome: new Map<string, { skillId: string; weight: number }[]>() };
  try {
    const db = mongoose.connection.db;
    if (!db || !objectives.length) return none;
    const exists = await db.listCollections({ name: 'objective_outcome_links' }, { nameOnly: true }).toArray();
    if (!exists.length) return none;
    const keys = [...new Set(objectives.flatMap(candidateKeys))];
    const links = await db.collection('objective_outcome_links')
      .find({ framework: OUTCOME_FRAMEWORK, status: 'active', $or: [{ key: { $in: keys } }, { objectiveId: { $in: objectives.map((o) => o.id) } }] })
      .project({ _id: 0, key: 1, objectiveId: 1, outcomeCode: 1, weight: 1, status: 1 })
      .limit(5000).toArray();
    return { available: true, byOutcome: joinLinks(objectives, links as never) };
  } catch (error) {
    logger.warn('prediction_outcome_links_failed', { error: serializeError(error) });
    return none;
  }
}

// ------------------------------------------------------------------------------------------------ freeze at submit (calibration)

export interface FreezeArgs {
  attemptId: string;
  studentId: string;
  institutionId?: string;
  assessmentId: string;
  assessmentVersion?: number;
  assignmentId?: string;
  classId?: string;
  questions: IQuestion[];
  /** The attempt's start: the levels are decayed to it. */
  startedAt?: Date;
}

/**
 * Called on submit, after the attempt is claimed and BEFORE its answers are recorded as evidence, so the levels are the ones the
 * learner sat the assessment with. Writes one append-only row (once per attempt). Off: does nothing. Never throws.
 */
export async function freezePredictionSafely(a: FreezeArgs): Promise<boolean> {
  try {
    if (!predictionOn()) return false;
    const items = itemsFromQuestions(a.questions);
    if (!items.length) return false;
    const t = a.startedAt ? new Date(a.startedAt) : new Date();
    const skillIds = [...new Set(items.flatMap((i) => i.skills))];
    const levels = (await levelsFor([a.studentId], skillIds, t)).get(a.studentId) ?? new Map<string, SkillLevel>();
    if (items.some((i) => !i.skills.length)) levels.set(ITEM_RATE, (await itemRates([a.studentId], t)).get(a.studentId)!);
    const r = predictScore(items, levels, { seed: seedOf(`${a.studentId}|${a.assessmentId}`) });
    const sub = new Map(r.skillScores.map((s) => [s.skillId, s]));
    await PredictionCalibration.create({
      id: `pred_${randomUUID().replace(/-/g, '')}`,
      institutionId: a.institutionId,
      studentId: a.studentId,
      assessmentId: a.assessmentId,
      assessmentVersion: a.assessmentVersion,
      attemptId: a.attemptId,
      assignmentId: a.assignmentId,
      classId: a.classId,
      frozenAt: new Date(),
      levelsAt: t,
      modelVersion: PREDICTION_MODEL_VERSION,
      ktMode: ktMode(a.institutionId),
      predicted: r.predicted,
      low: r.low,
      high: r.high,
      expected: r.expected,
      maxPoints: r.maxPoints,
      items: items.map((i) => ({ key: i.key, questionId: i.questionId, ...(i.criterionId ? { criterionId: i.criterionId } : {}), pts: i.pts, q: r3(r.itemQ[i.key]), skills: i.skills.length ? i.skills : [ITEM_RATE] })),
      skills: [...levels.entries()].filter(([id]) => sub.has(id)).map(([id, l]) => {
        const rg = skillRange(l);
        const s = sub.get(id)!;
        return { skillId: id, p: r3(l.p), low: r3(rg.low), high: r3(rg.high), n: l.n, source: l.source, maxPoints: s.maxPoints, predicted: s.predicted, subLow: s.low, subHigh: s.high };
      }),
    });
    return true;
  } catch (error) {
    if ((error as { code?: number })?.code === 11000) return false; // already frozen for this attempt
    logger.warn('prediction_freeze_failed', { error: serializeError(error) });
    return false;
  }
}

// ------------------------------------------------------------------------------------------------ the teacher view

type ClassLike = { id: string; institutionId?: string; curriculumId?: string };

/** The class's released assignment to predict: the next one due (published, not yet due), else the most recent one. */
async function targetAssignment(cls: ClassLike, now: Date, assignmentId?: string) {
  const base = { classId: cls.id, ...(cls.institutionId ? { institutionId: cls.institutionId } : {}) };
  if (assignmentId) {
    const a = await Assignment.findOne({ ...base, id: assignmentId, state: { $in: ['published', 'closed'] } }).lean();
    return a ? { a, which: (new Date(a.dueAt) >= now ? 'upcoming' : 'recent') as 'upcoming' | 'recent' } : null;
  }
  const next = await Assignment.findOne({ ...base, state: 'published', dueAt: { $gte: now } }).sort({ dueAt: 1 }).lean();
  if (next) return { a: next, which: 'upcoming' as const };
  const last = await Assignment.findOne({ ...base, state: { $in: ['published', 'closed'] }, dueAt: { $lt: now } }).sort({ dueAt: -1 }).lean();
  return last ? { a: last, which: 'recent' as const } : null;
}

const MAX_SKILLS = 200;

/** Per learner: level per skill (and per outcome when the outcome map has links), the next assessment's score and range, warning. */
export async function classPrediction(cls: ClassLike, students: { id: string; name?: string }[], opts: { now?: Date; assignmentId?: string; target?: number } = {}) {
  const now = opts.now ?? new Date();
  const target = opts.target ?? DEFAULT_TARGET;
  const pick = await targetAssignment(cls, now, opts.assignmentId);
  const version = pick ? await AssessmentVersion.findOne({ assessmentId: pick.a.assessmentId, version: pick.a.assessmentVersion }).lean() : null;
  const items = version ? itemsFromQuestions(version.questions as IQuestion[]) : [];
  const eligible = pick?.a.studentIds?.length ? new Set(pick.a.studentIds) : null;
  const curriculumObjectives = cls.curriculumId
    ? await LearningObjective.find({ institutionId: cls.institutionId, curriculumId: cls.curriculumId, status: 'approved' }).sort({ code: 1 }).limit(MAX_SKILLS)
      .select('id code title description language translations curriculumKey level subjectKey').lean()
    : [];
  const itemSkills = [...new Set(items.flatMap((i) => i.skills))];
  const extra = itemSkills.filter((id) => !curriculumObjectives.some((o) => o.id === id));
  const extraObjectives = extra.length
    ? await LearningObjective.find({ id: { $in: extra }, ...(cls.institutionId ? { institutionId: cls.institutionId } : {}) }).select('id code title description language translations curriculumKey level subjectKey').lean()
    : [];
  const objectives = [...curriculumObjectives, ...extraObjectives] as unknown as (ObjectiveKeyFields & { code?: string })[];
  const codeOf = new Map(objectives.map((o) => [o.id, o.code ?? o.id]));
  const skillIds = [...new Set([...objectives.map((o) => o.id), ...itemSkills])];
  const ids = students.map((s) => s.id);
  const t = pick && pick.which === 'upcoming' ? new Date(Math.max(+now, +new Date(pick.a.opensAt ?? now))) : now;
  const [levels, links, rates] = await Promise.all([
    levelsFor(ids, skillIds, t, { classMean: true }),
    outcomeLinksFor(objectives),
    items.some((i) => !i.skills.length) ? itemRates(ids) : Promise.resolve(new Map<string, SkillLevel>()),
  ]);
  const rows = students.map((s) => {
    const lv = new Map(levels.get(s.id) ?? []);
    if (rates.has(s.id)) lv.set(ITEM_RATE, rates.get(s.id)!);
    const seed = seedOf(`${s.id}|${pick?.a.assessmentId ?? 'none'}`);
    const skills = skillIds
      .filter((k) => itemSkills.includes(k) || ['kt', 'mastery'].includes(lv.get(k)?.source ?? ''))
      .map((k) => { const r = skillRange(lv.get(k)!); return { objectiveId: k, code: codeOf.get(k) ?? k, p: r3(r.p), low: r3(r.low), high: r3(r.high), n: r.n, source: r.source }; });
    const outcomes = [...links.byOutcome.entries()].map(([code, ws]) => {
      const o = outcomeLevel(ws, lv, { seed });
      return { code, p: r3(o.p), low: r3(o.low), high: r3(o.high), skills: o.skills };
    });
    let prediction: Record<string, unknown> | null = null;
    let weakSkills: { objectiveId: string; code: string; pointsLost: number }[] = [];
    let weakOutcomes: { code: string; pointsLost: number }[] = [];
    if (items.length && (!eligible || eligible.has(s.id))) {
      const r = predictScore(items, lv, { seed, target });
      prediction = { predicted: r.predicted, low: r.low, high: r.high, expected: r.expected, maxPoints: r.maxPoints, warning: earlyWarning(r, target) };
      weakSkills = Object.entries(r.expectedLost).filter(([k]) => k !== ITEM_RATE).sort((a, b) => b[1] - a[1]).slice(0, 3)
        .map(([k, v]) => ({ objectiveId: k, code: codeOf.get(k) ?? k, pointsLost: r1(v) }));
      weakOutcomes = [...links.byOutcome.entries()]
        .map(([code, ws]) => ({ code, pointsLost: r1(ws.reduce((a, w) => a + (r.expectedLost[w.skillId] ?? 0) * Math.min(1, w.weight), 0)) }))
        .filter((x) => x.pointsLost > 0).sort((a, b) => b.pointsLost - a.pointsLost).slice(0, 3);
    }
    return { studentId: s.id, name: s.name ?? null, prediction, weakSkills, weakOutcomes, skills, outcomes };
  });
  const predicted = rows.map((r) => r.prediction).filter((p): p is Record<string, unknown> => Boolean(p));
  const count = (w: string) => predicted.filter((p) => p.warning === w).length;
  return {
    switch: 'prediction',
    modelVersion: PREDICTION_MODEL_VERSION,
    target,
    levelsAt: t,
    assessment: pick && version ? {
      assignmentId: pick.a.id, assessmentId: pick.a.assessmentId, title: pick.a.title, dueAt: pick.a.dueAt, which: pick.which,
      items: items.length, itemsWithoutSkill: items.filter((i) => !i.skills.length).length, maxPoints: items.reduce((a, i) => a + i.pts, 0),
    } : null,
    outcomeLinks: links.available && links.byOutcome.size ? 'available' : 'none',
    summary: {
      learners: rows.length,
      predicted: predicted.length,
      onTrack: count('on_track'),
      headingBelow: count('heading_below'),
      clearlyBelow: count('clearly_below'),
      averagePredicted: predicted.length ? r1(predicted.reduce((a, p) => a + (p.predicted as number), 0) / predicted.length) : null,
    },
    students: rows,
  };
}

// ------------------------------------------------------------------------------------------------ calibration report

type AttemptLean = {
  id: string; studentId: string; status?: string; gradingStatus?: string; score?: number | null; anonymised?: boolean; submittedAt?: Date;
  answers?: { questionId: string; points?: number | null; maxPoints?: number; isCorrect?: boolean; criterionScores?: { criterionId: string; points: number }[] }[];
};

/** Points earned on each predicted unit, from the released attempt (criterion scores for rubric units). */
export function actualOf(items: { key: string; questionId: string; criterionId?: string; pts: number; skills: string[] }[], attempt: Pick<AttemptLean, 'answers'>) {
  const byQ = new Map((attempt.answers ?? []).map((a) => [a.questionId, a]));
  let got = 0;
  let max = 0;
  const perSkill = new Map<string, { got: number; max: number }>();
  for (const it of items) {
    const a = byQ.get(it.questionId);
    let g = 0;
    if (a) {
      const frac = typeof a.points === 'number' && a.maxPoints ? a.points / a.maxPoints : a.isCorrect ? 1 : 0;
      if (it.criterionId) {
        const cs = a.criterionScores?.find((c) => c.criterionId === it.criterionId);
        g = cs && typeof cs.points === 'number' ? cs.points : frac * it.pts;
      } else g = frac * it.pts;
    }
    g = Math.min(it.pts, Math.max(0, g));
    got += g;
    max += it.pts;
    for (const s of it.skills) { const p = perSkill.get(s) ?? { got: 0, max: 0 }; p.got += g; p.max += it.pts; perSkill.set(s, p); }
  }
  return { percent: max > 0 ? (100 * got) / max : null, perSkill };
}

/** MAE, bias and coverage overall, per assessment and per skill, plus the baseline (mean of the learner's last 3 released scores).
 * Counts and rates only: no learner ids. Rows whose attempt is not released yet are counted as pending. */
export async function calibrationReport(opts: { institutionId?: string; limit?: number } = {}) {
  const limit = Math.min(20000, Math.max(1, opts.limit ?? 5000));
  const rows = await PredictionCalibration.find(opts.institutionId ? { institutionId: opts.institutionId } : {}).sort({ frozenAt: -1 }).limit(limit).lean();
  const attempts = rows.length
    ? await AssessmentAttempt.find({ id: { $in: rows.map((r) => r.attemptId) } })
      .select('id studentId status gradingStatus score anonymised submittedAt answers.questionId answers.points answers.maxPoints answers.isCorrect answers.criterionScores').lean() as unknown as AttemptLean[]
    : [];
  const byId = new Map(attempts.map((a) => [a.id, a]));
  const students = [...new Set(rows.map((r) => r.studentId))];
  const history = students.length
    ? await AssessmentAttempt.find({ studentId: { $in: students }, status: 'submitted' }).select('id studentId status gradingStatus score anonymised submittedAt').sort({ submittedAt: 1 }).limit(50000).lean() as unknown as AttemptLean[]
    : [];
  const histOf = new Map<string, AttemptLean[]>();
  for (const h of history) if (isReleased(h as never)) histOf.set(h.studentId, [...(histOf.get(h.studentId) ?? []), h]);
  const overall: CalibrationPair[] = [];
  const baseline: { err: number }[] = [];
  const perAssessment = new Map<string, CalibrationPair[]>();
  const perSkill = new Map<string, CalibrationPair[]>();
  let pending = 0;
  for (const r of rows) {
    const a = byId.get(r.attemptId);
    if (!a || !isReleased(a as never)) { pending += 1; continue; }
    const act = actualOf(r.items, a);
    if (act.percent === null) continue;
    const pair = { predicted: r.predicted, low: r.low, high: r.high, actual: act.percent };
    overall.push(pair);
    perAssessment.set(r.assessmentId, [...(perAssessment.get(r.assessmentId) ?? []), pair]);
    for (const s of r.skills) {
      const got = act.perSkill.get(s.skillId);
      if (!got || !(got.max > 0)) continue;
      perSkill.set(s.skillId, [...(perSkill.get(s.skillId) ?? []), { predicted: s.predicted, low: s.subLow, high: s.subHigh, actual: (100 * got.got) / got.max }]);
    }
    const prev = (histOf.get(r.studentId) ?? []).filter((h) => h.id !== a.id && h.submittedAt && a.submittedAt && +new Date(h.submittedAt) < +new Date(a.submittedAt) && typeof h.score === 'number').slice(-3);
    if (prev.length) baseline.push({ err: Math.abs(act.percent - prev.reduce((x, h) => x + (h.score as number), 0) / prev.length) });
  }
  return {
    institutionId: opts.institutionId ?? null,
    modelVersion: PREDICTION_MODEL_VERSION,
    rows: rows.length,
    scored: overall.length,
    pending,
    overall: { ...calibrationStats(overall), baselineMae: baseline.length ? r3(baseline.reduce((x, b) => x + b.err, 0) / baseline.length) : null, baselineN: baseline.length },
    byAssessment: [...perAssessment.entries()].map(([assessmentId, p]) => ({ assessmentId, ...calibrationStats(p) })).sort((x, y) => y.n - x.n),
    bySkill: [...perSkill.entries()].map(([skillId, p]) => ({ skillId, ...calibrationStats(p) })).sort((x, y) => y.n - x.n),
  };
}
