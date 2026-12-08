import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ClassEnrollment } from '../src/models/ClassEnrollment';
import { CourseInstance } from '../src/models/CourseInstance';
import { LessonProgress } from '../src/models/LessonProgress';
import { Student } from '../src/models/Student';
import { User } from '../src/models/User';
import {
  DEMO_EMAIL, DEMO_MARK, DEMO_MARK_FIELD, DEMO_STUDENT_ID, DEMO_TEMPLATE_EMAIL, DemoStudentRefused,
  assertDemoOnly, createDemoStudent, deleteDemoStudent, demoPassword, demoStudentStatus,
} from '../src/maintenance/demoStudent';

// The temporary demo student (owner, 8 Dec 2026): the delete guard refuses anyone but the marked demo account.
let mongo: MongoMemoryServer;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  Object.assign(process.env, {
    NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h',
    JWT_ISSUER: 'enara-backend', JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
    CORS_ALLOWED_ORIGINS: 'http://localhost:5173', AWS_S3_BUCKET: '', TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false',
  });
  await mongoose.connect(mongo.getUri());
});
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
beforeEach(async () => { await mongoose.connection.db!.dropDatabase(); });

const demoStudent = { id: DEMO_STUDENT_ID, email: DEMO_EMAIL, [DEMO_MARK_FIELD]: DEMO_MARK };
const demoUser = { email: DEMO_EMAIL, role: 'student', studentId: DEMO_STUDENT_ID, [DEMO_MARK_FIELD]: DEMO_MARK };

async function seedTemplate() {
  await Student.collection.insertOne({ id: 'STU-NADINE', name: 'Nadine Nasser', email: DEMO_TEMPLATE_EMAIL, institutionId: 'SCH-A', batchId: 'GRP-A-9', grade: 'Grade 9', uiMode: 'standard' });
  await User.collection.insertOne({ email: DEMO_TEMPLATE_EMAIL, password: 'x', role: 'student', studentId: 'STU-NADINE', institutionId: 'SCH-A', name: 'Nadine Nasser' });
  await ClassEnrollment.create({ institutionId: 'SCH-A', studentId: 'STU-NADINE', scope: 'group', targetId: 'GRP-A-9', source: 'manual' });
  await ClassEnrollment.create({ institutionId: 'SCH-A', studentId: 'STU-NADINE', scope: 'class', targetId: 'CLS-OLD', source: 'manual', status: 'removed' });
  await LessonProgress.create({ studentId: 'STU-NADINE', institutionId: 'SCH-A', courseId: 'SCI', lessonId: 'ch-1', status: 'completed' });
  await CourseInstance.collection.insertOne({ id: 'CLS-EXTRA', courseId: 'SCI', courseName: 'Science', institutionId: 'SCH-A', academicYear: '2026-2027', batchId: 'GRP-A-10', studentIds: ['STU-NADINE'] });
}

describe('assertDemoOnly (the delete guard)', () => {
  it('passes only the marked demo student and its one marked login', () => {
    expect(() => assertDemoOnly(demoStudent, [demoUser])).not.toThrow();
    expect(() => assertDemoOnly(demoStudent, [])).not.toThrow();
  });
  it('refuses anyone else', () => {
    expect(() => assertDemoOnly(null, [])).toThrow(DemoStudentRefused);
    expect(() => assertDemoOnly({ ...demoStudent, id: 'STU-NADINE' }, [demoUser])).toThrow(DemoStudentRefused);
    expect(() => assertDemoOnly({ ...demoStudent, email: DEMO_TEMPLATE_EMAIL }, [demoUser])).toThrow(DemoStudentRefused);
    expect(() => assertDemoOnly({ ...demoStudent, [DEMO_MARK_FIELD]: undefined }, [demoUser])).toThrow(DemoStudentRefused);
    expect(() => assertDemoOnly(demoStudent, [{ ...demoUser, [DEMO_MARK_FIELD]: undefined }])).toThrow(DemoStudentRefused);
    expect(() => assertDemoOnly(demoStudent, [{ ...demoUser, email: DEMO_TEMPLATE_EMAIL }])).toThrow(DemoStudentRefused);
    expect(() => assertDemoOnly(demoStudent, [{ ...demoUser, role: 'teacher' }])).toThrow(DemoStudentRefused);
    expect(() => assertDemoOnly(demoStudent, [{ ...demoUser, studentId: 'STU-NADINE' }])).toThrow(DemoStudentRefused);
    expect(() => assertDemoOnly(demoStudent, [demoUser, demoUser])).toThrow(DemoStudentRefused);
  });
});

