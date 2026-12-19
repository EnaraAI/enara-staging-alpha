// Continuous delivery to lms-test.enara.app: the pure rules (no network here),
// shared by cli.mjs and its tests. docs/lms/CONTINUOUS_DELIVERY.md.
//
// HARD RULE: test.enara.app (real data) is frozen. Nothing in this pipeline may
// deploy to it, read it or change it. Every target below is a constant.
//
// Since 5 Dec 2026 lms-test.enara.app runs on the ENARA KSA server (Riyadh), not
// Vercel. The server pulls lms-test-live itself (build, staging guard, blue/green
// switch, migrations, automatic rollback) and publishes what it serves at
// https://lms-test.enara.app/__enara/deploy.json; this pipeline only merges and
// then watches that file. No Vercel call is left here.

/** The flags manifest's project identity (deploy/lms-test.flags.json `project`); kept as the manifest's own check. */
export const PROJECT_ID = 'prj_tuRpwEJLz1dEQOj6RSEk2xUpqtIn';
export const PROJECT_NAME = 'enara-lms-test';
export const SITE_HOST = 'lms-test.enara.app';
export const SITE = `https://${SITE_HOST}`;
export const LIVE_BRANCH = 'lms-test-live';
/** Hosts the pipeline must never touch. Compared exactly (lms-test.enara.app ends with "test.enara.app"). */
export const FROZEN_HOSTS = ['test.enara.app', 'www.test.enara.app'];
/** Extra domains the project may carry (owner, 30 Nov 2026: saudi.enara.app serves the same lms-test deployment; Saudi work
 *  is separated per school). Allowed, not required: the guard passes before and after it is added. Site calls stay lms-test only. */
export const EXTRA_HOSTS = ['saudi.enara.app'];
/** What the KSA server publishes about its deploys (commit and result only). */
export const SERVER_MARKER_PATH = '/__enara/deploy.json';

export class GuardError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GuardError';
  }
}

/** Throws unless the URL is on lms-test.enara.app (https). Every site call goes through this. */
export function assertSiteUrl(url) {
  const u = new URL(url);
  const host = u.host.toLowerCase();
  if (FROZEN_HOSTS.includes(host)) throw new GuardError(`refusing ${host}: test.enara.app is frozen`);
  if (u.protocol !== 'https:' || host !== SITE_HOST) throw new GuardError(`refusing ${host}: the pipeline only talks to ${SITE_HOST}`);
  return u.toString();
}

// ------------------------------------------------------------------ flags

