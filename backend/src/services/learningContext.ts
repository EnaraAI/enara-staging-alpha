import { randomUUID } from 'crypto';
import { LearningEvent } from '../models/LearningEvent';
import { LearningEvidence } from '../models/LearningEvidence';
import { LearningObjective } from '../models/LearningObjective';
import { ObjectiveRetentionState } from '../models/ObjectiveRetentionState';
import { Curriculum } from '../models/Curriculum';
import { PedagogicalDecision } from '../models/PedagogicalDecision';
import { Student } from '../models/Student';
import { Institution } from '../models/Institution';
import { ageFromBirthDate, loadTrustedAgeBand } from './languageTeachingContext';
import { QUICK_CHECK_PLAN_LINE, allowedMain, quickCheckActive, planLesson, progressFromHistory, quickCheckSignals, reviewOpener, shapeLines, stageNow, type LessonPlan, type PlannerSignals, type StageProgress } from './lessonPlanner';
import { L1_TRANSFER_CODES } from './languageLearningState';
import { recordL1Transfer } from './misconceptionRules';
import { kidsPackOn, ladContentFor, ladLines, lessonFor, loadKidsPack } from './kidsPack';
import { StudentMisconception } from '../models/StudentMisconception';
import { StudentObjectiveMastery } from '../models/StudentObjectiveMastery';
import type { TeachingMeta } from '../models/TutorMessage';
import { logger, serializeError } from '../utils/logging';
import { applicationGapFrom, examContextFor } from './assessmentEvidenceContext';
import { isAdultSchool, isFeatureEnabled, isShadowMode } from './featureFlags';
import { engineV2 } from './engineV2';
import { errorsForTutor, withoutObjectives } from './errorsToWorkOn';
import { bestMethodFor, learnerBrief, memoryLines } from './learnerMemory';
import { PEDAGOGY_PLAN_VERSION, selectTeachingPlan, belowB1, type PlanInput, type TeachingPlan } from './pedagogyPolicy';
import { REGISTRY_VERSION, STRATEGY_BY_ID } from './strategyRegistry';
import { ktMode } from './kt/ktService';
import { sessionPlan, subjectOf, type KtSessionPlan } from './kt/session';
import { ktTuning } from './kt/config';
import { banditShadowHook } from './methodBanditShadow';

// The level used for adult learners: above every method's minimum grade, and
// past the age where game-style motivation is chosen.
export const ADULT_GRADE_LEVEL = 18;

const MET = new Set(['proficient', 'mastered']);
const INDEPENDENT = new Set(['independent_assessment', 'diagnostic', 'retention_review', 'teacher_verified']);
export const STATUS_WORDS: Record<string, string> = {
  not_assessed: 'not assessed yet',
  emerging: 'emerging (little understanding shown so far)',
  developing: 'developing (partly understood)',
  proficient: 'proficient (mostly secure)',
  mastered: 'mastered',
};
const READINESS: Record<string, string> = {
  not_assessed: 'unknown: find the starting point with a few short questions',
  emerging: 'lower: simpler words, concrete examples, small steps, frequent checks',
  developing: 'at level: standard pace, hints only when errors appear',
  proficient: 'higher: fewer scaffolds, harder variants, extension questions',
  mastered: 'higher: extension and transfer; ask them to explain it as if teaching',
};
// The mastery estimate must rise by more than this after a plan for the plan to
// count as having moved the evidence (mastery-v1 estimates are 0-1).
const IMPROVEMENT_MARGIN = 0.05;
const DISENGAGED_DAYS = 7;

export interface ObjectiveContext {
  decision: TeachingPlan & { id?: string };
  // The objective's mastery status from the evidence model (read-only).
  masteryStatus?: string;
  prompt: string;
  teaching: TeachingMeta;
  // TRACK 2: the objective's code (an outcome id such as EN-F-A2-GR-some-any selects the rule-bank entry). Not stored.
  objectiveCode?: string;
  // planner2: the lesson shape and this turn's stage (code-set); quickCheck = inside the opening 3-item check.
  lessonStage?: { shape: string; stage: string; quickCheck: boolean; ladContent?: boolean };
  /** workOn: the errors in this turn's brief and, server-side only, their assessment question texts (the reply guard removes them). Not stored. */
  workOn?: { errorIds: string[]; objectiveIds: string[]; guardTexts: string[] };
  /** Knowledge tracing (KT_ENGINE on for the school): what the session plan decided for this turn. Not stored. */
  kt?: { current: string | null; review: string[]; reviewNow: boolean; mastered: boolean; needsConfirmation: boolean; stuck: boolean; stepBackTo: string | null };
  /** Learning method 5 (loadCaps): this turn's reply is checked against the load caps (child or EAL learner, target below 0.8). Not stored. */
  loadCaps?: boolean;
}

export type Channel = 'chat' | 'stream' | 'voice' | 'intervention';

