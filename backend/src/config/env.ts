import { assertStagingIsolation, isStagingMode, stagingFlagProblem } from "./stagingGuard";
import dotenv from "dotenv";
import { dataLogRetentionDays, safetyAlertRetentionDays } from "./retention";

// Keys filled in from a .env file (staging refuses to start with any: it must
// run on its own environment only, never inherit another one's values).
let dotenvKeys = Object.keys(dotenv.config().parsed ?? {});
export function setDotenvKeysForTests(keys: string[]): void {
  if (process.env.NODE_ENV !== "test") throw new Error("test only");
  dotenvKeys = keys;
}

export type NodeEnv = "development" | "test" | "production";

export interface AppConfig {
  nodeEnv: NodeEnv;
  isProduction: boolean;
  isTest: boolean;
  port: number;
  mongoUri: string;
  databaseUrl?: string;
  databaseSslRejectUnauthorized: boolean;
  jwtSecret: string;
  jwtExpiresIn: string;
  jwtIssuer: string;
  jwtAudience: string;
  bcryptRounds: number;
  frontendUrl?: string;
  corsAllowedOrigins: string[];
  trustProxy: boolean | number;
  requestBodyLimit: string;
  formBodyLimit: string;
  uploadDir: string;
  serveLocalUploads: boolean;
  demoModeEnabled: boolean;
  enaraOrchestratorUrl?: string;
  enaraApiKey?: string;
  /** Orchestrator course used when a curriculum isn't linked to one. */
  enaraDefaultCourseId?: string;
  /** Claude is the tutor backup when the orchestrator is unavailable. */
  anthropicApiKey?: string;
  anthropicTutorModel: string;
  // r4.4 #4: pronunciation assessment (supplier trial). Off unless the flag, a key, a region and a price entry are all present.
  azureSpeechKey?: string;
  azureSpeechRegion?: string;
  pronunciationAssessmentEnabled: boolean;
  // P9 analytics question routing (intent only): a small, priced model.
  anthropicIntentModel: string;
  // AI assessment drafts and question regeneration (owner decision 2026-11-01:
  // Sonnet 5.5, from the 144-run English benchmark). Grading and the tutor keep
  // ANTHROPIC_TUTOR_MODEL.
  anthropicDraftModel: string;
  anthropicVisualModel: string;
  anthropicVoiceModel: string;
  anthropicTutorEffort: 'low' | 'medium' | 'high';
  aiEngineUrl?: string;
  aiEngineTimeoutMs: number;
  ingestHmacSecret: string;
  ingestHmacToleranceSeconds: number;
  ingestAcceptLegacySignatures: boolean;
  awsRegion: string;
  awsS3Bucket?: string;
  awsAccessKeyId?: string;
  awsSecretAccessKey?: string;
  // Proactive emails (reminders, weekly class summary) via Resend. Nothing is
  // sent unless enabled; a test recipient redirects every email to one inbox.
  email: {
    resendApiKey?: string;
    from?: string;
    enabled: boolean;
    testRecipient?: string;
    /**
     * EMAIL_SUBJECT_PREFIX: put in front of every LMS email subject (lms-test: "[lms-test] "),
     * so a test copy is never mistaken for a real one. Unset in production.
     */
    subjectPrefix?: string;
    /**
     * EMAIL_DAILY_CEILING: a safety ceiling against bugs, across EVERY send path,
     * per Cairo day (email/testInbox.ts). Above it emails are held (recorded, not
     * sent) and one critical alert + one alert email go out. Default 300 on a
     * staging deployment (ENARA_STAGING); elsewhere none unless the variable is set.
     */
    dailyCeiling?: number;
  };
  appUrl: string;
  // Parents Portal "Continue with Google": the OAuth 2.0 Web client ID. Public
  // by design (the browser needs it); unset hides the Google button.
  googleClientId?: string;
  cronSecret?: string;
  // Emergency global stop for non-grading AI (P0d). The database switch
  // (ai_controls) is the normal way; this needs no database.
  aiPaused: boolean;
  // P1: self-registration off; accounts come from invitations.
  registrationInviteOnly: boolean;
  stagingMode: boolean;
  // Staging single-service mode ($0 Railway plan): serve the built SPA from
  // this directory, and close the idle Mongo connection so the service can
  // sleep. Both are honoured only with ENARA_STAGING=true.
  frontendDir?: string;
  dbIdleDisconnectMs?: number;
  // MongoDB client limits per process (P20). Every serverless instance opens its
  // own pool, so the pool must stay small, and a refused cluster must fail fast.
  mongo: { maxPoolSize: number; serverSelectionTimeoutMs: number };
  // GET /api requests answer 503 + Retry-After after this long (P20).
  requestDeadlineMs: number;
  // Cumulative cap on all AI spend while testing a deployment (P14.2), grading
  // included. Separate from school budgets; see aiBudget.ts.
  aiTestSpend?: { id: string; capUsd: number };
  elevenlabs?: {
    apiKey: string;
    voiceIdEn: string;
    voiceIdAr: string;
    // Used when the tutor's chosen face is a woman; the others are a man's voice.
    femaleVoiceId: string;
    ttsModel: string;
    sttModel: string;
    examSttModel: string;
  };
  anam?: {
    apiKey: string; avatarId: string; voiceIdEn: string; voiceIdAr: string;
    // Optional women's voices for faces that are women (else the voices above).
    voiceIdEnFemale?: string; voiceIdArFemale?: string;
  };
  // Owner-approved cost ceilings for services without a catalogue price
  // (P22). Unset = the service refuses to start (fail closed).
  unpricedLimits: {
    speakingExamSttUsdPerReply?: number;
    speakingExamMaxReplySeconds?: number;
    anamSessionReserveUsd?: number;
    anamMaxSessionSeconds?: number;
    // Our own teacher's room (avatar gateway): the billed rate per lesson-hour (AVATAR_GATEWAY_USD_PER_HOUR; lms-test: 0.90 since
    // 6 Dec, three lessons share a card; 2.69 with one lesson per card). Used only to meter a finished call; it never limits or ends one (OD-1).
    // Unset: the call is metered unpriced, as before.
    avatarGatewayUsdPerHour?: number;
  };
  r2?: { accountId: string; bucket: string; accessKeyId: string; secretAccessKey: string };
  lms: LmsConfig;
  // Multi-class enrollment (docs/multi-class/PLAN.md). Every switch defaults to
  // off; turning one on needs the owner's OK.
  // shadow: compute the enrollment answer next to the old one, return the old
  // one, record mismatches (step 4). sampleRate: share of requests checked.
  // readFrom: step 5 features that read membership from class_enrollments
  // (ENROLLMENT_READ_FROM, comma list). attendanceFix (Q7) and
  // ageFromBirthDate (Q8) are separate switches. multiClass (step 6) turns on
  // multi-class (admin "add to group/class", class switcher, Q1-Q9); it only
  // takes effect with dual write on and all seven step 5 features in readFrom.
  enrollment: { dualWrite: boolean; shadow: boolean; shadowSampleRate: number; readFrom: string[]; attendanceFix: boolean; ageFromBirthDate: boolean; multiClass: boolean };
  // Multi-class step 6 archiving (docs/multi-class/ARCHIVE_NOTES.md), both off by
  // default. group: ENROLLMENT_GROUP_ARCHIVE (block deleting groups/classes with
  // students, archive/restore them, unplaced-students list). student:
  // ENROLLMENT_STUDENT_ARCHIVE (archive/restore students, confirmed permanent delete).
  archive: { group: boolean; student: boolean };
  // PDPL retention (config/retention.ts): SAFETY_ALERT_RETENTION_DAYS (kept
  // alerts of deleted students, default 730) and DATA_LOG_RETENTION_DAYS (the
  // app's own logs with personal data, default 30). Placeholders until legal confirms.
  retention: { safetyAlertDays: number; dataLogDays: number };
  // Grade ledger (docs/lms/GRADE_LEDGER_NOTES.md): GRADE_LEDGER_ENABLED, default
  // off. On: every grade change is an append-only grade_ledger entry, LMS sends
  // are logged (grade_sync_log), and grades changed directly in the LMS are
  // detected and held for the teacher. Off: nothing is written or read.
  gradeLedger: { enabled: boolean };
}

