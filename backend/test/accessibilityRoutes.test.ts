import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NO_SETTINGS } from '../src/models/AccessibilityProfile';

// Accessibility week 1 (docs/accessibility/WEEK1_NOTES.md): the staff routes and the student's read-only route, against a
// real (in-memory) database. School A: teacher t1 teaches class ci-A1 (students s1, s2), teacher t2 teaches ci-A2 (s3).
// School B: one class and student. Switch LMS_ACCESSIBILITY_ENABLED on, except where a test says off.

let mongo: MongoMemoryServer;
let app: ReturnType<typeof import('../src/app')['createApp']>;
let M: Record<string, mongoose.Model<any>>;
const tok: Record<string, string> = {};
const PW = 'accessibility-test-password';
const sight = { ...NO_SETTINGS, textSize: 200, highContrast: true, reduceMotion: true, readAloud: true };
const hearing = { ...NO_SETTINGS, captionsDefault: true, visualAlerts: true };

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  Object.assign(process.env, {
    NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h',
    JWT_ISSUER: 'enara-backend', JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
    CORS_ALLOWED_ORIGINS: 'http://localhost:5173', AWS_S3_BUCKET: '', TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false',
    LMS_ACCESSIBILITY_ENABLED: 'true',
  });
  for (const k of ['ENROLLMENT_READ_FROM', 'ENROLLMENT_MULTI_CLASS', 'AI_PAUSED']) delete process.env[k];
  (await import('../src/config/env')).resetConfigForTests();
  await mongoose.connect(mongo.getUri());
  M = {};
  for (const name of ['User', 'Institution', 'CourseInstance', 'Student', 'Batch', 'AuditEvent']) M[name] = (await import(`../src/models/${name}`))[name];
  M.AccessibilityProfile = (await import('../src/models/AccessibilityProfile')).AccessibilityProfile;
  const hash = bcrypt.hashSync(PW, 4);
  const ids: Record<string, string> = {};
  for (const inst of ['ax-A', 'ax-B']) {
    await M.Institution.create({ id: inst, name: `AX ${inst}`, features: {} });
    for (const role of ['admin', 'academic_manager']) await M.User.create({ email: `${role}@${inst}.test`, password: hash, role, name: `${role} ${inst}`, status: 'active', institutionId: inst });
  }
  for (const t of ['t1', 't2']) ids[t] = String((await M.User.create({ email: `${t}@ax-A.test`, password: hash, role: 'teacher', name: `Teacher ${t}`, status: 'active', institutionId: 'ax-A' }))._id);
  const groups = [['ax-A', 'g-A1'], ['ax-A', 'g-A2'], ['ax-B', 'g-B1']];
  for (const [inst, id] of groups) await M.Batch.create({ id, name: `Group ${id}`, institutionId: inst, academicYear: '2026', studentCount: 0 });
  const classes = [['ax-A', 'ci-A1', 'g-A1', 't1'], ['ax-A', 'ci-A2', 'g-A2', 't2'], ['ax-B', 'ci-B1', 'g-B1', '']];
  for (const [inst, id, group, teacher] of classes) {
    await M.CourseInstance.create({ id, courseId: `crs-${id}`, courseName: `English ${id}`, institutionId: inst, academicYear: '2026', batchId: group, studentIds: [], instructorIds: teacher ? [ids[teacher]] : [], visibility: 'student' });
  }
  const students = [['ax-A', 's1', 'g-A1'], ['ax-A', 's2', 'g-A1'], ['ax-A', 's3', 'g-A2'], ['ax-B', 'sB', 'g-B1']];
  for (const [inst, id, group] of students) {
    await M.Student.create({ id, name: `Learner ${id}`, email: `${id}@${inst}.test`, grade: 'Grade 6', institutionId: inst, batchId: group });
    await M.User.create({ email: `${id}@${inst}.test`, password: hash, role: 'student', name: `Learner ${id}`, status: 'active', institutionId: inst, studentId: id });
  }
  app = (await import('../src/app')).createApp();
  const login = async (email: string) => `Bearer ${(await request(app).post('/api/auth/login').send({ email, password: PW })).body.token}`;
  for (const inst of ['ax-A', 'ax-B']) for (const role of ['admin', 'academic_manager']) tok[`${role}@${inst}`] = await login(`${role}@${inst}.test`);
  for (const t of ['t1', 't2']) tok[t] = await login(`${t}@ax-A.test`);
  for (const [inst, id] of students) tok[id] = await login(`${id}@${inst}.test`);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

const put = (who: string, path: string, body: unknown) => request(app).put(`/api/accessibility${path}`).set('Authorization', tok[who] ?? '').send(body as object);
const stored = async (scope: 'student' | 'class', targetId: string) => (await M.AccessibilityProfile.findOne({ scope, targetId }).lean())?.settings ?? null;
const mine = (who: string) => request(app).get('/api/me/accessibility').set('Authorization', tok[who]);

