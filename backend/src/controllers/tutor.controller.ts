import { guardSpokenMarker, spokenLines } from '../services/spokenInput';
import { LOAD_REGEN_NOTE, loadCheck, trimSteps } from '../services/teachingQuality';
import { publicVersion } from '../utils/vendorNeutral';
import { resolveSessionClassId } from '../services/sessionClass';
import { assignmentTutorPolicy, policyRule } from '../services/tutorHandoff';
import { isFeatureEnabled, isShadowMode } from '../services/featureFlags';
import { citationsIn, retrieveCurriculumSources, sourcesPrompt, type RetrievedSource } from '../services/curriculumRetrieval';
import { buildTeachingContext, noCourseBrief, type ObjectiveContext } from '../services/learningContext';
import { registerLine, replyRegister } from '../services/arabicRegister';
import { currentKeyVerdict, independentSuccessItem, type LanguageTeachingContext, type LanguageTurnEvidence } from '../services/languageTeachingContext';
import { engineV2 } from '../services/engineV2';
import { kidsAudioVisualOn, pictureChoices } from '../services/kidsPictures';
import { kidsSpeakingInfo } from '../services/kidsSpeaking';
import { cleanPassage, findInjection, injectionCheckOn, INJECTION_NOTE } from '../services/injectionCheck';
import { MISSING_MARKER_NOTE, hasTrustedMarker, needsRepair } from '../services/repairOnce';
import { NO_COURSE_MATERIAL_LINE, outOfScopeLine, outOfScopeTurn } from '../services/groundedRefusal';
import { recordAlert } from '../services/auditTrail';
import { LESSON_SCOPE_LINE, lessonScopeOn } from '../services/lessonScope';
import { asksToExplainAgain, retrieveWithRewrite, reusePassages } from '../services/retrievalBoost';
import { gradeAllSubjectsOn, practiceOutcome, practiceTurnFrom, SUBJECT_GRADE_LINE } from '../services/subjectPractice';
import { prepareSubjectRolePlay, completeSubjectRolePlay, subjectHistoryFrom } from '../services/rolePlaySubject';
import { rolePlayLine, rolePlayActive, guardSceneReply, type RolePlayTurn } from '../services/rolePlay';
import { recordOutcomeForError, recordTutorOutcome, adaptiveSpacingOn, removeExamItems } from '../services/errorsToWorkOn';
import { prepareLanguageContext, applyReplyGuards, completeLanguageTurn, languageHistoryFrom, arbitratePedagogy, exampleGuardCheck, exampleGuardRegenNote, rolePlayRegenNote, rolePlayDraftUsable, type ClosingAskStatus } from '../services/languageTurnPipeline'; // shared with the live avatar
import { AssessmentMarkerFilter, filterSummary, stripAssessmentMarkers, type StrippedReply } from '../services/languageLearningState';
import {
  curriculumFromCourse,
  isDirectTutorModelConfigured,
  queryDirectTutorModel,
  streamDirectTutorModel,
  type TutorCurriculum,
  type StreamStatus,
  type TutorRequestParams,
} from '../services/directTutorModel';
import { logger, serializeError } from '../utils/logging';
import { getConfig } from '../config/env';
import { Response } from 'express';
import { AuthRequest } from '../middleware/auth.middleware';
import { asyncHandler, AppError, creditReservationError } from '../middleware/errorHandler';
import { toPlainObject } from '../utils/serialize';
import { TutorSession, TeachingMethod } from '../models/TutorSession';
import { generateMessageId, generateTutorSessionId } from '../utils/idGenerator';
import { appendTutorMessages, deleteTutorMessages, loadTutorMessages } from '../services/tutorMessages';
import { pickTutorReaction, tutorReactionsOn } from '../services/tutorReaction';
import { buildCourseTree } from '../services/studentCourseService';
import { describeSnapshot, getLearnerSnapshot } from '../services/learnerSnapshot';
import {
  buildFallbackTutorReply,
  queryOrchestratorChat,
  ChatHistoryItem,
} from '../services/enaraOrchestrator';
import { releaseUsage, reserveUsage, settleUsage, UsageReservation } from '../services/creditsService';

type TutorReply = ReturnType<typeof buildFallbackTutorReply>;

async function toSessionResponse(doc: InstanceType<typeof TutorSession>) {
  const messages = await loadTutorMessages(doc);
  return { ...(toPlainObject(doc) as Record<string, unknown>), messages, messageCount: messages.length };
}

export const listTutorSessions = asyncHandler(async (req: AuthRequest, res: Response) => {
  const studentId = req.user!.studentId!;
  const { courseId, limit } = req.query;
  const filter: Record<string, unknown> = { studentId };
  if (courseId) filter.courseId = courseId;
  const cappedLimit = Math.min(Math.max(Number(limit) || 20, 1), 50);

  const sessions = await TutorSession.find(filter)
    .sort({ lastMessageAt: -1 })
    .limit(cappedLimit);

  res.json(
    sessions.map((s) => ({
      id: s.id,
      title: s.title,
      courseId: s.courseId,
      lessonId: s.lessonId,
      lessonTitle: s.lessonTitle,
      teachingMethod: s.teachingMethod,
      mode: s.mode || 'chat',
      messageCount: Math.max(s.messageCount || 0, s.messages?.length || 0),
      lastMessageAt: s.lastMessageAt,
      timestamp: s.lastMessageAt,
    }))
  );
});

export const getTutorSession = asyncHandler(async (req: AuthRequest, res: Response) => {
  const studentId = req.user!.studentId!;
  const session = await TutorSession.findOne({ id: req.params.id, studentId });
  if (!session) throw new AppError('Tutor session not found', 404);
  res.json(await toSessionResponse(session));
});