// PARENT_ added for Parents P1-P5 (docs/parents/P1_NOTES.md); the secret-looking names below are still refused.
// SCHOOL_APP_ added for the parents school app (docs/lms/PARENTS_SCHOOL_APP_PLAN.md).
const FLAG_NAME = /^(LMS|ENROLLMENT|GRADE_LEDGER|MAINTENANCE_ENDPOINTS|MOODLE_TEST_WS|PARENT|SCHOOL_APP)_[A-Z0-9_]{1,60}$/;
// Tutor engine (owner-approved): exactly this one name, not an ENARA_ prefix. Its value is a
// comma list of engine switches (backend/src/services/engineV2.ts); FLAG_VALUE still applies.
const EXTRA_FLAG_NAMES = ['ENARA_ENGINE_V2', 'TUTOR_LLM_PROVIDER', 'TUTOR_LLM_MODEL', 'TUTOR_LLM_ENDPOINT', 'TUTOR_LLM_PRICE_IN', 'TUTOR_LLM_PRICE_OUT', 'TUTOR_LLM_GRADE_REASONING', 'TUTOR_LLM_FALLBACK_MODEL', 'TUTOR_LLM_FALLBACK_ENDPOINT', 'TUTOR_LLM_PRIMARY_WAIT_MS', 'TUTOR_LLM_PRIMARY_RETRY_S', 'TUTOR_LLM_WARM_MIN', 'AI_UNPAUSED_SCHOOLS', 'MONGO_MAX_POOL_SIZE', 'AVATAR_FACTORY_URL', 'AVATAR_GATEWAY_URL', 'AVATAR_GATEWAY_USD_PER_HOUR', 'ENARA_VOICE_URL', 'ENARA_VOICE_USD_PER_HOUR', 'ENARA_LISTEN_URL', 'MISHKAT7B_ENDPOINT', 'MISHKAT_EMBED_ENDPOINT'];
// MONGO_MAX_POOL_SIZE (Saudi pack PR 18, owner-approved): database connections per instance, a whole number 1..100 only
// (backend/src/config/env.ts reads it with the same bounds). The connection string itself is a secret and never set here.
const POOL_SIZE_VALUE = /^(100|[1-9][0-9]?)$/;
// AVATAR_FACTORY_URL (avatar characters, owner go 5 Dec 2026): only the ENARA Modal avatar-factory web address, allowed by name
// despite 'URL'. Its key AVATAR_FACTORY_TOKEN is Sensitive and set by hand on the server, never here.
// Our Modal workspaces (8 Dec 2026: enaraai was disabled and the live services moved to the second account; docs/lms/MODAL_MOVE.md).
const MODAL_WS = '(?:enaraai|mohamedsaberelkholy)';
const AVATAR_FACTORY_URL_VALUE = /^https:\/\/enaraai--avatar-factory[a-z0-9-]{0,60}(\.[a-z0-9-]{1,30})?\.modal\.run$/;
// AVATAR_GATEWAY_URL (live avatar speaks the tutor's replies, owner go 5 Dec 2026): only the avatar gateway's https address on its
// sslip.io name (F, CONTRACT_AVATAR_LIVE_TUTOR.md), allowed by name despite 'URL'. It reuses AVATAR_FACTORY_TOKEN; nothing secret here.
const AVATAR_GATEWAY_URL_VALUE = /^https:\/\/avatar\.(25[0-5]|2[0-4]\d|1?\d?\d)(-(25[0-5]|2[0-4]\d|1?\d?\d)){3}\.sslip\.io$/;
// AVATAR_GATEWAY_USD_PER_HOUR (5 Dec 2026): the billed rate of our own teacher's room per lesson-hour, used only to meter a finished
// call (never to limit one); a plain number 0.01..99.9999 (backend/src/config/env.ts reads it, at most 100).
// ENARA_LISTEN_URL (our own listening, owner 6 Dec 2026): only the ENARA Modal enara-listen web address, allowed by name despite 'URL'.
// Its key is derived on the server from MAINTENANCE_CI_TOKEN; nothing secret here.
const ENARA_LISTEN_URL_VALUE = new RegExp(`^https://${MODAL_WS}--enara-listen[a-z0-9-]{0,60}(\\.[a-z0-9-]{1,30})?\\.modal\\.run$`);
// ENARA_VOICE_URL (our own voice, owner 6 Dec 2026): only the ENARA Modal enara-voice web address, allowed by name despite 'URL'. Its token
// is derived on the server from MAINTENANCE_CI_TOKEN; nothing secret here. ENARA_VOICE_USD_PER_HOUR: the same number rule as below.
const ENARA_VOICE_URL_VALUE = new RegExp(`^https://${MODAL_WS}--enara-voice[a-z0-9-]{0,60}(\\.[a-z0-9-]{1,30})?\\.modal\\.run$`);
// MISHKAT7B_ENDPOINT (8 Dec 2026, Modal move): only our mishkat-allam web address, allowed by name. Its key is derived on the server from
// MAINTENANCE_CI_TOKEN ("mishkat7b/v1"); nothing secret here.
const MISHKAT7B_ENDPOINT_VALUE = new RegExp(`^https://${MODAL_WS}--mishkat-allam-mishkat-web(\\.[a-z0-9-]{1,30})?\\.modal\\.run$`);
// MISHKAT_EMBED_ENDPOINT (anti-cheating track B, step 6): only our anticheat-embed web address (deploy/modal/anticheat-embed, the
// embedding service for semantic_similarity), allowed by name. Its key is derived on the server from MAINTENANCE_CI_TOKEN
// ("anticheat-embed/v1"); nothing secret here.
const MISHKAT_EMBED_ENDPOINT_VALUE = new RegExp(`^https://${MODAL_WS}--anticheat-embed-web(\\.[a-z0-9-]{1,30})?\\.modal\\.run$`);
const USD_PER_HOUR_VALUE = /^(0\.\d{1,4}|[1-9]\d?(\.\d{1,4})?)$/;
// Tutor provider switch (owner, 21 Nov 2026): exact values only. The endpoint is the one approved Modal address (not a secret; the key
// TUTOR_LLM_API_KEY is Sensitive and set by hand, never here). TUTOR_LLM_ENDPOINT is allowed despite 'URL'-like content, by name only.
const TUTOR_LLM_VALUES = {
  TUTOR_LLM_PROVIDER: /^(anthropic|deepseek|own)$/,
  TUTOR_LLM_MODEL: /^[A-Za-z0-9._\/-]{1,120}$/,
  TUTOR_LLM_ENDPOINT: new RegExp(`^https://${MODAL_WS}--[a-z0-9-]+\\.[a-z0-9-]+\\.modal\\.(direct|run)/v1$`),
  TUTOR_LLM_PRICE_IN: /^\d{1,3}(\.\d{1,4})?$/,
  TUTOR_LLM_PRICE_OUT: /^\d{1,3}(\.\d{1,4})?$/,
  TUTOR_LLM_GRADE_REASONING: /^(none|low|high)$/,
  TUTOR_LLM_WARM_MIN: /^([1-9]|[12]\d|30)$/,
  // Main model + fallback (owner, 5 Dec 2026): a second approved Modal address; its key TUTOR_LLM_FALLBACK_API_KEY is Sensitive, set by hand.
  TUTOR_LLM_FALLBACK_MODEL: /^[A-Za-z0-9._\/-]{1,120}$/,
  TUTOR_LLM_FALLBACK_ENDPOINT: new RegExp(`^https://${MODAL_WS}--[a-z0-9-]+\\.[a-z0-9-]+\\.modal\\.(direct|run)/v1$`),
  TUTOR_LLM_PRIMARY_WAIT_MS: /^\d{3,5}$/,
  TUTOR_LLM_PRIMARY_RETRY_S: /^\d{1,4}$/,
};
// Knowledge tracing switch (docs/specs/knowledge-tracing-phase1-plan.md §2): exact values only. KT_ENGINE is off | shadow | on;
// KT_ENGINE_ON_SCHOOLS lists the school ids that are 'on' while the others follow KT_ENGINE; KT_METHODS lists learning methods.
const KT_VALUES = {
  KT_ENGINE: /^(off|shadow|on)$/,
  KT_ENGINE_ON_SCHOOLS: /^[A-Za-z0-9_-]{1,64}(,[A-Za-z0-9_-]{1,64}){0,19}$/,
  // Learning methods switched on where KT is 'on' (backend/src/services/kt/config.ts KT_METHOD_NAMES): these names only.
  KT_METHODS: /^(retrievalFirst|reviewFloor|ktReviewSource|fadeByMastery|interleaveReview)(,(retrievalFirst|reviewFloor|ktReviewSource|fadeByMastery|interleaveReview)){0,4}$/,
};
// MOCK: test-only stand-ins (e.g. LMS_E2E_MOCK_AI, Saudi pack PR 15) can never be set on lms-test.
const FORBIDDEN_IN_NAME = /(KEY|KEK|SECRET|TOKEN|PASSWORD|URI|URL|DSN|CREDENTIAL|PRIVATE|MOCK)/;
const FLAG_VALUE = /^[A-Za-z0-9_,.:-]{0,200}$/;
// ENARA_ENGINE_V2 is a comma list of switch names only (no other characters); it may be longer than other flags.
const ENGINE_FLAG_VALUE = /^[A-Za-z0-9]+(,[A-Za-z0-9]+){0,119}$/; // up to 120 names; the whole value is also capped at 1500 characters (18 Dec 2026: the list reached 81 names)
// Saudi pack (docs/saudi/SAUDI_PACK.md): LMS_SA_<FEATURE>_SCHOOLS lists the school ids the feature is on for (per school, like
// KT_ENGINE_ON_SCHOOLS); exactly a list of school ids, nothing else.
const SA_SCHOOLS_FLAG = /^LMS_SA_[A-Z]{2,20}_SCHOOLS$/;
// Exam integrity (docs/lms/ANTI_CHEAT.md): LMS_EXAM_INTEGRITY_SCHOOLS lists the school ids it is on for; exactly a list of school ids.
const SCHOOL_LIST_FLAGS = ['LMS_EXAM_INTEGRITY_SCHOOLS'];
// AI_UNPAUSED_SCHOOLS (Saudi pack PR 9): school ids for which AI runs while the site is paused, each with an optional daily cap in USD
// (`SA-RIYADH-DEMO:5`, at most 999.99); backend/src/services/aiBudget.ts unpausedSchool. Nothing else.
const UNPAUSED_VALUE = /^[A-Za-z0-9_-]{1,64}(:\d{1,3}(\.\d{1,2})?)?(,[A-Za-z0-9_-]{1,64}(:\d{1,3}(\.\d{1,2})?)?){0,19}$/;
const flagValueOk = (key, value) => (key === 'AVATAR_GATEWAY_USD_PER_HOUR' || key === 'ENARA_VOICE_USD_PER_HOUR' ? USD_PER_HOUR_VALUE.test(value) && Number(value) > 0 : key === 'ENARA_LISTEN_URL' ? ENARA_LISTEN_URL_VALUE.test(value) : key === 'MISHKAT7B_ENDPOINT' ? MISHKAT7B_ENDPOINT_VALUE.test(value) : key === 'MISHKAT_EMBED_ENDPOINT' ? MISHKAT_EMBED_ENDPOINT_VALUE.test(value) : key === 'ENARA_VOICE_URL' ? ENARA_VOICE_URL_VALUE.test(value) : key === 'AVATAR_FACTORY_URL' ? AVATAR_FACTORY_URL_VALUE.test(value) : key === 'AVATAR_GATEWAY_URL' ? AVATAR_GATEWAY_URL_VALUE.test(value) : key === 'MONGO_MAX_POOL_SIZE' ? POOL_SIZE_VALUE.test(value) : key === 'AI_UNPAUSED_SCHOOLS' ? UNPAUSED_VALUE.test(value) : key === 'ENARA_ENGINE_V2' ? value.length <= 1500 && ENGINE_FLAG_VALUE.test(value) : key in TUTOR_LLM_VALUES ? TUTOR_LLM_VALUES[key].test(value) : key in KT_VALUES ? KT_VALUES[key].test(value) : SA_SCHOOLS_FLAG.test(key) || SCHOOL_LIST_FLAGS.includes(key) ? KT_VALUES.KT_ENGINE_ON_SCHOOLS.test(value) : FLAG_VALUE.test(value));

