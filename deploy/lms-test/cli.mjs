#!/usr/bin/env node
// Continuous delivery to lms-test.enara.app: the steps the workflow runs
// (.github/workflows/lms-deploy.yml). Node 20+, no dependencies.
// docs/lms/CONTINUOUS_DELIVERY.md.
//
//   node deploy/lms-test/cli.mjs guard                 (the KSA server marker is lms-test's, never test.enara.app)
//   node deploy/lms-test/cli.mjs flags-check           (deploy/lms-test.flags.json passes the manifest rules)
//   node deploy/lms-test/cli.mjs wait-server <sha> [--timeout 1200]
//   node deploy/lms-test/cli.mjs check-site
//   node deploy/lms-test/cli.mjs maintenance migrate|setup|run
//   node deploy/lms-test/cli.mjs saudi-seed            (the Saudi school, once per seed batch; docs/saudi/SAUDI_PACK.md; also Waad and the guide accounts)
//   node deploy/lms-test/cli.mjs seed-password-sync [--dry-run]   (every seed account gets SEED_USER_PASSWORD; counts only)
//   node deploy/lms-test/cli.mjs seed-signin-check <email>...     (password sign-in with SEED_USER_PASSWORD; HTTP status only)
//   node deploy/lms-test/cli.mjs report
//
// Since 5 Dec 2026 lms-test.enara.app runs on the ENARA KSA server, which pulls
// lms-test-live itself (build, guard, blue/green switch, migrations, automatic
// rollback). This CLI only watches what the server publishes and checks the site.
// The one secret (LMSTEST_MAINTENANCE_TOKEN) comes from the environment and is
// never printed. Results go to $GITHUB_OUTPUT (key=value) and stdout.
// test.enara.app is frozen: every site call is checked to be on lms-test.enara.app.

import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GuardError, LIVE_BRANCH, PROJECT_NAME, SERVER_MARKER_PATH, SITE, assertSiteUrl, cleanReason, commentBody, healthFailure,
  manifestFlags, resultLine, serverDeployState,
} from './lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const MANIFEST = join(HERE, '..', 'lms-test.flags.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function output(key, value) {
  const line = `${key}=${String(value ?? '').replace(/[\r\n]+/g, ' ')}\n`;
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, line);
  process.stdout.write(`[out] ${line}`);
}
function summary(md) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`);
}
function fail(reason) {
  const clean = cleanReason(reason);
  output('reason', clean);
  console.error(`::error::${clean}`);
  process.exit(1);
}
function secret(name) {
  const v = process.env[name];
  if (!v) fail(`${name} is not set`);
  return v;
}

// ------------------------------------------------------------------- site

async function site(path, { method = 'GET', auth = false, body } = {}) {
  const url = assertSiteUrl(`${SITE}${path}`);
  const headers = { Accept: 'application/json', 'Cache-Control': 'no-cache' };
  if (auth) headers.Authorization = `Bearer ${secret('LMSTEST_MAINTENANCE_TOKEN')}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  try {
    const res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(70_000) });
    const json = await res.json().catch(() => null);
    return { status: res.status, json };
  } catch {
    return { status: 0, json: null };
  }
}

async function siteReady() {
  const r = await site('/ready');
  return r.json?.checks?.mongo === 'ok';
}

// ------------------------------------------------------------- KSA server

async function readMarker() {
  const r = await site(SERVER_MARKER_PATH);
  return r.status === 200 ? r.json : null;
}

/** The site is lms-test's server deploy (not another project, never test.enara.app). Passes before the first server deploy. */
async function guard() {
  const m = await readMarker();
  if (m && (m.project !== PROJECT_NAME || m.branch !== LIVE_BRANCH)) throw new GuardError(`${SITE} serves ${m.project ?? '?'}@${m.branch ?? '?'}, not ${PROJECT_NAME}@${LIVE_BRANCH}`);
  return m;
}

