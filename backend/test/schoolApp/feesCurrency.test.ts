// Fees in the school's own currency (coordinator, 6 Dec 2026): the parent fee screens, the home card, the reminders, their emails, the
// parent chat's answer and imported fee rows use the currency of the school's country (Institution.country): SAR for a Saudi school,
// EGP for an Egyptian one, EGP for a school without a country (as before). Never set per school in code. The Saudi demo school's seed
// (saudi-v12) has fees in SAR with one overdue and one upcoming instalment for parent01's children.
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { currencyLabel, currencyOfCountry, forgetSchoolCurrencies } from '../../src/schoolApp/schoolCurrency';
import { headline } from '../../src/schoolApp/emails';
import { buildSaudiPlan, SAUDI_BATCH, SAUDI_SCHOOL_ID } from '../../src/maintenance/fullSeed/saudiPlan';

describe('currency from the country', () => {
  it('SAR for Saudi Arabia, EGP for Egypt and for a school without a (known) country', () => {
    expect(currencyOfCountry('SA')).toBe('SAR');
    expect(currencyOfCountry('sa')).toBe('SAR');
    expect(currencyOfCountry('EG')).toBe('EGP');
    expect(currencyOfCountry('AE')).toBe('AED');
    expect(currencyOfCountry(undefined)).toBe('EGP');
    expect(currencyOfCountry('ZZ')).toBe('EGP');
  });

  it('the code in English, the name in Arabic', () => {
    expect(currencyLabel('SAR', 'en')).toBe('SAR');
    expect(currencyLabel('SAR', 'ar')).toBe('ريال');
    expect(currencyLabel('EGP', 'ar')).toBe('جنيه');
    expect(currencyLabel(undefined, 'en')).toBe('EGP');
  });

  it('the fee reminder headline in the school currency (EGP when none is given, as before)', () => {
    expect(headline('fee_due', 'en', 'Saad', '2026-12-12', 'x', 8000, { currency: 'SAR' })).toMatch(/: 8000 SAR$/);
    expect(headline('fee_due', 'ar', 'سعد', '2026-12-12', 'x', 8000, { currency: 'SAR' })).toMatch(/: 8000 ريال$/);
    expect(headline('fee_due', 'en', 'Omar', '2026-12-12', 'x', 5000)).toMatch(/: 5000 EGP$/);
  });
});

describe('the Saudi demo school seed (saudi-v12, still in v13): fees in SAR', () => {
  const now = new Date('2026-12-06T10:00:00Z');
  const plan = buildSaudiPlan(now);
  const of = (model: string) => plan.docs.filter((d) => d.model === model).map((d) => d.doc as Record<string, any>);
  it('the fees and notifications sections on; 3 instalments per learner in SAR; one overdue and one upcoming for student01', () => {
    expect(SAUDI_BATCH).toBe('saudi-v13');
    const school = of('Institution')[0];
    expect(school.country).toBe('SA');
    expect(school.schoolApp.sections).toMatchObject({ fees: true, notifications: true });
    const fees = of('SchoolInstalment');
    const students = of('Student').filter((s) => s.batchId !== 'GRP-SA-7T'); // v13's test learner has no fee record
    expect(fees).toHaveLength(students.length * 3);
    expect(fees.every((f) => f.currency === 'SAR' && f.institutionId === SAUDI_SCHOOL_ID && [6000, 8000].includes(f.amount))).toBe(true);
    const s01 = fees.filter((f) => f.studentId === students.find((s) => s.email.startsWith('student01@'))!.id).sort((a, b) => a.number - b.number);
    expect(s01.map((f) => f.status)).toEqual(['paid', 'due', 'due']);
    expect(s01[1].dueDate < '2026-12-06').toBe(true); // overdue
    expect(s01[2].dueDate).toBe('2026-12-12'); // within a week, its 7-day reminder sent
    expect(s01[2].reminders).toEqual(['d7']);
    const notes = of('ParentNotification').filter((n) => n.kind === 'fee_due');
    expect(notes.length).toBeGreaterThan(2);
    expect(notes.every((n) => /SAR due on/.test(n.title))).toBe(true);
  });
});

describe('the parent fee screens use the school currency', () => {
  let mongo: MongoMemoryServer;
  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    Object.assign(process.env, {
      NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h',
      JWT_ISSUER: 'enara-backend', JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
      CORS_ALLOWED_ORIGINS: 'http://localhost:5173', TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false', SCHOOL_APP_FEES_ENABLED: 'true', SCHOOL_APP_NOTIFICATIONS_ENABLED: 'true',
    });
    (await import('../../src/config/env')).resetConfigForTests();
    await mongoose.connect(mongo.getUri());
    const db = mongoose.connection;
    const sections = { schoolApp: { sections: { fees: true, notifications: true } } };
    await db.collection('institutions').insertMany([
      { id: 'SA-1', name: 'Riyadh school', country: 'SA', timeZone: 'Asia/Riyadh', ...sections },
      { id: 'EG-1', name: 'Cairo school', country: 'EG', ...sections },
      { id: 'XX-1', name: 'A school without a country', ...sections },
    ]);
    const { ParentLearnerLink } = await import('../../src/models/ParentLearnerLink');
    const { SchoolInstalment } = await import('../../src/schoolApp/models');
    for (const [sid, inst] of [['S-SA', 'SA-1'], ['S-EG', 'EG-1'], ['S-XX', 'XX-1']]) {
      await db.collection('students').insertOne({ id: sid, name: `Learner ${sid}`, email: `${sid}@x.example`, institutionId: inst });
      await ParentLearnerLink.create({ id: `l-${sid}`, parentUserId: 'p1', studentId: sid, institutionId: inst, role: 'owner', status: 'active', consent: 'captured' });
      await SchoolInstalment.create({ id: `i-${sid}`, institutionId: inst, studentId: sid, planName: 'Tuition', planKey: 'tuition', number: 1, amount: 8000, dueDate: '2026-12-13', status: 'due', source: { kind: 'seed', at: new Date() } });
    }
    forgetSchoolCurrencies();
  }, 120_000);
  afterAll(async () => {
    await mongoose.disconnect();
    await mongo.stop();
  });

  it('fee screen and home card: SAR for the Saudi school, EGP for the Egyptian one and for one without a country', async () => {
    const svc = await import('../../src/parents/service');
    const fees = await import('../../src/schoolApp/fees');
    const now = new Date('2026-12-06T10:00:00Z');
    for (const [sid, cur] of [['S-SA', 'SAR'], ['S-EG', 'EGP'], ['S-XX', 'EGP']]) {
      const ctx = await svc.requireLearner('p1', sid);
      expect([sid, (await fees.feesForParent(ctx, now)).currency]).toEqual([sid, cur]);
      expect([sid, (await fees.feesSummary(ctx, now))?.currency]).toEqual([sid, cur]);
    }
  });

  it('the 7-day reminder is written in the school currency', async () => {
    const fees = await import('../../src/schoolApp/fees');
    await fees.runFeeReminders(new Date('2026-12-06T10:00:00Z'));
    const { ParentNotification } = await import('../../src/schoolApp/models');
    const titles = Object.fromEntries((await ParentNotification.find({ kind: 'fee_due' }).lean()).map((n) => [n.studentId, n.title]));
    expect(titles['S-SA']).toMatch(/8000 SAR due on 2026-12-13/);
    expect(titles['S-EG']).toMatch(/8000 EGP due on 2026-12-13/);
  });
});
