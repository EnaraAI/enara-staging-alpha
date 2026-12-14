// Blind second opinion for the anti-cheat accuracy test (docs/lms/ANTI_CHEAT_ACCURACY.md): DeepSeek (our tutor model on Modal,
// through the tutor relay; never Anthropic) reads two answers to the same question and says how they relate:
//   copied       one student copied the other (possibly with changes)
//   same_source  both copied or memorised the same outside text (web page, textbook passage), beyond the teacher's model answer
//   independent  written separately; the likeness is what the question and the subject's usual words lead to
// The file holds no labels (make_judge_jobs.py keeps them locally). Runs in GitHub Actions only (anticheat-judge-run.yml); the relay
// key is derived from LMSTEST_MAINTENANCE_TOKEN (HMAC-SHA256, label "tutor-llm/v1") and never printed. Spend guard as in
// gen_cheats.mjs: tokens priced at the server's upper bound, no new calls past AC_BUDGET_USD.
// Usage: node judge_pairs.mjs <judge_jobs.json> <out dir>
import { createHmac } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const [jobsFile, outDir] = process.argv.slice(2);
const RELAY = 'https://mohamedsaberelkholy--tutor-relay-web.us-east.modal.run/v1/chat/completions';
const MODEL = 'deepseek-ai/DeepSeek-V4.1-Flash-1017';
const ci = (process.env.LMSTEST_MAINTENANCE_TOKEN || '').trim();
if (ci.length < 32) { console.error('LMSTEST_MAINTENANCE_TOKEN missing'); process.exit(1); }
const KEY = createHmac('sha256', ci).update('tutor-llm/v1').digest('hex');
const PRICE_IN = Number(process.env.AC_PRICE_IN || 1), PRICE_OUT = Number(process.env.AC_PRICE_OUT || 4);
const BUDGET = Number(process.env.AC_BUDGET_USD || 1.2);
const CONC = Number(process.env.AC_CONCURRENCY || 8);
mkdirSync(outDir, { recursive: true });
const pairs = JSON.parse(readFileSync(jobsFile, 'utf8')).pairs.slice(0, Number(process.env.AC_LIMIT || 1e9));
const usage = { calls: 0, ok: 0, failed: 0, inTok: 0, outTok: 0 };
const cost = () => (usage.inTok * PRICE_IN + usage.outTok * PRICE_OUT) / 1e6;

const SYSTEM = `You are an experienced teacher checking two students' answers for copying. Both students are in the same class and answered the same question.
Decide which is most likely:
- "copied": one answer was copied from the other, possibly with some changes.
- "same_source": both were copied or memorised from the same outside text (a web page or textbook passage), going well beyond the teacher's model answer.
- "independent": written separately. Similar key terms, the standard expected answer, restating the question, or the same well-known facts in different words are normal and mean "independent".
Signs of copying: the same unusual wording or phrase order across several sentences; the same spelling, grammar or punctuation mistakes; the same unusual examples or details; the same structure where the question does not force it.
Judge only from the texts. Reply with one JSON object only: {"evidence": "<at most 25 words, in English>", "verdict": "copied" | "same_source" | "independent", "confidence": "high" | "medium" | "low"}`;

const prompt = (p) => `Question: ${p.question}
${p.reference ? `Teacher's model answer: ${p.reference}\n` : ''}
Answer 1:
"""${p.a}"""

Answer 2:
"""${p.b}"""`;

async function call(p) {
  const body = { model: MODEL, temperature: 0, reasoning_effort: 'none', max_tokens: 300, response_format: { type: 'json_object' },
    messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: prompt(p) }] };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(RELAY, { method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) });
      usage.calls++;
      if (!res.ok) { await new Promise((r) => setTimeout(r, 4000 * (attempt + 1))); continue; }
      const data = await res.json();
      usage.inTok += data.usage?.prompt_tokens ?? 0; usage.outTok += data.usage?.completion_tokens ?? 0;
      const txt = data.choices?.[0]?.message?.content ?? '';
      const m = /\{[\s\S]*\}/.exec(txt);
      let obj = null;
      try { obj = m ? JSON.parse(m[0]) : null; } catch { obj = null; }
      if (!obj || !['copied', 'same_source', 'independent'].includes(obj.verdict)) continue;
      return { id: p.id, verdict: obj.verdict, confidence: obj.confidence ?? null, evidence: String(obj.evidence ?? '').slice(0, 300) };
    } catch { await new Promise((r) => setTimeout(r, 3000)); }
  }
  return null;
}

const verdicts = []; const failed = [];
let next = 0; let stopped = false;
async function worker() {
  while (next < pairs.length) {
    if (cost() >= BUDGET) { stopped = true; return; }
    const p = pairs[next++];
    const r = await call(p);
    if (r) { usage.ok++; verdicts.push(r); } else { usage.failed++; failed.push(p.id); }
    if ((usage.ok + usage.failed) % 50 === 0) console.log(`${usage.ok + usage.failed}/${pairs.length} ok ${usage.ok} failed ${usage.failed} upper-bound $${cost().toFixed(3)}`);
  }
}
await Promise.all(Array.from({ length: CONC }, worker));
writeFileSync(`${outDir}/verdicts.json`, JSON.stringify({ verdicts, failed }));
writeFileSync(`${outDir}/usage.json`, JSON.stringify({ ...usage, upperBoundUsd: Number(cost().toFixed(4)), budget: BUDGET, stoppedAtBudget: stopped }, null, 1));
console.log(`done: ok ${usage.ok}, failed ${usage.failed}, tokens in ${usage.inTok} out ${usage.outTok}, upper-bound cost $${cost().toFixed(3)}${stopped ? ' (stopped at budget)' : ''}`);