/**
 * Reads deploy/lms-test.flags.json: every feature's flags, merged. Refuses a
 * manifest for another project, a name that is not a feature switch (anything
 * that looks like a secret or an address), a value that is not a plain word
 * list, or two features asking for different values of one flag.
 */
export function manifestFlags(manifest) {
  if (manifest?.project?.id !== PROJECT_ID || manifest?.project?.name !== PROJECT_NAME) throw new GuardError('flags manifest is not for enara-lms-test');
  if (manifest.project.target !== 'production') throw new GuardError('flags manifest target must be production');
  const out = {};
  const from = {};
  for (const feature of manifest.features ?? []) {
    if (!feature?.name || typeof feature.flags !== 'object') throw new Error('each feature needs a name and flags');
    for (const [key, value] of Object.entries(feature.flags)) {
      if (!(FLAG_NAME.test(key) || EXTRA_FLAG_NAMES.includes(key) || key in KT_VALUES) || (FORBIDDEN_IN_NAME.test(key) && !(key in TUTOR_LLM_VALUES) && key !== 'AVATAR_FACTORY_URL' && key !== 'AVATAR_GATEWAY_URL' && key !== 'ENARA_VOICE_URL' && key !== 'ENARA_LISTEN_URL')) throw new GuardError(`${key} is not a feature switch the pipeline may set`);
      if (typeof value !== 'string' || !flagValueOk(key, value)) throw new GuardError(`${key}: the value must be a short plain string`);
      if (key in out && out[key] !== value) throw new Error(`${key}: "${from[key]}" wants ${out[key]}, "${feature.name}" wants ${value}`);
      out[key] = value;
      from[key] = feature.name;
    }
  }
  return out;
}