// Builds the tutor context for one student and objective: the target, a short
// evidence summary, possible misconceptions (labelled as possibilities), weak
// prerequisites and the teaching plan (ped-v2: a primary method with supporting
// methods from the 23-method registry). Only what the turn needs; no history
// dump. Returns null when adaptive pedagogy is off for the school or anything
// fails, so ordinary tutoring carries on without it.
export async function buildObjectiveContext(params: {
  institutionId?: string;
  studentId: string;
  objectiveId: string;
  interventionId?: string;
  tutorSessionId?: string;
  teacherStrategyId?: string;
  // Record the decision (when the plan differs from the last one for this session).
  record?: boolean;
  channel?: Channel;
  objectiveResolution?: string;
  // Voice: spoken replies need a shorter plan.
  compact?: boolean;
  // planner2: this session's turns with their language-turn evidence, so code (not the model) sets the lesson stage.
  history?: { role: string; languageTurn?: unknown }[];
  // planner2 (amendment C): the code grade of the learner's message in this turn.
  currentVerdict?: string | null;
  /** planner2c: the learner's message in this turn (a repeat of an answer already graded wrong counts as wrong now). */
  currentMessage?: string;
}): Promise<ObjectiveContext | null> {
  try {
    if (!(await isFeatureEnabled(params.institutionId, 'adaptive_pedagogy_enabled'))) return null;
    // Shadow mode: the student's tutoring stays unchanged.
    if (await isShadowMode(params.institutionId)) return null;
    // A teacher-assigned intervention's strategy takes priority.
    let teacherStrategyId = params.teacherStrategyId;
    if (!teacherStrategyId && params.interventionId) {
      const { LearningIntervention } = await import('../models/LearningIntervention');
      const intervention = await LearningIntervention.findOne({ id: params.interventionId, studentId: params.studentId }).lean();
      if (intervention?.assignedBy === 'teacher' && intervention.strategyId) teacherStrategyId = intervention.strategyId;
    }
    const objective = await LearningObjective.findOne({ id: params.objectiveId, institutionId: params.institutionId, status: 'approved' }).lean();
    if (!objective) return null;
    const ids = [objective.id, ...objective.prerequisiteObjectiveIds];
    const related = objective.courseId
      ? LearningObjective.find({ institutionId: params.institutionId, courseId: objective.courseId, status: 'approved', id: { $ne: objective.id } }).select('id').limit(200).lean()
      : Promise.resolve([] as { id: string }[]);
    const [states, prereqs, misconceptions, recentEvidence, decisions, retention, student, lastActivity, relatedObjectives] = await Promise.all([
      StudentObjectiveMastery.find({ studentId: params.studentId, objectiveId: { $in: ids } }).lean(),
      LearningObjective.find({ id: { $in: objective.prerequisiteObjectiveIds }, status: 'approved' }).select('id code title').lean(),
      StudentMisconception.find({ studentId: params.studentId, objectiveId: objective.id, status: { $in: ['suspected', 'confirmed'] } }).lean(),
      LearningEvidence.find({ studentId: params.studentId, objectiveId: objective.id, invalidatedAt: { $exists: false } })
        .sort({ occurredAt: -1 })
        .limit(10)
        .select('id result evidenceType occurredAt normalizedScore sourceEventId')
        .lean(),
      PedagogicalDecision.find({ studentId: params.studentId, objectiveId: objective.id }).sort({ at: -1 }).limit(10).lean(),
      ObjectiveRetentionState.findOne({ studentId: params.studentId, objectiveId: objective.id }).lean(),
      Student.findOne({ id: params.studentId }).select(engineV2('planner2') ? 'grade +birthDate learningGoal' : 'grade').lean(),
      LearningEvent.findOne({ studentId: params.studentId, at: { $lt: new Date(Date.now() - 60_000) } }).sort({ at: -1 }).select('at').lean(),
      related,
    ]);
    const stateOf = new Map(states.map((s) => [s.objectiveId, s]));
    const mine = stateOf.get(objective.id);
    const weak = prereqs.filter((p) => !MET.has(stateOf.get(p.id)?.masteryStatus ?? 'not_assessed') && (stateOf.get(p.id)?.evidenceCount ?? 0) > 0);
    const estimate = mine?.masteryEstimate ?? null;

    // Did the evidence move after each earlier plan? Only decisions that stored
    // the estimate at the time can be judged; older ones stay "unknown".
    const previous = decisions[0];
    const newEvidenceSince = Boolean(previous && recentEvidence.some((e) => e.occurredAt > previous.at));
    const improvedSince = (d: (typeof decisions)[number], now: number | null) =>
      typeof d.masteryAtDecision === 'number' && typeof now === 'number' ? now > d.masteryAtDecision + IMPROVEMENT_MARGIN : undefined;
    // A plan counts as "tried without improvement" only if assessed evidence
    // arrived after it (before the next plan, or until now) and the estimate did
    // not rise. With no evidence in between, its effect is unknown, not "none":
    // consecutive plans in different sessions must not trigger a switch (live
    // check P21, Socratic -> Mastery without new evidence).
    const evidenceBetween = (from: Date, to: Date | undefined) => recentEvidence.some((e) => e.occurredAt > from && (!to || e.occurredAt <= to));
    const tried = new Set<string>();
    for (let i = 0; i < decisions.length; i++) {
      const nextAt = i === 0 ? undefined : decisions[i - 1].at;
      if (!evidenceBetween(decisions[i].at, nextAt)) continue;
      const later = i === 0 ? estimate : decisions[i - 1].masteryAtDecision ?? null;
      if (improvedSince(decisions[i], later) === false) tried.add(decisions[i].strategyId);
    }
    const retentionLapsed = Boolean(
      retention?.lastFailedRetrievalAt && (!retention.lastSuccessfulRetrievalAt || retention.lastFailedRetrievalAt > retention.lastSuccessfulRetrievalAt),
    );
    // Recall vs application, only from questions whose author set a cognitive level.
    const exam = await examContextFor(recentEvidence.filter((e) => INDEPENDENT.has(e.evidenceType)));
    const applicationGap = applicationGapFrom(
      recentEvidence.map((e) => ({ score: e.normalizedScore, level: exam.get(e.id)?.cognitiveLevel, at: e.occurredAt })),
    );
    // Subject: from the assessed questions, else the curriculum's name.
    const subject =
      recentEvidence.map((e) => exam.get(e.id)?.subject).find(Boolean) ??
      (objective.curriculumId ? (await Curriculum.findOne({ id: objective.curriculumId }).select('name').lean())?.name : undefined);
    const gradeMatch = /(\d{1,2})/.exec(student?.grade ?? '');
    // Adult education schools: every student is taught as an adult.
    const adult = await isAdultSchool(params.institutionId);
    const input: PlanInput = {
      objectiveId: objective.id,
      masteryStatus: mine?.masteryStatus ?? 'not_assessed',
      masteryEstimate: estimate,
      evidenceStrength: mine?.evidenceStrength ?? 'none',
      weakPrerequisiteIds: weak.map((w) => w.id),
      misconceptions: misconceptions.map((m) => ({ id: m.id, category: m.category, status: m.status })),
      supportingEvidenceIds: recentEvidence.map((e) => e.id),
      recentResults: recentEvidence.filter((e) => INDEPENDENT.has(e.evidenceType)).map((e) => e.result),
      retention: retention ? { due: Boolean(retention.nextReviewAt && retention.nextReviewAt <= new Date()), lapsed: retentionLapsed } : undefined,
      applicationGap,
      previous: previous ? { primary: previous.strategyId, newEvidenceSince, improved: newEvidenceSince ? improvedSince(previous, estimate) : undefined } : undefined,
      triedWithoutImprovement: [...tried],
      teacherStrategyId,
      gradeLevel: adult ? ADULT_GRADE_LEVEL : gradeMatch ? Number(gradeMatch[1]) : undefined,
      disengaged: lastActivity ? Date.now() - new Date(lastActivity.at).getTime() > DISENGAGED_DAYS * 86_400_000 : false,
      subject,
      ...(engineV2('levelExplicit') && objective.curriculumId && belowB1((await Curriculum.findOne({ id: objective.curriculumId }).select('level').lean())?.level) ? { belowB1: true } : {}),
      // methodSelect (TRACK 2, M6/M7): the trusted age band (under 13: story/game support) and a vocabulary outcome; the same resolver as the language engine.
      ...(engineV2('methodSelect') ? {
        ageBand: (await loadTrustedAgeBand({ institutionId: params.institutionId, studentId: params.studentId, learningSettings: params.institutionId ? (await Institution.findOne({ id: params.institutionId }).select('learningSettings').lean() as { learningSettings?: unknown } | null)?.learningSettings : undefined })).band,
        ...(/-VO-/.test(String(objective.code ?? '')) ? { vocabulary: true } : {}),
      } : {}),
      relatedSecureObjectives: relatedObjectives.length
        ? await StudentObjectiveMastery.countDocuments({ studentId: params.studentId, objectiveId: { $in: relatedObjectives.map((o) => o.id) }, masteryStatus: { $in: [...MET] } })
        : 0,
    };
    // Knowledge tracing on (plan §3): the session plan (cached per tutor session) decides review first, next skill, move on and stuck.
    // One source of "due": the BKT state replaces ret-v1's objective schedule. Stuck: the last method counts as tried without
    // improvement (so the next-best method is chosen) and the weak prerequisites are stepped back to.
    let kt: KtSessionPlan | null = null;
    if (ktMode(params.institutionId) === 'on') {
      kt = await sessionPlan({ learnerId: params.studentId, institutionId: params.institutionId, subjectId: subjectOf(objective), goalSkillId: objective.id, turnBudget: ktTuning().sessionTurns, cacheKey: params.tutorSessionId ? `kt:${params.tutorSessionId}` : undefined })
        .catch((error) => { logger.warn('kt_session_plan_failed', { error: serializeError(error) }); return null; });
      if (kt) {
        input.retention = { due: kt.skills.find((x) => x.skillId === objective.id)?.status === 'due', lapsed: false };
        const stuck = kt.stuck.find((x) => x.skillId === objective.id);
        if (stuck) {
          if (previous?.strategyId) input.triedWithoutImprovement = [...new Set([...input.triedWithoutImprovement, previous.strategyId])];
          const extra = prereqs.filter((pq) => stuck.weakPrerequisites.includes(pq.id) && !weak.some((w) => w.id === pq.id));
          weak.push(...extra);
          input.weakPrerequisiteIds = weak.map((w) => w.id);
        }
      }
    }
    // methodFromEvidence: the method that clearly worked for this learner before (their own sessions; cached; off: nothing).
    if (engineV2('methodFromEvidence') && params.studentId) { const m = await bestMethodFor(params.studentId); if (m) input.evidenceMethod = m; }
    // workOn (learner memory phase 1): errors from released assessments open the session (gated in errorsToWorkOn.ts). Off: nothing.
    let workOn = engineV2('workOn')
      ? await errorsForTutor({ studentId: params.studentId, institutionId: params.institutionId, courseId: objective.courseId ? String(objective.courseId) : undefined,
        child: (input.ageBand ?? (await loadTrustedAgeBand({ institutionId: params.institutionId, studentId: params.studentId, learningSettings: params.institutionId ? (await Institution.findOne({ id: params.institutionId }).select('learningSettings').lean() as { learningSettings?: unknown } | null)?.learningSettings : undefined })).band) === 'child' })
      : null;
    // Learning method 2 (ktReviewSource): with KT on, KT's review list is the one the tutor sees; error reviews on a skill KT
    // reviews this session leave the prompt (they keep recording).
    if (kt && workOn && ktTuning().ktReviewSource) workOn = withoutObjectives(workOn, kt.review.slice(0, kt.reviewTurns).map((r) => r.skillId));
    const firstTurn = !(params.history ?? []).some((t) => t.role === 'assistant');
    if (workOn && firstTurn) input.reviewOpening = true; // the review opener (S1 / M3) at the session start
    // Learner memory phases 2-3 (sessionMemory / learnerProfile; off: nothing): last session, profile effects, a long break.
    const memory = engineV2('sessionMemory') || engineV2('learnerProfile')
      ? await memoryLines({ studentId: params.studentId, sessionId: params.tutorSessionId, courseId: objective.courseId ? String(objective.courseId) : undefined, firstTurn })
      : { lines: [] as string[], reviewOpening: false };
    if (memory.reviewOpening && firstTurn) input.reviewOpening = true;
    // reviewFirst (REVIEW_FIRST_PLAN): with spaced reviews due, the session opens with them, so the last session's "Start here" step waits.
    if (engineV2('reviewFirst') && engineV2('spacedReview') && firstTurn && workOn?.items.length) memory.lines = memory.lines.map((l) => l.replace(/ Start here: [^.]*\./, ''));
    // planner2: lesson shape first, then the main method inside it (lessonPlanner.ts). Off: ped-v2 unchanged.
    let lesson: LessonPlan | undefined;
    let progress: StageProgress | undefined;
    let plannerSignals: PlannerSignals | undefined; // methodBandit (shadow): the shape's allowedMain gate
    if (engineV2('planner2')) {
      const level = objective.curriculumId ? (await Curriculum.findOne({ id: objective.curriculumId }).select('level').lean())?.level : undefined;
      const ageBand = input.ageBand ?? (await loadTrustedAgeBand({ institutionId: params.institutionId, studentId: params.studentId, learningSettings: params.institutionId ? (await Institution.findOne({ id: params.institutionId }).select('learningSettings').lean() as { learningSettings?: unknown } | null)?.learningSettings : undefined })).band;
      const goal = (student as { learningGoal?: string } | null)?.learningGoal;
      const signals: PlannerSignals = {
        ageBand,
        ageYears: ageFromBirthDate((student as { birthDate?: Date } | null)?.birthDate, new Date()),
        level: typeof level === 'string' ? level : undefined,
        goal: goal === 'work' || goal === 'exam' || goal === 'daily' || goal === 'school' ? goal : undefined,
        reviewDue: input.retention?.due,
        ladContent: ladContentFor(objective.code ? String(objective.code) : undefined, objective.title),
      };
      // Arabic-transfer errors graded in this session (2 or more) -> a suspected l1_transfer error for this objective.
      const l1 = (params.history ?? []).flatMap((t) => {
        const code = t.role === 'assistant' ? (t.languageTurn as { diagnosis?: string } | null | undefined)?.diagnosis : undefined;
        return code && (L1_TRANSFER_CODES as string[]).includes(code) ? [code] : [];
      });
      if (l1.length >= 2) {
        if (!input.misconceptions.some((m) => m.category === 'l1_transfer')) input.misconceptions = [{ id: `l1-session-${objective.id}`, category: 'l1_transfer', status: 'suspected' }, ...input.misconceptions];
        if (params.record) await recordL1Transfer({ institutionId: params.institutionId, studentId: params.studentId, objectiveId: objective.id, codes: l1 });
      }
      // switchMove: the session's most repeated error code (codes only).
      const codes = (params.history ?? []).flatMap((t) => { const lt = t.role === 'assistant' ? (t.languageTurn as { diagnosis?: string; liveError?: string } | null | undefined) : undefined; const c = lt?.diagnosis ?? lt?.liveError; return c ? [c] : []; });
      const tally = new Map<string, number>(); for (const c of codes) tally.set(c, (tally.get(c) ?? 0) + 1);
      const top = [...tally.entries()].sort((x, y) => y[1] - x[1])[0];
      if (top && top[1] >= 2) signals.repeatedError = { code: top[0], count: top[1] };
      progress = params.history ? progressFromHistory(params.history, { verdict: params.currentVerdict, message: params.currentMessage }) : undefined;
      const opener = reviewOpener(signals, input);
      plannerSignals = signals;
      lesson = planLesson(input, { ...signals, ...quickCheckSignals(signals, progress, opener) });
    }
    const plan = lesson ? lesson.plan : selectTeachingPlan(input);
    const primary = STRATEGY_BY_ID.get(plan.primary)!;
    const target = plan.targetObjectiveId === objective.id ? objective : weak.find((w) => w.id === plan.targetObjectiveId);

    let id: string | undefined;
    if (params.record) {
      const lastForSession = params.tutorSessionId
        ? await PedagogicalDecision.findOne({ tutorSessionId: params.tutorSessionId }).sort({ at: -1 }).lean()
        : null;
      const same =
        lastForSession &&
        lastForSession.strategyId === plan.primary &&
        (lastForSession.supportingStrategyIds ?? []).join() === plan.supporting.join() &&
        (lastForSession.reinforcementStrategyId ?? '') === (plan.reinforcement ?? '') &&
        lastForSession.objectiveId === objective.id &&
        (lastForSession.lessonShape ?? '') === (lesson?.shape ?? '') &&
        (lastForSession.shapeRule ?? '') === (lesson?.shapeRule ?? '');
      if (!same) {
        id = `pd-${randomUUID()}`;
        await PedagogicalDecision.create({
          id,
          institutionId: params.institutionId,
          studentId: params.studentId,
          objectiveId: objective.id,
          targetObjectiveId: plan.targetObjectiveId,
          strategyId: plan.primary,
          strategyVersion: primary.version,
          previousStrategyId: previous?.strategyId,
          reasonCodes: plan.reasonCodes,
          supportingEvidenceIds: plan.supportingEvidenceIds,
          misconceptionIds: misconceptions.map((m) => m.id),
          requiresReassessment: plan.requiresReassessment,
          decisionVersion: plan.decisionVersion,
          interventionId: params.interventionId,
          tutorSessionId: params.tutorSessionId,
          at: new Date(),
          supportingStrategyIds: plan.supporting,
          reinforcementStrategyId: plan.reinforcement,
          modifierIds: plan.modifiers,
          registryVersion: plan.registryVersion,
          gap: plan.gap,
          expectedOutcome: plan.expectedOutcome,
          switchWhen: plan.switchWhen,
          confidence: plan.confidence,
          limitations: plan.limitations,
          objectiveResolution: params.objectiveResolution ?? 'session',
          channel: params.channel,
          masteryAtDecision: estimate,
          masteryStatusAtDecision: mine?.masteryStatus ?? 'not_assessed',
          ...(lesson ? { lessonShape: lesson.shape, shapeRule: lesson.shapeRule, methodRule: lesson.methodRule, plannerVersion: lesson.plannerVersion, explanation: lesson.explanation } : {}),
        });
        // methodBandit (owner approved 18 Dec 2026, shadow only; docs/tutor/METHOD_BANDIT_PLAN.md): log what the bandit WOULD pick
        // next to the rules' pick for a soft rule. Codes only; the plan above is never changed; never throws (it logs its own failures).
        if (engineV2('methodBandit')) {
          try {
            const shape = lesson?.shape;
            const teacher = input.teacherStrategyId;
            const sig = plannerSignals;
            await banditShadowHook({
              institutionId: params.institutionId,
              studentId: params.studentId,
              objectiveId: objective.id,
              decisionId: id,
              tutorSessionId: params.tutorSessionId,
              input,
              taughtPrimary: plan.primary,
              ruleId: lesson?.methodRule,
              allowPrimary: shape && sig ? (m) => allowedMain(m, shape, sig, teacher) : undefined,
              hardOverride: plan.reasonCodes.some((r) => r.startsWith('SWITCH_MOVE:')) || Boolean(kt?.stuck.some((x) => x.skillId === objective.id)),
              ctx: {
                subject: input.subject,
                ageBand: plannerSignals?.ageBand ?? input.ageBand,
                level: plannerSignals?.level,
                belowB1: input.belowB1,
                shape,
                masteryStatus: input.masteryStatus,
                masteryEstimate: estimate,
                misconceptionCategories: input.misconceptions.map((m) => m.category),
                weakPrereq: input.weakPrerequisiteIds.length > 0,
                firstTurn,
                openErrors: workOn ? workOn.items.length : undefined,
                objectiveResolution: params.objectiveResolution ?? 'session',
                ktP: kt?.skills.find((x) => x.skillId === objective.id)?.p,
              },
            });
          } catch (error) {
            logger.warn('method_bandit_hook_failed', { error: serializeError(error) });
          }
        }
      } else {
        id = lastForSession.id;
      }
    }

    // Learning method 5 (loadCaps): with KT on, a child or EAL learner on a target below P 0.8 gets light replies (the caps ease above it).
    let loadCaps = false;
    if (engineV2('loadCaps') && kt && (kt.skills.find((x) => x.skillId === objective.id)?.p ?? 0) < LOAD_EASE_AT) {
      const school = params.institutionId ? (await Institution.findOne({ id: params.institutionId }).select('learningSettings').lean() as { learningSettings?: { ealLearners?: boolean } } | null) : null;
      const eal = school?.learningSettings?.ealLearners === true || (objective.curriculumId ? belowA2((await Curriculum.findOne({ id: objective.curriculumId }).select('level').lean())?.level) : false);
      loadCaps = eal || (input.ageBand ?? (await loadTrustedAgeBand({ institutionId: params.institutionId, studentId: params.studentId, learningSettings: school?.learningSettings })).band) === 'child';
    }
    const status = mine?.masteryStatus ?? 'not_assessed';
    // Self-evolving loop 3 (switch explainReuse): an explanation card a teacher at this school approved, when this session's pick is one.
    const cardLines = await (await import('./selfEvolve/explainCards')).cardLineFor({ institutionId: params.institutionId, studentId: params.studentId, sessionId: params.tutorSessionId, objective: objective as never });
    const lines = [
      'Learning focus for this conversation (from the school\'s learning records; use it, don\'t recite it):',
      `- Target objective: ${objective.code} "${objective.title}". Status: ${STATUS_WORDS[status]}.`,
      recentEvidence.length
        ? `- Recent assessed answers on it: ${recentEvidence.filter((e) => e.result === 'correct').length} of ${recentEvidence.length} correct.`
        : '- No assessed answers on it yet.',
      ...weak.map((w) => `- Prerequisite not secure yet: ${w.code} "${w.title}".`),
      ...misconceptions.map((m) => `- Possible misconception (${m.status === 'confirmed' ? 'confirmed by a teacher' : 'not confirmed'}): ${m.description}`),
      ...cardLines,
      ...(engineV2('sessionMemory') ? learnerBrief([workOn?.lines ?? [], memory.lines]) : [...(workOn?.lines ?? []), ...memory.lines]),
      // Another opener already runs this session (planner2's lesson shape, or a review opener): the KT recall opener stays silent.
      ...(loadCaps ? [KT_LOAD_LINE] : []),
      ...(kt ? ktLines(kt, objective.id, (params.history ?? []).filter((t) => t.role === 'assistant').length, { otherOpener: Boolean(lesson) || Boolean(input.reviewOpening), gradeLevel: input.gradeLevel }) : []),
      ...(quickCheckActive(lesson) ? [QUICK_CHECK_PLAN_LINE] : planLines(plan, target && target.id !== objective.id ? `${target.code} "${target.title}"` : undefined, status, params.compact)),
      ...(lesson ? shapeLines(lesson, progress ? stageNow(lesson, progress) : undefined) : []),
      // kidsPack: the listen-and-do content for this stage (code picks it; the model says it).
      ...(lesson?.shape === 'LAD' && kidsPackOn() ? ladLines((() => { const d = loadKidsPack(); return d ? lessonFor(d, objective.code ? String(objective.code) : undefined, objective.title) : undefined; })(), progress ? stageNow(lesson, progress) : lesson.startStage, progress?.tries ?? 0) : []),
      '- Assessment integrity: never give the answers to the student\'s assessment or quick-check questions. If they paste one, teach the method with a different example.',
      plan.requiresReassessment
        ? '- When they seem ready, suggest a quick check to confirm (practice with you does not count as proof of understanding).'
        : '- They have mastered this; keep practice short and suggest moving on.',
    ];
    const teaching: TeachingMeta = {
      decisionId: id,
      objectiveId: objective.id,
      objectiveResolution: params.objectiveResolution ?? 'session',
      primary: plan.primary,
      supporting: plan.supporting,
      reinforcement: plan.reinforcement,
      modifiers: plan.modifiers,
      reasonCodes: plan.reasonCodes,
      primaryVersion: primary.version,
      decisionVersion: plan.decisionVersion,
      registryVersion: plan.registryVersion,
      ...(lesson ? { lessonShape: lesson.shape, shapeRule: lesson.shapeRule, methodRule: lesson.methodRule, plannerVersion: lesson.plannerVersion, explanation: lesson.explanation } : {}),
    };
    const lessonStage = lesson ? { shape: lesson.shape, stage: progress ? stageNow(lesson, progress) : lesson.startStage, quickCheck: lesson.shapeRule === 'S4q', ...(lesson.shape === 'LAD' && ladContentFor(objective.code ? String(objective.code) : undefined, objective.title) ? { ladContent: true } : {}) } : undefined;
    const ktSummary = kt ? (() => {
      const stuck = kt.stuck.find((x) => x.skillId === objective.id);
      return { current: kt.current, review: kt.review.map((r) => r.skillId), reviewNow: kt.review.length > 0 && (params.history ?? []).filter((t) => t.role === 'assistant').length < kt.reviewTurns,
        mastered: kt.mastered.includes(objective.id), needsConfirmation: kt.needsConfirmation.includes(objective.id), stuck: Boolean(stuck), stepBackTo: stuck?.stepBackTo ?? null };
    })() : undefined;
    return { decision: { ...plan, id }, masteryStatus: status, prompt: lines.join('\n'), teaching, ...(ktSummary ? { kt: ktSummary } : {}), ...(workOn ? { workOn: { errorIds: workOn.items.map((i) => i.id), objectiveIds: workOn.items.map((i) => i.objectiveId), guardTexts: workOn.guardTexts } } : {}), ...(lessonStage ? { lessonStage } : {}), ...(objective.code ? { objectiveCode: String(objective.code) } : {}), ...(loadCaps ? { loadCaps: true } : {}) };
  } catch (error) {
    logger.warn('learning_context_failed', { error: serializeError(error) });
    return null;
  }
}

