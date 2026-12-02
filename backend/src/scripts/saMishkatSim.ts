// Saudi pack PR 17: the Mishkat simulation on lms-test (src/maintenance/mishkatSim.ts). Reads a synthetic dataset (SA_DATA), sets up
// the simulated classes, grades every answer through the real path in batches of 30 at once (the end of a lesson) with a short pause
// between batches, then grades every `repeat: true` answer a second time in later batches. Stops early if the run's v3b spend passes
// the budget (SA_BUDGET_USD, default 3.5). The school's AI-grading switches are always put back. Run only by
// .github/workflows/sa-mishkat-sim.yml on a push to its own branch. lms-test.enara.app only (test.enara.app is frozen and never
// called). The token comes from the pipeline secret and is never printed; no answer text is printed.
import fs from 'fs';
import path from 'path';

const SITE = 'https://lms-test.enara.app';
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Dataset {
  classes: { key: string; label: string; questions: { id: string; type: 'essay' | 'short_answer'; text: string }[] }[];
  students: { id: string; classKey: string }[];
  answers: { id: string; studentId: string; classKey: string; questionId: string; text: string; repeat?: boolean }[];
}

const BATCH = Number(process.env.SA_BATCH ?? 30);
const PAUSE_MS = Number(process.env.SA_PAUSE_MS ?? 20_000);
const BUDGET = Number(process.env.SA_BUDGET_USD ?? 3.5);

/** Problems with the dataset, in plain words. */
export function checkDataset(d: Dataset, expectAnswers: number, expectRepeats: number): string[] {
  const p: string[] = [];
  const q = new Map(d.classes.flatMap((c) => c.questions.map((x) => [`${c.key}:${x.id}`, x])));
  const st = new Map(d.students.map((s) => [s.id, s]));
  if (d.answers.length !== expectAnswers) p.push(`answers: ${d.answers.length}, expected ${expectAnswers}`);
  const rep = d.answers.filter((a) => a.repeat === true).length;
  if (rep !== expectRepeats) p.push(`repeats: ${rep}, expected ${expectRepeats}`);
  if (new Set(d.answers.map((a) => a.id)).size !== d.answers.length) p.push('answer ids are not unique');
  for (const a of d.answers) {
    if (!q.has(`${a.classKey}:${a.questionId}`)) p.push(`answer ${a.id}: question ${a.questionId} not in class ${a.classKey}`);
    if (st.get(a.studentId)?.classKey !== a.classKey) p.push(`answer ${a.id}: student ${a.studentId} not in class ${a.classKey}`);
    if (typeof a.text !== 'string' || !a.text.trim()) p.push(`answer ${a.id}: empty`);
  }
  return p.slice(0, 20);
}

const pct = (xs: number[], p: number) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };

