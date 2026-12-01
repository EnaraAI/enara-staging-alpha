import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SAUDI_SCHOOL_ID } from '../src/maintenance/fullSeed/saudiPlan';

// Saudi pack PR 5: the parent report and its WhatsApp share. Nothing is sent; no model is called.
describe('parent report (in-memory database)', () => {
  let mongo: MongoMemoryServer;
  let app: ReturnType<typeof import('../src/app').createApp>;
  let R: typeof import('../src/saudi/parentReport/report');
  const PW = 'saudi-parent-report-pw';
  const math = { id: '', role: 'teacher' }; const admin = { id: '', role: 'admin' }; const nobody = { id: 'none', role: 'teacher' };
  const S1 = 'STU-SA-001';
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
    math.id = await id('noura.alotaibi@riyadh.school.enara.app'); admin.id = await id('admin@riyadh.school.enara.app');
    R = await import('../src/saudi/parentReport/report');
    app = (await import('../src/app')).createApp();
  }, 120_000);
  afterAll(async () => { delete process.env.LMS_SA_PACK_SCHOOLS; delete process.env.LMS_SA_PARENTS_SCHOOLS; await mongoose.disconnect(); await mongo.stop(); });

  it('the report: strengths, skills needing support (approved plans first), Arabic home suggestions, results, attendance; no behaviour yet', async () => {
    const before = await R.buildReport(SAUDI_SCHOOL_ID, S1);
    expect(before.school.name).toBe('مدارس الرياض الأهلية (تجريبية)');
    expect(before.student.className).toBe('الأول المتوسط (أ)');
    expect(before.results.length).toBe(4); // 3 end-of-term tests + the NAFS-style practice (PR 12)
    expect(before.attendance!.days).toBeGreaterThan(20);
    expect(before.attendance!.present + before.attendance!.absent + before.attendance!.late + before.attendance!.excused).toBe(before.attendance!.days);
    expect(before.behaviour).toBeNull();
    for (const x of before.strengths) expect(x.pct).toBeGreaterThanOrEqual(80);
    // A weak learner's approved remedial plan puts its objectives first under "needs support".
    const { analyseTest } = await import('../src/saudi/analysis/analysis');
    const { draftPlan, approvePlan } = await import('../src/saudi/analysis/plans');
    const a = await analyseTest(math, SAUDI_SCHOOL_ID, 'AS-SA-MATH-1', 'CLS-SA-7A-MATH');
    const weak = a.groups[0].students[0].id;
    const plan = await draftPlan(math, SAUDI_SCHOOL_ID, 'AS-SA-MATH-1', 'CLS-SA-7A-MATH', 'remedial'); // no model here: the template
    await approvePlan(math, SAUDI_SCHOOL_ID, plan.id);
    const r = await R.buildReport(SAUDI_SCHOOL_ID, weak);
    expect(r.support.length).toBeGreaterThan(0);
    expect(r.support[0].fromPlan).toBe(true);
    expect(r.recommendations.length).toBeGreaterThan(0);
    for (const x of r.recommendations) { expect(x.do).toMatch(/[؀-ۿ]/); expect(x.do).not.toMatch(/[A-Za-z]{4,}/); }
  });

  it('signed links: valid until expiry; a changed token or an expired one is refused', () => {
    const id = `sar_${'a'.repeat(32)}`;
    const t = R.signToken(id, new Date(Date.now() + 60_000));
    expect(R.verifyToken(t)).toBe(id);
    expect(R.verifyToken(`${t.slice(0, -1)}${t.endsWith('A') ? 'B' : 'A'}`)).toBeNull();
    expect(R.verifyToken(R.signToken(id, new Date(Date.now() - 1000)))).toBeNull();
    expect(R.verifyToken('nonsense')).toBeNull();
  });

  it('share: the reviewed message with the link; wa.me with the guardian\'s own number, or none; nothing stored but the share row', async () => {
    const out = await R.reportForStaff(math, SAUDI_SCHOOL_ID, S1);
    expect(out.share.message).toContain('{link}');
    expect(out.share.message).toMatch(/^السلام عليكم/);
    expect(out.share.hasPhone).toBe(false);
    const noPhone = await R.shareReport(math, SAUDI_SCHOOL_ID, S1, { message: out.share.message }, 'https://saudi.enara.app');
    expect(noPhone.whatsapp.startsWith('https://wa.me/?text=')).toBe(true);
    expect(decodeURIComponent(noPhone.whatsapp.split('text=')[1])).toContain(noPhone.url);
    expect(noPhone.url).toMatch(/^https:\/\/saudi\.enara\.app\/sa\/r\//);
    // A guardian with a WhatsApp number on their own profile.
    const parent = await mongoose.connection.collection('users').insertOne({ email: 'p1@x.test', role: 'parent', name: 'ولي أمر', status: 'active', password: 'x' });
    await mongoose.connection.collection('parent_profiles').insertOne({ userId: String(parent.insertedId), language: 'ar', whatsappNumber: '+966 50 000 0000', alertChannels: ['whatsapp'] });
    await mongoose.connection.collection('parent_learner_links').insertOne({ id: 'pl-sa-test', parentUserId: String(parent.insertedId), studentId: S1, institutionId: SAUDI_SCHOOL_ID, role: 'owner', status: 'active', consent: 'not_required' });
    const withPhone = await R.shareReport(math, SAUDI_SCHOOL_ID, S1, { message: 'تقرير ابنكم: {link}' }, 'https://lms-test.enara.app');
    expect(withPhone.whatsapp.startsWith('https://wa.me/966500000000?text=')).toBe(true);
    expect(withPhone.whatsappApp.startsWith('whatsapp://send?phone=966500000000&text=')).toBe(true);
    const rows = await mongoose.connection.collection('sa_report_shares').find({}).toArray();
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toMatch(/9665|تقرير ابنكم/);
    await expect(R.reportForStaff(nobody, SAUDI_SCHOOL_ID, S1)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('the parent\'s link: 404 unless valid and the school has the feature on; a revoked link ends', async () => {
    const shared = await R.shareReport(admin, SAUDI_SCHOOL_ID, S1, {}, 'https://lms-test.enara.app');
    const token = shared.url.split('/sa/r/')[1];
    expect((await request(app).get(`/api/sa-public/report/${token}`)).status).toBe(404); // the pack is off on this site
    process.env.LMS_SA_PACK_SCHOOLS = SAUDI_SCHOOL_ID;
    expect((await request(app).get(`/api/sa-public/report/${token}`)).status).toBe(404); // the parent report is off for the school
    process.env.LMS_SA_PARENTS_SCHOOLS = SAUDI_SCHOOL_ID;
    const ok = await request(app).get(`/api/sa-public/report/${token}`);
    expect(ok.status).toBe(200);
    expect(ok.body.report.student.firstName).toBe('راكان');
    expect((await request(app).get('/api/sa-public/report/abc.def')).status).toBe(404);
    const id = (await mongoose.connection.collection('sa_report_shares').findOne({}, { sort: { createdAt: -1 } }))!.id;
    await R.revokeShare(admin, SAUDI_SCHOOL_ID, id);
    expect((await request(app).get(`/api/sa-public/report/${token}`)).status).toBe(404);
    // Staff routes need a sign-in.
    expect((await request(app).get(`/api/sa/parent-report/${S1}`)).status).toBe(401);
  });
});
