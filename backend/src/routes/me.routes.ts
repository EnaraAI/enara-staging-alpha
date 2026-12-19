import { warmOnOpen } from '../services/llmWarmup';
import { getLiveUsage } from '../controllers/avatar.controller';
import { Router } from 'express';
import multer from 'multer';
import { beginSpeaking, speakingTurn } from '../controllers/speakingExam.controller';
import { MAX_AUDIO_BYTES } from '../services/speakingExam';
import { listMyEvents, recordMyEvent } from '../controllers/learningEvents.controller';
import { answerReviewItem, getNextSteps, listReviews } from '../controllers/meProactive.controller';
import { getMyTutorFace, setMyTutorFace } from '../controllers/tutorFaces.controller';
import { getMyAccessibility } from '../controllers/accessibility.controller';
import { speakForMe, warmMySpeech } from '../controllers/accessibilityWeek2.controller';
import { uploadMyPhoto } from '../controllers/studentPhoto.controller';
import { photoUpload } from '../utils/uploadSecurity';
import { authMiddleware, requireStudent } from '../middleware/auth.middleware';
import { recordIntegrityEvents } from '../examIntegrity/controller';
import { tutorInstitutionLimiter, tutorUserLimiter } from '../middleware/aiRateLimits';
import { requireFeature } from '../services/featureFlags';
import {
  getMyAssignment,
  getMyAssignmentResult,
  appealMyResult,
  listMyAssignments,
  saveAssignmentDraft,
  startAssignmentAttempt,
  attemptLockGate,
  submitAssignmentAttempt,
  lockHeartbeat,
  lockLeave,
  converseAssignmentAttempt,
} from '../controllers/meAssignments.controller';
import { getMyStudyPlan, setMyStudyItem, startTutorHandoff } from '../controllers/meStudyPlan.controller';
import {
  getMe, setMyUiLanguage,
  listMyCourses,
  getMyCourse,
  getMyLesson,
  completeMyLesson,
  getMyCurriculumContext,
} from '../controllers/me.controller';
import {
  listTutorSessions,
  getTutorSession,
  createTutorSession,
  deleteTutorSession,
  clearTutorSessions,
  sendTutorMessage,
  streamTutorMessage,
  listDueReviews,
  getTutorSpeaking,
} from '../controllers/tutor.controller';
import {
  tutorVisualize,
  tutorTts,
} from '../controllers/tutorExtras.controller';
import {
  listMyAssessments,
  getMyAssessment,
  startAssessmentAttempt,
  submitAssessmentAttempt,
  listMyResults,
  getMyResult,
  getResultsAnalytics,
} from '../controllers/meAssessment.controller';
import {
  getDashboard,
  createStudyPlan,
  getAnalyticsOverview,
  getLearningEngine,
  getRecommendations,
  getSubjectAnalytics,
  getSubjectInsight,
  getCredits,
  getAchievements,
} from '../controllers/meDashboard.controller';

const router = Router();

router.use(authMiddleware, requireStudent);
// AI tutor: per verified user and per school (P0d).
router.use('/tutor', tutorUserLimiter(), tutorInstitutionLimiter());

// Assignments (Phase 3 teaching workflow).
const teaching = requireFeature('teaching_workflow_enabled');
router.get('/assignments', teaching, listMyAssignments);
router.get('/assignments/:id', teaching, getMyAssignment);
router.post('/assignments/:id/attempts', teaching, startAssignmentAttempt);
router.put('/assignments/:id/attempts/:attemptId/draft', teaching, saveAssignmentDraft);
router.post('/assignments/:id/attempts/:attemptId/submit', teaching, submitAssignmentAttempt);
router.post('/assignments/:id/attempts/:attemptId/conversation', teaching, attemptLockGate, converseAssignmentAttempt);
// In-platform lock (services/platformLock.ts): the exam page's heartbeat, and its "the student left" signal.
router.post('/assignments/:id/attempts/:attemptId/heartbeat', teaching, lockHeartbeat);
router.post('/assignments/:id/attempts/:attemptId/leave', teaching, lockLeave);
// P4 speaking exams: recorded replies go through the server (STT/TTS metered).
const audioUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_AUDIO_BYTES, files: 1, fields: 5 } });
router.post('/assignments/:id/attempts/:attemptId/speaking/begin', teaching, attemptLockGate, beginSpeaking);
router.post('/assignments/:id/attempts/:attemptId/speaking/turn', teaching, attemptLockGate, tutorUserLimiter(), audioUpload.single('audio'), speakingTurn);
router.get('/assignments/:id/attempts/:attemptId/result', teaching, getMyAssignmentResult);
router.post('/assignments/:id/attempts/:attemptId/appeals', teaching, appealMyResult);
const studyPlans = requireFeature('study_plans_enabled');
router.get('/study-plan', teaching, studyPlans, getMyStudyPlan);
router.patch('/study-plan/items', teaching, studyPlans, setMyStudyItem);
router.post('/tutor/handoff', teaching, startTutorHandoff);

