import { engineV2 } from '../services/engineV2';
import { expressivePersona, openedInEnglish, subjectCueLine, withLookLine, lookLine, panelSide, planTurnCues, secondSentenceAt, startExpressiveCall, stripCueTags, type Cue, type CuePlan, type ExpressiveCall, type VoiceProfile } from '../services/liveExpressive';
import { guardedEmitter } from '../services/guardedStream';
import { guardSpokenMarker, spokenLines } from '../services/spokenInput';
import { DEMO_LIMITS, isDemoSessionInstitution } from '../config/demo';
import { resolveSessionClassId } from '../services/sessionClass';
import { cachedAssignmentTutorPolicy, policyRule } from '../services/tutorHandoff';
import { SentenceSplitter } from '../services/sentenceSplitter';
import { avatarGesturesOn, LiveGestures } from '../services/liveGestures';
import { avatarLiveTutorOn, gatewayConfig, GatewayError, interruptRoom, joinAvatarRoom, startTeacher, stopRoom, teacherState, TEACHER_LIMITED_RETRY_MS, TEACHER_MAX_STARTS, TEACHER_RETRY_MS, type AvatarRoom, type GatewayConfig } from '../services/avatarGateway';
import { LiveSpeech, inOrder } from '../services/liveSpeech';
import { stripMarkdownForSpeech } from '../services/speechText';
import { avatarSpeakingOn, avatarSpeakingUsesAnamVoice, isWavClip, LATENCY_KEEP, MAX_CLIP_BYTES, pronunciationReady, PRONUNCIATION_NOTE_LINE, SPEAKING_PRACTICE_LINE } from '../services/avatarSpeaking';
import { assessPronunciation } from '../services/pronunciation';
import { studentHas } from '../services/accessibility';
import { ageFromBirthDate } from '../services/languageTeachingContext';
import { Student } from '../models/Student';
import { TutorSession } from '../models/TutorSession';
import { appendTutorMessages, loadTutorMessages } from '../services/tutorMessages';
import { prepareSubjectRolePlay, completeSubjectRolePlay, subjectHistoryFrom } from '../services/rolePlaySubject';
import { rolePlayLine, rolePlayActive, guardSceneReply } from '../services/rolePlay';
import { prepareLanguageContext, applyReplyGuards, completeLanguageTurn, languageHistoryFrom, arbitratePedagogy, LANGUAGE_POLICY_VERSION, rolePlayRegenNote, rolePlayDraftUsable, rolePlayCardOf, type ClosingAskStatus } from '../services/languageTurnPipeline'; // the SAME engine the text chat uses
import { AssessmentMarkerFilter, filterSummary, type StrippedReply } from '../services/languageLearningState';
import { generateMessageId } from '../utils/idGenerator';
import { randomUUID } from 'crypto';
import { Response } from 'express';
import { getConfig } from '../config/env';
import { AuthRequest } from '../middleware/auth.middleware';
import { asyncHandler, AppError, creditReservationError } from '../middleware/errorHandler';
import { AvatarSession, IAvatarSession } from '../models/AvatarSession';
import { finalizeAvatarUsage, sweepAvatarUsage } from '../services/avatarUsage';
import { reserveAttempt } from '../services/aiGateway';
import { releaseAiBudget } from '../services/aiBudget';
import { releaseUsage, reserveUsage, settleUsage } from '../services/creditsService';
import { describeSnapshot, getLearnerSnapshot } from '../services/learnerSnapshot';
import { buildTeachingContext } from '../services/learningContext';
import { currentKeyVerdict, startLanguageReads, type LanguageReads } from '../services/languageTeachingContext';
import { registerName, replyRegister } from '../services/arabicRegister';
import { outOfScopeLine, outOfScopeTurn } from '../services/groundedRefusal';
import { arabicInEnglishLessonLine, LESSON_SCOPE_LINE, lessonScopeOn } from '../services/lessonScope';
import { displayArabic, lowTashkeel, stripTashkeel, tashkeelCoverage, TASHKEEL_LINE } from '../services/tashkeel';
import { speakFushaNumbers } from '../services/fushaNumbers';
import { moodOf, ourVoiceOn, warmOurVoice } from '../services/ourVoice';
import { lessonPrompt, lessonToken, listenDetect, listenEngine, listenLang, listenSocketUrl, ourListenConfig, ourListenOn, warmOurListen } from '../services/ourListen';
import { Curriculum } from '../models/Curriculum';
import { sanitizeLanguageSpec } from '../services/languageTeachingContext';
import { resolveTutorFace } from '../services/tutorFaceService';
import { avatarSourcesOn, liveCallSearch, liveSourcesPrompt } from '../services/liveSources';
import type { RetrievedSource } from '../services/curriculumRetrieval';
import {
  curriculumFromCourse,
  isDirectTutorModelConfigured,
  SHOW_VISUAL_MARKER,
  streamDirectTutorModel,
  type TutorCurriculum,
} from '../services/directTutorModel';
import type { ChatHistoryItem } from '../services/enaraOrchestrator';
import { buildCourseTree } from '../services/studentCourseService';
import { logger, serializeError } from '../utils/logging';
import { waitUntil } from '@vercel/functions';
import { detectLanguage, detectLanguageSwitch } from '../services/avatarLanguage';
import { generateBoard, generateVisualAid, isVisualRequest, type BoardUpdate } from '../services/avatarVisuals';
import { boardPrompt, ciSmartScreenOverride, LiveBoard, smartScreenOn } from '../services/smartBoard';
import { boardSource, mayStartBoard } from '../services/boardSafety';
import {
  createTranscriptionToken,
  elevenLabsSttModel,
  isElevenLabsVoiceConfigured,
  isElevenLabsVoiceUsable,
  isVoiceRefusal,
  synthesizeSpeech,
} from '../services/elevenlabsVoice';
import { Readable } from 'stream';

// Live video tutor (replaces the separate avatar adapter service). Anam renders
// the avatar, listens and speaks; the answers come from the curriculum-aware
// Claude tutor, streamed as NDJSON lines the browser feeds to Anam.

type Language = 'english' | 'arabic';
type TurnKind = 'turn' | 'opening' | 'nudge';

function requireAnam() {
  const { anam, unpricedLimits } = getConfig();
  if (!anam) throw new AppError('The live tutor is not configured', 503, 'AVATAR_UNAVAILABLE');
  // Owner decision 2026-11-01 (OD-1): live calls are not capped per session.
  // Optional ANAM_SESSION_RESERVE_USD / ANAM_MAX_SESSION_SECONDS still apply
  // when set; otherwise the school's per-call ceiling (if any) and the
  // environment-wide test-spend cap bound the reservation.
  return { ...anam, reserveUsd: unpricedLimits.anamSessionReserveUsd, maxSeconds: unpricedLimits.anamMaxSessionSeconds };
}

// With ENARA's own voice working, Anam is only the face: it lip-syncs to audio
// the browser passes through. Otherwise Anam listens and speaks itself, and the
// browser streams our text answers to it.
//
// Anam's own listening and voice are set up for Egyptian learners:
// - Arabic calls expect Arabic ('ar'; Anam has no regional codes) through
//   Anam's own recogniser, the one that supports Arabic;
// - learners pause mid-sentence while finding words, so the end of a turn is
//   detected later than the default (0.35 instead of 0.5);
// - a quiet student is never hung up on by Anam (ENARA's call limits apply);
// - the voice is the configured Arabic (Egyptian) or English voice, a woman's
//   voice for faces that are women when one is configured.
type AnamVoices = { voiceIdEn: string; voiceIdAr: string; voiceIdEnFemale?: string; voiceIdArFemale?: string };
function anamVoiceId(language: Language, gender: 'woman' | 'man' | undefined, anam: AnamVoices): string {
  return language === 'arabic'
    ? (gender === 'woman' && anam.voiceIdArFemale) || anam.voiceIdAr
    : (gender === 'woman' && anam.voiceIdEnFemale) || anam.voiceIdEn;
}
export function anamPersonaConfig(opts: {
  serverVoice: boolean;
  language: Language;
  avatarId: string;
  gender?: 'woman' | 'man';
  anam: AnamVoices;
  listeningOptions?: boolean;
  // liveExpressive: Cara 4.1 Express and the Director Notes style (services/liveExpressive.ts); absent = today's call.
  expressive?: Record<string, unknown>;
}): Record<string, unknown> {
  const { serverVoice, language, avatarId, gender, anam } = opts;
  if (serverVoice) {
    // Audio passthrough: no Anam voice, so no voice settings (only the face's model and style).
    const { voiceGenerationOptions: _voice, ...face } = opts.expressive ?? {};
    return { name: 'Enara', avatarId, enableAudioPassthrough: true, ...face };
  }
  const arabic = language === 'arabic';
  const voiceId = anamVoiceId(language, gender, anam);
  return {
    name: 'Enara',
    avatarId,
    voiceId,
    ...(opts.expressive ?? {}),
    // Anam's own LLM stays off: the browser streams our answers to it.
    llmId: 'CUSTOMER_CLIENT_V1',
    languageCode: arabic ? 'ar' : 'en',
    ...(opts.listeningOptions === false
      ? {}
      : {
          voiceDetectionOptions: {
            sttProvider: 'anam',
            endOfSpeechSensitivity: 0.35,
            silenceBeforeSessionEndSeconds: 0,
          },
        }),
  };
}

// anamNoRecording: Anam keeps a video recording and a transcript of every
// session by default. With the switch on, the session-token request asks it to
// keep neither (sessionOptions.dataRetention, Anam docs
// personas/session/recordings); ENARA keeps its own text transcript.
export function anamSessionOptions(): { dataRetention: { recording: false; transcripts: false } } | undefined {
  return engineV2('anamNoRecording') ? { dataRetention: { recording: false, transcripts: false } } : undefined;
}

