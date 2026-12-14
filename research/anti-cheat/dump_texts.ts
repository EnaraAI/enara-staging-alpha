// Lists every text the embedding step must read, using the SHIPPED sentence splitter (backend/src/examIntegrity/mishkat/text.ts), so
// the accuracy test and the live detector cut answers the same way. Usage (from backend/):
//   npx tsx ../research/anti-cheat/dump_texts.ts <written.json> [<cheats.json> ...] <out texts.json>
// Output: {docs: string[], sents: string[]}: unique answer texts, and unique sentences (answers, questions, model answers, sources).
import { readFileSync, writeFileSync } from 'fs';
import { sentences } from '../../backend/src/examIntegrity/mishkat/text';

const args = process.argv.slice(2);
const out = args.pop()!;
const docs = new Set<string>();
const sents = new Set<string>();
type Cls = { question?: string; reference?: string | null; sourceText?: string | null; answers: { text: string }[] };
for (const f of args) {
  const data = JSON.parse(readFileSync(f, 'utf8')) as { classes?: Cls[]; copies?: { text: string }[] };
  for (const c of data.classes ?? []) {
    for (const a of c.answers) { docs.add(a.text); for (const s of sentences(a.text)) sents.add(s); }
    for (const t of [c.question, c.reference, c.sourceText]) if (t) for (const s of sentences(t)) sents.add(s);
  }
  for (const a of data.copies ?? []) { docs.add(a.text); for (const s of sentences(a.text)) sents.add(s); }
}
writeFileSync(out, JSON.stringify({ docs: [...docs], sents: [...sents] }));
console.log(`docs ${docs.size}, sentences ${sents.size}`);
