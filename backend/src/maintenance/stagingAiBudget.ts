// The Saudi demo schools' AI allowance on the KSA lms-test server (owner, 7 Dec 2026: the Saudi test learner's tutor answered
// "This school's AI allowance for now has been reached"). Served only by the staging router (stagingSeed.ts: an isolated staging
// server, the maintenance token), only for these two schools:
//   status  each school's caps and today's / this month's spend (amounts in USD, no names)
//   raise   each cap that is below the staging floor is raised to it; a higher cap, a pause, enforcement and the per-call
//           ceilings stay as they are; a school without a budget row gets no caps (no caps = not enforced). One history entry and
//           one audit event per changed school. Idempotent: a second run changes nothing.
//           Also (14 Dec 2026, the Riyadh demo: every live call was refused with AI_BUDGET_POLICY_MISSING): the live call's own per-call
//           ceiling (STAGING_PER_CALL_FLOOR, `anam:avatar_session`) is added when the school has none. These schools are held to a daily
//           cap by AI_UNPAUSED_SCHOOLS, and a live call start reserves under `anam:avatar_session` when the server has an Anam key; with
//           no ceiling for that tool the start is refused before anything runs. A school without a budget row gets one with
//           enforcement OFF and only this ceiling (its caps stay as AI_UNPAUSED_SCHOOLS sets them); an existing ceiling is never changed.
import { OrgBudget, BudgetCounter } from '../models/OrgBudget';
import { forgetAiBudgetCache } from '../services/aiBudget';
import { recordAudit } from '../services/auditTrail';
import { SAUDI_SCHOOL_ID } from './fullSeed/saudiPlan';
import { WAAD_SCHOOL_ID } from './fullSeed/waadPlan';

export const STAGING_AI_BUDGET_SCHOOLS = [SAUDI_SCHOOL_ID, WAAD_SCHOOL_ID] as const;
/** The lowest caps a Saudi demo school runs with on lms-test (testers and demos use the live tutor all day). */
export const STAGING_AI_BUDGET_FLOOR = { dailyCapUsd: 25, perUserDailyCapUsd: 10, monthlyCapUsd: 300 } as const;
/** The per-call ceilings a Saudi demo school needs on lms-test (USD reserved per live call until it is metered). */
export const STAGING_PER_CALL_FLOOR: Readonly<Record<string, number>> = { 'anam:avatar_session': 1 };
type Cap = keyof typeof STAGING_AI_BUDGET_FLOOR;
const CAPS = Object.keys(STAGING_AI_BUDGET_FLOOR) as Cap[];
const usd = (m: unknown) => (typeof m === 'number' ? Math.round(m / 10_000) / 100 : 0);

async function spend(institutionId: string, now: Date) {
  const day = now.toISOString().slice(0, 10);
  const month = day.slice(0, 7);
  const rows = await BudgetCounter.find({ _id: { $in: [`${institutionId}:day:${day}`, `${institutionId}:month:${month}`] } }).lean();
  const by = new Map(rows.map((r) => [String(r._id), r]));
  const one = (id: string) => ({ committedUsd: usd(by.get(id)?.committedMicros), unknownUsd: usd(by.get(id)?.unknownMicros) });
  const users = await BudgetCounter.find({ institutionId, _id: { $regex: `^${institutionId}:user:.*:day:${day}$` } }).select('committedMicros').lean();
  return { today: one(`${institutionId}:day:${day}`), month: one(`${institutionId}:month:${month}`), topUserTodayUsd: Math.max(0, ...users.map((u) => usd(u.committedMicros))) };
}

export async function stagingAiBudget(action: 'status' | 'raise', now = new Date()) {
  const schools = [];
  for (const institutionId of STAGING_AI_BUDGET_SCHOOLS) {
    const b = await OrgBudget.findOne({ institutionId }).lean();
    const before = Object.fromEntries(CAPS.map((k) => [k, (b as Record<string, unknown> | null)?.[k] ?? null]));
    const perCallBefore = { ...(((b as { maxReservationUsdPerCall?: Record<string, number> } | null)?.maxReservationUsdPerCall) ?? {}) };
    let changed: Partial<Record<Cap, number>> & { perCall?: Record<string, number> } = {};
    if (action === 'raise') {
      // Caps only where the school runs on its own caps (enforced, or a cap set); a row with none stays without caps.
      const ownCaps = Boolean(b) && (Boolean(b?.enforcementEnabled) || CAPS.some((k) => typeof before[k] === 'number'));
      const caps = ownCaps ? Object.fromEntries(CAPS.filter((k) => typeof before[k] !== 'number' || (before[k] as number) < STAGING_AI_BUDGET_FLOOR[k]).map((k) => [k, STAGING_AI_BUDGET_FLOOR[k]])) as Partial<Record<Cap, number>> : {};
      const perCall = Object.fromEntries(Object.entries(STAGING_PER_CALL_FLOOR).filter(([k]) => typeof perCallBefore[k] !== 'number'));
      if (Object.keys(caps).length || Object.keys(perCall).length) {
        changed = { ...caps, ...(Object.keys(perCall).length ? { perCall } : {}) };
        const version = (b?.version ?? 0) + 1;
        const set: Record<string, unknown> = { ...caps, version, updatedBy: 'maintenance:staging-ai-budget' };
        for (const [k, v] of Object.entries(perCall)) set[`maxReservationUsdPerCall.${k}`] = v;
        const history = { version, at: now, by: 'maintenance:staging-ai-budget', changes: changed };
        if (b) await OrgBudget.updateOne({ institutionId, version: b.version }, { $set: set, $push: { history } });
        else await OrgBudget.create({ institutionId, enforcementEnabled: false, maxReservationUsdPerCall: perCall, version, updatedBy: 'maintenance:staging-ai-budget', history: [history] });
        forgetAiBudgetCache(institutionId);
        await recordAudit('ai_budget_changed', undefined, { institutionId, type: 'org_budget', id: institutionId }, { version, changes: changed, by: 'maintenance:staging-ai-budget' });
      }
    }
    schools.push({ institutionId, budget: Boolean(b), enforced: Boolean(b?.enforcementEnabled), paused: Boolean(b?.aiPaused), before, perCall: perCallBefore, changed, spend: await spend(institutionId, now) });
  }
  return { action, floor: STAGING_AI_BUDGET_FLOOR, perCallFloor: STAGING_PER_CALL_FLOOR, schools };
}