export const createTutorSession = asyncHandler(async (req: AuthRequest, res: Response) => {
  const studentId = req.user!.studentId!;
  const body = req.body as {
    courseId?: string;
    lessonId?: string;
    title?: string;
    teachingMethod?: TeachingMethod;
    /** panelContext: the course (or LMS class) and lesson the floating panel was opened on; ignored while the switch is off. */
    panelCourseId?: string;
    panelLessonId?: string;
  };
  const { title, teachingMethod = 'socratic' } = body;
  let { courseId, lessonId } = body;

  let lessonTitle: string | undefined;
  let curriculumId: string | undefined;
  let courseTitle: string | undefined;

  if (!courseId && engineV2('panelContext') && typeof body.panelCourseId === 'string' && body.panelCourseId) {
    // The panel's context is a hint: a course the student can't open, or a lesson not in it, opens an ordinary chat instead.
    try {
      const course = await buildCourseTree(studentId, body.panelCourseId);
      courseId = course.id;
      courseTitle = course.title;
      curriculumId = course.curriculumId;
      const lesson = typeof body.panelLessonId === 'string' ? course.modules.flatMap((m) => m.lessons).find((l) => l.id === body.panelLessonId) : undefined;
      lessonId = lesson?.id;
      lessonTitle = lesson?.title;
    } catch {
      courseId = undefined;
      lessonId = undefined;
    }
  } else if (courseId) {
    const course = await buildCourseTree(studentId, courseId);
    curriculumId = course.curriculumId;
    courseTitle = course.title;
    if (lessonId) {
      const lesson = course.modules.flatMap((m) => m.lessons).find((l) => l.id === lessonId);
      if (!lesson) throw new AppError('Lesson not found in course', 404);
      lessonTitle = lesson.title;
    }
  }

  // Multi-class S7: the class this session happens in (recorded always).
  const classId = await resolveSessionClassId({ studentId, institutionId: req.user!.institutionId, courseId });
  const session = await TutorSession.create({
    id: generateTutorSessionId(),
    studentId,
    institutionId: req.user!.institutionId,
    title: title || lessonTitle || 'AI Tutor chat',
    courseId,
    ...(classId ? { classId } : {}),
    lessonId,
    lessonTitle,
    curriculumId,
    teachingMethod: teachingMethod || 'socratic',
    messageCount: 1,
    lastMessageAt: new Date(),
  });
  await appendTutorMessages(session, [
    {
      id: generateMessageId(),
      role: 'ai',
      text: "Hi! I'm your Enara Learning Assistant. How can I help you today?",
      timestamp: new Date(),
    },
  ]);

  const out = await toSessionResponse(session);
  // panelContext: what the panel's header shows ("Math · Fractions"); not stored.
  res.status(201).json(engineV2('panelContext') && courseTitle ? { ...out, panelContext: { courseTitle, ...(lessonTitle ? { lessonTitle } : {}) } } : out);
});

export const deleteTutorSession = asyncHandler(async (req: AuthRequest, res: Response) => {
  const studentId = req.user!.studentId!;
  const deleted = await TutorSession.findOneAndDelete({ id: req.params.id, studentId });
  if (!deleted) throw new AppError('Tutor session not found', 404);
  await deleteTutorMessages([deleted.id]);
  res.json({ message: 'Tutor session deleted' });
});

export const clearTutorSessions = asyncHandler(async (req: AuthRequest, res: Response) => {
  const studentId = req.user!.studentId!;
  const { courseId } = req.query;
  const filter: Record<string, unknown> = { studentId };
  if (courseId) filter.courseId = courseId;

  const ids = (await TutorSession.find(filter).select('id').lean()).map((s) => s.id);
  const result = await TutorSession.deleteMany({ ...filter, id: { $in: ids } });
  await deleteTutorMessages(ids);
  res.json({ message: 'Tutor sessions cleared', deleted: result.deletedCount });
});

type TurnContext = {
  // The learner said it (microphone; the text is from speech-to-text), so a possible mishearing is never corrected (spokenInput.ts).
  spoken?: boolean;
  courseId?: string;
  lessonId?: string;
  subject?: string;
  lessonTitle?: string;
  curriculumSummary?: string;
};

// One tutor turn, prepared up to the provider call. Shared by the JSON and the
// streaming endpoints, so both apply the same session, policy and credit checks.
interface TutorTurn {
  spoken?: boolean;
  studentId: string;
  session: InstanceType<typeof TutorSession>;
  text: string;
  method: TeachingMethod;
  userMessage: { id: string; role: 'user'; text: string; timestamp: Date };
  earlierCount: number;
  lessonTitle?: string;
  reservation?: UsageReservation;
  sources: RetrievedSource[];
  // Set when the orchestrator should be asked first.
  orchestrator?: Parameters<typeof queryOrchestratorChat>[0];
  /** panelContext: the learner brief for a turn with no objective and no course (prompt, and the assessment texts the reply guard removes). Not stored. */
  brief?: { prompt: string; guardTexts: string[] };
  // The teaching plan (ped-v2) and the metadata stored on the reply.
  plan?: ObjectiveContext | null;
  // Language courses (ltc-v1): context and moves for this turn.
  language?: LanguageTeachingContext | null;
  // r4: the hidden assessment read from the model's reply (stripped before display/storage).
  // r4.1: plus how many markers were removed but not trusted (POST-02).
  languageMarker?: StrippedReply;
  // gradeAllSubjects: a non-language turn whose reply carries the hidden grading line.
  subjectGrading?: boolean;
  // liveRolePlay (subjects other than a language course): this turn's role-play step.
  rolePlay?: RolePlayTurn;
  // groundedRefusal: a subject question the course materials do not cover.
  outOfScope?: boolean;
  // repairOnce: one regeneration was made because the hidden grading line was missing.
  repaired?: boolean;
  // injectionCheck: where text that tries to change the tutor's instructions was found.
  injection?: 'learner' | 'passage';
  /** workOn: the error the previous reply set a practice item for (its hidden line named it), and that reply's hint level. */
  prevWorkOn?: { errorId: string; hintLevel: number };
  turnLockId?: string;
  turnLockReleased?: boolean;
  /** tutorReactions: the reactions on the tutor's last few replies in this session (newest last). */
  recentReactions?: string[];
  // Builds the direct-model request (retrieval, objective focus, learner snapshot).
  directParams?: () => Promise<TutorRequestParams>;
  // TRACK 2 (exampleGuard): hits on the model's first draft, and whether one regeneration was made.
  guardHits?: number;
  guardRegenerated?: boolean;
  // loadCaps: one regeneration was made because the draft was over the load caps.
  loadRegenerated?: boolean;
}

