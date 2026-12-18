// Outcome map operations on lms-test (docs/tutor/OUTCOME_MAP_PLAN.md), run by .github/workflows/outcome-map-ops.yml on a push to
// claude/tutor-outcome-map-ops. Reads the steps in ops/outcome-map-steps.json and calls lms-test's maintenance routes with the
// pipeline's token (never printed). lms-test.enara.app only; test.enara.app is frozen and never called. Only the outcome map's own
// routes and the method picker's report are allowed. Output: counts only, written to ops/outcome-map-result.json.
import { readFileSync, writeFileSync } from 'node:fs';

const SITE = 'https://lms-test.enara.app';
const ALLOWED: Record<string, 'GET' | 'POST'> = {
  'outcome-map/run': 'POST',
  'outcome-map/report': 'GET',
  'outcome-map/qmatrix': 'POST',
  'outcome-map/objectives': 'GET',
  'method-bandit/report': 'GET',
  'prediction/report': 'GET',
};

async function main() {
  const token = process.env.LMSTEST_MAINTENANCE_TOKEN;
  if (!token) throw new Error('LMSTEST_MAINTENANCE_TOKEN is not set');
  const stepsPath = process.argv[2] ?? '../ops/outcome-map-steps.json';
  const outPath = process.argv[3] ?? '../ops/outcome-map-result.json';
  const steps = JSON.parse(readFileSync(stepsPath, 'utf8')) as { route: string; body?: Record<string, unknown> }[];
  const results: unknown[] = [];
  for (const s of steps) {
    const method = ALLOWED[s.route];
    if (!method) { results.push({ route: s.route, error: 'route not allowed' }); continue; }
    const started = Date.now();
    const r = await fetch(`${SITE}/api/maintenance/${s.route}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: method === 'POST' ? JSON.stringify(s.body ?? {}) : undefined,
      signal: AbortSignal.timeout(280_000),
    }).catch((e: Error) => ({ ok: false, status: 0, text: async () => e.name }) as unknown as Response);
    const text = await r.text();
    let json: unknown = null;
    try { json = JSON.parse(text); } catch { json = { nonJson: text.slice(0, 300) }; }
    results.push({ route: s.route, body: s.body ?? null, status: r.status, ms: Date.now() - started, result: json });
    console.log(`${s.route}: HTTP ${r.status} in ${Date.now() - started} ms`);
  }
  writeFileSync(outPath, JSON.stringify({ at: new Date().toISOString(), results }, null, 2) + '\n');
}

main().catch((e) => { console.error(e instanceof Error ? e.message : 'failed'); process.exit(1); });
