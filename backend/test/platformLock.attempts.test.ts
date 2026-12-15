import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

// In-platform lock (services/platformLock.ts, docs/lms/PLATFORM_LOCK.md), end to end through the API: the student confirms the
// rules first; leaving the page (or a page that went silent) closes the test with a real submit of the answers so far, graded as
// usual in English and Arabic; the school's exam integrity records it with a high flag; the class's teacher reopens it with one
// click and its grade is undone everywhere (grade fields, learning evidence, grade ledger, LMS gradebook); the student carries on
// in the same attempt and the new grade counts.

let mongo: MongoMemoryServer;
let app: ReturnType<typeof import('../src/app').createApp>;
let signAccessToken: typeof import('../src/auth/jwt').signAccessToken;
let M: Record<string, mongoose.Model<any>>;
const SITE = 'https://exam.school.test';

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  Object.assign(process.env, {
    NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h',
    JWT_ISSUER: 'enara-backend', JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
    CORS_ALLOWED_ORIGINS: SITE, FRONTEND_URL: SITE, ENARA_ORCHESTRATOR_URL: 'http://127.0.0.1:9999', ENARA_API_KEY: 'test-orchestrator-key',
    AI_ENGINE_URL: 'http://127.0.0.1:9998', AWS_S3_BUCKET: 'test-bucket', TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false',
    LMS_EXAM_PLATFORM_LOCK_ENABLED: 'true', LMS_EXAM_INTEGRITY_SCHOOLS: 'instA', GRADE_LEDGER_ENABLED: 'true', LMS_LOCKED_EXAM_ENABLED: 'true',
  });
  (await import('../src/config/env')).resetConfigForTests();
  ({ signAccessToken } = await import('../src/auth/jwt'));
  M = {};
  for (const name of ['User', 'Institution', 'Curriculum', 'CourseInstance', 'Student', 'Assignment', 'AssessmentAttempt', 'LearningEvent', 'LearningEvidence', 'GradeLedger', 'LearningObjective']) {
    const mod = await import(`../src/models/${name}`);
    M[name] = mod[name] ?? mod.GradeLedgerEntry;
  }
  const a = await import('../src/models/Assessment');
  M.Assessment = a.Assessment;
  M.AssessmentVersion = a.AssessmentVersion;
  const ei = await import('../src/examIntegrity/models');
  M.ExamIntegrityEvent = ei.ExamIntegrityEvent;
  M.ExamIntegrityFlag = ei.ExamIntegrityFlag;
  await mongoose.connect(mongo.getUri());
  for (const m of Object.values(M)) await m.createIndexes();
  app = (await import('../src/app')).createApp();
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

let n = 0;
async function bearer(role: 'student' | 'teacher' | 'admin', studentId?: string) {
  n += 1;
  const email = `${role}${n}@x.com`;
  const user = await M.User.create({ email, password: 'x', role, name: role === 'teacher' ? 'Ms Huda' : email, status: 'active', institutionId: 'instA', studentId });
  const auth = `Bearer ${signAccessToken({ id: user._id.toString(), email, role, institutionId: 'instA', studentId })}`;
  return {
    id: user._id.toString(),
    get: (url: string) => request(app).get(url).set('Authorization', auth),
    post: (url: string, body: object = {}) => request(app).post(url).set('Authorization', auth).send(body),
    put: (url: string, body: object) => request(app).put(url).set('Authorization', auth).send(body),
    patch: (url: string, body: object) => request(app).patch(url).set('Authorization', auth).send(body),
  };
}

