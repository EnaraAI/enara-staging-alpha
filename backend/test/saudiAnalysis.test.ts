import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { classify, defaultSaConfig } from '../src/saudi/config';
import { SAUDI_SCHOOL_ID } from '../src/maintenance/fullSeed/saudiPlan';

// Saudi pack PR 2: test analysis and group plans. The model is never called: askForJson (the AI gateway) is mocked.
const ai = vi.hoisted(() => ({ calls: [] as { feature: string; system: string; user: string }[], fail: false, code: 'AI_UNAVAILABLE' }));
vi.mock('../src/services/aiJson', async (orig) => ({
  ...(await orig<typeof import('../src/services/aiJson')>()),
  askForJson: vi.fn(async (p: { feature: string; system: string; user: string; validate: (v: unknown) => unknown }) => {
    ai.calls.push({ feature: p.feature, system: p.system, user: p.user });
    if (ai.fail) throw Object.assign(new Error('AI is not configured'), { code: ai.code });
    return { model: 'mock-model', value: p.validate({
      title: 'خطة علاجية في الرياضيات', goals: ['أن يجمع الطالب الأعداد الصحيحة جمعاً صحيحاً'],
      activities: [{ title: 'نمذجة على خط الأعداد', description: 'يعرض المعلم الجمع على خط الأعداد ثم يتدرّب الطلاب.', duration: '20 دقيقة' }],
      strategies: ['التعلّم بالنمذجة'], resources: ['خط الأعداد'], followUp: 'اختبار قصير بعد أسبوع.', timeline: 'أسبوعان',
    }) };
  }),
}));

