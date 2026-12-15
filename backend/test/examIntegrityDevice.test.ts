import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startDb, stopDb } from './kt/helpers';
import { countReturns, placesOf, runsOf, sameDevice, twoPlaces, type DeviceEvent } from '../src/examIntegrity/deviceChecks';

// Anti-cheating track C step 6: the device flags (docs/lms/EXAM_DEVICE_FLAGS.md). The checks themselves (pure), then the runner on a
// real local MongoDB: switches, source 'device', both students' flags, a re-run keeps the review, the daily sweep.

const T0 = new Date('2026-12-14T10:00:00Z').getTime();
const at = (sec: number) => new Date(T0 + sec * 1000);
const LAPTOP = 'aaaaaaaa11111111aaaaaaaa11111111';
const PHONE = 'bbbbbbbb22222222bbbbbbbb22222222';
const TABLET = 'cccccccc33333333cccccccc33333333';

type Ev = DeviceEvent & { at: Date };
const ev = (type: string, sec: number, deviceHash: string, over: Partial<DeviceEvent> = {}): Ev => ({ type, at: at(sec), deviceHash, pageId: `page-${deviceHash.slice(0, 4)}`, ua: deviceHash === PHONE ? 'Chrome/Android' : 'Chrome/Windows', framed: false, attemptId: 'ATT-1', studentId: 'S1', ...over });
/** A stretch of work on one device: opening and answering questions every 20 s. */
const work = (from: number, to: number, device: string, over: Partial<DeviceEvent> = {}): Ev[] => {
  const out: Ev[] = [];
  for (let s = from, i = 0; s <= to; s += 20, i += 1) out.push(ev(i % 2 ? 'question_answered' : 'question_opened', s, device, over));
  return out;
};
/** Back and forth between two devices: `turns` stretches of `len` seconds with `gap` seconds between them. */
const alternate = (devices: string[], turns: number, len = 60, gap = 10, over: (d: string) => Partial<DeviceEvent> = () => ({})): Ev[] => {
  const out: Ev[] = [];
  for (let i = 0, s = 0; i < turns; i += 1, s += len + gap) out.push(...work(s, s + len, devices[i % devices.length], over(devices[i % devices.length])));
  return out;
};

describe('runsOf and countReturns', () => {
  it('a single move whose events are a few seconds out of order is one move, not three', () => {
    const items = [
      ...[0, 20, 40, 60].map((t) => ({ key: 'A', t: t * 1000, answer: true })),
      { key: 'B', t: 55_000, answer: true }, // the phone's clock is corrected separately: its first answer lands before the laptop's last
      ...[80, 100, 120].map((t) => ({ key: 'B', t: t * 1000, answer: true })),
    ];
    const runs = runsOf(items, 15_000);
    expect(runs.map((r) => r.key)).toEqual(['A', 'B']);
    expect(countReturns(runs, 120_000)).toBe(0);
  });

  it('a lone glance on the other device (a screen unlocked) does not split the work', () => {
    const items = [{ key: 'A', t: 0 }, { key: 'A', t: 60_000, answer: true }, { key: 'B', t: 90_000 }, { key: 'A', t: 120_000, answer: true }, { key: 'A', t: 200_000 }];
    expect(runsOf(items, 15_000).map((r) => r.key)).toEqual(['A']);
  });

  it('counts a return only when both moves are quick', () => {
    const runs = [{ key: 'A', from: 0, to: 60_000, events: 3, answers: 1 }, { key: 'B', from: 70_000, to: 120_000, events: 3, answers: 1 }, { key: 'A', from: 2_000_000, to: 2_100_000, events: 3, answers: 1 }];
    expect(countReturns(runs, 120_000)).toBe(0);
    expect(countReturns([...runs.slice(0, 2), { ...runs[2], from: 130_000, to: 200_000 }], 120_000)).toBe(1);
  });
});