/** The short summary of the records. */
export function summarise(records: Json[]) {
  const ok = records.filter((r) => r.http === 200 && !r.error);
  const ms = ok.map((r) => r.mishkat?.ms).filter((x): x is number => typeof x === 'number');
  const req = ok.map((r) => r.requestMs).filter((x): x is number => typeof x === 'number');
  const count = (f: (r: Json) => boolean) => ok.filter(f).length;
  const flagCounts: Record<string, number> = {};
  for (const r of ok) for (const f of r.flagReasons ?? []) flagCounts[f] = (flagCounts[f] ?? 0) + 1;
  const byClass: Record<string, Json> = {};
  for (const r of ok.filter((x) => x.pass === 1)) {
    const c = (byClass[r.classKey] ??= { n: 0, points: 0, max: 0, flagged: 0, lowered: 0, keptHigher: 0 });
    c.n++; c.points += r.points ?? 0; c.max += r.maxPoints ?? 0; if (r.flagged) c.flagged++;
    if ((r.criteria ?? []).some((k: Json) => k.scoredBy === 'mishkat' && k.modelPoints !== undefined && k.points < k.modelPoints)) c.lowered++;
    if ((r.criteria ?? []).some((k: Json) => k.reason === 'mishkat_higher_kept_v3b')) c.keptHigher++;
  }
  for (const c of Object.values(byClass)) c.percent = c.max ? Math.round((1000 * c.points) / c.max) / 10 : null;
  // Stability: the same answer graded twice.
  const p1 = new Map(ok.filter((r) => r.pass === 1).map((r) => [r.answerId, r]));
  const pairs = ok.filter((r) => r.pass === 2 && p1.has(r.answerId)).map((r) => [p1.get(r.answerId)!, r]);
  const sameTotal = pairs.filter(([a, b]) => a.points === b.points).length;
  const critPairs = pairs.flatMap(([a, b]) => (a.criteria ?? []).map((c: Json) => [c.points, (b.criteria ?? []).find((d: Json) => d.code === c.code)?.points]));
  const cost = ok.reduce((n, r) => n + (r.ledger?.costUsd ?? 0), 0);
  return {
    gradings: records.length, ok: ok.length, failedRequests: records.length - ok.length,
    outcomes: ok.reduce((m: Json, r) => ({ ...m, [r.outcome]: (m[r.outcome] ?? 0) + 1 }), {}),
    sentToTeacher: { count: count((r) => r.flagged), share: ok.length ? Math.round((1000 * count((r) => r.flagged)) / ok.length) / 10 : null }, flags: flagCounts,
    mishkat: { ok: count((r) => r.mishkat?.status === 'ok'), timeout: count((r) => r.mishkat?.status === 'timeout'), unavailable: count((r) => r.mishkat?.status === 'unavailable'), notAsked: count((r) => r.mishkat?.status === 'not_asked'),
      versions: [...new Set(ok.map((r) => r.mishkat?.version).filter(Boolean))], ms: { p50: pct(ms, 50), p95: pct(ms, 95), max: ms.length ? Math.max(...ms) : null } },
    requestMs: { p50: pct(req, 50), p95: pct(req, 95), max: req.length ? Math.max(...req) : null },
    criteria: { mishkatScored: ok.reduce((n, r) => n + (r.criteria ?? []).filter((c: Json) => c.scoredBy === 'mishkat').length, 0),
      mishkatLowered: ok.reduce((n, r) => n + (r.criteria ?? []).filter((c: Json) => c.scoredBy === 'mishkat' && c.modelPoints !== undefined && c.points < c.modelPoints).length, 0),
      keptHigher: ok.reduce((n, r) => n + (r.criteria ?? []).filter((c: Json) => c.reason === 'mishkat_higher_kept_v3b').length, 0),
      boundary: ok.reduce((n, r) => n + (r.criteria ?? []).filter((c: Json) => c.reason === 'mishkat_boundary').length, 0) },
    byClass,
    stability: { pairs: pairs.length, sameTotal, criteria: critPairs.length, sameCriterion: critPairs.filter(([a, b]) => a === b).length },
    costUsd: { total: cost, perGrading: ok.length ? cost / ok.length : null },
  };
}

/** One row per grading: the final points and v3b's own points (its score wherever Mishkat replaced a criterion), for comparison with
 *  independent marks. No answer text. */
export function perAnswerCsv(records: Json[]): string {
  const head = 'answerId,pass,classKey,questionId,type,http,outcome,grader,engine,finalPoints,v3bPoints,maxPoints,mishkat,mishkatReason,mishkatMs,flags,criteria';
  const rows = records.map((r) => {
    const crit = (r.criteria ?? []) as Json[];
    const v3b = crit.length ? crit.reduce((n, c) => n + Number(c.modelPoints ?? c.points ?? 0), 0) : '';
    const detail = crit.map((c) => `${c.code}=${c.points}${c.modelPoints !== undefined ? `(v3b ${c.modelPoints})` : ''}/${c.max}@${c.scoredBy}`).join(' ');
    return [r.answerId, r.pass, r.classKey, r.questionId ?? '', r.type ?? '', r.http, r.outcome ?? '', r.grader ?? '', r.engine ?? '', r.points ?? '', v3b, r.maxPoints ?? '', r.mishkat?.status ?? '', r.mishkat?.reason ?? '', r.mishkat?.ms ?? '', (r.flagReasons ?? []).join(' '), detail]
      .map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',');
  });
  return [head, ...rows].join('\n') + '\n';
}

