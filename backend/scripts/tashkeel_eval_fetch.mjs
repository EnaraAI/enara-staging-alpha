// fushaTashkeel eval, the CI side (.github/workflows/tashkeel-eval.yml): asks the KSA lms-test server for one eval question at a time
// (POST /api/maintenance/tashkeel-eval, the server's own tutor-model settings; src/maintenance/tashkeelEval.ts) until 50 replies
// have a full Arabic sentence, and writes them for scripts/tashkeel_eval_score.py. The maintenance token comes from the environment
// (LMSTEST_MAINTENANCE_TOKEN, a repository secret) and is never printed.
// Usage: node scripts/tashkeel_eval_fetch.mjs tashkeel-sentences.json
import { writeFileSync } from 'node:fs';
import { SITE, assertSiteUrl } from '../../deploy/lms-test/lib.mjs';

const WANT = 50;
const out = process.argv[2] ?? 'tashkeel-sentences.json';
const token = process.env.LMSTEST_MAINTENANCE_TOKEN;
if (!token) { console.error('LMSTEST_MAINTENANCE_TOKEN is not set'); process.exit(1); }
const url = assertSiteUrl(`${SITE}/api/maintenance/tashkeel-eval`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ask(index) {
  // The served model scales to zero: the first questions may wait for it to load (a 502/504 or a cut connection is tried again).
  for (let attempt = 1; ; attempt++) {
    let status = 0; let json = null;
    try {
      const res = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ index }), redirect: 'manual', signal: AbortSignal.timeout(300_000) });
      status = res.status; json = await res.json().catch(() => null);
    } catch { status = 0; }
    if (status === 200 && json?.row) return json;
    const why = json?.error ? `HTTP ${status}: ${json.error}` : `HTTP ${status}`;
    if (![0, 429, 502, 503, 504].includes(status) || attempt >= 5) throw new Error(`question ${index}: ${why}`);
    console.log(`question ${index}: ${why}; again in 30 s (try ${attempt})`);
    await sleep(30_000);
  }
}

const rows = [];
let of = Infinity;
for (let index = 0; index < of && rows.length < WANT; index++) {
  const r = await ask(index);
  of = r.of;
  const row = r.row;
  console.log(`${index}. ${row.subject}: ${row.sentence ? 'ok' : 'no full Arabic sentence'} (${row.ms} ms, ${row.mainModel ? 'main model' : 'FALLBACK model'})`);
  if (row.sentence) rows.push({ n: rows.length + 1, ...row });
}
const SYM = /\d|[+×÷=−%٠-٩]/;
const arabicWords = rows.reduce((s, r) => s + r.sentence.split(' ').filter((w) => /[ء-ي]/.test(w)).length, 0);
const withNumbers = rows.filter((r) => SYM.test(r.sentence));
const summary = {
  model: rows.find((r) => r.mainModel)?.model ?? rows[0]?.model ?? null,
  sentences: rows.length, byMainModel: rows.filter((r) => r.mainModel).length, arabicWords,
  withNumbers: withNumbers.length, numbersReadForVoice: withNumbers.filter((r) => !SYM.test(r.voiced)).length,
  lowSentences: rows.filter((r) => r.low).length,
  meanCoverage: rows.length ? Math.round((rows.reduce((s, r) => s + r.coverage, 0) / rows.length) * 1000) / 1000 : null,
  medianMs: rows.length ? rows.map((r) => r.ms).sort((a, b) => a - b)[Math.floor(rows.length / 2)] : null,
};
writeFileSync(out, JSON.stringify({ summary, rows }, null, 2));
console.log(JSON.stringify(summary));
if (rows.length < WANT) { console.error(`only ${rows.length} sentences`); process.exit(1); }