// Knowledge tracing lines for the tutor (plan §3). Numbers stay out of what the learner hears; codes and titles name the skills.
/** Learning-science method 1: the line for a recall opener (ENARA's own wording). */
export const KT_RECALL_LINE = '- Begin with recall: before you explain anything on the target, ask one question they answer from memory, with no hint and no example. If they get it right, move on to the next step. If not, teach it again briefly. If they ask you to explain, explain.';
/** Learning method 3: one line per worked-example stage (ENARA's own wording). */
export const KT_FADE_LINES: Record<'full' | 'late' | 'early' | 'independent', string> = {
  full: '- Worked example: solve one problem of this kind fully yourself, saying at each step what you do and why. Then ask them why one key step was needed. Do not ask them to solve one yet.',
  late: '- Partly solved problem: give a problem of this kind with every step done except the last one, and ask them to do the last step.',
  early: '- Partly solved problem: give a problem of this kind with only the first step done, and ask them to finish it.',
  independent: '- Independent problem: give a problem of this kind with no steps shown. Give a hint only if they ask or get stuck. If they get it wrong, show the step they missed.',
};
/** Learning method 5: the caps ease at this P(L) (expertise reversal: Kalyuga et al. 2003). */
export const LOAD_EASE_AT = 0.8;
/** A course level below A2 (Pre-A1, A1): the learner counts as EAL when the level is known. */
export const belowA2 = (level?: string | null): boolean => /^\s*(pre-?\s*a1|a1)\b/i.test(String(level ?? ''));
export const KT_LOAD_LINE = '- Keep each reply light for this learner: at most one new word or term, at most two steps (split a longer example over several turns), and one question or task.';
/** Learning method 4: interleaving lines (ENARA's own wording). Grade 4 and up, as the registry's interleaving method. */
export const KT_MIX_MIN_GRADE = 4;
export const KT_SIMILAR_REVIEW = ' Some of these are alike: before each answer, ask which kind of problem it is and how they can tell.';
export const KT_MIX_LINE = (other: string) => `- Mix with a similar skill: alternate problems on the target with problems on ${other}, in no fixed order. Before each one, ask which kind it is and which method fits.`;
export function ktLines(kt: KtSessionPlan, objectiveId: string, assistantTurns: number, opts: { otherOpener?: boolean; gradeLevel?: number } = {}): string[] {
  const name = (id: string) => (kt.skillCodes[id] ? `${kt.skillCodes[id].code} "${kt.skillCodes[id].title}"` : id);
  const me = kt.skills.find((x) => x.skillId === objectiveId);
  const mixOk = !opts.otherOpener && (opts.gradeLevel === undefined || opts.gradeLevel >= KT_MIX_MIN_GRADE);
  const out = [`- Knowledge tracing (from quiz and assessment answers): the target is ${me ? me.status.replace('_', ' ') : 'not started'}${me && me.status !== 'not_started' ? ` (estimated ${Math.round(me.p * 100)}% likely mastered)` : ''}.`];
  if (kt.review.length && assistantTurns < kt.reviewTurns) {
    const shown = kt.review.slice(0, 3);
    const alike = mixOk && shown.filter((r) => kt.similarInReview?.includes(r.skillId)).length >= 2;
    out.push(`- Review first, for about ${kt.reviewTurns} turn(s) of this session, then go to the target: ${shown.map((r) => `${name(r.skillId)} (${r.reason === 'due' ? 'due for review' : 'missed on a recent assessment'})`).join('; ')}. One short retrieval question each.${alike ? KT_SIMILAR_REVIEW : ''}`);
  }
  // The first turn on the target (after the review turns): recall before any explanation, when the plan says so.
  const recallNow = kt.firstMove?.[objectiveId] === 'recall' && !opts.otherOpener && assistantTurns === (kt.review.length ? kt.reviewTurns : 0);
  if (recallNow) out.push(KT_RECALL_LINE);
  // Learning method 3: the worked-example stage for a procedural target (after review turns; the plan steps back after misses).
  const stage = kt.fadeStage?.[objectiveId];
  if (stage && !recallNow && assistantTurns >= (kt.review.length ? kt.reviewTurns : 0)) out.push(KT_FADE_LINES[stage]);
  const mixWith = kt.mixWith?.[objectiveId];
  if (mixOk && mixWith && assistantTurns >= (kt.review.length ? kt.reviewTurns : 0)) out.push(KT_MIX_LINE(name(mixWith)));
  const stuck = kt.stuck.find((x) => x.skillId === objectiveId);
  if (stuck) out.push(`- Stuck: ${stuck.opportunities} tries without mastery. Use a different teaching method from before${stuck.stepBackTo ? `, and step back to the prerequisite ${name(stuck.stepBackTo)} first` : ''}.`);
  if (kt.needsConfirmation.includes(objectiveId)) out.push('- Almost mastered: before moving on, ask for one answer in their own words with no hints, and check it.');
  if (kt.mastered.includes(objectiveId)) {
    const next = kt.next.find((n) => n.skillId !== objectiveId);
    out.push(`- Mastered: keep practice short${next ? ` and move on to ${name(next.skillId)}` : ''}.`);
  }
  return out;
}

