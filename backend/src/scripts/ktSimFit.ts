// Knowledge tracing simulation: fit per-skill parameters from the ledgers of simulation runs (docs/specs/knowledge-tracing-fit-plan.md).
// SIMULATION ONLY. Reads ledger.json from two runs (seeds 1 and 2, made with ktSim.ts --dump-ledger), chooses the shrinkage k and
// the minimum evidence nMin by cross-seed held-out AUC (fit on one seed, score the other, both ways), then fits on both seeds
// pooled and writes params.json for ktSim.ts --params. Seed 3 is never read here (no leakage).
// Usage: npx tsx src/scripts/ktSimFit.ts <seed1-dir> <seed2-dir> <out-dir>
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { aucOf, fitRaw, logLikelihood, predict, type FitParams, type FitSequence } from '../services/kt/fit';
import { KT_DEFAULTS } from '../services/kt/params';

type Row = { l: string; k: string; t: number; s: number; c: number; h: number; f: string; g: number };
const skillOf = (id: string) => id.replace(/^(A0|A1|B)\./, '');

export function sequencesBySkill(rows: Row[]): Map<string, FitSequence[]> {
  const byPair = new Map<string, Row[]>();
  for (const r of rows) { const key = `${skillOf(r.k)}|${r.l}`; byPair.set(key, [...(byPair.get(key) ?? []), r]); }
  const out = new Map<string, FitSequence[]>();
  for (const [key, list] of byPair) {
    const skill = key.split('|')[0];
    const seq = list.sort((a, b) => a.t - b.t).map((r) => ({ at: r.t, score: r.s, confidence: r.c, support: r.h, guess: r.g }));
    out.set(skill, [...(out.get(skill) ?? []), seq]);
  }
  return out;
}

const shrink = (raw: FitParams, n: number, k: number, nMin: number): FitParams => {
  if (n < nMin) return { ...KT_DEFAULTS };
  const w = n / (n + k);
  return { L0: w * raw.L0 + (1 - w) * KT_DEFAULTS.L0, T: w * raw.T + (1 - w) * KT_DEFAULTS.T, S: w * raw.S + (1 - w) * KT_DEFAULTS.S, H: w * raw.H + (1 - w) * KT_DEFAULTS.H };
};
const count = (seqs: FitSequence[]) => seqs.reduce((a, s) => a + s.length, 0);

function main() {
  const [d1, d2, out] = process.argv.slice(2);
  if (!d1 || !d2 || !out) throw new Error('usage: ktSimFit.ts <seed1-dir> <seed2-dir> <out-dir>');
  const load = (d: string) => sequencesBySkill(JSON.parse(readFileSync(path.join(d, 'ledger.json'), 'utf8')) as Row[]);
  const seeds = [load(d1), load(d2)];
  const skills = [...new Set([...seeds[0].keys(), ...seeds[1].keys()])].sort();
  const t0 = Date.now();
  // Raw fits per training seed (the expensive step, done once).
  const raws = seeds.map((s) => new Map(skills.map((sk) => [sk, s.get(sk)?.length ? fitRaw(s.get(sk)!).params : { ...KT_DEFAULTS }])));
  console.log(`raw fits: ${Math.round((Date.now() - t0) / 1000)} s`);
  const KS = [20, 50, 100, 200, 500];
  const NMINS = [30, 100, 300];
  const cv: { k: number | null; nMin: number | null; auc: number; ll: number }[] = [];
  const score = (paramsFor: (sk: string, train: number) => FitParams) => {
    let pts: { predicted: number; correct: boolean }[] = []; let ll = 0; let n = 0;
    for (const [train, test] of [[0, 1], [1, 0]]) for (const sk of skills) {
      const seqs = seeds[test].get(sk) ?? []; if (!seqs.length) continue;
      const p = paramsFor(sk, train);
      pts = pts.concat(predict(seqs, p)); ll += logLikelihood(seqs, p); n += count(seqs);
    }
    return { auc: aucOf(pts) ?? 0, ll: ll / Math.max(1, n) };
  };
  cv.push({ k: null, nMin: null, ...score(() => ({ ...KT_DEFAULTS })) });
  for (const k of KS) for (const nMin of NMINS) cv.push({ k, nMin, ...score((sk, train) => shrink(raws[train].get(sk)!, count(seeds[train].get(sk) ?? []), k, nMin)) });
  const best = cv.filter((r) => r.k !== null).sort((a, b) => b.auc - a.auc || b.ll - a.ll)[0];
  // Final fit: both seeds pooled, chosen k and nMin.
  const params: Record<string, FitParams & { n: number; weight: number }> = {};
  for (const sk of skills) {
    const seqs = [...(seeds[0].get(sk) ?? []), ...(seeds[1].get(sk) ?? [])];
    const n = count(seqs);
    const raw = fitRaw(seqs).params;
    const p = shrink(raw, n, best.k!, best.nMin!);
    const r4 = (x: number) => Math.round(x * 10000) / 10000;
    params[sk] = { L0: r4(p.L0), T: r4(p.T), S: r4(p.S), H: r4(p.H), n, weight: n < best.nMin! ? 0 : r4(n / (n + best.k!)) };
  }
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, 'params.json'), JSON.stringify({ chosen: { k: best.k, nMin: best.nMin }, cv, params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, { L0: v.L0, T: v.T, S: v.S, H: v.H }])), detail: params }, null, 1));
  const md = [
    '## Per-skill fit (seeds 1-2 only)', '',
    `Chosen: shrinkage k = ${best.k}, minimum evidence ${best.nMin} answers (best cross-seed held-out AUC).`, '',
    '| k | nMin | held-out AUC | log-lik / answer |', '|---|---|---:|---:|',
    ...cv.map((r) => `| ${r.k ?? 'defaults'} | ${r.nMin ?? ''} | ${r.auc.toFixed(4)} | ${r.ll.toFixed(4)} |`), '',
    '| Skill | answers | L0 | T | S | H (days) |', '|---|---:|---:|---:|---:|---:|',
    ...Object.entries(params).map(([k, v]) => `| ${k} | ${v.n} | ${v.L0} | ${v.T} | ${v.S} | ${v.H} |`),
  ].join('\n');
  writeFileSync(path.join(out, 'fit.md'), md);
  console.log(md);
}
if (require.main === module) main();
