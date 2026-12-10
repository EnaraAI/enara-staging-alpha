import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Course material uploads straight to storage (curriculum issue 18): files over
// the hosting platform's 4.5 MB request limit work. Storage and the engine are
// in-memory stand-ins; no AI provider is involved.
const mocks = vi.hoisted(() => ({
  remote: true,
  objects: new Map<string, Buffer>(),
  deleted: [] as string[],
  uploadToS3: vi.fn(),
  submitFileToEngine: vi.fn(),
}));

vi.mock('../src/services/uploadStorage', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  isRemoteUploadStorage: () => mocks.remote,
  createDirectUploadUrl: async (name: string, type: string) => `https://storage.test/uploads/${name}?type=${encodeURIComponent(type)}&sig=x`,
  readUpload: async (name: string) => (mocks.objects.has(name) ? { body: mocks.objects.get(name)! } : null),
  deleteUpload: async (name: string) => { mocks.deleted.push(name); mocks.objects.delete(name); },
}));
vi.mock('../src/services/s3Service', () => ({ uploadToS3: mocks.uploadToS3 }));
vi.mock('../src/services/ingestionService', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  submitFileToEngine: mocks.submitFileToEngine,
}));

type TestApp = ReturnType<typeof import('../src/app').createApp>;
let mongo: MongoMemoryServer;
let app: TestApp;
let User: typeof import('../src/models/User').User;
let CourseInstance: typeof import('../src/models/CourseInstance').CourseInstance;
let signAccessToken: typeof import('../src/auth/jwt').signAccessToken;

const BIG_PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(6 * 1024 * 1024, 120)]);

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  Object.assign(process.env, {
    NODE_ENV: 'test',
    MONGODB_URI: mongo.getUri(),
    JWT_SECRET: 'test-jwt-secret-32-characters-minimum',
    JWT_EXPIRES_IN: '1h',
    JWT_ISSUER: 'enara-backend',
    JWT_AUDIENCE: 'enara-platform',
    INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
    CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
    AWS_S3_BUCKET: 'test-bucket',
    TRUST_PROXY: 'false',
    SERVE_LOCAL_UPLOADS: 'false',
  });
  const env = await import('../src/config/env');
  env.resetConfigForTests();
  ({ User } = await import('../src/models/User'));
  ({ CourseInstance } = await import('../src/models/CourseInstance'));
  ({ signAccessToken } = await import('../src/auth/jwt'));
  await mongoose.connect(mongo.getUri());
  const { createApp } = await import('../src/app');
  app = createApp();
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.remote = true;
  mocks.objects.clear();
  mocks.deleted = [];
  mocks.uploadToS3.mockResolvedValue('courses/courseA/uploads/x-notes.pdf');
  mocks.submitFileToEngine.mockResolvedValue({ eventId: 'evt-1', ingestionId: 'ing-1' });
  await Promise.all([User.deleteMany({}), CourseInstance.deleteMany({})]);
  await CourseInstance.create({
    id: 'instA-course', courseId: 'courseA', courseName: 'Algebra', institutionId: 'instA',
    academicYear: '2026', batchId: 'batchA', studentIds: [], instructorIds: [],
  });
});

async function tokenFor(role: 'admin' | 'teacher' | 'student', institutionId: string) {
  const user = await User.create({
    email: `${role}-${institutionId}-${Math.random().toString(36).slice(2)}@example.com`,
    password: await bcrypt.hash('Password123!', 10),
    role, name: role, institutionId, status: 'active',
  });
  return `Bearer ${signAccessToken({ id: user._id.toString(), email: user.email, role: user.role, institutionId })}`;
}