// LMS integration (docs/lms/IMPLEMENTATION_PLAN.md). Every flag defaults to off.
// A missing or malformed LMS_KEK never stops the app: the LMS parts stay off and
// `problem` names the variable (never its value).
export const LMS_DRAIN_TRIGGER_NAMES = ['inline', 'piggyback', 'targeted', 'daily', 'cron'] as const;
export type LmsDrainTrigger = (typeof LMS_DRAIN_TRIGGER_NAMES)[number];
export interface LmsConfig {
  ltiEnabled: boolean;
  googleClassroomEnabled: boolean;
  gradePassbackEnabled: boolean;
  /** Phase 4: roster sync through LTI NRPS (needs LMS_LTI_ENABLED). Default off. */
  rosterSyncEnabled: boolean;
  /** Phase 2: the activity picker (LTI Deep Linking; needs LMS_LTI_ENABLED). Default off. */
  deepLinkingEnabled: boolean;
  /** Phase 8: tutor, live avatar and diagnostic activities, no grade (needs LMS_LTI_ENABLED). Default off. */
  noGradeActivitiesEnabled: boolean;
  toolBaseUrl?: string;
  /** Key-encryption key (32 bytes) and an optional previous one for rotation. */
  kek?: Buffer;
  kekPrevious?: Buffer;
  drainTriggers: LmsDrainTrigger[];
  /** A school admin's own LMS connection starts 'pending' until an ENARA admin approves (Phase 1a, decision 3:A). Default true. */
  schoolConnectionsRequireApproval: boolean;
  /**
   * Phase 1b: LTI platform storage (1EdTech postMessage storage, lti_storage_target).
   * Used only when the platform asks for it in the login; otherwise the cookie /
   * cookieless path is unchanged. Default true (a kill switch, not a feature flag).
   */
  platformStorageEnabled: boolean;
  /**
   * LMS step 2: LMS emails (e.g. lms-invite-connect). Off by default; an email
   * is sent only when this AND REMINDERS_ENABLED AND RESEND_API_KEY are set.
   * lms-test keeps it off (the invite text is copied by hand).
   */
  emailsEnabled: boolean;
  /** LMS_OPS_EMAILS: ENARA ops mailboxes for the lms-ops-* emails (comma list; owner decision D4). Malformed entries are dropped. */
  opsEmails: string[];
  /**
   * LMS_EMAIL_CAPTURE (the Docker E2E stack only): LMS emails are rendered and recorded in
   * lms_email_log as 'captured' instead of being sent; Resend is never called and no
   * RESEND_API_KEY is needed. It can only stop emails, never send one.
   */
  emailCapture: boolean;
  google: { clientId?: string; clientSecret?: string; redirectUri?: string };
  problem?: string;
  /** Something to check that does not switch the LMS off (e.g. APP_URL unset, so the one-host rule could not be checked). Names variables only. */
  warning?: string;
}

