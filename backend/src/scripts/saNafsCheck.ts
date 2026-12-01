// Saudi pack PR 15: a handful of real NAFS generator + judge calls on lms-test, to measure the cost per item from the usage ledger. Run only
// by .github/workflows/sa-nafs-check.yml on a push to its own branch. lms-test.enara.app only (test.enara.app is frozen and never called).
// The token comes from the pipeline secret and is never printed. One call, no retry.
import fs from 'fs';
import path from 'path';

const SITE = 'https://lms-test.enara.app';

async function main() {
  const token = process.env.LMSTEST_MAINTENANCE_TOKEN;
  if (!token) throw new Error('LMSTEST_MAINTENANCE_TOKEN is not set');
  const out = process.env.SA_OUT ?? 'sa-nafs-check';
  fs.mkdirSync(out, { recursive: true });
  // Three items, one per request: two maths (9-4-2-2-3), one science (9-5-2-2-5).
  const targets = [{ outcome: '9-4-2-2-3', bloom: 3 }, { outcome: '9-4-2-2-3', bloom: 4 }, { outcome: '9-5-2-2-5', bloom: 4 }];
  const results: Record<string, any>[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  let failed = false;
  for (const t of targets) {
    const r = await fetch(`${SITE}/api/maintenance/saudi-nafs-check`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(t), signal: AbortSignal.timeout(90_000) });
    const body = (await r.json().catch(() => ({}))) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    console.log(`HTTP ${r.status} ${t.outcome}`);
    console.log(JSON.stringify(body, null, 2));
    results.push(body);
    if (!r.ok) { failed = true; break; }
  }
  fs.writeFileSync(path.join(out, 'nafs-check.json'), JSON.stringify(results, null, 2));
  const total = results.reduce((n, b) => n + (b.costUsd?.total ?? 0), 0); const items = results.reduce((n, b) => n + (b.items ?? 0), 0);
  const calls = results.reduce((n, b) => ({ generate: n.generate + (b.calls?.generate ?? 0), judge: n.judge + (b.calls?.judge ?? 0) }), { generate: 0, judge: 0 });
  console.log(`Summary: items ${items}; calls ${JSON.stringify(calls)}; total $${total.toFixed(6)}; per item $${items ? (total / items).toFixed(6) : 'n/a'}`);
  if (failed) process.exit(1);
}

main().catch((e) => { console.error((e as Error).message); process.exit(1); });
