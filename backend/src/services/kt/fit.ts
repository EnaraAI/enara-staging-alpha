// Knowledge tracing: per-skill parameter fitting (docs/specs/knowledge-tracing-fit-plan.md). PURE: callers pass a skill's evidence
// sequences (one per learner, in time order); the result is the maximum-likelihood L0, T, S, H on a grid with one refinement,
// shrunk toward the defaults by the amount of evidence. G is not fitted: it comes from each item's format (stored on every row).
import { createHash } from 'crypto';
import { applyEvidence, type SkillState } from './engine';
import { KT_BOUNDS, KT_DEFAULTS } from './params';

export interface FitAnswer { at: number; score: number; confidence: number; support: number; guess: number }
export type FitSequence = FitAnswer[];
export interface FitParams { L0: number; T: number; S: number; H: number }
export interface FitResult { params: FitParams; raw: FitParams | null; n: number; weight: number; logLik: number | null }

const clampP = (x: number) => Math.min(1 - 1e-6, Math.max(1e-6, x));

/** Predictions for every answer of the sequences under one parameter set (the engine's chance of a right answer before each). */
export function predict(seqs: FitSequence[], p: FitParams): { predicted: number; correct: boolean }[] {
  const out: { predicted: number; correct: boolean }[] = [];
  for (const seq of seqs) {
    let state: SkillState | null = null;
    for (const a of seq) {
      const r = applyEvidence(state, { L0: p.L0, T: p.T, S: p.S, H: p.H }, { at: new Date(a.at), score: a.score, confidence: a.confidence, support: a.support, formatGuess: a.guess }, [], { sticky: false });
      const G = Math.min(a.guess + (1 - a.guess) * Math.min(1, Math.max(0, a.support)), 1 - p.S);
      out.push({ predicted: r.pBefore * (1 - p.S) + (1 - r.pBefore) * G, correct: a.score >= 0.5 });
      state = r.state;
    }
  }
  return out;
}

export function logLikelihood(seqs: FitSequence[], p: FitParams): number {
  let ll = 0;
  for (const { predicted, correct } of predict(seqs, p)) ll += correct ? Math.log(clampP(predicted)) : Math.log(clampP(1 - predicted));
  return ll;
}

const GRID = {
  L0: [0.05, 0.1, 0.2, 0.3, 0.45, 0.6],
  T: [0.02, 0.05, 0.08, 0.12, 0.18, 0.27, 0.4],
  S: [0.01, 0.04, 0.07, 0.1],
  H: [3, 5, 7, 10, 14, 21, 30],
};

function around(v: number, step: number, lo: number, hi: number): number[] {
  return [...new Set([v * (1 - step), v, v * (1 + step)].map((x) => Math.min(hi, Math.max(lo, x))))];
}

/** Maximum-likelihood parameters for one skill: a full grid, then one refinement around the best point. */
export function fitRaw(seqs: FitSequence[], opts: { youngest?: boolean } = {}): { params: FitParams; logLik: number } {
  const sMax = opts.youngest ? 0.15 : KT_BOUNDS.S[1];
  let best: { params: FitParams; logLik: number } = { params: { ...KT_DEFAULTS }, logLik: logLikelihood(seqs, { ...KT_DEFAULTS }) };
  const tryP = (p: FitParams) => { const ll = logLikelihood(seqs, p); if (ll > best.logLik) best = { params: p, logLik: ll }; };
  for (const L0 of GRID.L0) for (const T of GRID.T) for (const S of GRID.S.filter((x) => x <= sMax)) for (const H of GRID.H) tryP({ L0, T, S, H });
  const b = best.params;
  for (const L0 of around(b.L0, 0.25, 0.01, 0.9)) for (const T of around(b.T, 0.25, KT_BOUNDS.T[0], KT_BOUNDS.T[1]))
    for (const S of around(b.S, 0.3, 0, sMax)) for (const H of around(b.H, 0.25, KT_BOUNDS.H[0], KT_BOUNDS.H[1])) tryP({ L0, T, S, H });
  return best;
}

/** The fit shrunk toward the defaults: w = n / (n + k); below nMin answers the skill keeps the defaults. */
export function fitSkill(seqs: FitSequence[], opts: { k: number; nMin: number; youngest?: boolean; defaults?: FitParams }): FitResult {
  const d = opts.defaults ?? { ...KT_DEFAULTS };
  const n = seqs.reduce((a, s) => a + s.length, 0);
  if (n < opts.nMin) return { params: d, raw: null, n, weight: 0, logLik: null };
  const raw = fitRaw(seqs, { youngest: opts.youngest });
  const w = n / (n + opts.k);
  const mix = (a: number, b: number) => Math.round((w * a + (1 - w) * b) * 10000) / 10000;
  return { params: { L0: mix(raw.params.L0, d.L0), T: mix(raw.params.T, d.T), S: mix(raw.params.S, d.S), H: mix(raw.params.H, d.H) }, raw: raw.params, n, weight: w, logLik: raw.logLik };
}

/** A short, stable id for a fit (its values and the data cut-off): stored with the parameters and on every ledger row using them. */
export function fitVersion(params: FitParams, dataUntil: Date | string): string {
  const h = createHash('sha256').update(JSON.stringify({ ...params, until: new Date(dataUntil).toISOString() })).digest('hex').slice(0, 10);
  return `fit-${h}`;
}

/** AUC (rank-sum, ties averaged). */
export function aucOf(points: { predicted: number; correct: boolean }[]): number | null {
  const pos = points.filter((p) => p.correct).length;
  const neg = points.length - pos;
  if (!pos || !neg) return null;
  const sorted = [...points].sort((a, b) => a.predicted - b.predicted);
  let sum = 0;
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1].predicted === sorted[i].predicted) j += 1;
    const rank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k += 1) if (sorted[k].correct) sum += rank;
    i = j + 1;
  }
  return (sum - (pos * (pos + 1)) / 2) / (pos * neg);
}
