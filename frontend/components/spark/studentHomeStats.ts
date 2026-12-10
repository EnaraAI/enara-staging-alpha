// The numbers on the student's Spark Home cards (step 3), from the same data the classic dashboard loads.
// Pure functions so they can be unit-tested; nothing here invents a number: with no data a card says so.

export interface ScoredResult { score?: number; date?: string }

export interface ScoreSummary {
  /** Average of the scored results (rounded), or null with none. */
  average: number | null;
  /** How many results were averaged. */
  count: number;
  /** Scores oldest → newest (up to 8), for the trend line; empty with fewer than 2. */
  trend: number[];
  /** Average of the last 3 against the 3 before them, when there are at least 6 scores. */
  change: number | null;
}

const time = (d?: string) => {
  const t = d ? new Date(d).getTime() : NaN;
  return Number.isNaN(t) ? 0 : t;
};
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

export function scoreSummary(results: ScoredResult[]): ScoreSummary {
  const scored = results
    .filter((r): r is ScoredResult & { score: number } => typeof r.score === 'number' && Number.isFinite(r.score))
    .sort((a, b) => time(a.date) - time(b.date));
  if (!scored.length) return { average: null, count: 0, trend: [], change: null };
  const scores = scored.map((r) => r.score);
  const last8 = scores.slice(-8);
  const change = scores.length >= 6 ? Math.round(mean(scores.slice(-3)) - mean(scores.slice(-6, -3))) : null;
  return { average: Math.round(mean(scores)), count: scores.length, trend: last8.length >= 2 ? last8 : [], change };
}

/** Average course progress (rounded), or null with no courses. */
export function averageProgress(courses: { progressPct: number }[]): number | null {
  const xs = courses.map((c) => c.progressPct).filter((x) => Number.isFinite(x));
  return xs.length ? Math.round(mean(xs)) : null;
}

/** Results newest → oldest, for the "Recent results" list (the API order is not guaranteed). */
export function newestFirst<T extends { date?: string }>(results: T[]): T[] {
  return [...results].sort((a, b) => time(b.date) - time(a.date));
}
