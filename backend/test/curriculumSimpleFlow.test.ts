import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Curriculum simple flow (docs plan, 10 Dec): "Publish to these classes" in one
// step, drafts never linked to a class, a clean delete, safe unassign, and
// school admins pick a class's teachers. In-memory MongoDB; no AI provider.
const A = 'csf-school';
const B = 'csf-other';
const PW = 'csf-password-1';
let mongo: MongoMemoryServer;
let app: ReturnType<typeof import('../src/app')['createApp']>;
let M: Record<string, mongoose.Model<any>>;
const tokens: Record<string, string> = {};
let teacherId = '';
let teacher2Id = '';
let otherSchoolTeacherId = '';

const as = (who: string) => ({
  get: (u: string) => request(app).get(u).set('Authorization', `Bearer ${tokens[who]}`),
  post: (u: string, b: object = {}) => request(app).post(u).send(b).set('Authorization', `Bearer ${tokens[who]}`),
  put: (u: string, b: object = {}) => request(app).put(u).send(b).set('Authorization', `Bearer ${tokens[who]}`),
  patch: (u: string, b: object = {}) => request(app).patch(u).send(b).set('Authorization', `Bearer ${tokens[who]}`),
  del: (u: string) => request(app).delete(u).set('Authorization', `Bearer ${tokens[who]}`),
});

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  Object.assign(process.env, {
    NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h',
    JWT_ISSUER: 'enara-backend', JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
    CORS_ALLOWED_ORIGINS: 'http://localhost:5173', AWS_S3_BUCKET: '', TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false', ANTHROPIC_API_KEY: '',
  });
  (await import('../src/config/env')).resetConfigForTests();
  await mongoose.connect(mongo.getUri());
  M = {};
  for (const name of ['User', 'Institution', 'Curriculum', 'CourseInstance', 'Student', 'Batch']) M[name] = (await import(`../src/models/${name}`))[name];
  Object.assign(M, await import('../src/models/CurriculumChunk'));
  await M.Institution.create({ id: A, name: 'Simple Flow School' });
  await M.Institution.create({ id: B, name: 'Other School' });
  await M.Batch.create({ id: 'csf-b1', name: 'Grade 7 A', institutionId: A, academicYear: '2026', studentCount: 1 });
  await M.Batch.create({ id: 'csf-b2', name: 'Grade 7 B', institutionId: A, academicYear: '2026', studentCount: 0 });
  await M.Student.create({ id: 'csf-stu', name: 'Sara Student', email: 'sara@csf.test', grade: '7', institutionId: A, batchId: 'csf-b1' });
  const hash = bcrypt.hashSync(PW, 4);
  const t = await M.User.create({ email: 'teacher@csf.test', password: hash, role: 'teacher', name: 'Teacher', status: 'active', institutionId: A });
  const t2 = await M.User.create({ email: 'teacher2@csf.test', password: hash, role: 'teacher', name: 'Teacher Two', status: 'active', institutionId: A });
  const tb = await M.User.create({ email: 'teacher@other.test', password: hash, role: 'teacher', name: 'Other Teacher', status: 'active', institutionId: B });
  teacherId = String(t._id);
  teacher2Id = String(t2._id);
  otherSchoolTeacherId = String(tb._id);
  await M.User.create({ email: 'admin@csf.test', password: hash, role: 'admin', name: 'Admin', status: 'active', institutionId: A });
  await M.User.create({ email: 'sara@csf.test', password: hash, role: 'student', name: 'Sara', status: 'active', institutionId: A, studentId: 'csf-stu' });
  const cls = (id: string, batchId: string, instructorIds: string[]) =>
    M.CourseInstance.create({ id, courseId: `${id}-course`, courseName: `Science ${id}`, institutionId: A, academicYear: '2026', batchId, studentIds: [], instructorIds, visibility: 'student' });
  await cls('csf-c1', 'csf-b1', [teacherId]);
  await cls('csf-c2', 'csf-b2', [teacherId]);
  await cls('csf-c3', 'csf-b2', [teacher2Id]);
  app = (await import('../src/app')).createApp();
  for (const [who, email] of [['teacher', 'teacher@csf.test'], ['teacher2', 'teacher2@csf.test'], ['admin', 'admin@csf.test'], ['student', 'sara@csf.test']]) {
    const r = await request(app).post('/api/auth/login').send({ email, password: PW });
    tokens[who] = r.body.token;
  }
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