describe('demo student create / delete', () => {
  it('password is "demo" + 4 digits (8 characters, the app minimum)', () => {
    for (let i = 0; i < 50; i++) expect(demoPassword()).toMatch(/^demo\d{4}$/);
  });

  it('create copies the template enrollments, create again resets the password, delete removes only the demo account', async () => {
    await seedTemplate();
    const first = await createDemoStudent();
    expect(first).toMatchObject({ created: true, passwordReset: false, status: { exists: true, institutionId: 'SCH-A', groupId: 'GRP-A-9', activeEnrollments: 1, extraClasses: 1, completedLessons: 1 } });
    expect(JSON.stringify(first.status)).not.toContain(first.password);

    await LessonProgress.deleteMany({ studentId: DEMO_STUDENT_ID });
    const again = await createDemoStudent(); // a re-run also repairs the copied progress
    expect(again).toMatchObject({ created: false, passwordReset: true, status: { completedLessons: 1 } });
    expect(await User.countDocuments({ email: DEMO_EMAIL })).toBe(1);
    expect((await User.collection.findOne({ email: DEMO_EMAIL }))!.tokenVersion).toBe(1);

    const out = await deleteDemoStudent();
    expect(out.deleted).toBe(true);
    expect(await demoStudentStatus()).toEqual({ exists: false, email: DEMO_EMAIL });
    expect(await User.countDocuments({ email: DEMO_EMAIL })).toBe(0);
    expect(await ClassEnrollment.countDocuments({ studentId: DEMO_STUDENT_ID })).toBe(0);
    expect(await LessonProgress.countDocuments({ studentId: DEMO_STUDENT_ID })).toBe(0);
    expect(await LessonProgress.countDocuments({ studentId: 'STU-NADINE' })).toBe(1);
    // The template learner is untouched.
    expect(await User.countDocuments({ email: DEMO_TEMPLATE_EMAIL })).toBe(1);
    expect(await Student.countDocuments({ id: 'STU-NADINE' })).toBe(1);
    expect(await ClassEnrollment.countDocuments({ studentId: 'STU-NADINE' })).toBe(2);
    expect((await CourseInstance.collection.findOne({ id: 'CLS-EXTRA' }))!.studentIds).toEqual(['STU-NADINE']);
  });

  it('never takes over or deletes an unmarked account holding the demo email', async () => {
    await seedTemplate();
    await User.collection.insertOne({ email: DEMO_EMAIL, password: 'x', role: 'student', name: 'Someone' });
    await expect(createDemoStudent()).rejects.toThrow(DemoStudentRefused);
    await expect(deleteDemoStudent()).rejects.toThrow(DemoStudentRefused);
    expect(await User.countDocuments({ email: DEMO_EMAIL })).toBe(1);
  });

  it('refuses to delete an unmarked student that uses the demo id', async () => {
    await Student.collection.insertOne({ id: DEMO_STUDENT_ID, name: 'Real', email: DEMO_EMAIL });
    await expect(deleteDemoStudent()).rejects.toThrow(DemoStudentRefused);
    expect(await Student.countDocuments({ id: DEMO_STUDENT_ID })).toBe(1);
  });
});
