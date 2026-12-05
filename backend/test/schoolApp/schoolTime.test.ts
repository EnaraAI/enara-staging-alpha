import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_SCHOOL_TZ, forgetSchoolZones, localDate, localHm, localWeekday, schoolZone, validZone } from '../../src/schoolApp/schoolTime';
import { inWindow } from '../../src/schoolApp/busLive';

// Parents school app on the school's own clock (src/schoolApp/schoolTime.ts): just after local midnight a parent in Cairo or
// Riyadh sees the new day, and bus trip hours are the school's hours. December: Cairo UTC+2, Riyadh UTC+3.
const SAT_2130_UTC = new Date('2026-12-05T21:30:00Z'); // Riyadh Sun 00:30, Cairo Sat 23:30
const SAT_2205_UTC = new Date('2026-12-05T22:05:00Z'); // Riyadh Sun 01:05, Cairo Sun 00:05

describe('school clock', () => {
  it('just after Riyadh midnight: Riyadh is already Sunday, Cairo still Saturday', () => {
    expect(localDate(SAT_2130_UTC, 'Asia/Riyadh')).toBe('2026-12-06');
    expect(localWeekday(SAT_2130_UTC, 'Asia/Riyadh')).toBe(0);
    expect(localHm(SAT_2130_UTC, 'Asia/Riyadh')).toBe('00:30');
    expect(localDate(SAT_2130_UTC)).toBe('2026-12-05');
    expect(localWeekday(SAT_2130_UTC)).toBe(6);
  });

  it('just after Cairo midnight: Sunday, and the hour reads 00 (never 24)', () => {
    expect(localDate(SAT_2205_UTC, 'Africa/Cairo')).toBe('2026-12-06');
    expect(localWeekday(SAT_2205_UTC, 'Africa/Cairo')).toBe(0);
    expect(localHm(SAT_2205_UTC, 'Africa/Cairo')).toBe('00:05');
    expect(localHm(new Date('2026-12-05T22:00:00Z'), 'Africa/Cairo')).toBe('00:00');
  });

  it('bus trip hours on the school clock: 06:10 in Riyadh is 05:10 in Cairo', () => {
    const riyadh0610 = new Date('2026-12-06T03:10:00Z');
    const windows = [{ from: '06:00', to: '09:30' }];
    expect(inWindow(windows, riyadh0610, 'Asia/Riyadh')).toBe(true);
    expect(inWindow(windows, riyadh0610)).toBe(false); // a school with no time zone keeps Cairo
    expect(inWindow([{ from: '00:00', to: '23:59' }], SAT_2205_UTC, 'Africa/Cairo')).toBe(true); // 00:05, just after midnight
  });

  it('only real IANA zones', () => {
    expect(validZone('Asia/Riyadh')).toBe(true);
    expect(validZone('Mars/Olympus')).toBe(false);
    expect(validZone('')).toBe(false);
    expect(validZone(undefined)).toBe(false);
  });
});

describe('the school time zone and the parent overview', () => {
  let mongo: MongoMemoryServer;
  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    process.env.SCHOOL_APP_TIMETABLE_ENABLED = 'true';
    const db = mongoose.connection;
    await db.collection('institutions').insertMany([
      { id: 'SA-1', name: 'Riyadh school', timeZone: 'Asia/Riyadh', schoolApp: { sections: { timetable: true } } },
      { id: 'EG-1', name: 'Cairo school', schoolApp: { sections: { timetable: true } } },
      { id: 'XX-1', name: 'Bad zone', timeZone: 'Mars/Olympus' },
    ]);
    await db.collection('batches').insertMany([
      { id: 'B-SA', name: 'Grade 7A', institutionId: 'SA-1', academicYear: '2026' },
      { id: 'B-EG', name: 'Grade 7A', institutionId: 'EG-1', academicYear: '2026' },
    ]);
    await db.collection('students').insertMany([
      { id: 'S-SA', name: 'Saad', email: 's@sa.example', institutionId: 'SA-1', batchId: 'B-SA' },
      { id: 'S-EG', name: 'Omar', email: 'o@eg.example', institutionId: 'EG-1', batchId: 'B-EG' },
    ]);
    const row = (institutionId: string, day: number, subject: string) => ({ institutionId, groupName: 'Grade 7A', groupKey: 'grade 7a', day, period: 1, start: '07:00', end: '07:45', subject });
    await db.collection('school_timetable').insertMany([row('SA-1', 6, 'Saturday class'), row('SA-1', 0, 'Sunday class'), row('EG-1', 6, 'Saturday class'), row('EG-1', 0, 'Sunday class')]);
  }, 120_000);
  afterAll(async () => {
    delete process.env.SCHOOL_APP_TIMETABLE_ENABLED;
    await mongoose.disconnect();
    await mongo.stop();
  });

  it('reads Institution.timeZone; none or an invalid one is Cairo', async () => {
    forgetSchoolZones();
    expect(await schoolZone('SA-1')).toBe('Asia/Riyadh');
    expect(await schoolZone('EG-1')).toBe(DEFAULT_SCHOOL_TZ);
    expect(await schoolZone('XX-1')).toBe(DEFAULT_SCHOOL_TZ);
    expect(await schoolZone(undefined)).toBe(DEFAULT_SCHOOL_TZ);
  });

  it("at 00:30 Riyadh (21:30 UTC Saturday) the Riyadh parent sees Sunday's classes; the Cairo parent still Saturday's", async () => {
    forgetSchoolZones();
    const { schoolOverview } = await import('../../src/schoolApp/parentViews');
    const ctx = (studentId: string, institutionId: string) => ({ link: { institutionId, parentUserId: 'p1' }, student: { id: studentId, institutionId } }) as never;
    const sa = await schoolOverview(ctx('S-SA', 'SA-1'), SAT_2130_UTC);
    expect(sa.today).toBe('2026-12-06');
    expect((sa.todayClasses as { subject: string }[]).map((c) => c.subject)).toEqual(['Sunday class']);
    const eg = await schoolOverview(ctx('S-EG', 'EG-1'), SAT_2130_UTC);
    expect(eg.today).toBe('2026-12-05');
    expect((eg.todayClasses as { subject: string }[]).map((c) => c.subject)).toEqual(['Saturday class']);
    // Just after Cairo midnight the Cairo parent moves to Sunday too.
    const eg2 = await schoolOverview(ctx('S-EG', 'EG-1'), SAT_2205_UTC);
    expect((eg2.todayClasses as { subject: string }[]).map((c) => c.subject)).toEqual(['Sunday class']);
  });
});