/** Whether `commit` contains `want` (git, in the workflow's checkout; fetches the commit when it is not there yet). */
function covers(want, commit) {
  const git = (...a) => spawnSync('git', a, { encoding: 'utf8', timeout: 60_000 }).status === 0;
  if (!git('cat-file', '-e', `${commit}^{commit}`)) git('fetch', '--quiet', '--depth=200', 'origin', commit);
  return git('merge-base', '--is-ancestor', want, commit);
}

/** Waits until the server serves `want` (or a newer lms-test-live head that contains it); fails at once if it rolled it back. */
async function waitServer(want, { timeoutS = 1200 } = {}) {
  if (!/^[0-9a-f]{40}$/.test(want ?? '')) throw new Error('wait-server <full commit sha>');
  const seen = new Map();
  const cov = (c) => (seen.has(c) ? seen.get(c) : (seen.set(c, covers(want, c)), seen.get(c)));
  const end = Date.now() + timeoutS * 1000;
  let last = '';
  while (Date.now() < end) {
    const st = serverDeployState(await readMarker(), want, cov);
    if (st.detail !== last) console.log(`server: ${st.detail}`);
    last = st.detail;
    if (st.state === 'failed') throw new Error(st.detail);
    if (st.state === 'deployed' && (await siteReady())) {
      output('deployed_sha', st.detail);
      summary(`**KSA server:** serving \`${st.detail.slice(0, 12)}\` (contains \`${want.slice(0, 12)}\`)`);
      return st.detail;
    }
    await sleep(15_000);
  }
  throw new Error(`the server did not deploy ${want.slice(0, 7)} in ${timeoutS}s (${last})`);
}

