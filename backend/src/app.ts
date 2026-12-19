import { createDownloadUrl, isRemoteUploadStorage, readUpload } from './services/uploadStorage';
import { fallbackKey, fallbackModel, keyStatus, modelFallbackOn } from './services/modelFallback';
import { isVideoFileName } from './utils/uploadSecurity';
import express, { NextFunction, Request, Response } from 'express';
import cors, { CorsOptions } from 'cors';
import helmet from 'helmet';
import { idleDbController, mountStagingFrontend } from './config/stagingSingleService';
import { dbAvailabilityGate } from './config/dbAvailability';
import { requestDeadline } from './middleware/requestDeadline';
import rateLimit from 'express-rate-limit';
import { createHash } from 'crypto';
import { verifyAccessToken } from './auth/jwt';
import path from 'path';
import { getConfig } from './config/env';
import { setupSwagger } from './config/swagger';
import { errorHandler, AppError } from './middleware/errorHandler';
import { isValidUploadSignature, uploadLinkSigning } from './utils/uploadSigning';
import { resolveUpload } from './services/uploadAccess';
import { BatchedRateLimitStore, MongoRateLimitStore } from './services/mongoRateLimitStore';
import { captureRawBody, requestContext, requestLogger } from './middleware/requestContext';
import authRoutes from './routes/auth.routes';
import curriculumRoutes from './routes/curriculum.routes';
import avatarRoutes from './routes/avatar.routes';
import demoRoutes from './routes/demo.routes';
import { demoGuard } from './middleware/demoGuard';
import cronRoutes from './routes/cron.routes';
import tutorFacesRoutes from './routes/tutorFaces.routes';
import learnerAgeBandRoutes from './routes/learnerAgeBand.routes';
import accessibilityRoutes, { accessibilityPublicRoutes } from './routes/accessibility.routes';
import learnerSignalsRoutes from './routes/learnerSignals.routes';
import batchRoutes from './routes/batch.routes';
import courseInstanceRoutes from './routes/courseInstance.routes';
import studentRoutes from './routes/student.routes';
import meRoutes from './routes/me.routes';
import assessmentRoutes from './routes/assessment.routes';
import ingestionRoutes from './routes/ingestion.routes';
import integrationsRoutes from './routes/integrations.routes';
import securityRoutes from './routes/security.routes';
import analyticsRoutes from './routes/analytics.routes';
import uploadRoutes from './routes/upload.routes';
import teacherAttendanceRoutes from './routes/teacherAttendance.routes';
import creditsRoutes from './routes/credits.routes';
import learningRoutes from './routes/learning.routes';
import ktRoutes from './routes/kt.routes';
import assignmentsRoutes from './routes/assignments.routes';
import sebRoutes from './routes/seb.routes';
import gradingRoutes from './routes/grading.routes';
import teachingRoutes from './routes/teaching.routes';
import itemBankRoutes from './routes/itemBank.routes';
import selfEvolveRoutes from './routes/selfEvolve.routes';
import lessonPlansRoutes from './routes/lessonPlans.routes';
import aiControlsRoutes from './routes/aiControls.routes';
import platformStatusRoutes from './routes/platformStatus.routes';
import methodCompareRoutes from './routes/methodCompare.routes';
import workspaceRoutes from './routes/workspace.routes';
import documentsRoutes from './routes/documents.routes';
import educatorChatRoutes from './routes/educatorChat.routes';
import speakingRoutes from './routes/speaking.routes';
import usageRoutes from './routes/usage.routes';
import parentsRoutes from './parents/routes';
import parentsAdminRoutes from './parents/adminRoutes';
import { busSupervisorRoutes, parentSchoolRoutes, schoolAppAdminRoutes } from './schoolApp/routes';
import { saPublicRoutes, saRoutes } from './saudi/routes';
import { brandRoutes } from './saudi/brand';
import { saDemoTourRoutes } from './saudi/demoTour';
import { guideTourRoutes } from './guideTour/gate';
import { examIntegrityRoutes } from './examIntegrity/routes';
import examIntegrityJobRoutes from './examIntegrity/mishkat/jobs.routes';
import multiClassRoutes from './routes/multiClass.routes';
import markingBotRoutes from './markingBot/telegram/routes';
import { ltiRouter, wellKnownRouter } from './integrations/lms/routes';
import { lmsAdminRouter, lmsConfigProblemRouter } from './integrations/lms/admin/routes';
import { pickerRouter } from './integrations/lms/admin/pickerRoutes';
import { lmsFlags, logLmsConfigOnce } from './integrations/lms/core/flags';
import { piggybackDrain } from './integrations/lms/core/drain';
// LMS emails: listens to the LMS audit log (inert unless LMS emails are on).
import './integrations/lms/core/lmsEmailEvents';
import maintenanceRoutes from './maintenance/routes';
import maintenanceTestSession from './maintenance/testSession';
import maintenanceStagingSeed from './maintenance/stagingSeed';
import mishkat7bMock from './maintenance/mishkat7bMock';
import anticheatEmbedMock from './maintenance/anticheatEmbedMock';
import avatarFactoryMock from './maintenance/avatarFactoryMock';
import liveGesturesMock from './maintenance/liveGesturesMock';
import { avatarGatewayMock, avatarLiveMock } from './maintenance/avatarLiveMock';
import adminAvatarCharactersRoutes from './routes/adminAvatarCharacters.routes';
import { getPostgresPool } from './config/postgres';
import mongoose from 'mongoose';

