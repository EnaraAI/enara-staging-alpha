import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SAUDI_SCHOOL_ID } from '../src/maintenance/fullSeed/saudiPlan';

// The owner's demo test (maintenance/saDemoTest.ts) on the seeded Saudi school: created once for 7A's Arabic class with the standard
// language rubrics, open now, due in 7 days, released after the teacher approves; a second run, or a test made by hand with the same
// title, changes nothing.
describe('Saudi demo writing test', () => {
  let mongo: MongoMemoryServer;
  let D: typeof import('../src/maintenance/saDemoTest');
  let teacherId = '';
  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    Object.assign(process.env, {
      NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h',
      JWT_ISSUER: 'enara-backend', JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
      CORS_ALLOWED_ORIGINS: 'http://localhost:5173', ENARA_ORCHESTRATOR_URL: 'http://127.0.0.1:9999', ENARA_API_KEY: 'test-orchestrator-key',
      AI_ENGINE_URL: 'http://127.0.0.1:9998', AWS_S3_BUCKET: 'test-bucket', TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false',
    });
    (await import('../src/config/env')).resetConfigForTests();
    await mongoose.connect(mongo.getUri());
    await (await import('../src/maintenance/fullSeed/run')).runSaudiSeed('saudi-demo-test-pw', new Date());
    teacherId = String((await mongoose.connection.collection('users').findOne({ email: 'sara.aldosari@riyadh.school.enara.app' }))!._id);
    D = await import('../src/maintenance/saDemoTest');
  }, 120_000);
  afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });

  it('creates it once for 7A\'s Arabic class, open now, due in a week, teacher approval; a second run changes nothing', async () => {
    expect(await D.findDemoTest(SAUDI_SCHOOL_ID)).toBeNull();
    const now = new Date('2026-12-03T06:00:00Z');
    const out = await D.ensureDemoTest(SAUDI_SCHOOL_ID, teacherId, now);
    expect(out).toMatchObject({ created: true, classId: 'CLS-SA-7A-ARB', state: 'published', releasePolicy: 'manual' });
    expect(new Date(out.dueAt!).getTime() - now.getTime()).toBe(7 * 86_400_000);
    const created = out as { questions: { id: string; criteria: string[] }[] };
    expect(created.questions.map((q) => q.id)).toEqual(['q1', 'q2', 'q3']);
    expect(created.questions[0].criteria).toEqual(['task_completion', 'grammar_accuracy', 'vocabulary_range', 'organisation', 'mechanics']);
    expect(created.questions[2].criteria).toEqual(['task_completion', 'grammar_accuracy', 'vocabulary_range', 'organisation', 'mechanics']);
    const { Assignment } = await import('../src/models/Assignment');
    const { AssessmentVersion } = await import('../src/models/Assessment');
    const asg = await Assignment.findOne({ id: out.assignmentId }).lean();
    expect(asg).toMatchObject({ institutionId: SAUDI_SCHOOL_ID, maxAttempts: 1, createdBy: teacherId, title: D.DEMO_TITLE });
    const v = await AssessmentVersion.findOne({ assessmentId: out.assessmentId, version: 1 }).lean();
    expect(v!.questions.map((q) => (q as unknown as { engine: { language: string; type: string } }).engine)).toMatchObject([{ type: 'essay', language: 'ar' }, { type: 'short_answer', language: 'ar' }, { type: 'essay', language: 'en' }]);

    // 7A's learners see it: student01 is enrolled in the class it is set for.
    const s01 = await mongoose.connection.collection('users').findOne({ email: 'student01@riyadh.school.enara.app' });
    expect(s01?.studentId).toBeTruthy();
    const { getEnrolledInstances } = await import('../src/services/studentCourseService');
    expect((await getEnrolledInstances(String(s01!.studentId))).map((c: { id: string }) => c.id)).toContain('CLS-SA-7A-ARB');

    const again = await D.ensureDemoTest(SAUDI_SCHOOL_ID, teacherId, new Date('2026-12-04T06:00:00Z'));
    expect(again).toMatchObject({ created: false, assignmentId: out.assignmentId, assessmentId: out.assessmentId });
    expect(await Assignment.countDocuments({ title: D.DEMO_TITLE })).toBe(1);
  });

  it('a test made by hand with the title in another 7A class is found and left alone', async () => {
    const { Assignment } = await import('../src/models/Assignment');
    await Assignment.deleteMany({ title: D.DEMO_TITLE });
    await Assignment.collection.insertOne({ id: 'ASG-BY-HAND', institutionId: SAUDI_SCHOOL_ID, assessmentId: 'AS-BY-HAND', title: D.DEMO_TITLE, classId: 'CLS-SA-7A-MATH', state: 'published' } as never);
    const out = await D.ensureDemoTest(SAUDI_SCHOOL_ID, teacherId);
    expect(out).toMatchObject({ created: false, assignmentId: 'ASG-BY-HAND', assessmentId: 'AS-BY-HAND' });
    expect(await Assignment.countDocuments({ title: D.DEMO_TITLE })).toBe(1);
  });
});
