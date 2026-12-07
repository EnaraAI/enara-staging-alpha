import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { lessonCode, subjectCode } from '../src/saudi/curriculum/codes';
import { parseToc } from '../src/saudi/curriculum/curriculum';
import { KT_SUBJECT_SEED } from '../src/data/kt/subjects';
import { SAUDI_SCHOOL_ID } from '../src/maintenance/fullSeed/saudiPlan';

// Saudi pack PR 11: the school's textbook structure. The model is never called: askForJson is mocked.
const ai = vi.hoisted(() => ({ calls: [] as { feature: string; user: string }[], fail: false as false | string }));
vi.mock('../src/services/aiJson', async (orig) => ({
  ...(await orig<typeof import('../src/services/aiJson')>()),
  askForJson: vi.fn(async (p: { feature: string; user: string; validate: (v: unknown) => unknown }) => {
    ai.calls.push({ feature: p.feature, user: p.user });
    if (ai.fail) throw Object.assign(new Error('refused'), { code: ai.fail });
    return { model: 'mock', value: p.validate({ units: [{ title: 'الكسور', lessons: [{ title: 'التهيئة', pageFrom: 8 }, { title: 'جمع الكسور', pageFrom: 10, pageTo: 13 }] }] }) };
  }),
}));

describe('codes and the table-of-contents parser (no model)', () => {
  it('stable ENARA codes, never official-looking', () => {
    expect(subjectCode('الرياضيات')).toBe('MATH');
    expect(subjectCode('لغتي الخالدة')).toBe('ARB');
    expect(subjectCode('مادة جديدة')).toBe(subjectCode('مادة جديدة'));
    expect(lessonCode('MATH', 7, 1, 2, 3)).toBe('ENR-SA.MATH.G7.S1.U2.L3');
  });
  it('reads unit lines and lessons ending with their pages (Arabic-Indic digits too); fills page ends', () => {
    const units = parseToc(['فهرس المحتويات', 'الوحدة الأولى: الأعداد الصحيحة', 'التهيئة ........ ١٠', '1-1 الأعداد الصحيحة ..... 12', '1-2 جمع الأعداد الصحيحة ص 16 - 19', 'الوحدة الثانية: المعادلات', 'الدرس 1: حل المعادلات 24'].join('\n'));
    expect(units).toEqual([
      { title: 'الأعداد الصحيحة', lessons: [{ title: 'التهيئة', pageFrom: 10, pageTo: 11 }, { title: 'الأعداد الصحيحة', pageFrom: 12, pageTo: 15 }, { title: 'جمع الأعداد الصحيحة', pageFrom: 16, pageTo: 19 }] },
      { title: 'المعادلات', lessons: [{ title: 'حل المعادلات', pageFrom: 24, pageTo: 24 }] },
    ]);
  });
  it('reads a table (unit, lesson, first page, last page), skipping the header row', () => {
    const units = parseToc('الوحدة,الدرس,من,إلى\nالمادة,حالات المادة,10,14\nالمادة,التغيرات,15,\nالخلية,تركيب الخلية,22,27');
    expect(units.map((u) => [u.title, u.lessons.map((l) => [l.title, l.pageFrom, l.pageTo])])).toEqual([
      ['المادة', [['حالات المادة', 10, 14], ['التغيرات', 15, 21]]], ['الخلية', [['تركيب الخلية', 22, 27]]],
    ]);
  });
  it('SA-MOE is a knowledge-tracing framework on Arabic, maths and science', () => {
    for (const id of ['ar-l1', 'math', 'sci-physics']) expect(KT_SUBJECT_SEED.find((s) => s.id === id)!.frameworks).toContain('SA-MOE');
  });
});