async function maintenance(what) {
  const paths = { migrate: '/api/maintenance/migrate', setup: '/api/maintenance/health-check/setup', run: '/api/maintenance/health-check/run' };
  if (!paths[what]) throw new Error('maintenance migrate|setup|run');
  let r = await site(paths[what], { method: 'POST', auth: true, body: {} });
  // A brand-new deployment is cold: its first grade send to the mock LMS (on the same site) can time out (deploy rollbacks
  // on 25 Nov 2026: grade_send job_pending, lastError timeout). Run the whole check once more after a pause; a real fault
  // fails twice and still rolls back.
  const coldGrade = (j) => { const f = (j?.steps ?? []).find((s) => !s.ok); return !!f && ['grade_send', 'grade_received'].includes(f.name) && /timeout|job_pending|no_score_at_mock/.test(f.code ?? ''); };
  if (what === 'run' && r.status === 200 && r.json?.ok !== true && coldGrade(r.json)) {
    for (const s of r.json.steps ?? []) console.log(`${s.ok ? 'ok  ' : 'FAIL'} ${s.name} ${s.ms}ms ${s.code ?? ''} (first run)`);
    console.log('::warning::health check: grade step failed on the cold deployment; running the check once more in 15 s');
    summary('\n> Health check: the grade step failed on the first run (cold deployment); the check ran once more.\n');
    await new Promise((res) => setTimeout(res, 15_000));
    r = await site(paths[what], { method: 'POST', auth: true, body: {} });
  }
  if (what === 'migrate') {
    if (r.status !== 200 || !Array.isArray(r.json?.applied)) throw new Error(`migrate: HTTP ${r.status}`);
    if (r.json.pending?.length) throw new Error(`migrate: still pending ${r.json.pending.join(',')}`);
    output('migrations_applied', r.json.applied.join(' ') || 'none');
    summary(`**Migrations applied:** ${r.json.applied.map((m) => `\`${m}\``).join(', ') || 'none'}`);
    // lms-speed-4b: the lms-test entry has Mongoose autoIndex off; this step builds every model's indexes and must leave
    // none missing (an index missing here fails the step, so the deploy rolls back).
    const ix = r.json.indexes;
    if (ix) {
      console.log(`indexes: ${ix.models} models from ${ix.files} files (${ix.unloaded?.length ?? 0} not loaded), ${ix.failed?.length ?? 0} not built, ${ix.missing?.length ?? 0} missing, ${ix.ms} ms`);
      for (const f of ix.failed ?? []) console.log(`::warning::index not built: ${f.model}: ${String(f.error).slice(0, 160)}`);
      summary(`**Indexes:** ${ix.models} models, ${ix.missing?.length ?? 0} missing, ${ix.failed?.length ?? 0} not built (${ix.ms} ms)`);
      if (ix.unloaded?.length) throw new Error(`migrate: ${ix.unloaded.length} models defined in the build were not loaded (${ix.unloaded.slice(0, 5).join(', ')})`);
      if (ix.missing?.length) throw new Error(`migrate: ${ix.missing.length} indexes missing (${ix.missing.slice(0, 5).map((m) => `${m.model} ${m.key}`).join('; ')})`);
    }
    return;
  }
  if (what === 'setup') {
    if (r.status !== 200 || r.json?.ok !== true) throw new Error(`health-check setup: ${r.json?.code ?? `HTTP ${r.status}`}`);
    console.log(`setup ok: platform ${r.json.platformId}, deployment ${r.json.deploymentId}, assessment ${r.json.assessmentId}`);
    return;
  }
  const steps = r.json?.steps ?? [];
  summary(['', '| Health step | ok | ms | code |', '|---|---|---|---|', ...steps.map((s) => `| ${s.name} | ${s.ok ? 'yes' : '**no**'} | ${s.ms} | ${s.code ?? ''} |`)].join('\n'));
  for (const s of steps) console.log(`${s.ok ? 'ok  ' : 'FAIL'} ${s.name} ${s.ms}ms ${s.code ?? ''}`);
  if (r.status !== 200) throw new Error(`health check: HTTP ${r.status}`);
  const why = healthFailure(r.json);
  if (why) throw new Error(why);
}

/** Saudi pack (docs/saudi/SAUDI_PACK.md): make sure the Saudi school exists on lms-test (written once per seed batch, with the
 *  server's SEED_USER_PASSWORD; never sent from here). Counts only. The deploy step runs it with continue-on-error. */
async function saudiSeed() {
  const r = await site('/api/maintenance/full-seed', { method: 'POST', auth: true, body: { action: 'ensure-saudi' } });
  if (r.status !== 200 || typeof r.json?.total !== 'number') throw new Error(`saudi seed: ${typeof r.json?.error === 'string' ? r.json.error.slice(0, 160) : `HTTP ${r.status}`}`);
  const line = `Saudi school (${r.json.batch}): ${r.json.ran ? `written now, ${r.json.total} records` : `already there, ${r.json.total} records`}`;
  console.log(line);
  summary(`**${line}**`);
  // The Waad Academy demo school rides on the same step (batch, written now or already there, or why it was skipped).
  const w = r.json.waad;
  if (w) { const wl = `Waad school (${w.batch ?? '?'}): ${w.skipped ? `skipped: ${String(w.skipped).slice(0, 160)}` : w.ran ? `written now, ${w.total} records` : `already there, ${w.total} records`}`; console.log(wl); summary(`**${wl}**`); }
  // The guide accounts (docs/lms/GUIDE_TOUR.md) ride on it too: written once into the full-seed school, then only checked.
  const g = r.json.guide;
  // No guide part at all: a server from before the guide accounts answered (e.g. the old one, just before the switch-over).
  if (!g) { const nl = 'Guide accounts: not in the server\'s answer (an older server answered); the next run makes them'; console.log(nl); summary(`**${nl}**`); }
  if (g) { const gl = `Guide accounts (${g.batch ?? '?'}): ${g.skipped ? `skipped: ${String(g.skipped).slice(0, 160)}` : g.ran ? `written now, ${g.total} records` : `already there, ${g.total} records`}${typeof g.teacherClasses === 'number' ? `; the guide teacher teaches ${g.teacherClasses} classes` : ''}`; console.log(gl); summary(`**${gl}**`); }
}

/** Never let a secret reach the log, the outputs or the summary, even inside a server message. */
function scrub(text) {
  let t = String(text ?? '');
  for (const n of ['SEED_USER_PASSWORD', 'LMSTEST_MAINTENANCE_TOKEN']) { const v = process.env[n]; if (v && v.length >= 4) t = t.split(v).join('***'); }
  return t;
}

/** Seed password sync (owner-approved, 7 Dec 2026): every seed account on lms-test (seed_registry users and @lms-test.example) gets
 *  the password in SEED_USER_PASSWORD (the GitHub secret). It travels only in the HTTPS POST body, never on a command line or in a
 *  log. Counts only. --dry-run: the server counts and writes nothing. */
async function seedPasswordSync({ dryRun = false } = {}) {
  const password = secret('SEED_USER_PASSWORD');
  const r = await site('/api/maintenance/seed-password-sync', { method: 'POST', auth: true, body: { password, ...(dryRun ? { dryRun: true } : {}) } });
  if (r.status !== 200 || typeof r.json?.seedUsers !== 'number') throw new Error(scrub(`seed-password-sync: ${typeof r.json?.error === 'string' ? r.json.error.slice(0, 160) : `HTTP ${r.status}`}`));
  const roles = Object.entries(r.json.byRole ?? {}).map(([k, n]) => `${k} ${Number(n)}`).join(', ');
  const line = r.json.dryRun
    ? `Seed password sync (dry run): ${Number(r.json.seedUsers)} seed accounts (${roles}); nothing changed; ${Number(r.json.otherUsersUntouched)} other accounts untouched`
    : `Seed password sync: ${Number(r.json.updated)} of ${Number(r.json.seedUsers)} seed accounts updated (${roles}); ${Number(r.json.otherUsersUntouched)} other accounts untouched`;
  console.log(scrub(line));
  summary(`**${scrub(line)}**`);
  output('seed_users', Number(r.json.seedUsers));
  output('updated', Number(r.json.updated));
}

/** Password sign-in (POST /api/auth/login) for each email with SEED_USER_PASSWORD. Prints the HTTP status only (never the token or
 *  the password); fails unless every one is 200. */
async function seedSigninCheck(emails) {
  const password = secret('SEED_USER_PASSWORD');
  if (!emails.length || emails.some((e) => !/^[^\s@]+@[^\s@]+$/.test(e))) throw new Error('seed-signin-check: one or more emails');
  const statuses = [];
  for (const email of emails) {
    const r = await site('/api/auth/login', { method: 'POST', body: { email, password } });
    statuses.push(r.status);
    console.log(scrub(`sign-in ${email}: HTTP ${r.status}`));
    summary(scrub(`- sign-in \`${email}\`: HTTP ${r.status}`));
  }
  output('signin_statuses', statuses.join(' '));
  if (statuses.some((s) => s !== 200)) throw new Error(`seed-signin-check: HTTP ${statuses.join(', ')}`);
}