describe('switch off: nothing changes for anyone', () => {
  it('every route answers 404', async () => {
    process.env.LMS_ACCESSIBILITY_ENABLED = 'false';
    try {
      expect((await request(app).get('/api/accessibility').set('Authorization', tok['admin@ax-A'])).status).toBe(404);
      expect((await put('admin@ax-A', '/students/s1', { settings: sight })).status).toBe(404);
      expect((await mine('s1')).status).toBe(404);
      expect(await stored('student', 's1')).toBeNull();
    } finally {
      process.env.LMS_ACCESSIBILITY_ENABLED = 'true';
    }
  });
});

describe('writes', () => {
  it('the director sets a student (audited)', async () => {
    const r = await put('admin@ax-A', '/students/s1', { settings: sight });
    expect(r.status).toBe(200);
    expect(await stored('student', 's1')).toMatchObject(sight);
    const audit = await M.AuditEvent.findOne({ action: 'accessibility_profile_changed', targetId: 's1' }).lean();
    expect(audit).toMatchObject({ actorRole: 'admin', institutionId: 'ax-A', targetType: 'student', detail: { scope: 'student', from: null, to: sight } });
  });
  it('a teacher sets a student and a class they teach', async () => {
    expect((await put('t1', '/students/s2', { settings: hearing })).status).toBe(200);
    expect((await put('t1', '/classes/ci-A1', { settings: hearing })).status).toBe(200);
    expect(await stored('class', 'ci-A1')).toMatchObject(hearing);
  });
  it("a teacher of another class can't write (not found, nothing changed)", async () => {
    expect((await put('t1', '/students/s3', { settings: sight })).status).toBe(404);
    expect((await put('t1', '/classes/ci-A2', { settings: sight })).status).toBe(404);
    expect(await stored('student', 's3')).toBeNull();
    expect(await stored('class', 'ci-A2')).toBeNull();
  });
  it('another school is not found', async () => {
    expect((await put('admin@ax-A', '/students/sB', { settings: sight })).status).toBe(404);
    expect((await put('admin@ax-A', '/classes/ci-B1', { settings: sight })).status).toBe(404);
    expect(await stored('student', 'sB')).toBeNull();
  });
  it.each([['the academic manager', 'academic_manager@ax-A'], ['a student', 's3']])("%s can't write", async (_l, who) => {
    expect((await put(who, '/students/s3', { settings: sight })).status).toBe(403);
    expect((await put(who, '/classes/ci-A2', { settings: sight })).status).toBe(403);
    expect(await stored('student', 's3')).toBeNull();
  });
  it('a student has no write route of their own', async () => {
    expect((await request(app).put('/api/me/accessibility').set('Authorization', tok.s3).send({ settings: sight })).status).toBe(404);
    expect(await stored('student', 's3')).toBeNull();
  });
  it('invalid values: 400 and nothing changes; null clears', async () => {
    expect((await put('admin@ax-A', '/students/s3', { settings: { ...sight, textSize: 175 } })).status).toBe(400);
    expect((await put('admin@ax-A', '/students/s3', { settings: { ...sight, extraWaitSeconds: '6' } })).status).toBe(400);
    expect(await stored('student', 's3')).toBeNull();
    await put('admin@ax-A', '/students/s3', { settings: sight });
    expect((await put('admin@ax-A', '/students/s3', { settings: null })).status).toBe(200);
    expect(await stored('student', 's3')).toBeNull();
  });
  it('anonymous: 401', async () => {
    expect((await request(app).get('/api/accessibility')).status).toBe(401);
  });
});

describe('reads', () => {
  it("the student reads the settings in effect, read only: own wins as a whole, otherwise the class's", async () => {
    const s1 = (await mine('s1')).body;
    expect(s1).toMatchObject({ enabled: true, locked: true, source: 'student', settings: sight });
    expect(s1.settings.captionsDefault).toBe(false); // the class's captions do not mix into the student's own settings
    const s2 = (await mine('s2')).body;
    expect(s2).toMatchObject({ source: 'student', settings: hearing });
    expect((await put('t1', '/students/s2', { settings: null })).status).toBe(200);
    expect((await mine('s2')).body).toMatchObject({ source: 'class', settings: hearing });
    expect((await mine('s3')).body).toMatchObject({ source: 'none', settings: null });
  });
  it('a teacher sees only their classes and their students; the academic manager reads all, not editable', async () => {
    const t1 = (await request(app).get('/api/accessibility').set('Authorization', tok.t1)).body;
    expect(t1.canEdit).toBe(true);
    expect(t1.classes.map((c: { id: string }) => c.id)).toEqual(['ci-A1']);
    expect(t1.students.map((s: { id: string }) => s.id).sort()).toEqual(['s1', 's2']);
    const am = await request(app).get('/api/accessibility').set('Authorization', tok['academic_manager@ax-A']);
    expect(am.status).toBe(200);
    expect(am.body.canEdit).toBe(false);
    expect(am.body.students.map((s: { id: string }) => s.id).sort()).toEqual(['s1', 's2', 's3']);
    expect(am.body.students.find((s: { id: string }) => s.id === 's2').effective).toMatchObject({ source: 'class', settings: hearing });
  });
  it('a student cannot read the staff list', async () => {
    expect((await request(app).get('/api/accessibility').set('Authorization', tok.s1)).status).toBe(403);
  });
});