// liveExpressive: what the token asked Anam for (the face model and style, a child's slower voice) and the voice's provider.
type ExpressiveApplied = { applied: boolean; speed: boolean; voice: VoiceProfile | null };
async function createAnamSessionToken(language: Language, avatarId?: string, opts: { serverVoice: boolean; gender?: 'woman' | 'man'; expressive?: ExpressiveCall } = { serverVoice: false }): Promise<{ token: string; expressive: ExpressiveApplied }> {
  const anam = requireAnam();
  avatarId ||= anam.avatarId;
  const sessionOptions = anamSessionOptions();
  const expr = await expressivePersona(opts.expressive, opts.serverVoice ? undefined : anamVoiceId(language, opts.gender, anam));
  const request = (listeningOptions: boolean, expressive?: Record<string, unknown>) =>
    fetch('https://api.anam.ai/v1/auth/session-token', {
      method: 'POST',
      headers: { Authorization: `Bearer ${anam.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ personaConfig: anamPersonaConfig({ ...opts, language, avatarId: avatarId!, anam, listeningOptions, expressive }), ...(sessionOptions ? { sessionOptions } : {}) }),
      signal: AbortSignal.timeout(15_000),
    });
  let res = await request(true, expr?.fields);
  let applied = Boolean(expr);
  // Should Anam reject the expressive settings (face model, style, voice speed), start today's call instead, with no error.
  if (res.status === 400 && expr) {
    logger.warn('anam_expressive_rejected', { status: res.status });
    applied = false;
    res = await request(true);
  }
  // Should Anam reject the listening settings, start the call without them.
  if (res.status === 400 && !opts.serverVoice) {
    logger.warn('anam_listening_options_rejected', { status: res.status });
    res = await request(false);
  }
  const data = (await res.json().catch(() => ({}))) as { sessionToken?: string };
  if (!res.ok || !data.sessionToken) {
    logger.warn('anam_session_token_failed', { status: res.status });
    throw new AppError('Could not start the live tutor', 502, 'AVATAR_UNAVAILABLE');
  }
  return { token: data.sessionToken, expressive: { applied, speed: applied && Boolean(expr?.speed), voice: expr?.voice ?? null } };
}

// The longest a call may run (the P22 hard stop in findOwnSession), or undefined when no limit is set.
// Read without failing the heartbeat when the full config is not loadable
// (unit callers); a running server always has it. Demo sessions: short calls.
function liveCallMaxSeconds(institutionId?: string): number | undefined {
  let maxSeconds: number | undefined;
  try { maxSeconds = getConfig().unpricedLimits.anamMaxSessionSeconds; } catch { maxSeconds = undefined; }
  if (isDemoSessionInstitution(institutionId)) maxSeconds = Math.min(maxSeconds ?? DEMO_LIMITS.avatarCallSeconds, DEMO_LIMITS.avatarCallSeconds);
  return maxSeconds || undefined;
}

// One database round trip on the common path: the lookup also records the
// request for usage metering (lastActivityAt). `extra` lets a caller fold its
// own guarded update into the same write (the speech character count); when
// that guard fails the call returns null instead of throwing.
async function findOwnSession(req: AuthRequest): Promise<IAvatarSession>;
async function findOwnSession(
  req: AuthRequest,
  extra: { filter: Record<string, unknown>; inc: Record<string, number> },
): Promise<IAvatarSession | null>;
async function findOwnSession(
  req: AuthRequest,
  extra?: { filter: Record<string, unknown>; inc: Record<string, number> },
): Promise<IAvatarSession | null> {
  // Hard stop (P22): past the approved maximum length the call is ended on
  // the server and metered; the browser must start a new, newly reserved one.
  // (New calls cannot start without the limit: see requireAnam.)
  const maxSeconds = liveCallMaxSeconds(req.user!.institutionId);
  const own = { id: req.params.id, userId: req.user!.id, endedAt: null };
  const live = maxSeconds ? { createdAt: { $gte: new Date(Date.now() - maxSeconds * 1000) } } : {};
  const session = await AvatarSession.findOneAndUpdate(
    { ...own, ...live, ...(extra?.filter ?? {}) },
    { $set: { lastActivityAt: new Date() }, ...(extra ? { $inc: extra.inc } : {}) },
    { new: true },
  );
  if (session) return session;
  // Not updated: find out why (rare paths only).
  const existing = await AvatarSession.findOne(own);
  if (!existing) throw new AppError('Avatar session not found', 404);
  if (maxSeconds && Date.now() - existing.createdAt.getTime() > maxSeconds * 1000) {
    await AvatarSession.updateOne({ id: existing.id, endedAt: null }, { $set: { endedAt: new Date() } });
    void finalizeAvatarUsage(existing.id).catch(() => undefined);
    throw new AppError('This live call reached its maximum length. Start a new call to continue.', 410, 'AVATAR_SESSION_LIMIT');
  }
  if (extra) {
    await AvatarSession.updateOne({ id: existing.id }, { $set: { lastActivityAt: new Date() } });
    return null;
  }
  // Ended between the two reads.
  throw new AppError('Avatar session not found', 404);
}

// The voice follows the sentence's own script (Arabic letters -> Arabic), as
// in the browser (frontend/services/voiceText.ts languageOfText).
export function languageOfSentence(text: string): Language {
  const arabic = (text.match(/[\u0600-\u06FF]/g) || []).length;
  const latin = (text.match(/[A-Za-z]/g) || []).length;
  return arabic > 0 && arabic >= latin / 3 ? 'arabic' : 'english';
}

function toLanguage(value: unknown): Language {
  return value === 'arabic' ? 'arabic' : 'english';
}

// The course outline for a call is loaded once and reused for each turn while
// the instance stays warm.
const CURRICULUM_TTL_MS = 10 * 60 * 1000;
const curriculumCache = new Map<string, { curriculum?: TutorCurriculum; curriculumId?: string; at: number }>();

async function loadSessionCurriculum(session: IAvatarSession): Promise<TutorCurriculum | undefined> {
  return (await loadSessionCourse(session)).curriculum;
}
// The enrolment-checked curriculum id is what the language engine reads (same as the chat route).
async function loadSessionCourse(session: IAvatarSession): Promise<{ curriculum?: TutorCurriculum; curriculumId?: string }> {
  if (!session.courseId || !session.studentId) return {};
  const cached = curriculumCache.get(session.id);
  if (cached && Date.now() - cached.at < CURRICULUM_TTL_MS) return cached;
  let curriculum: TutorCurriculum | undefined;
  let curriculumId: string | undefined;
  try {
    const tree = await buildCourseTree(session.studentId, session.courseId);
    curriculumId = tree.curriculumId;
    curriculum = curriculumFromCourse(tree, session.lessonId);
  } catch (error) {
    // Answer without the curriculum if the course can't be loaded. T6: a failure is not cached, so the next turn tries again.
    logger.warn('avatar_course_load_failed', { sessionId: session.id, courseId: session.courseId, error: serializeError(error) });
    return { curriculum, curriculumId };
  }
  if (curriculumCache.size > 200) curriculumCache.delete(curriculumCache.keys().next().value!);
  curriculumCache.set(session.id, { curriculum, curriculumId, at: Date.now() });
  return { curriculum, curriculumId };
}

// Calls a user may start per day. Staff only preview the tutor and aren't
// charged credits, so they get fewer.
const DAILY_SESSIONS = { student: 30, staff: 5 };
// A tutor-chosen visual at most every this many student turns (asked-for ones always draw).
const VISUAL_GAP_TURNS = 3;
// Starts allowed per day, connected or not, as a multiple of the limit above.
const DAILY_START_FACTOR = 3;
// ElevenLabs characters per call (roughly 20 minutes of speech).
const MAX_SPOKEN_CHARS_PER_SESSION = 20_000;
// fushaTashkeel (coordinator, 6 Dec 2026): the cap counts the sentence as written, without tashkeel and before numbers are read out as
// words, so a fusha call (whose voice text is 1.5-2x longer) gets the same speech time as any other.
const speechCapChars = (plain: string): number => stripTashkeel(plain).length;
const speechCharsGuard = (chars: number) => ({
  filter: { spokenChars: { $lte: MAX_SPOKEN_CHARS_PER_SESSION - chars } },
  inc: { spokenChars: chars },
});

function optionalText(value: unknown, max: number): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw new AppError('Invalid live tutor request', 400, 'VALIDATION_ERROR');
  return value.trim().slice(0, max) || undefined;
}

// Anam is configured on this server (the video tutor of today's call). Without it (the KSA lms-test server: owner, 5 Dec 2026, "why do
// we need Anam at all"), a call is our own teacher's room (avatarLiveTutor) or, when the room cannot open, a voice-only lesson in
// ENARA's own voice; Anam is never called.
const anamConfigured = (): boolean => Boolean(getConfig().anam);
// ourVoice: ENARA's own voice (VoxCPM2 on Modal) is a tutor voice in its own right: with the switch on and the service configured,
// a call starts (our teacher's room or a voice-only lesson) without ElevenLabs. ElevenLabs is then only the per-sentence fallback.
const tutorVoiceConfigured = (): boolean => ourVoiceOn() || isElevenLabsVoiceConfigured();
const tutorVoiceUsable = async (): Promise<boolean> => ourVoiceOn() || (await isElevenLabsVoiceUsable());
const ourTeacherPossible = (): boolean => avatarLiveTutorOn() && Boolean(gatewayConfig());

export const startAvatarSession = asyncHandler(async (req: AuthRequest, res: Response) => {
  const anamOn = anamConfigured();
  // No Anam: the call needs ENARA's own voice (our teacher's room speaks with it, and a voice-only lesson is it); without it, no call.
  if (!anamOn && !tutorVoiceConfigured()) {
    throw new AppError('The live tutor is not configured', 503, 'AVATAR_UNAVAILABLE');
  }
  if (!isDirectTutorModelConfigured()) {
    throw new AppError('The live tutor is not configured', 503, 'AVATAR_UNAVAILABLE');
  }
  const raw = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const body = {
    course_id: optionalText(raw.course_id, 120),
    lesson_id: optionalText(raw.lesson_id, 120),
    lesson_title: optionalText(raw.lesson_title, 200),
    subject: optionalText(raw.subject, 100),
    preferred_language: optionalText(raw.preferred_language, 20),
    // smartScreen: the call's layout on this screen ('narrow': a phone, the teacher in a small square tile).
    screen: raw.screen === 'narrow' ? ('narrow' as const) : undefined,
  };
  const isStudent = req.user!.role === 'student';
  // The daily limit counts calls that actually got going (the video connected,
  // or the tutor opened the call): attempts that failed to start must not use
  // up a student's day (seen live: retries locked an account out). A wider
  // cap on every start keeps failed attempts bounded too.
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const limit = isStudent ? DAILY_SESSIONS.student : DAILY_SESSIONS.staff;
  const [connected, started] = await Promise.all([
    AvatarSession.countDocuments({ userId: req.user!.id, createdAt: { $gte: since }, $or: [{ lastHeartbeatAt: { $ne: null } }, { openingUsed: true }] }),
    AvatarSession.countDocuments({ userId: req.user!.id, createdAt: { $gte: since } }),
  ]);
  if (connected >= limit || started >= limit * DAILY_START_FACTOR) {
    throw new AppError('Daily live tutor limit reached. Try again tomorrow.', 429, 'AVATAR_DAILY_LIMIT');
  }
  // A demo session includes a few short calls, whichever role makes them.
  if (isDemoSessionInstitution(req.user!.institutionId)) {
    const demoCalls = await AvatarSession.countDocuments({ institutionId: req.user!.institutionId, $or: [{ lastHeartbeatAt: { $ne: null } }, { openingUsed: true }] });
    if (demoCalls >= DEMO_LIMITS.avatarCallsPerSession) {
      throw new AppError(`The demo includes ${DEMO_LIMITS.avatarCallsPerSession} live tutor calls, and they've been used. The chat tutor is still available.`, 429, 'AVATAR_DAILY_LIMIT');
    }
  }
  // No language asked for: open in the one the student ended their last call in.
  const language = body.preferred_language
    ? toLanguage(body.preferred_language)
    : ((await AvatarSession.findOne({ userId: req.user!.id }).sort({ createdAt: -1 }).select('language').lean())?.language ??
      'english');
  // The face the school chose for this course (or its default).
  const face = await resolveTutorFace(req.user!.institutionId, body.course_id, req.user!.studentId);
  // Budget (P0d): Anam time has no catalogue price, so an enforced school
  // needs a configured reservation ceiling; it is kept until the call is
  // metered (unknown cost is never released as free).
  const sessionId = `av-${randomUUID()}`;
  // Our own teacher (no Anam on this server): its own provider name and its own small per-call ceiling (aiBudget
  // DEFAULT_PER_CALL_BOUNDS, or the school's `avatar_gateway:avatar_session`); the Anam ceiling applies to Anam calls only.
  const avatarProvider = anamOn ? 'anam' : 'avatar_gateway';
  const reserveUsd = anamOn ? getConfig().unpricedLimits.anamSessionReserveUsd : undefined;
  const ticket = await reserveAttempt({ feature: 'avatar_session', provider: avatarProvider, modelName: anamOn ? face?.avatarId || 'anam-default' : 'enara-teacher', ...(reserveUsd ? { boundUsd: reserveUsd } : {}) }, `avatar:${sessionId}`, 48 * 60 * 60 * 1000);
  // avatarLiveTutor: the face is the avatar gateway's LiveKit room, and ENARA listens and speaks itself (the same ElevenLabs
  // listening as a call without the video tutor's voice, for every age); the room's audio is ENARA's own TTS, sent sentence by
  // sentence. No room (switch off, no gateway, voice not usable, or the gateway did not answer): today's call.
  // ourVoice: wake our voice's GPU container now (it loads in about 1.5 minutes cold), so the first replies are not spoken by the
  // fallback voice; never waits and never fails the start.
  warmOurVoice();
  const avatarRoom = await openAvatarRoom(sessionId);
  // No room and no Anam: a voice-only lesson in ENARA's own voice and listening (the same tutor), or no call when that voice is
  // not usable either (the reservation is given back).
  const voiceOnly = !avatarRoom && !anamOn;
  if (voiceOnly && !(await tutorVoiceUsable())) {
    await releaseAiBudget(ticket);
    throw new AppError('The live tutor is not available right now', 503, 'AVATAR_UNAVAILABLE');
  }
  // ENARA's own voice when it works, else the video tutor's voice and listening.
  // avatarSpeaking (owner go 21 Nov 2026): the avatar uses Anam's own speech-to-text and voice; ElevenLabs is not used for it.
  const serverVoice = avatarRoom || voiceOnly ? true : avatarSpeakingUsesAnamVoice() ? false : await tutorVoiceUsable();
  // ourListen: ENARA listens in this call, so wake our listening's GPU container now (about 40 s cold); never waits, never fails.
  if (serverVoice) warmOurListen(fetch, listenLang({ language }));
  // liveExpressive: style by age band on a Cara 4 face (or a CI-only per-call test override on lms-test). Not for the avatar room.
  // smartScreen: the switch, or (proof lessons on lms-test) this call only, for a seed learner with the CI token.
  // With the switch on for everyone, the override still marks a proof lesson's call (the board's model and timing are reported to it).
  const smartTest = await ciSmartScreenOverride(req.headers as Record<string, unknown>, req.user!.email);
  const smartCall = smartScreenOn() || smartTest;
  const expressive: ExpressiveCall & { test?: boolean } = avatarRoom || voiceOnly ? { on: false } : await startExpressiveCall({ headers: req.headers as Record<string, unknown>, institutionId: req.user!.institutionId, studentId: req.user!.studentId, avatarId: face?.avatarId || requireAnam().avatarId });
  let sessionToken: string | undefined;
  let expressiveApplied: ExpressiveApplied = { applied: false, speed: false, voice: null };
  if (!avatarRoom && !voiceOnly) {
    try {
      ({ token: sessionToken, expressive: expressiveApplied } = await createAnamSessionToken(language, face?.avatarId, { serverVoice, gender: face?.gender, expressive }));
    } catch (error) {
      await releaseAiBudget(ticket);
      throw error;
    }
  }
  // Meter this user's earlier calls that ended or were abandoned unmetered.
  await sweepAvatarUsage({ userId: req.user!.id, limit: 20 }).catch((error) =>
    logger.error('avatar_usage_sweep_failed', { error: serializeError(error) }),
  );

  const now = new Date();
  const session = await AvatarSession.create({
    id: sessionId,
    userId: req.user!.id,
    studentId: req.user!.studentId,
    institutionId: req.user!.institutionId,
    role: req.user!.role,
    lastActivityAt: now,
    courseId: body.course_id,
    lessonId: body.lesson_id,
    lessonTitle: body.lesson_title,
    subject: body.subject,
    language,
    avatarId: face?.avatarId,
    voiceGender: face?.gender,
    speech: serverVoice ? 'server' : 'avatar',
    avatarProvider,
    ...(voiceOnly ? { voiceOnly: true } : {}),
    ...(expressive.on ? { expressive: { on: true, band: expressive.band, cara4: expressiveApplied.applied } } : {}),
    ...(avatarRoom ? { avatarRoom: avatarRoom.room, avatarSeq: 0, avatarEpoch: 0, avatarStarts: 1, avatarStartedAt: now } : {}),
    // smartScreen on a phone: the teacher's video is made square for the tile (its corner mark stays inside).
    ...(avatarRoom && body.screen === 'narrow' && smartCall ? { avatarAspect: '1:1' } : {}),
    ...(smartTest ? { smartScreenTest: true } : {}),
  });
  // avatarLiveTutor: the teacher is brought in as the lesson opens (a cold GPU takes about 43 s); the browser uses ENARA's own
  // voice until the teacher's video arrives in the room.
  const roomGw = avatarRoom ? liveAvatarGateway(session) : null;
  if (roomGw) waitUntil(bringTeacher(roomGw, session.id, session.avatarAspect));

  // Students' calls are kept as a transcript with their tutor chats.
  if (req.user!.studentId) {
    const classId = await resolveSessionClassId({ studentId: req.user!.studentId, institutionId: req.user!.institutionId, courseId: body.course_id }); // multi-class S7
    await TutorSession.create({
      id: session.id,
      studentId: req.user!.studentId,
      institutionId: req.user!.institutionId,
      title: body.lesson_title ? `Live call: ${body.lesson_title}` : 'Live tutor call',
      courseId: body.course_id,
      ...(classId ? { classId } : {}),
      lessonId: body.lesson_id,
      lessonTitle: body.lesson_title,
      mode: 'voice',
      messageCount: 0,
      lastMessageAt: new Date(),
    });
  }

  res.json({
    session_id: session.id,
    // Neutral names: the browser sees no provider names ('video' is the
    // lip-synced face; speech 'server' is ENARA's own voice pipeline).
    // 'voice': no video at all (no Anam on this server and our teacher's room could not open): ENARA's own voice carries the lesson.
    provider: voiceOnly ? 'voice' : 'video',
    ...(sessionToken ? { session_token: sessionToken } : {}),
    // avatarLiveTutor: the room to watch (LiveKit address and a subscribe-only viewer token; never the server token).
    ...(avatarRoom ? { avatar_room: { url: avatarRoom.url, token: avatarRoom.token } } : {}),
    speech: serverVoice ? 'server' : 'avatar',
    fallback_reason: voiceOnly ? (ourTeacherPossible() ? 'teacher_unavailable' : 'video_unavailable') : null,
    // avatarSpeaking: record short sentence clips for pronunciation feedback (adults only, provider ready).
    pronunciation: await pronunciationClipsFor(session.studentId, req.user!.institutionId),
    // Live call controls the browser may show (each its own switch); absent when none is on.
    ...liveCallFeatures({ smartScreen: smartTest }),
    // The CI screenshot run only (per-call test override): what the call was started with. Names and numbers, no ids.
    // liveExpressive: the browser pulses a drawing's panel when it opens, on the side the face is turned to.
    ...(expressive.on && expressiveApplied.applied ? { expressive: { panel: panelSide(face?.avatarId || requireAnam().avatarId) } } : {}),
    ...(expressive.test ? { expressive_test: { on: expressive.on, band: expressive.band ?? null, cara4: expressiveApplied.applied, speed: expressiveApplied.speed, voice: expressiveApplied.voice } } : {}),
  });
});

