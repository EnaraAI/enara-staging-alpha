import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultSaConfig, DEFAULT_BEHAVIOUR, validateSaConfig } from '../src/saudi/config';
import { behaviourMark, BEHAVIOUR_TYPES, checkComment } from '../src/saudi/behaviour/notes';
import { buildSaudiPlan, SAUDI_SCHOOL_ID } from '../src/maintenance/fullSeed/saudiPlan';
import { riyadhDay } from '../src/saudi/day';

// Saudi pack PR 6: behaviour notes, the behaviour mark and the periodic report.
describe('the rules (pure)', () => {
  it('seeded notes are dated on the Riyadh day, so late at night (after 9 PM UTC) every one is still inside the 30-day window', () => {
    const DAY = 86_400_000;
    for (const iso of ['2026-12-10T21:10:00Z', '2026-12-10T23:59:00Z', '2026-12-11T00:30:00Z', '2026-12-13T22:00:00Z', '2026-12-14T10:00:00Z']) {
      const now = new Date(iso); const to = riyadhDay(now); const from = riyadhDay(new Date(Date.parse(`${to}T12:00:00Z`) - 29 * DAY));
      const notes = buildSaudiPlan(now).docs.filter((d) => d.model === 'SaBehaviourNote');
      expect(notes.length).toBeGreaterThan(0);
      for (const n of notes) {
        expect(n.doc.date, iso).toBe(riyadhDay(n.doc.createdAt as Date));
        expect((n.doc.date as string) >= from && (n.doc.date as string) <= to, `${iso}: ${n.doc.date} outside ${from}..${to}`).toBe(true);
      }
    }
  });
  it('a fixed list: positive and needs follow-up, each with an area', () => {
    expect(BEHAVIOUR_TYPES.filter((t) => t.kind === 'positive').length).toBeGreaterThanOrEqual(4);
    expect(new Set(BEHAVIOUR_TYPES.map((t) => t.area))).toEqual(new Set(['المشاركة', 'الانضباط', 'التعاون', 'الواجبات', 'المبادرة', 'الاحترام']));
  });
  it('comments: short, and never about health, family or contact details', () => {
    expect(checkComment('  شارك في حل مسألة على السبورة ')).toBe('شارك في حل مسألة على السبورة');
    expect(checkComment('')).toBeUndefined();
    for (const bad of ['الطالب مريض هذا الأسبوع', 'مشاكل في الأسرة', 'والده مسافر', 'يأخذ دواء', 'is sick today', 'call 0501234567', 'see https://x.y', 'x'.repeat(141), 'أمه لم تحضر']) expect(() => checkComment(bad), bad).toThrow();
    for (const ok of ['تأهل لمسابقة الرياضيات', 'أتقن المهارة بسهولة', 'He shows great skill', 'ساعد زميله في المدينة']) expect(checkComment(ok), ok).toBe(ok);
  });
  it('the mark: 80 + 20 by default (editable; unverified source); follow-ups take off, positives add up to the maximum', () => {
    expect(defaultSaConfig().behaviour).toMatchObject({ baseMax: 80, distinguishedMax: 20 });
    const s = DEFAULT_BEHAVIOUR;
    expect(behaviourMark([], s)).toMatchObject({ mark: 80, max: 100 });
    expect(behaviourMark([{ kind: 'positive' }, { kind: 'positive' }, { kind: 'followUp' }], s)).toMatchObject({ base: 78, distinguished: 4, mark: 82 });
    expect(behaviourMark(Array(20).fill({ kind: 'positive' }), s).distinguished).toBe(20);
    expect(behaviourMark(Array(50).fill({ kind: 'followUp' }), s).base).toBe(0);
    const old = JSON.parse(JSON.stringify(defaultSaConfig())); delete old.behaviour;
    expect(validateSaConfig(old).behaviour.baseMax).toBe(80);
    expect(() => validateSaConfig({ ...defaultSaConfig(), behaviour: { ...DEFAULT_BEHAVIOUR, counsellorIds: ['bad id!'] } })).toThrow();
  });
});

