import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkItem, similarity } from '../src/saudi/nafs/checks';
import { findSubdomain, frameworkFor, NAFS_DISCLAIMER, nafsGradeFor, nafsLevelOf } from '../src/saudi/nafs/framework';
import { SA_NAFS_ITEMS, SAUDI_SCHOOL_ID } from '../src/maintenance/fullSeed/saudiPlan';

// Saudi pack PR 12: NAFS-style practice. The model is never called: askForJson is mocked.
const ai = vi.hoisted(() => ({ calls: [] as { feature: string; user: string }[], fail: false as false | string, reply: null as unknown }));
vi.mock('../src/services/aiJson', async (orig) => ({
  ...(await orig<typeof import('../src/services/aiJson')>()),
  askForJson: vi.fn(async (p: { feature: string; user: string; validate: (v: unknown) => unknown }) => {
    ai.calls.push({ feature: p.feature, user: p.user });
    if (ai.fail) throw Object.assign(new Error('refused'), { code: ai.fail });
    return { model: 'mock', value: p.validate(ai.reply) };
  }),
}));
const good = { stem: 'إذا كانت ص = 3، فما قيمة العبارة 2ص + 4؟', options: ['10', '9', '7', '14'], answerIndex: 0 };

describe('the framework (official domains, 2026) and the free checks', () => {
  it('grades 3, 6 and 9; maths sub-domain codes as published; science only from grade 6; MC with four options', () => {
    expect(frameworkFor(3).map((s) => [s.key, s.questions])).toEqual([['reading', 20], ['math', 20]]);
    expect(frameworkFor(9).map((s) => [s.key, s.questions])).toEqual([['reading', 20], ['math', 25], ['science', 25]]);
    expect(findSubdomain('math', 9, 'measurement_g9')!.subdomain.code).toBe('4-3-3');
    expect(findSubdomain('math', 3, 'probability')).toBeNull();
    expect(findSubdomain('science', 6, 'human_activity')).toBeNull();
    expect([1, 3, 4, 7, 9, 10].map(nafsGradeFor)).toEqual([3, 3, 6, 9, 9, null]);
    expect([1, 2, 3, 4, 6].map((b) => nafsLevelOf(b).label)).toEqual(['المعرفة والفهم', 'المعرفة والفهم', 'التطبيق', 'الاستدلال', 'الاستدلال']);
    expect(NAFS_DISCLAIMER).toBe('تدريب على نمط نافس — ليست أسئلة رسمية');
  });

  it('one correct answer: four distinct options and an answer', () => {
    expect(checkItem(good, 9).ok).toBe(true);
    expect(checkItem({ ...good, options: ['10', '9', '7'] }, 9).problems.join()).toMatch(/أربعة بدائل/);
    expect(checkItem({ ...good, options: ['10', '10', '7', '14'] }, 9).problems.join()).toMatch(/مكررة/);
    expect(checkItem({ ...good, options: ['عشرة', 'عَشَرة', 'سبعة', 'أربعة'] }, 9).problems.join()).toMatch(/مكررة/); // after Arabic normalisation
    expect(checkItem({ ...good, answerIndex: 5 }, 9).problems.join()).toMatch(/إجابة صحيحة/);
  });

  it('distractors, readability, Arabic, and similarity to the official samples', () => {
    expect(checkItem({ ...good, options: ['10', '9', 'كل ما سبق', '14'] }, 9).problems.join()).toMatch(/كل ما سبق/);
    expect(checkItem({ ...good, options: ['القيمة تساوي عشرة لأن ضعف ثلاثة ستة ونضيف إليها أربعة', '9', '7', '14'] }, 9).warnings.join()).toMatch(/أطول بكثير/);
    const long = `${'كلمة '.repeat(40)}؟`;
    expect(checkItem({ ...good, stem: long }, 3).warnings.join()).toMatch(/طويل لهذا الصف/);
    expect(checkItem({ ...good, stem: 'What is the value of 2y + 4 when y = 3?' , options: ['ten', 'nine', 'seven', 'four'] }, 9).problems.join()).toMatch(/بالعربية/);
    const copied = checkItem({ stem: 'ما مرادف كلمة (عابرة)؟', options: ['ثابتة', 'طارئة', 'مضطربة', 'أصيلة'], answerIndex: 1 }, 6);
    expect(copied.problems.join()).toMatch(/سؤال نموذجي رسمي/);
    expect(checkItem(good, 9, [good.stem]).warnings.join()).toMatch(/يشبه سؤالاً آخر/);
    expect(similarity('القراءة غذاء العقل', 'قراءة غذاء العقل')).toBe(1);
  });

  it('the seeded demo items pass the checks', () => {
    for (const it of SA_NAFS_ITEMS) expect(checkItem({ stem: it.stem, options: it.options, answerIndex: it.answer }, 9), it.key).toMatchObject({ ok: true });
  });
});

