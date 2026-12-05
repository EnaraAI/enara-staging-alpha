// The school day in Saudi Arabia (UTC+3 all year, no daylight saving) as YYYY-MM-DD: the date behaviour notes are stored with,
// and the date every date window compared with them must use (a UTC date is still "yesterday" from 21:00 UTC to midnight).
export const riyadhDay = (d: Date = new Date()): string => new Date(d.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
