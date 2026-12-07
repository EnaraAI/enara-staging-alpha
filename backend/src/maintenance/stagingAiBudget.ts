// The Saudi demo schools' AI allowance on the KSA lms-test server (owner, 7 Dec 2026: the Saudi test learner's tutor answered
// "This school's AI allowance for now has been reached"). Served only by the staging router (stagingSeed.ts: an isolated staging
// server, the maintenance token), only for these two schools:
//   status  each school's caps and today's / this month's spend (amounts in USD, no names)
//   raise   each cap that is below the staging floor is raised to it; a higher cap, a pause, enforcement and the per-call
//           ceilings stay as they are; a school without a budget row is left alone (no caps = not enforced). One history entry and
//           one audit event per changed school. Idempotent: a second run changes nothing.
import { OrgBudget, BudgetCounter } from '../models/OrgBudget';
import { forgetAiBudgetCache } from '../services/aiBudget';
import { recordAudit } from '../services/auditTrail';
import { SAUDI_SCHOOL_ID } from './fullSeed/saudiPlan';
import { WAAD_SCHOOL_ID } from './fullSeed/waadPlan';

export const STAGING_AI_BUDGET_SCHOOLS = [SAUDI_SCHOOL_ID, WAAD_SCHOOL_ID] as const;
/** The lowest caps a Saudi demo school runs with on lms-test (testers and demos use the live tutor all day). */
export const STAGING_AI_BUDGET_FLOOR = { dailyCapUsd: 25, perUserDailyCapUsd: 10, monthlyCapUsd: 300 } as const;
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
    let changed: Partial<Record<Cap, number>> = {};
    if (action === 'raise' && b) {
      changed = Object.fromEntries(CAPS.filter((k) => typeof before[k] !== 'number' || (before[k] as number) < STAGING_AI_BUDGET_FLOOR[k]).map((k) => [k, STAGING_AI_BUDGET_FLOOR[k]]));
      if (Object.keys(changed).length) {
        const version = (b.version ?? 0) + 1;
        await OrgBudget.updateOne({ institutionId, version: b.version }, {
          $set: { ...changed, version, updatedBy: 'maintenance:staging-ai-budget' },
          $push: { history: { version, at: now, by: 'maintenance:staging-ai-budget', changes: changed } },
        });
        forgetAiBudgetCache(institutionId);
        await recordAudit('ai_budget_changed', undefined, { institutionId, type: 'org_budget', id: institutionId }, { version, changes: changed, by: 'maintenance:staging-ai-budget' });
      }
    }
    schools.push({ institutionId, budget: Boolean(b), enforced: Boolean(b?.enforcementEnabled), paused: Boolean(b?.aiPaused), before, changed, spend: await spend(institutionId, now) });
  }
  return { action, floor: STAGING_AI_BUDGET_FLOOR, schools };
}