let teacher: Awaited<ReturnType<typeof bearer>>;
let student: Awaited<ReturnType<typeof bearer>>;
beforeEach(async () => {
  await Promise.all(Object.values(M).map((m) => m.collection.deleteMany({}))); // the raw collection: the grade ledger refuses deletes
  await mongoose.connection.collection('rate_limits').deleteMany({});
  (await import('../src/services/featureFlags')).forgetFeatureFlags();
  process.env.LMS_EXAM_PLATFORM_LOCK_ENABLED = 'true';
  await M.Institution.create({ id: 'instA', name: 'A', features: { teaching_workflow_enabled: true } });
  await M.Curriculum.create({ id: 'cur', name: 'Science', courseName: 'Science', institutionId: 'instA', summary: 's', lastUpdated: '2026-01-01', status: 'deployed', assignedBatches: ['b'], chapters: [] });
  // Each question's own objective, so its learning evidence can be followed through the reopen.
  await M.LearningObjective.create([...ENGLISH, ...ARABIC].map((q, i) => ({ id: `obj-${q.id}`, institutionId: 'instA', curriculumId: 'cur', code: `SCI.${i}`, title: `Objective ${q.id}`, status: 'approved', lessonIds: [] })));
  teacher = await bearer('teacher');
  await M.CourseInstance.create({ id: 'cls', courseId: 's', courseName: 'Science 8', institutionId: 'instA', academicYear: '2026', batchId: 'b', curriculumId: 'cur', studentIds: [], instructorIds: [teacher.id], visibility: 'student' });
  await M.Student.create({ id: 'stu1', name: 'Salma', email: 'stu1@x.com', grade: '8', institutionId: 'instA', batchId: 'b' });
  student = await bearer('student', 'stu1');
});

const mc = (id: string, text: string, options: string[], correctAnswer: string) => ({ id, type: 'multiple-choice', text, options, correctAnswer, explanation: '', points: 1, objectiveIds: [`obj-${id}`] });
const ENGLISH = [
  mc('e1', 'Water boils at sea level at…', ['50 °C', '100 °C', '150 °C'], '100 °C'),
  mc('e2', 'Which is a mammal?', ['Shark', 'Whale', 'Trout'], 'Whale'),
  mc('e3', 'Plants make food by…', ['photosynthesis', 'respiration', 'digestion'], 'photosynthesis'),
  mc('e4', 'The Sun is a…', ['planet', 'star', 'moon'], 'star'),
];
const ARABIC = [
  mc('a1', 'ما الحالة التي يكون عليها الثلج؟', ['سائلة', 'صلبة', 'غازية'], 'صلبة'),
  mc('a2', 'أيّ مما يلي من الثدييات؟', ['القرش', 'الحوت', 'السلمون'], 'الحوت'),
  mc('a3', 'تصنع النباتات غذاءها بعملية…', ['البناء الضوئي', 'التنفس', 'الهضم'], 'البناء الضوئي'),
  mc('a4', 'الشمس…', ['كوكب', 'نجم', 'قمر'], 'نجم'),
];
const keyOf = (qs: typeof ENGLISH) => Object.fromEntries(qs.map((q) => [q.id, q.correctAnswer]));