// avatarLiveTutor: the session's next sentence number for the avatar room (increasing across the call).
// null: the student talked over this reply (a barge-in since it started), so none of it is sent any more.
async function nextAvatarSeq(sessionId: string, epoch: number): Promise<number | null> {
  const s = await AvatarSession.findOneAndUpdate({ id: sessionId, avatarEpoch: epoch }, { $inc: { avatarSeq: 1 } }, { new: true, projection: { avatarSeq: 1 } }).lean();
  return s ? Math.max(0, (s.avatarSeq ?? 1) - 1) : null;
}

// The "avs" command (the teacher into the room). Refused (all the gateway's teachers busy: 503; the room's starts this hour: 429;
// anything else): the lesson goes on in ENARA's own voice and the browser asks again later (restartAvatarTeacher). Logged once
// per change, not on every retry.
async function bringTeacher(gw: GatewayConfig & { room: string }, sessionId: string, aspect?: string | null): Promise<boolean> {
  let error: unknown;
  try {
    await startTeacher(gw, gw.room, { aspect });
  } catch (e) {
    error = e ?? new Error('start failed');
  }
  const state = teacherState(error);
  const before = await AvatarSession.findOneAndUpdate({ id: sessionId }, { $set: { avatarTeacher: state } }, { new: false, projection: { avatarTeacher: 1 } }).lean().catch(() => null);
  if (state !== 'ok' && before?.avatarTeacher !== state) {
    logger.warn('avatar_teacher_unavailable', { session: sessionId, state, reason: error instanceof GatewayError ? error.reason : 'error', status: error instanceof GatewayError ? error.status ?? null : null });
  } else if (state === 'ok' && before?.avatarTeacher && before.avatarTeacher !== 'ok') {
    logger.info('avatar_teacher_back', { session: sessionId, after: before.avatarTeacher });
  }
  return state === 'ok';
}

// avatarLiveTutor: a room on the avatar gateway with the teacher in it, or null for today's call. Never fails the start.
async function openAvatarRoom(sessionId: string): Promise<AvatarRoom | null> {
  if (!avatarLiveTutorOn()) return null;
  const cfg = gatewayConfig();
  if (!cfg) {
    logger.warn('avatar_room_unavailable', { session: sessionId, reason: 'not_configured' });
    return null;
  }
  if (!(await tutorVoiceUsable())) {
    logger.warn('avatar_room_unavailable', { session: sessionId, reason: 'voice_unusable' });
    return null;
  }
  try {
    return await joinAvatarRoom(cfg, { timeoutMs: 5000 });
  } catch (error) {
    logger.warn('avatar_room_unavailable', { session: sessionId, reason: error instanceof GatewayError ? error.reason : 'error', status: error instanceof GatewayError ? error.status ?? null : null });
    return null;
  }
}

// avatarLiveTutor: the gateway of a call whose avatar room is live (the switch on, the gateway configured), else null.
function liveAvatarGateway(session: { avatarRoom?: string }): (GatewayConfig & { room: string }) | null {
  if (!session.avatarRoom || !avatarLiveTutorOn()) return null;
  const cfg = gatewayConfig();
  return cfg ? { ...cfg, room: session.avatarRoom } : null;
}

// avatarLiveTutor: the student talked over the avatar: the room drops what is queued and stops the current sentence, and the reply
// being spoken sends nothing more (its next sentence number is refused).
export const interruptAvatarRoom = asyncHandler(async (req: AuthRequest, res: Response) => {
  const session = await findOwnSession(req);
  const gw = liveAvatarGateway(session);
  if (gw) {
    await AvatarSession.updateOne({ id: session.id }, { $inc: { avatarEpoch: 1 } });
    await interruptRoom(gw, gw.room).catch((error) =>
      logger.warn('avatar_room_interrupt_failed', { session: session.id, reason: error instanceof GatewayError ? error.reason : 'error', status: error instanceof GatewayError ? error.status ?? null : null }),
    );
  }
  res.status(204).end();
});

// avatarLiveTutor: the teacher is not in the room (it left: idle or the time limit; or its start was refused: all teachers busy, or
// the room's starts this hour): bring it into the same room again. The browser asks when the teacher leaves and every 60 s while it
// is away. 204 when asked for; 429 when too soon (60 s after the last start, 10 minutes after a 429 from the gateway) or after the
// call's TEACHER_MAX_STARTS (the browser keeps ENARA's own voice); 404 when the call has no live avatar room.
export const restartAvatarTeacher = asyncHandler(async (req: AuthRequest, res: Response) => {
  const session = await findOwnSession(req);
  const gw = liveAvatarGateway(session);
  if (!gw) throw new AppError('This call has no avatar room', 404, 'NOT_FOUND');
  const now = Date.now();
  const claimed = await AvatarSession.updateOne(
    {
      id: session.id,
      $and: [
        { $or: [{ avatarStarts: { $lt: TEACHER_MAX_STARTS } }, { avatarStarts: null }] },
        { $or: [
          { avatarStartedAt: null },
          { avatarTeacher: 'limited', avatarStartedAt: { $lte: new Date(now - TEACHER_LIMITED_RETRY_MS) } },
          { avatarTeacher: { $ne: 'limited' }, avatarStartedAt: { $lte: new Date(now - TEACHER_RETRY_MS) } },
        ] },
      ],
    },
    { $inc: { avatarStarts: 1 }, $set: { avatarStartedAt: new Date(now) } },
  );
  if (!claimed.modifiedCount) throw new AppError('The tutor is already on the way', 429, 'AVATAR_TEACHER_LIMIT');
  logger.info('avatar_teacher_restart', { session: session.id, starts: (session.avatarStarts ?? 0) + 1, after: session.avatarTeacher ?? null });
  waitUntil(bringTeacher(gw, session.id, session.avatarAspect));
  res.status(204).end();
});

// Live call controls (ENARA_ENGINE_V2 named switches, off by default): only the ones that are on are listed.
export function liveCallFeatures(test: { smartScreen?: boolean } = {}): { features?: { mute?: true; captions?: true; timeUsed?: true; smartScreen?: true; joinSpeech?: true } } {
  const features: { mute?: true; captions?: true; timeUsed?: true; smartScreen?: true; joinSpeech?: true } = {};
  if (engineV2('liveMute')) features.mute = true;
  if (engineV2('liveCaptions')) features.captions = true;
  if (engineV2('liveTimeUsed')) features.timeUsed = true;
  if (engineV2('smartScreen') || test.smartScreen) features.smartScreen = true;
  if (engineV2('liveJoinSpeech')) features.joinSpeech = true;
  return Object.keys(features).length ? { features } : {};
}

// liveTimeUsed: the learner's live calls today, by the same rules as the daily limit in startAvatarSession
// (the same 24-hour window; only calls that got going count as used; failed starts count only toward the
// wider start cap), minutes used today, and the longest a call may run (null: no limit). One indexed read
// (userId; at most the day's starts, which the start cap bounds); no provider is called. 404 when the switch is off.
export const getLiveUsage = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!engineV2('liveTimeUsed')) throw new AppError('Not found', 404, 'NOT_FOUND');
  const now = Date.now();
  const since = new Date(now - 24 * 60 * 60 * 1000);
  const limit = req.user!.role === 'student' ? DAILY_SESSIONS.student : DAILY_SESSIONS.staff;
  const maxSeconds = liveCallMaxSeconds(req.user!.institutionId);
  const calls = await AvatarSession.find({ userId: req.user!.id, createdAt: { $gte: since } })
    .select('createdAt endedAt usageEndAt lastActivityAt lastHeartbeatAt openingUsed')
    .lean();
  const going = calls.filter((c) => c.lastHeartbeatAt != null || c.openingUsed === true);
  let left = Math.max(0, Math.min(limit - going.length, limit * DAILY_START_FACTOR - calls.length));
  if (isDemoSessionInstitution(req.user!.institutionId)) {
    const demoCalls = await AvatarSession.countDocuments({ institutionId: req.user!.institutionId, $or: [{ lastHeartbeatAt: { $ne: null } }, { openingUsed: true }] });
    left = Math.min(left, Math.max(0, DEMO_LIMITS.avatarCallsPerSession - demoCalls));
  }
  // A call's time: start to its end, or for one still open to the last request seen (heartbeats arrive once a minute).
  const seconds = going.reduce((sum, c) => {
    const end = (c.endedAt ?? c.usageEndAt ?? c.lastActivityAt ?? c.createdAt).getTime();
    const s = Math.max(0, (Math.min(end, now) - c.createdAt.getTime()) / 1000);
    return sum + (maxSeconds ? Math.min(s, maxSeconds) : s);
  }, 0);
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    callsUsedToday: going.length,
    callsLeftToday: left,
    dailyLimit: limit,
    secondsUsedToday: Math.round(seconds),
    minutesUsedToday: Math.round(seconds / 60),
    maxCallSeconds: maxSeconds ?? null,
  });
});