async function prepareTutorTurn(req: AuthRequest): Promise<TutorTurn> {
  const studentId = req.user!.studentId!;
  // r4.3 (POST-07): the owner check and the session's turn lock are one atomic
  // update, taken before history is read, so a second message cannot be answered
  // from a stale history or overwrite the message count.
  const turnLockId = generateMessageId();
  const session = await acquireSessionTurn(String(req.params.id), studentId, turnLockId);
  try {
  const { text, teachingMethod, context } = req.body as { text?: string; teachingMethod?: TeachingMethod; context?: TurnContext };
  if (!text?.trim()) throw new AppError('Message text is required');

  const method: TeachingMethod = teachingMethod || session.teachingMethod || 'socratic';
  if (teachingMethod) session.teachingMethod = teachingMethod;

  const userMessage = { id: generateMessageId(), role: 'user' as const, text: text.trim(), timestamp: new Date() };
  const earlier = await loadTutorMessages(session);

  const courseId = context?.courseId || session.courseId;
  const lessonId = context?.lessonId || session.lessonId;
  let lessonTitle = context?.lessonTitle || session.lessonTitle;
  let curriculumSummary = context?.curriculumSummary;
  // Enara orchestrator identifiers (real course/section UUIDs from GET /courses),
  // distinct from this platform's internal courseId/lessonId. Without this mapping
  // queryOrchestratorChat() is called with an id the orchestrator doesn't recognize
  // and always falls back to the canned local templates.
  let enaraCourseId: string | undefined;
  let enaraSectionId: string | undefined;
  let curriculum: TutorCurriculum | undefined;
  // The curriculum of a course resolved (and enrolment-checked) in this turn;
  // the language context reads only this one, never an id stored on the session.
  let resolvedCurriculumId: string | undefined;
  // panelContext: the course's current lesson (first not completed), for a session with a course but no lesson.
  let currentLessonId: string | undefined;

  if (courseId) {
    try {
      const course = await buildCourseTree(studentId, courseId);
      resolvedCurriculumId = course.curriculumId;
      session.courseId = course.id;
      session.curriculumId = course.curriculumId;
      curriculumSummary = curriculumSummary || course.curriculumSummary;
      enaraCourseId = course.enaraCourseId;
      curriculum = curriculumFromCourse(course, lessonId);
      if (!lessonId) currentLessonId = course.modules.flatMap((m) => m.lessons).find((l) => l.status === 'active')?.id;
      if (lessonId) {
        const lesson = course.modules.flatMap((m) => m.lessons).find((l) => l.id === lessonId);
        if (lesson) {
          session.lessonId = lesson.id;
          lessonTitle = lesson.title;
          session.lessonTitle = lesson.title;
          enaraSectionId = lesson.enaraSectionId;
        }
      }
    } catch (error) {
      // T2: never carry on with the course a session had before. A course the
      // student can no longer open (or a failed lookup) answers this turn
      // without course material; a real failure is logged.
      const denied = error instanceof AppError && error.statusCode >= 400 && error.statusCode < 500;
      if (!denied) logger.warn('tutor_course_lookup_failed', { sessionId: session.id, courseId, error: serializeError(error) });
      session.curriculumId = undefined;
    }
  }

  const history: ChatHistoryItem[] = earlier
    .filter((m) => m.role === 'user' || m.role === 'ai')
    .slice(-12)
    .map((m) => ({
      role: m.role === 'user' ? 'user' : 'assistant',
      content: m.text,
    }));

  // r4: the same recent turns with their stored language-turn state, for the
  // engine only (the model never receives metadata; it gets `history`).
  const languageHistory = languageHistoryFrom(earlier as { role: string; text: string; meta?: unknown }[]);
  const prevLt = [...languageHistory].reverse().find((t) => t.role === 'assistant')?.languageTurn as { workOnErrorId?: string; hintLevel?: number } | null | undefined;

  // Saudi pack PR 11: a lesson linked to the school's confirmed textbook structure -> the tutor cites its unit, lesson and pages.
  const textbook = session.lessonId
    ? await import('../saudi/curriculum/curriculum').then(async (m) => { const ref = await m.textbookRef(session.institutionId, session.lessonId); return ref ? m.textbookLine(ref) : ''; }).catch(() => '')
    : '';
  const enrichedQuery = [
    curriculumSummary ? `Curriculum context: ${curriculumSummary}` : '',
    lessonTitle ? `Current lesson: ${lessonTitle}` : '',
    textbook,
    context?.subject ? `Subject: ${context.subject}` : '',
    `Student question: ${text.trim()}`,
  ]
    .filter(Boolean)
    .join('\n');

  // T1: no shared default course. A course whose curriculum is not linked to
  // an orchestrator course is answered by the direct model from the school's
  // own passages; with no curriculum at all the tutor says it can't see one.
  const noCourseMaterial = !resolvedCurriculumId;

  // Assignment tutor policy: refused while a 'no tutor' assignment is open;
  // 'hints only' adds a rule. Such chats (and handoffs) use the direct model,
  // where the rules are applied.
  const tutorPolicy = await assignmentTutorPolicy(studentId);
  if (tutorPolicy.policy === 'blocked') {
    throw new AppError(`The AI tutor is off while you work on "${tutorPolicy.title}"`, 403, 'TUTOR_BLOCKED');
  }
  const extraRules = [session.handoff?.prompt, policyRule(tutorPolicy.policy)].filter(Boolean) as string[];
  const turn: TutorTurn = { studentId, session, text: text.trim(), method, userMessage, earlierCount: earlier.length, lessonTitle, sources: [], turnLockId, spoken: context?.spoken === true };
  if (prevLt?.workOnErrorId) turn.prevWorkOn = { errorId: prevLt.workOnErrorId, hintLevel: prevLt.hintLevel ?? 0 }; // workOn
  if (tutorReactionsOn()) turn.recentReactions = (earlier as { role?: string; meta?: { reaction?: unknown } }[]).slice(-6).filter((m) => m.role !== 'user').map((m) => (typeof m.meta?.reaction === 'string' ? m.meta.reaction : ''));
  if (!(enaraCourseId || isDirectTutorModelConfigured())) return turn;

  try {
    turn.reservation = await reserveUsage({ userId: req.user!.id, studentId, feature: 'chat', sessionId: session.id });
  } catch (err) {
    throw creditReservationError(err);
  }
  // Teaching plan for this turn (adaptive pedagogy on; objective from the session
  // or its lesson). A plan is a rule set like a handoff: the turn then goes to the
  // direct model, where it is applied (the external orchestrator cannot take it).
  turn.plan = await buildTeachingContext({
    institutionId: session.institutionId,
    studentId,
    sessionObjectiveId: session.objectiveId,
    lessonId: session.lessonId,
    interventionId: session.interventionId,
    tutorSessionId: session.id,
    channel: req.path.endsWith('/stream') ? 'stream' : 'chat',
    ...(engineV2('planner2') ? { history: languageHistory, currentMessage: text.trim(), currentVerdict: await currentKeyVerdict({ institutionId: session.institutionId, curriculumId: resolvedCurriculumId, lessonId: session.lessonId, message: text.trim(), history: languageHistory }) } : {}),
    ...(engineV2('panelContext') && resolvedCurriculumId && !session.lessonId ? { curriculumId: resolvedCurriculumId, currentLessonId } : {}),
  });
  // panelContext: no objective and no course (the panel opened from the dashboard): the learner brief still reaches the tutor.
  if (!turn.plan && !resolvedCurriculumId) {
    const brief = await noCourseBrief({ institutionId: session.institutionId, studentId, sessionId: session.id, firstTurn: !earlier.some((m) => m.role === 'user') });
    if (brief) turn.brief = brief;
  }
  // Language course: labelled learner/lesson context and this turn's teaching
  // moves. Built from server-side records only (session owner, enrolled course,
  // the school's own curriculum). Like a plan, it needs the direct model.
  turn.language = (await prepareLanguageContext({
    institutionId: session.institutionId,
    curriculumId: resolvedCurriculumId,
    lessonId: session.lessonId,
    // Option B: the owner-checked session's student, for the trusted age band only.
    studentId,
    // r4.1 (POST-03): owner-checked session and enrolment-checked course, for the state namespace.
    sessionId: session.id,
    courseId: resolvedCurriculumId ? session.courseId : undefined,
    message: text.trim(),
    history: languageHistory,
    hintsOnly: tutorPolicy.policy === 'hints_only',
    masteryStatus: turn.plan?.masteryStatus,
    planPrimary: turn.plan?.teaching.primary,
    // TRACK 2: the plan's objective (rule-bank entry, guard pool of its assessment items).
    objectiveId: turn.plan?.teaching.objectiveId,
    objectiveCode: turn.plan?.objectiveCode,
    ...(turn.plan?.lessonStage?.quickCheck ? { quickCheck: true } : {}),
    // planner2k: a listen-and-do step (listen, do, chant) with kids-pack content replaces the lesson exercise.
    ...(turn.plan?.lessonStage?.ladContent && ['listen', 'do', 'chant'].includes(turn.plan.lessonStage.stage) ? { ladStep: true } : {}),
    // planner2e fix E: the task-based lesson's repeat/done stage sets the task again (not a gap-fill item).
    ...(turn.plan?.lessonStage?.shape === 'TASK' && ['repeat', 'done'].includes(turn.plan.lessonStage.stage) ? { taskStep: true } : {}),
    // reviewFirst: the spaced reviews due in this turn's brief open the session (REVIEW_FIRST_PLAN).
    ...(turn.plan?.workOn?.errorIds.length ? { reviewsDue: turn.plan.workOn.errorIds.length } : {}),
  }, 'chat'))?.context ?? null;
  // liveRolePlay: maths, science, Arabic and social-studies courses run role-play here (language courses inside the language engine).
  if (!turn.language && resolvedCurriculumId) {
    const rp = await prepareSubjectRolePlay({ institutionId: session.institutionId, studentId, curriculumId: resolvedCurriculumId, lessonId: session.lessonId, lessonTitle, sessionSubject: context?.subject, message: text.trim(), history: subjectHistoryFrom(earlier as never), hintsOnly: tutorPolicy.policy === 'hints_only', objectiveCode: turn.plan?.objectiveCode });
    if (rp) turn.rolePlay = rp;
  }
  if (enaraCourseId && !extraRules.length && !turn.plan && !turn.language && !rolePlayActive(turn.rolePlay)) {
    turn.orchestrator = {
      course_id: enaraCourseId,
      query: enrichedQuery,
      section_ids: enaraSectionId ? [enaraSectionId] : undefined,
      chat_history: history,
      teaching_method: method,
    };
  }
  turn.subjectGrading = !turn.language && gradeAllSubjectsOn();
  turn.directParams = async () => {
    // Course passages for this question (school-scoped), with citations.
    const retrievalAllowed = (await isFeatureEnabled(session.institutionId, 'learning_intelligence_enabled')) && !(await isShadowMode(session.institutionId));
    // ragReuse: "explain again" re-uses the passages the previous reply cited (same scope); otherwise search.
    const lastCited = [...earlier].reverse().find((m) => m.role === 'ai')?.meta?.citations?.map((c) => c.chunkId).filter(Boolean) as string[] | undefined;
    const reused = retrievalAllowed && asksToExplainAgain(turn.text) && lastCited?.length
      ? await reusePassages({ institutionId: session.institutionId, curriculumId: resolvedCurriculumId, chunkIds: lastCited }).catch(() => [])
      : [];
    // ragRewrite: when the search finds nothing, one keyword rewrite (English + Arabic) and one more search.
    // T4: a failed search is logged and reported, never mistaken for "nothing matched".
    let searchFailed = false;
    const searchError = (error: unknown) => {
      searchFailed = true;
      logger.warn('tutor_retrieval_failed', { sessionId: session.id, curriculumId: resolvedCurriculumId, error: serializeError(error) });
      void recordAlert('tutor_retrieval_failed', 'warning', { sessionId: session.id, curriculumId: resolvedCurriculumId }, session.institutionId).catch(() => undefined);
    };
    turn.sources = reused.length ? reused : retrievalAllowed && resolvedCurriculumId
      ? (await retrieveWithRewrite({
          institutionId: session.institutionId,
          // T3: the curriculum resolved (and enrolment-checked) in this turn, never one stored on the session.
          curriculumId: resolvedCurriculumId,
          query: turn.text,
          lessonId: session.lessonId,
          objectiveId: session.objectiveId,
        }).catch((error) => { searchError(error); return { sources: [] as RetrievedSource[] }; })).sources
      : [];
    // injectionCheck: offending sentences in passages are removed; a learner message that tries to change the instructions gets a safety note.
    if (injectionCheckOn()) {
      let removed = 0;
      turn.sources = turn.sources.map((x) => { const c = cleanPassage(x.text); removed += c.removed; return c.removed ? { ...x, text: c.text } : x; });
      if (findInjection(turn.text)) turn.injection = 'learner';
      else if (removed) turn.injection = 'passage';
    }
    // groundedRefusal: no passage for a learner question in a course that has materials -> say so, flag the turn.
    const prevAskedPractice = ['NEW_ITEM', 'SAME_ITEM'].includes(String(([...earlier].reverse().find((m) => m.role === 'ai')?.meta as { practiceTurn?: { next?: string } } | undefined)?.practiceTurn?.next ?? ''));
    // T11: only a search that really ran (retrieval on for the school, the turn's own curriculum, no error) can say "not in the lesson".
    const searched = retrievalAllowed && Boolean(resolvedCurriculumId) && !searchFailed && !reused.length;
    turn.outOfScope = searched && await outOfScopeTurn({ language: Boolean(turn.language), answeringPractice: prevAskedPractice, text: turn.text, sourcesFound: turn.sources.length, institutionId: session.institutionId, curriculumId: resolvedCurriculumId }).catch(() => false);
    return {
      query: enrichedQuery,
      history,
      teachingMethod: method,
      curriculum,
      pedagogy: arbitratePedagogy([turn.plan?.prompt, turn.brief?.prompt, ...extraRules, turn.subjectGrading ? SUBJECT_GRADE_LINE : undefined, turn.outOfScope ? outOfScopeLine() : undefined, lessonScopeOn() && !noCourseMaterial ? LESSON_SCOPE_LINE : undefined, noCourseMaterial && !turn.language ? NO_COURSE_MATERIAL_LINE : undefined, turn.injection === 'learner' ? INJECTION_NOTE : undefined, engineV2('arabicRegister') && !turn.language ? registerLine(replyRegister(turn.text, (earlier as { role: string; text: string }[]).filter((m) => m.role === 'user').map((m) => m.text))) : undefined, turn.spoken && turn.language ? spokenLines(turn.text).trim() : undefined, rolePlayActive(turn.rolePlay) || turn.rolePlay?.phase === 'after' ? rolePlayLine(turn.rolePlay!) : undefined].filter(Boolean).join('\n\n') || undefined, Boolean(turn.language)),
      planActive: Boolean(turn.plan),
      sourcesPrompt: turn.sources.length ? sourcesPrompt(turn.sources) : undefined,
      ...(engineV2('cache') && turn.language?.parts ? { languageContextStable: turn.language.parts.stable, languageContextDynamic: turn.language.parts.dynamic } : { languageContext: turn.language?.prompt }),
      learner: await getLearnerSnapshot(studentId).then((l) => (l ? describeSnapshot(l) : undefined)),
    };
  };
  return turn;
  } catch (error) {
    await releaseTurnLock(session.id, turnLockId);
    throw error;
  }
}

