// One-off probe (owner's live bot test, 19 Dec 2026): sends the 7 test-pack essays (and 2 controls, and each essay cut to its first
// 120 words) to the real Mishkat service through the bot's own grader, and prints levels and confidences only (no text, no key).
import { readFileSync } from 'fs';
import { mishkatGrader } from '../markingBot/grader';
import { gradeWithMishkat7b } from '../assessment/grading-engine/mishkat7b/client';
import type { ExamRec } from '../markingBot/types';

async function main() {
  const data = JSON.parse(readFileSync(process.argv[2], 'utf8')) as { question: string; papers: { paper: string; answer: string }[] };
  const exam: ExamRec = { id: 'probe', chatKey: 'probe', classId: 'c', name: 'probe', kind: 'essay', lang: 'ar', date: '2026-12-19', question: data.question, status: 'open', createdAt: new Date() };
  let conf = '';
  const g = mishkatGrader({ coldWaitMs: 240_000, grade: async (req) => { const r = await gradeWithMishkat7b(req, { timeoutMs: 60_000 }); conf = r.status === 'ok' ? r.criteria.map((c) => `${c.id}:${c.confidence.toFixed(2)}`).join(' ') : ''; return r; } });
  const cut = (s: string) => s.split(/\s+/).slice(0, 120).join(' ');
  const runs = [...data.papers.map((p) => ({ name: p.paper, answer: p.answer })), ...data.papers.slice(0, 7).map((p) => ({ name: `${p.paper} (first 120 words)`, answer: cut(p.answer) }))];
  for (const r of runs) {
    const t0 = Date.now();
    const m = await g.mark(exam, r.answer);
    if (m.status !== 'ok') { console.log(`${r.name}\tunavailable ${m.reason}`); continue; }
    const reasons = new Set(m.criteria.map((c) => c.reason)).size;
    console.log(`${r.name}\twords=${m.words}\t${m.points}/${m.max}\t${m.criteria.map((c) => `${c.id}=${c.points}`).join(' ')}\tflags=${m.flagReasons.join(',') || '-'}\t${m.engine}\t${Date.now() - t0}ms\tdistinctReasons=${reasons}\tconf ${conf}`);
  }
}
main().catch((e) => { console.error('probe failed', e instanceof Error ? e.message : e); process.exit(1); });
