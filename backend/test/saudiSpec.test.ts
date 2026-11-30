import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeTable, coverageWarnings, DEFAULT_LEVEL_WEIGHTS, SPEC_LEVELS } from '../src/saudi/spec/spec';
import { SAUDI_SCHOOL_ID } from '../src/maintenance/fullSeed/saudiPlan';

// Saudi pack PR 3: table of specifications. The AI draft (generateAssessmentDraft, through the AI gateway) is mocked.
const gen = vi.hoisted(() => ({ calls: [] as { objectiveIds: string[]; brief: string; n: number }[], fail: false }));
vi.mock('../src/services/educatorAi', async (orig) => ({
  ...(await orig<typeof import('../src/services/educatorAi')>()),
  generateAssessmentDraft: vi.fn(async (p: { objectiveIds: string[]; brief: string; counts: Record<string, number> }) => {
    const n = p.counts['multiple-choice'];
    gen.calls.push({ objectiveIds: p.objectiveIds, brief: p.brief, n });
    if (gen.fail) throw Object.assign(new Error('AI is not configured'), { code: 'AI_UNAVAILABLE' });
    return { title: 'x', model: 'mock', sources: [], version: 'author-v1', questions: Array.from({ length: n }, (_, i) => ({ id: `g${i}`, type: 'multiple-choice', text: `سؤال مولَّد ${p.objectiveIds[0]} ${i + 1}`, options: ['أ', 'ب'], correctAnswer: 'أ', explanation: '', points: 1, difficulty: 3, objectiveIds: p.objectiveIds, source: 'ai', sources: [] })) };
  }),
}));

const levels = SPEC_LEVELS.map((l) => ({ level: l.level, weight: DEFAULT_LEVEL_WEIGHTS[l.level] }));

describe('the two-way table (pure)', () => {
  it('items per cell = topic weight x level weight x total, adding up exactly', () => {
    const t = computeTable([{ objectiveId: 'a', title: 'أ', weight: 50 }, { objectiveId: 'b', title: 'ب', weight: 30 }, { objectiveId: 'c', title: 'ج', weight: 20 }], levels, 20);
    expect(t.total).toBe(20);
    expect(t.cells[0][0]).toMatchObject({ exact: 2, items: 2 }); // 50% x 20% x 20
    expect(t.rowTotals).toEqual([10, 6, 4]);
    expect(t.colTotals.reduce((a, b) => a + b, 0)).toBe(20);
    expect(t.levelPct).toEqual([20, 25, 25, 15, 5, 10]);
    for (const total of [1, 7, 13, 25, 40]) expect(computeTable([{ objectiveId: 'a', title: 'a', weight: 1 }, { objectiveId: 'b', title: 'b', weight: 2 }, { objectiveId: 'c', title: 'c', weight: 4 }], levels, total).total).toBe(total);
    expect(SPEC_LEVELS.map((l) => l.label)).toEqual(['تذكر', 'فهم', 'تطبيق', 'تحليل', 'تركيب', 'تقويم']);
  });
  it('warnings: cells short of questions, a topic the rounding left empty', () => {
    const topics = [{ objectiveId: 'a', title: 'الأول', weight: 99 }, { objectiveId: 'b', title: 'الثاني', weight: 1 }];
    const t = computeTable(topics, [{ level: 1, weight: 1 }], 3);
    const w = coverageWarnings(topics, [{ level: 1, weight: 1 }], t.cells, [[1], [0]], 'filled');
    expect(w[0]).toBe('«الأول» × تذكر: تمّ 1 من 3');
    expect(w.some((x) => x.includes('«الثاني» لم يحصل على أي سؤال'))).toBe(true);
  });
});