// r4.3 (POST-07): per-session turn lock. A conditional update makes acquisition
// atomic across processes; the lock expires on its own so a crashed request
// cannot block the session. Concurrent messages get 409 TUTOR_TURN_IN_PROGRESS.
const TURN_LOCK_MS = 120_000;
async function acquireSessionTurn(sessionId: string, studentId: string, lockId: string) {
  const now = new Date();
  const session = await TutorSession.findOneAndUpdate(
    { id: sessionId, studentId, $or: [{ turnLock: { $exists: false } }, { turnLock: null }, { 'turnLock.until': { $lt: now } }] },
    { $set: { turnLock: { id: lockId, until: new Date(now.getTime() + TURN_LOCK_MS) } } },
    { new: true },
  );
  if (session) return session;
  // Only on failure: tell "not yours / not found" apart from "busy".
  if (!(await TutorSession.exists({ id: sessionId, studentId }))) throw new AppError('Tutor session not found', 404);
  throw new AppError('The tutor is still answering your previous message. Please wait a moment.', 409, 'TUTOR_TURN_IN_PROGRESS');
}
async function releaseTurnLock(sessionId: string, lockId?: string) {
  if (!lockId) return;
  await TutorSession.updateOne({ id: sessionId, 'turnLock.id': lockId }, { $unset: { turnLock: 1 } }).catch((error) => logger.warn('tutor_turn_lock_release_failed', { error: serializeError(error) }));
}

