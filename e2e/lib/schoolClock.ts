// The school's clock for the school-app scenarios (the server uses the school's time zone, backend/src/schoolApp/schoolTime.ts;
// School A has none, so Cairo). A scenario that writes "today" and then reads it back must not straddle the school's midnight:
// clearOfMidnight() waits (at most a few minutes) until local midnight has passed when it is that close, then the caller reads
// the day. Times use the full day 00:00-23:59.
export const SCHOOL_A_TZ = 'Africa/Cairo';

const hm = (d: Date, tz: string) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(d);

/** Seconds until the next local midnight in the zone. */
export function secondsToMidnight(now: Date = new Date(), tz: string = SCHOOL_A_TZ): number {
  const [h, m, s] = hm(now, tz).split(':').map(Number);
  return 24 * 3600 - (h * 3600 + m * 60 + s);
}

/** When local midnight is less than `minutes` away, wait until just after it. */
export async function clearOfMidnight(minutes = 4, tz: string = SCHOOL_A_TZ): Promise<void> {
  const left = secondsToMidnight(new Date(), tz);
  if (left < minutes * 60) await new Promise((r) => setTimeout(r, (left + 5) * 1000));
}

/** Today (YYYY-MM-DD) and the weekday name (Sunday ..) on the school's clock. */
export function schoolToday(now: Date = new Date(), tz: string = SCHOOL_A_TZ): { date: string; weekday: string } {
  return {
    date: new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now),
    weekday: new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long' }).format(now),
  };
}
