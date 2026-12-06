import { Institution } from '../models/Institution';

// The school's own clock for the parents school app: "today", the weekday and the time of day in the school's time zone
// (Institution.timeZone, e.g. Asia/Riyadh for the Saudi school), so a parent in Cairo or Riyadh just after midnight sees the new
// day, and bus trip hours are the school's hours. Schools without a (valid) time zone keep Cairo, as before.
export const DEFAULT_SCHOOL_TZ = 'Africa/Cairo';

export function validZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz.trim()) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** YYYY-MM-DD in the zone. */
export const localDate = (d: Date = new Date(), tz: string = DEFAULT_SCHOOL_TZ): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

/** 0 Sunday .. 6 Saturday in the zone. */
export const localWeekday = (d: Date = new Date(), tz: string = DEFAULT_SCHOOL_TZ): number =>
  ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' }).format(d));

/** HH:MM (00:00 .. 23:59) in the zone. */
export const localHm = (d: Date = new Date(), tz: string = DEFAULT_SCHOOL_TZ): string =>
  new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);

const cache = new Map<string, { tz: string; at: number }>();
const CACHE_MS = 60_000;

/** The school's time zone (Institution.timeZone), or Cairo. Cached for a minute per school. */
export async function schoolZone(institutionId: string | null | undefined): Promise<string> {
  if (!institutionId) return DEFAULT_SCHOOL_TZ;
  const hit = cache.get(institutionId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.tz;
  const row = await Institution.findOne({ id: institutionId }).select('timeZone').lean();
  const tz = validZone(row?.timeZone) ? row!.timeZone! : DEFAULT_SCHOOL_TZ;
  cache.set(institutionId, { tz, at: Date.now() });
  return tz;
}

/** The child's school clock for a parent screen: the zone requireLearner found, else the link's (or child's) school. */
export async function zoneOf(ctx: { tz?: string; link: { institutionId?: string | null }; student: { institutionId?: string } }): Promise<string> {
  return ctx.tz ?? schoolZone(ctx.link.institutionId ?? ctx.student.institutionId);
}

/** Tests only. */
export const forgetSchoolZones = () => cache.clear();
