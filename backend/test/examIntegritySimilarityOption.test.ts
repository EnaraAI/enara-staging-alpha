import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Anti-cheating step 6, the teacher's option "Alert me when two written answers are nearly identical" (Assignment.similarityAlerts,
// examIntegrity/mishkat/runSimilarity.ts), through the API: on by default, turned off or on at create or later, recorded in the audit
// trail, only true or false accepted; the classes list says whether the school has exam integrity (the page shows the option then).

let mongo: MongoMemoryServer;
let app: ReturnType<typeof import('../src/app').createApp>;
let signAccessToken: typeof import('../src/auth/jwt').signAccessToken;
let M: Record<string, mongoose.Model<any>>;
let AuditEvent: mongoose.Model<any>; // append-only: never cleared, rows are told apart by assignment id
const SITE = 'https://exam.school.test';

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  Object.assign(process.env, {
    NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h',
    JWT_ISSUER: 'enara-backend', JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
    CORS_ALLOWED_ORIGINS: SITE, FRONTEND_URL: SITE, ENARA_ORCHESTRATOR_URL: 'http://127.0.0.1:9999', ENARA_API_KEY: 'test-orchestrator-key',
    AI_ENGINE_URL: 'http://127.0.0.1:9998', AWS_S3_BUCKET: 'test-bucket', TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false',
    LMS_EXAM_INTEGRITY_SCHOOLS: 'instA',
  });
  (await import('../src/config/env')).resetConfigForTests();
  ({ signAccessToken } = await import('../src/auth/jwt'));
  M = {};
  for (const name of ['User', 'Institution', 'Curriculum', 'CourseInstance', 'Student', 'Assignment', 'AssessmentAttempt']) M[name] = (await import(`../src/models/${name}`))[name];
  const a = await import('../src/models/Assessment');
  M.Assessment = a.Assessment;
  M.AssessmentVersion = a.AssessmentVersion;
  AuditEvent = (await import('../src/models/AuditEvent')).AuditEvent;
  await mongoose.connect(mongo.getUri());
  for (const m of Object.values(M)) await m.createIndexes();
  app = (await import('../src/app')).createApp();
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

let n = 0;
async function bearer(role: 'student' | 'teacher', studentId?: string) {
  n += 1;
  const email = `${role}${n}@x.com`;
  const user = await M.User.create({ email, password: 'x', role, name: email, status: 'active', institutionId: 'instA', studentId });
  const auth = `Bearer ${signAccessToken({ id: user._id.toString(), email, role, institutionId: 'instA', studentId })}`;
  return {
    id: user._id.toString(),
    get: (url: string) => request(app).get(url).set('Authorization', auth),
    post: (url: string, body: object = {}) => request(app).post(url).set('Authorization', auth).send(body),
    put: (url: string, body: object) => request(app).put(url).set('Authorization', auth).send(body),
    patch: (url: string, body: object) => request(app).patch(url).set('Authorization', auth).send(body),
  };
}

const STUDENTS = ['stu1', 'stu2', 'stu3', 'stu4', 'stu5', 'stu6'];
let teacher: Awaited<ReturnType<typeof bearer>>;
let students: Awaited<ReturnType<typeof bearer>>[];
beforeEach(async () => {
  await Promise.all(Object.values(M).map((m) => m.deleteMany({})));
  await mongoose.connection.collection('rate_limits').deleteMany({});
  (await import('../src/services/featureFlags')).forgetFeatureFlags();
  process.env.LMS_EXAM_INTEGRITY_SCHOOLS = 'instA';
  await M.Institution.create({ id: 'instA', name: 'A', features: { teaching_workflow_enabled: true } });
  await M.Curriculum.create({ id: 'cur', name: 'Science', courseName: 'Science', institutionId: 'instA', summary: 's', lastUpdated: '2026-01-01', status: 'deployed', assignedBatches: ['b'], chapters: [] });
  teacher = await bearer('teacher');
  await M.CourseInstance.create({ id: 'cls', courseId: 's', courseName: 'Science 8', institutionId: 'instA', academicYear: '2026', batchId: 'b', curriculumId: 'cur', studentIds: [], instructorIds: [teacher.id], visibility: 'student' });
  await M.Student.create(STUDENTS.map((id, i) => ({ id, name: `S${i}`, email: `${id}@x.com`, grade: '8', institutionId: 'instA', batchId: 'b' })));
  students = [];
  for (const id of STUDENTS) students.push(await bearer('student', id));
});