describe('two_places (pure)', () => {
  it('raises nothing for one device, one move to another device (a resume), or a phone used for a while in the middle', () => {
    expect(twoPlaces(work(0, 900, LAPTOP))).toBeNull();
    expect(twoPlaces([...work(0, 600, LAPTOP), ...work(640, 1200, PHONE)])).toBeNull();
    // Laptop, phone 30 minutes later (laptop out of battery), laptop again 30 minutes after: not at the same time.
    expect(twoPlaces([...work(0, 300, LAPTOP), ...work(2100, 2400, PHONE), ...work(4200, 4500, LAPTOP)])).toBeNull();
    // Laptop, phone for a minute, laptop again: one return.
    expect(twoPlaces(alternate([LAPTOP, PHONE], 3))).toBeNull();
  });

  it('raises nothing for two tabs in one browser (one device, two pages)', () => {
    const events = alternate([LAPTOP, LAPTOP], 10).map((e, i) => ({ ...e, pageId: Math.floor(i / 4) % 2 ? 'page-tab-2' : 'page-tab-1' }));
    expect(twoPlaces(events)).toBeNull();
  });

  it('raises nothing for the ENARA page inside Moodle and in its own tab on one computer (two ids, one place)', () => {
    const MOODLE = 'dddddddd44444444dddddddd44444444';
    const events = alternate([LAPTOP, MOODLE], 12, 60, 10, (d) => ({ framed: d === MOODLE, ua: 'Chrome/Windows' }));
    expect(twoPlaces(events)).toBeNull();
    const places = placesOf(new Map([[LAPTOP, { uas: new Set(['Chrome/Windows']), framed: new Set([false]) }], [MOODLE, { uas: new Set(['Chrome/Windows']), framed: new Set([true]) }]]));
    expect(places.get(LAPTOP)).toBe(places.get(MOODLE));
  });

  it('back and forth: low at 2 returns, medium with answers on both or 3 returns, high at 5 with answers on both', () => {
    const answersOnlyOn = (events: Ev[], device: string) => events.map((e) => (e.deviceHash !== device && e.type === 'question_answered' ? { ...e, type: 'question_opened' } : e));
    expect(twoPlaces(answersOnlyOn(alternate([LAPTOP, PHONE], 4), LAPTOP))?.strength).toBe('low');
    expect(twoPlaces(alternate([LAPTOP, PHONE], 4))?.strength).toBe('medium');
    expect(twoPlaces(answersOnlyOn(alternate([LAPTOP, PHONE], 5), LAPTOP))?.strength).toBe('medium');
    expect(twoPlaces(answersOnlyOn(alternate([LAPTOP, PHONE], 9), LAPTOP))?.strength).toBe('medium');
    expect(twoPlaces(alternate([LAPTOP, PHONE], 7))?.strength).toBe('high');
  });

  it('two classmates-style identical phones are still two devices (same browser family, neither framed)', () => {
    const OTHER_PHONE = 'eeeeeeee55555555eeeeeeee55555555';
    const f = twoPlaces(alternate([PHONE, OTHER_PHONE], 7, 60, 10, () => ({ ua: 'Chrome/Android' })));
    expect(f?.strength).toBe('high');
  });

  it('says it plainly in Arabic and English, with facts only in the evidence', () => {
    const f = twoPlaces(alternate([LAPTOP, PHONE], 7))!;
    expect(f.type).toBe('two_places');
    expect(f.reason.ar).toContain('من جهازين في الوقت نفسه');
    expect(f.reason.ar).toContain('5 مرات');
    expect(f.reason.ar).toContain('في أقلَّ من دقيقتين');
    expect(f.reason.ar).toContain('من كلا الجهازين');
    expect(f.reason.en).toBe('This attempt was worked on from 2 devices at the same time: the work went back to a device it had left 5 times, each move within 2 minutes, and questions were answered on both.');
    expect(f.evidence).toMatchObject({ returns: 5, switches: 6, answeredFromBoth: true });
    const places = f.evidence.places as { devices: string[]; browser: string[]; answers: number }[];
    expect(places.map((p) => p.devices[0]).sort()).toEqual([LAPTOP.slice(0, 8), PHONE.slice(0, 8)]);
    expect(places.find((p) => p.devices[0] === PHONE.slice(0, 8))?.browser).toEqual(['Chrome/Android']);
    expect(Buffer.byteLength(JSON.stringify(f.evidence))).toBeLessThan(20_000);
    // Three devices: the Arabic plural and "more than one".
    const three = twoPlaces(alternate([LAPTOP, PHONE, TABLET], 12, 60, 10, (d) => (d === TABLET ? { ua: 'Safari/iOS' } : {})))!;
    expect(three.reason.ar).toContain('من 3 أجهزة');
    expect(three.reason.en).toContain('from 3 devices');
  });

  it('a very long attempt keeps its evidence small', () => {
    const f = twoPlaces(alternate([LAPTOP, PHONE], 200, 30, 5))!;
    expect(f.strength).toBe('high');
    expect((f.evidence.timeline as unknown[]).length).toBe(40);
    expect(f.evidence.timelineCut).toBe(160);
    expect(Buffer.byteLength(JSON.stringify(f.evidence))).toBeLessThan(20_000);
  });
});