describe('direct course uploads', () => {
  it('takes a PDF larger than 4.5 MB through storage and hands it to the engine', async () => {
    const admin = await tokenFor('admin', 'instA');
    const start = await request(app).post('/api/upload/course/courseA/file-uploads')
      .set('Authorization', admin).send({ fileName: 'Unit 1.pdf', size: BIG_PDF.length });
    expect(start.status).toBe(200);
    expect(start.body.contentType).toBe('application/pdf');
    expect(start.body.uploadUrl).toContain(start.body.storedName);

    mocks.objects.set(start.body.storedName, BIG_PDF);
    const done = await request(app).post('/api/upload/course/courseA/file-uploads/complete')
      .set('Authorization', admin).send({ storedName: start.body.storedName, fileName: 'Unit 1.pdf' });
    expect(done.status).toBe(202);
    expect(done.body).toMatchObject({ success: true, eventId: 'evt-1', ingestionId: 'ing-1' });
    expect(mocks.uploadToS3).toHaveBeenCalledWith(expect.any(Buffer), expect.stringMatching(/\.pdf$/), 'courseA', 'application/pdf');
    expect(mocks.submitFileToEngine).toHaveBeenCalledWith(expect.objectContaining({ schoolId: 'instA', courseId: 'courseA', modality: 'document', fileSize: BIG_PDF.length }));
    // The temporary copy is removed once the engine has the file.
    expect(mocks.deleted).toContain(start.body.storedName);
  });

  it('accepts audio, and refuses Word with a message that names what works', async () => {
    const admin = await tokenFor('admin', 'instA');
    const audio = await request(app).post('/api/upload/course/courseA/file-uploads')
      .set('Authorization', admin).send({ fileName: 'listening.mp3', size: 1000 });
    expect(audio.status).toBe(200);
    expect(audio.body.contentType).toBe('audio/mpeg');

    const word = await request(app).post('/api/upload/course/courseA/file-uploads')
      .set('Authorization', admin).send({ fileName: 'notes.docx', size: 1000 });
    expect(word.status).toBe(415);
    expect(JSON.stringify(word.body)).toMatch(/PDF or an audio file.*50 MB/);
  });

  it('a wrong type or size gets its plain reason even in a school with the documents gate on', async () => {
    const { Institution } = await import('../src/models/Institution');
    const flags = await import('../src/services/featureFlags');
    await Institution.updateOne({ id: 'instA' }, { $set: { name: 'A', features: { documents_workspace_enabled: true } } }, { upsert: true });
    flags.forgetFeatureFlags();
    try {
      const admin = await tokenFor('admin', 'instA');
      const word = await request(app).post('/api/upload/course/courseA/file-uploads')
        .set('Authorization', admin).send({ fileName: 'notes.docx', size: 1000 });
      expect(word.status).toBe(415);
      const huge = await request(app).post('/api/upload/course/courseA/file-uploads')
        .set('Authorization', admin).send({ fileName: 'big.pdf', size: 51 * 1024 * 1024 });
      expect(huge.status).toBe(413);
      // A file that is fine is then stopped by the gate, as before.
      const pdf = await request(app).post('/api/upload/course/courseA/file-uploads')
        .set('Authorization', admin).send({ fileName: 'unit.pdf', size: 1000 });
      expect(pdf.status).toBe(409);
      expect(pdf.body.error.code).toBe('DOCUMENT_SAFETY_GATE');
    } finally {
      await Institution.updateOne({ id: 'instA' }, { $unset: { features: 1 } });
      flags.forgetFeatureFlags();
    }
  });

  it('refuses files over 50 MB before anything is uploaded', async () => {
    const admin = await tokenFor('admin', 'instA');
    const res = await request(app).post('/api/upload/course/courseA/file-uploads')
      .set('Authorization', admin).send({ fileName: 'big.pdf', size: 51 * 1024 * 1024 });
    expect(res.status).toBe(413);
  });

  it('keeps students and other schools out', async () => {
    const student = await tokenFor('student', 'instA');
    const otherTeacher = await tokenFor('teacher', 'instB');
    const s = await request(app).post('/api/upload/course/courseA/file-uploads')
      .set('Authorization', student).send({ fileName: 'a.pdf', size: 10 });
    const o = await request(app).post('/api/upload/course/courseA/file-uploads')
      .set('Authorization', otherTeacher).send({ fileName: 'a.pdf', size: 10 });
    expect(s.status).toBe(403);
    expect(o.status).toBe(404);
  });

  it('removes a stored file that fails the content check', async () => {
    const admin = await tokenFor('admin', 'instA');
    const start = await request(app).post('/api/upload/course/courseA/file-uploads')
      .set('Authorization', admin).send({ fileName: 'fake.pdf', size: 20 });
    mocks.objects.set(start.body.storedName, Buffer.from('MZ not really a pdf'));
    const done = await request(app).post('/api/upload/course/courseA/file-uploads/complete')
      .set('Authorization', admin).send({ storedName: start.body.storedName, fileName: 'fake.pdf' });
    expect(done.status).toBeGreaterThanOrEqual(400);
    expect(mocks.submitFileToEngine).not.toHaveBeenCalled();
    expect(mocks.deleted).toContain(start.body.storedName);
  });

  it('answers 503 without remote storage, so the browser falls back to the normal upload', async () => {
    mocks.remote = false;
    const admin = await tokenFor('admin', 'instA');
    const res = await request(app).post('/api/upload/course/courseA/file-uploads')
      .set('Authorization', admin).send({ fileName: 'a.pdf', size: 10 });
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).toContain('UPLOAD_STORAGE_UNAVAILABLE');
  });
});