let cachedConfig: AppConfig | undefined;

function readString(
  source: NodeJS.ProcessEnv,
  key: string,
): string | undefined {
  const value = source[key];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readBoolean(
  source: NodeJS.ProcessEnv,
  key: string,
  defaultValue: boolean,
): boolean {
  const value = readString(source, key);
  if (value === undefined) return defaultValue;
  if (/^(true|1|yes)$/i.test(value)) return true;
  if (/^(false|0|no)$/i.test(value)) return false;
  throw new Error(`${key} must be a boolean`);
}

function readOptionalPositive(source: NodeJS.ProcessEnv, key: string, max: number): number | undefined {
  const raw = readString(source, key);
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || value > max) throw new Error(`${key} must be a number above 0 and at most ${max}`);
  return value;
}

function readNumber(
  source: NodeJS.ProcessEnv,
  key: string,
  defaultValue: number,
  options: { min?: number; max?: number } = {},
): number {
  const raw = readString(source, key);
  const value = raw === undefined ? defaultValue : Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value)) {
    throw new Error(`${key} must be an integer`);
  }
  if (options.min !== undefined && value < options.min) {
    throw new Error(`${key} must be >= ${options.min}`);
  }
  if (options.max !== undefined && value > options.max) {
    throw new Error(`${key} must be <= ${options.max}`);
  }
  return value;
}

function readKek(source: NodeJS.ProcessEnv, key: string): { value?: Buffer; problem?: string } {
  const raw = readString(source, key);
  if (!raw) return {};
  const value = Buffer.from(raw, 'base64');
  if (value.length !== 32 || value.toString('base64').replace(/=+$/, '') !== raw.replace(/=+$/, '')) {
    return { problem: `${key} must be 32 random bytes in base64` };
  }
  return { value };
}

