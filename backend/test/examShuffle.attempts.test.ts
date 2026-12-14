import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Anti-cheating step 6 (services/examShuffle.ts, docs/lms/EXAM_SHUFFLE.md), end to end through the API: a class assignment
// with "A different order for each student" gives each attempt its own order of questions and choices, the same on every
// start (reload, resume), and grading is right in English and Arabic whatever the order. Off, or with the switch off,
// nothing changes. An attempt keeps the order it started with.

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
    LMS_EXAM_SHUFFLE_ENABLED: 'true',
  });
  (await import('../src/config/env')).resetConfigForTests();
  ({ signAccessToken } = await import('../src/auth/jwt'));
  M = {};
  for (const name of ['User', 'Institution', 'Curriculum', 'CourseInstance', 'Student', 'Assignment', 'AssessmentAttempt']) M[name] = (await import(`../src/models/${name}`))[name];
  const a = await import('../src/models/Assessment');
  M.Assessment = a.Assessment;
  M.AssessmentVersion = a.AssessmentVersion;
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
  process.env.LMS_EXAM_SHUFFLE_ENABLED = 'true';
  await M.Institution.create({ id: 'instA', name: 'A', features: { teaching_workflow_enabled: true } });
  await M.Curriculum.create({ id: 'cur', name: 'Science', courseName: 'Science', institutionId: 'instA', summary: 's', lastUpdated: '2026-01-01', status: 'deployed', assignedBatches: ['b'], chapters: [] });
  teacher = await bearer('teacher');
  await M.CourseInstance.create({ id: 'cls', courseId: 's', courseName: 'Science 8', institutionId: 'instA', academicYear: '2026', batchId: 'b', curriculumId: 'cur', studentIds: [], instructorIds: [teacher.id], visibility: 'student' });
  await M.Student.create(STUDENTS.map((id, i) => ({ id, name: `S${i}`, email: `${id}@x.com`, grade: '8', institutionId: 'instA', batchId: 'b' })));
  students = [];
  for (const id of STUDENTS) students.push(await bearer('student', id));
});

const mc = (id: string, text: string, options: string[], correctAnswer: string) => ({ id, type: 'multiple-choice', text, options, correctAnswer, explanation: '', points: 1 });
const QUESTIONS = [
  mc('q1', 'Water boils at sea level at…', ['50 °C', '100 °C', '150 °C', '200 °C'], '100 °C'),
  mc('q2', 'ما الحالة التي يكون عليها الثلج؟', ['سائلة', 'صلبة', 'غازية', 'بلازما'], 'صلبة'),
  mc('q3', 'Which is a mammal?', ['Shark', 'Whale', 'Trout', 'All of the above'], 'Whale'),
  mc('q4', 'أيّ مما يلي من الثدييات؟', ['القرش', 'الحوت', 'السلمون', 'كل ما سبق'], 'الحوت'),
  { id: 'q5', type: 'true-false', text: 'The Sun is a star.', options: ['True', 'False'], correctAnswer: 'True', explanation: '', points: 1 },
  mc('q6', 'Plants make food by…', ['photosynthesis', 'respiration', 'digestion'], 'photosynthesis'),
  { id: 'q7', type: 'short-answer', text: 'اكتب اسم أكبر كوكب.', correctAnswer: 'المشتري', explanation: '', points: 1 },
];
const KEY: Record<string, string> = Object.fromEntries(QUESTIONS.map((q) => [q.id, q.correctAnswer]));
const WRONG: Record<string, string> = { q1: '50 °C', q2: 'سائلة', q3: 'All of the above', q4: 'كل ما سبق', q5: 'False', q6: 'digestion', q7: 'زحل' };

async function assign(extra: Record<string, unknown> = {}) {
  const created = await teacher.post('/api/assessments', { title: 'Unit test', subject: 'Science', curriculumId: 'cur', lifecycle: 'published', questions: QUESTIONS });
  expect(created.status).toBe(201);
  const r = await teacher.post('/api/assignments', { assessmentId: created.body.id, classId: 'cls', dueAt: new Date(Date.now() + 86_400_000).toISOString(), ...extra });
  return r;
}
const shape = (qs: { id: string; options?: string[] }[]) => qs.map((q) => `${q.id}:${(q.options ?? []).join('|')}`).join(' ');
const start = (s: (typeof students)[number], id: string) => s.post(`/api/me/assignments/${id}/attempts`);
/** What a student picks: the choice whose text is the key (as the page sends it), from the order they were shown. */
const pick = (shown: { id: string; options?: string[] }[], want: Record<string, string>) =>
  Object.fromEntries(shown.map((q) => [q.id, q.options?.length ? q.options.find((o) => o === want[q.id])! : want[q.id]]));
const marks = async (attemptId: string) => {
  const t = await M.AssessmentAttempt.findOne({ id: attemptId }).lean() as any;
  return Object.fromEntries(t.answers.map((x: any) => [x.questionId, x.isCorrect]));
};

