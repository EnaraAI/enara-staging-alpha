import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Curriculum issue 15: a save names the revision it started from, so one person
// can't overwrite another's work, and a removed file can't come back from an
// old copy of the form. In-memory MongoDB; no AI provider.
const A = 'rev-school';
const PW = 'rev-password-1';
let mongo: MongoMemoryServer;
let app: ReturnType<typeof import('../src/app')['createApp']>;
let Curriculum: mongoose.Model<any>;
let token = '';

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  Object.assign(process.env, {
    NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h',
    JWT_ISSUER: 'enara-backend', JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
    CORS_ALLOWED_ORIGINS: 'http://localhost:5173', AWS_S3_BUCKET: '', TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false', ANTHROPIC_API_KEY: '',
  });
  (await import('../src/config/env')).resetConfigForTests();
  await mongoose.connect(mongo.getUri());
  ({ Curriculum } = await import('../src/models/Curriculum'));
  const { Institution } = await import('../src/models/Institution');
  const { User } = await import('../src/models/User');
  await Institution.create({ id: A, name: 'Revision School' });
  await User.create({ email: 'admin@rev.test', password: bcrypt.hashSync(PW, 4), role: 'admin', name: 'Admin', status: 'active', institutionId: A });
  app = (await import('../src/app')).createApp();
  token = (await request(app).post('/api/auth/login').send({ email: 'admin@rev.test', password: PW })).body.token;
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

const patch = (id: string, body: object) => request(app).patch(`/api/curriculums/${id}`).send(body).set('Authorization', `Bearer ${token}`);

async function seed(uploads: string[] = []) {
  const id = `rev-${Math.random().toString(36).slice(2, 8)}`;
  await Curriculum.create({
    id, institutionId: A, name: 'Cells', summary: 's', lastUpdated: 'today',
    chapters: [{ id: 'ch1', title: 'Lesson 1', uploads }, { id: 'ch2', title: 'Lesson 2', uploads: [] }],
  });
  return id;
}

describe('curriculum revision', () => {
  it('starts at 0 and goes up by one on each saved edit', async () => {
    const id = await seed();
    const first = await patch(id, { revision: 0, name: 'Cells 2' });
    expect(first.status).toBe(200);
    expect(first.body.revision).toBe(1);
    const second = await patch(id, { revision: 1, description: 'Now with more' });
    expect(second.body).toMatchObject({ revision: 2, name: 'Cells 2', description: 'Now with more' });
  });

  it('refuses a save that started from an old revision, and keeps the other person\'s work', async () => {
    const id = await seed();
    expect((await patch(id, { revision: 0, name: 'Saved by Mona' })).status).toBe(200);
    const late = await patch(id, { revision: 0, name: 'Saved by Omar' });
    expect(late.status).toBe(409);
    expect(JSON.stringify(late.body)).toContain('CURRICULUM_CHANGED');
    expect((await Curriculum.findOne({ id }).lean() as any).name).toBe('Saved by Mona');
  });

  it('changes only the fields sent', async () => {
    const id = await seed();
    await patch(id, { revision: 0, summary: 'New summary' });
    const doc = await Curriculum.findOne({ id }).lean() as any;
    expect(doc).toMatchObject({ name: 'Cells', summary: 'New summary' });
    expect(doc.chapters.map((c: any) => c.title)).toEqual(['Lesson 1', 'Lesson 2']);
  });

  it('never brings back a removed file, even from a save without a revision', async () => {
    const id = await seed([`/uploads/${A}~a-notes.pdf`, `/uploads/${A}~b-old.pdf`]);
    await patch(id, { revision: 0, chapters: [{ id: 'ch1', title: 'Lesson 1', uploads: [`/uploads/${A}~a-notes.pdf`] }, { id: 'ch2', title: 'Lesson 2', uploads: [] }] });
    const stale = await patch(id, { chapters: [{ id: 'ch1', title: 'Lesson 1', uploads: [`/uploads/${A}~a-notes.pdf`, `/uploads/${A}~b-old.pdf`] }, { id: 'ch2', title: 'Lesson 2', uploads: [] }] });
    expect(stale.status).toBe(200);
    expect(stale.body.chapters[0].uploads).toEqual([`/uploads/${A}~a-notes.pdf`]);
  });

  it('lets a file move to another lesson', async () => {
    const f = `/uploads/${A}~a-notes.pdf`;
    const id = await seed([f]);
    const r = await patch(id, { revision: 0, chapters: [{ id: 'ch1', title: 'Lesson 1', uploads: [] }, { id: 'ch2', title: 'Lesson 2', uploads: [f] }] });
    expect(r.body.chapters[1].uploads).toEqual([f]);
  });

  it('does not move the revision when only class links change', async () => {
    const id = await seed();
    const doc = await Curriculum.findOne({ id });
    doc.assignedBatches = ['Grade 7 A'];
    await doc.save();
    expect((await Curriculum.findOne({ id }).lean() as any).revision).toBe(0);
  });

  it('saves a curriculum stored before revisions existed', async () => {
    const id = await seed();
    await Curriculum.collection.updateOne({ id }, { $unset: { revision: '' } });
    const r = await patch(id, { revision: 0, name: 'Old one, edited' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.revision).toBe(1);
  });

  it('refuses a revision that is not a whole number', async () => {
    const id = await seed();
    expect((await patch(id, { revision: 'x', name: 'n' })).status).toBe(400);
  });
});
