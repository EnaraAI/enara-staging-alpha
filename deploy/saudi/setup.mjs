// saudi.enara.app as a second domain of enara-lms-test (parent decision, 30 Nov 2026; owner-approved).
// The separate project enara-saudi (created earlier today, never deployed) can't run without its
// Sensitive vars, so this one-off run:
//   a. removes the domain saudi.enara.app from enara-saudi;
//   b. deletes enara-saudi: that exact id, only if its name is "enara-saudi" and it has no deployments;
//   c. adds saudi.enara.app to enara-lms-test and prints the DNS / verification records Vercel wants.
// Idempotent: a step already done is skipped.
//
// HARD RULE: test.enara.app (real data) is frozen. Only the two project ids below are called.
// No env var is read or printed. Node 22, no dependencies. VERCEL_TOKEN from the environment.

import { appendFileSync } from 'node:fs';

const API = 'https://api.vercel.com';
const TEAM_ID = 'team_fHEDYVPWJ218PaXEBwnBMFvk';
const LMS_PROJECT_ID = 'prj_tuRpwEJLz1dEQOj6RSEk2xUpqtIn';
const LMS_PROJECT_NAME = 'enara-lms-test';
const LMS_HOST = 'lms-test.enara.app';
const OLD_PROJECT_ID = 'prj_HuDwDLrY3fk0dwCRUqFynmtJujgk';
const OLD_PROJECT_NAME = 'enara-saudi';
const DOMAIN = 'saudi.enara.app';
const FROZEN = ['test.enara.app', 'www.test.enara.app'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = [];
const say = (line) => { log.push(line); console.log(line); };
function fail(msg) {
  console.error(`::error::${msg}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${log.join('\n')}\n\n**Stopped:** ${msg}\n`);
  process.exit(1);
}

if (FROZEN.includes(DOMAIN)) fail('refusing: test.enara.app is frozen');
if (LMS_PROJECT_ID !== 'prj_tuRpwEJLz1dEQOj6RSEk2xUpqtIn') fail('target project is not enara-lms-test');
if (OLD_PROJECT_ID === LMS_PROJECT_ID) fail('the project to delete must not be enara-lms-test');

const TOKEN = process.env.VERCEL_TOKEN;
if (!TOKEN) fail('VERCEL_TOKEN is not set');

const ALLOWED = [`/v9/projects/${LMS_PROJECT_ID}`, `/v10/projects/${LMS_PROJECT_ID}`, `/v9/projects/${OLD_PROJECT_ID}`, `/v6/deployments?projectId=${OLD_PROJECT_ID}&`, `/v6/domains/${DOMAIN}/config`];

async function vercel(path, { method = 'GET', body, ok = [200, 201, 202, 204] } = {}) {
  if (!ALLOWED.some((p) => path.startsWith(p))) fail(`refusing a Vercel call outside the two projects: ${path.split('?')[0]}`);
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
      const code = json?.error?.code ? ` ${json.error.code}` : '';
      const message = json?.error?.message ? `: ${String(json.error.message).replace(/[\r\n]+/g, ' ').slice(0, 200)}` : '';
      throw Object.assign(new Error(`Vercel ${method} ${path.split('?')[0]}: HTTP ${res.status}${code}${message}`), { status: res.status, json });
    }
    return json;
  }
}
const maybe = async (path) => {
  try { return await vercel(path); } catch (e) { if (e.status === 404) return null; throw e; }
};
const domainNames = async (id) => ((await vercel(`/v9/projects/${id}/domains?limit=100`)).domains ?? []).map((d) => String(d.name).toLowerCase());

say('## saudi.enara.app -> enara-lms-test');

