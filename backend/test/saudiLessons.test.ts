import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultSaConfig, DEFAULT_LESSON_FIELDS, validateSaConfig } from '../src/saudi/config';
import { behavioural } from '../src/saudi/lessons/lessons';
import { SAUDI_SCHOOL_ID } from '../src/maintenance/fullSeed/saudiPlan';

// Saudi pack PR 4: lesson plans on the school's template (not an official form). No model is called.
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

describe('the lesson template (school settings)', () => {
  it('the common fields by default; a config saved before PR 4 gets them; rename, add and hide are checked', () => {
    expect(DEFAULT_LESSON_FIELDS.slice(0, 4).map((f) => f.key)).toEqual(['lessonPath', 'lessonType', 'learningMode', 'learningItem']); // Madrasati (official)
    expect(DEFAULT_LESSON_FIELDS.slice(4).map((f) => f.label)).toEqual(['الأهداف السلوكية', 'التمهيد', 'مفردات الدرس', 'الاستراتيجيات (التعلّم النشط)', 'الوسائل والمصادر', 'مهارات التفكير', 'التقويم المرحلي', 'التقويم الختامي', 'غلق الدرس', 'الواجب', 'الربط بالواقع']);
    const old = clone(defaultSaConfig()) as any; delete old.lessonTemplate;
    expect(validateSaConfig(old).lessonTemplate).toHaveLength(15);
    const c = clone(defaultSaConfig()) as any;
    c.lessonTemplate[5].label = 'التهيئة'; c.lessonTemplate[6].hidden = true; c.lessonTemplate.push({ key: 'custom_values', label: 'القيم المستفادة', hidden: false });
    const v = validateSaConfig(c);
    expect(v.lessonTemplate.find((f) => f.key === 'warmup')!.label).toBe('التهيئة');
    expect(v.lessonTemplate.find((f) => f.key === 'custom_values')).toMatchObject({ custom: true });
    expect(() => validateSaConfig({ ...c, lessonTemplate: [...c.lessonTemplate, { key: 'evil key', label: 'x', hidden: false }] })).toThrow(/مفتاح/);
    expect(() => validateSaConfig({ ...c, lessonTemplate: c.lessonTemplate.map((f: any) => ({ ...f, hidden: true })) })).toThrow(/حقلاً واحداً/);
  });
  it('behavioural objectives in the usual form', () => {
    expect(behavioural('جمع الأعداد الصحيحة')).toBe('أن يتمكّن الطالب من جمع الأعداد الصحيحة');
    expect(behavioural('أن يقارن الطالب بين عددين')).toBe('أن يقارن الطالب بين عددين');
  });
});

