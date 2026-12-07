// Test helper only (loaded with `node --import`): replaces fetch with a fake
// lms-test.enara.app (on the KSA server), driven by FAKE_SCENARIO (JSON) and
// logging every call to FAKE_LOG (method, url, body; never header values).
import { appendFileSync } from 'node:fs';

const s = JSON.parse(process.env.FAKE_SCENARIO || '{}');
const state = {
  run: s.run ?? { ok: true, steps: [] },
  migrate: s.migrate ?? { applied: [], pending: [] },
  // /__enara/deploy.json answers: one per call, the last one repeats (null = 404 before the first server deploy).
  markers: s.markers ?? [null],
  markerCalls: 0,
};
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input));
  const method = (init.method ?? 'GET').toUpperCase();
  const headers = init.headers ?? {};
  appendFileSync(process.env.FAKE_LOG, `${JSON.stringify({ method, url: url.toString(), body: init.body ? JSON.parse(init.body) : undefined, auth: !!headers.Authorization })}\n`);
  if (url.host === 'lms-test.enara.app') {
    if (url.pathname === '/ready') return json(200, { checks: { mongo: 'ok' } });
    if (url.pathname === '/__enara/deploy.json') {
      const m = state.markers[Math.min(state.markerCalls++, state.markers.length - 1)];
      return m ? json(200, m) : json(404, {});
    }
    if (url.pathname === '/.well-known/jwks.json') return json(200, { keys: [{ kid: 'k' }] });
    if (url.pathname === '/api/maintenance/migrate') return json(200, state.migrate);
    if (url.pathname === '/api/maintenance/health-check/setup') return json(200, { ok: true, platformId: 'lmsp_1', deploymentId: 'lmsd_1', assessmentId: 'LT-AS-HEALTH-CHECK' });
    if (url.pathname === '/api/maintenance/health-check/run') return json(200, state.run);
    if (url.pathname === '/api/maintenance/seed-password-sync') return s.sync ? json(s.sync.status ?? 200, s.sync.body) : json(404, { error: 'not found' });
    if (url.pathname === '/api/auth/login') {
      const st = (s.logins ?? {})[JSON.parse(init.body).email] ?? 401;
      return json(st, st === 200 ? { token: 'jwt-session-token-never-printed', user: { role: 'student' } } : { error: 'Invalid credentials' });
    }
    if (url.pathname === '/api/maintenance/full-seed') return s.saudi ? json(s.saudi.status ?? 200, s.saudi.body) : json(404, { error: 'not found' });
  }
  throw new Error(`fake fetch: unexpected host ${url.host}`);
};
