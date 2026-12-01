// Saudi pack PR 16: the one real Mishkat check on lms-test (src/maintenance/mishkatCheck.ts). 8 Arabic answers and 2 English ones go
// through the real grading path (v3b and Mishkat in parallel, then the merge) in the demo school, one request per answer (the
// function's time limit). The school's two AI-grading switches are always put back at the end. Run only by
// .github/workflows/sa-mishkat-check.yml on a push to its own branch. lms-test.enara.app only (test.enara.app is frozen and never
// called). The token comes from the pipeline secret and is never printed. No retry.
import fs from 'fs';
import path from 'path';

const SITE = 'https://lms-test.enara.app';
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function main() {
  const token = process.env.LMSTEST_MAINTENANCE_TOKEN;
  if (!token) throw new Error('LMSTEST_MAINTENANCE_TOKEN is not set');
  const out = process.env.SA_OUT ?? 'sa-mishkat-check';
  fs.mkdirSync(out, { recursive: true });
  const call = async (body: Json): Promise<{ status: number; body: Json }> => {
    const r = await fetch(`${SITE}/api/maintenance/saudi-mishkat-check`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(90_000) });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as Json };
  };

  const setup = await call({ action: 'setup', langs: ['ar', 'en'] });
  console.log(`setup: HTTP ${setup.status}`);
  console.log(JSON.stringify(setup.body, null, 2));
  if (setup.status !== 200) process.exit(1);
  const { run, previous, attempts, startedAt } = setup.body as { run: string; previous: Json; attempts: Json[]; startedAt: string };
  const results: Json = { setup: setup.body, grades: [], reports: {} };
  let failed = false;
  try {
    // Other server instances keep the school's switches for up to 30 s: wait them out before grading.
    await new Promise((r) => setTimeout(r, 35_000));
    for (const a of attempts) {
      const g = await call({ action: 'grade', attemptId: a.attemptId }).catch((e) => ({ status: 0, body: { error: String((e as Error).message) } }));
      console.log(`grade ${a.key} (${a.type}, ${a.quality}): HTTP ${g.status} ${JSON.stringify(g.body)}`);
      results.grades.push({ key: a.key, ...g });
      if (g.status !== 200) failed = true;
    }
    for (const lang of ['ar', 'en']) {
      const rep = await call({ action: 'report', lang, run, since: startedAt });
      console.log(`report ${lang}: HTTP ${rep.status}`);
      console.log(JSON.stringify(rep.body, null, 2));
      results.reports[lang] = rep.body;
      if (rep.status !== 200) failed = true;
    }
  } finally {
    const done = await call({ action: 'cleanup', previous });
    console.log(`cleanup: HTTP ${done.status} ${JSON.stringify(done.body)}`);
    results.cleanup = done.body;
    if (done.status !== 200) failed = true;
    fs.writeFileSync(path.join(out, 'mishkat-check.json'), JSON.stringify(results, null, 2));
  }

  // One line per answer: points, each criterion (points/max by who; v3b's points where Mishkat replaced them), flags, engine, Mishkat's time.
  console.log('\nSummary');
  for (const lang of ['ar', 'en']) {
    for (const x of (results.reports[lang]?.answers ?? []) as Json[]) {
      const crit = (x.criteria ?? []).map((c: Json) => `${c.code} ${c.points}/${c.max} ${c.scoredBy}${c.modelPoints !== undefined ? ` (v3b ${c.modelPoints})` : ''}${c.reason === 'mishkat_boundary' ? ' [boundary]' : c.reason === 'mishkat_higher_kept_v3b' ? ' [Mishkat higher, v3b kept]' : ''}`).join('; ');
      console.log(`${x.key} | ${x.type} | ${x.quality} | ${x.points}/${x.maxPoints} | ${crit} | flags ${(x.flagReasons ?? []).join(',') || '-'} | engine ${x.engine ?? '-'} | mishkat ${x.mishkat?.status ?? '-'}${x.mishkat?.reason ? `/${x.mishkat.reason}` : ''} ${x.mishkat?.ms ?? '-'} ms | ${x.gradingStatus}`);
    }
    const r = results.reports[lang];
    if (r) console.log(`${lang}: ledger calls ${r.calls}; cost $${Number(r.costUsd ?? 0).toFixed(6)}; per answer $${r.perAnswer === null ? 'n/a' : Number(r.perAnswer).toFixed(6)}`);
  }
  if (failed) process.exit(1);
}

main().catch((e) => { console.error((e as Error).message); process.exit(1); });