async function main() {
  const token = process.env.LMSTEST_MAINTENANCE_TOKEN;
  if (!token) throw new Error('LMSTEST_MAINTENANCE_TOKEN is not set');
  const data = JSON.parse(fs.readFileSync(process.env.SA_DATA ?? 'mishkat-sim-dataset.json', 'utf8')) as Dataset;
  const problems = checkDataset(data, Number(process.env.SA_EXPECT_ANSWERS ?? 360), Number(process.env.SA_EXPECT_REPEATS ?? 40));
  if (problems.length) { console.error(`dataset: ${problems.join('; ')}`); process.exit(1); }
  const out = process.env.SA_OUT ?? 'sa-mishkat-sim';
  fs.mkdirSync(out, { recursive: true });
  const call = async (body: Json, timeoutMs = 90_000): Promise<{ status: number; body: Json; clientMs: number }> => {
    const t = Date.now();
    try {
      const r = await fetch(`${SITE}/api/maintenance/saudi-mishkat-sim`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
      return { status: r.status, body: (await r.json().catch(() => ({}))) as Json, clientMs: Date.now() - t };
    } catch (e) { return { status: 0, body: { error: String((e as Error).message).slice(0, 200) }, clientMs: Date.now() - t }; }
  };

  // SA_ERRORS_ONLY=1: read why the runs in SA_PREV_RUNS failed (read only), grade nothing, change nothing.
  if (process.env.SA_ERRORS_ONLY === '1') {
    const errors: Json = {};
    for (const r of (process.env.SA_PREV_RUNS ?? '').split(',').map((x) => x.trim()).filter((x) => /^\d{14}$/.test(x))) {
      const e = await call({ action: 'sim-errors', run: r });
      errors[r] = e.status === 200 ? e.body : { http: e.status, error: e.body.error };
      console.log(`errors for run ${r}: ${JSON.stringify(errors[r])}`);
    }
    fs.writeFileSync(path.join(out, 'mishkat-sim-errors.json'), JSON.stringify(errors, null, 2));
    return;
  }
  const run = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  const setup = await call({ action: 'sim-setup', run, classes: data.classes, students: data.students.map((s) => ({ id: s.id, classKey: s.classKey })) });
  console.log(`setup: HTTP ${setup.status} ${JSON.stringify(setup.body)}`);
  if (setup.status !== 200) process.exit(1);
  const previous = setup.body.previous as Json;
  const results: Json = { run, startedAt: setup.body.startedAt, setup: setup.body, batches: [], records: [] as Json[] };
  let stopped: string | null = null;
  try {
    await new Promise((r) => setTimeout(r, 35_000)); // other server instances keep the school's switches for up to 30 s
    // Mishkat7B scales to zero and a cold start takes 2.5-3 minutes: GET /health (no token; it starts a container) until it answers.
    const warmUrl = process.env.SA_WARM_URL;
    if (warmUrl) {
      const t0 = Date.now();
      let up = false;
      while (!up && Date.now() - t0 < 6 * 60_000) {
        up = await fetch(warmUrl, { signal: AbortSignal.timeout(60_000) }).then((r) => r.ok, () => false);
        if (!up) await new Promise((r) => setTimeout(r, 10_000));
      }
      results.warm = { up, ms: Date.now() - t0 };
      console.log(`Mishkat7B warm-up: ${up ? 'up' : 'NOT up'} after ${Math.round((Date.now() - t0) / 1000)} s`);
    }
    // Pass 1: every answer, class by class (each batch is the end of one lesson); pass 2: the repeats, in later batches.
    const order = [...data.classes.map((c) => c.key)];
    const pass1 = order.flatMap((k) => data.answers.filter((a) => a.classKey === k)).map((a) => ({ a, pass: 1 }));
    const pass2 = data.answers.filter((a) => a.repeat === true).map((a) => ({ a, pass: 2 }));
    const jobs = [...pass1, ...pass2];
    for (let i = 0; i < jobs.length; i += BATCH) {
      const batch = jobs.slice(i, i + BATCH);
      const t = Date.now();
      const res = await Promise.all(batch.map(({ a, pass }) => call({ action: 'sim-grade', run, classKey: a.classKey, answerId: a.id, questionId: a.questionId, studentId: a.studentId, text: a.text, pass })
        .then((r) => ({ http: r.status, clientMs: r.clientMs, ...(r.status === 200 ? r.body : { answerId: a.id, pass, classKey: a.classKey, error: r.body.error ?? 'request failed' }) }))));
      results.records.push(...res);
      const spend = await call({ action: 'sim-spend', run });
      const n = results.batches.length + 1;
      results.batches.push({ n, pass: batch[0].pass, size: batch.length, wallMs: Date.now() - t, failed: res.filter((r) => r.http !== 200).length,
        mishkatTimeouts: res.filter((r: Json) => r.mishkat?.status === 'timeout').length, spend: spend.body });
      console.log(`batch ${n} (pass ${batch[0].pass}, ${batch.length}): ${Date.now() - t} ms; failed ${res.filter((r) => r.http !== 200).length}; Mishkat timeouts ${res.filter((r: Json) => r.mishkat?.status === 'timeout').length}; spend so far $${Number(spend.body.costUsd ?? 0).toFixed(4)}`);
      if (Number(spend.body.costUsd ?? 0) > BUDGET) { stopped = `budget $${BUDGET} reached after batch ${n}`; break; }
      if (i + BATCH < jobs.length) await new Promise((r) => setTimeout(r, PAUSE_MS));
    }
  } finally {
    const done = await call({ action: 'cleanup', previous });
    console.log(`cleanup: HTTP ${done.status} ${JSON.stringify(done.body)}`);
    results.cleanup = done.body;
    results.stopped = stopped;
    const spend = await call({ action: 'sim-spend', run });
    results.spend = spend.body;
    results.summary = summarise(results.records);
    // Gradings where every v3b call succeeded and a grader answered (no model_error), summarised on their own.
    results.cleanSummary = summarise(results.records.filter((r: Json) => !r.error && r.grader !== 'none' && !(r.flagReasons ?? []).includes('model_error')));
    // Why model calls failed (codes and counts), for this run and for any earlier run named in SA_PREV_RUNS.
    results.errors = {} as Json;
    for (const r of [run, ...(process.env.SA_PREV_RUNS ?? '').split(',').map((x) => x.trim()).filter((x) => /^\d{14}$/.test(x))]) {
      const e = await call({ action: 'sim-errors', run: r });
      results.errors[r] = e.status === 200 ? e.body : { http: e.status, error: e.body.error };
      console.log(`errors for run ${r}: ${JSON.stringify(results.errors[r])}`);
    }
    fs.writeFileSync(path.join(out, 'mishkat-sim-answers.csv'), perAnswerCsv(results.records));
    fs.writeFileSync(path.join(out, 'mishkat-sim-results.json'), JSON.stringify(results, null, 2));
    console.log(`\nSummary ${JSON.stringify(results.summary, null, 2)}`);
    console.log(`Ledger spend for the run: ${JSON.stringify(spend.body)}${stopped ? `; stopped: ${stopped}` : ''}`);
    if (done.status !== 200) process.exitCode = 1;
  }
}

if (/saMishkatSim\.ts$/.test(process.argv[1] ?? '')) main().catch((e) => { console.error((e as Error).message); process.exit(1); });
