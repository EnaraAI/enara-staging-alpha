import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fmtDate, fmtDateTime, fmtNumber, fmtTime, formatWhen, schoolZone, uiLocale, zoneLabel } from './uiFormat.ts';

// Staff screens: English dates in English, Arabic in Arabic, always Western digits, on the school's clock when it is known.
const AT = '2026-12-22T06:39:39Z';
const EASTERN = /[٠-٩۰-۹]/;

function withSession(user: unknown, fn: () => void) {
  const store = new Map<string, string>();
  const fake = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
  (globalThis as any).localStorage = fake;
  (globalThis as any).sessionStorage = { getItem: () => null };
  if (user) fake.setItem('enara_user', JSON.stringify(user));
  try { fn(); } finally { delete (globalThis as any).localStorage; delete (globalThis as any).sessionStorage; }
}

test('English: month names and AM/PM, Western digits, on the zone given when the school has none', () => {
  assert.equal(uiLocale(), 'en-US-u-nu-latn');
  assert.match(fmtDateTime(AT, { timeZone: 'Asia/Riyadh' }), /^Dec 22, 2026, 9:39\sAM$/);
  assert.equal(fmtDate(AT, { timeZone: 'Asia/Riyadh' }), 'Dec 22, 2026');
  assert.match(fmtTime(AT, { timeZone: 'UTC' }), /^6:39\sAM$/);
  assert.equal(fmtNumber(1250), '1,250');
  assert.equal(fmtNumber(12.345, { maximumFractionDigits: 1 }), '12.3');
});

test('Arabic: Arabic words, Gregorian calendar, Western digits', () => {
  const s = fmtDateTime(AT, { lang: 'ar', timeZone: 'Asia/Riyadh' });
  assert.match(s, /ديسمبر/);
  assert.match(s, /2026/);
  assert.match(s, /9:39/);
  assert.doesNotMatch(s, EASTERN);
  assert.equal(fmtNumber(1250, undefined, 'ar'), '1,250');
});

test("the school's clock wins over the zone given and the browser's", () => {
  withSession({ email: 't@x', role: 'teacher', schoolTimeZone: 'Asia/Riyadh' }, () => {
    assert.equal(schoolZone(), 'Asia/Riyadh');
    assert.match(fmtDateTime(AT, { timeZone: 'UTC' }), /9:39\sAM/);
  });
  withSession({ email: 't@x', role: 'teacher', schoolTimeZone: 'Not/AZone' }, () => assert.equal(schoolZone(), undefined));
  withSession(null, () => assert.equal(schoolZone(), undefined));
});

test('missing or bad dates read as nothing; custom fields keep the locale', () => {
  assert.equal(fmtDateTime(null), '');
  assert.equal(fmtDate('not a date'), '');
  assert.equal(formatWhen(AT, { weekday: 'short', day: 'numeric', month: 'short' }, { timeZone: 'Asia/Riyadh' }), 'Tue, Dec 22');
});

test('zone labels', () => {
  assert.equal(zoneLabel('Asia/Riyadh'), 'Riyadh time');
  assert.equal(zoneLabel('Asia/Riyadh', 'ar'), 'توقيت الرياض');
  assert.equal(zoneLabel('UTC'), 'UTC');
  assert.equal(zoneLabel('America/New_York'), 'New York time');
});
