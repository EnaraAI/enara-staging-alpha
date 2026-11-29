// Knowledge tracing on lms-test (plan §7 PR 3): the backfill through lms-test's maintenance route, run by .github/workflows/kt-lmstest-ops.yml.
// --session-stats (gate 2 step 0): only reads the shape of real tutor sessions (medians and counts).
// 1. dry run with the report (counts, tagging coverage per subject, ledger size); 2. every page for real; 3. the report again.
// lms-test.enara.app only (test.enara.app is frozen and never called). The token comes from the pipeline secret and is never printed.
// Output: counts and subject names only, as JSON (KT_OPS_OUT/backfill.json) and a markdown table (KT_OPS_OUT/backfill.md).
import fs from 'fs';
import path from 'path';

const SITE = 'https://lms-test.enara.app';

async function call(body: Record<string, unknown>, route = 'kt-backfill') {
  const token = process.env.LMSTEST_MAINTENANCE_TOKEN;
  if (!token) throw new Error('LMSTEST_MAINTENANCE_TOKEN is not set');
  for (let attempt = 1; ; attempt += 1) {
    const r = await fetch(`${SITE}/api/maintenance/${route}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(65_000) }).catch(() => null);
    if (r?.ok) return (await r.json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    if (attempt >= 4) throw new Error(`${route} failed (HTTP ${r?.status ?? 0})`);
    await new Promise((res) => setTimeout(res, 5000 * attempt));
  }
}

function table(r: Record<string, any>): string { // eslint-disable-line @typescript-eslint/no-explicit-any
  const lines = ['| Subject | Items | With objective tags | Share |', '|---|---:|---:|---:|'];
  for (const c of [...(r.coverage?.bySubject ?? []), r.coverage?.overall].filter(Boolean)) lines.push(`| ${c.subject} | ${c.items} | ${c.tagged} | ${(c.share * 100).toFixed(1)}% |`);
  return lines.join('\n');
}

/** --session-stats: the shape of real tutor sessions on lms-test (read-only), for the simulation's schedule (gate 2 step 0). */
async function sessionStats(out: string) {
  const s = await call({ days: 90 }, 'kt-session-stats');
  fs.writeFileSync(path.join(out, 'session-stats.json'), JSON.stringify(s, null, 2));
  const md = [
    '## Real tutor sessions on lms-test (last 90 days, live students)',
    '',
    `- Sessions: ${s.sessions}; learners: ${s.learners} (${s.learnersWithTwoOrMoreSessions} with two or more sessions).`,
    `- Median per session: ${s.medianTutorTurnsPerSession} tutor turns, ${s.medianLearnerMessagesPerSession} learner messages, ${s.medianSessionMinutes} minutes.`,
    `- Median sessions per week: ${s.medianSessionsPerWeek}; median days between sessions: ${s.medianDaysBetweenSessions}.`,
    `- Enough data for the simulation's schedule: ${s.enoughData ? 'yes' : 'no (fallback: 10 turns, 3 sessions a week, 30 days)'}.`,
  ].join('\n');
  fs.writeFileSync(path.join(out, 'session-stats.md'), md);
  console.log(md);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`);
}

async function main() {
  const out = process.env.KT_OPS_OUT || path.join(process.cwd(), 'kt-ops');
  fs.mkdirSync(out, { recursive: true });
  if (process.argv.includes('--session-stats')) { await sessionStats(out); return; }
  const dry = await call({ dryRun: true, report: true, limit: 2000 });
  console.log('dry run', JSON.stringify({ learners: dry.learners, evidenceValid: dry.evidenceValid, evidenceToApply: dry.evidenceToApply, objectivesWithoutSubject: dry.objectivesWithoutSubject, nextAfter: Boolean(dry.nextAfter) }));
  const totals = { pages: 0, applied: 0, late: 0, invalidated: 0, skipped: 0 };
  let after: string | undefined;
  do {
    const page = await call({ dryRun: false, after, limit: 100 });
    totals.pages += 1; totals.applied += page.applied; totals.late += page.late; totals.invalidated += page.invalidated; totals.skipped += page.skipped;
    after = page.nextAfter ?? undefined;
  } while (after && totals.pages < 500);
  const final = await call({ dryRun: true, report: true, limit: 2000 });
  const report = { at: new Date().toISOString(), dryRun: dry, applied: totals, after: final };
  fs.writeFileSync(path.join(out, 'backfill.json'), JSON.stringify(report, null, 2));
  const md = [
    '## Knowledge tracing backfill on lms-test (kt-v1)',
    '',
    `- Dry run: ${dry.learners} learners, ${dry.evidenceValid} valid evidence rows, ${dry.evidenceToApply} to apply; ${dry.objectivesWithoutSubject} objectives without a subject.`,
    `- Applied: ${totals.applied} (late ${totals.late}, invalidated ${totals.invalidated}, skipped ${totals.skipped}) in ${totals.pages} pages.`,
    `- After: ${final.evidenceToApply} left to apply; ledger ${final.size?.ledgerRows ?? '?'} rows, state ${final.size?.stateRows ?? '?'} rows.`,
    '',
    '### Share of assessment items with objective tags, per subject',
    '',
    table(final),
  ].join('\n');
  fs.writeFileSync(path.join(out, 'backfill.md'), md);
  console.log(md);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`);
}

main().catch((e) => {
  console.error(String((e as Error).message));
  process.exit(1);
});
