// Live call setup (owner, 9 Dec 2026: about 4 s passed before each live reply started). A language course's context read the database
// one step at a time, after the teaching plan. startLanguageReads starts the same reads together (the course first); the context
// built from them is the same as before.
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Every database round trip takes RTT ms here (as from the server to its database), and the reads are counted by collection.
const RTT = 40;
const seen: string[] = [];
const ops = ['find', 'findOne', 'countDocuments', 'distinct'];
mongoose.plugin((schema: mongoose.Schema) => {
  schema.pre(ops as never, function (this: { model?: { modelName?: string } }, next: () => void) { seen.push(this.model?.modelName ?? '?'); setTimeout(next, RTT); });
  schema.pre('aggregate', function (next: () => void) { seen.push('aggregate'); setTimeout(next, RTT); });
});

let mongo: MongoMemoryServer;
let L: typeof import('../src/services/languageTeachingContext');
const LESSON = { title: 'My daily routine', spec: { objectives: ['Describe routines with the present simple'], successCriteria: ['Adds -s/-es with he/she/it'], grammar: ['present simple he/she/it -s'], items: [{ id: 'i1', prompt: 'Correct the verb: "She go to bed at ten."', acceptedAnswers: ['goes'], targetForms: ['goes'], criteria: [1] }] } };
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  Object.assign(process.env, { NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h', JWT_ISSUER: 'enara-backend', JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum', CORS_ALLOWED_ORIGINS: 'http://localhost:5173', AWS_S3_BUCKET: '', TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false' });
  (await import('../src/config/env')).resetConfigForTests();
  await mongoose.connect(mongo.getUri());
  process.env.ENARA_ENGINE_V2 = 'sessionMemory,reviewOpen,fadeKnown,exampleGuard,ruleBank,planner2';
  const { Curriculum } = await import('../src/models/Curriculum');
  const { Institution } = await import('../src/models/Institution');
  await Institution.create({ id: 'rp-school', name: 'RP', features: {}, learningSettings: { adultLearners: false } });
  await Curriculum.create({ id: 'rp-en', name: 'English A2', institutionId: 'rp-school', courseName: 'English A2', type: 'Language', level: 'A2', languages: ['English'], summary: 'x', lastUpdated: '2026-11-13', status: 'deployed', chapters: [{ id: 'rp-lsn', title: LESSON.title, description: 'Routines', languageSpec: LESSON.spec }] });
  await Curriculum.create({ id: 'rp-sci', name: 'Science', institutionId: 'rp-school', courseName: 'Science', type: 'Science', level: 'G7', languages: ['English'], summary: 'x', lastUpdated: '2026-11-13', status: 'deployed', chapters: [{ id: 'rp-s1', title: 'Water' }] });
  L = await import('../src/services/languageTeachingContext');
}, 120_000);
afterAll(async () => { delete process.env.ENARA_ENGINE_V2; await mongoose.disconnect(); await mongo.stop(); });

const params = { institutionId: 'rp-school', curriculumId: 'rp-en', lessonId: 'rp-lsn', studentId: 'rp-stu', sessionId: 'av-rp', courseId: 'rp-crs', message: 'She goes to bed at ten.', history: [{ role: 'assistant' as const, content: 'Correct the verb: "She go to bed at ten."' }] };

describe('startLanguageReads', () => {
  it('the context built from reads started early is the same as the one built the old way', async () => {
    const before = await L.buildLanguageTeachingContext(params);
    const reads = L.startLanguageReads({ ...params, opening: false });
    const after = await L.buildLanguageTeachingContext({ ...params, reads });
    expect(before).not.toBeNull();
    expect(after!.prompt).toBe(before!.prompt);
    expect(JSON.stringify({ ...after, prompt: '' })).toBe(JSON.stringify({ ...before, prompt: '' }));
  });

  it('the reads run side by side (not one after another); started early, beside the plan, little is left after it', async () => {
    const t0 = Date.now();
    await L.buildLanguageTeachingContext(params);
    const oldWay = Date.now() - t0;
    const reads = L.startLanguageReads({ ...params, opening: false });
    await new Promise((r) => setTimeout(r, 8 * RTT)); // the teaching plan, meanwhile
    const t1 = Date.now();
    await L.buildLanguageTeachingContext({ ...params, reads });
    const newWay = Date.now() - t1;
    // Before: course, school, age band, answered items, ESL5 record, profile lines and objective items one after another (7+ trips).
    expect(oldWay).toBeLessThan(5 * RTT); // started inside, together: course, then the rest side by side
    expect(newWay).toBeLessThan(3 * RTT); // started early, beside the plan: only what needs this turn's plan is left
  });

  it('a course that is not a language course reads nothing more than the course', async () => {
    seen.length = 0;
    const reads = L.startLanguageReads({ institutionId: 'rp-school', curriculumId: 'rp-sci', lessonId: 'rp-s1', studentId: 'rp-stu', opening: true });
    expect(await L.buildLanguageTeachingContext({ ...params, curriculumId: 'rp-sci', lessonId: 'rp-s1', reads })).toBeNull();
    await Promise.all([reads.ageBand, reads.prior, reads.esl5, reads.profile]);
    expect(seen).toEqual(['Curriculum']);
  });

  it('a failed read fails the context as before (null), never an unhandled rejection', async () => {
    const boom = Promise.resolve({ ok: false as const, e: new Error('db down') });
    const reads = { ...L.startLanguageReads({ ...params, opening: false }), profile: boom };
    expect(await L.buildLanguageTeachingContext({ ...params, reads: reads as never })).toBeNull();
  });
});