// Settles or releases the credits and saves both messages. A null reply (no
// model answer) gives the credits back and saves the local fallback reply.
async function finishTutorTurn(turn: TutorTurn, reply: TutorReply | null) {
  let aiResult = reply;
  if (!aiResult) {
    if (turn.reservation) await releaseUsage(turn.reservation);
    aiResult = buildFallbackTutorReply(turn.text, turn.method, turn.lessonTitle);
  } else if (turn.reservation) {
    await settleUsage(turn.reservation, { model: aiResult.version });
  }
  turn.reservation = undefined;
  // Fix 1: before the learner's first attempt, example lines that show the tested
  // form are removed (stored and sent text alike; the stream gets a replace event).
  let preAttemptRemoved = 0; let closingAsk: ClosingAskStatus | undefined; let postCheck: string[] | undefined; let rolePlayFixed = false;
  if (turn.language && reply) {
    const g = applyReplyGuards(turn.language, aiResult.answer, turn.text);
    postCheck = g.postCheck;
    if (turn.guardHits === undefined && g.guardHits) turn.guardHits = g.guardHits; // stream path: no regeneration, the sentences were removed
    // g.text also changes when the engine adds the closing ask (closing / shortRecap) without removing anything.
    if (g.removed || g.text !== aiResult.answer) { aiResult = { ...aiResult, answer: g.text }; preAttemptRemoved = g.removed; }
    closingAsk = g.closingAsk;
    rolePlayFixed = Boolean(g.rolePlayFixed);
  } else if (turn.rolePlay && reply) {
    // liveRolePlay (other subjects): the same scene guards as the language engine.
    const sg = guardSceneReply(turn.rolePlay, aiResult.answer);
    if (sg.fixed) { aiResult = { ...aiResult, answer: sg.text }; rolePlayFixed = true; }
  }
  // workOn (learner memory phase 1): never the learner's own assessment questions in a tutor reply (the brief's errors; server-side texts).
  const guardTexts = [...(turn.plan?.workOn?.guardTexts ?? []), ...(turn.brief?.guardTexts ?? [])];
  if (reply && guardTexts.length) {
    const ex = removeExamItems(aiResult.answer, guardTexts);
    if (ex.removed) { aiResult = { ...aiResult, answer: ex.text }; preAttemptRemoved += ex.removed; }
  }
  const citations = citationsIn(aiResult.answer, turn.sources);
  const assistantId = generateMessageId();
  const languageTurn = turn.language && reply
    ? await completeLanguageTurn({ language: turn.language, objectiveId: turn.plan?.teaching.objectiveId, reply: aiResult.answer, learnerText: turn.text, messageId: assistantId, marker: turn.languageMarker, removed: preAttemptRemoved, closingAsk, institutionId: turn.session.institutionId as string, studentId: turn.studentId, guardHits: turn.guardHits, regenerated: turn.guardRegenerated, postCheck })
    : undefined;
  // workOn: a graded answer on an objective with errors to work on counts once per session (independent right, or wrong).
  if (languageTurn && turn.language && engineV2('workOn')) {
    const verdict = (languageTurn as { assessment?: { verdict?: string } }).assessment?.verdict;
    const right = Boolean(verdict && independentSuccessItem(turn.language, { assessment: { verdict } }));
    const wrong = turn.language.signals.answeringCheck && (verdict === 'INCORRECT' || verdict === 'PARTIALLY_CORRECT');
    // adaptiveSpacing: an independent right on the first try is an easy right (the next review moves further out).
    const firstTry = !((turn.language.signals as { genuineFailedAttempts?: number }).genuineFailedAttempts ?? 0);
    if (right || wrong) await recordTutorOutcome({ studentId: turn.session.studentId, objectiveId: turn.plan?.teaching.objectiveId, sessionId: turn.session.id, right, ...(right && firstTry ? { quality: 'easy' as const } : {}) });
    // An answer to the practice item the previous reply set for a listed error (any objective): right with no hint, or wrong.
    if (turn.prevWorkOn && turn.language.signals.answeringCheck && verdict && verdict !== 'NOT_EVALUATED' && verdict !== 'AMBIGUOUS') {
      const ok = verdict === 'CORRECT' || verdict === 'CORRECT_WITH_EQUIVALENT_FORMULATION';
      const hinted = turn.prevWorkOn.hintLevel !== 0 || Boolean((languageTurn as { hintLevel?: number }).hintLevel ?? 0);
      // adaptiveSpacing: a right answer after a hint keeps the review step (before: counted as wrong); unassisted first-try right = easy.
      const assisted = ok && hinted && adaptiveSpacingOn();
      await recordOutcomeForError({ errorId: turn.prevWorkOn.errorId, studentId: turn.session.studentId, sessionId: turn.session.id, right: assisted || (ok && !hinted), ...(assisted ? { quality: 'assisted' as const } : ok && !hinted && firstTry ? { quality: 'easy' as const } : {}) });
    }
    // This reply set a practice item for a listed error: remember which one, for the learner's next answer.
    const focus = (turn.languageMarker?.assessment as { focus?: number } | null | undefined)?.focus;
    const errorId = focus ? turn.plan?.workOn?.errorIds[focus - 1] : undefined;
    if (errorId) (languageTurn as { workOnErrorId?: string }).workOnErrorId = errorId;
  }
  // gradeAllSubjects: the trusted hidden line of a non-language reply becomes a stored practice record (session summary) and, with workOn,
  // a right/wrong on the lesson objective (errors to work on, spaced review), as for English lessons.
  const practiceTurn = turn.subjectGrading && reply ? practiceTurnFrom(turn.languageMarker, { objectiveId: turn.plan?.teaching.objectiveId ?? turn.session.objectiveId, lessonId: turn.session.lessonId }) : undefined;
  const practice = practiceOutcome(practiceTurn);
  if (practice && engineV2('workOn')) await recordTutorOutcome({ studentId: turn.session.studentId, objectiveId: practiceTurn?.objectiveId, sessionId: turn.session.id, right: practice === 'right' });
  const rolePlayTag = turn.rolePlay && reply && !turn.language ? await completeSubjectRolePlay(turn.rolePlay, { institutionId: turn.session.institutionId, studentId: turn.studentId, messageId: assistantId }) : undefined;
  // tutorReactions: at most one emoji on the learner's message, read from the model's own hidden line (no extra call).
  const reaction = tutorReactionsOn() ? pickTutorReaction({ modelReply: Boolean(reply), assessment: turn.languageMarker?.assessment ?? null, learnerText: turn.text, outOfScope: turn.outOfScope, injection: turn.injection, recentReactions: turn.recentReactions }) : undefined;
  const assistantMessage = {
    id: assistantId,
    role: 'ai' as const,
    text: aiResult.answer,
    timestamp: new Date(),
    meta: {
      intent: aiResult.intent,
      contextFound: aiResult.context_found,
      version: publicVersion(aiResult.version),
      teachingMethod: turn.method,
      ...(citations.length ? { citations } : {}),
      // Recorded only when the plan was actually used for this reply (a model reply).
      ...(turn.plan && reply ? { teaching: turn.plan.teaching } : {}),
      // Recorded only for a model reply (the moves were actually given to it).
      ...(languageTurn ? { languageTurn } : {}),
      ...(practiceTurn ? { practiceTurn } : {}),
      ...(rolePlayTag ? { rolePlay: rolePlayTag } : {}),
      ...(turn.outOfScope && reply ? { outOfScope: true } : {}),
      ...(reaction ? { reaction } : {}),
      ...(turn.repaired ? { repaired: true } : {}),
      ...(turn.injection ? { injection: turn.injection } : {}),
      // kidsAudioVisual: picture choices named in the trusted hidden line (under 9 only; the prompt line is given only then).
      ...(kidsAudioVisualOn() && reply && pictureChoices((turn.languageMarker?.assessment as { pics?: string[] } | null | undefined)?.pics) ? { pics: pictureChoices((turn.languageMarker?.assessment as { pics?: string[] } | null | undefined)?.pics) } : {}),
    },
  };
  const { session } = turn;
  await appendTutorMessages(session, [turn.userMessage, assistantMessage], { source: 'tutor_chat' });
  session.messageCount = turn.earlierCount + 2;
  session.lastMessageAt = new Date();
  if (!session.title || session.title === 'AI Tutor chat' || session.title === 'New chat') {
    session.title = turn.text.slice(0, 60);
  }
  // r4.3 (POST-07): release this turn's lock in the same write as the session
  // update (no extra round trip); the conditional release in the handlers then no-ops.
  if (turn.turnLockId && session.turnLock?.id === turn.turnLockId) {
    session.turnLock = undefined;
    turn.turnLockReleased = true;
  }
  await session.save();
  return { aiResult, assistantMessage, preAttemptRemoved, rolePlayFixed };
}