async function checkSite() {
  if (!(await siteReady())) throw new Error('/ready: mongo not ok');
  const j = await site('/.well-known/jwks.json');
  if (j.status !== 200 || !Array.isArray(j.json?.keys) || !j.json.keys.length) throw new Error(`/.well-known/jwks.json has no key (HTTP ${j.status})`);
  console.log(`site up, mongo ok, ${j.json.keys.length} tool key(s) published`);
  // modelFallback: /ready reports a real key check (names and states only). A rejected key does not fail the deploy (the site still serves
  // non-AI pages); it is an ALERT in the step summary and the log, so it is seen the same day.
  const ready = (await site('/ready')).json?.checks ?? {};
  for (const k of ['anthropicKey', 'anthropicFallbackKey']) {
    if (ready[k] === 'rejected' || ready[k] === 'error') {
      const msg = `ALERT: ${k} on lms-test is ${ready[k]} (tutor replies ${k === 'anthropicKey' ? (ready.anthropicFallbackKey === 'accepted' ? 'use the fallback key' : 'fail') : 'have no working fallback'})`;
      console.log(`::warning::${msg}`);
      summary(`\n> **${msg}**\n`);
    }
  }
}

/** One test of every environment variable (read-only, names and states only). Fails only on a required check; others warn. */
async function envCheck() {
  const r = await site('/api/maintenance/env-check', { method: 'POST', auth: true, body: {} });
  if (r.status !== 200 || !Array.isArray(r.json?.checks)) throw new Error(`env-check: HTTP ${r.status}`);
  summary(['', '| Env check | variables | state | required |', '|---|---|---|---|', ...r.json.checks.map((c) => `| ${c.name} | ${c.vars.join(', ')} | ${c.state === 'ok' ? 'ok' : `**${c.state}**`}${c.note ? ` (${c.note})` : ''} | ${c.required ? 'yes' : ''} |`)].join('\n'));
  for (const c of r.json.checks) {
    console.log(`${c.state === 'ok' ? 'ok  ' : c.required ? 'FAIL' : 'warn'} ${c.name} [${c.vars.join(', ')}] ${c.state}${c.note ? ` (${c.note})` : ''}`);
    if (c.state !== 'ok' && c.state !== 'not_configured' && !c.required) console.log(`::warning::env-check: ${c.name} is ${c.state}`);
  }
  if (!r.json.ok) throw new Error(`env-check: required ${r.json.checks.filter((c) => c.required && c.state !== 'ok').map((c) => c.name).join(', ')} not ok`);
}

