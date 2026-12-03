// The owner's demo test (maintenance/saDemoTest.ts): asks lms-test to ensure 7A's short writing test exists (created once; left alone if
// 7A already has one with the title) and prints its ids. Run only by .github/workflows/sa-demo-test.yml on a push to its own branch.
// lms-test.enara.app only (test.enara.app is frozen and never called). The token comes from the pipeline secret and is never printed.
const SITE = 'https://lms-test.enara.app';

async function main() {
  const token = process.env.LMSTEST_MAINTENANCE_TOKEN;
  if (!token) throw new Error('LMSTEST_MAINTENANCE_TOKEN is not set');
  const r = await fetch(`${SITE}/api/maintenance/saudi-demo-test`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'ensure' }), signal: AbortSignal.timeout(55_000) });
  const body = await r.json().catch(() => ({}));
  console.log(`ensure: HTTP ${r.status} ${JSON.stringify(body, null, 2)}`);
  if (r.status !== 200) process.exit(1);
}

if (/saDemoTest\.ts$/.test(process.argv[1] ?? '')) main().catch((e) => { console.error((e as Error).message); process.exit(1); });