// Exam integrity (docs/lms/ANTI_CHEAT.md; LMS_EXAM_INTEGRITY_SCHOOLS): the exam page's events, in small batches.
router.post('/exam-integrity/events', recordIntegrityEvents);

router.get('/', getMe);
router.put('/ui-language', setMyUiLanguage);
// Accessibility week 1: the settings a teacher or the director set for this student, read only (LMS_ACCESSIBILITY_ENABLED; 404 while off).
router.get('/accessibility', getMyAccessibility);
// Accessibility week 2: read aloud in ENARA's voice (one sentence at a time, cached; 404 while the switch is off, 403 when the setting is off).
router.post('/accessibility/speech', speakForMe);
router.post('/accessibility/speech/warm', warmMySpeech);
router.post('/photo', photoUpload.single('photo'), uploadMyPhoto);
router.get('/dashboard', getDashboard);
router.post('/study-plans', createStudyPlan);
router.get('/achievements', getAchievements);
router.get('/credits', getCredits);

router.get('/analytics/overview', getAnalyticsOverview);
router.get('/analytics/subjects', getSubjectAnalytics);
router.get('/analytics/subjects/:name', getSubjectInsight);
router.get('/analytics/assessments', getResultsAnalytics);
router.get('/learning-engine', getLearningEngine);
router.get('/recommendations', getRecommendations);

router.get('/courses', listMyCourses);
router.get('/courses/:courseId', getMyCourse);
router.get('/courses/:courseId/curriculum', getMyCurriculumContext);
router.get('/courses/:courseId/lessons/:lessonId', getMyLesson);
router.post('/courses/:courseId/lessons/:lessonId/complete', completeMyLesson);

router.get('/assessments', listMyAssessments);
router.get('/assessments/:id', getMyAssessment);
router.post('/assessments/:id/attempts', startAssessmentAttempt);
router.post('/assessments/:id/attempts/:attemptId/submit', submitAssessmentAttempt);

router.get('/results', listMyResults);
router.get('/results/analytics', getResultsAnalytics);
router.get('/results/:id', getMyResult);

router.get('/tutor/reviews/due', listDueReviews);
router.get('/tutor/speaking', warmOnOpen, getTutorSpeaking);
// liveTimeUsed: live calls used and left today (404 when the switch is off).
router.get('/tutor/live-usage', getLiveUsage);
// Warm-up ping (llmWarmup.ts): answers at once; the tiny model request runs after the response. The learner never waits for it.
router.post('/tutor/warm', warmOnOpen, (_req, res) => { res.status(202).json({ ok: true }); });
router.get('/tutor/sessions', warmOnOpen, listTutorSessions);
router.post('/tutor/sessions', warmOnOpen, createTutorSession);
router.delete('/tutor/sessions', clearTutorSessions);
router.get('/tutor/sessions/:id', warmOnOpen, getTutorSession);
router.delete('/tutor/sessions/:id', deleteTutorSession);
router.post('/tutor/sessions/:id/messages', sendTutorMessage);
router.post('/tutor/sessions/:id/messages/stream', streamTutorMessage);
router.post('/tutor/visualize', tutorVisualize);
router.post('/tutor/tts', tutorTts);
router.get('/next-steps', getNextSteps);
router.get('/events', listMyEvents);
router.post('/events', recordMyEvent);
router.get('/tutor-face', getMyTutorFace);
router.put('/tutor-face', setMyTutorFace);
router.get('/reviews', listReviews);
router.post('/reviews/:id/answer', answerReviewItem);

export default router;
