import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import request from 'supertest';
import readXlsxFile from 'read-excel-file/node';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultSaConfig } from '../src/saudi/config';
import { detectHeader, fieldOfHeader, fieldsFor } from '../src/saudi/import/headers';
import { normaliseArabic, normaliseName } from '../src/saudi/import/normalize';
import { classMatches, gradeValue } from '../src/saudi/import/importer';
import { readSheets } from '../src/saudi/import/parse';
import { SAUDI_SCHOOL_ID } from '../src/maintenance/fullSeed/saudiPlan';

// Saudi pack PR 1: Noor / Madrasati import. Fixture files: test/fixtures/saudi (generate.ts writes them; made up, in the shapes
// such exports are described to have, since the real headers could not be verified).
const FIX = path.join(__dirname, 'fixtures', 'saudi');
const file = (n: string) => fs.readFileSync(path.join(FIX, n));
const b64 = (n: string) => file(n).toString('base64');
const fields = fieldsFor(defaultSaConfig());
const NATIONAL_IDS = /10938475\d\d/;

describe('Arabic normalisation', () => {
  it('diacritics, alef forms, ة/ه, ى/ي, ال and عبد الله', () => {
    expect(normaliseArabic('رَاكان')).toBe('راكان');
    expect(normaliseArabic('أسامة إبراهيم آل')).toBe('اسامه ابراهيم ال');
    expect(normaliseName('رَاكان عبد العزيز ماجد السبيعى')).toBe(normaliseName('راكان عبدالعزيز ماجد السبيعي'));
    expect(normaliseName('اسامه محمد انس زهراني')).toBe(normaliseName('أسامة محمد أنس الزهراني'));
    expect(normaliseArabic('٤٤٧٠٠١٥')).toBe('4470015');
    expect(gradeValue('٧٢')).toBe(72);
    expect(gradeValue('55,5')).toBe(55.5);
    expect(gradeValue('غ')).toBeNaN();
    expect(gradeValue('')).toBeNull();
  });
  it('class matching: every word of the class name, 1/2 as أ/ب', () => {
    expect(classMatches('الأول المتوسط', 'أ', 'الأول المتوسط (أ)')).toBe(true);
    expect(classMatches('الصف الأول المتوسط', '1', 'الأول المتوسط (أ)')).toBe(true);
    expect(classMatches('الأول المتوسط', 'ب', 'الأول المتوسط (أ)')).toBe(false);
    expect(classMatches('', '', 'الأول المتوسط (أ)')).toBe(false);
  });
});

describe('header detection (Arabic synonyms, merged header rows)', () => {
  it('finds the two-row header under the title rows of a Noor sheet', async () => {
    const [sheet] = await readSheets(file('noor-math-7a.xlsx'), 'noor-math-7a.xlsx');
    const g = detectHeader(sheet.rows, fields)!;
    expect(g.headerRows).toEqual([3, 4]);
    expect(g.fields).toEqual([null, 'studentName', 'nationalId', 'grade', 'section', 'component:performance', 'component:written', 'component:final', 'total', 'absence']);
  });
  it('a CSV with a BOM and the second sheet of a workbook', async () => {
    const [csv] = await readSheets(file('madrasati-science-7b.csv'), 'x.csv');
    expect(detectHeader(csv.rows, fields)!.fields).toEqual(['studentName', 'schoolNumber', 'grade', 'section', 'subject', 'total']);
    const sheets = await readSheets(file('noor-two-sheets.xlsx'), 'x.xlsx');
    expect(sheets.map((s) => s.name)).toEqual(['تعليمات', 'الدرجات']);
    expect(detectHeader(sheets[0].rows, fields)).toBeNull();
    expect(detectHeader(sheets[1].rows, fields)!.fields).toEqual(['schoolNumber', 'studentName', 'component:final', 'total']);
  });
  it('الفصل is the class, الفصل الدراسي the semester', () => {
    expect(fieldOfHeader('الفصل', fields)).toBe('section');
    expect(fieldOfHeader('الفصل الدراسي', fields)).toBe('semester');
    expect(fieldOfHeader('السجل المدني', fields)).toBe('nationalId');
    expect(fieldOfHeader('درجة المشاركة', fields)).toBe('component:performance');
  });
});

