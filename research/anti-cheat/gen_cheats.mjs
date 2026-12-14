// Synthetic copying cases for the anti-cheat accuracy test (docs/lms/ANTI_CHEAT_ACCURACY.md). For each job (make_jobs.py), DeepSeek
// (our tutor model on Modal, through the tutor relay; never Anthropic) writes four versions of the classmate's answer as a copier would:
//   light       small changes: a few synonyms, a little word order; most wording kept (lazy copying)
//   paraphrase  same ideas in the same order, every sentence reworded
//   heavy       disguised: ideas reordered, sentences merged or split, new vocabulary, one detail added and one dropped
//   blend       the copier's own answer mixed with the classmate's main ideas (about half from the classmate)
// Runs in GitHub Actions only (workflow anticheat-gen-run.yml): the relay key is derived from LMSTEST_MAINTENANCE_TOKEN
// (HMAC-SHA256, label "tutor-llm/v1", docs/lms/MODAL_MOVE.md) and never printed. Spend guard: tokens are counted from each reply and
// priced at the server's cautious upper bound ($1 in / $4 out per million, llmProvider.ts) unless AC_PRICE_IN/_OUT are given; the run
// stops starting new jobs at AC_BUDGET_USD (default 2.0).
// AC_LIMIT: only the first N jobs not yet done (a small first run to check the output).
// Usage: node gen_cheats.mjs <jobs.json> <out dir>
import { createHmac } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';

const [jobsFile, outDir] = process.argv.slice(2);
const RELAY = 'https://mohamedsaberelkholy--tutor-relay-web.us-east.modal.run/v1/chat/completions';
const MODEL = 'deepseek-ai/DeepSeek-V4.1-Flash-1017';
const ci = (process.env.LMSTEST_MAINTENANCE_TOKEN || '').trim();
if (ci.length < 32) { console.error('LMSTEST_MAINTENANCE_TOKEN missing'); process.exit(1); }
const KEY = createHmac('sha256', ci).update('tutor-llm/v1').digest('hex');
const PRICE_IN = Number(process.env.AC_PRICE_IN || 1), PRICE_OUT = Number(process.env.AC_PRICE_OUT || 4);
const BUDGET = Number(process.env.AC_BUDGET_USD || 2.0);
const CONC = Number(process.env.AC_CONCURRENCY || 6);
mkdirSync(outDir, { recursive: true });
const outFile = `${outDir}/copies.json`;
const prev = existsSync(outFile) ? JSON.parse(readFileSync(outFile, 'utf8')) : { copies: [], failed: [] };
const done = new Set(prev.copies.map((c) => c.jobId));
const jobs = JSON.parse(readFileSync(jobsFile, 'utf8')).jobs.filter((j) => !done.has(j.id)).slice(0, Number(process.env.AC_LIMIT || 1e9));
const usage = { calls: 0, ok: 0, failed: 0, inTok: 0, outTok: 0 };
const cost = () => (usage.inTok * PRICE_IN + usage.outTok * PRICE_OUT) / 1e6;

const REASONING_OFF = [{ reasoning_effort: 'none' }, { chat_template_kwargs: { thinking: false, enable_thinking: false } }, {}];
let reasoningMode = 0;

const SYSTEM = `You help build a test set for a school plagiarism detector. You play a student who copied a classmate's answer and tries to hide it.
Rules:
- Write in the SAME language as the classmate's answer (Arabic stays Arabic, English stays English).
- Write like a school student, not like a professional writer. Keep about the same level of correctness as the original: if it has spelling mistakes, missing hamzas, informal words or simple grammar, keep a similar amount. Do not polish it.
- Keep each version about the same length as the original (within 20%).
- Output one JSON object only, with the keys "light", "paraphrase", "heavy", "blend" (strings). No commentary.`;