const TEST = 'AS-SA-MATH-1';
describe('test analysis and plans (in-memory database)', () => {
  let mongo: MongoMemoryServer;
  let app: ReturnType<typeof import('../src/app').createApp>;
  let A: typeof import('../src/saudi/analysis/analysis');
  let P: typeof import('../src/saudi/analysis/plans');
  const PW = 'saudi-analysis-test-pw';
  const admin = { id: '', role: 'admin' }; const math = { id: '', role: 'teacher' }; const science = { id: '', role: 'teacher' };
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
    admin.id = await id('admin@riyadh.school.enara.app'); math.id = await id('noura.alotaibi@riyadh.school.enara.app'); science.id = await id('fahad.alshehri@riyadh.school.enara.app');
    A = await import('../src/saudi/analysis/analysis'); P = await import('../src/saudi/analysis/plans');
    app = (await import('../src/app')).createApp();
  }, 120_000);
  afterAll(async () => { delete process.env.LMS_SA_PACK_SCHOOLS; delete process.env.LMS_SA_ANALYSIS_SCHOOLS; await mongoose.disconnect(); await mongo.stop(); });
  beforeEach(() => { ai.calls.length = 0; ai.fail = false; ai.code = 'AI_UNAVAILABLE'; });

  it('lists the tests with released results in the classes a person may see', async () => {
    expect((await A.listAnalysable(admin, SAUDI_SCHOOL_ID)).tests.map((t) => [t.id, t.results]).sort()).toEqual([['AS-NAFS-DEMO-1', 12], ['AS-SA-ARB-1', 24], ['AS-SA-MATH-1', 24], ['AS-SA-SCI-1', 24]]); // PR 12: the NAFS-style practice of 7A
    expect((await A.listAnalysable(math, SAUDI_SCHOOL_ID)).tests.map((t) => t.id).sort()).toEqual(['AS-NAFS-DEMO-1', 'AS-SA-MATH-1']);
  });

  it('per objective, per Bloom level, the five levels with counts and percentages, and the three groups', async () => {
    const r = await A.analyseTest(admin, SAUDI_SCHOOL_ID, TEST);
    expect(r.summary.students).toBe(24);
    expect(r.school.name).toBe('مدارس الرياض الأهلية (تجريبية)');
    expect(r.objectives).toHaveLength(4);
    for (const o of r.objectives) { expect(o.mastery).toBeGreaterThanOrEqual(0); expect(o.mastery).toBeLessThanOrEqual(100); expect(o.title).toMatch(/[؀-ۿ]/); }
    expect(r.bloom.map((b) => b.label)).toEqual(['تذكر', 'فهم', 'تطبيق', 'تحليل', 'تركيب', 'تقويم']);
    expect(r.levels.map((l) => l.label)).toEqual(['ممتاز', 'جيد جداً', 'جيد', 'مقبول', 'ضعيف']);
    expect(r.levels.reduce((s, l) => s + l.count, 0)).toBe(24);
    expect(Math.round(r.levels.reduce((s, l) => s + l.pct, 0))).toBe(100);
    const attempts = await mongoose.connection.collection('assessmentattempts').find({ assessmentId: TEST }).toArray();
    for (const l of r.levels) expect(l.count, l.key).toBe(attempts.filter((a) => classify(a.score, defaultSaConfig().classificationLevels).key === l.key).length);
    expect(r.groups.map((g) => g.kind)).toEqual(['remedial', 'reinforcement', 'enrichment']);
    expect(r.groups.find((g) => g.kind === 'remedial')!.count).toBe(r.levels.filter((l) => l.plan === 'remedial').reduce((s, l) => s + l.count, 0));
    for (const m of r.missedSkills) expect(m.mastery).toBeLessThan(80);
    expect(r.missedSkills.length).toBeGreaterThan(0);
    const one = await A.analyseTest(admin, SAUDI_SCHOOL_ID, TEST, 'CLS-SA-7A-MATH');
    expect(one.summary.students).toBe(12);
  });

  it('a teacher analyses only the tests of the classes they teach', async () => {
    await expect(A.analyseTest(science, SAUDI_SCHOOL_ID, TEST)).rejects.toMatchObject({ statusCode: 404 });
    expect((await A.analyseTest(math, SAUDI_SCHOOL_ID, TEST)).summary.students).toBe(24);
  });

  it('a draft through the AI gateway (mocked): one call, formal Arabic brief, no learner names sent', async () => {
    const r = await A.analyseTest(math, SAUDI_SCHOOL_ID, TEST, 'CLS-SA-7A-MATH');
    const plan = await P.draftPlan(math, SAUDI_SCHOOL_ID, TEST, 'CLS-SA-7A-MATH', 'remedial');
    expect(ai.calls).toHaveLength(1);
    expect(ai.calls[0].feature).toBe('sa_group_plan');
    expect(ai.calls[0].system).toContain('بالعربية الفصحى');
    for (const s of r.students) expect(ai.calls[0].user).not.toContain(s.name);
    expect(plan).toMatchObject({ kind: 'remedial', status: 'draft', draftedBy: 'ai', content: { title: 'خطة علاجية في الرياضيات' } });
    expect(plan.studentIds.length).toBe(r.groups[0].count);
  });

  it('the school daily AI cap reached (PR 9): a template draft with a clear Arabic notice; no notice when the model ran', async () => {
    const withAi = await P.draftPlan(math, SAUDI_SCHOOL_ID, TEST, 'CLS-SA-7A-MATH', 'remedial');
    expect(withAi).toMatchObject({ draftedBy: 'ai', notice: null });
    ai.fail = true; ai.code = 'AI_BUDGET_EXCEEDED';
    const plan = await P.draftPlan(math, SAUDI_SCHOOL_ID, TEST, 'CLS-SA-7A-MATH', 'remedial');
    expect(plan).toMatchObject({ draftedBy: 'template', status: 'draft' });
    expect(plan.notice).toMatch(/بلغت المدرسة الحدّ اليومي المخصّص للذكاء الاصطناعي/);
    ai.code = 'AI_UNAVAILABLE';
    expect((await P.draftPlan(math, SAUDI_SCHOOL_ID, TEST, 'CLS-SA-7A-MATH', 'remedial')).notice).toBeNull();
  });

  it('no model available: a template draft in Arabic; the teacher edits it; bad content is refused', async () => {
    ai.fail = true;
    const plan = await P.draftPlan(math, SAUDI_SCHOOL_ID, TEST, 'CLS-SA-7A-MATH', 'reinforcement');
    expect(plan).toMatchObject({ draftedBy: 'template', status: 'draft' });
    expect(plan.content.title).toBe('خطة تعزيزية في مادة الرياضيات');
    expect(plan.content.activities.length).toBeGreaterThan(0);
    const edited = await P.updatePlan(math, SAUDI_SCHOOL_ID, plan.id, { ...plan.content, goals: ['هدف عدّله المعلم'] });
    expect(edited.content.goals).toEqual(['هدف عدّله المعلم']);
    await expect(P.updatePlan(math, SAUDI_SCHOOL_ID, plan.id, { title: '', goals: [], activities: [] })).rejects.toMatchObject({ statusCode: 400 });
    await expect(P.draftPlan(math, SAUDI_SCHOOL_ID, TEST, 'CLS-SA-7A-MATH', 'other')).rejects.toMatchObject({ statusCode: 400 });
  });

  it('approving a remedial plan puts each learner\'s missed objectives on their errors to work on (usable by the tutor at once)', async () => {
    const r = await A.analyseTest(math, SAUDI_SCHOOL_ID, TEST, 'CLS-SA-7A-MATH');
    const plan = (await A.analyseTest(math, SAUDI_SCHOOL_ID, TEST, 'CLS-SA-7A-MATH')).groups[0].plan!;
    const approved = await P.approvePlan(math, SAUDI_SCHOOL_ID, plan.id);
    expect(approved.status).toBe('approved');
    const remedial = r.groups[0].students.map((s) => s.id);
    const expected = remedial.reduce((n, id) => n + Object.values(r.students.find((s) => s.id === id)!.objectives).filter((v) => v < 80).length, 0);
    expect(approved.errorsWritten).toBe(expected);
    const rows = await mongoose.connection.collection('errors_to_work_on').find({ errorCode: 'teacher_plan' }).toArray();
    expect(rows).toHaveLength(expected);
    expect(rows.every((e) => remedial.includes(e.studentId) && e.courseId === 'MATH' && e.status === 'open' && e.sources[0].kind === 'teacher_plan')).toBe(true);
    const { eligibleErrors } = await import('../src/services/errorsToWorkOn');
    expect((await eligibleErrors(rows[0].studentId, { ignoreDue: true })).some((e) => e.errorCode === 'teacher_plan')).toBe(true);
    // Approved: not redrafted, not edited; approving again adds nothing.
    await expect(P.draftPlan(math, SAUDI_SCHOOL_ID, TEST, 'CLS-SA-7A-MATH', 'remedial')).rejects.toMatchObject({ statusCode: 409 });
    await expect(P.updatePlan(math, SAUDI_SCHOOL_ID, plan.id, approved.content)).rejects.toMatchObject({ statusCode: 409 });
    await P.approvePlan(math, SAUDI_SCHOOL_ID, plan.id);
    expect(await mongoose.connection.collection('errors_to_work_on').countDocuments({ errorCode: 'teacher_plan' })).toBe(expected);
  });

  it('an enrichment plan adds no errors; the science teacher cannot approve a maths plan', async () => {
    const e = await P.draftPlan(admin, SAUDI_SCHOOL_ID, TEST, 'all', 'enrichment');
    await expect(P.approvePlan(science, SAUDI_SCHOOL_ID, e.id)).rejects.toMatchObject({ statusCode: 404 });
    const before = await mongoose.connection.collection('errors_to_work_on').countDocuments();
    expect((await P.approvePlan(admin, SAUDI_SCHOOL_ID, e.id)).errorsWritten).toBe(0);
    expect(await mongoose.connection.collection('errors_to_work_on').countDocuments()).toBe(before);
  });

  it('routes: 404 unless the analysis switch is on for the school', async () => {
    const token = (await request(app).post('/api/auth/login').send({ email: 'noura.alotaibi@riyadh.school.enara.app', password: PW })).body.token;
    process.env.LMS_SA_PACK_SCHOOLS = SAUDI_SCHOOL_ID;
    expect((await request(app).get(`/api/sa/analysis/${TEST}`).set('Authorization', `Bearer ${token}`)).status).toBe(404);
    process.env.LMS_SA_ANALYSIS_SCHOOLS = SAUDI_SCHOOL_ID;
    const r = await request(app).get(`/api/sa/analysis/${TEST}?classId=CLS-SA-7A-MATH`).set('Authorization', `Bearer ${token}`);
    expect(r.status).toBe(200);
    expect(r.body.groups[0].plan.status).toBe('approved');
  });
});