describe('preview, import and export (in-memory database)', () => {
  let mongo: MongoMemoryServer;
  let app: ReturnType<typeof import('../src/app').createApp>;
  let imp: typeof import('../src/saudi/import/importer');
  const PW = 'saudi-import-test-pw';
  const admin = { id: '', role: 'admin' };
  const base = { source: 'noor', subject: 'الرياضيات', semester: 'الفصل الدراسي الأول' };
  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    Object.assign(process.env, {
      NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h',
      JWT_ISSUER: 'enara-backend', JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
      CORS_ALLOWED_ORIGINS: 'http://localhost:5173', ENARA_ORCHESTRATOR_URL: 'http://127.0.0.1:9999', ENARA_API_KEY: 'test-orchestrator-key',
      AI_ENGINE_URL: 'http://127.0.0.1:9998', AWS_S3_BUCKET: 'test-bucket', TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false', GRADE_LEDGER_ENABLED: 'true',
    });
    (await import('../src/config/env')).resetConfigForTests();
    await mongoose.connect(mongo.getUri());
    await (await import('../src/maintenance/fullSeed/run')).runSaudiSeed(PW, new Date('2026-11-30T12:00:00Z'));
    admin.id = String((await mongoose.connection.collection('users').findOne({ email: 'admin@riyadh.school.enara.app' }))!._id);
    imp = await import('../src/saudi/import/importer');
    app = (await import('../src/app')).createApp();
  }, 120_000);
  afterAll(async () => { delete process.env.LMS_SA_PACK_SCHOOLS; delete process.env.LMS_SA_IMPORT_SCHOOLS; await mongoose.disconnect(); await mongo.stop(); });

  it('the dry run: matched by name and class, why the others are not; no national id comes back; nothing written', async () => {
    const before = await mongoose.connection.collection('grade_ledger').countDocuments();
    const p = await imp.previewImport(admin, SAUDI_SCHOOL_ID, { ...base, file: b64('noor-math-7a.xlsx'), fileName: 'noor-math-7a.xlsx' });
    expect(p.counts).toEqual({ rows: 9, matched: 6, unmatched: 2, skipped: 1 });
    const by = (n: string) => p.rows.find((r) => r.fileName?.startsWith(n))!;
    expect(by('رَاكان')).toMatchObject({ status: 'imported', matchedBy: 'name_class', studentId: 'STU-SA-001' });
    expect(by('زياد')).toMatchObject({ status: 'imported', studentId: 'STU-SA-002' }); // first and family name
    expect(by('اسامه')).toMatchObject({ status: 'imported', studentId: 'STU-SA-007' });
    expect(by('ناصر')).toMatchObject({ status: 'skipped', reason: expect.stringContaining('قيمة غير صالحة') });
    expect(by('مهند')).toMatchObject({ status: 'unmatched', reason: expect.stringContaining('لم يُعثر') });
    expect(p.rows.filter((r) => r.fileName?.startsWith('عمر')).map((r) => r.status)).toEqual(['imported', 'unmatched']);
    expect(by('رَاكان').values).toEqual({ 'component:performance': 38, 'component:written': 18, 'component:final': 36, total: 92, absence: 0 });
    expect(p.columns.find((c) => c.index === 2)).toMatchObject({ field: 'nationalId' });
    expect(JSON.stringify(p)).not.toMatch(NATIONAL_IDS);
    expect(await mongoose.connection.collection('grade_ledger').countDocuments()).toBe(before);
    expect(await mongoose.connection.collection('sa_imports').countDocuments()).toBe(0);
  });

  it('the import: external grades in the ledger (source noor), not KT evidence; again = unchanged; no national id anywhere', async () => {
    const kt = async () => ({ ev: await mongoose.connection.collection('learningevents').countDocuments(), evid: await mongoose.connection.collection('learningevidences').countDocuments(), kt: await mongoose.connection.collection('kt_ledger').countDocuments() });
    const k0 = await kt();
    const out = await imp.confirmImport(admin, SAUDI_SCHOOL_ID, { ...base, file: b64('noor-math-7a.xlsx'), fileName: 'noor-math-7a.xlsx' });
    expect(out.counts).toMatchObject({ rows: 9, matched: 6, unmatched: 2, ledgerEntries: 24, unchanged: 0 });
    const entries = await mongoose.connection.collection('grade_ledger').find({ reason: 'external_import' }).toArray();
    expect(entries).toHaveLength(24);
    expect(entries.every((e) => e.source === 'noor' && e.external?.importId === out.importId && e.attemptId.startsWith('ext:noor:'))).toBe(true);
    const r1 = entries.find((e) => e.studentId === 'STU-SA-001' && e.questionId === 'final')!;
    expect(r1).toMatchObject({ from: null, to: { points: 36, maxPoints: 40, percent: 90 }, external: { component: 'final', label: 'اختبار نهاية الفترة' } });
    expect(await kt()).toEqual(k0);
    const again = await imp.confirmImport(admin, SAUDI_SCHOOL_ID, { ...base, file: b64('noor-math-7a.xlsx'), fileName: 'noor-math-7a.xlsx' });
    expect(again.counts).toMatchObject({ matched: 6, ledgerEntries: 0, unchanged: 6 });
    // Nothing anywhere in the database holds a national id from the file, not even the import record.
    for (const c of await mongoose.connection.db!.listCollections().toArray()) {
      const dump = JSON.stringify(await mongoose.connection.collection(c.name).find({}).toArray());
      expect(dump, c.name).not.toMatch(NATIONAL_IDS);
    }
  });

  it('Madrasati CSV: school numbers (Arabic digits too), other subjects skipped; a changed mark is one new entry from -> to', async () => {
    const m = { source: 'madrasati', subject: 'العلوم', semester: 'الفصل الدراسي الأول', fileName: 'm.csv' };
    const p = await imp.previewImport(admin, SAUDI_SCHOOL_ID, { ...m, file: b64('madrasati-science-7b.csv') });
    expect(p.counts).toEqual({ rows: 5, matched: 3, unmatched: 1, skipped: 1 });
    expect(p.rows.filter((r) => r.status === 'imported').map((r) => [r.studentId, r.matchedBy, r.values.total])).toEqual([['STU-SA-014', 'school_number', 88], ['STU-SA-015', 'school_number', 72], ['STU-SA-016', 'school_number', 55.5]]);
    await imp.confirmImport(admin, SAUDI_SCHOOL_ID, { ...m, file: b64('madrasati-science-7b.csv') });
    const changed = Buffer.from(file('madrasati-science-7b.csv').toString('utf8').replace(',88', ',91')).toString('base64');
    const out = await imp.confirmImport(admin, SAUDI_SCHOOL_ID, { ...m, file: changed });
    expect(out.counts).toMatchObject({ ledgerEntries: 1, unchanged: 2 });
    const last = await mongoose.connection.collection('grade_ledger').find({ studentId: 'STU-SA-014', source: 'madrasati' }).sort({ at: -1, _id: -1 }).limit(1).next();
    expect(last).toMatchObject({ questionId: 'total', from: { points: 88 }, to: { points: 91 } });
  });

  it('the mapping screen: a column changed or ignored; a field on two columns is refused; the sheet with a header is used', async () => {
    const p = await imp.previewImport(admin, SAUDI_SCHOOL_ID, { ...base, file: b64('noor-two-sheets.xlsx'), fileName: 'two.xlsx' });
    expect(p.sheet).toBe('الدرجات');
    expect(p.counts.matched).toBe(2);
    const ignored = await imp.previewImport(admin, SAUDI_SCHOOL_ID, { ...base, file: b64('noor-two-sheets.xlsx'), mapping: { 2: '' } });
    expect(ignored.rows[0].values).toEqual({ total: 80 });
    await expect(imp.previewImport(admin, SAUDI_SCHOOL_ID, { ...base, file: b64('noor-two-sheets.xlsx'), mapping: { 2: 'total' } })).rejects.toThrow(/أكثر من عمود/);
    await expect(imp.previewImport(admin, SAUDI_SCHOOL_ID, { ...base, file: b64('noor-two-sheets.xlsx'), mapping: { 9: 'total' } })).rejects.toThrow(/عمود غير موجود/);
    const none = await imp.previewImport(admin, SAUDI_SCHOOL_ID, { ...base, file: b64('noor-two-sheets.xlsx'), mapping: { 0: '', 1: '' } });
    expect(none.mappingProblems[0]).toMatch(/اسم الطالب أو رقم الطالب/);
  });

  it('a teacher matches only the learners of the classes they teach', async () => {
    const t = await mongoose.connection.collection('users').insertOne({ email: 'new.teacher@riyadh.school.enara.app', role: 'teacher', name: 'معلم جديد', institutionId: SAUDI_SCHOOL_ID, status: 'active', password: 'x' });
    const p = await imp.previewImport({ id: String(t.insertedId), role: 'teacher' }, SAUDI_SCHOOL_ID, { ...base, file: b64('noor-math-7a.xlsx') });
    expect(p.counts.matched).toBe(0);
  });

  it('export: the same column layout, the ledger values, the national id column empty', async () => {
    const list = await imp.listImports(admin, SAUDI_SCHOOL_ID);
    const noor = list.imports.find((i) => i.source === 'noor')!;
    const x = await imp.exportImport(admin, SAUDI_SCHOOL_ID, noor.id);
    const [sheet] = await readXlsxFile(x.body);
    const rows = sheet.data as unknown[][];
    expect(rows[0].slice(0, 6)).toEqual(['م', 'اسم الطالب', 'رقم الهوية', 'الصف', 'الفصل', 'الدرجات']);
    expect(rows[1].slice(5, 8)).toEqual(['المهام الأدائية والمشاركة', 'تقويمات تحريرية', 'اختبار نهاية الفترة']);
    const data = rows.slice(2);
    expect(data).toHaveLength(7); // the 6 imported learners and the skipped one with a bad mark (matched, nothing imported)
    const rakan = data.find((r) => String(r[1]).startsWith('راكان'))!;
    expect([rakan[2], rakan[5], rakan[6], rakan[7], rakan[8]]).toEqual([null, 38, 18, 36, 92]);
    expect(data.every((r) => r[2] === null)).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(NATIONAL_IDS);
  });

  it('routes: 404 unless the import switch is on for the school; preview over HTTP as a teacher', async () => {
    const token = (await request(app).post('/api/auth/login').send({ email: 'noura.alotaibi@riyadh.school.enara.app', password: PW })).body.token;
    process.env.LMS_SA_PACK_SCHOOLS = SAUDI_SCHOOL_ID;
    const send = () => request(app).post('/api/sa/import/preview').set('Authorization', `Bearer ${token}`).send({ ...base, file: b64('noor-math-7a.xlsx'), fileName: 'n.xlsx' });
    expect((await send()).status).toBe(404);
    process.env.LMS_SA_IMPORT_SCHOOLS = SAUDI_SCHOOL_ID;
    const ok = await send();
    expect(ok.status).toBe(200);
    expect(ok.body.counts.matched).toBe(6);
    const exp = await request(app).get(`/api/sa/import/${(await imp.listImports(admin, SAUDI_SCHOOL_ID)).imports[0].id}/export`).set('Authorization', `Bearer ${token}`);
    expect(exp.status).toBe(404); // a teacher sees only their own imports
  });
});