const replyMeta = (aiResult: TutorReply, method: TeachingMethod) => ({
  intent: aiResult.intent,
  contextFound: aiResult.context_found,
  version: publicVersion(aiResult.version),
  teachingMethod: method,
});

export const sendTutorMessage = asyncHandler(async (req: AuthRequest, res: Response) => {
  const turn = await prepareTutorTurn(req);
  try {
  let reply: TutorReply | null = null;
  if (turn.orchestrator) reply = await queryOrchestratorChat(turn.orchestrator);
  // Orchestrator down or unconfigured: answer with the direct model instead.
  if (!reply && turn.directParams) {
    const params = await turn.directParams();
    reply = await queryDirectTutorModel(params);
    // r4: the hidden assessment line is read and removed before anything is stored or sent.
    if (reply && (turn.language || turn.subjectGrading)) {
      const stripped = stripAssessmentMarkers(reply.answer);
      turn.languageMarker = turn.spoken && turn.language ? guardSpokenMarker(stripped, turn.text) : stripped;
      reply = stripped.text ? { ...reply, answer: stripped.text } : null;
    }
    // TRACK 2 (exampleGuard): a draft whose example answers an item the learner will solve gets ONE regeneration with the reason; if the new draft
    // still hits (or the call fails), the first draft is kept and the reply guards remove the flagged sentences.
    if (reply && turn.language) {
      const hits = exampleGuardCheck(turn.language, reply.answer, turn.text);
      if (hits.length) {
        turn.guardHits = hits.length; turn.guardRegenerated = true;
        const again = await queryDirectTutorModel({ ...params, pedagogy: [params.pedagogy, exampleGuardRegenNote(hits)].filter(Boolean).join('\n\n') });
        if (again) {
          const stripped2 = stripAssessmentMarkers(again.answer);
          if (stripped2.text && !exampleGuardCheck(turn.language, stripped2.text, turn.text).length) { turn.languageMarker = turn.spoken && turn.language ? guardSpokenMarker(stripped2, turn.text) : stripped2; reply = { ...again, answer: stripped2.text }; }
        }
      }
    }
    // liveRolePlay: a scene reply that leaves the scene gets ONE regeneration with the reason (the guards use the beat's fixed line if it still fails).
    const sceneHolder = turn.language ?? (turn.rolePlay ? { rolePlay: turn.rolePlay } : null);
    const sceneNote = reply && sceneHolder ? rolePlayRegenNote(sceneHolder, reply.answer) : undefined;
    if (reply && sceneHolder && sceneNote) {
      const again = await queryDirectTutorModel({ ...params, pedagogy: [params.pedagogy, sceneNote].filter(Boolean).join('\n\n') });
      if (again) {
        const stripped2 = stripAssessmentMarkers(again.answer);
        if (stripped2.text && rolePlayDraftUsable(sceneHolder, stripped2.text)) { turn.languageMarker = turn.spoken && turn.language ? guardSpokenMarker(stripped2, turn.text) : stripped2; reply = { ...again, answer: stripped2.text }; }
      }
    }
    // loadCaps (learning method 5): a reply over the load caps for a child or EAL learner gets ONE regeneration with the reason; the new draft is
    // used only if it is within the caps (and, on a language turn, passes the example guard); otherwise extra numbered steps are cut.
    if (reply && turn.plan?.loadCaps && engineV2('loadCaps') && !loadCheck(reply.answer).within) {
      turn.loadRegenerated = true;
      const again = await queryDirectTutorModel({ ...params, pedagogy: [params.pedagogy, LOAD_REGEN_NOTE].filter(Boolean).join('\n\n') });
      const graded = Boolean(turn.language || turn.subjectGrading);
      const stripped2 = again ? (graded ? stripAssessmentMarkers(again.answer) : null) : null;
      const text2 = again ? (stripped2 ? stripped2.text : again.answer) : '';
      const ok = Boolean(text2) && loadCheck(text2).within && (!turn.language || !exampleGuardCheck(turn.language, text2, turn.text).length) && (!graded || (stripped2 !== null && hasTrustedMarker(stripped2)));
      if (again && ok) { if (stripped2) turn.languageMarker = turn.spoken && turn.language ? guardSpokenMarker(stripped2, turn.text) : stripped2; reply = { ...again, answer: text2 }; }
      else reply = { ...reply, answer: trimSteps(reply.answer) || reply.answer };
    }
    // repairOnce: a graded turn whose reply has no trusted hidden line gets ONE regeneration with the reason; otherwise the first draft stays.
    if (reply && needsRepair({ gradedTurn: Boolean(turn.language || turn.subjectGrading), marker: turn.languageMarker, alreadyRegenerated: Boolean(turn.guardRegenerated), text: reply.answer })) {
      turn.repaired = true;
      const again = await queryDirectTutorModel({ ...params, pedagogy: [params.pedagogy, MISSING_MARKER_NOTE].filter(Boolean).join('\n\n') });
      if (again) {
        const stripped2 = stripAssessmentMarkers(again.answer);
        const safe = !turn.language || !exampleGuardCheck(turn.language, stripped2.text, turn.text).length;
        if (stripped2.text && hasTrustedMarker(stripped2) && safe) { turn.languageMarker = turn.spoken && turn.language ? guardSpokenMarker(stripped2, turn.text) : stripped2; reply = { ...again, answer: stripped2.text }; }
      }
    }
  }
  const { aiResult, assistantMessage } = await finishTutorTurn(turn, reply);
  res.json({
    userMessage: turn.userMessage,
    assistantMessage,
    session: await toSessionResponse(turn.session),
    meta: replyMeta(aiResult, turn.method),
  });
  } finally {
    if (!turn.turnLockReleased) await releaseTurnLock(turn.session.id, turn.turnLockId);
  }
});