function corsOptions(): CorsOptions {
  const config = getConfig();
  return {
    // Auth uses Bearer tokens, not cookies, so browsers never send credentials.
    credentials: false,
    // Read by the live call to know the reply carries its own speech.
    exposedHeaders: ['X-Enara-Speech'],
    // lms-speed-5: browsers keep a preflight answer for 2 hours (Chrome caps it there) instead of asking
    // again before every cross-origin call (design.enara.app made one OPTIONS round trip per API call).
    maxAge: 7200,
    origin(origin, callback) {
      if (!origin) {
        callback(null, true);
        return;
      }
      callback(null, config.corsAllowedOrigins.includes(origin));
    },
  };
}

// The verified user behind a request, or undefined: a forged or expired token
// never gets its own rate-limit bucket (it falls back to the IP address).
function verifiedUserKey(req: Request): string | undefined {
  const h = req.headers.authorization;
  if (!h || !h.startsWith('Bearer ')) return undefined;
  try {
    return `uid:${verifyAccessToken(h.slice(7)).subject}`;
  } catch {
    return undefined;
  }
}

function makeLimiter(name: string, windowMs: number, max: number, message: string, perUser: boolean | 'verified' = false, skip?: (req: Request) => boolean, batched = false) {
  return rateLimit({
    windowMs,
    max,
    ...(skip ? { skip } : {}),
    // lms-speed-5: the general /api limits count without a database round trip per request.
    store: batched ? new BatchedRateLimitStore(name) : new MongoRateLimitStore(name),
    // Don't take the API down if the counter store fails.
    passOnStoreError: true,
    // Per signed-in user where a school's students share one IP address.
    ...(perUser === 'verified'
      ? { keyGenerator: (req: Request) => verifiedUserKey(req) ?? req.ip ?? 'unknown' }
      : perUser
      ? {
          keyGenerator: (req: Request) =>
            req.headers.authorization
              ? `user:${createHash('sha256').update(req.headers.authorization).digest('hex')}`
              : req.ip || 'unknown',
        }
      : {}),
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: {
        code: 'RATE_LIMITED',
        message,
      },
      message,
    },
  });
}

/**
 * /ready's database check. An open connection answers at once. Otherwise (a Vercel instance that was just started or resumed,
 * whose connection is still reopening) one ping with a 2 s limit decides, instead of reporting "unavailable" for a database that
 * real requests reach a moment later (24 Nov 2026 probe: 2 false 503s in 80, 0 failed real queries).
 */
