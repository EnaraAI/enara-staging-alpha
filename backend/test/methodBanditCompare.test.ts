import { describe, expect, it } from 'vitest';
import { clampDays, COMPARE_DEFAULT_DAYS, COMPARE_MAX_DAYS, dayKeys, summarizeCompare, type CompareBuckets } from '../src/services/methodBanditCompare';

// "Method picker (shadow) vs rules" page: the pure summary (no database).
const NOW = new Date('2026-12-18T10:00:00Z'); // 12:00 PM Cairo, 18 Dec
const empty: CompareBuckets = { pairs: [], days: [], rewards: [], statuses: [] };

describe('clampDays', () => {
  it('defaults, floors and caps the range', () => {
    expect(clampDays(undefined)).toBe(COMPARE_DEFAULT_DAYS);
    expect(clampDays('abc')).toBe(COMPARE_DEFAULT_DAYS);
    expect(clampDays(0)).toBe(COMPARE_DEFAULT_DAYS);
    expect(clampDays(-5)).toBe(COMPARE_DEFAULT_DAYS);
    expect(clampDays('7')).toBe(7);
    expect(clampDays(7.9)).toBe(7);
    expect(clampDays(10_000)).toBe(COMPARE_MAX_DAYS);
  });
});

describe('dayKeys', () => {
  it('gives the last N Cairo days, oldest first, each once', () => {
    const k = dayKeys(30, NOW);
    expect(k).toHaveLength(30);
    expect(k[29]).toBe('2026-12-18');
    expect(k[0]).toBe('2026-11-19');
    expect(new Set(k).size).toBe(30);
  });
  it('uses the Cairo day, not the UTC day', () => {
    // 23:30 UTC on 17 Dec is already 18 Dec in Cairo (UTC+2).
    expect(dayKeys(1, new Date('2026-12-17T23:30:00Z'))).toEqual(['2026-12-18']);
  });
  it('never skips or repeats a day across a year of clock changes', () => {
    const k = dayKeys(COMPARE_MAX_DAYS, new Date('2026-05-01T12:00:00Z'));
    expect(new Set(k).size).toBe(COMPARE_MAX_DAYS);
    for (let i = 1; i < k.length; i++) expect(Date.parse(k[i]) - Date.parse(k[i - 1])).toBe(86_400_000);
  });
});

describe('summarizeCompare', () => {
  it('no data: zeros, null rates, not enough data, every day present', () => {
    const r = summarizeCompare(empty, { days: 7, now: NOW });
    expect(r.decisions).toBe(0);
    expect(r.agreementRate).toBeNull();
    expect(r.enoughDecisions).toBe(false);
    expect(r.methods).toEqual([]);
    expect(r.perDay).toHaveLength(7);
    expect(r.perDay.every((d) => d.decisions === 0 && d.agreementRate === null)).toBe(true);
    expect(r.outcomes).toMatchObject({ settled: 0, enough: false, agreed: { n: 0, mean: null, enough: false }, disagreed: { n: 0, mean: null, enough: false } });
    expect(r.institutionId).toBe('all');
    expect(r.from).toBe('2026-12-12');
    expect(r.to).toBe('2026-12-18');
  });

  it('counts agreement and picks per method side by side', () => {
    const r = summarizeCompare({
      ...empty,
      pairs: [
        { rulePick: 'worked_example', banditPick: 'worked_example', n: 6 },
        { rulePick: 'worked_example', banditPick: 'retrieval_practice', n: 4 },
        { rulePick: 'scaffolding', banditPick: 'worked_example', n: 2 },
        { rulePick: 'scaffolding', banditPick: 'scaffolding', n: 0 },
      ],
    }, { days: 30, now: NOW, institutionId: 'LT-SCHOOL-A' });
    expect(r.institutionId).toBe('LT-SCHOOL-A');
    expect(r.decisions).toBe(12);
    expect(r.agreed).toBe(6);
    expect(r.agreementRate).toBe(0.5);
    expect(r.methods.map((m) => [m.method, m.rules, m.picker, m.agreed])).toEqual([
      ['worked_example', 10, 8, 6],
      ['scaffolding', 2, 0, 0],
      ['retrieval_practice', 0, 4, 0],
    ]);
    // Each side sums to the total.
    expect(r.methods.reduce((s, m) => s + m.rules, 0)).toBe(12);
    expect(r.methods.reduce((s, m) => s + m.picker, 0)).toBe(12);
  });

  it('agreement per day, with empty days filled and days outside the range dropped', () => {
    const r = summarizeCompare({
      ...empty,
      days: [
        { day: '2026-12-18', n: 4, agree: 3 },
        { day: '2026-12-16', n: 3, agree: 0 },
        { day: '2026-10-01', n: 9, agree: 9 },
      ],
    }, { days: 3, now: NOW });
    expect(r.perDay).toEqual([
      { day: '2026-12-16', decisions: 3, agreed: 0, agreementRate: 0 },
      { day: '2026-12-17', decisions: 0, agreed: 0, agreementRate: null },
      { day: '2026-12-18', decisions: 4, agreed: 3, agreementRate: 0.75 },
    ]);
  });

  it('mean reward per taught method when the picker agreed vs disagreed, with the small-count flag', () => {
    const r = summarizeCompare({
      ...empty,
      pairs: [{ rulePick: 'worked_example', banditPick: 'worked_example', n: 30 }, { rulePick: 'worked_example', banditPick: 'scaffolding', n: 30 }],
      rewards: [
        { rulePick: 'worked_example', agree: true, n: 25, sum: 20 },
        { rulePick: 'worked_example', agree: false, n: 5, sum: 1 },
        { rulePick: 'scaffolding', agree: false, n: 20, sum: 10 },
      ],
    }, { days: 30, now: NOW });
    const we = r.methods.find((m) => m.method === 'worked_example')!;
    expect(we.rewardAgreed).toEqual({ n: 25, mean: 0.8, enough: true });
    expect(we.rewardDisagreed).toEqual({ n: 5, mean: 0.2, enough: false });
    const sc = r.methods.find((m) => m.method === 'scaffolding')!;
    expect(sc.rewardDisagreed).toEqual({ n: 20, mean: 0.5, enough: true });
    expect(r.outcomes.settled).toBe(50);
    expect(r.outcomes.agreed).toEqual({ n: 25, mean: 0.8, enough: true });
    expect(r.outcomes.disagreed).toEqual({ n: 25, mean: 0.44, enough: true });
    expect(r.outcomes.enough).toBe(true);
    expect(r.enoughDecisions).toBe(true);
  });

  it('outcomes are "not enough" while either side is under the minimum', () => {
    const r = summarizeCompare({ ...empty, rewards: [{ rulePick: 'a', agree: true, n: 100, sum: 50 }, { rulePick: 'a', agree: false, n: 3, sum: 3 }] }, { days: 7, now: NOW });
    expect(r.outcomes.enough).toBe(false);
    expect(r.outcomes.disagreed).toEqual({ n: 3, mean: 1, enough: false });
  });

  it('reward status counts pass through', () => {
    const r = summarizeCompare({ ...empty, statuses: [{ status: 'pending', n: 4 }, { status: 'done', n: 2 }, { status: 'no_data', n: 1 }] }, { days: 7, now: NOW });
    expect(r.rewardStatus).toEqual({ pending: 4, done: 2, no_data: 1 });
  });

  it('holds no learner id field', () => {
    const r = summarizeCompare({ ...empty, pairs: [{ rulePick: 'a', banditPick: 'b', n: 1 }] }, { days: 7, now: NOW });
    expect(JSON.stringify(r)).not.toMatch(/studentId|learner/i);
  });
});
