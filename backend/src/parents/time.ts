// Calendar helpers for the Parents Portal: weeks start on Saturday, the weekend is Friday and Saturday. Days and times are on the
// child's school clock (Institution.timeZone, e.g. Asia/Riyadh; schoolApp/schoolTime.ts), passed as `tz`; Cairo when not given.
export const PARENTS_TZ = 'Africa/Cairo';
const DAY = 86_400_000;

const fmts = new Map<string, { day: Intl.DateTimeFormat; parts: Intl.DateTimeFormat }>();
function fmt(tz: string) {
  let f = fmts.get(tz);
  if (!f) {
    f = {
      day: new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }),
      parts: new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    };
    fmts.set(tz, f);
  }
  return f;
}

/** The school's calendar day of an instant, as YYYY-MM-DD (Cairo by default). */
export function cairoDay(d: Date, tz: string = PARENTS_TZ): string {
  return fmt(tz).day.format(d);
}

/** The zone's UTC offset (ms) at an instant (handles daylight saving). */
function offsetMs(d: Date, tz: string): number {
  const p = Object.fromEntries(fmt(tz).parts.formatToParts(d).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return asUtc - Math.floor(d.getTime() / 1000) * 1000;
}

/** The instant a calendar day (YYYY-MM-DD) begins in the zone. */
export function cairoDayStart(day: string, tz: string = PARENTS_TZ): Date {
  const [y, m, dd] = day.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, dd);
  // Two passes settle the offset across a DST change.
  let t = guess - offsetMs(new Date(guess), tz);
  t = guess - offsetMs(new Date(t), tz);
  return new Date(t);
}

/** Day of week of a Cairo day: 0 Sunday .. 6 Saturday. */
export function weekdayOf(day: string): number {
  const [y, m, dd] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, dd)).getUTCDay();
}

export function addDays(day: string, n: number): string {
  const [y, m, dd] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, dd) + n * DAY).toISOString().slice(0, 10);
}

/** Saturday that starts the school's week containing `now`. */
export function weekStartDay(now: Date, tz: string = PARENTS_TZ): string {
  const today = cairoDay(now, tz);
  const sinceSaturday = (weekdayOf(today) + 1) % 7;
  return addDays(today, -sinceSaturday);
}

/** The 7 days of the school's current week, Saturday first. */
export function weekDays(now: Date, tz: string = PARENTS_TZ): string[] {
  const start = weekStartDay(now, tz);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

export const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
export function isWeekend(day: string): boolean {
  const w = weekdayOf(day);
  return w === 5 || w === 6;
}

/** The school's clock time HH:MM of an instant. */
export function cairoTime(d: Date, tz: string = PARENTS_TZ): string {
  const p = Object.fromEntries(fmt(tz).parts.formatToParts(d).map((x) => [x.type, x.value]));
  return `${String(+p.hour % 24).padStart(2, '0')}:${p.minute}`;
}