// Enara admins only (route): the video tutor's voice catalogue, filtered by a
// search (name, description or tags) and/or accent country (country=EG for
// Egyptian voices), plus the voices and listening settings in use now.
export const listAvatarVoices = asyncHandler(async (req: AuthRequest, res: Response) => {
  const anam = requireAnam();
  const search = typeof req.query.search === 'string' ? req.query.search.slice(0, 60) : '';
  const country = typeof req.query.country === 'string' ? req.query.country.toUpperCase().slice(0, 2) : '';
  const { voiceIdEn, voiceIdAr, voiceIdEnFemale, voiceIdArFemale } = anam;
  const configured = new Map<string, string>(
    ([['english', voiceIdEn], ['arabic', voiceIdAr], ['english_woman', voiceIdEnFemale], ['arabic_woman', voiceIdArFemale]] as Array<[string, string | undefined]>)
      .filter((e): e is [string, string] => Boolean(e[1]))
      .map(([use, id]) => [id, use]),
  );
  // provider and model: whether a voice can be slowed (liveExpressive: ElevenLabs v3/v4 cannot).
  const summary = (v: Record<string, unknown>) => ({ id: v.id, name: v.displayName, gender: v.gender, country: v.country, description: v.description, tags: v.displayTags, sample: v.sampleUrl, provider: v.provider ?? null, model: v.providerModelId ?? null });
  const inUse: Array<Record<string, unknown>> = [];
  const voices: Array<Record<string, unknown>> = [];
  for (let page = 1; page <= 10; page++) {
    const qs = new URLSearchParams({ page: String(page), perPage: '100' });
    const r = await fetch(`https://api.anam.ai/v1/voices?${qs}`, { headers: { Authorization: `Bearer ${anam.apiKey}` }, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new AppError('Could not list voices', 502, 'AVATAR_UNAVAILABLE');
    const data = (await r.json()) as { data?: Array<Record<string, unknown>>; meta?: { lastPage?: number } };
    for (const v of data.data ?? []) {
      // The voices the tutor uses now, whatever the filter.
      const use = configured.get(String(v.id));
      if (use) inUse.push({ use, ...summary(v) });
      if (country && String(v.country ?? '').toUpperCase() !== country) continue;
      const text = `${v.displayName ?? ''} ${v.description ?? ''} ${(v.displayTags as string[] | undefined)?.join(' ') ?? ''}`.toLowerCase();
      if (search && !text.includes(search.toLowerCase())) continue;
      voices.push(summary(v));
    }
    if (!data.meta?.lastPage || page >= data.meta.lastPage) break;
  }
  res.json({
    current: { voiceIdEn, voiceIdAr, voiceIdEnFemale: voiceIdEnFemale ?? null, voiceIdArFemale: voiceIdArFemale ?? null },
    inUse,
    listening: { arabic: anamPersonaConfig({ serverVoice: false, language: 'arabic', avatarId: anam.avatarId, anam }), english: anamPersonaConfig({ serverVoice: false, language: 'english', avatarId: anam.avatarId, anam }) },
    voices,
  });
});

export const switchAvatarLanguage = asyncHandler(async (req: AuthRequest, res: Response) => {
  const session = await findOwnSession(req);
  const language = toLanguage((req.body as { target_language?: string }).target_language);
  // A call without Anam (our own teacher's room on a server without Anam, or voice only): ENARA's own voice follows the language;
  // nothing to renew.
  if (session.voiceOnly || session.avatarProvider === 'avatar_gateway') {
    session.language = language;
    await session.save();
    res.json({ language });
    return;
  }
  // A new Anam session token is new provider time: reserve it before asking
  // (P0d/P14 caps), and give it back if Anam refuses. Kept whole otherwise.
  const ticket = await reserveAttempt({ feature: 'avatar_session', provider: 'anam', modelName: session.avatarId || 'anam-default', ...(requireAnam().reserveUsd ? { boundUsd: requireAnam().reserveUsd } : {}) }, `avatar:${session.id}:switch:${randomUUID()}`, 48 * 60 * 60 * 1000);
  let sessionToken: string;
  try {
    ({ token: sessionToken } = await createAnamSessionToken(language, session.avatarId, { serverVoice: session.speech === 'server', gender: session.voiceGender, expressive: session.expressive?.on && session.expressive.cara4 ? { on: true, band: session.expressive.band, cara4: true } : undefined }));
  } catch (error) {
    await releaseAiBudget(ticket);
    throw error;
  }
  session.language = language;
  await session.save();
  res.json({ session_token: sessionToken, language });
});

// avatarSpeaking: one sentence the learner just said (16 kHz mono WAV, at most 15 s) scored for pronunciation against what was heard. Adults
// only (no minors before consent); the audio is never stored: scored, then dropped. The feedback is kept for the next reply's one tip.
// Accessibility week 1: no pronunciation marks for a student whose teacher or director chose so (noPronunciationMarks).
async function pronunciationClipsFor(studentId?: string, institutionId?: string): Promise<boolean> {
  if (!avatarSpeakingOn() || !studentId) return false;
  if (await studentHas(studentId, institutionId, 'noPronunciationMarks')) return false;
  const st = await Student.findOne({ id: studentId }).select('birthDate').lean().catch(() => null);
  return pronunciationReady(ageFromBirthDate((st as { birthDate?: Date } | null)?.birthDate, new Date())).ok;
}
export const submitAvatarPronunciation = asyncHandler(async (req: AuthRequest, res: Response) => {
  const session = await findOwnSession(req);
  if (!avatarSpeakingOn()) throw new AppError('Not found', 404, 'NOT_FOUND');
  if (await studentHas(session.studentId, req.user!.institutionId, 'noPronunciationMarks')) { res.status(403).json({ ok: false, code: 'no_pronunciation_marks' }); return; }
  const student = session.studentId ? await Student.findOne({ id: session.studentId }).select('birthDate').lean() : null;
  const ready = pronunciationReady(ageFromBirthDate((student as { birthDate?: Date } | null)?.birthDate, new Date()));
  if (!ready.ok) { res.status(ready.reason === 'provider_unavailable' ? 503 : 403).json({ ok: false, code: ready.reason }); return; }
  const b = (req.body ?? {}) as { audio?: unknown; reference_text?: unknown };
  const audio = typeof b.audio === 'string' && b.audio.length <= Math.ceil(MAX_CLIP_BYTES / 3) * 4 ? Buffer.from(b.audio, 'base64') : null;
  const text = typeof b.reference_text === 'string' ? b.reference_text.trim().slice(0, 300) : '';
  if (!audio || !isWavClip(audio) || !text) throw new AppError('A short WAV clip and the sentence heard are required', 400, 'BAD_CLIP');
  const started = Date.now();
  const { feedback } = await assessPronunciation({ audio, contentType: 'audio/wav; codecs=audio/pcm; samplerate=16000', referenceText: text });
  const words = feedback.focus.map((f) => f.word).slice(0, 2);
  await AvatarSession.updateOne({ id: session.id }, { $set: { lastPronunciation: { summary: feedback.summary.slice(0, 200), words, at: new Date() } } });
  logger.info('avatar_pronunciation', { session: session.id, ms: Date.now() - started, audioSeconds: Math.round(((audio.length - 44) / 32000) * 10) / 10 });
  res.json({ ok: true, summary: feedback.summary, focus: words });
});

// The English listening pool's prompt (ourListenEn): the lesson's own title and target vocabulary, best effort (never fails the call).
async function listenTerms(session: IAvatarSession): Promise<string | undefined> {
  const terms: string[] = [];
  try {
    const { curriculumId } = await loadSessionCourse(session);
    if (curriculumId && session.lessonId) {
      const cur = await Curriculum.findOne({ id: curriculumId }, { chapters: 1 }).lean();
      const ch = cur?.chapters?.find((c) => c.id === session.lessonId);
      terms.push(...(sanitizeLanguageSpec(ch?.languageSpec)?.vocabulary ?? []));
    }
  } catch {
    // the title alone
  }
  return lessonPrompt(session.lessonTitle, terms);
}

// Short-lived token the browser uses to stream the microphone to ElevenLabs
// real-time transcription (end of each sentence and its language detected there).
// ourVoice: a call can now start without ElevenLabs (our voice speaks); until our own listening is added (ENARA_VOICE_STT_URL, same
// Modal app) such a call has no transcription, and the browser is told so with STT_UNAVAILABLE: the lesson goes on with written answers.
export const createAvatarSttToken = asyncHandler(async (req: AuthRequest, res: Response) => {
  const session = await findOwnSession(req);
  // ourListen: ENARA's own listening (Meta Omnilingual on Modal). The browser streams to it with this call's token and falls back to
  // ElevenLabs by itself (asking again with ?fallback=1) when it cannot open or is not live in time. With no ElevenLabs on this
  // server (fallback: false) there is nothing to fall back to: the browser keeps opening ours, and ?fallback=1 still answers ours.
  const elevenLabs = isElevenLabsVoiceConfigured();
  const cfg = ourListenOn() && (req.query.fallback !== '1' || !elevenLabs) ? ourListenConfig() : null;
  if (cfg) {
    const lang = listenLang(session);
    const engine = listenEngine(cfg, lang);
    const prompt = engine === 'whisper' ? await listenTerms(session) : undefined;
    const detect = listenDetect(engine, lang); // ourListenLangDetect: Arabic speech in an English lesson is written in Arabic
    res.json({ provider: 'enara', url: listenSocketUrl(cfg, lessonToken(cfg, String(req.params.id), lang), engine, prompt, detect), lang, engine, detect, fallback: elevenLabs });
    return;
  }
  if (!isElevenLabsVoiceConfigured()) {
    throw new AppError('Voice transcription is not configured', 503, ourVoiceOn() ? 'STT_UNAVAILABLE' : 'AVATAR_UNAVAILABLE');
  }
  res.json({ token: await createTranscriptionToken({ sessionId: String(req.params.id) }), model_id: elevenLabsSttModel() });
});

// One sentence of the tutor's reply as raw 16 kHz PCM for Anam's lip-sync.
export const speakAvatarText = asyncHandler(async (req: AuthRequest, res: Response) => {
  const body = req.body as { session_id?: string; text?: string; language?: string; seq?: unknown };
  req.params.id = String(body.session_id || '');
  if (!tutorVoiceConfigured()) {
    throw new AppError('Voice is not configured', 503, 'AVATAR_UNAVAILABLE');
  }
  const text = typeof body.text === 'string' ? stripMarkdownForSpeech(body.text) : '';
  if (!text || text.length > 1000) throw new AppError('Text must be 1-1000 characters', 400, 'VALIDATION_ERROR');
  // Speech costs per character: cap it per call. Counted in the same write
  // that finds the call, so speech starts after one database round trip.
  const session = await findOwnSession(req, speechCharsGuard(speechCapChars(text)));
  if (!session) throw new AppError('This call has reached its speech limit', 429, 'AVATAR_SPEECH_LIMIT');

  const audio = await synthesizeSpeech(
    text,
    body.language ? toLanguage(body.language) : session.language,
    session.voiceGender,
    'pcm_16000',
    // seq: the sentence's place in the call, so sentences asked together reach the voice in order (ourVoice.ts, JOIN_WAIT_MS).
    { sessionId: session.id, seq: typeof body.seq === 'number' ? body.seq : undefined },
  ).catch((error) => {
    // Refused: the browser restarts the call with the video tutor's voice.
    if (isVoiceRefusal(error)) throw new AppError('The tutor voice is unavailable', 503, 'AVATAR_VOICE_UNAVAILABLE');
    throw error;
  });
  res.setHeader('Content-Type', 'audio/L16; rate=16000; channels=1');
  res.setHeader('Cache-Control', 'no-store');
  Readable.fromWeb(audio as Parameters<typeof Readable.fromWeb>[0])
    .on('error', (error) => {
      logger.warn('avatar_speech_failed', { error: serializeError(error) });
      res.destroy(error);
    })
    .pipe(res);
});

export const endAvatarSession = asyncHandler(async (req: AuthRequest, res: Response) => {
  // The first end wins, so a repeated close cannot move the end time.
  const ended = await AvatarSession.findOneAndUpdate({ id: req.params.id, userId: req.user!.id, endedAt: null }, { endedAt: new Date() }, { projection: { avatarRoom: 1 } });
  // avatarLiveTutor: the room's session ends with the call and its GPU is freed (best effort; never delays the close).
  const gw = ended ? liveAvatarGateway(ended) : null;
  if (gw) waitUntil(stopRoom(gw, gw.room).catch((error) => logger.warn('avatar_room_stop_failed', { session: String(req.params.id), reason: error instanceof GatewayError ? error.reason : 'error' })));
  const owned = await AvatarSession.exists({ id: req.params.id, userId: req.user!.id });
  // Metering never blocks or fails the close; the sweep retries it.
  if (owned) {
    await finalizeAvatarUsage(String(req.params.id)).catch((error) =>
      logger.error('avatar_usage_finalize_failed', { sessionId: String(req.params.id), error: serializeError(error) }),
    );
  }
  res.status(204).end();
});

// The browser reports, about once a minute while Anam's stream is connected,
// that the call is live, with Anam's session id for reconciliation. Evidence
// of a live connection for metering, not Anam's billing record.
export const avatarHeartbeat = asyncHandler(async (req: AuthRequest, res: Response) => {
  const session = await findOwnSession(req);
  const raw = (req.body as { provider_session_id?: unknown })?.provider_session_id;
  const providerId = typeof raw === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(raw) ? raw : undefined;
  const update: Record<string, unknown> = { $set: { lastHeartbeatAt: new Date() } };
  if (providerId && (session.providerSessionIds?.length ?? 0) < 20) update.$addToSet = { providerSessionIds: providerId };
  await AvatarSession.updateOne({ id: session.id }, update);
  res.status(204).end();
});

// No second avatar provider is configured, so there is nothing to fall back to.
export const avatarFallback = asyncHandler(async (_req: AuthRequest, _res: Response) => {
  throw new AppError('No fallback avatar is configured', 503, 'AVATAR_FALLBACK_UNAVAILABLE');
});

// The browser polls this for the side panel's visual aid.
export const getAvatarArtifact = asyncHandler(async (req: AuthRequest, res: Response) => {
  const session = await findOwnSession(req);
  // smartScreen proof lessons only: which model drew the board and how long it took.
  res.json({ html: session.artifactHtml || null, ...(session.smartScreenTest && session.boardLog ? { board: session.boardLog } : {}) });
});

// The tutor announcing a visual in its own words ("I'm putting a table on the screen").
export const SAYS_ON_SCREEN = /\b(on (the|your) screen|on the panel|putting (up )?(a|an|the|some) \w+( \w+)? (up|on)|let me (draw|show you)|i'?ll (draw|show you))\b|على الشاشة|هرسم|هرسملك|هوريك/i;

// A student turn worth a picture: a question or request of four words or more,
// not a greeting or a one-word answer.
export function wantsAutoVisual(text: string): boolean {
  // A greeting or thanks before the question ("مرحبا يا أستاذ. كيف أحل ...", 7 Dec 2026) does not hide the question after it.
  const GREETING = /^(hi|hello|hey|thanks|thank you|ok|okay|yes|no|bye|goodbye|اهلا|أهلا|مرحبا|شكرا|ماشي|تمام|اه|لا)(?=$|[\s,.!?،؟])/i;
  let rest = text.trim();
  if (GREETING.test(rest)) {
    const cut = rest.search(/[.!?؟،,]\s/);
    if (cut < 0) return false;
    rest = rest.slice(cut + 1).trim();
  }
  const words = rest.split(/\s+/).filter(Boolean);
  if (words.length < 4) return false;
  return !GREETING.test(rest);
}

export const streamAvatarAnswer = asyncHandler(async (req: AuthRequest, res: Response) => {
  const body = req.body as {
    session_id?: string;
    messages?: { role?: string; content?: string }[];
    // Set when the browser's transcription already detected the spoken language.
    language?: string;
    // 'opening': the tutor starts the call. 'nudge': the student has gone quiet
    // after a question. Both are started by the tutor, so they aren't charged.
    kind?: string;
    // The browser wants the reply's speech in this response (ElevenLabs
    // mode): saves a second round trip per sentence.
    speak?: boolean;
    // avatarLiveTutor: the browser is showing the call's avatar room and hears its audio track, so the reply's speech goes to the room.
    avatar?: boolean;
  };
  const turnStartedAt = Date.now();
  // Setup breakdown (owner, 9 Dec 2026: about 4 s passed before each live reply started): when each setup step was done, in ms from
  // the turn's start (numbers only). Logged in avatar_turn_timing and sent on the reply's headers (X-Enara-Setup).
  const setupAt: Record<string, number> = {};
  const done = (step: string) => { setupAt[step] ??= Date.now() - turnStartedAt; };
  const timed = <T,>(step: string, p: Promise<T>): Promise<T> => p.then((v) => { done(step); return v; });
  const kind: TurnKind = body.kind === 'opening' || body.kind === 'nudge' ? body.kind : 'turn';
  req.params.id = String(body.session_id || '');
  const session = await findOwnSession(req);
  done('session');
  const heardLanguage = body.language ? toLanguage(body.language) : undefined;

  let messages: ChatHistoryItem[] = (Array.isArray(body.messages) ? body.messages : [])
    .filter((m) => typeof m?.content === 'string' && m.content.trim())
    .slice(-13)
    .map((m) => ({ role: m.role === 'user' ? 'user' : 'assistant', content: String(m.content).slice(0, 4000) }));
  // Tutor-started turns aren't charged, so the server decides when they may happen,
  // and they can't carry a new student question.
  if (kind === 'opening') {
    const claimed = await AvatarSession.updateOne(
      { id: session.id, openingUsed: { $ne: true } },
      { $set: { openingUsed: true, freeNudgesLeft: 1 } },
    );
    if (!claimed.modifiedCount) throw new AppError('The call has already started', 409, 'AVATAR_TURN_REJECTED');
    messages = [];
  } else if (kind === 'nudge') {
    const claimed = await AvatarSession.updateOne(
      { id: session.id, freeNudgesLeft: { $gt: 0 } },
      { $inc: { freeNudgesLeft: -1 } },
    );
    if (!claimed.modifiedCount) throw new AppError('No hint is due', 409, 'AVATAR_TURN_REJECTED');
    // A nudge follows the tutor's question: drop anything the student "said" after it.
    while (messages.length && messages[messages.length - 1].role === 'user') messages.pop();
    messages = messages.slice(-6).map((m) => ({ ...m, content: m.content.slice(0, 600) }));
  }
  const last = kind === 'turn' ? messages.pop() : undefined;
  if (kind === 'turn' && (!last || last.role !== 'user')) {
    throw new AppError('A student message is required', 400, 'VALIDATION_ERROR');
  }

  // Reply language: an explicit request ("speak Arabic") pins it; otherwise the
  // pin, otherwise the language the transcription heard.
  let spokenLanguage: Language | undefined;
  let pinned = session.pinnedLanguage;
  if (last) {
    const detected = detectLanguage(last.content);
    if (detected.source === 'explicit') pinned = detected.language;
    spokenLanguage = heardLanguage ? pinned || heardLanguage : undefined;
    logger.info('avatar_turn_language', {
      session: session.id,
      heard: heardLanguage ?? null,
      text: detected.language,
      textSource: detected.source,
      pinned: pinned ?? null,
      reply: spokenLanguage ?? null,
    });
  } else {
    spokenLanguage = pinned || session.language;
  }

  // Assignment tutor policy applies to calls too. Checked first and briefly
  // cached (a blocked tutor must not spend anything), while the rest of the
  // setup starts in parallel below.
  const tutorPolicy = session.studentId ? await cachedAssignmentTutorPolicy(session.studentId) : { policy: null };
  done('policy');
  if (tutorPolicy.policy === 'blocked') throw new AppError('The AI tutor is off while an assignment is open', 403, 'TUTOR_BLOCKED');

  // Board safety (owner, 12 Dec 2026): the board no longer starts here from the student's question. It is drawn from the lesson and
  // the tutor's reply once the reply's text is written (drawBoard below), so a misheard or off-lesson sentence cannot steer it.

  // Independent setup runs in parallel: every millisecond here is silence on the call.
  // Student turns are counted so the tutor puts up a new visual only every few
  // turns (seen live: one on every answer); asked-for visuals always draw.
  // avatarTeach: the call gets the SAME teaching inputs as the text chat (lesson-planner history and verdict, the full method text,
  // quick check / listen-and-do / task step / reviews due, the textbook line, and the teaching record on the stored reply).
  const fullTeach = engineV2('avatarTeach') && Boolean(session.studentId);
  const courseP = loadSessionCourse(session);
  const storedRawP: Promise<{ role: string; text: string; meta?: unknown }[]> = session.studentId && session.courseId
    ? (loadTutorMessages({ id: session.id, studentId: session.studentId } as never).catch(() => []) as Promise<{ role: string; text: string; meta?: unknown }[]>)
    : Promise.resolve([]);
  const textbookP: Promise<string> = fullTeach && session.lessonId
    ? import('../saudi/curriculum/curriculum').then(async (m) => { const ref = await m.textbookRef(session.institutionId, session.lessonId); return ref ? m.textbookLine(ref) : ''; }).catch(() => '')
    : Promise.resolve('');
  // avatarSources: the course passages for this turn (the learner's words; the current lesson's first passages when they match
  // nothing, or for the opening), as the text chat gets them. Runs beside the rest of the setup; never fails the turn.
  const noSearch = { sources: [] as RetrievedSource[], matched: 0, searched: false };
  const sourcesP: Promise<{ sources: RetrievedSource[]; matched: number; searched: boolean }> = avatarSourcesOn() && session.studentId
    ? courseP.then((c) => liveCallSearch({ institutionId: session.institutionId, curriculumId: c.curriculumId, lessonId: session.lessonId, query: last?.content ?? '' })).catch(() => noSearch)
    : Promise.resolve(noSearch);
  // Live call setup (owner, 9 Dec 2026): a language course's context reads start as soon as the course and the stored history are
  // known, alongside the teaching plan, instead of one by one after it (services/languageTeachingContext.ts startLanguageReads).
  const languageReadsP: Promise<LanguageReads | undefined> = session.studentId
    ? Promise.all([courseP, storedRawP]).then(([c, raw]) => (c.curriculumId
      ? startLanguageReads({ institutionId: session.institutionId, curriculumId: c.curriculumId, lessonId: session.lessonId, studentId: session.studentId, opening: !languageHistoryFrom(raw).some((h) => h.role === 'user') })
      : undefined)).catch(() => undefined)
    : Promise.resolve(undefined);
  const plannerInputs = async () => {
    if (!fullTeach || kind !== 'turn' || !engineV2('planner2')) return {};
    const [c, raw] = await Promise.all([courseP, storedRawP]);
    const history = languageHistoryFrom(raw); const message = (last?.content ?? '').trim();
    return { history, currentMessage: message, currentVerdict: await currentKeyVerdict({ institutionId: session.institutionId, curriculumId: c.curriculumId, lessonId: session.lessonId, message, history, reads: await languageReadsP }).catch(() => null) };
  };
  const [course, learner, reservation, , plan, countedTurn] = await Promise.all([
    timed('course', courseP),
    timed('learner', session.studentId ? getLearnerSnapshot(session.studentId) : Promise.resolve(undefined)),
    session.studentId && kind === 'turn'
      ? reserveUsage({ userId: req.user!.id, studentId: session.studentId, feature: 'voice', sessionId: session.id }).catch(
          (err) => {
            throw creditReservationError(err);
          },
        )
      : Promise.resolve(undefined),
    (spokenLanguage && spokenLanguage !== session.language) || pinned !== session.pinnedLanguage
      ? AvatarSession.updateOne(
          { id: session.id },
          { language: spokenLanguage ?? session.language, ...(pinned ? { pinnedLanguage: pinned } : {}) },
        )
      : Promise.resolve(),
    // Teaching plan (ped-v2) for every spoken line, the tutor's own opening and
    // nudges included: same orchestrator as chat, in a compact form, with channel
    // 'voice'. A nudge continues the turn it follows, so it uses the plan without
    // logging another decision. Null when adaptive pedagogy is off or no
    // objective applies (the call then teaches as before).
    timed('plan', session.studentId
      ? plannerInputs().then((extra) => { done('planInputs'); return extra; }).then((extra) => buildTeachingContext({
          institutionId: session.institutionId,
          studentId: session.studentId as string,
          lessonId: session.lessonId,
          tutorSessionId: session.id,
          channel: 'voice',
          compact: !fullTeach,
          record: kind !== 'nudge',
          ...extra,
        }))
      : Promise.resolve(null)),
    kind === 'turn'
      ? AvatarSession.findOneAndUpdate({ id: session.id }, { $inc: { turnCount: 1 } }, { new: true }).select('turnCount').lean()
      : Promise.resolve(null),
  ]);
  const curriculum = course.curriculum;
  if (spokenLanguage) session.language = spokenLanguage;

  // Language course: the SAME engine as the text chat (shared pipeline). Null for non-language courses (the call then teaches as before).
  // The engine reads stored turn state, so it gets the stored history (chat and voice turns alike), not the browser's copy.
  done('setupAll');
  const storedRaw = await storedRawP;
  const textbook = await textbookP;
  const liveSearch = await sourcesP;
  const liveSources = liveSearch.sources;
  done('history_textbook_sources');
  const storedHistory = languageHistoryFrom(storedRaw);
  const languagePrep = session.studentId && course.curriculumId
    ? await prepareLanguageContext({ reads: await languageReadsP, institutionId: session.institutionId, curriculumId: course.curriculumId, lessonId: session.lessonId, studentId: session.studentId, sessionId: session.id, courseId: session.courseId, message: last?.content ?? '', history: storedHistory, hintsOnly: tutorPolicy.policy === 'hints_only', masteryStatus: plan?.masteryStatus, planPrimary: plan?.teaching.primary, objectiveId: plan?.teaching.objectiveId, objectiveCode: plan?.objectiveCode,
        // avatarTeach: the same lesson-stage inputs the text chat passes (tutor.controller.ts).
        ...(fullTeach && plan?.lessonStage?.quickCheck ? { quickCheck: true } : {}),
        ...(fullTeach && plan?.lessonStage?.ladContent && ['listen', 'do', 'chant'].includes(plan.lessonStage.stage) ? { ladStep: true } : {}),
        ...(fullTeach && plan?.lessonStage?.shape === 'TASK' && ['repeat', 'done'].includes(plan.lessonStage.stage) ? { taskStep: true } : {}),
        ...(fullTeach && plan?.workOn?.errorIds.length ? { reviewsDue: plan.workOn.errorIds.length } : {}) }, 'voice').catch((error) => { logger.warn('avatar_language_context_failed', { error: serializeError(error) }); return null; })
    : null;
  // liveRolePlay: maths, science, Arabic and social-studies courses run role-play here (language courses inside the language engine above).
  const subjectRolePlay = !languagePrep && session.studentId && course.curriculumId
    ? await prepareSubjectRolePlay({ institutionId: session.institutionId, studentId: session.studentId, curriculumId: course.curriculumId, lessonId: session.lessonId, lessonTitle: session.lessonTitle, sessionSubject: session.subject, message: last?.content ?? '', history: subjectHistoryFrom(storedRaw), hintsOnly: tutorPolicy.policy === 'hints_only', objectiveCode: plan?.objectiveCode, opening: kind === 'opening' })
    : undefined;
  done('languageOrRolePlay');
  const sceneActive = rolePlayActive(subjectRolePlay);
  const scenePrep = languagePrep?.context ?? (subjectRolePlay ? { rolePlay: subjectRolePlay } : null);

  const lessonTitle =
    curriculum?.chapters.find((c) => c.id === curriculum.currentLessonId)?.title || session.lessonTitle;
  // A visual on screen, either asked for or chosen by the tutor: start drawing
  // right away, alongside the spoken answer.
  const turnNo = kind === 'turn' ? (countedTurn?.turnCount ?? 1) : (session.turnCount ?? 0);
  const tutorMayShow = turnNo - (session.lastVisualTurn ?? -VISUAL_GAP_TURNS) >= VISUAL_GAP_TURNS;
  let visualStarted = false;
  // smartScreen (voice calls): the drawing goes on the board next to the tutor, built up while the tutor talks; drawn by the
  // tutor's own model only (generateBoard).
  const smart = (smartScreenOn() || session.smartScreenTest === true) && body.speak === true;
  const boardOnScreen = Boolean(session.artifactHtml);
  // Doesn't hold up the spoken answer: the drawing and its bookkeeping run
  // alongside it.
  // Board safety (owner, 12 Dec 2026; services/boardSafety.ts). On a smartScreen call a wanted board is only NOTED here and drawn when
  // the tutor's reply is written (drawBoard, after the reply's text), from the lesson and the tutor's words: the student's text never
  // reaches the drawing model. An unclear student turn (noise, another language's letters) starts no new board; the board on screen
  // stays. The old board is replaced only when the new one's first checked version arrives.
  let boardWanted = false;
  const boardAllowed = mayStartBoard({ kind, student: last?.content });
  const drawBoard = (tutorReply: string) => {
    if (!boardWanted || !tutorReply.trim()) return;
    boardWanted = false;
    const src = boardSource({ lessonTitle, subject: session.subject, messages, tutorReply });
    const started = AvatarSession.findOneAndUpdate(
      { id: session.id },
      { $inc: { visualsShown: 1, visualSeq: 1 }, $set: { lastVisualTurn: turnNo } },
      { new: true },
    ).select('visualSeq').lean();
    const saveBoard = (html: string) => started.then((row) => AvatarSession.updateOne({ id: session.id, visualSeq: row?.visualSeq ?? 0 }, { artifactHtml: html }));
    let lastSave: Promise<unknown> = Promise.resolve();
    let announced = false;
    const onUpdate = (u: BoardUpdate) => {
      if (!closed && !replyEnded) {
        // The first checked version: only now does the browser clear the old board for the new one.
        if (!announced) res.write(JSON.stringify({ visual: 'drawing' }) + '\n');
        res.write(JSON.stringify({ boardPage: u.html, boardRev: u.rev }) + '\n');
      }
      announced = true;
      lastSave = lastSave.then(() => saveBoard(u.html)).catch(() => undefined);
    };
    const drawn = generateBoard({ tutor: src.tutor, lesson: src.lesson, background: src.background, id: randomUUID().slice(0, 12), onUpdate }).then(async (board) => {
      if (board) logger.info('smart_board_drawn', { session: session.id, kind: board.kind, parts: board.parts, model: board.model, fallback: board.fallback, ms: board.ms, firstMs: board.firstMs, redo: board.redo });
      else logger.warn('smart_board_none', { session: session.id, ms: Date.now() - turnStartedAt });
      await lastSave;
      if (board && !closed && !replyEnded) {
        if (!announced) res.write(JSON.stringify({ visual: 'drawing' }) + '\n');
        res.write(JSON.stringify({ boardPage: board.html, boardRev: 99 }) + '\n');
      }
      if (session.smartScreenTest) {
        // Proof lessons only: which model drew it, how fast, and the tutor words it was drawn from.
        const boardLog = board
          ? { model: board.model, by: board.fallback ? ('fallback' as const) : ('primary' as const), ms: board.ms, firstMs: board.firstMs, kind: board.kind, parts: board.parts, question: src.tutor.slice(0, 300) }
          : { model: 'none', by: 'none' as const, ms: Date.now() - turnStartedAt, kind: 'none', parts: 0, question: src.tutor.slice(0, 300) };
        waitUntil(AvatarSession.updateOne({ id: session.id }, { $set: { boardLog } }).catch(() => undefined));
      }
      return board?.html ?? null;
    });
    waitUntil(
      Promise.all([started, drawn])
        .then(([row, html]) => (html ? AvatarSession.updateOne({ id: session.id, visualSeq: row?.visualSeq ?? 0 }, { artifactHtml: html }) : undefined))
        .catch((error) => logger.warn('avatar_visual_save_failed', { error: serializeError(error) })),
    );
  };
  // Returns whether a drawing was started (or, on a smartScreen call, noted).
  const startVisual = (question: string): boolean => {
    if (visualStarted) return false;
    if (smart) {
      if (!boardAllowed) {
        logger.info('smart_board_skipped_unclear_turn', { session: session.id });
        return false;
      }
      visualStarted = true;
      boardWanted = true;
      return true;
    }
    visualStarted = true;
    // The recent conversation says what "this" refers to (e.g. the equation asked about).
    const recent = messages
      .slice(-4)
      .map((m) => `${m.role === 'user' ? 'Student' : 'Tutor'}: ${m.content}`)
      .join('\n');
    const context = [lessonTitle ? `Lesson: ${lessonTitle}` : '', recent].filter(Boolean).join('\n');
    const started = AvatarSession.findOneAndUpdate(
      { id: session.id },
      { $unset: { artifactHtml: 1 }, $inc: { visualsShown: 1, visualSeq: 1 }, $set: { lastVisualTurn: turnNo } },
      { new: true },
    ).select('visualSeq').lean();
    const drawn = generateVisualAid({ question, context, requested: true });
    waitUntil(
      Promise.all([started, drawn])
        .then(([row, html]) => (html ? AvatarSession.updateOne({ id: session.id, visualSeq: row?.visualSeq ?? 0 }, { artifactHtml: html }) : undefined))
        .catch((error) => logger.warn('avatar_visual_save_failed', { error: serializeError(error) })),
    );
    return true;
  };
  const visualRequested = Boolean(last && isVisualRequest(last.content));
  // Every call gets a visual: the first real question (not a greeting) draws one
  // even if nobody asked. Not while an assignment limits the tutor to hints.
  // smartScreen (problem 3, 7 Dec 2026): the board draws what the tutor explains now, so EVERY real question starts a new board as the
  // turn starts (alongside the tutor's first sentence, never after it); a question opened with a greeting counts.
  const autoVisual =
    !visualRequested && kind === 'turn' && (smart || !session.visualsShown) && tutorPolicy.policy !== 'hints_only' && wantsAutoVisual(last!.content);
  if (visualRequested || autoVisual) startVisual(last!.content);

  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  const inlineSpeech = body.speak === true && tutorVoiceConfigured();
  if (inlineSpeech) res.setHeader('X-Enara-Speech', 'inline');
  // The setup breakdown also on the reply's headers (numbers only), so a recorded lesson can read it.
  res.setHeader('X-Enara-Setup', JSON.stringify({ ...setupAt, headers: Date.now() - turnStartedAt }));
  res.flushHeaders();
  const setupMs = Date.now() - turnStartedAt;
  // avatarLiveTutor: wakes the speech chain when a sentence is added, the reply ends or the browser stops reading.
  let wakeSpeech: () => void = () => undefined;
  // The browser stops reading when the student talks over the tutor: stop
  // generating and speaking for this turn.
  let closed = false;
  // smartScreen: the board's updates go on this stream only until it ends (then the browser's polling picks them up).
  let replyEnded = false;
  res.on('close', () => {
    closed = true;
    wakeSpeech();
  });

  // Inline speech: each sentence is counted against the call's speech cap and
  // its audio requested as soon as the sentence is complete; sentences are
  // sent in order as {say}, then its audio as base64 {audio} lines, then {said}.
  const splitter = new SentenceSplitter();
  // avatarGestures: the model tags each spoken sentence ([g:explain]); the tags are removed from every model stream below
  // (before the hidden-line filters, the [SHOW] check, the guards, the text sent, the speech and the stored reply) and the
  // final gesture goes with each spoken sentence ({"say", "gesture"}) for the live avatar (services/liveGestures.ts).
  const gestures = avatarGesturesOn() ? new LiveGestures(last?.content ?? '') : null;
  // smartScreen: the board tags ([b:next]) are removed the same way, and each spoken sentence says whether it reveals the board's next part.
  const board = smart ? new LiveBoard() : null;
  const tutorStream = (p: Parameters<typeof streamDirectTutorModel>[0]) => {
    const raw = board ? board.wrap(streamDirectTutorModel(p)) : streamDirectTutorModel(p);
    return gestures ? gestures.wrap(raw) : raw;
  };
  let firstTextAt: number | undefined;
  let voiceRefused = false;
  let voiceRefusalSent = false;
  // The Arabic of this reply (arabicRegister): decided once, for the prompt line below and for fushaTashkeel.
  const arabicReply = !languagePrep && !sceneActive && spokenLanguage === 'arabic' && engineV2('arabicRegister')
    ? replyRegister(last?.content ?? '', messages.filter((m) => m.role === 'user').map((m) => m.content))
    : null;
  // fushaTashkeel (owner, 6 Dec 2026; services/tashkeel.ts): a reply in formal Arabic (an Arabic scene, or a fusha learner) is
  // written with full tashkeel for the voice; what the learner reads (the text lines, the captions, the stored reply) is shown
  // without it, except in kids mode. With the video tutor's own voice (no inline speech: the browser hands the text lines to it)
  // the text lines keep the tashkeel, since they are what is spoken.
  const fushaTurn = engineV2('fushaTashkeel') && (sceneActive ? subjectRolePlay!.lang === 'ar' : arabicReply === 'fusha');
  let kidsReader = false;
  const kidsKnown = fushaTurn && session.studentId
    ? Student.findOne({ id: session.studentId }).select('uiMode').lean().then((s) => { kidsReader = s?.uiMode === 'kids'; }, () => undefined)
    : Promise.resolve();
  const shown = (text: string) => (fushaTurn ? displayArabic(text, { kids: kidsReader }) : text);
  let tashkeelLow = 0;
  // avatarLiveTutor: with the browser watching the call's avatar room ({"avatar": true}), the speech goes to the room (services/liveSpeech.ts).
  const avatarGw = inlineSpeech && body.avatar === true ? liveAvatarGateway(session) : null;
  // Each sentence is counted and handed to the voice in sentence order (liveSpeech.ts inOrder): our voice takes one sentence at a
  // time per call in the order they reach it, and plays them in sentence order.
  const voiceInOrder = inOrder();
  const speech = new LiveSpeech({
    write: (line) => res.write(JSON.stringify(line) + '\n'),
    closed: () => closed,
    synthesize: (sentence, format, plain, gesture) =>
      voiceInOrder(async () => {
        const cap = speechCharsGuard(speechCapChars(plain));
        const counted = await AvatarSession.updateOne({ id: session.id, ...cap.filter }, { $inc: cap.inc });
        if (!counted.modifiedCount) return { audio: null };
        // PCM (since 9 Dec 2026 also for the avatar room, which gets it in pieces as it is made: services/liveSpeech.ts). The step
        // ends once the voice has the sentence (not its audio), so the next sentence is not held up.
        return {
          audio: format === 'mp3'
            ? synthesizeSpeech(sentence, languageOfSentence(sentence), session.voiceGender, 'mp3_22050_32', { mood: moodOf(sentence, gesture), sessionId: session.id })
            : synthesizeSpeech(sentence, languageOfSentence(sentence), session.voiceGender, 'pcm_16000', { mood: moodOf(sentence, gesture), sessionId: session.id }),
        };
      }).then((r) => r.audio),
    gesture: gestures ? (written) => gestures.next(written) : undefined,
    caption: fushaTurn ? shown : undefined,
    voiceText: fushaTurn ? speakFushaNumbers : undefined,
    board: board
      ? (written) => {
          const reveal = board.next(written);
          // "Look at the board" never comes without a board item: with nothing on the board, a drawing is started now.
          if (reveal && !visualStarted && !boardOnScreen && !closed) {
            startVisual(last?.content ?? written); // smartScreen: noted; announced with its first checked version
          }
          return reveal;
        }
      : undefined,
    avatar: avatarGw
      ? {
          gw: avatarGw,
          room: avatarGw.room,
          nextSeq: () => nextAvatarSeq(session.id, session.avatarEpoch ?? 0),
          // Per-piece timing (numbers only): when the sentence was ready, its first audio, the piece ready, the room's answer (ms from the reply's start).
          onPiece: (t) => logger.info('avatar_piece', { session: session.id, ...t }),
          onFallback: (info) => {
            logger.warn('avatar_room_fallback', { session: session.id, ...info });
            waitUntil(AvatarSession.updateOne({ id: session.id }, { $inc: { avatarFallbacks: 1 } }).then(() => undefined, () => undefined));
          },
        }
      : null,
    onSpeechError: (error) => {
      logger.warn('avatar_speech_failed', { error: serializeError(error) });
      if (isVoiceRefusal(error)) voiceRefused = true;
    },
    // Told once: the browser switches the call to the video tutor's voice.
    afterSentence: () => {
      if (voiceRefused && !voiceRefusalSent && !closed) {
        voiceRefusalSent = true;
        res.write(JSON.stringify({ voice: 'unavailable' }) + '\n');
      }
    },
  });
  wakeSpeech = () => speech.wake();
  let firstSayAt: number | undefined;
  const sayInline = (written: string) => {
    firstSayAt ??= Date.now();
    // fushaTashkeel guard: a sentence with under half of its vowels marked is logged and still spoken (no diacritiser runs here).
    if (fushaTurn) {
      const t = lowTashkeel(stripMarkdownForSpeech(written));
      if (t.low) { tashkeelLow++; logger.info('tashkeel_low', { session: session.id, coverage: Math.round(t.coverage * 100) / 100, letters: t.letters }); }
    }
    speech.say(written);
  };
  if ((visualRequested || autoVisual) && !smart) res.write(JSON.stringify({ visual: 'drawing' }) + '\n');
  // liveRolePlay: the scene card for the side panel (null outside a scene), known before the reply is written.
  if ((languagePrep || course.curriculumId) && engineV2('liveRolePlay')) res.write(JSON.stringify({ scene: rolePlayCardOf(scenePrep) }) + '\n');

  // avatarSpeaking (NEXT_PLAN item 5): speaking-practice line, and one pronunciation tip from the learner's last scored sentence (then cleared).
  const lastPron = avatarSpeakingOn() && languagePrep ? (session as { lastPronunciation?: { summary: string; words: string[] } }).lastPronunciation : undefined;
  const speakingLines = avatarSpeakingOn() && languagePrep ? `\n\n${SPEAKING_PRACTICE_LINE}${lastPron ? `\n${PRONUNCIATION_NOTE_LINE(lastPron.summary, lastPron.words)}` : ''}` : '';
  // Spoken input (owner, 22 Nov 2026): the learner's words come from speech-to-text; never correct what may be a mishearing.
  const heardLines = languagePrep && kind !== 'opening' && kind !== 'nudge' ? spokenLines(last?.content ?? '') : '';
  if (lastPron) waitUntil(AvatarSession.updateOne({ id: session.id }, { $unset: { lastPronunciation: 1 } }).then(() => undefined, () => undefined));
  const languageLine = languagePrep
    ? (lessonScopeOn() && spokenLanguage === 'arabic' && !sceneActive
      ? arabicInEnglishLessonLine(engineV2('arabicRegister') ? registerName(replyRegister(last?.content ?? '')) : 'Egyptian Arabic')
      : '(Reply only in English.)')
    : sceneActive
    ? (subjectRolePlay!.lang === 'ar' ? '(Reply only in formal Arabic (fusha), whatever language earlier turns used.)' : '(Reply only in English.)')
    : spokenLanguage
    ? `(Reply only in ${spokenLanguage === 'arabic' ? (arabicReply ? registerName(arabicReply) : 'Egyptian Arabic') : 'English'}, whatever language earlier turns used.)`
    : '';
  const query = [
    !curriculum && lessonTitle ? `Current lesson: ${lessonTitle}` : '',
    !curriculum && session.subject ? `Subject: ${session.subject}` : '',
    languageLine,
    fushaTurn ? TASHKEEL_LINE : '',
    autoVisual ? '(A visual about this is being drawn on the screen next to you right now: mention it in a few words and refer to it.)' : '',
    kind === 'turn' && !visualRequested && !autoVisual && !tutorMayShow
      ? "(A visual you put up a moment ago is still on the screen: don't put up a new one this turn and don't say you are; refer to the one showing if it helps.)"
      : '',
    kind === 'opening'
      ? plan
        ? `(The call has just started and the student hasn't spoken yet. Open it yourself: greet the student warmly in one short sentence (their name is not given to you; don't ask for it), then begin the way your teaching plan says - a plan that explains or models first starts with a short explanation of the first step; a plan that questions starts with one question. Under 40 words. Don't list everything you know.)`
        : `(The call has just started and the student hasn't spoken yet. Open it yourself: greet the student warmly in one short sentence (their name is not given to you; don't ask for it), then make one specific offer that fits where they stand - pick up the current or next lesson, practise a weak topic from their recent quiz, or do their review questions due today - and end with a question. Under 40 words. Don't list everything you know.)`
      : kind === 'nudge'
        ? plan
          ? "(The student has been quiet for a while after your last question. Help them get unstuck the way your teaching plan says: if the plan explains or models, show the next step yourself with a short example instead of asking again; if it questions, give one hint or a simpler question. One or two sentences, warm, and don't repeat the question word for word.)"
          : "(The student has been quiet for a while after your last question. Help them get unstuck: give one short hint or a simpler version of the question, or offer two answers to choose from. One or two sentences, warm, and don't repeat the question word for word.)"
        : last!.content,
  ]
    .filter(Boolean)
    .join('\n');

  let languageMarker: StrippedReply | undefined;
  let guardedRemoved = 0; let guardedClosingAsk: ClosingAskStatus | undefined;
  let spoken = '';
  // The reply may open with the hidden marker: hold the first characters until
  // it's clear whether it does.
  let head = '';
  let headDone = false;
  const emitText = (text: string) => {
    if (!text) return;
    firstTextAt ??= Date.now();
    spoken += text;
    // fushaTashkeel: the learner reads it without tashkeel (kids keep it); the video tutor's own voice speaks these lines as given.
    res.write(JSON.stringify({ content: body.speak === true ? shown(text) : text }) + '\n');
    if (inlineSpeech) for (const sentence of splitter.push(text)) sayInline(sentence);
  };
  // liveExpressive: the turn's cues, chosen by code from the engine's verdict (never by the model). Each is its own line
  // ({"cue":"happy"}) before the words it applies to, so it is never spoken by ENARA's voice, captioned or stored; any
  // cue tag the model wrote is removed from the text.
  const cueCall = session.expressive?.on && session.expressive.cara4 ? session.expressive : undefined;
  let cuePlan: CuePlan | null | undefined;
  // Kept on the stored reply (tags only): the cues sent and the verdict they followed.
  let cueRecord: { cues: string[]; verdict?: string; stuck?: boolean } | undefined;
  const writeCue = (cue: Cue) => { res.write(JSON.stringify({ cue }) + '\n'); if (cueRecord) cueRecord.cues.push(cue); };
  const emit = (raw: string) => {
    let text = cueCall ? stripCueTags(raw) : raw;
    if (!text) return;
    let splitAt: number | undefined; // where the second cue goes, once the look line is in
    if (cueCall && cuePlan === undefined) {
      const planned = planTurnCues({ call: cueCall, kind, language: languagePrep?.context, marker: languageMarker, reply: text, learnerText: last?.content ?? '', drawing: visualStarted });
      cuePlan = planned && { first: planned.first, ...(planned.then ? { then: planned.then } : {}) };
      cueRecord = { cues: [], ...(planned?.verdict ? { verdict: planned.verdict } : {}), ...(planned?.stuck ? { stuck: true } : {}) };
      if (cuePlan) writeCue(cuePlan.first);
      // A drawing opens with this reply: the tutor tells the learner to look at it (Anam cannot turn the face to it).
      const look = visualStarted ? lookLine(text, !languagePrep && (spokenLanguage ?? session.language) === 'arabic' ? 'arabic' : 'english') : null;
      if (look) ({ text, at: splitAt } = withLookLine(text, look));
    }
    if (cuePlan?.then) {
      // The second cue (stuck: concerned, then supportive) starts with the reply's second sentence.
      // With a look line after the first sentence, the second cue starts with it.
      const at = /[.!?؟]["')\]]*\s*$/.test(spoken) ? 0 : splitAt ?? secondSentenceAt(text);
      if (at >= 0) {
        emitText(text.slice(0, at));
        writeCue(cuePlan.then);
        cuePlan = { first: cuePlan.first };
        text = text.slice(at);
      }
    }
    emitText(text);
  };
  try {
    // liveExpressive, every other subject: the hidden grading line (with the language rule in Arabic for an Arabic-medium call).
    // groundedRefusal in the live call too (lessonScope, owner 7 Dec 2026): a subject question the lesson's passages do not cover.
  const liveOutOfScope = lessonScopeOn() && !languagePrep && kind !== 'opening' && kind !== 'nudge' && last?.content
    // T5: what the search matched, not the lesson passages used as reference when nothing matched; only after a search that ran.
    ? liveSearch.searched && await outOfScopeTurn({ language: false, answeringPractice: false, text: last.content, sourcesFound: liveSearch.matched, institutionId: session.institutionId, curriculumId: course.curriculumId ?? undefined }).catch(() => false)
    : false;
  const subjectCue = cueCall && !languagePrep ? subjectCueLine((spokenLanguage ?? session.language) === 'arabic') : undefined;
    const modelParams: Parameters<typeof streamDirectTutorModel>[0] = {
      query,
      history: messages,
      teachingMethod: 'socratic',
      curriculum,
      mode: 'voice',
      learner: learner ? describeSnapshot(learner) : undefined,
      // liveExpressive, every other subject: the reply opens with the hidden grading line, so its cue follows the verdict.
      pedagogy: arbitratePedagogy([plan?.prompt, textbook || undefined, policyRule(tutorPolicy.policy), subjectCue, sceneActive || subjectRolePlay?.phase === 'after' ? rolePlayLine(subjectRolePlay!) : undefined, liveOutOfScope ? outOfScopeLine() : undefined, lessonScopeOn() ? LESSON_SCOPE_LINE : undefined].filter(Boolean).join('\n\n') || undefined, Boolean(languagePrep)),
      planActive: Boolean(plan),
      // avatarSources: the lesson's own passages (liveSources.ts).
      ...(liveSources.length ? { sourcesPrompt: liveSourcesPrompt(liveSources) } : {}),
      ...(gestures ? { gestureTags: true } : {}),
      ...(board ? { boardPrompt: boardPrompt(visualStarted ? 'new' : boardOnScreen ? 'shown' : 'none') } : {}),
      ...(languagePrep?.parts ? { languageContextStable: languagePrep.parts.stable, languageContextDynamic: `${languagePrep.parts.dynamic}${speakingLines}${heardLines}` } : { languageContext: languagePrep?.prompt ? `${languagePrep.prompt}${speakingLines}${heardLines}` : languagePrep?.prompt }),
    };
    const modelStream = tutorStream(modelParams);
    // liveExpressive, an Arabic-medium call in another subject: the simulation saw replies open in English after the hidden
    // grading line (never with the switch off). If the first words are English, the reply is made again with today's prompt
    // (no hidden line, so no verdict: a neutral cue).
    const arabicSubjectCall = Boolean(subjectCue) && (spokenLanguage ?? session.language) === 'arabic';
    // Language course: buffer the reply so the shared guards and marker handling run BEFORE anything is spoken or shown (same guarantees as the text chat).
    async function* chunks(): AsyncGenerator<string> {
      if (!languagePrep && sceneActive) {
        // liveRolePlay (other subjects): the scene reply is held until the scene guards ran (one regeneration if it left the scene).
        const read = async (stream: AsyncIterable<string>) => { const f = new AssessmentMarkerFilter(); let a = ''; for await (const d of stream) { if (closed) break; const v = f.push(d); if (v) a += v; } a += f.end(); return { a, f }; };
        let { a: answer, f: filter } = await read(modelStream);
        // fushaTashkeel: the scene's checks read the words without tashkeel; a reply they leave as it is keeps its tashkeel.
        const plain = (t: string) => (fushaTurn ? stripTashkeel(t) : t);
        const note = closed ? undefined : rolePlayRegenNote({ rolePlay: subjectRolePlay }, plain(answer.trim()));
        if (note) {
          const again = await read(tutorStream({ ...modelParams, pedagogy: [modelParams.pedagogy, note].filter(Boolean).join('\n\n') }));
          if (again.a.trim() && rolePlayDraftUsable({ rolePlay: subjectRolePlay }, plain(again.a.trim()))) { answer = again.a; filter = again.f; }
        }
        if (cueCall) languageMarker ??= filterSummary(filter, answer);
        const g = guardSceneReply(subjectRolePlay, plain(answer.trim()));
        const out = g.text === plain(answer.trim()) ? answer.trim() : g.text;
        if (out) yield out;
        return;
      }
      if (!languagePrep && !cueCall) { yield* modelStream; return; }
      if (!languagePrep) { // liveExpressive, another subject: still streamed; the hidden line is read and removed first
        const filter = new AssessmentMarkerFilter();
        let seen = '';
        let checked = !arabicSubjectCall;
        // Made again with today's prompt (no hidden line, so no verdict: a neutral cue).
        async function* again(): AsyncGenerator<string> {
          logger.info('live_expressive_language_retry', { session: session.id });
          languageMarker = undefined;
          const f2 = new AssessmentMarkerFilter();
          for await (const d2 of tutorStream({ ...modelParams, pedagogy: modelParams.pedagogy?.replace(`\n\n${subjectCue}`, '').replace(subjectCue!, '') || undefined })) { if (closed) break; const v2 = f2.push(d2); if (v2) yield v2; }
          const tail2 = f2.end();
          if (tail2) yield tail2;
        }
        for await (const d of modelStream) {
          if (closed) break;
          const v = filter.push(d);
          if (!v) continue;
          seen += v;
          if (!checked) {
            if (seen.replace(/\s/g, '').length < 40) continue; // hold the first words until the language is clear
            checked = true;
            if (openedInEnglish(seen)) { yield* again(); return; }
            languageMarker ??= filterSummary(filter, seen);
            yield seen;
            continue;
          }
          languageMarker ??= filterSummary(filter, seen);
          yield v;
        }
        if (!checked && seen) { // a short reply: the same check at its end
          seen += filter.end();
          if (openedInEnglish(seen)) { yield* again(); return; }
          languageMarker ??= filterSummary(filter, seen);
          yield seen;
          return;
        }
        const tail = filter.end();
        languageMarker ??= filterSummary(filter, seen + tail);
        if (tail) yield tail;
        return;
      }
      if (engineV2('avatarSentences')) { // speed step 6: speak each sentence once the guards keep it (guardedStream.ts)
        const filter = new AssessmentMarkerFilter();
        const em = guardedEmitter((t) => applyReplyGuards(languagePrep.context, t, last?.content ?? ''));
        let answer = '';
        for await (const d of modelStream) { if (closed) break; const v = filter.push(d); if (!v) continue; answer += v; const out = em.push(v); if (out) yield out; }
        const tail = filter.end();
        if (tail) { answer += tail; const out = em.push(tail); if (out) yield out; }
        const summary = filterSummary(filter, answer);
        languageMarker = heardLines ? guardSpokenMarker(summary, last?.content ?? '') : summary;
        const g = applyReplyGuards(languagePrep.context, answer.trim(), last?.content ?? '');
        guardedRemoved = g.removed; guardedClosingAsk = g.closingAsk;
        const rest = em.end(); if (rest) yield rest;
        if (em.diverged) logger.info('avatar_sentence_guard_diverged', { removed: g.removed });
        return;
      }
      let filter = new AssessmentMarkerFilter();
      let answer = '';
      for await (const d of modelStream) { if (closed) break; const v = filter.push(d); if (v) answer += v; }
      const tail = filter.end();
      if (tail) answer += tail;
      // liveRolePlay: a scene reply that leaves the scene gets ONE regeneration with the reason (the guards use the beat's fixed line if it still fails).
      const sceneNote = closed ? undefined : rolePlayRegenNote(languagePrep.context, answer.trim());
      if (sceneNote) {
        const f2 = new AssessmentMarkerFilter(); let a2 = '';
        for await (const d of tutorStream({ ...modelParams, pedagogy: [modelParams.pedagogy, sceneNote].filter(Boolean).join('\n\n') })) { if (closed) break; const v = f2.push(d); if (v) a2 += v; }
        const t2 = f2.end(); if (t2) a2 += t2;
        if (a2.trim() && rolePlayDraftUsable(languagePrep.context, a2.trim())) { answer = a2; filter = f2; }
      }
      languageMarker = heardLines ? guardSpokenMarker(filterSummary(filter, answer), last?.content ?? '') : filterSummary(filter, answer);
      const g = applyReplyGuards(languagePrep.context, answer.trim(), last?.content ?? '');
      guardedRemoved = g.removed; guardedClosingAsk = g.closingAsk;
      if (g.text) yield g.text;
    }
    done('scope');
    await kidsKnown; // fushaTashkeel: kids mode known before the first words are shown
    for await (const chunk of chunks()) {
      if (closed) break;
      if (headDone) {
        emit(chunk);
        continue;
      }
      head += chunk;
      const trimmed = head.trimStart();
      if (trimmed.startsWith(SHOW_VISUAL_MARKER)) {
        headDone = true;
        if (!visualStarted && tutorMayShow) {
          if (startVisual(last?.content || lessonTitle || 'this lesson') && !smart) res.write(JSON.stringify({ visual: 'drawing' }) + '\n');
        }
        emit(trimmed.slice(SHOW_VISUAL_MARKER.length).trimStart());
      } else if (trimmed.length >= SHOW_VISUAL_MARKER.length || !SHOW_VISUAL_MARKER.startsWith(trimmed)) {
        headDone = true;
        emit(head);
      }
    }
    if (!headDone) emit(head);
  } catch (error) {
    logger.warn('avatar_stream_failed', { error: serializeError(error) });
  }
  if (inlineSpeech && spoken) for (const sentence of splitter.flush()) sayInline(sentence);

  // The tutor said it is putting something on the screen without the marker:
  // draw it, so its words and the panel agree.
  if (spoken && !visualStarted && tutorMayShow && tutorPolicy.policy !== 'hints_only' && SAYS_ON_SCREEN.test(stripTashkeel(spoken))) {
    if (startVisual(spoken.trim()) && !smart) res.write(JSON.stringify({ visual: 'drawing' }) + '\n');
  }
  // Board safety: the reply's text is complete; a noted board is drawn now, from the lesson and these words of the tutor.
  if (smart && !closed) drawBoard(spoken);

  if (!spoken) {
    if (reservation) await releaseUsage(reservation);
    if (kind === 'turn') {
      const sorry = "Sorry, I couldn't answer that just now. Please ask again.";
      res.write(JSON.stringify({ content: sorry }) + '\n');
      if (inlineSpeech) sayInline(sorry);
    }
  } else if (reservation) {
    await settleUsage(reservation, { model: getConfig().anthropicVoiceModel });
  }
  const aiMessageId = generateMessageId();
  const languageTurn = spoken && session.studentId && languagePrep
    ? await completeLanguageTurn({ language: languagePrep.context, objectiveId: plan?.teaching.objectiveId, reply: spoken.trim(), learnerText: last?.content ?? '', messageId: aiMessageId, marker: languageMarker, removed: guardedRemoved, closingAsk: guardedClosingAsk, institutionId: session.institutionId as string, studentId: session.studentId }).catch((error) => { logger.warn('avatar_language_turn_failed', { error: serializeError(error) }); return undefined; })
    : undefined;
  const subjectTag = spoken && session.studentId && subjectRolePlay ? await completeSubjectRolePlay(subjectRolePlay, { institutionId: session.institutionId, studentId: session.studentId, messageId: aiMessageId }).catch(() => undefined) : undefined;
  if (spoken && session.studentId) {
    const now = Date.now();
    const turn = [
      ...(last ? [{ id: generateMessageId(), role: 'user' as const, text: last.content, timestamp: new Date(now - 1) }] : []),
      { id: aiMessageId, role: 'ai' as const, text: shown(spoken.trim()), timestamp: new Date(now), ...(languageTurn || cueRecord || subjectTag || (fullTeach && plan) || gestures?.decisions.length ? { meta: { intent: 'tutor_voice', ...(gestures?.decisions.length ? { gestures: gestures.decisions.map((d) => d.gesture) } : {}), ...(fullTeach && plan ? { teaching: plan.teaching } : {}), ...(languageTurn ? { version: LANGUAGE_POLICY_VERSION, languageTurn } : {}), ...(cueRecord ? { expressive: cueRecord } : {}), ...(subjectTag ? { rolePlay: subjectTag } : {}) } } : {}) },
    ];
    await appendTutorMessages(
      { id: session.id, studentId: session.studentId, institutionId: req.user!.institutionId, courseId: session.courseId, lessonId: session.lessonId },
      turn,
      { source: 'tutor_voice' },
    ).catch((error) => logger.warn('voice_transcript_save_failed', { error: serializeError(error) }));
    await TutorSession.updateOne(
      { id: session.id },
      { $inc: { messageCount: turn.length }, $set: { lastMessageAt: new Date(now) } },
    );
  }
  // An answered student turn allows up to two hints if they then go quiet.
  if (spoken && kind === 'turn') await AvatarSession.updateOne({ id: session.id }, { $set: { freeNudgesLeft: 1 } });

  // With browser transcription the language is already known for every turn.
  const target = last && !heardLanguage ? detectLanguageSwitch(last.content, session.language) : null;
  if (target) res.write(JSON.stringify({ language_switch: target }) + '\n');
  await speech.end();
  const firstAudioAt = speech.firstAudioAt;
  const setupSteps = { ...setupAt, headers: setupMs };
  logger.info('avatar_turn_timing', {
    setup: setupSteps,
    session: session.id,
    kind,
    inlineSpeech,
    setupMs,
    firstTextMs: firstTextAt ? firstTextAt - turnStartedAt : null,
    // End-to-end streaming (9 Dec 2026): when the first sentence went to the voice.
    firstSayMs: firstSayAt ? firstSayAt - turnStartedAt : null,
    firstAudioMs: firstAudioAt ? firstAudioAt - turnStartedAt : null,
    totalMs: Date.now() - turnStartedAt,
    sentences: speech.sentences,
    closedEarly: closed,
    // smartScreen: how this reply drove the board (tags written by the tutor, "look at the board" sentences).
    ...(board ? { boardTags: board.reveals.filter((r) => r.rule === 'tag').length, boardRefs: board.reveals.filter((r) => r.rule === 'board reference').length, boardStarted: visualStarted } : {}),
    ...(speech.avatarReply ? { avatarSentences: speech.avatarSent, avatarFallback: speech.fellBack } : {}),
    ...(fushaTurn ? { fusha: true, tashkeelCoverage: spoken ? Math.round(tashkeelCoverage(spoken).coverage * 100) / 100 : null, tashkeelLow } : {}),
  });
  // avatarSpeaking: keep the last LATENCY_KEEP times to first audio (else first text), for the latency check (p50 <= 1.5 s, p90 <= 2.5 s).
  const firstMs = firstAudioAt ? firstAudioAt - turnStartedAt : firstTextAt ? firstTextAt - turnStartedAt : undefined;
  if (avatarSpeakingOn() && firstMs !== undefined && !closed) {
    waitUntil(AvatarSession.updateOne({ id: session.id }, { $push: { latencyMs: { $each: [firstMs], $slice: -LATENCY_KEEP } } }).then(() => undefined, () => undefined));
  }
  replyEnded = true;
  res.end();
});