// ----------------------------------------------------------- KSA server

/**
 * Reads the server's /__enara/deploy.json against the commit this run waits for.
 * `covers(commit)` says whether a deployed/attempted commit contains `want` (the same commit or a newer
 * lms-test-live head). Returns {state: 'deployed'|'failed'|'waiting', detail}.
 */
export function serverDeployState(marker, want, covers) {
  if (!marker || typeof marker !== 'object') return { state: 'waiting', detail: 'no deploy marker yet' };
  if (marker.project !== PROJECT_NAME || marker.branch !== LIVE_BRANCH) {
    throw new GuardError(`the server marker is for ${marker.project ?? '?'}@${marker.branch ?? '?'}, not ${PROJECT_NAME}@${LIVE_BRANCH}`);
  }
  const sha = (v) => (typeof v === 'string' && /^[0-9a-f]{40}$/.test(v) ? v : '');
  const live = sha(marker.commit);
  if (live && (live === want || covers(live))) return { state: 'deployed', detail: live };
  const at = sha(marker.attempt?.commit);
  if (at && (at === want || covers(at))) {
    const r = marker.attempt.result;
    if (r === 'failed' || r === 'rolled_back') return { state: 'failed', detail: `${at.slice(0, 7)} ${r === 'rolled_back' ? 'rolled back' : 'failed'} on the server (details: /var/log/enara-deploy.log)` };
    return { state: 'waiting', detail: `server is deploying ${at.slice(0, 7)}` };
  }
  return { state: 'waiting', detail: live ? `server still serves ${live.slice(0, 7)}` : 'nothing deployed yet' };
}

