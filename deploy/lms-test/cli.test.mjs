// node --test deploy/lms-test/lib.test.mjs deploy/lms-test/cli.test.mjs
// Runs cli.mjs against a fake Vercel API and a fake lms-test.enara.app
// (fake-fetch.test-helper.mjs): no network, no real token.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LIVE_BRANCH, PROJECT_NAME } from './lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const MTOKEN = 'maintenance-token-must-never-be-printed-0123';
const baseScenario = () => ({});

function run(args, scenario) {
  const dir = mkdtempSync(join(tmpdir(), 'lmscd-'));
  const log = join(dir, 'calls.jsonl');
  const out = join(dir, 'out');
  const sum = join(dir, 'summary');
  writeFileSync(log, '');
  writeFileSync(out, '');
  writeFileSync(sum, '');
  const r = spawnSync(process.execPath, ['--import', join(HERE, 'fake-fetch.test-helper.mjs'), join(HERE, 'cli.mjs'), ...args], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH, FAKE_SCENARIO: JSON.stringify(scenario), FAKE_LOG: log, GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: sum,
      LMSTEST_MAINTENANCE_TOKEN: MTOKEN, COMMENT_FILE: join(dir, 'comment.md'), ...(scenario.env ?? {}),
    },
    timeout: 60_000,
  });
  const calls = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const outputs = Object.fromEntries(readFileSync(out, 'utf8').trim().split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  const all = r.stdout + r.stderr + readFileSync(out, 'utf8') + readFileSync(sum, 'utf8');
  assert.ok(!all.includes(MTOKEN), 'a token was printed');
  for (const c of calls) {
    const u = new URL(c.url);
    assert.equal(u.host, 'lms-test.enara.app', `unexpected host ${u.host}`); // no Vercel call is left
    assert.notEqual(c.method, 'DELETE');
  }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls, outputs, dir, summary: readFileSync(sum, 'utf8') };
}

const marker = (extra) => ({ project: PROJECT_NAME, branch: LIVE_BRANCH, ...extra });

test('guard: passes for the lms-test server marker (or none yet) and stops on another project or branch', () => {
  assert.equal(run(['guard'], { markers: [null] }).status, 0);
  assert.match(run(['guard'], { markers: [marker({ commit: 'a'.repeat(40) })] }).stdout, /serving aaaaaaa/);
  for (const m of [{ project: 'enara-staging-alpha', branch: LIVE_BRANCH }, { project: PROJECT_NAME, branch: 'main' }]) {
    const r = run(['guard'], { markers: [m] });
    assert.equal(r.status, 1);
    assert.match(r.outputs.reason, /^GUARD: /);
  }
});

test('flags-check: the manifest in the repo passes its rules', () => {
  assert.match(run(['flags-check'], baseScenario()).stdout, /flags manifest ok: \d+ switches/);
});

// wait-server compares with the same commit (no git needed); a newer head is checked with git in the workflow's checkout.
test('wait-server: waits while the server deploys, passes once it serves the commit, fails at once on a rollback of it', () => {
  const want = 'd'.repeat(40);
  const old = 'e'.repeat(40);
  const ok = run(['wait-server', want, '--timeout', '120'], { markers: [marker({ commit: old }), marker({ commit: old, attempt: { commit: want, result: 'deploying' } }), marker({ commit: want, attempt: { commit: want, result: 'deployed' } })] });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.outputs.deployed_sha, want);
  assert.match(ok.stdout, /server is deploying ddddddd/);
  assert.match(ok.summary, /KSA server:\*\* serving `dddddddddddd`/);
  const rb = run(['wait-server', want, '--timeout', '120'], { markers: [marker({ commit: old, attempt: { commit: want, result: 'rolled_back' } })] });
  assert.equal(rb.status, 1);
  assert.match(rb.outputs.reason, /ddddddd rolled back on the server/);
  assert.equal(run(['wait-server', 'not-a-sha'], baseScenario()).status, 1);
});

test('maintenance: migrate, setup and a failing health run (exit 1, reason = the failed step)', () => {
  const ok = run(['maintenance', 'migrate'], { ...baseScenario(), migrate: { applied: ['2026-11-19-x'], pending: [] } });
  assert.equal(ok.status, 0);
  assert.equal(ok.outputs.migrations_applied, '2026-11-19-x');
  assert.ok(ok.calls.every((c) => !c.url.includes('lms-test.enara.app/api/maintenance') || c.auth));
  assert.equal(run(['maintenance', 'setup'], baseScenario()).status, 0);
  const bad = run(['maintenance', 'run'], { ...baseScenario(), run: { ok: false, steps: [{ name: 'ready', ok: true, ms: 3 }, { name: 'grade_received', ok: false, ms: 15000, code: 'no_score_at_mock' }] } });
  assert.equal(bad.status, 1);
  assert.equal(bad.outputs.reason, 'health check failed at grade_received (no_score_at_mock)');
  assert.match(bad.summary, /\| grade_received \| \*\*no\*\* \|/);
  assert.equal(run(['check-site'], baseScenario()).status, 0);
});

