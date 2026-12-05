// Continuous delivery to lms-test.enara.app: the pure rules (no network here),
// shared by cli.mjs and its tests. docs/lms/CONTINUOUS_DELIVERY.md.
//
// HARD RULE: test.enara.app (real data) is frozen. Nothing in this pipeline may
// deploy to it, read it or change it. Every target below is a constant; the
// guard refuses to go on unless the Vercel project is exactly enara-lms-test
// and its domains are exactly what we expect.

export const PROJECT_ID = 'prj_tuRpwEJLz1dEQOj6RSEk2xUpqtIn';
// The new Vercel team since the 24 Nov 2026 move (Vercel project transfer: same project id, domains, variables and deployments).
export const TEAM_ID = 'team_fHEDYVPWJ218PaXEBwnBMFvk';
/** The old team, blocked by Vercel; never deployed to again. */
export const OLD_TEAM_ID = 'team_xbSucLT1roYt4njeB4tRPfKQ';
export const PROJECT_NAME = 'enara-lms-test';
export const SITE_HOST = 'lms-test.enara.app';
export const SITE = `https://${SITE_HOST}`;
export const LIVE_BRANCH = 'lms-test-live';
export const VERCEL_CLI_VERSION = '65.9.0';
/** Hosts the pipeline must never touch. Compared exactly (lms-test.enara.app ends with "test.enara.app"). */
export const FROZEN_HOSTS = ['test.enara.app', 'www.test.enara.app'];
/** Extra domains the project may carry (owner, 30 Nov 2026: saudi.enara.app serves the same lms-test deployment; Saudi work
 *  is separated per school). Allowed, not required: the guard passes before and after it is added. Site calls stay lms-test only. */
export const EXTRA_HOSTS = ['saudi.enara.app'];

export class GuardError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GuardError';
  }
}

