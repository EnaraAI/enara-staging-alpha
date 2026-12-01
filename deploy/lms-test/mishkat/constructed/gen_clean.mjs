// Mishkat retrain (owner go, 1 Dec 2026; docs/tutor/MISHKAT_RETRAIN_PLAN.md step 1): CLEAN Modern Standard Arabic answers, the base for
// the injected-error data. Written by DeepSeek on lms-test (the same llm-compare path as the earlier Mishkat data), then a DeepSeek
// proofreading pass: an answer is kept only when the proofreader returns it unchanged. Constructed data: no learner wrote it.
// lms-test.enara.app only. The maintenance token comes from the pipeline secret and is never printed.
import { writeFileSync, mkdirSync } from 'node:fs';
const SITE = 'https://lms-test.enara.app';
const TOKEN = process.env.LMSTEST_MAINTENANCE_TOKEN;
if (!TOKEN) throw new Error('LMSTEST_MAINTENANCE_TOKEN is not set');
const N_ESSAY = Number(process.env.N_ESSAY ?? 380), N_SHORT = Number(process.env.N_SHORT ?? 380);
const SUBJECTS = ['لغتي (اللغة العربية)', 'العلوم', 'الدراسات الاجتماعية والمواطنة', 'التربية الصحية والبدنية', 'المهارات الحياتية والأسرية', 'التقنية الرقمية'];
const GRADES = ['الصف الرابع', 'الصف الخامس', 'الصف السادس', 'الصف الأول المتوسط', 'الصف الثاني المتوسط', 'الصف الثالث المتوسط'];
const ESSAY_LEN = ['80-110', '110-150', '150-200'], SHORT_LEN = ['8-15', '15-25', '25-40'];
const slots = [];
for (let i = 0; i < N_ESSAY; i++) slots.push({ id: `mkc-e-${String(i + 1).padStart(4, '0')}`, type: 'essay', subject: SUBJECTS[i % 6], grade: GRADES[Math.floor(i / 6) % 6], length: ESSAY_LEN[Math.floor(i / 36) % 3] });
for (let i = 0; i < N_SHORT; i++) slots.push({ id: `mkc-s-${String(i + 1).padStart(4, '0')}`, type: 'short_answer', subject: SUBJECTS[i % 6], grade: GRADES[Math.floor(i / 6) % 6], length: SHORT_LEN[Math.floor(i / 36) % 3] });

const SYS_WRITE = 'You write test data for an Arabic school-writing scorer: a question a teacher in a Saudi school would set, and a model answer written by a very good pupil. ' +
  'Everything is in correct Modern Standard Arabic (fusha). The answer must be PERFECTLY correct: every hamza in its right seat (أ إ آ ؤ ئ ء), taa marbuta (ة) and alif maqsura (ى) written correctly, correct case endings (المعلمون/المعلمين, كتابًا with tanween), gender agreement, and correct punctuation (، . ؟ ؛) with a full stop at the end of every sentence. ' +
  'No colloquial words at all. No diacritics except tanween fath where it is normally written (ـًا). Use the Saudi context (المملكة، مدينتي، مدرستي) where it fits. Each answer must have the requested length in words. Questions are self-contained. Vary topics; never repeat a question. ' +
  'Reply with JSON only: {"items":[{"id":"...","stem":"the question","answer":"the answer"}]}';
const SYS_PROOF = 'You are a strict proofreader of Modern Standard Arabic. For each text, return the text with EVERY error corrected: hamza seats, taa marbuta / haa, alif maqsura / yaa, case endings, gender and number agreement, colloquial words, and punctuation (every sentence ends with a full stop or question mark). Change nothing else: do not rephrase, do not add or remove diacritics, do not change correct words. If a text has no error, return it exactly as given. ' +
  'Reply with JSON only: {"items":[{"id":"...","text":"the corrected text","errors":0}]} where errors is the number of corrections you made.';

let usage = { input: 0, output: 0, calls: 0, failed: 0 };
async function call(sys, msg, maxTokens = 2000) {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(`${SITE}/api/maintenance/llm-compare`, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ system: sys, messages: [{ role: 'user', content: msg }], max_tokens: maxTokens }), signal: AbortSignal.timeout(120_000) }).catch(() => null);
    if (r && r.status === 200) {
      const j = await r.json().catch(() => ({}));
      if (j.ok) { usage.calls++; usage.input += j.usage?.input_tokens ?? 0; usage.output += j.usage?.output_tokens ?? 0; return j.text; }
    }
    await new Promise((x) => setTimeout(x, 5000 * (i + 1)));
  }
  usage.failed++;
  return null;
}
const parse = (t) => { try { const s = t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1); return JSON.parse(s).items ?? []; } catch { return []; } };
const words = (s) => s.trim().split(/\s+/).filter(Boolean).length;
const norm = (s) => s.replace(/[ً-ْـ]/g, '').replace(/\s+/g, ' ').trim();

async function pool(items, n, fn) {
  const out = []; let k = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (k < items.length) { const i = k++; out[i] = await fn(items[i], i); } }));
  return out;
}
const chunk = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

mkdirSync('out', { recursive: true });
const written = [];
const batches = chunk(slots, 3);
await pool(batches, 4, async (b, bi) => {
  const msg = 'Write one question and one model answer for each of these:\n' + b.map((c) => `- id ${c.id}: ${c.type === 'essay' ? 'an essay question (مقال قصير)' : 'a short-answer question (إجابة قصيرة)'}; subject ${c.subject}; ${c.grade}; answer length ${c.length} words.`).join('\n');
  const got = parse(await call(SYS_WRITE, msg) ?? '');
  for (const c of b) {
    const g = got.find((x) => x.id === c.id);
    if (g?.stem && g?.answer) written.push({ ...c, stem: String(g.stem).trim(), answer: String(g.answer).trim(), words: words(String(g.answer)) });
  }
  if (bi % 20 === 0) console.log(`written ${written.length} after batch ${bi + 1}/${batches.length}`);
});
console.log(`written: ${written.length} of ${slots.length}`);

const kept = [], dropped = { changed: 0, noReply: 0 };
await pool(chunk(written, 4), 4, async (b) => {
  const msg = 'Proofread these texts:\n' + JSON.stringify({ items: b.map((x) => ({ id: x.id, text: x.answer })) });
  const got = parse(await call(SYS_PROOF, msg) ?? '');
  for (const x of b) {
    const g = got.find((y) => y.id === x.id);
    if (!g || typeof g.text !== 'string') { dropped.noReply++; continue; }
    if (norm(g.text) === norm(x.answer)) kept.push({ ...x, proofread: 'unchanged' });
    else dropped.changed++;
  }
});
kept.sort((a, b) => a.id.localeCompare(b.id));
const record = (x) => ({ id: x.id, lang: 'ar', type: x.type, subject: x.subject, grade: x.grade, stem: x.stem, answer: x.answer, words: x.words, source: 'constructed', writer: 'deepseek', note: 'constructed clean base (no learner wrote it)' });
writeFileSync('out/clean-ar.json', JSON.stringify(kept.map(record), null, 1));
const summary = { slots: slots.length, written: written.length, kept: kept.length, dropped, byType: { essay: kept.filter((x) => x.type === 'essay').length, short_answer: kept.filter((x) => x.type === 'short_answer').length }, usage };
writeFileSync('out/clean-summary.json', JSON.stringify(summary, null, 1));
console.log(JSON.stringify(summary));
