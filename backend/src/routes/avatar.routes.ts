import { wakeMainModelForPage, wakeOnLessonStart, warmOnOpen } from '../services/llmWarmup';
import { Router } from 'express';
import { checkVoiceNow } from '../services/elevenlabsVoice';
import { warmOurVoiceForPage } from '../services/ourVoice';
import { warmOurListenForPage } from '../services/ourListen';
import { authMiddleware, requireRole } from '../middleware/auth.middleware';
import {
  avatarFallback,
  avatarHeartbeat,
  createAvatarSttToken,
  speakAvatarText,
  endAvatarSession,
  getAvatarArtifact,
  interruptAvatarRoom,
  restartAvatarTeacher,
  listAvatarVoices,
  startAvatarSession,
  streamAvatarAnswer,
  switchAvatarLanguage,
  submitAvatarPronunciation,
} from '../controllers/avatar.controller';
import { warmAvatarCard } from '../services/avatarWarm';

const router = Router();

router.use(authMiddleware);

// Voice test: does the ElevenLabs key speak and transcribe right now? Returns pass or fail only.
router.get('/voice-check', async (_req, res, next) => {
  try { res.json(await checkVoiceNow()); } catch (e) { next(e); }
});
// ourVoice: a lesson page that offers the live call opened: wake the teacher's voice now (about 2 min cold), not at the first sentence;
// mainWake: and the main tutor model (our Gemma), so the lesson's answers and its board come from it rather than the fallback.
// Option A (owner, 9 Dec 2026, latency fix): every wake goes out together, in parallel, as soon as the lesson page or its Tutor tab
// opens (not only at Start call): the voice, the tutor model (tutor-relay), our listening and the live teacher's card (about 70 s
// cold). Each at most once a minute per server; a few cents a wake; nothing on a schedule and no always-on containers.
router.post('/warm', (req, res) => {
  res.status(204).end();
  const lang = (req.body as { lang?: unknown } | undefined)?.lang === 'english' ? 'en' : 'egy';
  warmOurVoiceForPage();
  wakeMainModelForPage();
  warmOurListenForPage(fetch, lang);
  warmAvatarCard();
});
router.post('/session', warmOnOpen, wakeOnLessonStart, startAvatarSession); // warm-up ping / main model wake in the background (llmWarmup.ts)
router.post('/query-stream', streamAvatarAnswer);
router.post('/session/:id/language', switchAvatarLanguage);
router.post('/session/:id/fallback', avatarFallback);
router.post('/session/:id/heartbeat', avatarHeartbeat);
router.post('/session/:id/stt-token', createAvatarSttToken);
router.post('/session/:id/pronunciation', submitAvatarPronunciation);
router.post('/session/:id/interrupt', interruptAvatarRoom); // avatarLiveTutor: barge-in stops the avatar room
router.post('/session/:id/avatar-teacher', restartAvatarTeacher); // avatarLiveTutor: the teacher left the room: bring it back
router.post('/speak', speakAvatarText);
router.delete('/session/:id', endAvatarSession);
router.get('/artifact/:id', getAvatarArtifact);
// Enara admins: the video tutor's voices, to choose the Arabic and English ones.
router.get('/admin/voices', requireRole('enara-admin'), listAvatarVoices);

export default router;
