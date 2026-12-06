import { Institution } from '../models/Institution';

// The school's own currency for the parents school app's fees (coordinator, 6 Dec 2026): taken from the school's country
// (Institution.country, ISO 3166-1 alpha-2), never set per school in code. SAR for a Saudi school (SA-RIYADH-DEMO, SA-JEDDAH-WAAD),
// EGP for an Egyptian one. A school with no country, or one not in the list, keeps EGP as before.
export const DEFAULT_SCHOOL_CURRENCY = 'EGP';

const COUNTRY_CURRENCY: Record<string, string> = {
  EG: 'EGP', SA: 'SAR', AE: 'AED', KW: 'KWD', QA: 'QAR', BH: 'BHD', OM: 'OMR', JO: 'JOD', LB: 'LBP', IQ: 'IQD', MA: 'MAD', TN: 'TND', DZ: 'DZD',
  LY: 'LYD', SD: 'SDG', YE: 'YER', SY: 'SYP', PS: 'ILS', US: 'USD', GB: 'GBP', TR: 'TRY', PK: 'PKR', IN: 'INR',
};

/** ISO 4217 code for an ISO 3166-1 alpha-2 country, or EGP. */
export function currencyOfCountry(country: unknown): string {
  return (typeof country === 'string' && COUNTRY_CURRENCY[country.trim().toUpperCase()]) || DEFAULT_SCHOOL_CURRENCY;
}

const AR_NAMES: Record<string, string> = {
  EGP: 'جنيه', SAR: 'ريال', AED: 'درهم', KWD: 'دينار', QAR: 'ريال', BHD: 'دينار', OMR: 'ريال', JOD: 'دينار', LBP: 'ليرة', IQD: 'دينار',
  MAD: 'درهم', TND: 'دينار', DZD: 'دينار', LYD: 'دينار', SDG: 'جنيه', YER: 'ريال', SYP: 'ليرة', ILS: 'شيكل', USD: 'دولار', GBP: 'جنيه إسترليني',
  TRY: 'ليرة', PKR: 'روبية', INR: 'روبية',
};

/** How an amount's currency is written: the code in English ("5,000 SAR"), the name in Arabic ("5,000 ريال"). */
export function currencyLabel(code: string | undefined, lang: 'ar' | 'en'): string {
  const c = (code || DEFAULT_SCHOOL_CURRENCY).toUpperCase();
  return lang === 'ar' ? AR_NAMES[c] ?? c : c;
}

const cache = new Map<string, { currency: string; at: number }>();
const CACHE_MS = 60_000;

/** The school's currency from its country. Cached for a minute per school. */
export async function schoolCurrency(institutionId: string | null | undefined): Promise<string> {
  if (!institutionId) return DEFAULT_SCHOOL_CURRENCY;
  const hit = cache.get(institutionId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.currency;
  const row = await Institution.findOne({ id: institutionId }).select('country').lean();
  const currency = currencyOfCountry(row?.country);
  cache.set(institutionId, { currency, at: Date.now() });
  return currency;
}

/** Tests only. */
export const forgetSchoolCurrencies = () => cache.clear();
