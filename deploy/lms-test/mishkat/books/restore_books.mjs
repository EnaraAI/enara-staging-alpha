// Mishkat books (owner "start now", 1 Dec 2026): restore OCR misreadings in the book candidates with DeepSeek on lms-test (llm-compare,
// the same path as the earlier Mishkat data). The book text is edited and correct; OCR adds errors (dots, hamza seats, ة/ه, ى/ي, split
// words, stray marks). DeepSeek returns the printed text or null; a restoration is kept only when it stays close to the OCR (checked in
// build step). Book text stays in private Actions artifacts. lms-test only; the token is never printed.
import { readFileSync, writeFileSync } from 'node:fs';
const SITE = 'https://lms-test.enara.app';
const TOKEN = process.env.LMSTEST_MAINTENANCE_TOKEN;
if (!TOKEN) throw new Error('LMSTEST_MAINTENANCE_TOKEN is not set');
const [, , inFile, outFile] = process.argv;
const { candidates, stats } = JSON.parse(readFileSync(inFile, 'utf8'));
const SYS = 'You restore Arabic text that came from OCR of a printed Saudi school textbook (Modern Standard Arabic, professionally edited, so the original has no spelling or grammar errors). ' +
  'For each item, return the ORIGINAL printed text: fix only OCR misreadings (wrong dots, hamza seats, ة read as ه, ى read as ي, letters split or joined, stray symbols or digits, broken punctuation). ' +
  'Do not rephrase, do not add or remove words, do not complete cut sentences, and remove all diacritics (keep tanween fath on alif, e.g. كتابًا). ' +
  'If an item is not readable Arabic text (garbage, a table fragment, single letters), return null for it. ' +
  'Reply with JSON only: {"items":[{"id":"...","text":"the restored text or null"}]}';
const usage = { calls: 0, failed: 0, input: 0, output: 0 };
async function call(msg) {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(`${SITE}/api/maintenance/llm-compare`, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ system: SYS, messages: [{ role: 'user', content: msg }], max_tokens: 2000 }), signal: AbortSignal.timeout(120_000) }).catch(() => null);
    if (r && r.status === 200) { const j = await r.json().catch(() => ({})); if (j.ok) { usage.calls++; usage.input += j.usage?.input_tokens ?? 0; usage.output += j.usage?.output_tokens ?? 0; return j.text; } }
    await new Promise((x) => setTimeout(x, 4000 * (i + 1)));
  }
  usage.failed++; return null;
}
const parse = (t) => { try { return JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)).items ?? []; } catch { return []; } };
// passages and prompts only (vocabulary lines are kept as OCR, filtered by hunspell in the build step); long passages in batches of 3
const todo = candidates.filter((c) => c.kind !== 'vocab' && c.words <= 220);
const batches = []; let cur = [], len = 0;
for (const c of todo) { if (cur.length && (len + c.ocr.length > 2400 || cur.length >= 6)) { batches.push(cur); cur = []; len = 0; } cur.push(c); len += c.ocr.length; }
if (cur.length) batches.push(cur);
const restored = {}; let k = 0;
await Promise.all(Array.from({ length: 6 }, async () => {
  while (k < batches.length) {
    const b = batches[k++];
    const got = parse((await call(JSON.stringify({ items: b.map((c) => ({ id: c.id, text: c.ocr })) }))) ?? '');
    for (const c of b) { const g = got.find((x) => x.id === c.id); restored[c.id] = g && typeof g.text === 'string' ? g.text.trim() : null; }
    if (k % 50 === 0) console.log(`restored ${Object.keys(restored).length} of ${todo.length}`);
  }
}));
writeFileSync(outFile, JSON.stringify({ candidates: candidates.map((c) => ({ ...c, restored: restored[c.id] ?? null })), stats, usage }));
console.log(JSON.stringify({ candidates: candidates.length, sent: todo.length, batches: batches.length, restoredNonNull: Object.values(restored).filter(Boolean).length, usage }));