describe('lesson plans (in-memory database)', () => {
  let mongo: MongoMemoryServer;
  let app: ReturnType<typeof import('../src/app').createApp>;
  let L: typeof import('../src/saudi/lessons/lessons');
  const PW = 'saudi-lessons-test-pw';
  const math = { id: '', role: 'teacher' }; const science = { id: '', role: 'teacher' }; const admin = { id: '', role: 'admin' };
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
    await (await import('../src/maintenance/fullSeed/run')).runSaudiSeed(PW, new Date('2026-11-30T12:00:00Z'));
    const id = async (email: string) => String((await mongoose.connection.collection('users').findOne({ email }))!._id);
    math.id = await id('noura.alotaibi@riyadh.school.enara.app'); science.id = await id('fahad.alshehri@riyadh.school.enara.app'); admin.id = await id('admin@riyadh.school.enara.app');
    L = await import('../src/saudi/lessons/lessons');
    app = (await import('../src/app')).createApp();
  }, 120_000);
  afterAll(async () => { delete process.env.LMS_SA_PACK_SCHOOLS; delete process.env.LMS_SA_LESSONS_SCHOOLS; await mongoose.disconnect(); await mongo.stop(); });

  it('a plan from a table of specifications: its objectives, as behavioural objectives, one section per visible field', async () => {
    const { saveSpec } = await import('../src/saudi/spec/spec');
    const spec = await saveSpec(math, SAUDI_SCHOOL_ID, { title: 'جدول', curriculumId: 'CUR-SA-MATH', totalItems: 8, topics: [{ objectiveId: 'CUR-SA-MATH-O2', weight: 1 }, { objectiveId: 'CUR-SA-MATH-O4', weight: 1 }], levels: [{ level: 1, weight: 1 }] });
    const o = await L.lessonOptions(math, SAUDI_SCHOOL_ID);
    expect(o.subjects.map((s) => s.curriculumId)).toEqual(['CUR-SA-MATH']);
    expect(o.subjects[0].specs.map((s) => s.id)).toEqual([spec.id]);
    expect(o.note).toMatch(/ليست نموذجاً رسمياً/);
    const p = await L.createLesson(math, SAUDI_SCHOOL_ID, { curriculumId: 'CUR-SA-MATH', title: 'جمع الأعداد الصحيحة', specId: spec.id, className: 'الأول المتوسط (أ)' });
    expect(p.objectiveIds).toEqual(['CUR-SA-MATH-O2', 'CUR-SA-MATH-O4']);
    expect(p.specId).toBe(spec.id);
    expect(p.sections).toHaveLength(15);
    expect(p.sections.find((x) => x.key === 'objectives')!.content).toBe('أن يتمكّن الطالب من جمع الأعداد الصحيحة وطرحها\nأن يتمكّن الطالب من حل معادلات ذات خطوة واحدة');
    await expect(L.createLesson(science, SAUDI_SCHOOL_ID, { curriculumId: 'CUR-SA-MATH', title: 'x' })).rejects.toThrow(/اختر مادة/);
  });

  it('the teacher fills, edits and saves a version; only the template\'s fields; private to the author, readable by the admin', async () => {
    const p = await L.createLesson(math, SAUDI_SCHOOL_ID, { curriculumId: 'CUR-SA-MATH', title: 'ضرب الأعداد الصحيحة', lessonId: 'CUR-SA-MATH-L4' });
    expect(p.objectiveIds.length).toBeGreaterThan(0);
    await expect(L.saveLessonVersion(math, SAUDI_SCHOOL_ID, p.id)).resolves.toBeTruthy(); // the objectives are already written
    const u = await L.updateLesson(math, SAUDI_SCHOOL_ID, p.id, { sections: [{ key: 'strategies', content: 'التعلّم التعاوني\nفكّر، زاوج، شارك' }, { key: 'homework', content: 'حل تمارين الصفحة 45' }] });
    expect(u.sections.find((s) => s.key === 'strategies')!.content).toContain('التعلّم التعاوني');
    await expect(L.updateLesson(math, SAUDI_SCHOOL_ID, p.id, { sections: [{ key: 'nope', content: 'x' }] })).rejects.toThrow(/غير موجود/);
    const saved = await L.saveLessonVersion(math, SAUDI_SCHOOL_ID, p.id);
    expect(saved).toMatchObject({ status: 'saved', version: 2 });
    await expect(L.getLesson(science, SAUDI_SCHOOL_ID, p.id)).rejects.toMatchObject({ statusCode: 404 });
    expect((await L.getLesson(admin, SAUDI_SCHOOL_ID, p.id)).lesson.title).toBe('ضرب الأعداد الصحيحة');
    await expect(L.updateLesson(admin, SAUDI_SCHOOL_ID, p.id, { title: 'x' })).rejects.toMatchObject({ statusCode: 404 });
    expect((await L.listLessons(math, SAUDI_SCHOOL_ID)).lessons).toHaveLength(2);
    expect((await L.listLessons(science, SAUDI_SCHOOL_ID)).lessons).toHaveLength(0);
    // It is an ordinary lesson plan: the existing lesson planner stores it.
    expect(await mongoose.connection.collection('lesson_plans').countDocuments({ generatedBy: 'sa-lesson-template-v1' })).toBe(2);
  });

  it('routes: 404 unless the lessons switch is on for the school', async () => {
    const token = (await request(app).post('/api/auth/login').send({ email: 'noura.alotaibi@riyadh.school.enara.app', password: PW })).body.token;
    process.env.LMS_SA_PACK_SCHOOLS = SAUDI_SCHOOL_ID;
    expect((await request(app).get('/api/sa/lessons').set('Authorization', `Bearer ${token}`)).status).toBe(404);
    process.env.LMS_SA_LESSONS_SCHOOLS = SAUDI_SCHOOL_ID;
    const r = await request(app).get('/api/sa/lessons').set('Authorization', `Bearer ${token}`);
    expect(r.status).toBe(200);
    expect(r.body.lessons).toHaveLength(2);
  });
});
