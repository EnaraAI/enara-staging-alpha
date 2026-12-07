// avatarSources: the live call's turn gets the course passages the text chat gets (services/liveSources.ts). Before it, a school with
// the documents gate on and no scanner (its lesson files 'deferred') gave the live teacher lesson titles only. The model is a stand-in
// that records what it is given; the passages are real rows in an in-memory database (school, curriculum, gate, lesson).
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { liveCallSources, liveSourcesPrompt, LIVE_SOURCES_LINE } from '../src/services/liveSources';
import type { RetrievedSource } from '../src/services/curriculumRetrieval';

const mocks = vi.hoisted(() => ({ stream: vi.fn(), params: [] as Record<string, unknown>[] }));
vi.mock('../src/services/elevenlabsVoice', () => ({
  isElevenLabsVoiceConfigured: () => true,
  isElevenLabsVoiceUsable: async () => true,
  isVoiceRefusal: () => false,
  elevenLabsSttModel: () => 'scribe_v2_realtime',
  createTranscriptionToken: async () => 'scribe-token',
  synthesizeSpeech: async () => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(800).fill(1)); c.close(); } }),
}));
vi.mock('../src/services/directTutorModel', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/services/directTutorModel')>();
  return { ...real, isDirectTutorModelConfigured: () => true, streamDirectTutorModel: mocks.stream };
});

const src = (n: number, text: string, lessonId = 'L1'): RetrievedSource => ({ n, chunkId: `c${n}`, text, fileName: 'unit1.txt', fileUrl: '/uploads/u1.txt', lessonId, score: 1 });
async function withSwitch<T>(value: string, fn: () => Promise<T>): Promise<T> {
  const prev = process.env.ENARA_ENGINE_V2;
  process.env.ENARA_ENGINE_V2 = value;
  try { return await fn(); } finally { if (prev === undefined) delete process.env.ENARA_ENGINE_V2; else process.env.ENARA_ENGINE_V2 = prev; }
}

