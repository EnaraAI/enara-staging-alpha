import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BudgetCounter, OrgBudget } from '../src/models/OrgBudget';
import { STAGING_AI_BUDGET_FLOOR, stagingAiBudget } from '../src/maintenance/stagingAiBudget';

// The Saudi demo schools' AI caps on the KSA lms-test server (owner, 7 Dec 2026): raised to the staging floor, never lowered,
// never another school, idempotent.
let mongo: MongoMemoryServer;
beforeAll(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
beforeEach(async () => { await OrgBudget.deleteMany({}); await BudgetCounter.deleteMany({}); });

const NOW = new Date('2026-12-07T14:00:00Z');
const base = { enforcementEnabled: true, maxReservationUsdPerCall: { 'deepseek:tutor_chat': 0.05 }, version: 3 };

describe('stagingAiBudget', () => {
  it('status reads the caps and today\'s spend and changes nothing', async () => {
    await OrgBudget.create({ institutionId: 'SA-RIYADH-DEMO', ...base, dailyCapUsd: 2, perUserDailyCapUsd: 1, monthlyCapUsd: 20 });
    await BudgetCounter.create({ _id: 'SA-RIYADH-DEMO:day:2026-12-07', institutionId: 'SA-RIYADH-DEMO', committedMicros: 2_000_000, unknownMicros: 150_000, expiresAt: new Date('2027-01-01') });
    const out = await stagingAiBudget('status', NOW);
    const sa = out.schools.find((s) => s.institutionId === 'SA-RIYADH-DEMO')!;
    expect(sa).toMatchObject({ budget: true, enforced: true, before: { dailyCapUsd: 2, perUserDailyCapUsd: 1, monthlyCapUsd: 20 }, changed: {}, spend: { today: { committedUsd: 2, unknownUsd: 0.15 } } });
    expect((await OrgBudget.findOne({ institutionId: 'SA-RIYADH-DEMO' }).lean())!.dailyCapUsd).toBe(2);
  });

  it('raise lifts only the caps below the floor, keeps a higher cap and the rest, and is idempotent', async () => {
    await OrgBudget.create({ institutionId: 'SA-RIYADH-DEMO', ...base, dailyCapUsd: 2, perUserDailyCapUsd: 50, aiPaused: false });
    const out = await stagingAiBudget('raise', NOW);
    expect(out.schools.find((s) => s.institutionId === 'SA-RIYADH-DEMO')!.changed).toEqual({ dailyCapUsd: 25, monthlyCapUsd: 300 });
    const b = (await OrgBudget.findOne({ institutionId: 'SA-RIYADH-DEMO' }).lean())!;
    expect(b).toMatchObject({ dailyCapUsd: STAGING_AI_BUDGET_FLOOR.dailyCapUsd, perUserDailyCapUsd: 50, monthlyCapUsd: 300, enforcementEnabled: true, version: 4 });
    expect(b.maxReservationUsdPerCall).toEqual({ 'deepseek:tutor_chat': 0.05 });
    expect(b.history.at(-1)).toMatchObject({ version: 4, by: 'maintenance:staging-ai-budget' });
    const again = await stagingAiBudget('raise', NOW);
    expect(again.schools.every((s) => Object.keys(s.changed).length === 0)).toBe(true);
    expect((await OrgBudget.findOne({ institutionId: 'SA-RIYADH-DEMO' }).lean())!.version).toBe(4);
  });

  it('never creates a budget row and never touches another school', async () => {
    await OrgBudget.create({ institutionId: 'OTHER-SCHOOL', ...base, dailyCapUsd: 1 });
    const out = await stagingAiBudget('raise', NOW);
    expect(out.schools.map((s) => s.institutionId)).toEqual(['SA-RIYADH-DEMO', 'SA-JEDDAH-WAAD']);
    expect(out.schools.every((s) => !s.budget)).toBe(true);
    expect(await OrgBudget.countDocuments({ institutionId: { $in: ['SA-RIYADH-DEMO', 'SA-JEDDAH-WAAD'] } })).toBe(0);
    expect((await OrgBudget.findOne({ institutionId: 'OTHER-SCHOOL' }).lean())!.dailyCapUsd).toBe(1);
  });
});
