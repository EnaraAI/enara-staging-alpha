// semantic_similarity (anti-cheating track B; numbers and thresholds: docs/lms/ANTI_CHEAT_ACCURACY.md). Pure: the caller supplies
// each answer's embedding (multilingual-e5-small, mean-pooled and normalised: research/anti-cheat/embed_core.py) and the question's
// shared material (question, model answer, source text), and gets back every pair with its evidence and level.
//
// Two classmates' written answers to the same question are compared on:
//   cos         the cosine of their embeddings;
//   excess      how far that cosine stands above what each of the two usually reaches with the REST of the class (90th percentile
//               of their similarities to everyone else). Answers to a narrow question all look alike; a copied pair stands out;
//   margin      how far it stands above each one's next closest classmate (the smaller of the two gaps);
//   rare        the cosine of their words and word pairs weighted by how rare each is in this class, shared material left out, and
//   rareExcess  its excess over the same 90th percentile. Sharing words nobody else used is what copying leaves, even reworded;
//   lex         the share of their own word 3-grams in common (after Arabic normalisation), shared material left out. Evidence for
//               the teacher; not part of the score.
// score = excess + margin + rareWeight * rareExcess. Each length band (the SHORTER answer's word count) has its own thresholds per
// strength; a band or strength without one is never raised (short answers converge on the same words by themselves).

import { shingles, words, wordCount } from './text';

export type Strength = 'high' | 'medium' | 'low';
export interface SimilarityThresholds {
  rareWeight: number;
  bands: { minWords: number; maxWords?: number; high?: number; medium?: number; low?: number }[];
}

export interface SimAnswer { id: string; studentId: string; text: string; vec: Float32Array | number[] }
export interface PairResult {
  a: string; b: string; studentA: string; studentB: string;
  cos: number; excess: number; margin: number; rare: number; rareExcess: number; lex: number; score: number;
  words: [number, number];
  strength: Strength | null;
}

export function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Shared material (question, model answer, source text): its word 3-grams, words and word pairs never count as copying. */
export interface SharedMaterial { shingles: Set<string>; terms: Set<string> }
export function sharedMaterial(texts: (string | null | undefined)[]): SharedMaterial {
  const sh = new Set<string>(); const terms = new Set<string>();
  for (const t of texts) if (t) { const w = words(t); for (const s of shingles(w, 3)) sh.add(s); for (const x of termsOf(w)) terms.add(x); }
  return { shingles: sh, terms };
}
/** Words and adjacent word pairs. */
export function termsOf(w: string[]): string[] {
  const out = w.filter((x) => x.length > 1);
  for (let i = 0; i + 1 < w.length; i++) out.push(`${w[i]} ${w[i + 1]}`);
  return out;
}

export const ownShingles = (s: Set<string>, shared: Set<string>): Set<string> => new Set([...s].filter((x) => !shared.has(x)));
/** Word 3-gram overlap: |A∩B| / min(|A|,|B|); 0 when either has under 3. */
function ownOverlap(A: Set<string>, B: Set<string>): number {
  const n = Math.min(A.size, B.size);
  if (n < 3) return 0;
  let common = 0;
  const [small, big] = A.size <= B.size ? [A, B] : [B, A];
  for (const x of small) if (big.has(x)) common++;
  return common / n;
}

/** The level a pair reaches: the band of its shorter answer, then the strongest strength whose threshold the score meets. */
export function levelOf(score: number, minWords: number, t: SimilarityThresholds): Strength | null {
  const band = t.bands.find((b) => minWords >= b.minWords && (b.maxWords === undefined || minWords <= b.maxWords));
  if (!band) return null;
  for (const s of ['high', 'medium', 'low'] as const) { const th = band[s]; if (th !== undefined && score >= th) return s; }
  return null;
}

/**
 * Every pair of a class's answers to one question, with its features and level (null: nothing to show). The class needs at least
 * 4 answers (the "rest of the class" baseline). Answers of the same student are never paired.
 */
export function comparePairs(answers: SimAnswer[], shared: SharedMaterial, t: SimilarityThresholds, opts: { only?: (a: SimAnswer, b: SimAnswer) => boolean } = {}): PairResult[] {
  const n = answers.length;
  if (n < 4) return [];
  const wc = answers.map((a) => wordCount(a.text));
  const toks = answers.map((a) => words(a.text));
  const sh = toks.map((w) => ownShingles(shingles(w, 3), shared.shingles));
  const S: number[][] = answers.map(() => new Array(n).fill(0));
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) { const c = dot(answers[i].vec, answers[j].vec); S[i][j] = c; S[j][i] = c; }
  // rare-words vectors: tf * idf, idf from this class's answers
  const tf = toks.map((w) => { const m = new Map<string, number>(); for (const x of termsOf(w)) if (!shared.terms.has(x)) m.set(x, (m.get(x) ?? 0) + 1); return m; });
  const df = new Map<string, number>();
  for (const m of tf) for (const x of m.keys()) df.set(x, (df.get(x) ?? 0) + 1);
  const tv = tf.map((m) => { const v = new Map<string, number>(); let norm = 0; for (const [x, c] of m) { const w = (1 + Math.log(c)) * Math.log((n + 1) / (df.get(x)! + 0.5)); if (w > 0) { v.set(x, w); norm += w * w; } } norm = Math.sqrt(norm) || 1; for (const [x, w] of v) v.set(x, w / norm); return v; });
  const R: number[][] = answers.map(() => new Array(n).fill(0));
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const [a, b] = tv[i].size <= tv[j].size ? [tv[i], tv[j]] : [tv[j], tv[i]];
    let c = 0; for (const [x, w] of a) { const u = b.get(x); if (u) c += w * u; }
    R[i][j] = c; R[j][i] = c;
  }
  const out: PairResult[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (opts.only && !opts.only(answers[i], answers[j])) continue;
      if (answers[i].studentId === answers[j].studentId) continue;
      const rest = (M: number[][], k: number) => M[k].filter((_, m) => m !== i && m !== j && m !== k).sort((x, y) => x - y);
      const base = Math.max(quantile(rest(S, i), 0.9), quantile(rest(S, j), 0.9));
      const rbase = Math.max(quantile(rest(R, i), 0.9), quantile(rest(R, j), 0.9));
      const next = (k: number) => { let m = -1; for (let x = 0; x < n; x++) if (x !== i && x !== j && x !== k && S[k][x] > m) m = S[k][x]; return m; };
      const excess = S[i][j] - base; const rareExcess = R[i][j] - rbase;
      const margin = Math.min(S[i][j] - next(i), S[i][j] - next(j));
      const score = excess + margin + t.rareWeight * rareExcess;
      out.push({ a: answers[i].id, b: answers[j].id, studentA: answers[i].studentId, studentB: answers[j].studentId,
        cos: S[i][j], excess, margin, rare: R[i][j], rareExcess, lex: ownOverlap(sh[i], sh[j]), score,
        words: [wc[i], wc[j]], strength: levelOf(score, Math.min(wc[i], wc[j]), t) });
    }
  }
  return out;
}
