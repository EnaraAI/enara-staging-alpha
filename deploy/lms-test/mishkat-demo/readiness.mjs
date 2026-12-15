// Read only (15 Dec 2026): why the grading model was "not ready" for SA-RIYADH-DEMO. GET /ready (public: presence only, no value),
// the school's feature switches as its director sees them (GET), and the tutor model's 1-token ping (maintenance llm-ping; DeepSeek
// on our Modal relay, never Anthropic). Changes nothing. Presence is reported as yes/no only; no value is printed.
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { SITE, assertSiteUrl } from '../lib.mjs';
const OUT = process.env.MK_OUT || 'out';
mkdirSync(OUT, { recursive: true });
const say = (s) => { console.log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n`); };
const site = (path, init = {}) => fetch(assertSiteUrl(`${SITE}${path}`), { redirect: 'manual', ...init, signal: AbortSignal.timeout(120_000) });
const out = { at: new Date().toISOString() };
const ready = await site('/ready');
const rj = await ready.json().catch(() => ({}));
out.ready = { status: ready.status, anthropicKeyPresent: rj.checks?.anthropic === 'configured' ? 'yes' : rj.checks?.anthropic === 'not_configured' ? 'no' : 'unknown', anthropicKeyCheck: rj.checks?.anthropicKey ?? null };
const login = await site('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'admin@riyadh.school.enara.app', password: process.env.SEED_USER_PASSWORD }) });
const { token } = await login.json();
const fl = await site('/api/learning/flags', { headers: { Authorization: `Bearer ${token}` } });
const fj = await fl.json().catch(() => ({}));
out.flags = { status: fl.status, institutionId: fj.institutionId, ai_grading_enabled: fj.flags?.ai_grading_enabled, teaching_workflow_enabled: fj.flags?.teaching_workflow_enabled };
const ping = await site('/api/maintenance/llm-ping', { method: 'POST', headers: { Authorization: `Bearer ${process.env.LMSTEST_MAINTENANCE_TOKEN}`, 'Content-Type': 'application/json' }, body: '{}' });
const pj = await ping.json().catch(() => ({}));
out.tutorPing = { status: ping.status, ok: pj.ok ?? null, reason: pj.reason ?? null, ms: pj.ms ?? null, httpStatus: pj.status ?? null };
writeFileSync(join(OUT, 'readiness.json'), JSON.stringify(out, null, 2));
say(JSON.stringify(out));
