// Dates, times and numbers on staff screens (teacher, director, school admin): one place for the locale and the clock.
//   - English screens: 'en-US-u-nu-latn' ("Dec 22, 2026, 9:19 AM", "1,250").
//   - Arabic screens: Arabic words, Gregorian calendar, Western digits ('ar-SA-u-ca-gregory-nu-latn': "22 ديسمبر 2026، 9:19 ص"), as
//     the Saudi pages write their numbers. Without "ca-gregory", ar-SA would switch to the Hijri calendar.
//   - Never the browser's locale: an Arabic browser would otherwise put "٨:٣٩:٣٩ ص ٢٠٢٦/١٢/٢٢" inside English text.
//   - The clock is the school's (Institution.timeZone, sent with the session as schoolTimeZone, e.g. Asia/Riyadh) when it is known,
//     as the student pages do (studentTestText.ts); else the zone the caller gives; else the browser's.
// No imports: the node unit tests load this file as it is.

export type UiLang = 'en' | 'ar';
export const UI_LOCALE: Record<UiLang, string> = { en: 'en-US-u-nu-latn', ar: 'ar-SA-u-ca-gregory-nu-latn' };
export const uiLocale = (lang: UiLang = 'en') => UI_LOCALE[lang] ?? UI_LOCALE.en;

export function validZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

/** The signed-in staff member's school clock (from the saved session), or undefined when the school has none. */
export function schoolZone(): string | undefined {
  try {
    for (const store of [sessionStorage, localStorage]) {
      const raw = store.getItem('enara_user');
      if (raw) { const tz = (JSON.parse(raw) as { schoolTimeZone?: unknown } | null)?.schoolTimeZone; return validZone(tz) ? tz : undefined; }
    }
  } catch { /* no storage (tests, private window) */ }
  return undefined;
}

export type When = string | number | Date | null | undefined;
export interface FormatOpts {
  lang?: UiLang;
  /** Used only when the school's zone is unknown (e.g. the zone an assignment was saved with). */
  timeZone?: string | null;
}

const DATE_TIME: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true };
const DATE: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' };
const TIME: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit', hour12: true };

/** The zone a time is shown in: the school's, else the one given, else the browser's (undefined). */
export function displayZone(given?: string | null): string | undefined {
  return schoolZone() ?? (validZone(given) ? given : undefined);
}

/** Any date/time with the fields given, in the page's language and the school's clock. Empty for a missing or bad date. */
export function formatWhen(value: When, fields: Intl.DateTimeFormatOptions, opts: FormatOpts = {}): string {
  if (value === null || value === undefined || value === '') return '';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const zone = displayZone(opts.timeZone);
  return new Intl.DateTimeFormat(uiLocale(opts.lang), zone ? { ...fields, timeZone: zone } : fields).format(d);
}
export const fmtDateTime = (value: When, opts?: FormatOpts) => formatWhen(value, DATE_TIME, opts);
export const fmtDate = (value: When, opts?: FormatOpts) => formatWhen(value, DATE, opts);
export const fmtTime = (value: When, opts?: FormatOpts) => formatWhen(value, TIME, opts);

/** A number with Western digits and the page's grouping ("1,250"). */
export const fmtNumber = (n: number, options?: Intl.NumberFormatOptions, lang: UiLang = 'en') => new Intl.NumberFormat(uiLocale(lang), options).format(n);

const CITY: Record<string, { en: string; ar: string }> = {
  'Africa/Cairo': { en: 'Cairo', ar: 'القاهرة' }, 'Asia/Riyadh': { en: 'Riyadh', ar: 'الرياض' }, 'Asia/Dubai': { en: 'Dubai', ar: 'دبي' },
  'Asia/Kuwait': { en: 'Kuwait', ar: 'الكويت' }, 'Asia/Qatar': { en: 'Doha', ar: 'الدوحة' }, 'Asia/Bahrain': { en: 'Bahrain', ar: 'البحرين' },
  'Asia/Muscat': { en: 'Muscat', ar: 'مسقط' }, 'Asia/Amman': { en: 'Amman', ar: 'عمّان' },
};
/** "Riyadh time" / "توقيت الرياض"; the browser's clock when no zone is given. */
export function zoneLabel(tz: string | undefined, lang: UiLang = 'en'): string {
  if (!tz) return lang === 'ar' ? 'توقيت جهازك' : 'your device time';
  if (tz === 'UTC' || tz === 'Etc/UTC') return lang === 'ar' ? 'التوقيت العالمي' : 'UTC';
  const city = CITY[tz]?.[lang] ?? tz.split('/').pop()!.replace(/_/g, ' ');
  return lang === 'ar' ? `توقيت ${city}` : `${city} time`;
}
