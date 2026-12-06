// Waad deploy check (owner, 6 Dec 2026): after PR #261 deploys, is the Waad school on lms-test, can one account per role sign in, and
// does each get the school's logo? Read-only. Prints HTTP statuses, counts and yes/no only: never a password, a token or the logo.
//   - waad-status (maintenance, a count per seed batch);
//   - sign-in with the seed password: admin, a teacher, a student, a parent;
//   - the student and the parent also through a short maintenance test session (seed learners and parents only; staff are refused);
//   - every signed-in account: GET /api/auth/session (role) and GET /api/school-brand (school id, logo present).
import { SITE, assertSiteUrl } from '../lib.mjs';
const call = async (path, { method = 'GET', body, token } = {}) => {
  const r = await fetch(assertSiteUrl(`${SITE}${path}`), { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' }).catch(() => null);
  return { status: r?.status ?? 0, json: r ? await r.json().catch(() => null) : null };
};
const D = 'waad.school.enara.app';
const ACCOUNTS = [['admin', `admin@${D}`], ['teacher', `sarah.collins@${D}`], ['student', `student01@${D}`], ['parent', `parent01@${D}`]];
const st = await call('/api/maintenance/full-seed', { method: 'POST', body: { action: 'waad-status' }, token: process.env.LMSTEST_MAINTENANCE_TOKEN });
console.log(`waad-status: HTTP ${st.status}`, JSON.stringify((st.json?.batches ?? []).map((b) => ({ batch: b.batch, total: b.total }))), `total ${st.json?.total}`);
const rows = [];
const check = async (role, email, how, token) => {
  const s = await call('/api/auth/session', { token });
  const b = await call('/api/school-brand', { token });
  const logo = typeof b.json?.logoDataUrl === 'string' && b.json.logoDataUrl.startsWith('data:image/');
  rows.push({ role, email, how, session: s.status, sessionRole: s.json?.user?.role ?? null, brand: b.status, school: b.json?.school?.id ?? null, logo });
};
for (const [role, email] of ACCOUNTS) {
  const pw = process.env.SEED_USER_PASSWORD;
  const r = pw ? await call('/api/auth/login', { method: 'POST', body: { email, password: pw } }) : { status: 'no secret' };
  const tok = r.json?.token || r.json?.accessToken;
  console.log(`password sign-in ${role} (${email}): HTTP ${r.status}`);
  if (tok) await check(role, email, 'password', tok);
  if (role === 'student' || role === 'parent') {
    const t = await call('/api/maintenance/test-session', { method: 'POST', body: { email, minutes: 5 }, token: process.env.LMSTEST_MAINTENANCE_TOKEN });
    console.log(`test session ${role} (${email}): HTTP ${t.status}`);
    if (t.json?.token) await check(role, email, 'test-session', t.json.token);
  }
}
for (const x of rows) console.log(`${x.role} via ${x.how}: session HTTP ${x.session} role ${x.sessionRole}; school-brand HTTP ${x.brand} school ${x.school} logo ${x.logo ? 'yes' : 'no'}`);
const ok = st.status === 200 && (st.json?.total ?? 0) > 0 && rows.some((x) => x.role === 'student' && x.logo) && rows.some((x) => x.role === 'parent' && x.logo);
console.log(ok ? 'RESULT: Waad seed present; learner and parent sign in and see the logo' : 'RESULT: check failed (see lines above)');
if (!ok) process.exit(1);