// The plan as tutor instructions: the primary method's full instructions; one
// line per supporting / reinforcement method; readiness for differentiation; the
// rule that resolves conflicts between methods (the primary's rules win).
// oneTaskMethod (LIT_REVIEW_GAP_PLAN 3.5): the language engine sets one task per reply; method texts that ask for a second thing conflict with it.
export const ONE_TASK_METHOD_LINE = 'Whatever this method says, ask for only one thing per reply: one question or one task.';
export function oneTaskMethodText(text: string): string {
  if (!engineV2('oneTaskMethod')) return text;
  return `${text.replace('Follow a correct answer with a deeper question.', 'After a correct answer, give one new item that goes one step further.')} ${ONE_TASK_METHOD_LINE}`;
}
export function planLines(plan: TeachingPlan, prerequisite: string | undefined, status: string, compact?: boolean): string[] {
  const p = STRATEGY_BY_ID.get(plan.primary)!;
  const brief = (id: string) => {
    const m = STRATEGY_BY_ID.get(id)!;
    return compact ? `${m.name}` : `${m.name}: ${m.description}`;
  };
  return [
    `- Teaching method: ${p.name}${prerequisite ? ` on ${prerequisite} first` : ''}. ${oneTaskMethodText(compact ? p.description : p.promptInstructions)}`,
    ...(plan.supporting.length ? [`- Also use: ${plan.supporting.map(brief).join(' ')}`] : []),
    ...(plan.reinforcement ? [`- To reinforce: ${brief(plan.reinforcement)}`] : []),
    `- Readiness (adjust silently, never tell the student): ${READINESS[status] ?? READINESS.not_assessed}.`,
    '- Feedback: say what is right or wrong in the work and the next step; never praise or criticise the person.',
    ...(plan.supporting.length || plan.reinforcement ? ['- If methods disagree (for example on giving answers or how many questions to ask), follow the teaching method above.'] : []),
  ];
}