async function report() {
  const outcome = process.env.OUTCOME || 'not_deployed';
  const line = resultLine({ title: process.env.PR_TITLE, outcome, reason: process.env.REASON });
  const details = [];
  if (process.env.DEPLOY_SHA) details.push(`Commit: \`${process.env.DEPLOY_SHA.slice(0, 12)}\` on \`lms-test-live\`, served by the KSA server`);
  if (process.env.MIGRATIONS && process.env.MIGRATIONS !== 'none') details.push(`Migrations applied: ${process.env.MIGRATIONS.split(' ').map((m) => `\`${m}\``).join(', ')}`);
  if (outcome === 'rolled_back' || outcome === 'rollback_failed') {
    details.push('The KSA server switched lms-test back to the previous version by itself. Database migrations are forward-only and additive: they were NOT rolled back (the previous build ignores what it does not know).');
    details.push('Flags the server wrote to its env file stay set; it never removes one.');
  }
  if (process.env.RUN_URL) details.push(`Run: ${process.env.RUN_URL}`);
  summary(`\n### ${line}\n`);
  writeFileSync(process.env.COMMENT_FILE || 'lms-deploy-comment.md', commentBody({ line, details }));
  output('line', line);
  console.log(line);
}

const [cmd, ...args] = process.argv.slice(2);
try {
  switch (cmd) {
    case 'guard': {
      const m = await guard();
      console.log(`guard ok: ${SITE} is ${PROJECT_NAME}@${LIVE_BRANCH} on the KSA server${m?.commit ? ` (serving ${m.commit.slice(0, 7)})` : ' (no server deploy yet)'}`);
      break;
    }
    case 'flags-check': {
      const flags = manifestFlags(JSON.parse(readFileSync(MANIFEST, 'utf8')));
      console.log(`flags manifest ok: ${Object.keys(flags).length} switches (the server applies them to its own env file)`);
      break;
    }
    case 'wait-server': {
      const t = args.indexOf('--timeout');
      await waitServer(args[0], { timeoutS: t >= 0 ? Number(args[t + 1]) : 1200 });
      break;
    }
    case 'check-site':
      await checkSite();
      break;
    case 'env-check':
      await envCheck();
      break;
    case 'maintenance':
      await maintenance(args[0]);
      break;
    case 'saudi-seed':
      await saudiSeed();
      break;
    case 'seed-password-sync':
      await seedPasswordSync({ dryRun: args.includes('--dry-run') });
      break;
    case 'seed-signin-check':
      await seedSigninCheck(args);
      break;
    case 'report':
      await report();
      break;
    default:
      throw new Error(`unknown command ${cmd ?? ''}`);
  }
} catch (e) {
  fail(scrub(e instanceof GuardError ? `GUARD: ${e.message}` : e?.message ?? String(e)));
}
