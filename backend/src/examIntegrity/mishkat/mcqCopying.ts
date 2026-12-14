// mcq_copying (anti-cheating track B; numbers and thresholds: docs/lms/ANTI_CHEAT_ACCURACY.md). Pure.
// Two students who copy share the same WRONG answers. Innocent classmates share some too (a popular wrong option, the same
// misconception taught the same way), so the test asks how many identical wrong answers chance alone would give:
//   for every question both got wrong, the chance they picked the same wrong option is sum_k q_k^2, where q_k is how often the REST
//   of the class picked wrong option k among those who got it wrong (smoothed: alpha per option). The number of identical wrong
//   answers under chance is then a sum of independent yes/no draws (Poisson-binomial); p is the chance of seeing at least as many.
//   With n students there are n(n-1)/2 pairs, so p is multiplied by that number (Bonferroni) before the thresholds apply.
// This is error-similarity analysis: conditioning on "both wrong" means two weak students are not suspicious just for being weak.
// If everyone who got a question wrong picked the same option, a shared wrong answer there is expected and counts for nothing.

export interface McqThresholds {
  /** Smoothing per wrong option (Dirichlet). */
  alpha: number;
  /** 'esa': only the questions both got wrong count (chance = sum q_k^2). 'joint': every question counts, and the chance of the same
   *  wrong option also includes each student's chance of getting it wrong at all (a Rasch estimate from their score and the
   *  question's difficulty in the class). Default 'esa'. */
  model?: 'esa' | 'joint';
  /** Levels, strongest first: raised when identical wrong answers >= minSame AND the pair-count-adjusted p <= maxP. */
  levels: { strength: 'high' | 'medium' | 'low'; minSame: number; maxP: number }[];
}
export interface McqStudent { id: string; studentId?: string; answers: Record<string, string | number | null | undefined> }
export interface McqExamInput {
  items: string[];
  correct: Record<string, string | number>;
  /** Number of options per question (4 when unknown). */
  options?: Record<string, number> | number;
  students: McqStudent[];
}
export interface McqPair {
  a: string; b: string;
  bothWrong: number; sameWrong: number; expected: number;
  /** One-pair chance of at least `sameWrong` identical wrong answers, and the same after the pair-count adjustment. */
  p: number; pAdj: number;
  items: string[];
  strength: 'high' | 'medium' | 'low' | null;
}

const key = (v: unknown) => (v === null || v === undefined || v === '' ? null : String(v));

/** P(X >= m) for a Poisson-binomial X with success chances ps (exact, by dynamic programming). */
export function poissonBinomialTail(ps: number[], m: number): number {
  if (m <= 0) return 1;
  if (m > ps.length) return 0;
  let dist = [1];
  for (const p of ps) {
    const next = new Array(dist.length + 1).fill(0);
    for (let k = 0; k < dist.length; k++) { next[k] += dist[k] * (1 - p); next[k + 1] += dist[k] * p; }
    dist = next;
  }
  let tail = 0;
  for (let k = m; k < dist.length; k++) tail += dist[k];
  return Math.min(1, Math.max(0, tail));
}

export function mcqPairs(exam: McqExamInput, t: McqThresholds): McqPair[] {
  const S = exam.students;
  const n = S.length;
  if (n < 4) return [];
  const pairsCount = (n * (n - 1)) / 2;
  const optCount = (q: string) => (typeof exam.options === 'number' ? exam.options : exam.options?.[q]) ?? 4;
  // wrong-option counts per question over the whole class
  const counts = new Map<string, Map<string, number>>();
  const wrongTotal = new Map<string, number>();
  for (const q of exam.items) { counts.set(q, new Map()); wrongTotal.set(q, 0); }
  const wrongOf = S.map((s) => {
    const w = new Map<string, string>();
    for (const q of exam.items) {
      const v = key(s.answers[q]);
      if (v === null || v === key(exam.correct[q])) continue;
      w.set(q, v);
      const c = counts.get(q)!; c.set(v, (c.get(v) ?? 0) + 1); wrongTotal.set(q, wrongTotal.get(q)! + 1);
    }
    return w;
  });
  // Rasch estimates for model 'joint': question difficulty from the class's share wrong, each student's ability from their score
  const joint = t.model === 'joint';
  const sig = (x: number) => 1 / (1 + Math.exp(-x));
  const b = new Map<string, number>();
  const answered = S.map((s) => exam.items.filter((q) => key(s.answers[q]) !== null));
  if (joint) for (const q of exam.items) {
    const takers = S.filter((s) => key(s.answers[q]) !== null).length;
    const w = (wrongTotal.get(q)! + 0.5) / (takers + 1);
    b.set(q, Math.log(w / (1 - w)));
  }
  const theta = S.map((s, i) => {
    if (!joint) return 0;
    const qs = answered[i]; const m = qs.length;
    const right = Math.min(m - 0.5, Math.max(0.5, m - wrongOf[i].size));
    let th = 0;
    for (let it = 0; it < 30; it++) {
      let f = -right, d = 0;
      for (const q of qs) { const p = sig(th - b.get(q)!); f += p; d += p * (1 - p); }
      th -= f / Math.max(d, 1e-6);
    }
    return th;
  });
  const out: McqPair[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const ps: number[] = []; const same: string[] = []; let both = 0;
      const qset = joint ? exam.items.filter((q) => key(S[i].answers[q]) !== null && key(S[j].answers[q]) !== null) : [...wrongOf[i].keys()];
      for (const q of qset) {
        const vi = wrongOf[i].get(q);
        const vj = wrongOf[j].get(q);
        const wi = joint ? 1 - sig(theta[i] - b.get(q)!) : 1, wj = joint ? 1 - sig(theta[j] - b.get(q)!) : 1;
        if (!joint && (vi === undefined || vj === undefined)) continue;
        if (vi !== undefined && vj !== undefined) both++;
        const c = counts.get(q)!;
        const K = Math.max(1, optCount(q) - 1, c.size);
        const rest = wrongTotal.get(q)! - (vi !== undefined ? 1 : 0) - (vj !== undefined ? 1 : 0); // the other students who got it wrong
        let pm = 0; let seen = 0;
        for (const [opt, cnt] of c) {
          const own = cnt - (opt === vi ? 1 : 0) - (opt === vj ? 1 : 0);
          const qk = (own + t.alpha) / (rest + t.alpha * K);
          pm += qk * qk; seen++;
        }
        pm += (K - seen) * (t.alpha / (rest + t.alpha * K)) ** 2; // wrong options nobody picked
        ps.push(Math.min(1, pm * wi * wj));
        if (vi !== undefined && vi === vj) same.push(q);
      }
      const p = poissonBinomialTail(ps, same.length);
      const pAdj = Math.min(1, p * pairsCount);
      let strength: McqPair['strength'] = null;
      for (const lv of t.levels) if (same.length >= lv.minSame && pAdj <= lv.maxP) { strength = lv.strength; break; }
      out.push({ a: S[i].id, b: S[j].id, bothWrong: both, sameWrong: same.length, expected: ps.reduce((x, y) => x + y, 0), p, pAdj, items: same, strength });
    }
  }
  return out;
}
