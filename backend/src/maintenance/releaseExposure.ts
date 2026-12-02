// One-off on lms-test (Saudi pack PR 18, approved by the owner): give back the "unknown cost" exposure held by provider attempts that
// were rejected before the provider did any work (HTTP 429 or 408, or no connection). Each such attempt settled with an unknown cost,
// so its whole reservation stayed counted (aiBudget.settleOne), and 822 rejected attempts of the Mishkat simulation filled the
// environment's test-spend cap with no real spend behind them.
//   - Only reservations that are settled with an unknown cost (actualMicros null), whose ledger row is an error with one of the codes
//     below and no cost, and whose counters are all in the caller's list. Each is settled at $0: actualMicros 0 and, on each of its
//     counters, committed and unknown both lowered by its amount. Settled (real) spend and every cap are untouched.
//   - Idempotent: a released reservation is no longer "unknown", so a second run finds nothing.
//   - `scan` only reads; `release` needs the reservation count from a scan (refused if it changed) and writes one audit event.
import mongoose from 'mongoose';
import { BudgetCounter, BudgetReservation } from '../models/OrgBudget';
import { recordAudit } from '../services/auditTrail';

/** Error codes of an attempt the provider rejected before doing any work (aiCalls.errorCodeOf: `http_<status>` or the error's name). */
export const REJECTED_BEFORE_WORK = ['http_429', 'http_408', 'APIConnectionError'] as const;
const COUNTER_ID = /^[A-Za-z0-9_:.-]{1,120}$/;

const usd = (m: unknown) => (typeof m === 'number' ? Math.round(m) / 1e6 : null);

interface Candidate { key: string; amountMicros: number; counters: string[]; errorCode: string }

async function candidates(counters: string[], since: Date): Promise<{ list: Candidate[]; skippedOtherCounters: number }> {
  const allowed = new Set(counters);
  const rows = await mongoose.connection.collection('usage_ledger')
    .find({ status: 'error', errorCode: { $in: [...REJECTED_BEFORE_WORK] }, costInternal: null, createdAt: { $gte: since } })
    .project({ _id: 0, operationKey: 1, errorCode: 1 }).toArray();
  const code = new Map<string, string>();
  for (const r of rows) {
    const k = String(r.operationKey);
    code.set(k, String(r.errorCode));
    code.set(`${k}:test_spend`, String(r.errorCode)); // the same attempt's test-spend reservation
  }
  const list: Candidate[] = [];
  let skippedOtherCounters = 0;
  const keys = [...code.keys()];
  for (let i = 0; i < keys.length; i += 500) {
    const held = await BudgetReservation.find({ _id: { $in: keys.slice(i, i + 500) }, status: 'settled', actualMicros: null }).select('_id amountMicros counters').lean();
    for (const r of held) {
      if (!r.counters.length || !r.counters.every((c: string) => allowed.has(c))) { skippedOtherCounters++; continue; }
      list.push({ key: String(r._id), amountMicros: r.amountMicros, counters: r.counters, errorCode: code.get(String(r._id)) ?? '' });
    }
  }
  return { list, skippedOtherCounters };
}

async function counterView(ids: string[]) {
  const rows = await BudgetCounter.find({ _id: { $in: ids } }).select('_id committedMicros settledMicros unknownMicros').lean();
  return ids.map((id) => {
    const c = rows.find((r) => String(r._id) === id);
    return { id, committedUsd: usd(c?.committedMicros ?? 0), settledUsd: usd(c?.settledMicros ?? 0), unknownUsd: usd(c?.unknownMicros ?? 0) };
  });
}

function summary(list: Candidate[], counters: string[]) {
  const byCode: Record<string, number> = {};
  for (const c of list) byCode[c.errorCode] = (byCode[c.errorCode] ?? 0) + 1;
  const perCounter = counters.map((id) => ({ id, releaseUsd: usd(list.filter((c) => c.counters.includes(id)).reduce((n, c) => n + c.amountMicros, 0)) }));
  return { reservations: list.length, byCode, perCounter };
}

export function checkCounters(v: unknown): string[] | null {
  if (!Array.isArray(v) || !v.length || v.length > 10) return null;
  return v.every((x) => typeof x === 'string' && COUNTER_ID.test(x)) ? (v as string[]) : null;
}

/** Read only: what a release would give back, and the counters now. */
export async function scanExposure(counters: string[], since: Date) {
  const { list, skippedOtherCounters } = await candidates(counters, since);
  return { ...summary(list, counters), skippedOtherCounters, counters: await counterView(counters) };
}

/** Settles each found reservation at $0 and lowers its counters by its amount; the counters before and after, and one audit event. */
export async function releaseExposure(counters: string[], since: Date, expectReservations: number, approvedBy: string) {
  const before = await counterView(counters);
  const { list } = await candidates(counters, since);
  if (list.length !== expectReservations) return { error: `found ${list.length} reservations, expected ${expectReservations} (scan again)` };
  let released = 0;
  const done: Candidate[] = [];
  for (const c of list) {
    // Claim it first, so a reservation is only ever released once.
    const claimed = await BudgetReservation.updateOne({ _id: c.key, status: 'settled', actualMicros: null }, { $set: { actualMicros: 0 } });
    if (claimed.modifiedCount !== 1) continue;
    await BudgetCounter.bulkWrite(c.counters.map((id) => ({ updateOne: { filter: { _id: id }, update: { $inc: { committedMicros: -c.amountMicros, unknownMicros: -c.amountMicros } } } })), { ordered: false });
    released++;
    done.push(c);
  }
  const after = await counterView(counters);
  const detail = { ...summary(done, counters), released, since: since.toISOString(), approvedBy, codes: [...REJECTED_BEFORE_WORK], before, after };
  await recordAudit('ai_budget_false_exposure_released', { id: 'maintenance', role: 'maintenance' }, { type: 'budget_counter', id: counters.join(',') }, detail);
  return detail;
}