describe('liveCallSources (the switch, the search, the lesson fallback)', () => {
  const scope = { institutionId: 'inst', curriculumId: 'CUR', lessonId: 'L1' };
  const allowed = async () => true;
  it('switch off, no course, or retrieval off for the school: no passages and no search', async () => {
    const search = vi.fn(async () => [src(1, 'x')]);
    expect(await withSwitch('', () => liveCallSources({ ...scope, query: 'family words' }, { search, allowed }))).toEqual([]);
    expect(await withSwitch('avatarSources', () => liveCallSources({ ...scope, curriculumId: undefined, query: 'family words' }, { search, allowed }))).toEqual([]);
    expect(await withSwitch('avatarSources', () => liveCallSources({ ...scope, query: 'family words' }, { search, allowed: async () => false }))).toEqual([]);
    expect(search).not.toHaveBeenCalled();
  });
  it('the learner\'s words find passages: those, at most three, scoped to the school, course and lesson', async () => {
    const search = vi.fn(async () => [src(1, 'a'), src(2, 'b'), src(3, 'c')]);
    const lesson = vi.fn(async () => []);
    const out = await withSwitch('avatarSources', () => liveCallSources({ ...scope, query: 'my family members' }, { search, lesson, allowed }));
    expect(out.map((s) => s.text)).toEqual(['a', 'b', 'c']);
    expect(search).toHaveBeenCalledWith({ institutionId: 'inst', curriculumId: 'CUR', query: 'my family members', lessonId: 'L1', k: 3 });
    expect(lesson).not.toHaveBeenCalled();
  });
  it('nothing matches (or the opening, with no words): the current lesson\'s first passages', async () => {
    const search = vi.fn(async () => []);
    const lesson = vi.fn(async () => [src(1, 'first page of the lesson')]);
    expect((await withSwitch('avatarSources', () => liveCallSources({ ...scope, query: 'hello' }, { search, lesson, allowed }))).map((s) => s.text)).toEqual(['first page of the lesson']);
    expect((await withSwitch('avatarSources', () => liveCallSources({ ...scope, query: '' }, { search, lesson, allowed }))).length).toBe(1);
    expect(search).toHaveBeenCalledTimes(1); // no search for an empty turn
    expect(lesson).toHaveBeenCalledWith({ institutionId: 'inst', curriculumId: 'CUR', lessonId: 'L1', max: 3 });
  });
  it('an error never fails the turn', async () => {
    const search = vi.fn(async () => { throw new Error('db down'); });
    expect(await withSwitch('avatarSources', () => liveCallSources({ ...scope, query: 'family' }, { search, allowed }))).toEqual([]);
  });
  it('the prompt: quoted passages plus the spoken-lesson line; none without passages', () => {
    const p = liveSourcesPrompt([src(1, 'My family: father, mother, brother.')])!;
    expect(p).toContain('<source n="1" file="unit1.txt">My family: father, mother, brother.</source>');
    expect(p).toContain(LIVE_SOURCES_LINE);
    expect(liveSourcesPrompt([])).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The live turn end to end: a school with the documents gate on, one 'deferred' (attested, not scanned) lesson file and its passages.
let mongo: MongoMemoryServer;
let app: ReturnType<typeof import('../src/app').createApp>;
let signAccessToken: typeof import('../src/auth/jwt').signAccessToken;
const INST = 'SA-SRC-TEST';
const PAGE = 'Unit 1 My Family. This is my father. He is a doctor. This is my mother. She is a teacher. I have one brother and two sisters.';

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  Object.assign(process.env, {
    NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h', JWT_ISSUER: 'enara-backend',
    JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum', CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
    ENARA_ORCHESTRATOR_URL: 'http://127.0.0.1:9999', ENARA_API_KEY: 'test-orchestrator-key', AI_ENGINE_URL: 'http://127.0.0.1:9998', AWS_S3_BUCKET: 'test-bucket',
    TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false',
  });
  (await import('../src/config/env')).resetConfigForTests();
  ({ signAccessToken } = await import('../src/auth/jwt'));
  await mongoose.connect(mongo.getUri());
  app = (await import('../src/app')).createApp();
  const { Institution } = await import('../src/models/Institution');
  const { Student } = await import('../src/models/Student');
  const { CourseInstance } = await import('../src/models/CourseInstance');
  const { Curriculum } = await import('../src/models/Curriculum');
  const { CurriculumChunk, CurriculumFileJob } = await import('../src/models/CurriculumChunk');
  const { searchTerms, TERMS_VERSION } = await import('../src/services/textSearch');
  await Institution.create({ id: INST, name: 'Source test school', status: 'active', features: { learning_intelligence_enabled: true, documents_workspace_enabled: true } });
  await Student.create({ id: 'stu-src', name: 'Learner', email: 'src@x.test', grade: 'Grade 7', institutionId: INST, batchId: 'GRP-SRC' });
  await Curriculum.create({ id: 'CUR-SRC', name: 'English', institutionId: INST, courseName: 'English', type: 'National', level: 'Grade 7', languages: ['English'], summary: 'English grade 7',
    description: 'English', lastUpdated: '2026-12-07', subjectsCount: 1, status: 'deployed', chapters: [{ id: 'L1', title: 'Unit 1: My Family', description: 'Family words', uploads: ['/uploads/sa-src-test--u1.txt'] }] });
  await CourseInstance.create({ id: 'CLS-SRC', courseId: 'ENG-SRC', courseName: 'English – Grade 7', institutionId: INST, visibility: 'student', academicYear: '1448', batchId: 'GRP-SRC', curriculumId: 'CUR-SRC', studentIds: ['stu-src'] });
  await CurriculumFileJob.create({ id: 'job-u1', institutionId: INST, curriculumId: 'CUR-SRC', lessonId: 'L1', fileUrl: '/uploads/sa-src-test--u1.txt', status: 'done', scanStatus: 'deferred',
    rightsAttestation: { attestedBy: 't', attestedAt: new Date(), statementVersion: 'rights-v1' } });
  const terms = searchTerms(PAGE);
  await CurriculumChunk.create({ id: 'chunk-u1-0', institutionId: INST, curriculumId: 'CUR-SRC', lessonId: 'L1', fileUrl: '/uploads/sa-src-test--u1.txt', fileName: 'u1.txt', uploadId: 'job-u1',
    page: 1, chunkIndex: 0, text: PAGE, terms: [...new Set(terms)], termCount: terms.length, termsVersion: TERMS_VERSION, contentHash: 'h', extractionVersion: 'test' });
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.params = [];
  mocks.stream.mockImplementation(async function* (p: Record<string, unknown>) { mocks.params.push(p); yield 'Let us look at your family.'; });
});

let userId: string | undefined;
async function auth() {
  if (!userId) {
    const { User } = await import('../src/models/User');
    userId = (await User.create({ email: 'stu-src@enara.ai', password: 'x', role: 'student', name: 'L', institutionId: INST, studentId: 'stu-src' }))._id.toString();
  }
  return `Bearer ${signAccessToken({ id: userId, email: 'stu-src@enara.ai', role: 'student', institutionId: INST, studentId: 'stu-src' })}`;
}
async function turn(said: string) {
  const start = await request(app).post('/api/avatar/session').set('Authorization', await auth())
    .send({ subject: 'English', course_id: 'ENG-SRC', lesson_id: 'L1', lesson_title: 'Unit 1: My Family', preferred_language: 'english' });
  expect(start.status, JSON.stringify(start.body)).toBe(200);
  const res = await request(app).post('/api/avatar/query-stream').set('Authorization', await auth())
    .send({ session_id: start.body.session_id, language: 'english', speak: false, messages: [{ role: 'user', content: said }] });
  expect(res.status).toBe(200);
  return mocks.params.at(-1) ?? {};
}

describe('the live turn with avatarSources', () => {
  it('on: the model gets the lesson\'s own passage (deferred file: text passages only, never the raw file)', async () => {
    const p = await withSwitch('avatarSources', () => turn('Who is the doctor in my family? My father or my mother?'));
    expect(p.sourcesPrompt).toEqual(expect.stringContaining('This is my father. He is a doctor.'));
    expect(p.sourcesPrompt).toEqual(expect.stringContaining(LIVE_SOURCES_LINE));
    expect((p.curriculum as { materials?: string[] } | undefined)?.materials ?? []).toEqual([]); // the raw file is not offered (not scanned clean)
  });
  it('on, words that match nothing: the current lesson\'s first passage', async () => {
    const p = await withSwitch('avatarSources', () => turn('hello teacher'));
    expect(p.sourcesPrompt).toEqual(expect.stringContaining('Unit 1 My Family.'));
  });
  it('off: today\'s call (no passages)', async () => {
    const p = await withSwitch('', () => turn('Who is the doctor in my family? My father or my mother?'));
    expect(p.sourcesPrompt).toBeUndefined();
  });
});