export function parseLmsConfig(source: NodeJS.ProcessEnv): LmsConfig {
  const problems: string[] = [];
  const kek = readKek(source, 'LMS_KEK');
  const kekPrevious = readKek(source, 'LMS_KEK_PREVIOUS');
  if (kek.problem) problems.push(kek.problem);
  if (kekPrevious.problem) problems.push(kekPrevious.problem);
  const ltiEnabled = readBoolean(source, 'LMS_LTI_ENABLED', false);
  const googleClassroomEnabled = readBoolean(source, 'LMS_GOOGLE_CLASSROOM_ENABLED', false);
  if ((ltiEnabled || googleClassroomEnabled) && !kek.value && !kek.problem) problems.push('LMS_KEK is required when an LMS flag is on');

  const warnings: string[] = [];
  let toolBaseUrl = readString(source, 'LMS_TOOL_BASE_URL');
  if (toolBaseUrl) {
    try {
      const u = new URL(toolBaseUrl);
      // http only for a local test or development server, never in production.
      const local = (u.hostname === 'localhost' || u.hostname === '127.0.0.1') && readString(source, 'NODE_ENV') !== 'production';
      if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) throw new Error('scheme');
      toolBaseUrl = u.origin;
    } catch {
      problems.push('LMS_TOOL_BASE_URL must be an https origin');
      toolBaseUrl = undefined;
    }
  } else if (ltiEnabled) {
    problems.push('LMS_TOOL_BASE_URL is required when LMS_LTI_ENABLED is on');
  }
  // One host (docs/lms/PHASE_2_NOTES.md, "One host"): Moodle's iframe grants the
  // microphone and camera only to the Tool URL's host (MDL-81637), so /lti/* and
  // the app (the /lms/launch page and every page after it) must be on the same
  // host. APP_URL is the app's public address (email links). Unset: warn only.
  if (ltiEnabled && toolBaseUrl) {
    const appUrl = readString(source, 'APP_URL');
    if (!appUrl) {
      warnings.push('APP_URL is not set, so LMS_TOOL_BASE_URL could not be checked against the app host');
    } else {
      let appHost: string | undefined;
      try {
        appHost = new URL(appUrl).host;
      } catch {
        problems.push('APP_URL must be a URL to check LMS_TOOL_BASE_URL against the app host');
      }
      if (appHost !== undefined && appHost !== new URL(toolBaseUrl).host) {
        problems.push('LMS_TOOL_BASE_URL and APP_URL must be on the same host (the LMS grants the microphone only to the tool host)');
      }
    }
  }

  const triggersRaw = readString(source, 'LMS_DRAIN_TRIGGERS') ?? 'inline,piggyback,targeted,daily';
  const drainTriggers: LmsDrainTrigger[] = [];
  for (const t of triggersRaw.split(',').map((x) => x.trim()).filter(Boolean)) {
    if ((LMS_DRAIN_TRIGGER_NAMES as readonly string[]).includes(t)) drainTriggers.push(t as LmsDrainTrigger);
    else problems.push(`LMS_DRAIN_TRIGGERS has an unknown trigger`);
  }

  return {
    ltiEnabled,
    googleClassroomEnabled,
    gradePassbackEnabled: readBoolean(source, 'LMS_GRADE_PASSBACK_ENABLED', false),
    rosterSyncEnabled: readBoolean(source, 'LMS_ROSTER_SYNC_ENABLED', false),
    deepLinkingEnabled: readBoolean(source, 'LMS_DEEP_LINKING_ENABLED', false),
    noGradeActivitiesEnabled: readBoolean(source, 'LMS_NO_GRADE_ACTIVITIES_ENABLED', false),
    toolBaseUrl,
    kek: kek.value,
    kekPrevious: kekPrevious.value,
    drainTriggers: [...new Set(drainTriggers)],
    schoolConnectionsRequireApproval: readBoolean(source, 'LMS_SCHOOL_CONNECTIONS_REQUIRE_APPROVAL', true),
    platformStorageEnabled: readBoolean(source, 'LMS_PLATFORM_STORAGE_ENABLED', true),
    emailsEnabled: readBoolean(source, 'LMS_EMAILS_ENABLED', false),
    opsEmails: (readString(source, 'LMS_OPS_EMAILS') ?? '').split(',').map((x) => x.trim().toLowerCase()).filter((x) => /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/.test(x)).slice(0, 10),
    emailCapture: readBoolean(source, 'LMS_EMAIL_CAPTURE', false),
    google: {
      clientId: readString(source, 'GOOGLE_CLASSROOM_CLIENT_ID'),
      clientSecret: readString(source, 'GOOGLE_CLASSROOM_CLIENT_SECRET'),
      redirectUri: readString(source, 'GOOGLE_CLASSROOM_REDIRECT_URI'),
    },
    problem: problems.length ? problems.join('; ') : undefined,
    warning: warnings.length ? warnings.join('; ') : undefined,
  };
}

function requireString(source: NodeJS.ProcessEnv, key: string): string {
  const value = readString(source, key);
  if (!value) throw new Error(`${key} is required`);
  return value;
}

function parseNodeEnv(source: NodeJS.ProcessEnv): NodeEnv {
  const value = readString(source, "NODE_ENV") || "development";
  if (!["development", "test", "production"].includes(value)) {
    throw new Error("NODE_ENV must be development, test, or production");
  }
  return value as NodeEnv;
}

