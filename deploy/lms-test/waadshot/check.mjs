// Read-only diagnosis for the Waad shots (owner, 6 Dec 2026): is the Waad seed in the lms-test database (maintenance waad-status, a
// count only), and which secret signs the seed accounts in. Prints HTTP statuses and counts only; never a password or a token.
import { SITE, assertSiteUrl } from '../lib.mjs';
const call = async (path, { method = 'GET', body, token } = {}) => {
  const r = await fetch(assertSiteUrl(`${SITE}${path}`), { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' }).catch(() => null);
  return { status: r?.status ?? 0, json: r ? await r.json().catch(() => null) : null };
};
const st = await call('/api/maintenance/full-seed', { method: 'POST', body: { action: 'waad-status' }, token: process.env.LMSTEST_MAINTENANCE_TOKEN });
console.log(`waad-status: HTTP ${st.status}`, JSON.stringify((st.json?.batches ?? []).map((b) => ({ batch: b.batch, total: b.total }))), `total ${st.json?.total}`);
const pws = { SEED_USER_PASSWORD: process.env.SEED_USER_PASSWORD, E2E_ENARA_PASSWORD: process.env.E2E_ENARA_PASSWORD };
for (const [name, pw] of Object.entries(pws)) {
  if (!pw) { console.log(`${name}: not set`); continue; }
  for (const email of ['admin@waad.school.enara.app', 'student01@waad.school.enara.app', 'admin@riyadh.school.enara.app']) {
    const r = await call('/api/auth/login', { method: 'POST', body: { email, password: pw } });
    console.log(`${name} -> ${email}: HTTP ${r.status}`);
  }
}