describe('specs and the generator (in-memory database)', () => {
  let mongo: MongoMemoryServer;
  let app: ReturnType<typeof import('../src/app').createApp>;
  let S: typeof import('../src/saudi/spec/spec');
  const PW = 'saudi-spec-test-pw';
  const math = { id: '', role: 'teacher' }; const science = { id: '', role: 'teacher' };
  const topics = [1, 2, 3, 4].map((i) => ({ objectiveId: `CUR-SA-MATH-O${i}`, weight: 1 }));
  const spec = { title: 'اختبار الفترة الثانية: الأعداد الصحيحة', curriculumId: 'CUR-SA-MATH', totalItems: 16, topics, levels };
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
    math.id = await id('noura.alotaibi@riyadh.school.enara.app'); science.id = await id('fahad.alshehri@riyadh.school.enara.app');
    S = await import('../src/saudi/spec/spec');
    app = (await import('../src/app')).createApp();
  }, 120_000);
  afterAll(async () => { delete process.env.LMS_SA_PACK_SCHOOLS; delete process.env.LMS_SA_SPEC_SCHOOLS; await mongoose.disconnect(); await mongo.stop(); });
  beforeEach(() => { gen.calls.length = 0; gen.fail = false; });

  it('options: the teacher\'s subjects with their objectives; preview counts the school\'s questions per cell', async () => {
    const o = await S.specOptions(math, SAUDI_SCHOOL_ID);
    expect(o.subjects.map((s) => s.curriculumId)).toEqual(['CUR-SA-MATH']);
    expect(o.subjects[0].topics).toHaveLength(4);
    const p = await S.previewSpec(math, SAUDI_SCHOOL_ID, spec);
    expect(p.table.total).toBe(16);
    expect(p.available.flat().reduce((a, b) => a + b, 0)).toBe(26); // the end-of-term test (10) and the bank (16)
    await expect(S.previewSpec(science, SAUDI_SCHOOL_ID, spec)).rejects.toThrow(/اختر مادة/);
    await expect(S.previewSpec(math, SAUDI_SCHOOL_ID, { ...spec, totalItems: 0 })).rejects.toThrow(/عدد الأسئلة/);
    await expect(S.previewSpec(math, SAUDI_SCHOOL_ID, { ...spec, topics: [{ objectiveId: 'CUR-SA-SCI-O1', weight: 1 }] })).rejects.toThrow(/هدف غير موجود/);
  });

  it('builds a draft test from the school\'s questions, cell by cell, with a coverage warning for what is missing', async () => {
    const saved = await S.saveSpec(math, SAUDI_SCHOOL_ID, spec);
    const b = await S.buildFromSpec(math, SAUDI_SCHOOL_ID, saved.id);
    expect(b.total).toBe(16);
    expect(b.filled).toBeLessThan(16);
    expect(b.warnings.length).toBeGreaterThan(0);
    expect(b.aiAdded).toBe(0);
    const test = await mongoose.connection.collection('assessments').findOne({ id: b.assessmentId });
    expect(test).toMatchObject({ lifecycle: 'draft', publishedVersion: 0, curriculumId: 'CUR-SA-MATH', institutionId: SAUDI_SCHOOL_ID });
    expect(test!.questions).toHaveLength(b.filled);
    const table = computeTable((await S.getSpec(math, SAUDI_SCHOOL_ID, saved.id)).spec.topics, levels, 16);
    // Every question sits in a cell of the table, and no cell has more than it asks for.
    for (const [i, t] of topics.entries()) for (const [j, l] of levels.entries()) {
      const n = test!.questions.filter((q: any) => q.objectiveIds[0] === t.objectiveId && q.cognitiveLevel === l.level).length;
      expect(n).toBeLessThanOrEqual(table.cells[i][j].items);
      expect(n).toBe(b.filledCells[i][j]);
    }
    // Rebuilding keeps the same draft test.
    const again = await S.buildFromSpec(math, SAUDI_SCHOOL_ID, saved.id);
    expect(again.assessmentId).toBe(b.assessmentId);
    expect(again.filled).toBe(b.filled);
  });

  it('with AI: one draft call per topic still short (mocked), tagged with the cell\'s level; full coverage', async () => {
    const saved = await S.saveSpec(math, SAUDI_SCHOOL_ID, { ...spec, title: 'اختبار بمساعدة الذكاء الاصطناعي' });
    const b = await S.buildFromSpec(math, SAUDI_SCHOOL_ID, saved.id, { useAi: true });
    expect(b.filled).toBe(16);
    expect(b.coveragePct).toBe(100);
    expect(b.warnings).toEqual([]);
    expect(gen.calls.length).toBeGreaterThan(0);
    expect(gen.calls.length).toBeLessThanOrEqual(4);
    expect(gen.calls[0].brief).toMatch(/بالعربية الفصحى/);
    const test = await mongoose.connection.collection('assessments').findOne({ id: b.assessmentId });
    expect(test!.questions.filter((q: any) => q.source === 'ai')).toHaveLength(b.aiAdded);
    gen.fail = true;
    const s2 = await S.saveSpec(math, SAUDI_SCHOOL_ID, { ...spec, title: 'دون نموذج' });
    const b2 = await S.buildFromSpec(math, SAUDI_SCHOOL_ID, s2.id, { useAi: true });
    expect(b2.warnings.some((w) => w.includes('تعذّرت صياغة'))).toBe(true);
  });

  it('routes: 404 unless the spec switch is on for the school', async () => {
    const token = (await request(app).post('/api/auth/login').send({ email: 'noura.alotaibi@riyadh.school.enara.app', password: PW })).body.token;
    process.env.LMS_SA_PACK_SCHOOLS = SAUDI_SCHOOL_ID;
    expect((await request(app).get('/api/sa/spec/options').set('Authorization', `Bearer ${token}`)).status).toBe(404);
    process.env.LMS_SA_SPEC_SCHOOLS = SAUDI_SCHOOL_ID;
    expect((await request(app).get('/api/sa/spec/options').set('Authorization', `Bearer ${token}`)).status).toBe(200);
    const list = await request(app).get('/api/sa/spec').set('Authorization', `Bearer ${token}`);
    expect(list.body.specs.length).toBe(3);
  });
});
