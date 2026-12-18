// methodBandit: the always-on comparison page "Method picker (shadow) vs rules" (ENARA admins; owner approved 18 Dec 2026).
// Read-only: it reads method_bandit_logs and never writes anything or changes what the tutor does. Codes, counts and rates only:
// no learner ids or text in the output. The database side is three small $group facets over a capped date range on the
// existing { institutionId: 1, at: -1 } index; everything else is the pure summary below (tested without a database).

import { MethodBanditLog } from '../models/MethodBandit';

const DAY_MS = 86_400_000;
export const CAIRO_TIME_ZONE = 'Africa/Cairo';
export const COMPARE_DEFAULT_DAYS = 30;
export const COMPARE_MAX_DAYS = 90;
/** Below this many settled rewards a mean is shown as "not enough data yet". */
export const MIN_REWARD_N = 20;
/** Below this many decisions the agreement rate is shown with a "not enough data yet" note. */
export const MIN_DECISIONS = 30;

/** One (rules' pick, picker's pick) pair and how many decisions had it. */
export interface PairBucket { rulePick: string; banditPick: string; n: number }
/** One Cairo day (YYYY-MM-DD): decisions and how many agreed. */
export interface DayBucket { day: string; n: number; agree: number }
/** Settled rewards (status done, numeric reward) for one taught method, split by whether the picker agreed. */
export interface RewardBucket { rulePick: string; agree: boolean; n: number; sum: number }
/** Rows per reward status (pending, partial, done, no_data). */
export interface StatusBucket { status: string; n: number }

export interface CompareBuckets { pairs: PairBucket[]; days: DayBucket[]; rewards: RewardBucket[]; statuses: StatusBucket[] }

export interface RewardCell { n: number; mean: number | null; enough: boolean }
export interface MethodRow {
  method: string;
  /** Times the rules picked it (the method the student actually got). */
  rules: number;
  /** Times the picker would have picked it. */
  picker: number;
  /** Of the rules' picks of this method, how many the picker also picked. */
  agreed: number;
  /** Mean settled reward after this method was taught, when the picker agreed / disagreed. */
  rewardAgreed: RewardCell;
  rewardDisagreed: RewardCell;
}

export interface CompareReport {
  switchOn: true;
  institutionId: string | 'all';
  days: number;
  from: string;
  to: string;
  timeZone: string;
  decisions: number;
  agreed: number;
  agreementRate: number | null;
  enoughDecisions: boolean;
  methods: MethodRow[];
  perDay: { day: string; decisions: number; agreed: number; agreementRate: number | null }[];
  rewardStatus: Record<string, number>;
  outcomes: { settled: number; agreed: RewardCell; disagreed: RewardCell; enough: boolean; minN: number };
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const rate = (a: number, n: number) => (n > 0 ? r3(a / n) : null);
const cell = (n: number, sum: number, minN: number): RewardCell => ({ n, mean: n > 0 ? r3(sum / n) : null, enough: n >= minN });

/** Days asked for, as a whole number in 1..COMPARE_MAX_DAYS (default COMPARE_DEFAULT_DAYS). */
export function clampDays(v: unknown): number {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n < 1) return COMPARE_DEFAULT_DAYS;
  return Math.min(COMPARE_MAX_DAYS, n);
}

/** Cairo calendar day of a moment, as YYYY-MM-DD. */
export const cairoDayOf = (at: Date): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: CAIRO_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);

/** The last `days` Cairo days ending today, oldest first (each once, even across a clock change). */
export function dayKeys(days: number, now: Date): string[] {
  const out: string[] = [];
  // Step back in 12-hour moves so a 23- or 25-hour day can never skip or repeat a calendar day.
  for (let t = now.getTime(); out.length < days; t -= DAY_MS / 2) {
    const d = cairoDayOf(new Date(t));
    if (out[out.length - 1] !== d) out.push(d);
  }
  return out.reverse();
}