// ---------------------------------------------------- a + b: enara-saudi
const old = await maybe(`/v9/projects/${OLD_PROJECT_ID}`);
if (!old) {
  say(`- enara-saudi (${OLD_PROJECT_ID}): already deleted`);
} else {
  if (old.id !== OLD_PROJECT_ID || old.name !== OLD_PROJECT_NAME) fail(`project ${OLD_PROJECT_ID} is "${old.name}", not ${OLD_PROJECT_NAME}: not deleting`);
  if (old.accountId && old.accountId !== TEAM_ID) fail('enara-saudi belongs to another team');
  const deps = (await vercel(`/v6/deployments?projectId=${OLD_PROJECT_ID}&limit=20`)).deployments ?? [];
  if (deps.length) fail(`enara-saudi has ${deps.length} deployment(s) (${deps.map((d) => d.target ?? 'preview').join(', ')}): not deleting, check by hand`);
  const names = await domainNames(OLD_PROJECT_ID);
  for (const f of FROZEN) if (names.includes(f)) fail(`enara-saudi has the frozen domain ${f}: not touching it`);
  if (names.includes(DOMAIN)) {
    await vercel(`/v9/projects/${OLD_PROJECT_ID}/domains/${DOMAIN}`, { method: 'DELETE' });
    say(`- removed ${DOMAIN} from enara-saudi`);
  } else say(`- ${DOMAIN} was not on enara-saudi`);
  await vercel(`/v9/projects/${OLD_PROJECT_ID}`, { method: 'DELETE' });
  if (await maybe(`/v9/projects/${OLD_PROJECT_ID}`)) fail('enara-saudi still exists after the delete');
  say(`- deleted enara-saudi (${OLD_PROJECT_ID}); it had no deployments`);
}

// ------------------------------------------------------ c: enara-lms-test
const lms = await vercel(`/v9/projects/${LMS_PROJECT_ID}`);
if (lms.id !== LMS_PROJECT_ID || lms.name !== LMS_PROJECT_NAME) fail('enara-lms-test guard: wrong project');
if (lms.accountId && lms.accountId !== TEAM_ID) fail('enara-lms-test belongs to another team');
const checkDomains = (names) => {
  for (const f of FROZEN) if (names.includes(f)) fail(`enara-lms-test has the frozen domain ${f}`);
  if (!names.includes(LMS_HOST)) fail(`enara-lms-test does not have ${LMS_HOST}`);
  const unexpected = names.filter((n) => n !== LMS_HOST && n !== DOMAIN && !n.endsWith('.vercel.app'));
  if (unexpected.length) fail(`enara-lms-test has unexpected domains: ${unexpected.join(', ')}`);
};
checkDomains(await domainNames(LMS_PROJECT_ID));

let domain = await maybe(`/v9/projects/${LMS_PROJECT_ID}/domains/${DOMAIN}`);
if (!domain) {
  domain = await vercel(`/v10/projects/${LMS_PROJECT_ID}/domains`, { method: 'POST', body: { name: DOMAIN } });
  say(`- added ${DOMAIN} to enara-lms-test`);
} else say(`- ${DOMAIN} was already on enara-lms-test`);
if (String(domain.name).toLowerCase() !== DOMAIN || (domain.projectId && domain.projectId !== LMS_PROJECT_ID)) fail('unexpected domain answer');
if (domain.redirect || domain.gitBranch) say(`- note: domain has redirect=${domain.redirect ?? ''} gitBranch=${domain.gitBranch ?? ''}`);
checkDomains(await domainNames(LMS_PROJECT_ID));

say('');
say(`### Domain ${DOMAIN} on enara-lms-test`);
say(`verified: ${domain.verified}`);
const ver = domain.verification ?? [];
say(`verification records: ${ver.length ? '' : 'none requested'}`);
for (const v of ver) say(`- ${v.type} \`${v.domain}\` = \`${v.value}\`${v.reason ? ` (${v.reason})` : ''}`);
try {
  const cfg = await vercel(`/v6/domains/${DOMAIN}/config`);
  say(`misconfigured: ${cfg.misconfigured}; configuredBy: ${cfg.configuredBy ?? null}`);
  say(`recommended CNAME: ${JSON.stringify(cfg.recommendedCNAME ?? null)}`);
  say(`recommended A: ${JSON.stringify(cfg.recommendedIPv4 ?? null)}`);
  say(`current DNS: cnames=${JSON.stringify(cfg.cnames ?? null)}, A=${JSON.stringify(cfg.aValues ?? null)}`);
} catch (e) {
  say(`config lookup error: ${e.message}`);
}
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${log.join('\n')}\n`);