// P20: the same turn, streamed as the model writes it (server-sent events), so
// the student sees the first words seconds after the model starts instead of
// waiting for the whole reply. Errors before the stream starts are ordinary
// HTTP errors; after it starts they are an `error` event. Events:
//   user {message} · token {delta} · replace {text} (the model failed or refused
//   mid-reply: show this instead) · done {assistantMessage, meta, session} · error {code, message}
export const streamTutorMessage = asyncHandler(async (req: AuthRequest, res: Response) => {
  const turn = await prepareTutorTurn(req);
  let open = true;
  res.on('close', () => { open = false; });
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  const send = (event: Record<string, unknown>) => { if (open) res.write(`data: ${JSON.stringify(event)}\n\n`); };
  send({ type: 'user', message: turn.userMessage });
  // Keep the connection visibly alive while the turn is prepared.
  const heartbeat = setInterval(() => { if (open) res.write(': waiting\n\n'); }, 5_000);
  try {
    let reply: TutorReply | null = null;
    if (turn.orchestrator) {
      reply = await queryOrchestratorChat(turn.orchestrator);
      if (reply) send({ type: 'token', delta: reply.answer });
    }
    if (!reply && turn.directParams) {
      const params = await turn.directParams();
      const status: StreamStatus = {};
      let answer = '';
      // r4: hidden assessment markers are held back and removed as the text streams
      // (a marker split across chunks never reaches the student).
      const filter = turn.language || turn.subjectGrading ? new AssessmentMarkerFilter() : null;
      for await (const delta of streamDirectTutorModel(params, status)) {
        if (!open) break; // the student left: stop generating (metered as cancelled)
        const visible = filter ? filter.push(delta) : delta;
        if (!visible) continue;
        answer += visible;
        send({ type: 'token', delta: visible });
      }
      if (filter && open) {
        const tail = filter.end();
        if (tail) {
          answer += tail;
          send({ type: 'token', delta: tail });
        }
        turn.languageMarker = turn.spoken && turn.language ? guardSpokenMarker(filterSummary(filter, answer), turn.text) : filterSummary(filter, answer);
      }
      if (!open) {
        if (turn.reservation) await releaseUsage(turn.reservation);
        return;
      }
      // A refusal or a failure mid-reply makes the streamed text unusable: the
      // fallback replaces it below, as the JSON endpoint would answer.
      const ok = answer.trim() && !status.refused && !status.failed;
      reply = ok ? { answer: answer.trim(), intent: 'direct_model', context_found: status.contextFound ?? 0, version: `anthropic:${status.model ?? 'unknown'}` } : null;
    }
    const { aiResult, assistantMessage, preAttemptRemoved, rolePlayFixed } = await finishTutorTurn(turn, reply);
    if (!reply || preAttemptRemoved || rolePlayFixed) send({ type: 'replace', text: aiResult.answer });
    send({ type: 'done', messageId: assistantMessage.id, assistantMessage, meta: replyMeta(aiResult, turn.method), session: await toSessionResponse(turn.session) });
  } catch (error) {
    if (turn.reservation) await releaseUsage(turn.reservation).catch(() => undefined);
    const code = (error as { code?: string }).code || 'TUTOR_STREAM_FAILED';
    logger.error('tutor_stream_failed', { requestId: req.requestId, code, error: serializeError(error) });
    send({ type: 'error', code, message: error instanceof AppError ? error.message : 'The tutor could not finish this reply. Please try again.' });
  } finally {
    clearInterval(heartbeat);
    if (!turn.turnLockReleased) await releaseTurnLock(turn.session.id, turn.turnLockId);
    if (open) res.end();
  }
});

// v2 (memory): the learner's due reviews (mistaken ideas and error types; no learner text). Empty unless the memory feature is on.
export const listDueReviews = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!engineV2('memory') || !req.user?.studentId || !req.user.institutionId) { res.json({ due: [] }); return; }
  const { loadDueReviews } = await import('../services/learnerLanguageProfile');
  const due = await loadDueReviews(req.user.institutionId, req.user.studentId);
  res.json({ due: due.slice(0, 10).map((d) => ({ kind: d.kind, label: d.label, dueSince: d.dueSince ?? null })) });
});

// kidsSpeaking: whether the kids app shows the chat microphone and the live call (environment switch; no user setting).
export const getTutorSpeaking = asyncHandler(async (_req: AuthRequest, res: Response) => {
  res.json(kidsSpeakingInfo());
});