/** The new design front end (design.enara.app, owner 27 Nov 2026) calls this API from its own origin. Exactly that one origin
 *  is added when LMS_DESIGN_APP_ORIGIN=true (set on lms-test only, through deploy/lms-test.flags.json); nothing else changes. */
export const DESIGN_APP_ORIGIN = "https://design.enara.app";
export function withDesignAppOrigin(origins: string[], source: NodeJS.ProcessEnv): string[] {
  const on = String(source.LMS_DESIGN_APP_ORIGIN ?? "").trim().toLowerCase() === "true";
  return on && !origins.includes(DESIGN_APP_ORIGIN) ? [...origins, DESIGN_APP_ORIGIN] : origins;
}
/** The design app's "Models & Mishkat" screen: GET /api/platform/status (ENARA admins only, read-only) answers only when
 *  LMS_DESIGN_PLATFORM_STATUS=true (set on lms-test only, through deploy/lms-test.flags.json); off = 404. */
export function designPlatformStatusOn(source: NodeJS.ProcessEnv): boolean {
  return String(source.LMS_DESIGN_PLATFORM_STATUS ?? "").trim().toLowerCase() === "true";
}

function parseOrigins(source: NodeJS.ProcessEnv, nodeEnv: NodeEnv): string[] {
  const explicit = readString(source, "CORS_ALLOWED_ORIGINS");
  const legacy = readString(source, "FRONTEND_URL");
  const raw = explicit || legacy;

  if (!raw && nodeEnv === "production") {
    throw new Error("CORS_ALLOWED_ORIGINS is required in production");
  }

  const fallback =
    nodeEnv === "production"
      ? []
      : [
          "https://enara.app",
          "http://localhost:5173",
          "http://localhost:3000",
          "http://127.0.0.1:5173",
        ];

  const origins = (raw ? raw.split(",") : fallback)
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (origins.includes("*")) {
    throw new Error('CORS_ALLOWED_ORIGINS must not contain wildcard "*"');
  }

  for (const origin of origins) {
    try {
      const parsed = new URL(origin);
      if (!["http:", "https:"].includes(parsed.protocol)) {
        throw new Error();
      }
    } catch {
      throw new Error(`Invalid CORS origin: ${origin}`);
    }
  }

  return origins;
}

function assertProductionSecret(name: string, value: string): void {
  if (value.length < 32) {
    throw new Error(`${name} must be at least 32 characters in production`);
  }
  const forbidden = new Set(["dev-secret", "secret", "changeme", "password"]);
  if (forbidden.has(value.toLowerCase())) {
    throw new Error(`${name} uses an insecure placeholder value`);
  }
}

function parseTrustProxy(source: NodeJS.ProcessEnv): boolean | number {
  const raw = readString(source, "TRUST_PROXY");
  if (!raw) return false;
  if (/^\d+$/.test(raw)) return Number(raw);
  if (/^(true|1|yes)$/i.test(raw)) return true;
  if (/^(false|0|no)$/i.test(raw)) return false;
  throw new Error("TRUST_PROXY must be true, false, or a hop count");
}

function parseTestSpend(source: NodeJS.ProcessEnv): AppConfig["aiTestSpend"] {
  const rawCap = readString(source, "AI_TEST_SPEND_CAP_USD");
  const id = readString(source, "AI_TEST_SPEND_ID");
  if (rawCap === undefined) {
    if (id) throw new Error("AI_TEST_SPEND_ID needs AI_TEST_SPEND_CAP_USD");
    return undefined;
  }
  const capUsd = Number(rawCap);
  if (!Number.isFinite(capUsd) || capUsd <= 0) {
    throw new Error("AI_TEST_SPEND_CAP_USD must be a positive number of US dollars");
  }
  if (!id || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    throw new Error("AI_TEST_SPEND_ID (letters, digits, _ or -) is required with AI_TEST_SPEND_CAP_USD");
  }
  return { id, capUsd };
}

/** The email safety ceiling on a staging deployment unless EMAIL_DAILY_CEILING says otherwise. */
export const DEFAULT_EMAIL_DAILY_CEILING = 300;

