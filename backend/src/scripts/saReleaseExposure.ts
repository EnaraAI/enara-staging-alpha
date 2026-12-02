// Saudi pack PR 18: the one-off release of false "unknown cost" exposure on lms-test (src/maintenance/releaseExposure.ts). Scans, releases
// exactly what the scan found, scans again, and prints each counter before and after. Run only by
// .github/workflows/sa-release-exposure.yml on a push to its own branch. lms-test.enara.app only (test.enara.app is frozen and never
// called). The token comes from the pipeline secret and is never printed.
import fs from 'fs';
import path from 'path';

const SITE = 'https://lms-test.enara.app';
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export const COUNTERS = ['test_spend:__environment__', 'test_spend:lms-test-ai-2026-11', 'SA-RIYADH-DEMO:day:2026-12-02', 'SA-RIYADH-DEMO:grading_emergency:2026-12'];

async function main() {
  const token = process.env.LMSTEST_MAINTENANCE_TOKEN;
  if (!token) throw new Error('LMSTEST_MAINTENANCE_TOKEN is not set');
  const since = process.env.SA_SINCE ?? '2026-12-02T00:00:00Z';
  const approvedBy = process.env.SA_APPROVED_BY ?? '';
  if (!approvedBy) throw new Error('SA_APPROVED_BY is not set');
  const out = process.env.SA_OUT ?? 'sa-release-exposure';
  fs.mkdirSync(out, { recursive: true });
  const call = async (body: Json) => {
    const r = await fetch(`${SITE}/api/maintenance/release-exposure`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(55_000) });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as Json };
  };
  const scan = await call({ action: 'scan', counters: COUNTERS, since });
  console.log(`scan: HTTP ${scan.status} ${JSON.stringify(scan.body, null, 2)}`);
  if (scan.status !== 200) process.exit(1);
  const release = await call({ action: 'release', counters: COUNTERS, since, expectReservations: scan.body.reservations, approvedBy });
  console.log(`release: HTTP ${release.status} ${JSON.stringify(release.body, null, 2)}`);
  const again = await call({ action: 'scan', counters: COUNTERS, since });
  console.log(`scan after: HTTP ${again.status} reservations left ${again.body.reservations}`);
  fs.writeFileSync(path.join(out, 'release-exposure.json'), JSON.stringify({ since, scan: scan.body, release: release.body, after: again.body }, null, 2));
  if (release.status !== 200 || again.body.reservations !== 0) process.exitCode = 1;
}

if (/saReleaseExposure\.ts$/.test(process.argv[1] ?? '')) main().catch((e) => { console.error((e as Error).message); process.exit(1); });
