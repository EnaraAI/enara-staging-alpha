// lms-ai-test-cap (7 Dec 2026): read the environment AI test-spend counter through the existing maintenance route
// /api/maintenance/release-exposure (scan is read only, $0). With action "release" in run.json it gives back only the exposure of
// attempts rejected before any work (the Saudi pack PR 18 mechanism). lms-test.enara.app only; test.enara.app is frozen.
// The token comes from the pipeline secret and is never printed.
import { readFileSync } from 'node:fs';
const SITE = 'https://lms-test.enara.app';
const token = process.env.LMSTEST_MAINTENANCE_TOKEN;
if (!token) { console.error('LMSTEST_MAINTENANCE_TOKEN is not set'); process.exit(1); }
const cfg = JSON.parse(readFileSync(new URL('./run.json', import.meta.url), 'utf8'));
const COUNTERS = ['test_spend:__environment__', 'test_spend:lms-test-ai-2026-11', 'test_spend:lms-test-ai-2026-12', 'test_spend:lms-test-ai'];
async function call(path, body) {
  const r = await fetch(`${SITE}${path}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}), signal: AbortSignal.timeout(60_000) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
const scan = await call('/api/maintenance/release-exposure', { action: 'scan', counters: COUNTERS, since: cfg.since });
console.log(`scan: HTTP ${scan.status} ${JSON.stringify(scan.body, null, 2)}`);
if (scan.status !== 200) process.exit(1);
if (cfg.action === 'release') {
  if (!cfg.approvedBy) { console.error('approvedBy is needed for release'); process.exit(1); }
  const rel = await call('/api/maintenance/release-exposure', { action: 'release', counters: COUNTERS, since: cfg.since, expectReservations: scan.body.reservations, approvedBy: cfg.approvedBy });
  console.log(`release: HTTP ${rel.status} ${JSON.stringify(rel.body, null, 2)}`);
  const again = await call('/api/maintenance/release-exposure', { action: 'scan', counters: COUNTERS, since: cfg.since });
  console.log(`after: HTTP ${again.status} ${JSON.stringify(again.body?.counters ?? again.body)}`);
}