describe('same_device (pure)', () => {
  const mine = work(0, 600, TABLET);
  const theirs = (from: number, to: number, over: Partial<DeviceEvent> = {}) => work(from, to, TABLET, { attemptId: 'ATT-2', studentId: 'S2', ...over });

  it('raises nothing on different devices, far apart in time, or for the same student\'s own other attempt', () => {
    expect(sameDevice(mine, work(0, 600, PHONE, { attemptId: 'ATT-2', studentId: 'S2' }))).toBeNull();
    expect(sameDevice(mine, theirs(600 + 30 * 60, 600 + 50 * 60))).toBeNull();
    expect(sameDevice(mine, theirs(700, 1200, { studentId: 'S1' }))).toBeNull();
  });

  it('one right after the other within 10 minutes: low, with the gap', () => {
    const f = sameDevice(mine, theirs(600 + 5 * 60, 600 + 20 * 60))!;
    expect(f.strength).toBe('low');
    expect(f.reason.en).toBe("The same device was used for another student's attempt at the same test 5 minutes before or after this attempt.");
    expect(f.reason.ar).toBe('استُخدم الجهاز نفسه في محاولة طالبٍ آخر في الاختبار نفسه بفارق 5 دقائق قبل هذه المحاولة أو بعدها.');
    expect(f.evidence.partners).toMatchObject([{ attemptId: 'ATT-2', studentId: 'S2', level: 'low', gapSec: 300, device: TABLET.slice(0, 8) }]);
  });

  it('at the same time: medium; back and forth between the two students: high', () => {
    // Their work starts while mine is still going: one return.
    const overlap = sameDevice([...work(0, 300, TABLET), ...work(700, 900, TABLET)], theirs(400, 600))!;
    expect(overlap.strength).toBe('medium');
    expect(overlap.reason.ar).toBe('استُخدم الجهاز نفسه في هذه المحاولة وفي محاولة طالبٍ آخر في الاختبار نفسه في الوقت ذاته.');
    const swaps = sameDevice([...work(0, 100, TABLET), ...work(300, 400, TABLET), ...work(600, 700, TABLET)], [...theirs(150, 250), ...theirs(450, 550)])!;
    expect(swaps.strength).toBe('high');
    expect(swaps.reason.en).toContain('going back and forth between the attempts 3 times');
    expect(swaps.reason.ar).toContain('مع التنقّل بين المحاولتين 3 مرات');
  });

  it('two other students: plural in both languages, strongest first', () => {
    const f = sameDevice(mine, [...theirs(600 + 3 * 60, 900 + 3 * 60), ...work(200, 400, TABLET, { attemptId: 'ATT-3', studentId: 'S3' })])!;
    expect(f.strength).toBe('medium');
    expect((f.evidence.partners as { attemptId: string }[]).map((p) => p.attemptId)).toEqual(['ATT-3', 'ATT-2']);
    expect(f.reason.ar).toContain('وفي محاولات طالبَين آخرَين');
    expect(f.reason.en).toContain("for 2 other students' attempts");
  });
});