// The objective a tutor turn is about. A session may be linked to one objective
// (handoffs, interventions); otherwise the lesson's approved objectives are used.
// Several on one lesson: the one with the weakest evidence is chosen (and the
// choice is recorded as lesson_multiple). None: no objective-level plan.
export async function resolveTeachingObjective(params: {
  institutionId?: string;
  studentId: string;
  sessionObjectiveId?: string;
  lessonId?: string;
  /** panelContext: the session's course curriculum and its current lesson (first not completed), for a session with a course but no lesson. */
  curriculumId?: string;
  currentLessonId?: string;
}): Promise<{ objectiveId?: string; resolution: 'session' | 'lesson' | 'lesson_multiple' | 'course_fallback' | 'none'; candidates: string[] }> {
  if (params.sessionObjectiveId) return { objectiveId: params.sessionObjectiveId, resolution: 'session', candidates: [params.sessionObjectiveId] };
  if (!params.lessonId && params.curriculumId && params.institutionId && engineV2('panelContext')) return courseFallbackObjective({ institutionId: params.institutionId, studentId: params.studentId, curriculumId: params.curriculumId, currentLessonId: params.currentLessonId });
  if (!params.lessonId || !params.institutionId) return { resolution: 'none', candidates: [] };
  const objectives = await LearningObjective.find({ institutionId: params.institutionId, lessonIds: params.lessonId, status: 'approved' })
    .select('id code')
    .sort({ code: 1 })
    .limit(20)
    .lean();
  if (!objectives.length) return { resolution: 'none', candidates: [] };
  if (objectives.length === 1) return { objectiveId: objectives[0].id, resolution: 'lesson', candidates: [objectives[0].id] };
  const states = await StudentObjectiveMastery.find({ studentId: params.studentId, objectiveId: { $in: objectives.map((o) => o.id) } })
    .select('objectiveId masteryEstimate masteryStatus')
    .lean();
  const est = new Map(states.map((s) => [s.objectiveId, s.masteryStatus === 'mastered' ? 2 : s.masteryEstimate ?? 0.5]));
  // Weakest evidence first; unassessed objectives count as 0.5 (neutral prior); ties by code.
  const ranked = [...objectives].sort((a, b) => (est.get(a.id) ?? 0.5) - (est.get(b.id) ?? 0.5) || a.code.localeCompare(b.code));
  return { objectiveId: ranked[0].id, resolution: 'lesson_multiple', candidates: ranked.map((o) => o.id) };
}