const hostOf = (value) => {
  try {
    return new URL(/^https?:\/\//.test(value) ? value : `https://${value}`).host.toLowerCase();
  } catch {
    return '';
  }
};

/** Throws unless the URL is on lms-test.enara.app (https). Every site call goes through this. */
export function assertSiteUrl(url) {
  const u = new URL(url);
  const host = u.host.toLowerCase();
  if (FROZEN_HOSTS.includes(host)) throw new GuardError(`refusing ${host}: test.enara.app is frozen`);
  if (u.protocol !== 'https:' || host !== SITE_HOST) throw new GuardError(`refusing ${host}: the pipeline only talks to ${SITE_HOST}`);
  return u.toString();
}

/**
 * The project guard. `project` is GET /v9/projects/:id, `domains` the names from
 * GET /v9/projects/:id/domains. Returns the list of problems (empty = go).
 */
export function projectProblems(project, domains) {
  const problems = [];
  if (!project || project.id !== PROJECT_ID) problems.push(`project id is not ${PROJECT_ID}`);
  if (!project || project.name !== PROJECT_NAME) problems.push(`project name is "${project?.name ?? 'unknown'}", expected ${PROJECT_NAME}`);
  if (project?.accountId && project.accountId !== TEAM_ID) problems.push('project belongs to another team');
  const names = (domains ?? []).map((d) => String(typeof d === 'string' ? d : d?.name).toLowerCase());
  for (const frozen of FROZEN_HOSTS) if (names.includes(frozen)) problems.push(`project has the frozen domain ${frozen}`);
  if (!names.includes(SITE_HOST)) problems.push(`project does not have the domain ${SITE_HOST}`);
  const unexpected = names.filter((n) => n !== SITE_HOST && !EXTRA_HOSTS.includes(n) && !FROZEN_HOSTS.includes(n) && !n.endsWith('.vercel.app'));
  if (unexpected.length) problems.push(`project has unexpected domains: ${unexpected.join(', ')}`);
  return problems;
}

/** A deployment we may act on: this project, production. */
export function deploymentProblems(dep) {
  const problems = [];
  if (!dep) return ['deployment not found'];
  if (dep.projectId !== PROJECT_ID) problems.push('deployment belongs to another project');
  if (dep.target !== 'production') problems.push(`deployment target is ${dep.target ?? 'preview'}, expected production`);
  const aliases = [...(dep.alias ?? []), dep.url].filter(Boolean).map(hostOf);
  for (const frozen of FROZEN_HOSTS) if (aliases.includes(frozen)) problems.push(`deployment is aliased to the frozen ${frozen}`);
  return problems;
}

// ------------------------------------------------------------------ flags

// PARENT_ added for Parents P1-P5 (docs/parents/P1_NOTES.md); the secret-looking names below are still refused.
// SCHOOL_APP_ added for the parents school app (docs/lms/PARENTS_SCHOOL_APP_PLAN.md).
const FLAG_NAME = /^(LMS|ENROLLMENT|GRADE_LEDGER|MAINTENANCE_ENDPOINTS|MOODLE_TEST_WS|PARENT|SCHOOL_APP)_[A-Z0-9_]{1,60}$/;
// Tutor engine (owner-approved): exactly this one name, not an ENARA_ prefix. Its value is a
// comma list of engine switches (backend/src/services/engineV2.ts); FLAG_VALUE still applies.
const EXTRA_FLAG_NAMES = ['ENARA_ENGINE_V2', 'TUTOR_LLM_PROVIDER', 'TUTOR_LLM_MODEL', 'TUTOR_LLM_ENDPOINT', 'TUTOR_LLM_PRICE_IN', 'TUTOR_LLM_PRICE_OUT', 'TUTOR_LLM_GRADE_REASONING', 'TUTOR_LLM_FALLBACK_MODEL', 'TUTOR_LLM_FALLBACK_ENDPOINT', 'TUTOR_LLM_PRIMARY_WAIT_MS', 'TUTOR_LLM_PRIMARY_RETRY_S', 'TUTOR_LLM_WARM_MIN', 'AI_UNPAUSED_SCHOOLS', 'MONGO_MAX_POOL_SIZE'];
// MONGO_MAX_POOL_SIZE (Saudi pack PR 18, owner-approved): database connections per instance, a whole number 1..100 only
// (backend/src/config/env.ts reads it with the same bounds). The connection string itself is a secret and never set here.
const POOL_SIZE_VALUE = /^(100|[1-9][0-9]?)$/;
// Tutor provider switch (owner, 21 Nov 2026): exact values only. The endpoint is the one approved Modal address (not a secret; the key
// TUTOR_LLM_API_KEY is Sensitive and set by hand, never here). TUTOR_LLM_ENDPOINT is allowed despite 'URL'-like content, by name only.
const TUTOR_LLM_VALUES = {
  TUTOR_LLM_PROVIDER: /^(anthropic|deepseek|own)$/,
  TUTOR_LLM_MODEL: /^[A-Za-z0-9._\/-]{1,120}$/,
  TUTOR_LLM_ENDPOINT: /^https:\/\/enaraai--[a-z0-9-]+\.[a-z0-9-]+\.modal\.(direct|run)\/v1$/,
  TUTOR_LLM_PRICE_IN: /^\d{1,3}(\.\d{1,4})?$/,
  TUTOR_LLM_PRICE_OUT: /^\d{1,3}(\.\d{1,4})?$/,
  TUTOR_LLM_GRADE_REASONING: /^(none|low|high)$/,
  TUTOR_LLM_WARM_MIN: /^([1-9]|[12]\d|30)$/,
  // Main model + fallback (owner, 5 Dec 2026): a second approved Modal address; its key TUTOR_LLM_FALLBACK_API_KEY is Sensitive, set by hand.
  TUTOR_LLM_FALLBACK_MODEL: /^[A-Za-z0-9._\/-]{1,120}$/,
  TUTOR_LLM_FALLBACK_ENDPOINT: /^https:\/\/enaraai--[a-z0-9-]+\.[a-z0-9-]+\.modal\.(direct|run)\/v1$/,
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
const ENGINE_FLAG_VALUE = /^[A-Za-z0-9]+(,[A-Za-z0-9]+){0,79}$/; // up to 80 names; the whole value is also capped at 1000 characters
// Saudi pack (docs/saudi/SAUDI_PACK.md): LMS_SA_<FEATURE>_SCHOOLS lists the school ids the feature is on for (per school, like
// KT_ENGINE_ON_SCHOOLS); exactly a list of school ids, nothing else.
const SA_SCHOOLS_FLAG = /^LMS_SA_[A-Z]{2,20}_SCHOOLS$/;
// AI_UNPAUSED_SCHOOLS (Saudi pack PR 9): school ids for which AI runs while the site is paused, each with an optional daily cap in USD
// (`SA-RIYADH-DEMO:5`, at most 999.99); backend/src/services/aiBudget.ts unpausedSchool. Nothing else.
const UNPAUSED_VALUE = /^[A-Za-z0-9_-]{1,64}(:\d{1,3}(\.\d{1,2})?)?(,[A-Za-z0-9_-]{1,64}(:\d{1,3}(\.\d{1,2})?)?){0,19}$/;
const flagValueOk = (key, value) => (key === 'MONGO_MAX_POOL_SIZE' ? POOL_SIZE_VALUE.test(value) : key === 'AI_UNPAUSED_SCHOOLS' ? UNPAUSED_VALUE.test(value) : key === 'ENARA_ENGINE_V2' ? value.length <= 1000 && ENGINE_FLAG_VALUE.test(value) : key in TUTOR_LLM_VALUES ? TUTOR_LLM_VALUES[key].test(value) : key in KT_VALUES ? KT_VALUES[key].test(value) : SA_SCHOOLS_FLAG.test(key) ? KT_VALUES.KT_ENGINE_ON_SCHOOLS.test(value) : FLAG_VALUE.test(value));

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
      if (!(FLAG_NAME.test(key) || EXTRA_FLAG_NAMES.includes(key) || key in KT_VALUES) || (FORBIDDEN_IN_NAME.test(key) && !(key in TUTOR_LLM_VALUES))) throw new GuardError(`${key} is not a feature switch the pipeline may set`);
      if (typeof value !== 'string' || !flagValueOk(key, value)) throw new GuardError(`${key}: the value must be a short plain string`);
      if (key in out && out[key] !== value) throw new Error(`${key}: "${from[key]}" wants ${out[key]}, "${feature.name}" wants ${value}`);
      out[key] = value;
      from[key] = feature.name;
    }
  }
  return out;
}

