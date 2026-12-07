import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { classify, defaultSaConfig, distributionFor, masteryLevel, validateSaConfig } from '../src/saudi/config';
import { saFeatureOn, saFeatures } from '../src/saudi/flags';
import { buildSaudiPlan, SAUDI_ADMIN_EMAIL, SAUDI_BATCH, SAUDI_SCHOOL_ID, SAUDI_SCHOOL_NAME } from '../src/maintenance/fullSeed/saudiPlan';
import { preparePlan } from '../src/maintenance/fullSeed/run';

// Saudi pack, PR 0 (docs/saudi/SAUDI_PACK.md): the per-school switches, the editable defaults and the Saudi school on lms-test.
const NOW = new Date('2026-11-30T12:00:00Z');
const plan = buildSaudiPlan(NOW);
const docsOf = (m: string) => plan.docs.filter((d) => d.model === m).map((d) => d.doc as Record<string, any>);
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

describe('switches (per school, off by default)', () => {
  it('are off without the lists, and every feature needs the pack', () => {
    expect(saFeatureOn('pack', SAUDI_SCHOOL_ID, {})).toBe(false);
    expect(saFeatureOn('import', SAUDI_SCHOOL_ID, { LMS_SA_IMPORT_SCHOOLS: SAUDI_SCHOOL_ID })).toBe(false);
    const env = { LMS_SA_PACK_SCHOOLS: `OTHER, ${SAUDI_SCHOOL_ID}`, LMS_SA_ANALYSIS_SCHOOLS: SAUDI_SCHOOL_ID };
    expect(saFeatures(SAUDI_SCHOOL_ID, env)).toMatchObject({ pack: true, import: false, analysis: true, spec: false });
    expect(Object.values(saFeatures('LT-SCHOOL-A', env)).every((v) => v === false)).toBe(true);
    expect(saFeatureOn('pack', undefined, env)).toBe(false);
  });
});

describe('the editable defaults', () => {
  const d = defaultSaConfig();
  it('two semesters, pass mark 50 and the conditional 20%, the official mark models (2025) each adding up to 100', () => {
    expect(d.semesters).toHaveLength(2);
    expect(d.passMark).toBe(50);
    expect(d.conditionalPercent).toBe(20);
    expect(d.markDistribution.map((x) => [x.category, x.components.map((c) => c.weight)])).toEqual([
      ['math_science', [40, 20, 40]], ['arabic_languages', [40, 20, 40]], ['islamic', [40, 60]], ['social', [40, 60]], ['arts_life', [40, 60]], ['digital', [40, 60]], ['secondary_science', [40, 20, 40]],
    ]);
    expect(d.markDistribution[0].components[0].label).toBe('المهام الأدائية والمشاركة والتفاعل');
    expect(d.markDistribution[1].components[1].label).toBe('تقويمات شفهية وتحريرية');
    expect(d.earlyGrades).toMatchObject({ grades: [1, 2], masteredLabel: 'مجتاز', notMasteredLabel: 'غير مجتاز' });
    expect(d.secondaryBands.map((b) => `${b.symbol}${b.min}`)).toEqual(['أ+95', 'أ90', 'ب+85', 'ب80', 'ج+75', 'ج70', 'د+65', 'د60', 'ض50', 'ر0']);
    expect(validateSaConfig(clone(d))).toEqual(d); // the defaults pass the admin's own validation unchanged
  });

  it('the official grade bands (grades 3-9) at 90 / 80 / 70 / 50 / 0, mapped to the three plans (ENARA); the early-grade levels', () => {
    const at = (p: number) => { const l = classify(p, d.classificationLevels); return `${l.label}:${l.plan}`; };
    expect([100, 90, 89.9, 80, 79, 70, 69.9, 50, 49.9, 0].map(at)).toEqual([
      'ممتاز:enrichment', 'ممتاز:enrichment', 'جيد جداً:enrichment', 'جيد جداً:enrichment', 'جيد:reinforcement', 'جيد:reinforcement', 'مقبول:remedial', 'مقبول:remedial', 'راسب:remedial', 'راسب:remedial',
    ]);
    expect(d.classificationLevels.map((l) => l.symbol)).toEqual(['أ', 'ب', 'ج', 'د', 'ر']);
    expect([100, 95, 94, 85, 75, 74.9].map((p) => masteryLevel(p, d.primaryMasteryLevels).label)).toEqual(['متفوق', 'متفوق', 'متقدم', 'متقدم', 'متمكن', 'غير مجتاز']);
    expect(distributionFor(d, 'العلوم').category).toBe('math_science');
    expect(distributionFor(d, 'لغتي').category).toBe('arabic_languages');
    expect(distributionFor(d, 'التربية الفنية').category).toBe('arts_life');
    expect(distributionFor(d, 'مادة غير مدرجة').category).toBe('social');
  });

  it('refuses a distribution that does not add up, levels without a floor, duplicates and a bad logo', () => {
    const bad = (f: (c: any) => void) => { const c = clone(d) as any; f(c); return () => validateSaConfig(c); };
    expect(bad((c) => { c.markDistribution[0].components[0].weight = 50; })).toThrow(/100/);
    expect(bad((c) => { c.classificationLevels[4].min = 10; })).toThrow(/0/);
    expect(bad((c) => { c.classificationLevels[1].key = 'excellent'; })).toThrow(/مكرر/);
    expect(bad((c) => { c.semesters = [c.semesters[0]]; })).toThrow();
    expect(bad((c) => { c.logoDataUrl = 'data:image/svg+xml;base64,PHN2Zz4='; })).toThrow(/PNG/);
    expect(bad((c) => { c.passMark = 120; })).toThrow();
    // A school may change the thresholds (sorted highest first on save) and add a third semester.
    const c = clone(d) as any; c.classificationLevels[2].min = 70; c.classificationLevels.reverse(); c.semesters.push({ key: 's3', name: 'الفصل الصيفي' });
    const v = validateSaConfig(c);
    expect(v.classificationLevels.map((l) => l.min)).toEqual([90, 80, 70, 50, 0]);
    expect(v.semesters).toHaveLength(3);
  });
});