// ---------------------------------------------------------------- results

/** The first failed step of a health-check run, as "step (code)". */
export function healthFailure(run) {
  if (!run || typeof run !== 'object') return 'health check gave no answer';
  if (run.ok === true) return null;
  const bad = (run.steps ?? []).find((s) => !s.ok);
  return bad ? `health check failed at ${bad.name}${bad.code ? ` (${bad.code})` : ''}` : 'health check failed';
}

/** Keeps a reason printable: one line, no tokens or URLs with credentials, bounded. */
export function cleanReason(text) {
  return String(text ?? '')
    .replace(/Bearer\s+\S+/gi, 'Bearer ***')
    .replace(/[A-Za-z0-9_-]{32,}/g, '***')
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 200)
    .trim();
}

/**
 * The one-line result. outcome: passed | rolled_back | rollback_failed |
 * not_deployed. Titles are untrusted (PR text): newlines removed, length bounded.
 */
export function resultLine({ title, outcome, reason }) {
  const t = String(title ?? 'PR').replace(/[\r\n]+/g, ' ').slice(0, 200).trim() || 'PR';
  const why = cleanReason(reason);
  switch (outcome) {
    case 'passed':
      return `${t}: deployed to lms-test — passed`;
    case 'rolled_back':
      return `${t}: deployed to lms-test — rolled back (${why || 'health check failed'})`;
    case 'rollback_failed':
      return `${t}: deployed to lms-test — FAILED and the automatic rollback failed too (${why || 'unknown'}); lms-test may be broken, roll back by hand`;
    default:
      return `${t}: not deployed to lms-test (${why || 'stopped before the deploy'})`;
  }
}

export const COMMENT_FOOTER = '\n\n---\n_Generated by [Claude Code](https://claude.ai/code)_';

export function commentBody({ line, details = [] }) {
  const extra = details.filter(Boolean).map((d) => `- ${d}`).join('\n');
  return `${line}${extra ? `\n\n${extra}` : ''}${COMMENT_FOOTER}`;
}