export async function mongoReachable(
  conn: { readyState: number; db?: { admin(): { ping(): Promise<unknown> } } } = mongoose.connection as never,
  limitMs = 2_000,
): Promise<boolean> {
  if (conn.readyState === 1) return true;
  if (!conn.db) return false;
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([conn.db.admin().ping(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), limitMs); })]);
    return true;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function createApp() {
  const config = getConfig();
  // LMS config problem or warning (e.g. the one-host rule), once per process.
  logLmsConfigOnce();
  const app = express();

  app.disable('x-powered-by');
  app.set('query parser', 'simple');
  app.set('trust proxy', config.trustProxy);

  app.use(requestContext);
  app.use(dbAvailabilityGate);
  app.use(requestDeadline(config.requestDeadlineMs));
  if (config.dbIdleDisconnectMs) {
    app.use(idleDbController(config.dbIdleDisconnectMs).middleware);
  }
  if (!config.isTest) {
    app.use(requestLogger);
  }
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    })
  );
  app.use(cors(corsOptions()));

  // LOGIN_RATE_LIMIT_MAX: 20 per 15 minutes per address unless set (the E2E stack, which signs in from one address many times, sets it higher).
  app.use('/api/auth/login', makeLimiter('login', 15 * 60 * 1000, Math.max(1, Number(process.env.LOGIN_RATE_LIMIT_MAX) || 20), 'Too many login attempts'));
  app.use('/api/auth/register', makeLimiter('register', 60 * 60 * 1000, 10, 'Too many registration attempts'));
  app.use('/api/auth/demo-login', makeLimiter('demo-login', 60 * 1000, 10, 'Too many demo login attempts'));
  app.use('/api/auth/password/change', makeLimiter('password-change', 15 * 60 * 1000, 10, 'Too many password change attempts'));
  app.use('/api/auth/password-reset', makeLimiter('password-reset', 15 * 60 * 1000, 10, 'Too many password reset requests'));
  // Parents Portal: sign-up and link-code redemption, per IP (the per-account lockout is in parents/codes.ts).
  app.use('/api/parents/register', makeLimiter('parent-register', 60 * 60 * 1000, 10, 'Too many registration attempts'));
  app.use('/api/parents/google', makeLimiter('parent-google', 15 * 60 * 1000, 30, 'Too many sign-in attempts'));
  // PARENT_CODE_RATE_LIMIT_MAX: 30 per 15 minutes per address unless set (the E2E stack, where every parent signs in from one address, sets it higher).
  const parentCodeMax = Math.max(1, Number(process.env.PARENT_CODE_RATE_LIMIT_MAX) || 30);
  app.use('/api/parents/link', makeLimiter('parent-link', 15 * 60 * 1000, parentCodeMax, 'Too many code attempts'));
  // Parents P1 code-first entry (public: no account, so no per-account lockout) and device sessions.
  app.use('/api/parents/start', makeLimiter('parent-start', 15 * 60 * 1000, parentCodeMax, 'Too many code attempts'));
  app.use('/api/bus/start', makeLimiter('bus-start', 15 * 60 * 1000, parentCodeMax, 'Too many code attempts'));
  app.use('/api/parents/device/session', makeLimiter('parent-device', 15 * 60 * 1000, 60, 'Too many sign-in attempts'));
  // Parents P2: 6-digit email codes (sign-in, add your email, merge); per address limits are in parents/emailSignin.ts.
  app.use('/api/parents/email', makeLimiter('parent-email', 15 * 60 * 1000, 60, 'Too many code requests'));
  app.use(['/lti', '/.well-known'], makeLimiter('lti', 60 * 1000, 600, 'Too many requests', false, () => !lmsFlags().lti));
  app.use('/api/workspace/invitations/accept', makeLimiter('invitation-accept', 15 * 60 * 1000, 20, 'Too many invitation attempts'));
  app.use('/api/upload', makeLimiter('upload', 60 * 60 * 1000, 30, 'Too many upload requests'));
  app.post('/api/documents', makeLimiter('documents', 60 * 60 * 1000, 60, 'Too many document uploads', true));
  app.post('/api/educator-chat/ask', makeLimiter('educator-chat', 60 * 1000, 20, 'Too many AI requests', true));
  app.use('/api/ingestion', makeLimiter('ingestion', 60 * 1000, 120, 'Too many ingestion requests'));
  // Abuse cap per IP (a class shares one); per user and per school in me.routes.ts.
  app.use('/api/me/tutor', makeLimiter('me-tutor', 60 * 1000, 600, 'Too many AI requests'));
  app.post('/api/me/events', makeLimiter('me-events', 60 * 1000, 30, 'Too many events', true));
  // Educator AI drafts: per user, an hour at a time.
  app.post('/api/assessments/generate', makeLimiter('ai-assessment', 60 * 60 * 1000, 20, 'Too many AI drafts', true));
  app.post('/api/assessments/:id/questions/:questionId/regenerate', makeLimiter('ai-question', 60 * 60 * 1000, 60, 'Too many AI requests', true));
  app.post('/api/lesson-plans/generate', makeLimiter('ai-lesson', 60 * 60 * 1000, 20, 'Too many AI drafts', true));
  app.post('/api/lesson-plans/:id/sections/:sectionId/regenerate', makeLimiter('ai-lesson-section', 60 * 60 * 1000, 60, 'Too many AI requests', true));
  app.post('/api/learning/objectives/extract', makeLimiter('objective-extract', 60 * 60 * 1000, 10, 'Too many extraction requests', true));
  // Exact path: starting a call. Transcription tokens are fetched once per sentence.
  app.post('/api/avatar/session', makeLimiter('avatar-session', 60 * 1000, 10, 'Too many live tutor sessions', true));
  app.use('/api/avatar/session/:id/stt-token', makeLimiter('stt-token', 60 * 1000, 60, 'Too many transcription requests', true));
  app.use('/api/avatar/query-stream', makeLimiter('avatar-query', 60 * 1000, 30, 'Too many AI requests', true));
  app.use('/api/avatar/speak', makeLimiter('speak', 60 * 1000, 120, 'Too many speech requests', true));
  // Public one-click demo: a coarse per-address limit on top of the 3-a-day rule.
  app.post('/api/demo/start', makeLimiter('demo-start', 60 * 60 * 1000, 10, 'Too many demo sessions'));
  // /api/learning is limited per verified user instead (learning.routes.ts):
  // a class doing diagnostics shares the school's IP address.
  // P19-1: 300/min per verified user (a class behind one school IP no longer
  // shares one budget); unauthenticated or invalid-token traffic stays per IP.
  // A coarse per-IP ceiling still bounds everything coming from one address.
  const learningOwnLimiter = (req: Request) => req.path.startsWith('/learning/') && req.path !== '/learning/objectives/extract';
  // Live-call routes said many times per minute have their own per-user
  // limits above; skipping the general per-user one saves a database round
  // trip before each spoken sentence. The per-IP ceiling below still applies.
  const callOwnLimiter = (req: Request) =>
    req.method === 'POST' && (req.path === '/avatar/speak' || req.path === '/avatar/query-stream' || /^\/avatar\/session\/[^/]+\/stt-token$/.test(req.path));
  // In-platform lock (services/platformLock.ts): the exam page's heartbeat (every 5 s) and its "left" signal have their own
  // per-user limit, and skip the per-IP ceiling too: a whole year group in an exam behind one school address must never be
  // refused (a refused heartbeat would close a student's test).
  const lockOwnLimiter = (req: Request) => req.method === 'POST' && /^\/me\/assignments\/[^/]+\/attempts\/[^/]+\/(heartbeat|leave)$/.test(req.path);
  app.post(['/api/me/assignments/:id/attempts/:attemptId/heartbeat', '/api/me/assignments/:id/attempts/:attemptId/leave'], makeLimiter('platform-lock', 60 * 1000, 120, 'Too many requests', true, undefined, true));
  // API_RATE_LIMIT_MAX: 300 per minute per verified user unless set (the E2E stack, where one admin account drives many
  // scenarios back to back, sets it higher; with a faster front end it went over 300 in a minute).
  const apiUserMax = Math.max(1, Number(process.env.API_RATE_LIMIT_MAX) || 300);
  app.use('/api', makeLimiter('api', 60 * 1000, apiUserMax, 'Too many API requests', 'verified', (req) => learningOwnLimiter(req) || callOwnLimiter(req) || lockOwnLimiter(req), true));
  app.use('/api', makeLimiter('api-ip', 60 * 1000, 3000, 'Too many API requests from this network', false, (req) => learningOwnLimiter(req) || lockOwnLimiter(req), true));

  app.use(express.json({ limit: config.requestBodyLimit, verify: captureRawBody }));
  app.use(express.urlencoded({ extended: false, limit: config.formBodyLimit, verify: captureRawBody }));
  app.use(uploadLinkSigning);

  // Files need a signed, expiring link from an API response, bound to the
  // file's owning school (see uploadSigning), and the original must be
  // downloadable: scanned clean, or lesson media. Unscanned, pending,
  // deferred, failed, infected or removed files are never served (P22,
  // owner decision 2026-11-01), whatever link is presented.
  const requireDownloadableUpload = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const name = path.basename(String(req.params.name ?? req.path));
      const info = await resolveUpload(`/uploads/${name}`);
      if (!isValidUploadSignature(name, req.query.exp, req.query.sig, info.owner)) {
        return res.status(403).json({ error: { code: 'UPLOAD_LINK_INVALID', message: 'This file link is invalid or has expired.' } });
      }
      if (!info.eligibility.downloadable) {
        return res.status(404).json({ error: { code: 'FILE_NOT_AVAILABLE', message: 'The original of this file is not available for download.' } });
      }
      res.setHeader('Cache-Control', 'private, no-store');
      return next();
    } catch (error) {
      return next(error);
    }
  };

  if (isRemoteUploadStorage()) {
    app.get('/uploads/:name', requireDownloadableUpload, async (req: Request, res: Response, next: NextFunction) => {
      try {
        const name = String(req.params.name);
        // Videos are too large to pass through the function; send the viewer to R2.
        if (isVideoFileName(name)) return res.redirect(302, await createDownloadUrl(name));
        const file = await readUpload(name);
        if (!file) return res.status(404).json({ error: 'Not found' });
        res.setHeader('Content-Type', file.contentType || 'application/octet-stream');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, max-age=900');
        return res.send(file.body);
      } catch (error) {
        return next(error);
      }
    });
  } else if (config.serveLocalUploads) {
    app.use('/uploads', requireDownloadableUpload, express.static(path.resolve(config.uploadDir)));
  }

  app.get('/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', service: 'enara-ai-be' });
  });

  // Readiness (P22): required dependencies for this runtime, and which
  // optional services are configured. Configuration presence only for R2 and
  // providers (no network call, no credential or URL in the response).
  app.get('/ready', async (_req: Request, res: Response) => {
    const mongoReady = await mongoReachable();
    let postgres: 'ok' | 'unavailable' | 'not_configured' = 'not_configured';
    if (config.databaseUrl) {
      try {
        await getPostgresPool().query('SELECT 1');
        postgres = 'ok';
      } catch {
        postgres = 'unavailable';
      }
    }
    const staging = process.env.ENARA_STAGING === 'true';
    // Production needs Postgres (ingestion status); staging and serverless
    // runtimes need R2 for files (no persistent local disk) and, when any AI
    // key is set in staging, the test-spend cap.
    const required: Record<string, boolean> = {
      mongo: mongoReady,
      ...(config.isProduction ? { postgres: postgres === 'ok' } : {}),
      ...(staging || process.env.VERCEL ? { r2Configured: Boolean(config.r2) } : {}),
      ...(staging && config.anthropicApiKey ? { aiTestSpendCap: Boolean(config.aiTestSpend) } : {}),
    };
    const ready = Object.values(required).every(Boolean);
    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'not_ready',
      checks: {
        mongo: mongoReady ? 'ok' : 'unavailable',
        postgres,
        r2: config.r2 ? 'configured' : 'not_configured',
        anthropic: config.anthropicApiKey ? 'configured' : 'not_configured',
        elevenlabs: config.elevenlabs ? 'configured' : 'not_configured',
        anam: config.anam ? 'configured' : 'not_configured',
        aiTestSpendCap: config.aiTestSpend ? 'set' : 'not_set',
        // modelFallback: a real (free) key check, cached 10 minutes; informational, never part of 'required'.
        ...(modelFallbackOn() ? { anthropicKey: await keyStatus(config.anthropicApiKey), anthropicFallbackKey: await keyStatus(fallbackKey()), anthropicFallbackModel: fallbackModel() ? 'set' : 'not_set' } : {}),
      },
      required: Object.keys(required),
    });
  });

  if (config.frontendDir) {
    mountStagingFrontend(app, config.frontendDir);
  }

  setupSwagger(app);

  app.get('/', (_req: Request, res: Response) => {
    res.redirect('/api-docs');
  });

  // LMS grade outbox (plan §5 c): may start a background drain, at most once a
  // minute across instances. One flag check when LMS grade passback is off.
  app.use('/api', piggybackDrain);
  app.use('/api', demoGuard);
  app.use('/api/auth', authRoutes);
  app.use('/api/curriculums', curriculumRoutes);
  app.use('/api/demo', demoRoutes);
  app.use('/api/avatar', avatarRoutes);
  app.use('/api/cron', cronRoutes);
  app.use('/api/tutor-faces', tutorFacesRoutes);
  // Avatar characters (admins only; proxies to the avatar factory, 503 until AVATAR_FACTORY_URL and AVATAR_FACTORY_TOKEN are set).
  app.use('/api/admin/avatar-characters', adminAvatarCharactersRoutes);
  app.use('/api/batches', batchRoutes);
  app.use('/api/age-bands', learnerAgeBandRoutes);
  app.use('/api/accessibility', accessibilityRoutes); // Accessibility week 1: per-student settings set by staff (LMS_ACCESSIBILITY_ENABLED; 404 while off)
  app.use('/api/accessibility-public', accessibilityPublicRoutes); // Accessibility week 2: lesson pictures by unguessable id (404 while off)
  app.use('/api/learner-signals', learnerSignalsRoutes);
  app.use('/api/course-instances', courseInstanceRoutes);
  app.use('/api/students', studentRoutes);
  app.use('/api/assessments', assessmentRoutes);
  app.use('/api/me', meRoutes);
  app.use('/api/learning', learningRoutes);
  // Knowledge tracing, read-only state and evidence (docs/specs/knowledge-tracing-phase1-plan.md §3).
  app.use('/api/kt', ktRoutes);
  app.use('/api/assignments', assignmentsRoutes);
  app.use('/api/seb', sebRoutes); // locked exam: the exam's Safe Exam Browser settings file (services/lockedExam.ts)
  app.use('/api/grading', gradingRoutes);
  app.use('/api/teaching', teachingRoutes);
  // Assessment engine P4: the item bank and the question generator (switch assessGen).
  app.use('/api/item-bank', itemBankRoutes);
  app.use('/api/self-evolve', selfEvolveRoutes);
  app.use('/api/lesson-plans', lessonPlansRoutes);
  app.use('/api/ingestion', ingestionRoutes);
  app.use('/api/upload', uploadRoutes);
  app.use('/api/teacher/attendance', teacherAttendanceRoutes);
  app.use('/api/credits', creditsRoutes);
  app.use('/api/integrations', integrationsRoutes);
  app.use('/api/security', securityRoutes);
  app.use('/api/ai-controls', aiControlsRoutes);
  app.use('/api/platform', platformStatusRoutes); // design app status screen (LMS_DESIGN_PLATFORM_STATUS; 404 while off)
  app.use('/api/method-compare', methodCompareRoutes); // method picker (shadow) vs rules, ENARA admins, read-only (methodBandit; 404 while off)
  app.use('/api/workspace', workspaceRoutes);
  app.use('/api/documents', documentsRoutes);
  app.use('/api/educator-chat', educatorChatRoutes);
  app.use('/api/speaking', speakingRoutes);
  app.use('/api/usage', usageRoutes);
  app.use('/api/analytics', analyticsRoutes);
  app.use('/api/parents-admin', parentsAdminRoutes);
  app.use('/api/parents/school', parentSchoolRoutes); // Parents school app (SCHOOL_APP_*_ENABLED; 404 when all off)
  app.use('/api/school-app', schoolAppAdminRoutes);
  app.use('/api/school-brand', brandRoutes); // the school's logo in the header (any signed-in role)
  app.use('/api/sa', saRoutes); // Saudi pack (LMS_SA_*_SCHOOLS, per school; 404 while off)
  app.use('/api/sa-public', saPublicRoutes); // Saudi pack PR 5: a parent report by its signed, expiring link (no sign-in)
  app.use('/api/exam-integrity-jobs', examIntegrityJobRoutes); // Exam integrity, track B's daily job (CRON_SECRET; runMcq.ts)
  app.use('/api/exam-integrity', examIntegrityRoutes); // Exam integrity, staff side (LMS_EXAM_INTEGRITY_SCHOOLS, per school; 404 while off)
  app.use('/api/sa-demo-tour', saDemoTourRoutes); // Saudi demo guided tour: on only for the two demo accounts (LMS_SA_DEMO_TOUR)
  app.use('/api/guide-tour', guideTourRoutes); // Guide accounts' tour: on only for the three guide accounts (LMS_GUIDE_TOUR)
  app.use('/api/bus', busSupervisorRoutes); // Live bus map: the supervisor's phone (SCHOOL_APP_BUS_LIVE_ENABLED; 404 while off)
  app.use('/api/parents', parentsRoutes);
  app.use('/api/multi-class', multiClassRoutes);
  app.use('/api/marking-bot', markingBotRoutes); // Marking bot for teachers on Telegram (LMS_MARKING_BOT_ENABLED + Telegram secrets; 404 while off; docs/marking-bot)
  // Test-deployment maintenance: 404 unless switched on AND pointed at the test cluster (maintenance/routes.ts).
  // A short-lived session for one seed learner (automated checks): its own guard, test cluster or isolated staging (maintenance/testSession.ts).
  app.use('/api/maintenance/test-session', maintenanceTestSession);
  // The seed routes, seed counts and env check on an isolated staging server off the test cluster (KSA lms-test): its own strict
  // guard; on the test cluster it steps aside and the shared routes answer as before (maintenance/stagingSeed.ts).
  app.use('/api/maintenance', maintenanceStagingSeed);
  app.use('/api/maintenance', maintenanceRoutes);
  // E2E only: the Mishkat7B stand-in (404 unless LMS_E2E_MOCK_AI and a *.local database; maintenance/mishkat7bMock.ts).
  app.use('/__e2e/mishkat7b', mishkat7bMock);
  // E2E only: the anti-cheating embedding service stand-in (404 unless LMS_E2E_MOCK_AI and a *.local database; maintenance/anticheatEmbedMock.ts).
  app.use('/__e2e/anticheat-embed', anticheatEmbedMock);
  // E2E only: the avatar factory stand-in (404 unless LMS_E2E_MOCK_AI and a *.local database; maintenance/avatarFactoryMock.ts).
  app.use('/__e2e/avatar-factory', avatarFactoryMock);
  // E2E only: the live call's reply stream with gesture tags (404 unless LMS_E2E_MOCK_AI and a *.local database; maintenance/liveGesturesMock.ts).
  app.use('/__e2e/live-gestures', liveGesturesMock);
  // E2E only: the avatar gateway and the live call's avatar room path (404 unless LMS_E2E_MOCK_AI and a *.local database; maintenance/avatarLiveMock.ts).
  app.use('/__e2e/avatar-gateway', avatarGatewayMock);
  app.use('/__e2e/avatar-live', avatarLiveMock);
  // LMS (docs/lms): inert unless LMS_LTI_ENABLED is on and the LMS config is valid.
  app.use('/lti', ltiRouter);
  app.use('/.well-known', wellKnownRouter);
  app.use('/api/lms/picker', pickerRouter);
  // LMS switched on but its config has a problem: ENARA admins still see the status, with the problem.
  app.use('/api/lms', lmsConfigProblemRouter);
  app.use('/api/lms', lmsAdminRouter);

  app.use((_req, _res, next) => {
    next(new AppError('Route not found', 404, 'NOT_FOUND'));
  });
  app.use(errorHandler);

  return app;
}