async function assign(questions: typeof ENGLISH, extra: Record<string, unknown> = {}) {
  const created = await teacher.post('/api/assessments', { title: 'Unit test', subject: 'Science', curriculumId: 'cur', lifecycle: 'published', questions });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const r = await teacher.post('/api/assignments', { assessmentId: created.body.id, classId: 'cls', dueAt: new Date(Date.now() + 86_400_000).toISOString(), platformLock: { enabled: true }, ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
}
const attemptDoc = (id: string) => M.AssessmentAttempt.findOne({ id }).lean() as Promise<any>;
const marks = async (id: string) => Object.fromEntries((await attemptDoc(id)).answers.map((x: any) => [x.questionId, x.isCorrect]));
const confirmStart = (id: string) => student.post(`/api/me/assignments/${id}/attempts`, { platformLockAccepted: true });
const leave = (id: string, att: string, body: object) => student.post(`/api/me/assignments/${id}/attempts/${att}/leave`, body);

describe('in-platform lock: settings', () => {
  it('written answers only, one mode at a time, tutor closed; refused while the switch is off', async () => {
    const a = await assign(ENGLISH);
    expect(a.platformLock).toEqual({ enabled: true });
    expect(a.tutorPolicy).toBe('blocked');
    const created = await teacher.post('/api/assessments', { title: 'Other', subject: 'Science', curriculumId: 'cur', lifecycle: 'published', questions: ENGLISH });
    const both = await teacher.post('/api/assignments', { assessmentId: created.body.id, classId: 'cls', dueAt: new Date(Date.now() + 86_400_000).toISOString(), platformLock: { enabled: true }, lockedExam: { enabled: true } });
    expect(both.status).toBe(400);
    expect(both.body.error.code).toBe('EXAM_MODE_CONFLICT');
    const bad = await teacher.post('/api/assignments', { assessmentId: created.body.id, classId: 'cls', dueAt: new Date(Date.now() + 86_400_000).toISOString(), platformLock: true });
    expect(bad.status).toBe(400);
    expect((await teacher.get('/api/assignments/classes')).body.features).toMatchObject({ platformLock: true });
    process.env.LMS_EXAM_PLATFORM_LOCK_ENABLED = 'false';
    const off = await teacher.post('/api/assignments', { assessmentId: created.body.id, classId: 'cls', dueAt: new Date(Date.now() + 86_400_000).toISOString(), platformLock: { enabled: true } });
    expect(off.status).toBe(409);
    expect(off.body.error.code).toBe('PLATFORM_LOCK_UNAVAILABLE');
    // Switch off: nothing is enforced on the locked assignment (a normal start).
    expect((await student.post(`/api/me/assignments/${a.id}/attempts`)).status).toBe(201);
  });

  it('school default: Normal until the director changes it; teachers read it and cannot change it', async () => {
    expect((await teacher.get('/api/assignments/exam-settings')).body).toMatchObject({ defaultMode: 'normal', canChange: false });
    expect((await teacher.put('/api/assignments/exam-settings', { defaultMode: 'platform_lock' })).status).toBe(403);
    const director = await bearer('admin');
    const saved = await director.put('/api/assignments/exam-settings', { defaultMode: 'platform_lock' });
    expect(saved.status).toBe(200);
    expect((await teacher.get('/api/assignments/exam-settings')).body.defaultMode).toBe('platform_lock');
    expect((await director.put('/api/assignments/exam-settings', { defaultMode: 'exam' })).status).toBe(400);
  });
});

describe('in-platform lock: the student', () => {
  it('no question before the rules are confirmed; heartbeat keeps it open; blur alone is not a signal', async () => {
    const a = await assign(ENGLISH);
    const detail = await student.get(`/api/me/assignments/${a.id}`);
    expect(detail.body.platformLock).toMatchObject({ enabled: true, beatEveryMs: 5000, lostAfterMs: 30000, closed: null });
    const refused = await student.post(`/api/me/assignments/${a.id}/attempts`);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('PLATFORM_LOCK_CONFIRM');
    expect(refused.body.questions).toBeUndefined();
    expect(await M.AssessmentAttempt.countDocuments({})).toBe(0);
    const started = await confirmStart(a.id);
    expect(started.status).toBe(201);
    expect(started.body.platformLock).toMatchObject({ enabled: true, beatEveryMs: 5000 });
    const att = started.body.attempt.id;
    const beat = await student.post(`/api/me/assignments/${a.id}/attempts/${att}/heartbeat`);
    expect(beat.status).toBe(200);
    expect(beat.body.ok).toBe(true);
    expect((await attemptDoc(att)).platformLock.lastBeatAt).toBeTruthy();
    // Only page_hidden and fullscreen_exit close it: "blur" (or anything else) is refused, and the test stays open.
    expect((await leave(a.id, att, { why: 'blur' })).status).toBe(400);
    expect((await leave(a.id, att, { why: 'heartbeat_lost' })).status).toBe(400);
    expect((await attemptDoc(att)).status).toBe('in-progress');
    // The list says it is locked to the page.
    expect((await student.get('/api/me/assignments')).body.assignments[0].platformLock).toBe(true);
  });

  for (const [lang, questions] of [['English', ENGLISH], ['Arabic', ARABIC]] as const) {
    it(`leaving closes and submits the answers so far (saved + unsaved), graded right (${lang}); no new attempt until reopened`, async () => {
      const a = await assign(questions);
      const att = (await confirmStart(a.id)).body.attempt.id;
      const key = keyOf(questions);
      const [q1, q2, q3] = questions.map((q) => q.id);
      expect((await student.put(`/api/me/assignments/${a.id}/attempts/${att}/draft`, { answers: { [q1]: key[q1] } })).status).toBe(200);
      const wrong = questions[2].options.find((o) => o !== key[q3])!;
      const closed = await leave(a.id, att, { why: 'page_hidden', answers: { [q2]: key[q2], [q3]: wrong } });
      expect(closed.status).toBe(200);
      expect(closed.body).toEqual({ closed: true, why: 'page_hidden' });
      const doc = await attemptDoc(att);
      expect(doc.status).toBe('submitted');
      expect(doc.platformLock).toMatchObject({ why: 'page_hidden', closes: 1, acceptedAt: null });
      expect(doc.history.find((h: any) => h.action === 'submitted').by).toBe('system:platform-lock');
      expect(await marks(att)).toEqual({ [q1]: true, [q2]: true, [q3]: false, [questions[3].id]: false });
      expect(doc.totalPoints).toBe(2);
      // A second signal changes nothing.
      expect((await leave(a.id, att, { why: 'fullscreen_exit' })).body).toEqual({ closed: true, why: 'page_hidden' });
      expect((await attemptDoc(att)).platformLock.closes).toBe(1);
      // The page shows it closed; no new attempt (even with attempts left) until the teacher reopens it.
      await M.Assignment.updateOne({ id: a.id }, { $set: { maxAttempts: 3 } });
      const detail = await student.get(`/api/me/assignments/${a.id}`);
      expect(detail.body.canStart).toBe(false);
      expect(detail.body.platformLock.closed).toMatchObject({ why: 'page_hidden' });
      const again = await confirmStart(a.id);
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('PLATFORM_LOCK_CLOSED');
      expect(again.body.error.details).toMatchObject({ platformLock: true, why: 'page_hidden' });
    });
  }

  it('a page silent for 30 s is closed by the server with what was saved (not what it sends late); a restart never counts', async () => {
    const a = await assign(ENGLISH);
    const att = (await confirmStart(a.id)).body.attempt.id;
    await student.put(`/api/me/assignments/${a.id}/attempts/${att}/draft`, { answers: { e1: '100 °C' } });
    await M.AssessmentAttempt.updateOne({ id: att }, { $set: { 'platformLock.lastBeatAt': new Date(Date.now() - 31_000) } });
    const { lockServerStart } = await import('../src/services/platformLock');
    // The server itself started only a moment ago: those 31 s are not counted (a deploy never closes a test).
    const ok = await student.put(`/api/me/assignments/${a.id}/attempts/${att}/draft`, { answers: { e1: '100 °C' } });
    expect(ok.status).toBe(200);
    await M.AssessmentAttempt.updateOne({ id: att }, { $set: { 'platformLock.lastBeatAt': new Date(Date.now() - 31_000) } });
    const started = lockServerStart.at;
    lockServerStart.at = Date.now() - 600_000;
    onTestFinished(() => { lockServerStart.at = started; });
    const late = await student.put(`/api/me/assignments/${a.id}/attempts/${att}/draft`, { answers: { e1: '100 °C', e2: 'Whale' } });
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('PLATFORM_LOCK_CLOSED');
    const doc = await attemptDoc(att);
    expect(doc.platformLock.why).toBe('heartbeat_lost');
    expect(await marks(att)).toMatchObject({ e1: true, e2: false });
    const { heartbeatLost } = await import('../src/services/platformLock');
    const silent = { status: 'in-progress', platformLock: { acceptedAt: new Date(Date.now() - 120_000), lastBeatAt: new Date(Date.now() - 60_000) } };
    expect(heartbeatLost(silent, new Date(), Date.now() - 600_000)).toBe(true);
    expect(heartbeatLost(silent, new Date(), Date.now() - 5_000)).toBe(false); // the server started 5 s ago: no time lost yet
  });

  it("the student's own submit is never an automatic close; an attempt started before the lock is left as it started", async () => {
    const a = await assign(ENGLISH);
    const att = (await confirmStart(a.id)).body.attempt.id;
    const sub = await student.post(`/api/me/assignments/${a.id}/attempts/${att}/submit`, { answers: keyOf(ENGLISH) });
    expect(sub.status).toBe(200);
    expect((await leave(a.id, att, { why: 'page_hidden' })).body).toEqual({ closed: false, why: null });
    const doc = await attemptDoc(att);
    expect(doc.platformLock.closes).toBe(0);
    expect(doc.history.find((h: any) => h.action === 'submitted').by).not.toBe('system:platform-lock');

    const b = await assign(ENGLISH, { platformLock: { enabled: false } });
    const before = (await student.post(`/api/me/assignments/${b.id}/attempts`)).body.attempt.id;
    expect((await teacher.patch(`/api/assignments/${b.id}`, { platformLock: { enabled: true } })).status).toBe(200);
    const resumed = await student.post(`/api/me/assignments/${b.id}/attempts`);
    expect(resumed.status).toBe(201);
    expect(resumed.body.attempt.id).toBe(before);
    expect(resumed.body.platformLock).toBeUndefined();
    expect((await student.put(`/api/me/assignments/${b.id}/attempts/${before}/draft`, { answers: { e1: '100 °C' } })).status).toBe(200);
  });
});

describe('in-platform lock: exam integrity and the teacher reopen', () => {
  for (const [lang, questions] of [['English', ENGLISH], ['Arabic', ARABIC]] as const) {
    it(`flag, reopen undoes the grade everywhere, the student continues and the new grade counts (${lang})`, async () => {
      const a = await assign(questions);
      const key = keyOf(questions);
      const ids = questions.map((q) => q.id);
      const att = (await confirmStart(a.id)).body.attempt.id;
      await student.put(`/api/me/assignments/${a.id}/attempts/${att}/draft`, { answers: { [ids[0]]: key[ids[0]] } });
      await leave(a.id, att, { why: 'fullscreen_exit' });
      // Graded and released (all answer-key questions), with its learning evidence.
      await vi.waitFor(async () => expect((await attemptDoc(att)).gradingStatus).toBe('released'), { timeout: 10_000 });
      await vi.waitFor(async () => expect(await M.LearningEvent.countDocuments({ 'refs.attemptId': att, type: 'question_answered' })).toBe(4), { timeout: 10_000 });
      const before = await attemptDoc(att);
      expect(before.score).toBe(25);

      // Exam integrity: the server's own event and a high flag with the agreed reason; a page can never send that event.
      expect(await M.ExamIntegrityEvent.countDocuments({ attemptId: att, type: 'attempt_auto_closed', pageId: 'server' })).toBe(1);
      const flag = (await M.ExamIntegrityFlag.findOne({ attemptId: att }).lean()) as any;
      expect(flag).toMatchObject({ type: 'auto_closed', source: 'platform_lock', strength: 'high', route: 'flag_teacher' });
      expect(flag.reason.ar).toBe('أُغلق الاختبار تلقائيًا بسبب مغادرة الصفحة.');
      expect(flag.evidence).toMatchObject({ reopenable: true, why: 'fullscreen_exit', attemptId: att, assignmentId: a.id });
      const { parseBatch } = await import('../src/examIntegrity/events');
      expect(() => parseBatch({ attemptId: att, device: 'd'.repeat(32), pageId: 'p'.repeat(16), sentAt: Date.now(), events: [{ type: 'attempt_auto_closed', at: Date.now(), seq: 0 }] })).toThrow();

      // The roster shows it, with the reason, and Reopen.
      const roster = (await teacher.get(`/api/assignments/${a.id}`)).body.roster;
      expect(roster[0].autoClosed).toMatchObject({ attemptId: att, why: 'fullscreen_exit', reopenable: true });

      // Only the class's teacher or the director reopens it.
      expect((await student.post(`/api/assignments/${a.id}/attempts/${att}/reopen`)).status).toBe(403);
      const reopened = await teacher.post(`/api/assignments/${a.id}/attempts/${att}/reopen`);
      expect(reopened.status, JSON.stringify(reopened.body)).toBe(200);
      expect(reopened.body.attempt).toMatchObject({ id: att, status: 'in-progress' });
      expect(reopened.body.flag.evidence).toMatchObject({ reopenable: false, reopened: { byName: 'Ms Huda' } });
      expect((await teacher.post(`/api/assignments/${a.id}/attempts/${att}/reopen`)).body.error.code).toBe('NOT_AUTO_CLOSED');

      // The grade is undone: the attempt's grade fields, its evidence (kept, invalidated), the ledger, the LMS gradebook.
      const open = await attemptDoc(att);
      expect(open).toMatchObject({ status: 'in-progress', reopenCount: 1, answers: [] });
      for (const f of ['score', 'totalPoints', 'gradingStatus', 'submittedAt', 'releasedAt']) expect(open[f], f).toBeUndefined();
      expect(open.draftAnswers).toEqual({ [ids[0]]: key[ids[0]] });
      expect(open.platformLock.reopens).toHaveLength(1);
      const events = await M.LearningEvent.find({ 'refs.attemptId': att, type: { $in: ['question_answered', 'assessment_submitted'] } }).lean();
      expect(events.length).toBe(5);
      for (const e of events as any[]) expect(e.supersededBy).toBe(`reopen:${att}:1`);
      const evidence = await M.LearningEvidence.find({ sourceEventId: { $in: events.map((e: any) => e.id) } }).lean();
      for (const e of evidence as any[]) expect(e.invalidatedAt, 'evidence invalidated').toBeTruthy();
      expect(await M.GradeLedger.countDocuments({ attemptId: att, reason: 'reopened' })).toBe(1);
      const { linkResult } = await import('../src/integrations/lms/core/outbox');
      const lms = await linkResult({ enaraActivityId: a.id, institutionId: 'instA', scoringPolicy: 'latest' } as never, 'stu1');
      expect(lms).toMatchObject({ attemptId: att, score: { gradingProgress: 'NotReady', activityProgress: 'InProgress', scoreMaximum: 4 } });
      expect((lms!.score as { scoreGiven?: number }).scoreGiven).toBeUndefined();
      const rosterAfter = (await teacher.get(`/api/assignments/${a.id}`)).body.roster;
      expect(rosterAfter[0].autoClosed).toBeNull();
      expect(rosterAfter[0].reopened).toMatchObject({ attemptId: att, byName: 'Ms Huda' });

      // The student continues the same attempt after confirming the rules again (no clock ran meanwhile), and finishes it.
      expect((await student.get(`/api/me/assignments/${a.id}`)).body).toMatchObject({ canStart: true, openAttemptId: att, platformLock: { closed: null } });
      expect((await student.post(`/api/me/assignments/${a.id}/attempts`)).body.error.code).toBe('PLATFORM_LOCK_CONFIRM');
      const resumed = await confirmStart(a.id);
      expect(resumed.body.attempt.id).toBe(att);
      expect(resumed.body.attempt.draftAnswers).toEqual({ [ids[0]]: key[ids[0]] });
      const done = await student.post(`/api/me/assignments/${a.id}/attempts/${att}/submit`, { answers: key });
      expect(done.status).toBe(200);
      await vi.waitFor(async () => expect((await attemptDoc(att)).gradingStatus).toBe('released'), { timeout: 10_000 });
      expect(await marks(att)).toEqual(Object.fromEntries(ids.map((id) => [id, true])));
      expect((await attemptDoc(att)).score).toBe(100);
      // New evidence under the reopen's own keys; the old stays superseded.
      await vi.waitFor(async () => expect(await M.LearningEvent.countDocuments({ 'refs.attemptId': att, type: 'question_answered', supersededBy: { $exists: false } })).toBe(4), { timeout: 10_000 });
      const fresh = (await M.LearningEvent.find({ 'refs.attemptId': att, type: 'question_answered', supersededBy: { $exists: false } }).lean()) as any[];
      for (const e of fresh) expect(e.idempotencyKey).toMatch(new RegExp(`^attempt:${att}:r1:q:`));
      const lmsAfter = await linkResult({ enaraActivityId: a.id, institutionId: 'instA', scoringPolicy: 'latest' } as never, 'stu1');
      expect(lmsAfter?.score).toMatchObject({ scoreGiven: 4, scoreMaximum: 4, gradingProgress: 'FullyGraded' });
    });
  }

  it('reopen after the due date gives the time that was left as an extension; refused on a closed assignment', async () => {
    const a = await assign(ENGLISH, { timeLimitMinutes: 20 });
    const att = (await confirmStart(a.id)).body.attempt.id;
    await leave(a.id, att, { why: 'page_hidden' });
    // 5 minutes had gone when it closed; the due date has passed since.
    const closedAt = new Date(Date.now() - 2 * 3_600_000);
    await M.AssessmentAttempt.updateOne({ id: att }, { $set: { 'platformLock.closedAt': closedAt, expiresAt: new Date(closedAt.getTime() + 15 * 60_000) } });
    await M.Assignment.updateOne({ id: a.id }, { $set: { dueAt: new Date(Date.now() - 3_600_000), opensAt: new Date(Date.now() - 5 * 3_600_000) } });
    await M.Assignment.updateOne({ id: a.id }, { $set: { state: 'closed' } });
    expect((await teacher.post(`/api/assignments/${a.id}/attempts/${att}/reopen`)).body.error.code).toBe('ASSIGNMENT_CLOSED');
    await M.Assignment.updateOne({ id: a.id }, { $set: { state: 'published' } });
    const r = await teacher.post(`/api/assignments/${a.id}/attempts/${att}/reopen`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const left = new Date(r.body.attempt.expiresAt).getTime() - Date.now();
    expect(left).toBeGreaterThan(14 * 60_000);
    expect(left).toBeLessThanOrEqual(15 * 60_000);
    const ext = ((await M.Assignment.findOne({ id: a.id }).lean()) as any).extensions.find((x: any) => x.studentId === 'stu1');
    expect(new Date(ext.dueAt).getTime()).toBe(new Date(r.body.attempt.expiresAt).getTime());
    const resumed = await confirmStart(a.id);
    expect(resumed.status).toBe(201);
    expect(resumed.body.attempt.id).toBe(att);
  });

  it('a silent page: the time left counts from its last heartbeat; past the time limit, the time limit closes it instead', async () => {
    const { lockServerStart } = await import('../src/services/platformLock');
    const started = lockServerStart.at;
    lockServerStart.at = Date.now() - 24 * 3_600_000;
    onTestFinished(() => { lockServerStart.at = started; });
    // Silent since 10 minutes into a 30-minute test, closed only now (the next request): 20 minutes come back, not 0.
    const a = await assign(ENGLISH, { timeLimitMinutes: 30 });
    const att = (await confirmStart(a.id)).body.attempt.id;
    const lastBeat = new Date(Date.now() - 40 * 60_000);
    await M.AssessmentAttempt.updateOne({ id: att }, { $set: { 'platformLock.lastBeatAt': lastBeat, expiresAt: new Date(Date.now() + 60_000) } });
    expect((await student.get(`/api/me/assignments/${a.id}`)).body.platformLock.closed.why).toBe('heartbeat_lost');
    // As if the time limit were still ahead at the last heartbeat (20 minutes left then).
    await M.AssessmentAttempt.updateOne({ id: att }, { $set: { expiresAt: new Date(lastBeat.getTime() + 20 * 60_000) } });
    const r = await teacher.post(`/api/assignments/${a.id}/attempts/${att}/reopen`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const left = new Date(r.body.attempt.expiresAt).getTime() - Date.now();
    expect(left).toBeGreaterThan(19 * 60_000);
    expect(left).toBeLessThanOrEqual(20 * 60_000);

    // Past its time limit and silent: the time limit submits it (saved answers) and there is nothing to reopen.
    const b = await assign(ENGLISH, { timeLimitMinutes: 30 });
    const bt = (await confirmStart(b.id)).body.attempt.id;
    await student.put(`/api/me/assignments/${b.id}/attempts/${bt}/draft`, { answers: { e1: '100 °C' } });
    await M.AssessmentAttempt.updateOne({ id: bt }, { $set: { 'platformLock.lastBeatAt': new Date(Date.now() - 40 * 60_000), expiresAt: new Date(Date.now() - 10 * 60_000) } });
    const view = await student.get(`/api/me/assignments/${b.id}`);
    expect(view.body.platformLock.closed).toBeNull();
    const doc = await attemptDoc(bt);
    expect(doc.status).toBe('submitted');
    expect(doc.platformLock.closes).toBe(0);
    expect(doc.history.find((h: any) => h.action === 'submitted').by).toBe('system:time-limit');
    expect(await marks(bt)).toMatchObject({ e1: true, e2: false });
    expect((await teacher.post(`/api/assignments/${b.id}/attempts/${bt}/reopen`)).body.error.code).toBe('NOT_AUTO_CLOSED');
  });
});