export function loadConfig(source: NodeJS.ProcessEnv = process.env): AppConfig {
  // A misspelt ENARA_STAGING would silently skip the guard: refuse it.
  const flagProblem = stagingFlagProblem(source);
  if (flagProblem) throw new Error(flagProblem);
  // Staging (ENARA_STAGING=true): refuse to start unless isolated; see stagingGuard.ts.
  const staging = isStagingMode(source);
  if (staging) assertStagingIsolation(source, source === process.env ? dotenvKeys : []);
  const nodeEnv = parseNodeEnv(source);
  const isProduction = nodeEnv === "production";
  const isTest = nodeEnv === "test";

  const jwtSecret = requireString(source, "JWT_SECRET");
  const ingestHmacSecret = requireString(source, "INGEST_HMAC_SECRET");
  if (isProduction) {
    assertProductionSecret("JWT_SECRET", jwtSecret);
    assertProductionSecret("INGEST_HMAC_SECRET", ingestHmacSecret);
  }

  const mongoUri = requireString(source, "MONGODB_URI");
  const databaseUrl = readString(source, "DATABASE_URL");
  if (isProduction && !databaseUrl) {
    throw new Error("DATABASE_URL is required in production");
  }

  const enaraApiKey = readString(source, "ENARA_API_KEY");
  const enaraOrchestratorUrl = readString(source, "ENARA_ORCHESTRATOR_URL");
  if (isProduction && (!enaraApiKey || !enaraOrchestratorUrl)) {
    throw new Error(
      "ENARA_ORCHESTRATOR_URL and ENARA_API_KEY are required in production",
    );
  }

  const aiEngineUrl = readString(source, "AI_ENGINE_URL");
  if (isProduction && !aiEngineUrl) {
    throw new Error("AI_ENGINE_URL is required in production");
  }

  // Cloudflare R2 for chapter uploads: all four values or none.
  const r2Values = {
    accountId: readString(source, "R2_ACCOUNT_ID"),
    bucket: readString(source, "R2_BUCKET"),
    accessKeyId: readString(source, "R2_ACCESS_KEY_ID"),
    secretAccessKey: readString(source, "R2_SECRET_ACCESS_KEY"),
  };
  const r2Set = Object.values(r2Values).filter(Boolean).length;
  if (r2Set > 0 && r2Set < 4) {
    throw new Error(
      "R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY must be set together",
    );
  }
  const r2 = r2Set === 4 ? (r2Values as { accountId: string; bucket: string; accessKeyId: string; secretAccessKey: string }) : undefined;

  // Live video avatar (Anam). Answers come from this backend, not Anam's LLM.
  const anamValues = {
    apiKey: readString(source, "ANAM_API_KEY"),
    avatarId: readString(source, "ANAM_AVATAR_ID"),
    voiceIdEn: readString(source, "ANAM_VOICE_ID_EN"),
    voiceIdAr: readString(source, "ANAM_VOICE_ID_AR"),
  };
  const anam = Object.values(anamValues).every(Boolean)
    ? {
        ...(anamValues as { apiKey: string; avatarId: string; voiceIdEn: string; voiceIdAr: string }),
        voiceIdEnFemale: readString(source, "ANAM_VOICE_ID_EN_FEMALE") || undefined,
        voiceIdArFemale: readString(source, "ANAM_VOICE_ID_AR_FEMALE") || undefined,
      }
    : undefined;

  // ElevenLabs voice for the live avatar: real-time transcription in the browser
  // and the tutor's speech, with Anam only rendering the face.
  const elevenlabsApiKey = readString(source, "ELEVENLABS_API_KEY");
  const elevenlabs = elevenlabsApiKey
    ? {
        apiKey: elevenlabsApiKey,
        // Premade multilingual voice; set Egyptian Arabic / English voices per language here.
        voiceIdEn: readString(source, "ELEVENLABS_VOICE_ID_EN") || "JBFqnCBsd6RMkjVDRZzb",
        voiceIdAr: readString(source, "ELEVENLABS_VOICE_ID_AR") || "JBFqnCBsd6RMkjVDRZzb",
        femaleVoiceId: readString(source, "ELEVENLABS_FEMALE_VOICE_ID") || "EXAVITQu4vr4xnSDxMaL",
        ttsModel: readString(source, "ELEVENLABS_TTS_MODEL") || "eleven_flash_v2_5",
        sttModel: readString(source, "ELEVENLABS_STT_MODEL") || "scribe_v2_realtime",
        // Speaking exams (P4) transcribe each recorded reply on the server (batch STT).
        examSttModel: readString(source, "ELEVENLABS_EXAM_STT_MODEL") || "scribe_v2",
      }
    : undefined;

  const email = {
    resendApiKey: readString(source, "RESEND_API_KEY"),
    from: readString(source, "REMINDER_FROM"),
    enabled: readString(source, "REMINDERS_ENABLED") === "true",
    testRecipient: readString(source, "REMINDER_TEST_RECIPIENT"),
    // "[lms-test]" -> "[lms-test] " (one space is added; env editors often trim a trailing space).
    subjectPrefix: readString(source, "EMAIL_SUBJECT_PREFIX") ? `${readString(source, "EMAIL_SUBJECT_PREFIX")!.slice(0, 40)} ` : undefined,
    dailyCeiling: readString(source, "EMAIL_DAILY_CEILING") !== undefined || staging
      ? readNumber(source, "EMAIL_DAILY_CEILING", DEFAULT_EMAIL_DAILY_CEILING, { min: 1, max: 100_000 })
      : undefined,
  };

  const awsS3Bucket = readString(source, "AWS_S3_BUCKET");
  if (isProduction && !awsS3Bucket) {
    throw new Error("AWS_S3_BUCKET is required in production");
  }

  const awsAccessKeyId = readString(source, "AWS_ACCESS_KEY_ID");
  const awsSecretAccessKey = readString(source, "AWS_SECRET_ACCESS_KEY");
  if (
    (awsAccessKeyId && !awsSecretAccessKey) ||
    (!awsAccessKeyId && awsSecretAccessKey)
  ) {
    throw new Error(
      "AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY must be set together",
    );
  }

  const corsAllowedOrigins = withDesignAppOrigin(parseOrigins(source, nodeEnv), source);

  const demoModeEnabled = readBoolean(source, "DEMO_MODE_ENABLED", false);
  if (isProduction && demoModeEnabled) {
    const confirmed = readBoolean(
      source,
      "DEMO_MODE_PRODUCTION_CONFIRM",
      false,
    );
    if (!confirmed) {
      throw new Error(
        "DEMO_MODE_ENABLED must not be true in production unless DEMO_MODE_PRODUCTION_CONFIRM=true is also explicitly set",
      );
    }
  }

  return {
    nodeEnv,
    isProduction,
    isTest,
    port: readNumber(source, "PORT", 3001, { min: 1, max: 65535 }),
    mongoUri,
    databaseUrl,
    databaseSslRejectUnauthorized: readBoolean(
      source,
      "DATABASE_SSL_REJECT_UNAUTHORIZED",
      isProduction,
    ),
    jwtSecret,
    jwtExpiresIn: readString(source, "JWT_EXPIRES_IN") || "1h",
    jwtIssuer: readString(source, "JWT_ISSUER") || "enara-backend",
    jwtAudience: readString(source, "JWT_AUDIENCE") || "enara-platform",
    bcryptRounds: readNumber(source, "BCRYPT_ROUNDS", 12, { min: 10, max: 15 }),
    frontendUrl: readString(source, "FRONTEND_URL") || corsAllowedOrigins[0],
    corsAllowedOrigins,
    trustProxy: parseTrustProxy(source),
    requestBodyLimit: readString(source, "REQUEST_BODY_LIMIT") || "1mb",
    formBodyLimit: readString(source, "FORM_BODY_LIMIT") || "100kb",
    uploadDir: readString(source, "UPLOAD_DIR") || "uploads",
    serveLocalUploads: readBoolean(
      source,
      "SERVE_LOCAL_UPLOADS",
      !isProduction,
    ),
    demoModeEnabled,
    enaraOrchestratorUrl,
    enaraApiKey,
    enaraDefaultCourseId: readString(source, "ENARA_DEFAULT_COURSE_ID") || readString(source, "DEFAULT_COURSE_ID"),
    anthropicApiKey: readString(source, "ANTHROPIC_API_KEY"),
    anthropicTutorModel: readString(source, "ANTHROPIC_TUTOR_MODEL") || "claude-opus-5-5",
    azureSpeechKey: readString(source, "AZURE_SPEECH_KEY"),
    azureSpeechRegion: readString(source, "AZURE_SPEECH_REGION"),
    pronunciationAssessmentEnabled: readBoolean(source, "PRONUNCIATION_ASSESSMENT_ENABLED", false),
    anthropicIntentModel: readString(source, "ANTHROPIC_INTENT_MODEL") || "claude-haiku-5-5",
    anthropicDraftModel: readString(source, "ANTHROPIC_DRAFT_MODEL") || "claude-sonnet-5-5",
    anthropicVisualModel: readString(source, "ANTHROPIC_VISUAL_MODEL") || "claude-haiku-5-5",
    // Spoken avatar replies need a fast first word more than depth.
    anthropicVoiceModel: readString(source, "ANTHROPIC_VOICE_MODEL") || "claude-haiku-5-5",
    anthropicTutorEffort: (["low", "medium", "high"] as const).find(
      (e) => e === readString(source, "ANTHROPIC_TUTOR_EFFORT"),
    ) || "low",
    aiEngineUrl,
    aiEngineTimeoutMs: readNumber(source, "AI_ENGINE_TIMEOUT_MS", 15_000, {
      min: 1_000,
      max: 60_000,
    }),
    ingestHmacSecret,
    ingestHmacToleranceSeconds: readNumber(
      source,
      "INGEST_HMAC_TOLERANCE_SECONDS",
      300,
      {
        min: 30,
        max: 3_600,
      },
    ),
    ingestAcceptLegacySignatures: readBoolean(
      source,
      "INGEST_ACCEPT_LEGACY_SIGNATURES",
      false,
    ),
    awsRegion: readString(source, "AWS_REGION") || "eu-central-1",
    awsS3Bucket,
    awsAccessKeyId,
    awsSecretAccessKey,
    r2,
    anam,
    unpricedLimits: {
      speakingExamSttUsdPerReply: readOptionalPositive(source, "SPEAKING_EXAM_STT_MAX_USD_PER_REPLY", 5),
      speakingExamMaxReplySeconds: readOptionalPositive(source, "SPEAKING_EXAM_MAX_REPLY_SECONDS", 600),
      anamSessionReserveUsd: readOptionalPositive(source, "ANAM_SESSION_RESERVE_USD", 50),
      anamMaxSessionSeconds: readOptionalPositive(source, "ANAM_MAX_SESSION_SECONDS", 3600),
      avatarGatewayUsdPerHour: readOptionalPositive(source, "AVATAR_GATEWAY_USD_PER_HOUR", 100),
    },
    elevenlabs,
    email,
    appUrl: readString(source, "APP_URL") || "https://enara-sandbox-frontend.vercel.app",
    googleClientId: readString(source, "GOOGLE_CLIENT_ID") || undefined,
    cronSecret: readString(source, "CRON_SECRET"),
    lms: parseLmsConfig(source),
    enrollment: {
      dualWrite: readBoolean(source, 'ENROLLMENT_DUAL_WRITE', false),
      shadow: readBoolean(source, 'ENROLLMENT_SHADOW', false),
      shadowSampleRate: Math.min(1, Math.max(0, Number(source.ENROLLMENT_SHADOW_SAMPLE_RATE ?? 1) || 0)),
      readFrom: String(source.ENROLLMENT_READ_FROM ?? '').split(',').map((x) => x.trim()).filter(Boolean),
      attendanceFix: readBoolean(source, 'ENROLLMENT_ATTENDANCE_FIX', false),
      ageFromBirthDate: readBoolean(source, 'ENROLLMENT_AGE_FROM_BIRTHDATE', false),
      multiClass: readBoolean(source, 'ENROLLMENT_MULTI_CLASS', false),
    },
    archive: {
      group: readBoolean(source, 'ENROLLMENT_GROUP_ARCHIVE', false),
      student: readBoolean(source, 'ENROLLMENT_STUDENT_ARCHIVE', false),
    },
    retention: { safetyAlertDays: safetyAlertRetentionDays(source), dataLogDays: dataLogRetentionDays(source) },
    gradeLedger: { enabled: readBoolean(source, 'GRADE_LEDGER_ENABLED', false) },
    // Staging starts with AI paused and invite-only registration unless set explicitly.
    aiPaused: readBoolean(source, "AI_PAUSED", staging),
    registrationInviteOnly: readBoolean(source, "REGISTRATION_INVITE_ONLY", staging),
    stagingMode: staging,
    frontendDir: staging ? readString(source, "SERVE_FRONTEND_DIR") || undefined : undefined,
    aiTestSpend: parseTestSpend(source),
    dbIdleDisconnectMs:
      staging && readString(source, "DB_IDLE_DISCONNECT_MS")
        ? readNumber(source, "DB_IDLE_DISCONNECT_MS", 240_000, { min: 30_000, max: 3_600_000 })
        : undefined,
    mongo: {
      maxPoolSize: readNumber(source, "MONGO_MAX_POOL_SIZE", 10, { min: 1, max: 100 }),
      serverSelectionTimeoutMs: readNumber(source, "MONGO_SERVER_SELECTION_TIMEOUT_MS", 10_000, { min: 1_000, max: 30_000 }),
    },
    requestDeadlineMs: readNumber(source, "REQUEST_DEADLINE_MS", 25_000, { min: 1_000, max: 55_000 }),
  };
}

export function getConfig(): AppConfig {
  if (!cachedConfig) {
    cachedConfig = loadConfig();
  }
  return cachedConfig;
}

export function resetConfigForTests(): void {
  cachedConfig = undefined;
}