describe('the Saudi school plan', () => {
  it('one school, the requested name, Riyadh time, the default settings', () => {
    expect(docsOf('Institution')).toEqual([expect.objectContaining({ id: SAUDI_SCHOOL_ID, name: SAUDI_SCHOOL_NAME, country: 'SA', timeZone: 'Asia/Riyadh', emailLanguage: 'ar' })]);
    expect(docsOf('Institution')[0].saPack).toMatchObject({ country: 'SA', passMark: 50 });
    expect(docsOf('User').filter((u) => u.role === 'admin').map((u) => u.email)).toEqual([SAUDI_ADMIN_EMAIL]);
    expect(docsOf('User').filter((u) => u.role === 'teacher')).toHaveLength(4); // v13: the English teacher
  });

  it('every document passes its model; ids are fixed between runs', () => {
    expect(preparePlan(NOW, 'hash', undefined, plan).problems).toEqual([]);
    expect(buildSaudiPlan(NOW).docs.map((d) => String(d.doc._id))).toEqual(plan.docs.map((d) => String(d.doc._id)));
  });

  it('students have a school number and never a national id; no "fake" wording anywhere', () => {
    const students = docsOf('Student');
    expect(students).toHaveLength(33); // 32 learners in 7A, 7B and 2P, and v13's test learner in the trial class 7T
    for (const s of students) expect(s.schoolStudentNumber).toMatch(/^44\d{5,}$/);
    const json = JSON.stringify(plan.docs);
    expect(json).not.toMatch(/nationalId|national_id|السجل المدني|رقم الهوية|iqama/i);
    expect(json).not.toMatch(/\b(fake|dummy)\b|وهمي|مزيف/i);
  });

  it('released end-of-term tests whose results reach every classification level', () => {
    const levels = defaultSaConfig().classificationLevels;
    const all = docsOf('AssessmentAttempt');
    expect(all.filter((a) => a.assessmentId === 'AS-NAFS-DEMO-1')).toHaveLength(12); // PR 12: 7A's NAFS-style practice
    const attempts = all.filter((a) => a.assessmentId !== 'AS-NAFS-DEMO-1');
    expect(attempts).toHaveLength(24 * 3);
    expect(new Set(attempts.map((a) => a.gradingStatus))).toEqual(new Set(['released']));
    const hit = new Set(attempts.map((a) => classify(a.score, levels).key));
    expect([...hit].sort()).toEqual(['acceptable', 'excellent', 'good', 'very_good', 'weak']);
    for (const a of docsOf('Assessment').filter((x) => x.id !== 'AS-NAFS-DEMO-1')) for (const q of a.questions) { expect(q.cognitiveLevel).toBeGreaterThanOrEqual(1); expect(q.objectiveIds).toHaveLength(1); }
  });
});