describe('items, approval, practice test and readiness (in-memory database)', () => {
  let mongo: MongoMemoryServer;
  let N: typeof import('../src/saudi/nafs/nafs');
  const math = { id: '', role: 'teacher' }; const manager = { id: 'mgr', role: 'academic_manager' };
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
    await (await import('../src/maintenance/fullSeed/run')).runSaudiSeed('saudi-nafs-test-pw', new Date('2026-11-30T12:00:00Z'));
    math.id = String((await mongoose.connection.collection('users').findOne({ email: 'noura.alotaibi@riyadh.school.enara.app' }))!._id);
    N = await import('../src/saudi/nafs/nafs');
  }, 120_000);
  afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
  beforeEach(() => { ai.calls.length = 0; ai.fail = false; ai.reply = null; });

  it('AI drafts (mocked): tagged to the domain and Bloom level, checked, saved as drafts; never approved by themselves', async () => {
    ai.reply = { items: [good, { stem: 'ما ناتج 5 × (-2)؟', options: ['-10', '10', '-10', '3'], answerIndex: 0 }] };
    const r = await N.generateItems(math, SAUDI_SCHOOL_ID, { grade: 9, subject: 'math', subdomain: 'expressions', bloom: 3, count: 2 });
    expect(ai.calls[0].feature).toBe('sa_nafs_items');
    expect(ai.calls[0].user).toContain('البنى الجبرية والعبارات الرياضية');
    expect(r.items).toHaveLength(2);
    expect(r.items.every((i) => i.status === 'draft' && i.domain === 'algebra' && i.subdomain === 'expressions' && i.bloom === 3 && i.code === '9-4-2-2')).toBe(true);
    expect(r.items[0].checks.ok).toBe(true);
    expect(r.items[1].checks.ok).toBe(false); // duplicate options
    await expect(N.reviewItem(math, SAUDI_SCHOOL_ID, r.items[1].id, 'approve')).rejects.toThrow(/لا يمكن اعتماد/);
    const ok = await N.reviewItem(math, SAUDI_SCHOOL_ID, r.items[0].id, 'approve');
    expect(ok.status).toBe('approved');
    const edited = await N.saveItem(math, SAUDI_SCHOOL_ID, { grade: 9, subject: 'math', subdomain: 'expressions', bloom: 3, ...good, stem: 'إذا كانت ص = 5، فما قيمة العبارة 2ص + 4؟', options: ['14', '9', '7', '10'] }, ok.id);
    expect(edited.status).toBe('draft'); // an edit needs approval again
    await expect(N.generateItems(manager, SAUDI_SCHOOL_ID, { grade: 9, subject: 'math', subdomain: 'expressions', bloom: 3 })).rejects.toMatchObject({ statusCode: 403 });
  });

  it('a cap reached: no items and the Arabic notice', async () => {
    ai.fail = 'AI_BUDGET_EXCEEDED';
    const r = await N.generateItems(math, SAUDI_SCHOOL_ID, { grade: 9, subject: 'math', subdomain: 'expressions', bloom: 3 });
    expect(r.items).toEqual([]);
    expect(r.notice).toMatch(/الحدّ اليومي/);
  });

  it('a practice test takes approved items only and carries the disclaimer', async () => {
    const drafts = (await N.listItems(math, SAUDI_SCHOOL_ID, { status: 'draft' })).items;
    await expect(N.buildPractice(math, SAUDI_SCHOOL_ID, { itemIds: [drafts[0].id], curriculumId: 'CUR-SA-MATH' })).rejects.toThrow(/المعتمدة/);
    const approved = (await N.listItems(math, SAUDI_SCHOOL_ID, { status: 'approved', grade: 9, subject: 'math' })).items;
    const t = await N.buildPractice(math, SAUDI_SCHOOL_ID, { itemIds: approved.slice(0, 3).map((i) => i.id), curriculumId: 'CUR-SA-MATH' });
    expect(t.title.startsWith(NAFS_DISCLAIMER)).toBe(true);
    const a = await mongoose.connection.collection('assessments').findOne({ id: t.assessmentId });
    expect(a).toMatchObject({ lifecycle: 'draft', assessmentKind: 'practice' });
    expect(a!.questions.map((q: { options: string[] }) => q.options.length)).toEqual([4, 4, 4]);
    await expect(N.buildPractice(math, SAUDI_SCHOOL_ID, { itemIds: [approved[0].id], curriculumId: 'CUR-SA-SCI' })).rejects.toThrow(/موادك/);
  });

  it('readiness per class and per student, by domain (seeded released practice test of 7A)', async () => {
    const r = await N.readiness(math, SAUDI_SCHOOL_ID, { classId: 'CLS-SA-7A-MATH' });
    expect(r.disclaimer).toBe(NAFS_DISCLAIMER);
    expect(r.note).toMatch(/قيم افتراضية من إنارة/);
    expect(r.domains.map((d) => d.label).sort()).toEqual(['الأعداد والعمليات عليها', 'الجبر والتحليل', 'الهندسة والقياس', 'البيانات والاحتمالات'].sort());
    expect(r.students).toHaveLength(12);
    const numbers = r.domains.find((d) => d.key === 'math:numbers')!.key;
    const cls = r.classReadiness.find((c) => c.domain === numbers)!;
    expect(cls.answered).toBe(36); // 12 learners x 3 items
    expect(['ready', 'near', 'support']).toContain(cls.level);
    const geo = r.students[0].domains.find((d) => d.domain === 'math:geometry')!;
    expect(geo).toMatchObject({ answered: 1, level: null, label: 'بيانات غير كافية' }); // one item: not rated
    const other = await N.readiness({ id: String((await mongoose.connection.collection('users').findOne({ email: 'fahad.alshehri@riyadh.school.enara.app' }))!._id), role: 'teacher' }, SAUDI_SCHOOL_ID, {});
    expect(other.students).toHaveLength(0); // the science teacher has no NAFS practice
  });
});