/** The pure summary of the three facets. Methods are sorted by the rules' count, then the picker's, then name. */
export function summarizeCompare(b: CompareBuckets, p: { days: number; now: Date; institutionId?: string; minRewardN?: number; minDecisions?: number }): CompareReport {
  const minN = p.minRewardN ?? MIN_REWARD_N;
  const minDecisions = p.minDecisions ?? MIN_DECISIONS;
  const methods = new Map<string, { rules: number; picker: number; agreed: number; ra: [number, number]; rd: [number, number] }>();
  const row = (m: string) => {
    let r = methods.get(m);
    if (!r) { r = { rules: 0, picker: 0, agreed: 0, ra: [0, 0], rd: [0, 0] }; methods.set(m, r); }
    return r;
  };
  let decisions = 0;
  let agreed = 0;
  for (const x of b.pairs) {
    if (!x.n) continue;
    const rp = String(x.rulePick ?? 'unknown');
    const bp = String(x.banditPick ?? 'unknown');
    decisions += x.n;
    row(rp).rules += x.n;
    row(bp).picker += x.n;
    if (rp === bp) { agreed += x.n; row(rp).agreed += x.n; }
  }
  let aN = 0, aSum = 0, dN = 0, dSum = 0;
  for (const x of b.rewards) {
    if (!x.n) continue;
    const r = row(String(x.rulePick ?? 'unknown'));
    if (x.agree) { r.ra[0] += x.n; r.ra[1] += x.sum; aN += x.n; aSum += x.sum; }
    else { r.rd[0] += x.n; r.rd[1] += x.sum; dN += x.n; dSum += x.sum; }
  }
  const keys = dayKeys(p.days, p.now);
  const byDay = new Map(b.days.map((d) => [d.day, d]));
  const perDay = keys.map((day) => {
    const d = byDay.get(day);
    const n = d?.n ?? 0;
    const a = d?.agree ?? 0;
    return { day, decisions: n, agreed: a, agreementRate: rate(a, n) };
  });
  const rewardStatus: Record<string, number> = {};
  for (const s of b.statuses) rewardStatus[String(s.status ?? 'unknown')] = (rewardStatus[String(s.status ?? 'unknown')] ?? 0) + s.n;
  return {
    switchOn: true,
    institutionId: p.institutionId ?? 'all',
    days: p.days,
    from: keys[0],
    to: keys[keys.length - 1],
    timeZone: CAIRO_TIME_ZONE,
    decisions,
    agreed,
    agreementRate: rate(agreed, decisions),
    enoughDecisions: decisions >= minDecisions,
    methods: [...methods.entries()]
      .map(([method, r]) => ({ method, rules: r.rules, picker: r.picker, agreed: r.agreed, rewardAgreed: cell(r.ra[0], r.ra[1], minN), rewardDisagreed: cell(r.rd[0], r.rd[1], minN) }))
      .sort((x, y) => y.rules - x.rules || y.picker - x.picker || x.method.localeCompare(y.method)),
    perDay,
    rewardStatus,
    outcomes: { settled: aN + dN, agreed: cell(aN, aSum, minN), disagreed: cell(dN, dSum, minN), enough: aN >= minN && dN >= minN, minN },
  };
}

/**
 * The comparison for one school or all, over the last `days` (capped at COMPARE_MAX_DAYS). One aggregate on the
 * { institutionId: 1, at: -1 } index (every shadow row has a school; `$type: 'string'` keeps the index usable for "all").
 */
export async function compareStats(p: { institutionId?: string; days?: number; now?: Date } = {}): Promise<CompareReport> {
  const days = clampDays(p.days);
  const now = p.now ?? new Date();
  // The index narrows to a few hours before the oldest Cairo day's midnight (Cairo is UTC+2 or +3); the second $match keeps
  // exactly the Cairo days shown, so every total on the page covers the same days.
  const keys = dayKeys(days, now);
  const since = new Date(Date.parse(`${keys[0]}T00:00:00Z`) - 3 * 3_600_000);
  const cairoDay = { $dateToString: { format: '%Y-%m-%d', date: '$at', timezone: CAIRO_TIME_ZONE } };
  const agree = { $eq: ['$banditPick', '$rulePick'] };
  const [f] = await MethodBanditLog.aggregate<{
    pairs: { _id: { r: string; b: string }; n: number }[];
    days: { _id: string; n: number; agree: number }[];
    rewards: { _id: { r: string; a: boolean }; n: number; sum: number }[];
    statuses: { _id: string | null; n: number }[];
  }>([
    { $match: { institutionId: p.institutionId ?? { $type: 'string' }, at: { $gte: since, $lte: now } } },
    { $project: { _id: 0, rulePick: 1, banditPick: 1, status: 1, reward: 1, day: cairoDay } },
    { $match: { day: { $gte: keys[0] } } },
    {
      $facet: {
        pairs: [{ $group: { _id: { r: '$rulePick', b: '$banditPick' }, n: { $sum: 1 } } }, { $limit: 2_000 }],
        days: [{ $group: { _id: '$day', n: { $sum: 1 }, agree: { $sum: { $cond: [agree, 1, 0] } } } }, { $limit: 200 }],
        rewards: [
          { $match: { status: 'done', reward: { $type: 'number' } } },
          { $group: { _id: { r: '$rulePick', a: agree }, n: { $sum: 1 }, sum: { $sum: '$reward' } } },
          { $limit: 2_000 },
        ],
        statuses: [{ $group: { _id: '$status', n: { $sum: 1 } } }],
      },
    },
  ]).option({ maxTimeMS: 5_000 });
  return summarizeCompare({
    pairs: (f?.pairs ?? []).map((x) => ({ rulePick: x._id.r, banditPick: x._id.b, n: x.n })),
    days: (f?.days ?? []).map((x) => ({ day: x._id, n: x.n, agree: x.agree })),
    rewards: (f?.rewards ?? []).map((x) => ({ rulePick: x._id.r, agree: !!x._id.a, n: x.n, sum: x.sum })),
    statuses: (f?.statuses ?? []).map((x) => ({ status: String(x._id ?? 'unknown'), n: x.n })),
  }, { days, now, institutionId: p.institutionId });
}