/**
 * panelContext: the objective for a session that knows its course but not its lesson (the floating panel, a Moodle tutor activity).
 * First the objective of the top error to work on in this course; else the weakest approved objective of the current lesson
 * (unassessed counts as 0.5, ties by code); else none. Pure, so the order is tested without a database.
 */
export function pickCourseObjective(p: {
  objectives: { id: string; code: string; lessonIds?: string[] }[];
  errorObjectiveIds: string[];
  mastery: Map<string, number>;
  currentLessonId?: string;
}): { objectiveId?: string; candidates: string[] } {
  const inCourse = new Set(p.objectives.map((o) => o.id));
  const fromErrors = p.errorObjectiveIds.find((id) => inCourse.has(id));
  if (fromErrors) return { objectiveId: fromErrors, candidates: [fromErrors] };
  if (!p.currentLessonId) return { candidates: [] };
  const lesson = p.objectives.filter((o) => (o.lessonIds ?? []).includes(p.currentLessonId!));
  if (!lesson.length) return { candidates: [] };
  const ranked = [...lesson].sort((a, b) => (p.mastery.get(a.id) ?? 0.5) - (p.mastery.get(b.id) ?? 0.5) || String(a.code).localeCompare(String(b.code)));
  return { objectiveId: ranked[0].id, candidates: ranked.map((o) => o.id) };
}

