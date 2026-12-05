// The full seed on the KSA lms-test server, ONCE (owner, 5 Dec 2026), through the staging seed routes (backend/src/maintenance/
// stagingSeed.ts): the E2E accounts, the full seed (4 schools, every role and state, 8 weeks of history), the school apps, the family
// and the Saudi school. Passwords: only the server's own SEED_USER_PASSWORD (nothing is sent). Then the counts, env-check, and which
// seed learners the test-session route accepts (at most 3 tries; each session token is masked and dropped, never printed).
// lms-test.enara.app only (assertSiteUrl); test.enara.app is frozen.
import { writeFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SITE, assertSiteUrl } from '../lib.mjs';

const OUT = process.env.SEED_OUT || join(dirname(fileURLToPath(import.meta.url)), 'out');
mkdirSync(OUT, { recursive: true });
const TOKEN = process.env.LMSTEST_MAINTENANCE_TOKEN;
if (!TOKEN) { console.error('LMSTEST_MAINTENANCE_TOKEN is not set'); process.exit(1); }
const summary = (s) => { console.log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n`); };

async function call(method, path, body) {
  const t0 = Date.now();
  const r = await fetch(assertSiteUrl(`${SITE}/api/maintenance${path}`), {
    method, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(900_000),
  });
  const json = await r.json().catch(() => null);
  return { status: r.status, json, s: Math.round((Date.now() - t0) / 1000) };
}

const results = { at: new Date().toISOString(), steps: [] };
const steps = [
  ['seed-lms-test', 'POST', '/seed-lms-test', {}],
  ['full seed', 'POST', '/full-seed', { action: 'run' }],
  ['school apps', 'POST', '/full-seed', { action: 'run-school-app' }],
  ['family', 'POST', '/full-seed', { action: 'run-family' }],
  ['Saudi school', 'POST', '/full-seed', { action: 'ensure-saudi' }],
];
let failed = false;
let fullUsers = [];
summary('## KSA lms-test seed');
for (const [name, method, path, body] of steps) {
  const r = await call(method, path, body);
  const ok = r.status === 200;
  if (!ok) failed = true;
  if (name === 'full seed' && Array.isArray(r.json?.users)) fullUsers = r.json.users;
  const total = r.json?.total ?? r.json?.seeded?.students ?? '';
  const err = ok ? '' : ` ${String(r.json?.error ?? '').slice(0, 200)}`;
  results.steps.push({ name, status: r.status, s: r.s, total, counts: r.json?.counts ?? r.json?.seeded ?? null, ran: r.json?.ran, error: ok ? undefined : r.json?.error });
  summary(`- ${name}: HTTP ${r.status} in ${r.s}s${total !== '' ? `, ${total}` : ''}${r.json?.ran === false ? ' (already there)' : ''}${err}`);
}

const counts = await call('GET', '/seed-counts');
results.counts = counts.json;
summary(`\n### Counts (HTTP ${counts.status})\n\`\`\`\n${JSON.stringify(counts.json, null, 2)}\n\`\`\``);
for (const action of ['status', 'family-status', 'saudi-status']) {
  const r = await call('POST', '/full-seed', { action });
  results[action] = r.json;
  summary(`- ${action}: total ${r.json?.total ?? `HTTP ${r.status}`}`);
}

const env = await call('POST', '/env-check', {});
results.envCheck = env.json;
const notOk = (env.json?.checks ?? []).filter((c) => c.state !== 'ok');
summary(`\n### env-check: HTTP ${env.status}, ok=${env.json?.ok}\n${notOk.map((c) => `- ${c.name}: ${c.state}${c.required ? ' (required)' : ''}`).join('\n') || '- every check ok'}`);

// Which seed learners the test-session route accepts (the live tutor check and the proof lessons sign in this way).
const candidates = [
  'farida.fahmy@school.enara.app',
  ...fullUsers.filter((u) => u.role === 'student' && !/disabled|archived|inactive|removed|kids/i.test(String(u.state ?? ''))).map((u) => u.email),
  'lt-s-a03@lms-test.example', 'lt-s-a01@lms-test.example',
].filter(Boolean);
results.sessions = [];
for (const email of [...new Set(candidates)].slice(0, 3)) {
  const r = await fetch(assertSiteUrl(`${SITE}/api/maintenance/test-session`), {
    method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, minutes: 1 }), signal: AbortSignal.timeout(30_000),
  });
  const j = await r.json().catch(() => ({}));
  if (j.token && process.env.GITHUB_ACTIONS) process.stdout.write(`::add-mask::${j.token}\n`);
  results.sessions.push({ email, status: r.status, code: j.code ?? null });
  summary(`- test session ${email}: HTTP ${r.status}${j.code ? ` ${j.code}` : ''}`);
  if (r.status === 200) break;
}

writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2));
if (failed) { console.error('a seed step failed'); process.exit(1); }