describe('a different order for each student (API)', () => {
  it('1. each attempt has its own order; the same on every start (reload, resume); grading is right in English and Arabic', async () => {
    const a = (await assign({ shuffleOrder: true })).body;
    expect(a.shuffleOrder).toBe(true);
    const orders = new Set<string>();
    for (const [i, s] of students.entries()) {
      const first = await start(s, a.id);
      expect(first.status).toBe(201);
      const att = first.body.attempt.id;
      const shown = first.body.questions;
      orders.add(shape(shown));
      // Same questions and choices, never the keys.
      expect(shown.map((q: any) => q.id).sort()).toEqual(QUESTIONS.map((q) => q.id).sort());
      for (const q of shown) {
        expect(q.correctAnswer).toBeUndefined();
        expect([...(q.options ?? [])].sort()).toEqual([...(QUESTIONS.find((x) => x.id === q.id)!.options ?? [])].sort());
      }
      expect(shown.find((q: any) => q.id === 'q5').options).toEqual(['True', 'False']);
      expect(shown.find((q: any) => q.id === 'q3').options.at(-1)).toBe('All of the above');
      expect(shown.find((q: any) => q.id === 'q4').options.at(-1)).toBe('كل ما سبق');
      // Save part, then "reload": the same order, and the saved answers come back.
      const half = pick(shown.slice(0, 3), KEY);
      expect((await s.put(`/api/me/assignments/${a.id}/attempts/${att}/draft`, { answers: half })).status).toBe(200);
      const again = await start(s, a.id);
      expect(again.body.attempt.id).toBe(att);
      expect(shape(again.body.questions)).toBe(shape(shown));
      expect(again.body.attempt.draftAnswers).toEqual(half);
      // Students 0-2 answer everything right, 3-5 everything wrong; the rest of the answers come with the submit.
      const want = i < 3 ? KEY : WRONG;
      const sub = await s.post(`/api/me/assignments/${a.id}/attempts/${att}/submit`, { answers: pick(again.body.questions, want) });
      expect(sub.status).toBe(200);
      const m = await marks(att);
      for (const q of QUESTIONS) {
        // q7 (short answer) may be graded later by a person or the AI; the closed questions are graded now.
        if (q.type === 'short-answer') continue;
        expect(m[q.id], `${s.id} ${q.id}`).toBe(i < 3);
      }
    }
    expect(orders.size).toBeGreaterThanOrEqual(5);
  });

  it('2. not ticked: the questions and choices come as written, for everyone', async () => {
    const a = (await assign()).body;
    expect(a.shuffleOrder).toBe(false);
    for (const s of students.slice(0, 3)) {
      const r = await start(s, a.id);
      expect(shape(r.body.questions)).toBe(shape(QUESTIONS));
    }
    expect(await M.AssessmentAttempt.countDocuments({ shuffled: true })).toBe(0);
  });

  it('3. turned on or off later: only attempts that start afterwards change; a started attempt keeps its order', async () => {
    const a = (await assign()).body;
    const before = await start(students[0], a.id);
    expect((await teacher.patch(`/api/assignments/${a.id}`, { shuffleOrder: true })).body.shuffleOrder).toBe(true);
    expect(shape((await start(students[0], a.id)).body.questions)).toBe(shape(QUESTIONS)); // resumed: as it began
    const others = await Promise.all(students.slice(1).map((s) => start(s, a.id)));
    expect(new Set(others.map((r) => shape(r.body.questions))).size).toBeGreaterThan(1);
    const shuffledOne = others[0];
    expect((await teacher.patch(`/api/assignments/${a.id}`, { shuffleOrder: false })).body.shuffleOrder).toBe(false);
    expect(shape((await start(students[1], a.id)).body.questions)).toBe(shape(shuffledOne.body.questions)); // keeps its own order
    expect(before.body.attempt.id).toBeTruthy();
  });

  it('4. switch off: refused in plain words; attempts already shuffled keep their order (no change mid-exam)', async () => {
    const a = (await assign({ shuffleOrder: true })).body;
    const first = await start(students[0], a.id);
    process.env.LMS_EXAM_SHUFFLE_ENABLED = 'false';
    expect(shape((await start(students[0], a.id)).body.questions)).toBe(shape(first.body.questions));
    expect(shape((await start(students[1], a.id)).body.questions)).toBe(shape(QUESTIONS)); // new attempts: as written
    const refused = await assign({ shuffleOrder: true });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('SHUFFLE_UNAVAILABLE');
    expect((await assign({ shuffleOrder: false })).status).toBe(201);
    expect((await teacher.get('/api/assignments/classes')).body.features).toMatchObject({ shuffleOrder: false });
    process.env.LMS_EXAM_SHUFFLE_ENABLED = 'true';
    expect((await teacher.get('/api/assignments/classes')).body.features).toMatchObject({ shuffleOrder: true });
  });

  it('5. written answers only: a conversation exam cannot be shuffled; bad values are refused', async () => {
    const conv = await assign({ shuffleOrder: true, format: 'conversation' });
    expect(conv.status).toBe(400);
    expect(conv.body.error.code).toBe('SHUFFLE_WRITTEN_ONLY');
    const bad = await assign({ shuffleOrder: 'yes' });
    expect(bad.status).toBe(400);
  });
});