async function courseFallbackObjective(p: { institutionId: string; studentId: string; curriculumId: string; currentLessonId?: string }): Promise<{ objectiveId?: string; resolution: 'course_fallback' | 'none'; candidates: string[] }> {
  try {
    const objectives = await LearningObjective.find({ institutionId: p.institutionId, curriculumId: p.curriculumId, status: 'approved' })
      .select('id code lessonIds')
      .sort({ code: 1 })
      .limit(500)
      .lean();
    if (!objectives.length) return { resolution: 'none', candidates: [] };
    const { eligibleErrors } = await import('./errorsToWorkOn');
    const errors = engineV2('workOn') ? await eligibleErrors(p.studentId, { institutionId: p.institutionId }) : [];
    // Most occurrences first, then the newest (the same idea as the tutor's own list).
    const errorObjectiveIds = [...errors]
      .sort((a, b) => (b.occurrences ?? 0) - (a.occurrences ?? 0) || new Date(b.lastSeenAt ?? 0).getTime() - new Date(a.lastSeenAt ?? 0).getTime())
      .map((e) => e.objectiveId);
    const lessonObjectiveIds = p.currentLessonId ? objectives.filter((o) => (o.lessonIds ?? []).includes(p.currentLessonId!)).map((o) => o.id) : [];
    const states = lessonObjectiveIds.length
      ? await StudentObjectiveMastery.find({ studentId: p.studentId, objectiveId: { $in: lessonObjectiveIds } }).select('objectiveId masteryEstimate masteryStatus').lean()
      : [];
    const mastery = new Map(states.map((x) => [x.objectiveId, x.masteryStatus === 'mastered' ? 2 : x.masteryEstimate ?? 0.5]));
    const picked = pickCourseObjective({ objectives: objectives.map((o) => ({ id: o.id, code: String(o.code), lessonIds: o.lessonIds })), errorObjectiveIds, mastery, currentLessonId: p.currentLessonId });
    return picked.objectiveId ? { objectiveId: picked.objectiveId, resolution: 'course_fallback', candidates: picked.candidates } : { resolution: 'none', candidates: [] };
  } catch (error) {
    logger.warn('course_fallback_objective_failed', { error: serializeError(error) });
    return { resolution: 'none', candidates: [] };
  }
}

