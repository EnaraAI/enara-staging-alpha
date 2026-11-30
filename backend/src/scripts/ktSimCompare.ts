// Learning-science methods (docs/specs/tutor-learning-science-plan.md): compare a method run with its baseline run. SIMULATION ONLY.
// Both runs use the same seed, so they have the same learners: the difference is paired (a bootstrap over learners resamples the
// same learners in both runs). Condition B only (ENARA + KT today vs ENARA + KT + the method).
//
// The "no harm" bar (Mohamed, 30 Nov 2026): under --effects none, a method passes when
//   - +30-day correctness is not lower (the interval of the difference is not entirely below 0),
//   - false mastery (shown as mastered, not due) is not higher (the interval is not entirely above 0),
//   - turns per newly mastered skill are at most 5% higher (point estimate),
//   - the share of turns on known skills is not higher (the interval is not entirely above 0).
// Usage: npx tsx src/scripts/ktSimCompare.ts --base d1,d2 --method d3,d4 [--label name] [--out dir]   (dirs hold runs.json)
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { rng } from './ktSim/hidden';
import { METRICS, type LearnerRun } from './ktSim/metrics';

export const COMPARE_METRICS = ['retention30', 'falseMasteryStatus', 'turnsPerMastered', 'turnsOnKnown', 'falseMastery', 'reviewShare'] as const;
export const TURNS_TOLERANCE = 0.05;

export interface Diff { base: number | null; method: number | null; diff: number | null; lo: number | null; hi: number | null; n: number }

/** The paired difference method - base for one metric, with a 95% bootstrap interval over learners. */
export function pairedDiff(base: LearnerRun[], method: LearnerRun[], fn: (rs: LearnerRun[]) => number | null, opts: { resamples?: number; seed?: number } = {}): Diff {
  const keys = [...new Set(base.map((r) => `${r.subject}|${r.learner}`))].filter((k) => method.some((r) => `${r.subject}|${r.learner}` === k));
  const by = (rs: LearnerRun[]) => { const m = new Map<string, LearnerRun[]>(); for (const r of rs) { const k = `${r.subject}|${r.learner}`; m.set(k, [...(m.get(k) ?? []), r]); } return m; };
  const bb = by(base); const mm = by(method);
  const b = fn(keys.flatMap((k) => bb.get(k) ?? [])); const m = fn(keys.flatMap((k) => mm.get(k) ?? []));
  if (b === null || m === null || !keys.length) return { base: b, method: m, diff: null, lo: null, hi: null, n: keys.length };
  const r = rng(opts.seed ?? 11);
  const vals: number[] = [];
  for (let i = 0; i < (opts.resamples ?? 500); i += 1) {
    const pick = Array.from({ length: keys.length }, () => keys[Math.floor(r() * keys.length)]);
    const x = fn(pick.flatMap((k) => bb.get(k) ?? [])); const y = fn(pick.flatMap((k) => mm.get(k) ?? []));
    if (x !== null && y !== null) vals.push(y - x);
  }
  vals.sort((p, q) => p - q);
  const q = (p: number) => vals[Math.min(vals.length - 1, Math.max(0, Math.floor(p * vals.length)))];
  return { base: b, method: m, diff: m - b, lo: vals.length ? q(0.025) : null, hi: vals.length ? q(0.975) : null, n: keys.length };
}

/** The no-harm checks on a set of paired differences. */
export function noHarm(d: Record<string, Diff>): { pass: boolean; checks: { metric: string; pass: boolean; why: string }[] } {
  const below = (x: Diff) => x.hi !== null && x.hi < 0;
  const above = (x: Diff) => x.lo !== null && x.lo > 0;
  const tpm = d.turnsPerMastered;
  const tpmRise = tpm.base && tpm.method !== null ? tpm.method / tpm.base - 1 : 0;
  const checks = [
    { metric: 'retention30', pass: !below(d.retention30), why: below(d.retention30) ? 'lower, interval below 0' : 'not lower' },
    { metric: 'falseMasteryStatus', pass: !above(d.falseMasteryStatus), why: above(d.falseMasteryStatus) ? 'higher, interval above 0' : 'not higher' },
    { metric: 'turnsPerMastered', pass: tpmRise <= TURNS_TOLERANCE, why: `${tpmRise >= 0 ? '+' : ''}${(tpmRise * 100).toFixed(1)}% (limit +${TURNS_TOLERANCE * 100}%)` },
    { metric: 'turnsOnKnown', pass: !above(d.turnsOnKnown), why: above(d.turnsOnKnown) ? 'higher, interval above 0' : 'not higher' },
  ];
  return { pass: checks.every((c) => c.pass), checks };
}

export function compare(base: LearnerRun[], method: LearnerRun[], kind: 'bkt' | 'continuous' = 'bkt') {
  const f = (rs: LearnerRun[]) => rs.filter((r) => r.condition === 'B' && r.kind === kind);
  const b = f(base); const m = f(method);
  const diffs = Object.fromEntries(COMPARE_METRICS.map((k) => [k, pairedDiff(b, m, METRICS[k].fn)])) as Record<string, Diff>;
  return { diffs, verdict: noHarm(diffs) };
}

const n3 = (x: number | null) => (x === null ? 'n/a' : x.toFixed(3));
const s3 = (x: number | null) => (x === null ? 'n/a' : `${x >= 0 ? '+' : ''}${x.toFixed(3)}`);
export function mdCompare(label: string, c: ReturnType<typeof compare>): string {
  return [
    `| ${label} | baseline (B) | with the method | difference [95% interval] |`, '|---|---:|---:|---|',
    ...COMPARE_METRICS.map((k) => { const d = c.diffs[k]; return `| ${METRICS[k].label} | ${n3(d.base)} | ${n3(d.method)} | ${s3(d.diff)} [${s3(d.lo)}, ${s3(d.hi)}] |`; }),
    '', `No-harm bar: **${c.verdict.pass ? 'PASS' : 'NOT PASSED'}**: ${c.verdict.checks.map((x) => `${x.metric} ${x.pass ? 'ok' : 'FAIL'} (${x.why})`).join('; ')}.`,
  ].join('\n');
}

function main() {
  const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
  const load = (dirs: string) => dirs.split(',').filter(Boolean).flatMap((d) => (JSON.parse(readFileSync(path.join(d, 'runs.json'), 'utf8')) as { runs: LearnerRun[] }).runs);
  const base = load(arg('base') ?? ''); const method = load(arg('method') ?? '');
  if (!base.length || !method.length) throw new Error('usage: ktSimCompare.ts --base d1,d2 --method d3,d4 [--label x] [--out dir]');
  const label = arg('label') ?? 'method';
  const out = { bkt: compare(base, method, 'bkt'), continuous: compare(base, method, 'continuous') };
  const md = [`## ${label}: BKT learners`, '', mdCompare(label, out.bkt), '', `## ${label}: continuous learners`, '', mdCompare(label, out.continuous)].join('\n');
  const dir = arg('out');
  if (dir) { mkdirSync(dir, { recursive: true }); writeFileSync(path.join(dir, 'compare.md'), md); writeFileSync(path.join(dir, 'compare.json'), JSON.stringify(out, null, 1)); }
  console.log(md);
}
if (require.main === module) main();