const targets = (e) => (Array.isArray(e.target) ? e.target : [e.target]).filter(Boolean);
const LOCKED_TYPES = ['sensitive', 'secret'];

/**
 * What to do for each manifest flag, given the project's env list
 * (GET /v9/projects/:id/env; `value` already readable for plain/encrypted).
 * Only the Production target. Never removes, never touches Sensitive vars.
 * Returns [{key, action: create|update|unchanged|skip_sensitive|skip_unreadable, envId?, value}].
 */
export function planFlags(flags, envs) {
  const plan = [];
  for (const [key, value] of Object.entries(flags)) {
    const prod = (envs ?? []).filter((e) => e.key === key && targets(e).includes('production') && !e.gitBranch);
    if (prod.some((e) => LOCKED_TYPES.includes(e.type))) {
      plan.push({ key, value, action: 'skip_sensitive' });
      continue;
    }
    if (!prod.length) {
      plan.push({ key, value, action: 'create' });
      continue;
    }
    const e = prod[0];
    if (typeof e.value !== 'string') plan.push({ key, value, action: 'skip_unreadable', envId: e.id });
    else if (e.value === value) plan.push({ key, value, action: 'unchanged', envId: e.id });
    else plan.push({ key, value, action: 'update', envId: e.id, sharedWith: targets(e).filter((t) => t !== 'production') });
  }
  return plan;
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