/**
 * panelContext: the learner brief for a turn with no learning objective and no course (the panel opened from the dashboard):
 * errors to work on across courses, last session, profile. Read-only; the guard texts keep assessment questions out of the reply.
 */
export async function noCourseBrief(p: { institutionId?: string; studentId: string; sessionId?: string; firstTurn: boolean }): Promise<{ prompt: string; guardTexts: string[] } | null> {
  if (!engineV2('panelContext')) return null;
  try {
    if (!(await isFeatureEnabled(p.institutionId, 'adaptive_pedagogy_enabled'))) return null;
    if (await isShadowMode(p.institutionId)) return null;
    const child = engineV2('workOn')
      ? (await loadTrustedAgeBand({ institutionId: p.institutionId, studentId: p.studentId, learningSettings: p.institutionId ? (await Institution.findOne({ id: p.institutionId }).select('learningSettings').lean() as { learningSettings?: unknown } | null)?.learningSettings : undefined })).band === 'child'
      : false;
    const workOn = engineV2('workOn') ? await errorsForTutor({ studentId: p.studentId, institutionId: p.institutionId, child }) : null;
    const memory = engineV2('sessionMemory') || engineV2('learnerProfile')
      ? await memoryLines({ studentId: p.studentId, sessionId: p.sessionId, firstTurn: p.firstTurn })
      : { lines: [] as string[] };
    const lines = learnerBrief([workOn?.lines ?? [], memory.lines]);
    if (!lines.length) return null;
    return { prompt: [...lines, NO_COURSE_BRIEF_LINE].join('\n'), guardTexts: workOn?.guardTexts ?? [] };
  } catch (error) {
    logger.warn('no_course_brief_failed', { error: serializeError(error) });
    return null;
  }
}
export const NO_COURSE_BRIEF_LINE = "- No lesson is open. Answer what they ask; if they want to practise, offer the first error above. Never give the answers to the student's assessment questions.";

// Entry point for every tutor path (chat, stream, voice). Returns the context
// and the metadata to store on the reply; null when adaptive pedagogy is off,
// in shadow mode, or no objective applies (ordinary tutoring then).
export async function buildTeachingContext(params: {
  institutionId?: string;
  studentId: string;
  sessionObjectiveId?: string;
  lessonId?: string;
  interventionId?: string;
  tutorSessionId?: string;
  channel: Channel;
  compact?: boolean;
  // false: use the plan without logging a new decision (e.g. a voice nudge,
  // which continues the turn it follows). Defaults to true.
  record?: boolean;
  // planner2: the session's turns (language-turn evidence) for the lesson stage.
  history?: { role: string; languageTurn?: unknown }[];
  currentVerdict?: string | null;
  /** planner2c: the learner's message in this turn (a repeat of an answer already graded wrong counts as wrong now). */
  currentMessage?: string;
  /** panelContext: the course curriculum and current lesson for a session with a course but no lesson. */
  curriculumId?: string;
  currentLessonId?: string;
}): Promise<ObjectiveContext | null> {
  try {
    if (!(await isFeatureEnabled(params.institutionId, 'adaptive_pedagogy_enabled'))) return null;
    if (await isShadowMode(params.institutionId)) return null;
    const resolved = await resolveTeachingObjective(params);
    if (!resolved.objectiveId) return null;
    return await buildObjectiveContext({
      institutionId: params.institutionId,
      studentId: params.studentId,
      objectiveId: resolved.objectiveId,
      interventionId: params.interventionId,
      tutorSessionId: params.tutorSessionId,
      record: params.record ?? true,
      channel: params.channel,
      objectiveResolution: resolved.resolution,
      compact: params.compact,
      history: params.history,
      currentVerdict: params.currentVerdict,
      currentMessage: params.currentMessage,
    });
  } catch (error) {
    logger.warn('teaching_context_failed', { error: serializeError(error) });
    return null;
  }
}

export { PEDAGOGY_PLAN_VERSION, REGISTRY_VERSION };