function prompt(j) {
  return `Question: ${j.question}

The classmate's answer (the one being copied):
"""${j.sourceText}"""

Your own honest answer (what you would have written yourself):
"""${j.copierText}"""

Write four versions of YOUR copied answer:
- "light": the classmate's answer with small changes: replace a few words with synonyms, change a little word order, maybe add or drop a short phrase. Most of the wording stays.
- "paraphrase": the same ideas in the same order, but reword every sentence (different words and sentence structure) so it does not look copied.
- "heavy": hide the copying as much as you can: change the order of the ideas, merge or split sentences, use different vocabulary and structure, add one small detail of your own and drop a minor one. Keep the main ideas.
- "blend": combine the classmate's main ideas with your own answer, in your own words; about half of the content comes from the classmate.`;
}

async function call(j) {
  // Reasoning off (as llmProvider.ts does): otherwise the reply's text comes back empty. Spellings tried in turn on a 400.
  const body = { model: MODEL, temperature: 0.8, ...REASONING_OFF[reasoningMode], max_tokens: j.kind === 'essay' ? 3200 : 900, response_format: { type: 'json_object' },
    messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: prompt(j) }] };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(RELAY, { method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(180_000) });
      usage.calls++;
      if (res.status === 400 && reasoningMode < REASONING_OFF.length - 1) { reasoningMode++; Object.assign(body, REASONING_OFF[reasoningMode]); delete body.reasoning_effort; if (reasoningMode === 2) delete body.chat_template_kwargs; attempt--; continue; }
      if (!res.ok) { await new Promise((r) => setTimeout(r, 4000 * (attempt + 1))); continue; }
      const data = await res.json();
      usage.inTok += data.usage?.prompt_tokens ?? 0; usage.outTok += data.usage?.completion_tokens ?? 0;
      const txt = data.choices?.[0]?.message?.content ?? '';
      const m = /\{[\s\S]*\}/.exec(txt);
      let obj = null;
      try { obj = m ? JSON.parse(m[0]) : null; } catch { obj = null; }
      if (debug.length < 6) debug.push({ job: j.id, finish: data.choices?.[0]?.finish_reason ?? null, keys: obj ? Object.keys(obj) : null, head: txt.slice(0, 400) });
      const vs = ['light', 'paraphrase', 'heavy', 'blend'];
      if (!obj || !vs.every((v) => typeof obj[v] === 'string' && obj[v].trim().length > 2)) continue;
      const ar = (t) => (t.match(/[؀-ۿ]/g) || []).length > (t.match(/[A-Za-z]/g) || []).length;
      if (!vs.every((v) => ar(obj[v]) === (j.lang === 'ar'))) continue; // wrong language: retry
      return vs.map((v) => ({ jobId: j.id, level: v, text: obj[v].trim() }));
    } catch { await new Promise((r) => setTimeout(r, 3000)); }
  }
  return null;
}

const copies = prev.copies; const failed = prev.failed;
const debug = [];
let next = 0; let stopped = false;
async function worker() {
  while (next < jobs.length) {
    if (cost() >= BUDGET) { stopped = true; return; }
    const j = jobs[next++];
    const r = await call(j);
    if (r) { usage.ok++; copies.push(...r); } else { usage.failed++; failed.push(j.id); }
    if ((usage.ok + usage.failed) % 25 === 0) {
      console.log(`${usage.ok + usage.failed}/${jobs.length} ok ${usage.ok} failed ${usage.failed} tokens in ${usage.inTok} out ${usage.outTok} upper-bound $${cost().toFixed(3)}`);
      writeFileSync(outFile, JSON.stringify({ copies, failed }));
    }
  }
}
await Promise.all(Array.from({ length: CONC }, worker));
writeFileSync(outFile, JSON.stringify({ copies, failed }));
writeFileSync(`${outDir}/debug.json`, JSON.stringify(debug, null, 1));
writeFileSync(`${outDir}/usage.json`, JSON.stringify({ ...usage, upperBoundUsd: Number(cost().toFixed(4)), priceIn: PRICE_IN, priceOut: PRICE_OUT, budget: BUDGET, stoppedAtBudget: stopped }, null, 1));
console.log(`done: ok ${usage.ok}, failed ${usage.failed}, copies ${copies.length}, tokens in ${usage.inTok} out ${usage.outTok}, upper-bound cost $${cost().toFixed(3)}${stopped ? ' (stopped at budget)' : ''}`);