describe('seed and routes (in-memory database)', () => {
  let mongo: MongoMemoryServer;
  let app: ReturnType<typeof import('../src/app').createApp>;
  const PW = 'saudi-pack-test-pw';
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
    app = (await import('../src/app')).createApp();
  }, 120_000);
  afterAll(async () => { delete process.env.LMS_SA_PACK_SCHOOLS; delete process.env.SEED_USER_PASSWORD; await mongoose.disconnect(); await mongo.stop(); });

  const login = async (email: string) => (await request(app).post('/api/auth/login').send({ email, password: PW })).body.token as string;

  it('writes the school once, re-runs in place, ensure skips it, remove deletes exactly it', async () => {
    const { runSaudiSeed, ensureSaudiSeed, fullSeedStatus, removeFullSeed, SeedRefused } = await import('../src/maintenance/fullSeed/run');
    await expect(runSaudiSeed(undefined, NOW, {})).rejects.toBeInstanceOf(SeedRefused); // no password anywhere: nothing written
    const out = await runSaudiSeed(PW, NOW);
    expect(JSON.stringify(out)).not.toContain(PW);
    const count = await mongoose.connection.collection('students').countDocuments({ institutionId: SAUDI_SCHOOL_ID });
    await runSaudiSeed(PW, NOW);
    expect(await mongoose.connection.collection('students').countDocuments({ institutionId: SAUDI_SCHOOL_ID })).toBe(count);
    expect(await ensureSaudiSeed(NOW, {})).toMatchObject({ batch: SAUDI_BATCH, ran: false });
    const users = await mongoose.connection.collection('users').find({ institutionId: SAUDI_SCHOOL_ID }).toArray();
    for (const u of users) expect(u.password).toMatch(/^\$2[aby]\$/);
    const removed = await removeFullSeed(SAUDI_BATCH);
    expect(removed.deleted.students).toBe(count);
    expect((await fullSeedStatus(SAUDI_BATCH)).total).toBe(0);
    expect(await ensureSaudiSeed(NOW, { SEED_USER_PASSWORD: PW })).toMatchObject({ ran: true });
    // A row an earlier batch wrote keeps that batch: status and remove cover every Saudi batch.
    const { saudiBatches } = await import('../src/maintenance/fullSeed/run');
    await mongoose.connection.collection('seed_registry').insertOne({ _id: 'students:old-row' as any, collection: 'students', ref: 'old-row', batch: 'saudi-v1', createdAt: new Date() });
    expect(await saudiBatches()).toEqual(['saudi-v1', SAUDI_BATCH].sort());
    expect((await ensureSaudiSeed(NOW, {})).total).toBe((await fullSeedStatus(SAUDI_BATCH)).total + 1);
    await mongoose.connection.collection('seed_registry').deleteOne({ _id: 'students:old-row' as any });
  });

  it('routes 404 while the pack is off; on for the school: staff read, the admin edits, checked', async () => {
    const admin = await login(SAUDI_ADMIN_EMAIL);
    const teacher = await login('noura.alotaibi@riyadh.school.enara.app');
    const student = await login('student01@riyadh.school.enara.app');
    delete process.env.LMS_SA_PACK_SCHOOLS;
    expect((await request(app).get('/api/sa/status').set('Authorization', `Bearer ${admin}`)).status).toBe(404);
    process.env.LMS_SA_PACK_SCHOOLS = 'SOME-OTHER-SCHOOL';
    expect((await request(app).get('/api/sa/status').set('Authorization', `Bearer ${admin}`)).status).toBe(404);
    process.env.LMS_SA_PACK_SCHOOLS = SAUDI_SCHOOL_ID;
    expect((await request(app).get('/api/sa/status')).status).toBe(401);
    expect((await request(app).get('/api/sa/status').set('Authorization', `Bearer ${student}`)).status).toBe(403);
    const st = await request(app).get('/api/sa/status').set('Authorization', `Bearer ${teacher}`);
    expect(st.status).toBe(200);
    expect(st.body).toMatchObject({ school: { id: SAUDI_SCHOOL_ID, name: SAUDI_SCHOOL_NAME }, features: { pack: true, import: false } });
    const cfg = await request(app).get('/api/sa/config').set('Authorization', `Bearer ${teacher}`);
    expect(cfg.body).toMatchObject({ saved: true, canEdit: false, sources: { editable: 'قابلة للتعديل من المدرسة' } });
    const next = clone(cfg.body.config); next.passMark = 60; next.classificationLevels[2].min = 70;
    expect((await request(app).put('/api/sa/config').set('Authorization', `Bearer ${teacher}`).send({ config: next })).status).toBe(403);
    const saved = await request(app).put('/api/sa/config').set('Authorization', `Bearer ${admin}`).send({ config: next });
    expect(saved.status).toBe(200);
    expect(saved.body.config).toMatchObject({ passMark: 60 });
    const wrong = clone(next); wrong.markDistribution[0].components[0].weight = 10;
    const refused = await request(app).put('/api/sa/config').set('Authorization', `Bearer ${admin}`).send({ config: wrong });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toMatch(/100/);
    expect((await request(app).get('/api/sa/config').set('Authorization', `Bearer ${admin}`)).body.config.classificationLevels.map((l: any) => l.min)).toEqual([90, 80, 70, 50, 0]);
  });
});