test('saudi-seed: asks the site to ensure the Saudi school (token sent, never printed); a refusal fails the step with its reason', () => {
  const ok = run(['saudi-seed'], { ...baseScenario(), saudi: { body: { batch: 'saudi-v1', ran: true, total: 512 } } });
  assert.equal(ok.status, 0, ok.stderr);
  const call = ok.calls.find((c) => c.url.endsWith('/api/maintenance/full-seed'));
  assert.ok(call?.auth);
  assert.match(ok.summary, /Saudi school \(saudi-v1\): written now, 512 records/);
  assert.ok(!`${ok.stdout}${ok.stderr}${ok.summary}`.includes(MTOKEN));
  assert.match(run(['saudi-seed'], { ...baseScenario(), saudi: { body: { batch: 'saudi-v1', ran: false, total: 512 } } }).stdout, /already there/);
  const refused = run(['saudi-seed'], { ...baseScenario(), saudi: { status: 409, body: { error: 'SEED_USER_PASSWORD is not set on the server; nothing was created' } } });
  assert.equal(refused.status, 1);
  assert.match(refused.outputs.reason, /SEED_USER_PASSWORD is not set/);
  // The guide accounts ride on the same step (docs/lms/GUIDE_TOUR.md).
  const guide = run(['saudi-seed'], { ...baseScenario(), saudi: { body: { batch: 'saudi-v1', ran: false, total: 512, guide: { batch: 'guide-v1', ran: true, total: 115, teacherClasses: 3 } } } });
  assert.match(guide.summary, /Guide accounts \(guide-v1\): written now, 115 records; the guide teacher teaches 3 classes/);
  const skipped = run(['saudi-seed'], { ...baseScenario(), saudi: { body: { batch: 'saudi-v1', ran: false, total: 512, guide: { ran: false, skipped: 'Run the full seed first' } } } });
  assert.match(skipped.stdout, /Guide accounts \(\?\): skipped: Run the full seed first/);
  // An older server (no guide part in its answer) is named, not passed over in silence.
  assert.match(run(['saudi-seed'], { ...baseScenario(), saudi: { body: { batch: 'saudi-v1', ran: false, total: 512 } } }).stdout, /Guide accounts: not in the server's answer/);
});

test('seed-password-sync: the password goes only in the POST body with the token; counts only; never printed', () => {
  const PW = 'seed-password-must-never-be-printed';
  const body = { dryRun: false, seedUsers: 412, byRole: { student: 300, teacher: 60, parent: 52 }, matched: 412, updated: 412, otherUsersUntouched: 3 };
  const ok = run(['seed-password-sync'], { sync: { body }, env: { SEED_USER_PASSWORD: PW } });
  assert.equal(ok.status, 0, ok.stderr);
  const call = ok.calls.find((c) => c.url === 'https://lms-test.enara.app/api/maintenance/seed-password-sync');
  assert.equal(call.method, 'POST');
  assert.ok(call.auth);
  assert.deepEqual(call.body, { password: PW });
  assert.match(ok.summary, /Seed password sync: 412 of 412 seed accounts updated \(student 300, teacher 60, parent 52\); 3 other accounts untouched/);
  assert.equal(ok.outputs.updated, '412');
  assert.ok(!`${ok.stdout}${ok.stderr}${ok.summary}`.includes(PW));
  const dry = run(['seed-password-sync', '--dry-run'], { sync: { body: { ...body, dryRun: true, matched: 0, updated: 0 } }, env: { SEED_USER_PASSWORD: PW } });
  assert.deepEqual(dry.calls.find((c) => c.url.endsWith('/seed-password-sync')).body, { password: PW, dryRun: true });
  assert.match(dry.stdout, /dry run\): 412 seed accounts/);
  // A refusal fails the step; a server message echoing the password would be scrubbed.
  const refused = run(['seed-password-sync'], { sync: { status: 400, body: { error: `bad ${PW}` } }, env: { SEED_USER_PASSWORD: PW } });
  assert.equal(refused.status, 1);
  assert.ok(!`${refused.stdout}${refused.stderr}${refused.summary}${JSON.stringify(refused.outputs)}`.includes(PW));
  // Without the secret nothing is sent.
  const none = run(['seed-password-sync'], { sync: { body } });
  assert.equal(none.status, 1);
  assert.equal(none.calls.length, 0);
});

test('seed-signin-check: HTTP status only per account (never the token or the password); fails unless all are 200', () => {
  const PW = 'seed-password-must-never-be-printed';
  const emails = ['a.learner@school.enara.app', 'a.teacher@school.enara.app', 'admin@waad.school.enara.app'];
  const ok = run(['seed-signin-check', ...emails], { logins: Object.fromEntries(emails.map((e) => [e, 200])), env: { SEED_USER_PASSWORD: PW } });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.outputs.signin_statuses, '200 200 200');
  for (const c of ok.calls) { assert.equal(c.url, 'https://lms-test.enara.app/api/auth/login'); assert.equal(c.auth, false); }
  const all = `${ok.stdout}${ok.stderr}${ok.summary}`;
  assert.ok(!all.includes(PW));
  assert.ok(!all.includes('jwt-session-token-never-printed'));
  const bad = run(['seed-signin-check', ...emails], { logins: { [emails[0]]: 200 }, env: { SEED_USER_PASSWORD: PW } });
  assert.equal(bad.status, 1);
  assert.equal(bad.outputs.signin_statuses, '200 401 401');
});

test('report: one line in the step summary and a PR comment ending with the footer', () => {
  const r = run(['report'], { ...baseScenario(), env: { OUTCOME: 'rolled_back', REASON: 'health check failed at lti_launch (http_401_invalid_signature)', PR_TITLE: 'LMS phase 5', MIGRATIONS: '2026-11-19-x' } });
  assert.equal(r.status, 0);
  assert.equal(r.outputs.line, 'LMS phase 5: deployed to lms-test — rolled back (health check failed at lti_launch (http_401_invalid_signature))');
  assert.match(r.summary, /### LMS phase 5: deployed to lms-test — rolled back/);
  const comment = readFileSync(join(r.dir, 'comment.md'), 'utf8');
  assert.ok(comment.startsWith('LMS phase 5: deployed to lms-test — rolled back'));
  assert.match(comment, /NOT rolled back/);
  assert.ok(comment.endsWith('\n\n---\n_Generated by [Claude Code](https://claude.ai/code)_'));
  assert.equal(r.calls.length, 0);
});