const make = async (who: string, name: string) => {
  const r = await as(who).post('/api/curriculums', { name, summary: `${name} summary`, chapters: [{ title: 'Lesson 1', description: 'Cells' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return (r.body.curriculum ?? r.body).id as string;
};
const cur = (id: string) => M.Curriculum.findOne({ id }).lean() as Promise<any>;
const cls = (id: string) => M.CourseInstance.findOne({ id }).lean() as Promise<any>;

describe('publish to these classes', () => {
  it('lists only the teacher\'s own classes, and the admin sees every class', async () => {
    const id = await make('teacher', 'Cells');
    const mine = await as('teacher').get(`/api/curriculums/${id}/classes`);
    expect(mine.status).toBe(200);
    expect(mine.body.classes.map((c: any) => c.id).sort()).toEqual(['csf-c1', 'csf-c2']);
    expect(mine.body.classes[0]).toMatchObject({ batchName: 'Grade 7 A', linked: false });
    const all = await as('admin').get(`/api/curriculums/${id}/classes`);
    expect(all.body.classes.map((c: any) => c.id).sort()).toEqual(['csf-c1', 'csf-c2', 'csf-c3']);
  });

  it('a teacher publishes a draft to two classes in one step, and the student gets it', async () => {
    const id = await make('teacher', 'Plants');
    const r = await as('teacher').put(`/api/curriculums/${id}/classes`, { classIds: ['csf-c1', 'csf-c2'] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.curriculum.status).toBe('deployed');
    expect(r.body.classes.filter((c: any) => c.linked).map((c: any) => c.id).sort()).toEqual(['csf-c1', 'csf-c2']);
    expect((await cur(id)).assignedBatches).toEqual(['Grade 7 A', 'Grade 7 B']);
    expect((await cls('csf-c1')).curriculumId).toBe(id);
    expect((await M.Batch.findOne({ id: 'csf-b1' }).lean() as any).curriculumId).toBe(id);
    const courses = await as('student').get('/api/me/courses');
    expect(JSON.stringify(courses.body)).toContain(id);
  });

  it('sending the same list twice changes nothing; a shorter list takes it off the class left out', async () => {
    const id = await make('teacher', 'Animals');
    await as('teacher').put(`/api/curriculums/${id}/classes`, { classIds: ['csf-c1', 'csf-c2'] });
    const again = await as('teacher').put(`/api/curriculums/${id}/classes`, { classIds: ['csf-c1', 'csf-c2', 'csf-c1'] });
    expect(again.status).toBe(200);
    expect((await cur(id)).assignedBatches).toEqual(['Grade 7 A', 'Grade 7 B']);
    const fewer = await as('teacher').put(`/api/curriculums/${id}/classes`, { classIds: ['csf-c1'] });
    expect(fewer.status).toBe(200);
    expect((await cls('csf-c2')).curriculumId).toBeUndefined();
    expect((await cur(id)).assignedBatches).toEqual(['Grade 7 A']);
  });

  it('a teacher cannot publish to another teacher\'s class', async () => {
    const id = await make('teacher', 'Rocks');
    const r = await as('teacher').put(`/api/curriculums/${id}/classes`, { classIds: ['csf-c3'] });
    expect(r.status).toBe(404);
    expect(r.body.error.code).toBe('CLASS_NOT_FOUND');
    expect((await cls('csf-c3')).curriculumId).toBeUndefined();
    expect((await cur(id)).status).toBe('draft');
  });

  it('the admin publishes a teacher\'s curriculum to any class of the school', async () => {
    const id = await make('teacher', 'Weather');
    const r = await as('admin').put(`/api/curriculums/${id}/classes`, { classIds: ['csf-c3'] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await cls('csf-c3')).curriculumId).toBe(id);
  });

  it('the old curriculum lets go of a group when its last class moves to a new one', async () => {
    const first = await make('teacher', 'First');
    const second = await make('teacher', 'Second');
    await as('teacher').put(`/api/curriculums/${first}/classes`, { classIds: ['csf-c1'] });
    await as('teacher').put(`/api/curriculums/${second}/classes`, { classIds: ['csf-c1'] });
    expect((await cur(first)).assignedBatches).toEqual([]);
    expect((await cur(second)).assignedBatches).toEqual(['Grade 7 A']);
  });
});

describe('drafts never reach a class', () => {
  it('linking a draft from the class screen is refused', async () => {
    const id = await make('admin', 'Draft only');
    const r = await as('admin').patch('/api/course-instances/csf-c2', { curriculumId: id });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('CURRICULUM_NOT_PUBLISHED');
    const c = await as('admin').post('/api/course-instances', { courseId: 'csf-new', courseName: 'New class', academicYear: '2026', batchId: 'csf-b2', curriculumId: id });
    expect(c.status).toBe(400);
  });

  it('a published one links from the class screen and the group list follows', async () => {
    const id = await make('admin', 'Published from class');
    await as('admin').put(`/api/curriculums/${id}/classes`, { classIds: ['csf-c3'] });
    const r = await as('admin').patch('/api/course-instances/csf-c2', { curriculumId: id });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await cur(id)).assignedBatches).toEqual(['Grade 7 B']);
  });
});

describe('deleting a curriculum', () => {
  it('takes it off its classes and removes its passages and file jobs', async () => {
    const id = await make('teacher', 'To delete');
    await as('teacher').put(`/api/curriculums/${id}/classes`, { classIds: ['csf-c1'] });
    await M.CurriculumChunk.create({ id: 'csf-chunk', institutionId: A, curriculumId: id, lessonId: 'l1', fileUrl: '/uploads/x.pdf', fileName: 'x.pdf', chunkIndex: 0, text: 'cells', contentHash: 'h', extractionVersion: 'v1' });
    expect(await M.CurriculumChunk.countDocuments({ curriculumId: id })).toBe(1);
    await M.CurriculumFileJob.create({ id: 'csf-job', institutionId: A, curriculumId: id, lessonId: 'l1', fileUrl: '/uploads/x.pdf', status: 'done', attempts: 1 });
    const r = await as('teacher').del(`/api/curriculums/${id}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await cur(id)).toBeNull();
    expect((await cls('csf-c1')).curriculumId).toBeUndefined();
    expect(await M.CurriculumChunk.countDocuments({ curriculumId: id })).toBe(0);
    expect((await M.CurriculumFileJob.findOne({ id: 'csf-job' }).lean() as any).status).toBe('removed');
  });

  it('a teacher cannot delete one that another teacher\'s class uses, or one they did not write', async () => {
    const id = await make('teacher', 'Shared');
    await as('admin').put(`/api/curriculums/${id}/classes`, { classIds: ['csf-c3'] });
    const r = await as('teacher').del(`/api/curriculums/${id}`);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('CURRICULUM_IN_USE');
    expect((await as('teacher2').del(`/api/curriculums/${id}`)).status).toBe(404);
    expect((await as('admin').del(`/api/curriculums/${id}`)).status).toBe(200);
    expect((await cls('csf-c3')).curriculumId).toBeUndefined();
  });
});

describe('unassigning a group', () => {
  it('never clears a group that follows another curriculum', async () => {
    const mine = await make('admin', 'Mine');
    const other = await make('admin', 'Other');
    await as('admin').put(`/api/curriculums/${other}/classes`, { classIds: ['csf-c3'] });
    const batch = await M.Batch.findOne({ id: 'csf-b2' }).lean() as any;
    expect(batch.curriculumId).toBe(other);
    const r = await as('admin').del(`/api/curriculums/${mine}/batches/csf-b2`);
    expect(r.status).toBe(200);
    expect((await M.Batch.findOne({ id: 'csf-b2' }).lean() as any).curriculumId).toBe(other);
  });
});

describe('class teachers picked by the admin', () => {
  it('adds a school teacher to a class, who can then publish to it', async () => {
    const r = await as('admin').patch('/api/course-instances/csf-c3', { instructorIds: [teacher2Id, teacherId] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const id = await make('teacher', 'Now mine too');
    const list = await as('teacher').get(`/api/curriculums/${id}/classes`);
    expect(list.body.classes.map((c: any) => c.id)).toContain('csf-c3');
  });

  it('refuses a teacher from another school or a made-up id', async () => {
    expect((await as('admin').patch('/api/course-instances/csf-c1', { instructorIds: [teacherId, otherSchoolTeacherId] })).status).toBe(400);
    expect((await as('admin').patch('/api/course-instances/csf-c1', { instructorIds: [teacherId, 'not-a-user'] })).status).toBe(400);
    expect((await cls('csf-c1')).instructorIds).toEqual([teacherId]);
  });
});

describe('file status for the Curriculum page', () => {
  it('says for each lesson file whether the tutor can read it', async () => {
    const id = await make('teacher', 'Files');
    const ch = (await cur(id)).chapters[0].id;
    await M.Curriculum.updateOne({ id }, { $set: { 'chapters.0.uploads': ['/uploads/csf-a.pdf', '/uploads/csf-b.pdf?sig=x', '/uploads/csf-c.pptx'] } });
    await M.CurriculumFileJob.create({ id: 'csf-j1', institutionId: A, curriculumId: id, lessonId: ch, fileUrl: '/uploads/csf-a.pdf', status: 'done', attempts: 1, chunkCount: 12 });
    await M.CurriculumFileJob.create({ id: 'csf-j2', institutionId: A, curriculumId: id, lessonId: ch, fileUrl: '/uploads/csf-b.pdf', status: 'no_text', attempts: 1, detail: 'No text found' });
    const r = await as('teacher').get(`/api/curriculums/${id}/files`);
    expect(r.status).toBe(200);
    expect(r.body.files).toEqual([
      { lessonId: ch, upload: '/uploads/csf-a.pdf', state: 'ready', detail: null, passages: 12 },
      { lessonId: ch, upload: '/uploads/csf-b.pdf?sig=x', state: 'no_text', detail: 'No text found', passages: null },
      { lessonId: ch, upload: '/uploads/csf-c.pptx', state: 'not_read', detail: null, passages: null },
    ]);
    expect((await as('teacher2').get(`/api/curriculums/${id}/files`)).status).toBe(404);
  });
});
