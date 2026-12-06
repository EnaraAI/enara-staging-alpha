// The parent app on the child's school clock (#248 follow-up, owner 6 Dec 2026): the Riyadh school's parents saw "Cairo time" and
// Cairo days. Now every parent screen, the parent chat's "today", fees (overdue, reminders), consent deadlines, the chat analytics
// weeks and Moodle-synced dates use the school's Institution.timeZone; a school without one keeps Cairo. December: Cairo UTC+2,
// Riyadh UTC+3.
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cairoDay, cairoDayStart, cairoTime, weekDays, weekStartDay } from '../../src/parents/time';
import { practiceWeeks } from '../../src/schoolApp/chatAnalytics';
import { attendanceRows, announcementRows } from '../../src/schoolApp/moodleSync';
import { forgetSchoolZones } from '../../src/schoolApp/schoolTime';

const FRI_2130_UTC = new Date('2026-12-04T21:30:00Z'); // Riyadh Sat 00:30 (a new week), Cairo Fri 23:30
const R = 'Asia/Riyadh';

describe('parents calendar helpers on the school clock', () => {
  it('day, week, day start and clock time in Riyadh; Cairo when no zone is given', () => {
    expect(cairoDay(FRI_2130_UTC, R)).toBe('2026-12-05');
    expect(cairoDay(FRI_2130_UTC)).toBe('2026-12-04');
    expect(weekStartDay(FRI_2130_UTC, R)).toBe('2026-12-05');
    expect(weekStartDay(FRI_2130_UTC)).toBe('2026-11-28');
    expect(weekDays(FRI_2130_UTC, R)[6]).toBe('2026-12-11');
    expect(cairoDayStart('2026-12-05', R).toISOString()).toBe('2026-12-04T21:00:00.000Z');
    expect(cairoDayStart('2026-12-05').toISOString()).toBe('2026-12-04T22:00:00.000Z');
    expect(cairoTime(FRI_2130_UTC, R)).toBe('00:30');
    expect(cairoTime(FRI_2130_UTC)).toBe('23:30');
  });

  it('chat analytics weeks and Moodle dates follow the zone', () => {
    const s = [{ startedAt: FRI_2130_UTC, durationMin: 20 }];
    const riyadh = practiceWeeks(s, FRI_2130_UTC, 2, R);
    expect(riyadh.weeks).toEqual([{ start: '2026-11-28', minutes: 0 }, { start: '2026-12-05', minutes: 20 }]);
    const cairo = practiceWeeks(s, FRI_2130_UTC, 2);
    expect(cairo.weeks).toEqual([{ start: '2026-11-21', minutes: 0 }, { start: '2026-11-28', minutes: 20 }]);
    const sess = [{ id: 1, sessdate: FRI_2130_UTC.getTime() / 1000, attendance_log: [{ studentid: 7, statusid: 1 }], statuses: [{ id: 1, acronym: 'A' }] }];
    expect(attendanceRows(sess, () => 'S-1', FRI_2130_UTC.getTime() + 60_000, 14, R)[0].date).toBe('2026-12-05');
    expect(attendanceRows(sess, () => 'S-1', FRI_2130_UTC.getTime() + 60_000)[0].date).toBe('2026-12-04');
    const disc = [{ id: 3, name: 'Trip', message: 'x', created: FRI_2130_UTC.getTime() / 1000 }];
    expect(announcementRows('p', 'Grade 7A', disc, FRI_2130_UTC.getTime() + 60_000, 60, R)[0].publish).toBe('2026-12-05');
  });
});

describe('the parent screens read the school zone', () => {
  let mongo: MongoMemoryServer;
  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    Object.assign(process.env, {
      NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h',
      JWT_ISSUER: 'enara-backend', JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
      CORS_ALLOWED_ORIGINS: 'http://localhost:5173', TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false',
    });
    (await import('../../src/config/env')).resetConfigForTests();
    await mongoose.connect(mongo.getUri());
    const db = mongoose.connection;
    await db.collection('institutions').insertMany([
      { id: 'SA-1', name: 'Riyadh school', timeZone: R },
      { id: 'EG-1', name: 'Cairo school' },
    ]);
    await db.collection('students').insertMany([
      { id: 'S-SA', name: 'Saad Alqahtani', email: 's@sa.example', institutionId: 'SA-1' },
      { id: 'S-EG', name: 'Omar Hassan', email: 'o@eg.example', institutionId: 'EG-1' },
    ]);
    const { ParentLearnerLink } = await import('../../src/models/ParentLearnerLink');
    await ParentLearnerLink.create({ id: 'l-sa', parentUserId: 'p1', studentId: 'S-SA', institutionId: 'SA-1', role: 'owner', status: 'active', consent: 'captured' });
    await ParentLearnerLink.create({ id: 'l-eg', parentUserId: 'p1', studentId: 'S-EG', institutionId: 'EG-1', role: 'owner', status: 'active', consent: 'captured' });
    forgetSchoolZones();
  }, 120_000);
  afterAll(async () => {
    await mongoose.disconnect();
    await mongo.stop();
  });

  it('the learner context carries the school zone; the weekly status and the screens use it', async () => {
    const svc = await import('../../src/parents/service');
    const sa = await svc.requireLearner('p1', 'S-SA');
    const eg = await svc.requireLearner('p1', 'S-EG');
    expect(sa.tz).toBe(R);
    expect(eg.tz).toBe('Africa/Cairo');
    // Friday 23:30 in Cairo is already Saturday 00:30 in Riyadh: a new week there.
    const sw = await svc.weeklyStatus(sa, FRI_2130_UTC);
    const ew = await svc.weeklyStatus(eg, FRI_2130_UTC);
    expect(sw.weekStart).toBe('2026-12-05');
    expect(ew.weekStart).toBe('2026-11-28');
    expect(sw.days.find((d) => d.isToday)?.day).toBe('2026-12-05');
    expect(ew.days.find((d) => d.isToday)?.day).toBe('2026-12-04');
    const act = await svc.activity(sa, FRI_2130_UTC);
    expect(act.timezone).toBe(R);
    expect(act.calendar.days.find((d) => d.isToday)?.day).toBe('2026-12-05');
    expect((await svc.activity(eg, FRI_2130_UTC)).timezone).toBe('Africa/Cairo');
  });
});