const QUESTIONS = [
  { id: 'q1', type: 'short-answer', text: 'لماذا تتكوّن الغيوم؟', correctAnswer: 'التكاثف', explanation: '', points: 2 },
  { id: 'q2', type: 'multiple-choice', text: 'Water boils at…', options: ['50 °C', '100 °C'], correctAnswer: '100 °C', explanation: '', points: 1 },
];
async function assign(extra: Record<string, unknown> = {}) {
  const created = await teacher.post('/api/assessments', { title: 'Water', subject: 'Science', curriculumId: 'cur', lifecycle: 'published', questions: QUESTIONS });
  expect(created.status).toBe(201);
  return teacher.post('/api/assignments', { assessmentId: created.body.id, classId: 'cls', dueAt: new Date(Date.now() + 86_400_000).toISOString(), ...extra });
}

describe('"Alert me when two written answers are nearly identical" (API)', () => {
  it('on by default; off when the teacher unticks it; turned off and on later, each change in the audit trail', async () => {
    const def = await assign();
    expect(def.status).toBe(201);
    expect(def.body.similarityAlerts).toBe(true);
    const off = (await assign({ similarityAlerts: false })).body;
    expect(off.similarityAlerts).toBe(false);
    expect((await teacher.patch(`/api/assignments/${off.id}`, { similarityAlerts: true })).body.similarityAlerts).toBe(true);
    expect((await teacher.patch(`/api/assignments/${off.id}`, { similarityAlerts: false })).body.similarityAlerts).toBe(false);
    expect((await teacher.patch(`/api/assignments/${off.id}`, { similarityAlerts: false })).body.similarityAlerts).toBe(false); // no change, no audit row
    const audit = await AuditEvent.find({ action: 'assignment_similarity_alerts_changed', targetId: off.id }).sort({ at: 1 }).lean() as any[];
    expect(audit.map((x) => x.detail.similarityAlerts)).toEqual([true, false]);
    const detail = (await teacher.get(`/api/assignments/${off.id}`)).body.assignment;
    expect(detail).toMatchObject({ similarityAlerts: false, writtenAnswers: true }); // the page shows the option for written answers
  });

  it('only true or false; students never see it', async () => {
    const bad = await assign({ similarityAlerts: 'yes' });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toMatch(/similarityAlerts must be true or false/);
    const a = (await assign()).body;
    expect((await teacher.patch(`/api/assignments/${a.id}`, { similarityAlerts: 1 })).status).toBe(400);
    const mine = await students[0].get('/api/me/assignments');
    expect(mine.body.assignments.map((x: any) => x.id)).toContain(a.id);
    expect(JSON.stringify(mine.body)).not.toMatch(/similarityAlerts/);
  });

  it('the classes list offers it only where exam integrity is on for the school', async () => {
    expect((await teacher.get('/api/assignments/classes')).body.features).toMatchObject({ similarityAlerts: true });
    const a = (await assign()).body;
    process.env.LMS_EXAM_INTEGRITY_SCHOOLS = 'another-school';
    expect((await teacher.get('/api/assignments/classes')).body.features).toMatchObject({ similarityAlerts: false });
    expect((await teacher.get(`/api/assignments/${a.id}`)).body.assignment.writtenAnswers).toBeUndefined();
  });
});