describe('runner (database)', () => {
  type Models = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  let M: Models;
  const ON = 'EI-DEV-ON';
  const OFF = 'EI-DEV-OFF';

  beforeAll(async () => {
    await startDb('examintegritydevice');
    M = {
      ...(await import('../src/examIntegrity/models')),
      ...(await import('../src/models/AssessmentAttempt')),
      ...(await import('../src/examIntegrity/runDeviceChecks')),
      ...(await import('../src/examIntegrity/flagStore')),
    };
    await M.ExamIntegrityEvent.createIndexes();
    await M.ExamIntegrityFlag.createIndexes();
  }, 120_000);
  afterAll(async () => { delete process.env.LMS_EXAM_INTEGRITY_SCHOOLS; delete process.env.LMS_EXAM_DEVICE_FLAGS_ENABLED; await stopDb(); });
  beforeEach(async () => {
    process.env.LMS_EXAM_INTEGRITY_SCHOOLS = `${ON}`;
    process.env.LMS_EXAM_DEVICE_FLAGS_ENABLED = 'true';
    await Promise.all([M.ExamIntegrityEvent.deleteMany({}), M.ExamIntegrityFlag.deleteMany({}), M.AssessmentAttempt.deleteMany({})]);
  });

  let seq = 0;
  const store = async (events: Ev[], institutionId = ON, assignmentId: string | null = 'ASG-1') => {
    await M.ExamIntegrityEvent.insertMany(events.map((e) => ({
      id: `eie_${(seq += 1)}`, institutionId, studentId: e.studentId, attemptId: e.attemptId, kind: assignmentId ? 'assignment' : 'assessment', assessmentId: 'AS-1', assignmentId,
      type: e.type, at: e.at, clientAt: e.at, receivedAt: e.at, deviceHash: e.deviceHash, pageId: e.pageId, seq: seq, ua: e.ua, ...(e.framed ? { framed: true } : {}),
    })));
  };
  const attempt = (id: string, studentId: string, over: Record<string, unknown> = {}) => M.AssessmentAttempt.create({
    id, studentId, institutionId: ON, assessmentId: 'AS-1', assessmentTitle: 'Unit test', subject: 'Maths', assignmentId: 'ASG-1', answers: [],
    status: 'submitted', startedAt: at(0), submittedAt: at(3000), ...over,
  });

  it('raises two_places with source device on a submitted attempt; nothing while a switch is off or before the submit', async () => {
    await attempt('ATT-1', 'S1');
    await store(alternate([LAPTOP, PHONE], 7));
    process.env.LMS_EXAM_DEVICE_FLAGS_ENABLED = 'false';
    expect(await M.runDeviceChecks('ATT-1')).toMatchObject({ ran: false, skipped: 'switch_off' });
    process.env.LMS_EXAM_DEVICE_FLAGS_ENABLED = 'true';
    process.env.LMS_EXAM_INTEGRITY_SCHOOLS = OFF;
    expect(await M.runDeviceChecks('ATT-1')).toMatchObject({ ran: false, skipped: 'switch_off' });
    process.env.LMS_EXAM_INTEGRITY_SCHOOLS = ON;
    await M.AssessmentAttempt.updateOne({ id: 'ATT-1' }, { $set: { status: 'in-progress' } });
    expect(await M.runDeviceChecks('ATT-1')).toMatchObject({ ran: false, skipped: 'not_submitted' });
    expect(await M.ExamIntegrityFlag.countDocuments({})).toBe(0);
    await M.AssessmentAttempt.updateOne({ id: 'ATT-1' }, { $set: { status: 'submitted' } });
    expect(await M.runDeviceChecks('ATT-1')).toMatchObject({ ran: true, raised: [{ type: 'two_places', strength: 'high' }] });
    const flag = await M.ExamIntegrityFlag.findOne({ attemptId: 'ATT-1' }).lean();
    expect(flag).toMatchObject({ type: 'two_places', source: 'device', strength: 'high', status: 'new', studentId: 'S1', assignmentId: 'ASG-1', detectorVersion: 'device-v1' });
    expect(flag.reason.ar).toContain('جهازين');
  });

  it('same_device: both students get their flag naming the other; a re-run keeps the teacher\'s review', async () => {
    await attempt('ATT-1', 'S1');
    await attempt('ATT-2', 'S2');
    await attempt('ATT-9', 'S9', { assignmentId: 'ASG-OTHER' }); // another test on the same tablet at the same time: not counted
    await store([...work(0, 100, TABLET), ...work(300, 400, TABLET), ...work(600, 700, TABLET)]);
    await store([...work(150, 250, TABLET, { attemptId: 'ATT-2', studentId: 'S2' }), ...work(450, 550, TABLET, { attemptId: 'ATT-2', studentId: 'S2' })]);
    await store(work(120, 680, TABLET, { attemptId: 'ATT-9', studentId: 'S9' }), ON, 'ASG-OTHER');
    expect(await M.runDeviceChecks('ATT-1')).toMatchObject({ ran: true, raised: [{ type: 'same_device', strength: 'high' }], partners: ['ATT-2'] });
    const mineFlag = await M.ExamIntegrityFlag.findOne({ attemptId: 'ATT-1', type: 'same_device' }).lean();
    const theirFlag = await M.ExamIntegrityFlag.findOne({ attemptId: 'ATT-2', type: 'same_device' }).lean();
    expect(mineFlag.evidence.partners).toMatchObject([{ attemptId: 'ATT-2', studentId: 'S2', level: 'high' }]);
    expect(theirFlag.evidence.partners).toMatchObject([{ attemptId: 'ATT-1', studentId: 'S1', level: 'high' }]);
    expect(await M.ExamIntegrityFlag.countDocuments({ attemptId: 'ATT-9' })).toBe(0);

    await M.reviewFlag(mineFlag.id, 'normal', { id: 'T1', name: 'Teacher' }, 'twins, one tablet at home');
    await M.runDeviceChecks('ATT-1');
    expect(await M.ExamIntegrityFlag.findOne({ id: mineFlag.id }).lean()).toMatchObject({ status: 'normal', reviewNote: 'twins, one tablet at home' });
    expect(await M.ExamIntegrityFlag.countDocuments({ attemptId: 'ATT-1' })).toBe(1);
  });

  it('a self-paced test is matched by its assessment, never against a class assignment of the same assessment', async () => {
    await attempt('ATT-1', 'S1', { assignmentId: null });
    await attempt('ATT-2', 'S2', { assignmentId: null });
    await attempt('ATT-3', 'S3');
    await store(work(0, 600, TABLET), ON, null);
    await store(work(700, 900, TABLET, { attemptId: 'ATT-2', studentId: 'S2' }), ON, null);
    await store(work(610, 690, TABLET, { attemptId: 'ATT-3', studentId: 'S3' }), ON, 'ASG-1');
    const r = await M.runDeviceChecks('ATT-1');
    expect(r.partners).toEqual(['ATT-2']);
    expect(r.raised).toEqual([{ type: 'same_device', strength: 'low' }]);
  });

  it('the server\'s own events (deviceHash "server": an in-platform lock close) are no device: no two_places, no same_device', async () => {
    await attempt('ATT-1', 'S1');
    await attempt('ATT-2', 'S2');
    const server = (sec: number, attemptId: string, studentId: string) => [
      ev('attempt_auto_closed', sec, 'server', { attemptId, studentId, pageId: 'server' }),
      ev('window_focus', sec + 1, 'server', { attemptId, studentId, pageId: 'server' }), // even an activity type
    ];
    // S1 on a laptop, with server events in between (as if a second device); S2 on a phone with server events at the same moments.
    await store([...work(0, 100, LAPTOP), ...server(110, 'ATT-1', 'S1'), ...work(120, 200, LAPTOP), ...server(210, 'ATT-1', 'S1'), ...work(220, 300, LAPTOP), ...server(310, 'ATT-1', 'S1')]);
    await store([...work(0, 300, PHONE, { attemptId: 'ATT-2', studentId: 'S2' }), ...server(110, 'ATT-2', 'S2'), ...server(210, 'ATT-2', 'S2')]);
    expect(await M.runDeviceChecks('ATT-1')).toMatchObject({ ran: true, raised: [], partners: [] });
    expect(await M.runDeviceChecks('ATT-2')).toMatchObject({ ran: true, raised: [], partners: [] });
    expect(await M.ExamIntegrityFlag.countDocuments({})).toBe(0);
  });

  it('the daily sweep checks recent submitted attempts of the schools that have it on', async () => {
    await attempt('ATT-1', 'S1', { submittedAt: new Date() });
    await attempt('ATT-OLD', 'S2', { submittedAt: new Date(Date.now() - 30 * 86_400_000) });
    await store(alternate([LAPTOP, PHONE], 7));
    await store(alternate([TABLET, 'ffffffff66666666ffffffff66666666'], 7, 60, 10, () => ({ attemptId: 'ATT-OLD', studentId: 'S2' })));
    expect(await M.sweepDeviceChecks()).toEqual({ checked: 1, raised: 1, failed: 0 });
    process.env.LMS_EXAM_DEVICE_FLAGS_ENABLED = '';
    expect(await M.sweepDeviceChecks()).toEqual({ checked: 0, raised: 0, failed: 0 });
  });
});
