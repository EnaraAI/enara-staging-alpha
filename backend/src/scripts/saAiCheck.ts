// Saudi pack PR 9: the one real AI call after AI was switched on for SA-RIYADH-DEMO (docs/saudi/SAUDI_PACK.md). Run only by
// .github/workflows/sa-ai-check.yml on a push to its own branch: one remedial-plan draft through lms-test's maintenance route, then
// the draft and the usage-ledger cost, as JSON (SA_OUT/ai-check.json) and in the log. lms-test.enara.app only (test.enara.app is
// frozen and never called). The token comes from the pipeline secret and is never printed. No retry: one call, one draft.
import fs from 'fs';
import path from 'path';

const SITE = 'https://lms-test.enara.app';

async function main() {
  const token = process.env.LMSTEST_MAINTENANCE_TOKEN;
  if (!token) throw new Error('LMSTEST_MAINTENANCE_TOKEN is not set');
  const out = process.env.SA_OUT ?? 'sa-ai-check';
  fs.mkdirSync(out, { recursive: true });
  const r = await fetch(`${SITE}/api/maintenance/saudi-ai-check`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(90_000) });
  const body = (await r.json().catch(() => ({}))) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  fs.writeFileSync(path.join(out, 'ai-check.json'), JSON.stringify(body, null, 2));
  console.log(`HTTP ${r.status}`);
  console.log(JSON.stringify(body, null, 2));
  if (!r.ok) process.exit(1);
  console.log(`Summary: drafted by ${body.draftedBy}; ledger rows ${body.ledger?.length ?? 0}; cost $${Number(body.costUsd ?? 0).toFixed(6)}`);
}

main().catch((e) => { console.error((e as Error).message); process.exit(1); });