describe('notes and reports (in-memory database)', () => {
  let mongo: MongoMemoryServer;
  let app: ReturnType<typeof import('../src/app').createApp>;
  let B: typeof import('../src/saudi/behaviour/notes');
  const PW = 'saudi-behaviour-test-pw';
  const math = { id: '', role: 'teacher' }; const arabic = { id: '', role: 'teacher' }; const admin = { id: '', role: 'admin' }; const outsider = { id: '', role: 'teacher' };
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
    math.id = await id('noura.alotaibi@riyadh.school.enara.app'); arabic.id = await id('sara.aldosari@riyadh.school.enara.app'); admin.id = await id('admin@riyadh.school.enara.app');
    outsider.id = String((await mongoose.connection.collection('users').insertOne({ email: 'new.t@riyadh.school.enara.app', role: 'teacher', name: 'معلم جديد', institutionId: SAUDI_SCHOOL_ID, status: 'active', password: 'x' })).insertedId);
    // The Saudi school comes with a few notes per learner (seed v5); clear those of the two learners this test counts.
    expect(await mongoose.connection.collection('sa_behaviour_notes').countDocuments({ institutionId: SAUDI_SCHOOL_ID })).toBe(24 * 3);
    await mongoose.connection.collection('sa_behaviour_notes').deleteMany({ studentId: { $in: ['STU-SA-001', 'STU-SA-002'] } });
    B = await import('../src/saudi/behaviour/notes');
    app = (await import('../src/app')).createApp();
  }, 120_000);
  afterAll(async () => { for (const k of ['LMS_SA_PACK_SCHOOLS', 'LMS_SA_BEHAVIOUR_SCHOOLS', 'LMS_SA_PARENTS_SCHOOLS']) delete process.env[k]; await mongoose.disconnect(); await mongo.stop(); });

  it('a teacher notes the learners of their classes only, from the list; the comment is checked', async () => {
    const n = await B.addNote(math, SAUDI_SCHOOL_ID, { studentId: 'STU-SA-001', type: 'participation', comment: 'حل المسألة الصعبة' });
    expect(n).toMatchObject({ kind: 'positive', label: 'مشاركة فاعلة في الحصة' });
    await B.addNote(math, SAUDI_SCHOOL_ID, { studentId: 'STU-SA-001', type: 'homework_missing' });
    await B.addNote(arabic, SAUDI_SCHOOL_ID, { studentId: 'STU-SA-001', type: 'cooperation' });
    await expect(B.addNote(math, SAUDI_SCHOOL_ID, { studentId: 'STU-SA-025', type: 'respect' })).rejects.toMatchObject({ statusCode: 404 }); // grade 2: not her class
    await expect(B.addNote(outsider, SAUDI_SCHOOL_ID, { studentId: 'STU-SA-001', type: 'respect' })).rejects.toMatchObject({ statusCode: 404 });
    await expect(B.addNote(math, SAUDI_SCHOOL_ID, { studentId: 'STU-SA-001', type: 'free_text' })).rejects.toMatchObject({ statusCode: 400 });
    await expect(B.addNote(math, SAUDI_SCHOOL_ID, { studentId: 'STU-SA-001', type: 'late', comment: 'بسبب مرض والدته' })).rejects.toThrow(/الصحة أو الأسرة/);
    const s = await B.studentBehaviour(math, SAUDI_SCHOOL_ID, 'STU-SA-001', {});
    expect(s.mark).toMatchObject({ positive: 2, followUp: 1, base: 78, distinguished: 4, mark: 82, max: 100 });
    expect(s.notes.filter((x) => x.mine)).toHaveLength(2);
  });

  it('the periodic report: principal and named counsellors see the school; a teacher only their classes; others nothing', async () => {
    const all = await B.periodicReport(admin, SAUDI_SCHOOL_ID, {});
    expect(all.wholeSchool).toBe(true);
    expect(all.rows).toHaveLength(33); // with v13's test learner (trial class 7T)
    const r1 = all.rows.find((r) => r.id === 'STU-SA-001')!;
    expect(r1.behaviour.mark).toBe(82);
    expect(r1.academic.tests).toBe(4); // 3 end-of-term tests + the NAFS-style practice (PR 12)
    expect(r1.academic.level).toBeTruthy();
    expect((await B.periodicReport(math, SAUDI_SCHOOL_ID, {})).rows).toHaveLength(24);
    expect((await B.periodicReport({ id: 'x', role: 'academic_manager' }, SAUDI_SCHOOL_ID, {})).rows).toHaveLength(0);
    // The admin names the maths teacher as student counsellor: she then sees the whole school.
    const { saveSaConfig, loadSaConfig } = await import('../src/saudi/config');
    const { config } = await loadSaConfig(SAUDI_SCHOOL_ID);
    await saveSaConfig(SAUDI_SCHOOL_ID, { ...config, behaviour: { ...config.behaviour, counsellorIds: [math.id] } }, admin.id);
    const c = await B.periodicReport(math, SAUDI_SCHOOL_ID, {});
    expect(c.wholeSchool).toBe(true);
    expect(c.rows).toHaveLength(33);
  });

  it('take-backs: the author within a day, the principal any time; not another teacher', async () => {
    const n = await B.addNote(math, SAUDI_SCHOOL_ID, { studentId: 'STU-SA-002', type: 'late' });
    await expect(B.deleteNote(arabic, SAUDI_SCHOOL_ID, n.id)).rejects.toMatchObject({ statusCode: 403 });
    expect(await B.deleteNote(math, SAUDI_SCHOOL_ID, n.id)).toMatchObject({ deleted: true });
  });

  it('the parent report shows behaviour only when the switch is on; routes 404 while off', async () => {
    const { buildReport } = await import('../src/saudi/parentReport/report');
    expect((await buildReport(SAUDI_SCHOOL_ID, 'STU-SA-001')).behaviour).toBeNull();
    process.env.LMS_SA_PACK_SCHOOLS = SAUDI_SCHOOL_ID;
    const token = (await request(app).post('/api/auth/login').send({ email: 'noura.alotaibi@riyadh.school.enara.app', password: PW })).body.token;
    expect((await request(app).get('/api/sa/behaviour/catalog').set('Authorization', `Bearer ${token}`)).status).toBe(404);
    process.env.LMS_SA_BEHAVIOUR_SCHOOLS = SAUDI_SCHOOL_ID;
    expect((await request(app).get('/api/sa/behaviour/catalog').set('Authorization', `Bearer ${token}`)).status).toBe(200);
    expect((await buildReport(SAUDI_SCHOOL_ID, 'STU-SA-001')).behaviour).toMatchObject({ positive: 2, followUp: 1, mark: 82, max: 100, highlights: expect.arrayContaining(['مشاركة فاعلة في الحصة']) });
  });

  it('the parent report window ends on the Riyadh day: a note at 21:30 UTC (already tomorrow in Riyadh) is in that day\'s report', async () => {
    const { buildReport } = await import('../src/saudi/parentReport/report');
    const { riyadhDay } = await import('../src/saudi/day');
    const now = new Date(); now.setUTCHours(21, 30, 0, 0);
    const day = riyadhDay(now);
    expect(day).not.toBe(now.toISOString().slice(0, 10)); // the boundary: Riyadh is a day ahead of UTC here
    await mongoose.connection.collection('sa_behaviour_notes').insertOne({ id: 'sab_boundary', institutionId: SAUDI_SCHOOL_ID, studentId: 'STU-SA-002', teacherId: math.id, kind: 'positive', type: 'participation', date: day, createdAt: now, updatedAt: now });
    const r = await buildReport(SAUDI_SCHOOL_ID, 'STU-SA-002', now);
    expect(r.period.to).toBe(day);
    expect(r.behaviour).toMatchObject({ positive: 1, highlights: expect.arrayContaining(['مشاركة فاعلة في الحصة']) });
  });
});
