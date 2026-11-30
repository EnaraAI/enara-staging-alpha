// One-off setup of the saudi.enara.app test environment (owner-approved): creates
// the Vercel project enara-saudi from the settings of enara-lms-test, copies its
// readable environment variables (lms-test.enara.app -> saudi.enara.app, Mongo
// database -> enara_saudi on the same test cluster) and adds the domain.
// Idempotent: anything that already exists on enara-saudi is left alone.
//
// HARD RULE: test.enara.app (real data) is frozen. This script only reads
// enara-lms-test (by its constant id) and only writes enara-saudi. It never
// prints an environment variable value: names only.
//
// Node 22, no dependencies. VERCEL_TOKEN from the environment.

import { appendFileSync } from 'node:fs';

const API = 'https://api.vercel.com';
const TEAM_ID = 'team_fHEDYVPWJ218PaXEBwnBMFvk';
const SOURCE_PROJECT_ID = 'prj_tuRpwEJLz1dEQOj6RSEk2xUpqtIn'; // enara-lms-test
const SOURCE_PROJECT_NAME = 'enara-lms-test';
const TARGET_PROJECT_NAME = 'enara-saudi';
const TARGET_DOMAIN = 'saudi.enara.app';
const SOURCE_HOST = 'lms-test.enara.app';
const TARGET_DB = 'enara_saudi';
const FROZEN = ['test.enara.app', 'www.test.enara.app'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fail(msg) {
  console.error(`::error::${msg}`);
  process.exit(1);
}

// ------------------------------------------------------------------ guards
for (const name of [TARGET_PROJECT_NAME, TARGET_DOMAIN]) {
  if (FROZEN.includes(name.toLowerCase())) fail(`refusing ${name}: test.enara.app is frozen`);
}
if (SOURCE_PROJECT_ID !== 'prj_tuRpwEJLz1dEQOj6RSEk2xUpqtIn') fail('source project is not enara-lms-test');
if (TARGET_PROJECT_NAME === SOURCE_PROJECT_NAME) fail('target project must not be the source project');

const TOKEN = process.env.VERCEL_TOKEN;
if (!TOKEN) fail('VERCEL_TOKEN is not set');

// ------------------------------------------------------------- Vercel API
async function vercel(path, { method = 'GET', body, ok = [200, 201, 202] } = {}) {
  const url = `${API}${path}${path.includes('?') ? '&' : '?'}teamId=${TEAM_ID}`;
  for (let attempt = 1; ; attempt++) {
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: { Authorization: `Bearer ${TOKEN}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      if (attempt < 4) { await sleep(2000 * attempt); continue; }
      throw new Error(`Vercel ${method} ${path.split('?')[0]}: network error`);
    }
    if ((res.status >= 500 || res.status === 429) && attempt < 4) { await sleep(3000 * attempt); continue; }
    const json = await res.json().catch(() => ({}));
    if (!ok.includes(res.status)) {
      // Error code and message only (Vercel messages do not carry values); never the request body.
      const code = json?.error?.code ? ` ${json.error.code}` : '';
      const message = json?.error?.message ? `: ${String(json.error.message).replace(/[\r\n]+/g, ' ').slice(0, 200)}` : '';
      throw Object.assign(new Error(`Vercel ${method} ${path.split('?')[0]}: HTTP ${res.status}${code}${message}`), { status: res.status });
    }
    return { status: res.status, json };
  }
}

const targetsOf = (e) => (Array.isArray(e.target) ? e.target : [e.target]).filter(Boolean);

/** mongodb[+srv]://creds@hosts[/db][?query] -> same with /enara_saudi, query kept. */
export function rewriteMongo(value) {
  const m = /^(mongodb(?:\+srv)?:\/\/)([^/?#]*)(\/[^?#]*)?(\?[^#]*)?(#.*)?$/.exec(value.trim());
  if (!m) return null;
  return `${m[1]}${m[2]}/${TARGET_DB}${m[4] ?? ''}${m[5] ?? ''}`;
}

function transform(key, value) {
  let out = value.split(SOURCE_HOST).join(TARGET_DOMAIN);
  const isMongo = /^\s*mongodb(\+srv)?:\/\//.test(out);
  if (key === 'MONGODB_URI' || isMongo) {
    const r = rewriteMongo(out);
    if (!r) throw new Error(`${key}: not a mongodb URI that can be rewritten`);
    out = r;
  }
  for (const f of FROZEN) {
    // a frozen host as a whole host name (not as the tail of lms-test.enara.app)
    if (new RegExp(`(^|[^A-Za-z0-9.-])${f.replace(/\./g, '\\.')}`, 'i').test(out)) throw Object.assign(new Error(`${key}: value references the frozen ${f}`), { frozen: true });
  }
  return { value: out, changed: out !== value };
}

// ------------------------------------------------------------------- main
const summary = { projectId: '', projectCreated: false, settingsPatched: [], copied: [], rewritten: [], alreadyPresent: [], sensitive: [], frozenRef: [], skipped: [], domain: {} };

// a. source project
const { json: source } = await vercel(`/v9/projects/${SOURCE_PROJECT_ID}`);
if (source.id !== SOURCE_PROJECT_ID || source.name !== SOURCE_PROJECT_NAME) fail('source project is not enara-lms-test');

// b. target project
const SETTINGS = ['framework', 'buildCommand', 'installCommand', 'outputDirectory', 'rootDirectory', 'nodeVersion'];
let target;
try {
  target = (await vercel(`/v9/projects/${TARGET_PROJECT_NAME}`)).json;
} catch (e) {
  if (e.status !== 404) throw e;
}
if (!target) {
  const body = { name: TARGET_PROJECT_NAME };
  for (const k of SETTINGS) if (k !== 'nodeVersion' && source[k] !== undefined) body[k] = source[k];
  target = (await vercel('/v11/projects', { method: 'POST', body })).json;
  summary.projectCreated = true;
}
if (target.id === SOURCE_PROJECT_ID || target.name !== TARGET_PROJECT_NAME) fail('target project resolved to the wrong project');
summary.projectId = target.id;
console.log(`::notice::enara-saudi project id ${target.id} (${summary.projectCreated ? 'created' : 'already existed'})`);

// Settings: only fill in what differs right after creation; on re-runs leave a changed setting alone only if it already matches.
const patch = {};
for (const k of SETTINGS) {
  if (source[k] !== undefined && source[k] !== target[k]) patch[k] = source[k];
}
if (Object.keys(patch).length && (summary.projectCreated || Object.keys(patch).every((k) => target[k] == null))) {
  target = (await vercel(`/v9/projects/${target.id}`, { method: 'PATCH', body: patch })).json;
  summary.settingsPatched = Object.keys(patch);
} else if (Object.keys(patch).length) {
  summary.settingsPatched = Object.keys(patch).map((k) => `${k} (differs, left alone)`);
}

// Guard the target's domains.
const { json: tdoms } = await vercel(`/v9/projects/${target.id}/domains?limit=100`);
for (const d of tdoms.domains ?? []) if (FROZEN.includes(String(d.name).toLowerCase())) fail(`enara-saudi has the frozen domain ${d.name}`);

// c. env vars
const { json: srcEnvJson } = await vercel(`/v10/projects/${SOURCE_PROJECT_ID}/env?decrypt=true`);
const srcEnvs = srcEnvJson.envs ?? [];
const { json: dstEnvJson } = await vercel(`/v10/projects/${target.id}/env`);
const dstEnvs = dstEnvJson.envs ?? [];

for (const e of srcEnvs) {
  const key = e.key;
  if (e.type === 'sensitive' || e.type === 'secret') { summary.sensitive.push(key); continue; }
  if (e.gitBranch || (e.customEnvironmentIds ?? []).length) { summary.skipped.push(`${key} (branch/custom-environment specific)`); continue; }
  const wanted = targetsOf(e).filter((t) => ['production', 'preview', 'development'].includes(t));
  const taken = new Set(dstEnvs.filter((d) => d.key === key && !d.gitBranch).flatMap(targetsOf));
  const missing = wanted.filter((t) => !taken.has(t));
  if (!missing.length) { summary.alreadyPresent.push(key); continue; }

  let value = e.value;
  if (typeof value !== 'string' || (e.decrypted === false && e.type === 'encrypted')) {
    const one = (await vercel(`/v1/projects/${SOURCE_PROJECT_ID}/env/${e.id}`)).json;
    value = one.decrypted === false ? undefined : one.value;
  }
  if (typeof value !== 'string') { summary.skipped.push(`${key} (value unreadable)`); continue; }

  let t;
  try {
    t = transform(key, value);
  } catch (err) {
    if (!err.frozen) throw err;
    // Never carry a test.enara.app value into enara-saudi: name recorded, set by hand.
    summary.frozenRef.push(key);
    continue;
  }
  const type = e.type === 'plain' ? 'plain' : 'encrypted';
  await vercel(`/v10/projects/${target.id}/env`, { method: 'POST', body: { key, value: t.value, type, target: missing, ...(e.comment ? { comment: e.comment } : {}) } });
  summary.copied.push(missing.length === wanted.length ? key : `${key} (${missing.join(',')})`);
  if (t.changed) summary.rewritten.push(key);
}

// d. domain
const dom = TARGET_DOMAIN;
let domain;
try {
  domain = (await vercel(`/v9/projects/${target.id}/domains/${dom}`)).json;
} catch (e) {
  if (e.status !== 404) throw e;
}
if (!domain) {
  domain = (await vercel(`/v10/projects/${target.id}/domains`, { method: 'POST', body: { name: dom } })).json;
  summary.domain.added = true;
} else summary.domain.added = false;
if (String(domain.name).toLowerCase() !== dom) fail('unexpected domain name in the answer');
summary.domain.verified = domain.verified;
summary.domain.verification = (domain.verification ?? []).map((v) => ({ type: v.type, domain: v.domain, value: v.value, reason: v.reason }));
try {
  const cfg = (await vercel(`/v6/domains/${dom}/config`)).json;
  summary.domain.misconfigured = cfg.misconfigured;
  summary.domain.configuredBy = cfg.configuredBy ?? null;
  summary.domain.recommendedCNAME = cfg.recommendedCNAME ?? null;
  summary.domain.recommendedIPv4 = cfg.recommendedIPv4 ?? null;
  summary.domain.cnames = cfg.cnames ?? null;
  summary.domain.aValues = cfg.aValues ?? null;
} catch (e) {
  summary.domain.configError = e.message;
}

// e. summary (names only, no values)
const list = (a) => (a.length ? a.map((x) => `- ${x}`).join('\n') : '- (none)');
const md = [
  '## enara-saudi setup',
  `Project id: \`${summary.projectId}\` (${summary.projectCreated ? 'created now' : 'already existed'})`,
  `Settings copied from enara-lms-test: ${summary.settingsPatched.length ? summary.settingsPatched.join(', ') : 'at creation / unchanged'}`,
  '',
  `### Copied env vars (${summary.copied.length})`, list(summary.copied),
  '', `### Values rewritten (lms-test.enara.app -> saudi.enara.app, Mongo db -> ${TARGET_DB})`, list(summary.rewritten),
  '', '### Already on enara-saudi (left alone)', list(summary.alreadyPresent),
  '', '### Sensitive, NOT copied (set by hand)', list(summary.sensitive),
  '', '### References test.enara.app (frozen), NOT copied (set by hand)', list(summary.frozenRef),
  '', '### Skipped', list(summary.skipped),
  '', `### Domain ${dom}`,
  `added now: ${summary.domain.added}; verified: ${summary.domain.verified}; misconfigured: ${summary.domain.misconfigured ?? 'unknown'}`,
  `verification records: ${summary.domain.verification.length ? '' : 'none requested'}`,
  ...summary.domain.verification.map((v) => `- ${v.type} \`${v.domain}\` = \`${v.value}\`${v.reason ? ` (${v.reason})` : ''}`),
  `recommended CNAME: ${JSON.stringify(summary.domain.recommendedCNAME)}`,
  `recommended A: ${JSON.stringify(summary.domain.recommendedIPv4)}`,
  `current DNS: configuredBy=${summary.domain.configuredBy}, cnames=${JSON.stringify(summary.domain.cnames)}, A=${JSON.stringify(summary.domain.aValues)}`,
  summary.domain.configError ? `config lookup error: ${summary.domain.configError}` : '',
].join('\n');
console.log(md);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`);
