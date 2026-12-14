// Live check of the anticheat-embed service through the LMS server's own client (backend/src/examIntegrity/mishkat/embedClient.ts):
// the address and the derived key exactly as the server makes them, then
//   1. without a key: 401;
//   2. the 16 synthetic answers of backend/test/fixtures/similarityClass.texts.json: every vector matches the reference made with the
//      accuracy test's own code (make_sim_fixture.py) at cosine >= 0.999;
//   3. the real detector on those vectors (both languages switched on for the check): exactly the copied pair is flagged, high.
// Prints counts and pass/fail only; no key. Run from backend/:
//   MISHKAT_EMBED_ENDPOINT=<url> MAINTENANCE_CI_TOKEN=<token> npx tsx ../deploy/modal/anticheat-embed/check_live.ts
import { readFileSync } from 'fs';
import { join } from 'path';
import { embedConfig, httpEmbedClient } from '../../../backend/src/examIntegrity/mishkat/embedClient';
import { judgeGroups, similarityGroups } from '../../../backend/src/examIntegrity/mishkat/runSimilarity';
import { dot } from '../../../backend/src/examIntegrity/mishkat/similarity';

const FIX = join(__dirname, '../../../backend/test/fixtures');
const T = JSON.parse(readFileSync(join(FIX, 'similarityClass.texts.json'), 'utf8'));
const V = JSON.parse(readFileSync(join(FIX, 'similarityClass.vectors.json'), 'utf8')) as { vectors: Record<string, number[]> };

async function main() {
  const cfg = embedConfig();
  if (!cfg) throw new Error('MISHKAT_EMBED_ENDPOINT or the key is missing or not accepted');
  let failed = 0;
  const check = (ok: boolean, what: string) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

  const bad = await fetch(`${cfg.url}/embed`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ texts: ['x'] }) });
  check(bad.status === 401, `no key -> ${bad.status}`);

  const client = httpEmbedClient(cfg);
  const keys = (['en', 'ar'] as const).flatMap((l) => Object.keys(T[l].answers).map((s) => `${l}:${s}`));
  const t0 = Date.now();
  const vecs = await client.embed(keys.map((k) => { const [l, s] = k.split(':'); return T[l].answers[s]; }));
  const cold = Date.now() - t0;
  const cos = keys.map((k, i) => dot(vecs[i], V.vectors[k]));
  check(Math.min(...cos) >= 0.999, `16 vectors match the accuracy test's reference (lowest cosine ${Math.min(...cos).toFixed(5)}), first call ${cold} ms`);
  const t1 = Date.now();
  await client.embed(['one warm call']);
  console.log(`     warm call ${Date.now() - t1} ms`);

  for (const lang of ['en', 'ar'] as const) {
    const c = T[lang];
    const attempts = Object.entries(c.answers as Record<string, string>).map(([s, text]) => ({ id: `att-${s}`, studentId: s, assessmentId: 'A', answers: [{ questionId: 'q1', studentAnswer: text }] }));
    const groups = similarityGroups([{ id: 'q1', type: 'open-response', text: c.question, modelAnswer: c.modelAnswer }], attempts, { en: 'flag_teacher', ar: 'flag_teacher' });
    const hits = await judgeGroups(groups, client);
    const got = hits.map((h) => `${h.pair.studentA}-${h.pair.studentB}:${h.pair.strength}`).sort();
    check(got.length === 1 && got[0] === 's1-s8:high', `${lang}: flagged ${JSON.stringify(got)} (want only the copied pair s1-s8, high)`);
  }
  console.log(failed ? `LIVE CHECK FAILED (${failed})` : 'LIVE CHECK PASSED');
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.log(`LIVE CHECK FAILED: ${(e as Error).message}`); process.exit(1); });
