import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultSaConfig, DEFAULT_PORTFOLIO, validateSaConfig } from '../src/saudi/config';
import { SAUDI_SCHOOL_ID } from '../src/maintenance/fullSeed/saudiPlan';

// Saudi pack PR 7: the teacher performance file (ملف الإنجاز). No model is called (plans come from the template here).
describe('the elements (school settings)', () => {
  it('11 elements, weights adding up to 100 (official, 2nd ed. 2026; editable)', () => {
    expect(DEFAULT_PORTFOLIO).toHaveLength(11);
    expect(DEFAULT_PORTFOLIO.reduce((n, e) => n + e.weight, 0)).toBe(100);
    expect(DEFAULT_PORTFOLIO.find((e) => e.key === 'e8')).toMatchObject({ label: 'تهيئة بيئة تعليمية', weight: 5 });
    const c = JSON.parse(JSON.stringify(defaultSaConfig()));
    c.portfolioElements[0].weight = 15; c.portfolioElements[1].weight = 5;
    expect(validateSaConfig(c).portfolioElements[0].weight).toBe(15);
    c.portfolioElements[1].weight = 6;
    expect(() => validateSaConfig(c)).toThrow(/100/);
    const old = JSON.parse(JSON.stringify(defaultSaConfig())); delete old.portfolioElements;
    expect(validateSaConfig(old).portfolioElements).toHaveLength(11);
  });
});