describe('books (in-memory database)', () => {
  let mongo: MongoMemoryServer;
  let C: typeof import('../src/saudi/curriculum/curriculum');
  const math = { id: '', role: 'teacher' }; const manager = { id: 'mgr', role: 'academic_manager' };
  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    Object.assign(process.env, {
      NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h',
      JWT_ISSUER: 'enara-backend', JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
      CORS_ALLOWED_ORIGINS: 'http://localhost:5173', ENARA_ORCHESTRATOR_URL: 'http://127.0.0.1:9999', ENARA_API_KEY: 'test-orchestrator-key',
      AI_ENGINE_URL: 'http://127.0.0.1:9998', AWS_S3_BUCKET: 'test-bucket', TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false',
      LMS_SA_PACK_SCHOOLS: SAUDI_SCHOOL_ID, LMS_SA_CURRICULUM_SCHOOLS: SAUDI_SCHOOL_ID,
    });
    (await import('../src/config/env')).resetConfigForTests();
    await mongoose.connect(mongo.getUri());
    await (await import('../src/maintenance/fullSeed/run')).runSaudiSeed('saudi-curriculum-test-pw', new Date('2026-11-30T12:00:00Z'));
    math.id = String((await mongoose.connection.collection('users').findOne({ email: 'noura.alotaibi@riyadh.school.enara.app' }))!._id);
    C = await import('../src/saudi/curriculum/curriculum');
  }, 120_000);
  afterAll(async () => { delete process.env.LMS_SA_PACK_SCHOOLS; delete process.env.LMS_SA_CURRICULUM_SCHOOLS; await mongoose.disconnect(); await mongo.stop(); });
  beforeEach(() => { ai.calls.length = 0; ai.fail = false; });

  it('the seed: grade 7, semester 1, maths, science and لغتي الخالدة, confirmed, linked, labelled as a demonstration', async () => {
    const all = await C.listBooks(math, SAUDI_SCHOOL_ID);
    // v13: the trial class's English book (grade 7, semester 2: the MOE book's real units and pages) is the school's fourth book.
    expect(all.books.filter((b) => b.semester === 2).map((b) => [b.subjectName, b.grade, b.status])).toEqual([['اللغة الإنجليزية', 7, 'confirmed']]);
    const list = { ...all, books: all.books.filter((b) => b.semester === 1) };
    expect(list.books.map((b) => b.subjectName).sort()).toEqual(['الرياضيات', 'العلوم', 'لغتي الخالدة'].sort());
    expect(list.books.every((b) => b.grade === 7 && b.semester === 1 && b.status === 'confirmed' && b.source === 'seed')).toBe(true);
    expect(list.codeNote).toMatch(/ليست رموزاً رسمية/);
    const mb = list.books.find((b) => b.subject === 'MATH')!;
    const full = await C.getBook(math, SAUDI_SCHOOL_ID, mb.id);
    expect(full.edition).toMatch(/ليس فهرس الكتاب الرسمي/);
    expect(full.units[0].lessons[0]).toMatchObject({ code: 'ENR-SA.MATH.G7.S1.U1.L1', pageFrom: 10, lessonIds: ['CUR-SA-MATH-L1'] });
    const o = await mongoose.connection.collection('learning_objectives').findOne({ id: 'CUR-SA-MATH-O1' });
    expect(o!.curriculumCodes).toEqual([{ framework: 'SA-MOE', code: expect.stringMatching(/^ENR-SA\.MATH\.G7\.S1\.U1\.L\d$/) }]);
  });

  it('the tutor cites unit, lesson and pages for a linked lesson; nothing when unlinked or switched off', async () => {
    const ref = await C.textbookRef(SAUDI_SCHOOL_ID, 'CUR-SA-MATH-L3');
    expect(ref).toBe('كتاب الرياضيات، الصف الأول المتوسط، الفصل الدراسي الأول، الوحدة 1: الأعداد الصحيحة، الدرس 3: جمع الأعداد الصحيحة، الصفحات 19–23');
    expect(C.textbookLine(ref!)).toMatch(/cite this unit, lesson and page range.*Never quote/);
    expect(await C.textbookRef(SAUDI_SCHOOL_ID, 'nope')).toBeNull();
    process.env.LMS_SA_CURRICULUM_SCHOOLS = '';
    expect(await C.textbookRef(SAUDI_SCHOOL_ID, 'CUR-SA-MATH-L3')).toBeNull();
    process.env.LMS_SA_CURRICULUM_SCHOOLS = SAUDI_SCHOOL_ID;
  });

  it('a draft from a table of contents: the AI (mocked) when asked; the parser on a cap, with the Arabic notice; never saved', async () => {
    const toc = 'الوحدة الأولى: الكسور\nالتهيئة 8\nجمع الكسور 10';
    const a = await C.draftFromToc(math, SAUDI_SCHOOL_ID, { text: toc, useAi: true });
    expect(a).toMatchObject({ draftedBy: 'ai', units: [{ title: 'الكسور', lessons: [{ title: 'التهيئة', pageFrom: 8, pageTo: 9 }, { title: 'جمع الكسور', pageFrom: 10, pageTo: 13 }] }] });
    expect(ai.calls[0].feature).toBe('sa_curriculum_toc');
    ai.fail = 'AI_BUDGET_EXCEEDED';
    const p = await C.draftFromToc(math, SAUDI_SCHOOL_ID, { text: toc, useAi: true });
    expect(p.draftedBy).toBe('parser');
    expect(p.notice).toMatch(/الحدّ اليومي/);
    const q = await C.draftFromToc(math, SAUDI_SCHOOL_ID, { text: toc });
    expect(q).toMatchObject({ draftedBy: 'parser', notice: null });
    expect(ai.calls).toHaveLength(2);
    await expect(C.draftFromToc(manager, SAUDI_SCHOOL_ID, { text: toc })).rejects.toMatchObject({ statusCode: 403 });
  });

  it('save (draft) -> confirm: codes, only the school\'s own lessons linked, one book per grade/semester/subject; confirm tags objectives', async () => {
    const saved = await C.saveBook(math, SAUDI_SCHOOL_ID, { grade: 8, semester: 2, subjectName: 'الرياضيات', edition: 'طبعة 1447هـ', curriculumId: 'CUR-SA-MATH', source: 'toc_parsed',
      units: [{ title: 'الكسور', lessons: [{ title: 'جمع الكسور', pageFrom: 10, lessonIds: ['CUR-SA-MATH-L5', 'CUR-SA-SCI-L1'] }, { title: 'طرح الكسور', pageFrom: 14, pageTo: 17 }] }] });
    expect(saved).toMatchObject({ status: 'draft', source: 'toc_parsed', grade: 8, semester: 2, subject: 'MATH' });
    expect(saved.units[0].lessons[0]).toMatchObject({ code: 'ENR-SA.MATH.G8.S2.U1.L1', pageFrom: 10, pageTo: 13, lessonIds: ['CUR-SA-MATH-L5'] });
    expect(await C.textbookRef(SAUDI_SCHOOL_ID, 'CUR-SA-MATH-L5')).toMatch(/الصف الأول المتوسط/); // the draft is not cited, the seed book is
    const again = await C.saveBook(math, SAUDI_SCHOOL_ID, { grade: 8, semester: 2, subjectName: 'الرياضيات', units: [{ title: 'الكسور', lessons: [{ title: 'جمع الكسور', pageFrom: 10 }] }] });
    expect(again.id).toBe(saved.id);
    await expect(C.saveBook(math, SAUDI_SCHOOL_ID, { grade: 13, semester: 1, subjectName: 'x', units: [] })).rejects.toMatchObject({ statusCode: 400 });
    await expect(C.saveBook(math, SAUDI_SCHOOL_ID, { grade: 8, semester: 1, subjectName: 'الرياضيات', units: [{ title: '', lessons: [] }] })).rejects.toThrow(/بنية الكتاب/);
    await expect(C.saveBook(manager, SAUDI_SCHOOL_ID, { grade: 8, semester: 1, subjectName: 'الرياضيات', units: [] })).rejects.toMatchObject({ statusCode: 403 });
    const relinked = await C.saveBook(math, SAUDI_SCHOOL_ID, { id: saved.id, grade: 8, semester: 2, subjectName: 'الرياضيات', curriculumId: 'CUR-SA-MATH', units: [{ title: 'الكسور', lessons: [{ title: 'جمع الكسور', pageFrom: 10, lessonIds: ['CUR-SA-MATH-L5'] }] }] });
    const c = await C.confirmBook(math, SAUDI_SCHOOL_ID, relinked.id);
    expect(c.status).toBe('confirmed');
    const o = await mongoose.connection.collection('learning_objectives').findOne({ id: 'CUR-SA-MATH-O4' });
    expect(o!.curriculumCodes).toContainEqual({ framework: 'SA-MOE', code: 'ENR-SA.MATH.G8.S2.U1.L1' });
    expect(c.objectivesTagged).toBeGreaterThan(0);
    expect((await C.confirmBook(math, SAUDI_SCHOOL_ID, relinked.id)).objectivesTagged).toBe(0); // once
  });
});