describe('the file (in-memory database)', () => {
  let mongo: MongoMemoryServer;
  let app: ReturnType<typeof import('../src/app').createApp>;
  let P: typeof import('../src/saudi/portfolio/portfolio');
  const PW = 'saudi-portfolio-test-pw';
  const math = { id: '', role: 'teacher' }; const science = { id: '', role: 'teacher' }; const admin = { id: '', role: 'admin' };
  const PDF = Buffer.from('%PDF-1.4\n% made-up evidence\n%%EOF\n').toString('base64');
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
    await (await import('../src/maintenance/fullSeed/run')).runSaudiSeed(PW, new Date());
    const id = async (email: string) => String((await mongoose.connection.collection('users').findOne({ email }))!._id);
    math.id = await id('noura.alotaibi@riyadh.school.enara.app'); science.id = await id('fahad.alshehri@riyadh.school.enara.app'); admin.id = await id('admin@riyadh.school.enara.app');
    P = await import('../src/saudi/portfolio/portfolio');
    app = (await import('../src/app')).createApp();
  }, 120_000);
  afterAll(async () => { for (const k of ['LMS_SA_PACK_SCHOOLS', 'LMS_SA_PORTFOLIO_SCHOOLS']) delete process.env[k]; await mongoose.disconnect(); await mongo.stop(); });

  it('evidence gathered from ENARA lands under the right elements', async () => {
    const L = await import('../src/saudi/lessons/lessons');
    const lesson = await L.createLesson(math, SAUDI_SCHOOL_ID, { curriculumId: 'CUR-SA-MATH', title: 'ضرب الأعداد الصحيحة', lessonId: 'CUR-SA-MATH-L4' });
    await L.updateLesson(math, SAUDI_SCHOOL_ID, lesson.id, { sections: [{ key: 'strategies', content: 'التعلّم التعاوني\nفكّر، زاوج، شارك' }] });
    await L.saveLessonVersion(math, SAUDI_SCHOOL_ID, lesson.id);
    const { draftPlan, approvePlan } = await import('../src/saudi/analysis/plans');
    await approvePlan(math, SAUDI_SCHOOL_ID, (await draftPlan(math, SAUDI_SCHOOL_ID, 'AS-SA-MATH-1', 'CLS-SA-7A-MATH', 'remedial')).id);
    const S = await import('../src/saudi/spec/spec');
    const spec = await S.saveSpec(math, SAUDI_SCHOOL_ID, { title: 'جدول الوحدة', curriculumId: 'CUR-SA-MATH', totalItems: 6, topics: [{ objectiveId: 'CUR-SA-MATH-O1', weight: 1 }], levels: [{ level: 1, weight: 1 }] });
    await S.buildFromSpec(math, SAUDI_SCHOOL_ID, spec.id);
    await (await import('../src/saudi/parentReport/report')).shareReport(math, SAUDI_SCHOOL_ID, 'STU-SA-001', {}, 'https://lms-test.enara.app');
    await (await import('../src/saudi/behaviour/notes')).addNote(math, SAUDI_SCHOOL_ID, { studentId: 'STU-SA-001', type: 'respect' });
    const f = await P.portfolio(math, SAUDI_SCHOOL_ID, {});
    const el = (k: string) => f.elements.find((e) => e.key === k)!;
    expect(f.elements.map((e) => e.weight).reduce((a, b) => a + b, 0)).toBe(100);
    expect(el('e6').auto.map((x) => x.title)).toEqual(['تحضير درس: ضرب الأعداد الصحيحة']);
    expect(el('e4').auto.map((x) => x.title)).toEqual(['التعلّم التعاوني', 'فكّر', 'زاوج', 'شارك']);
    expect(el('e10').auto.some((x) => x.source === 'test_analysis')).toBe(true);
    expect(el('e10').auto.some((x) => x.source === 'group_plan')).toBe(true);
    expect(el('e5').auto[0].title).toMatch(/^خطة علاجية معتمدة/);
    expect(el('e3').auto[0].title).toBe('تقارير مستوى أُرسلت لأولياء الأمور: 1');
    expect(el('e11').auto[0].title).toBe('اختبار مبني على جدول مواصفات: جدول الوحدة');
    expect(el('e9').auto[0].title).toMatch(/^ملاحظات سلوك مسجّلة: \d+$/); // the seed's notes and this one
    expect(el('e2').auto).toEqual([]);
    // Another teacher's file has none of hers.
    expect((await P.portfolio(science, SAUDI_SCHOOL_ID, {})).elements.find((e) => e.key === 'e6')!.auto).toEqual([]);
  });

  it('the teacher adds items (PLC record with a PDF); files are checked; only she and the admin read them', async () => {
    const it1 = await P.addItem(math, SAUDI_SCHOOL_ID, { element: 'e2', title: 'مجتمع تعلّم مهني: استراتيجيات التعلم النشط', note: 'حضور وتقديم ورقة عمل', file: { name: 'محضر.pdf', mime: 'application/pdf', data: PDF } });
    await P.addItem(math, SAUDI_SCHOOL_ID, { element: 'e7', title: 'توظيف منصة إنارة في الحصة' });
    await expect(P.addItem(math, SAUDI_SCHOOL_ID, { element: 'e2', title: 'x', file: { name: 'a.pdf', mime: 'application/pdf', data: Buffer.from('not a pdf').toString('base64') } })).rejects.toThrow(/لا يطابق/);
    await expect(P.addItem(math, SAUDI_SCHOOL_ID, { element: 'e99', title: 'x' })).rejects.toThrow(/عنصراً/);
    await expect(P.addItem(math, SAUDI_SCHOOL_ID, { element: 'e2', title: 'x', file: { name: 'a.exe', mime: 'application/x-msdownload', data: PDF } })).rejects.toThrow(/PDF/);
    const f = await P.portfolio(math, SAUDI_SCHOOL_ID, {});
    expect(f.elements.find((e) => e.key === 'e2')!.items[0]).toMatchObject({ title: 'مجتمع تعلّم مهني: استراتيجيات التعلم النشط', file: { name: 'محضر.pdf', mime: 'application/pdf' } });
    expect((await P.itemFile(math, SAUDI_SCHOOL_ID, it1.id)).body.subarray(0, 4).toString()).toBe('%PDF');
    expect((await P.itemFile(admin, SAUDI_SCHOOL_ID, it1.id)).mime).toBe('application/pdf');
    await expect(P.itemFile(science, SAUDI_SCHOOL_ID, it1.id)).rejects.toMatchObject({ statusCode: 404 });
    await expect(P.deleteItem(science, SAUDI_SCHOOL_ID, it1.id)).rejects.toMatchObject({ statusCode: 404 });
    // The school admin reads the maths teacher's file (read-only); a teacher cannot read another teacher's.
    const asAdmin = await P.portfolio(admin, SAUDI_SCHOOL_ID, { teacherId: math.id });
    expect(asAdmin).toMatchObject({ teacher: { name: 'نورة العتيبي' }, readOnly: true });
    expect((await P.portfolio(science, SAUDI_SCHOOL_ID, { teacherId: math.id })).teacher.name).toBe('فهد الشهري');
  });

  it('routes: 404 unless the portfolio switch is on for the school', async () => {
    const token = (await request(app).post('/api/auth/login').send({ email: 'noura.alotaibi@riyadh.school.enara.app', password: PW })).body.token;
    process.env.LMS_SA_PACK_SCHOOLS = SAUDI_SCHOOL_ID;
    expect((await request(app).get('/api/sa/portfolio').set('Authorization', `Bearer ${token}`)).status).toBe(404);
    process.env.LMS_SA_PORTFOLIO_SCHOOLS = SAUDI_SCHOOL_ID;
    const r = await request(app).get('/api/sa/portfolio').set('Authorization', `Bearer ${token}`);
    expect(r.status).toBe(200);
    expect(r.body.elements).toHaveLength(11);
    expect(JSON.stringify(r.body)).not.toContain('"data"');
  });
});
