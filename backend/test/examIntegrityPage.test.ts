import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Exam integrity, step 3 (docs/lms/ANTI_CHEAT.md "The exam integrity page"): GET /api/exam-integrity/flags and
// POST /api/exam-integrity/flags/:id/review through the real app on a real local MongoDB. Who sees which flag (the director: the
// whole school; a teacher: their classes' assignments and the self-paced tests their classes may see), the filters, the review
// buttons, and everyone else refused.

let mongo: MongoMemoryServer;
let app: ReturnType<typeof import('../src/app').createApp>;
const auth: Record<string, string> = {};
const ids: Record<string, string> = {};
const SCHOOL = 'EI3-SCHOOL';
const OFF = 'EI3-OFF';

const flag = (id: string, over: Record<string, unknown>) => ({
  institutionId: SCHOOL, attemptId: `ATT-${id}`, assessmentId: 'A-M', assessmentTitle: 'Fractions quiz', subject: 'Maths', source: 'rules', type: 'paste', strength: 'low',
  reason: { ar: `سبب ${id}`, en: `Reason ${id}` }, evidence: { n: 1 }, detectorVersion: 'rules-v1', ...over,
});
const get = (who: string, q = '') => request(app).get(`/api/exam-integrity/flags${q}`).set('Authorization', auth[who]);
const review = (who: string, id: string, body: unknown) => request(app).post(`/api/exam-integrity/flags/${id}/review`).set('Authorization', auth[who]).send(body as object);
const types = (res: request.Response) => (res.body.flags as { attemptId: string }[]).map((f) => f.attemptId.replace('ATT-', '')).sort();

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  Object.assign(process.env, {
    NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h',
    JWT_ISSUER: 'enara-backend', JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
    CORS_ALLOWED_ORIGINS: 'http://localhost:5173', ENARA_ORCHESTRATOR_URL: 'http://127.0.0.1:9999', ENARA_API_KEY: 'test-orchestrator-key',
    AI_ENGINE_URL: 'http://127.0.0.1:9998', AWS_S3_BUCKET: '', TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false', ANTHROPIC_API_KEY: '', CRON_SECRET: 'test-cron-secret-32-characters-min',
    API_RATE_LIMIT_MAX: '100000', LMS_EXAM_INTEGRITY_SCHOOLS: SCHOOL,
  });
  (await import('../src/config/env')).resetConfigForTests();
  await mongoose.connect(mongo.getUri());
  const { User } = await import('../src/models/User');
  const { signAccessToken } = await import('../src/auth/jwt');
  const people: [string, string, string][] = [
    ['director', 'admin', SCHOOL], ['maths', 'teacher', SCHOOL], ['science', 'teacher', SCHOOL], ['idle', 'teacher', SCHOOL],
    ['student', 'student', SCHOOL], ['parent', 'parent', SCHOOL], ['manager', 'academic_manager', SCHOOL], ['otherDirector', 'admin', OFF],
  ];
  for (const [key, role, school] of people) {
    const u = await User.create({ email: `${key}@ei3.test`, password: 'x', role, name: `Ms ${key}`, status: 'active', institutionId: school, ...(role === 'student' ? { studentId: 'S1' } : {}) });
    ids[key] = u._id.toString();
    auth[key] = `Bearer ${signAccessToken({ id: ids[key], email: u.email, role: u.role, institutionId: u.institutionId, studentId: u.studentId } as never)}`;
  }
  const db = mongoose.connection.db!;
  await db.collection('courseinstances').insertMany([
    { id: 'C-MATH', courseId: 'MATH', courseName: 'Maths 7A', institutionId: SCHOOL, academicYear: '2026', batchId: 'B7', curriculumId: 'CUR-M', instructorIds: [ids.maths] },
    { id: 'C-SCI', courseId: 'SCI', courseName: 'Science 7A', institutionId: SCHOOL, academicYear: '2026', batchId: 'B7', curriculumId: 'CUR-S', instructorIds: [ids.science] },
    { id: 'C-MATH-8', courseId: 'MATH', courseName: 'Maths 8A', institutionId: SCHOOL, academicYear: '2026', batchId: 'B8', curriculumId: 'CUR-M', instructorIds: [] },
  ]);
  await db.collection('students').insertMany([
    { id: 'S1', name: 'Sara One', email: 's1@ei3.test', institutionId: SCHOOL, batchId: 'B7' },
    { id: 'S2', name: 'Huda Two', email: 's2@ei3.test', institutionId: SCHOOL, batchId: 'B7' },
    { id: 'S3', name: 'Lina Three', email: 's3@ei3.test', institutionId: SCHOOL, batchId: 'B8' },
  ]);
  await db.collection('assessments').insertMany([
    { id: 'A-M', title: 'Fractions quiz', subject: 'Maths', institutionId: SCHOOL, curriculumId: 'CUR-M', createdBy: 'someone-else' },
    { id: 'A-S', title: 'Cells quiz', subject: 'Science', institutionId: SCHOOL, curriculumId: 'CUR-S', createdBy: 'someone-else' },
    { id: 'A-OWN', title: 'Own practice', subject: 'Science', institutionId: SCHOOL, createdBy: ids.science },
  ]);
  const { raiseFlag } = await import('../src/examIntegrity/flagStore');
  const t = (m: number) => new Date(Date.UTC(2026, 11, 14, 9, m));
  const rows = [
    flag('F1', { studentId: 'S1', assignmentId: 'AS-1', classId: 'C-MATH', type: 'paste', strength: 'high' }),
    flag('F2', { studentId: 'S2', assignmentId: 'AS-2', classId: 'C-SCI', assessmentId: 'A-S', assessmentTitle: 'Cells quiz', type: 'tab_leave', strength: 'low' }),
    flag('F3', { studentId: 'S1', type: 'score_jump', strength: 'medium' }), // self-paced maths: the maths teacher's
    flag('F4', { studentId: 'S2', assessmentId: 'A-OWN', assessmentTitle: 'Own practice', type: 'speed', strength: 'low' }), // the science teacher's own test
    flag('F5', { studentId: 'S3', type: 'weak_but_correct', strength: 'medium' }), // group 8: no teacher of ours
    flag('F6', { studentId: 'S1', assignmentId: 'AS-1', classId: 'C-MATH', type: 'speed', route: 'signal_only' }), // never on the page
    flag('F7', { studentId: 'S1', classId: 'C-MATH', type: 'weak_but_correct', route: 'trigger_confirmation' }), // never on the page
    flag('F8', { institutionId: OFF, studentId: 'X1', classId: 'C-X', type: 'paste' }), // another school
  ];
  for (const [i, r] of rows.entries()) {
    await raiseFlag(r as never);
    await db.collection('exam_integrity_flags').updateOne({ attemptId: r.attemptId }, { $set: { createdAt: t(i) } });
  }
  app = (await import('../src/app')).createApp();
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

describe('GET /api/exam-integrity/flags', () => {
  it('the director sees every staff flag of the school, newest first, with names, filters and counts', async () => {
    const res = await get('director');
    expect(res.status).toBe(200);
    expect(res.body.scope).toBe('school');
    expect((res.body.flags as { attemptId: string }[]).map((f) => f.attemptId)).toEqual(['ATT-F5', 'ATT-F4', 'ATT-F3', 'ATT-F2', 'ATT-F1']);
    const f1 = res.body.flags.find((f: { attemptId: string }) => f.attemptId === 'ATT-F1');
    expect(f1).toMatchObject({ type: 'paste', strength: 'high', status: 'new', studentName: 'Sara One', className: 'Maths 7A', assessmentTitle: 'Fractions quiz', reason: { ar: 'سبب F1', en: 'Reason F1' } });
    expect(f1.evidence).toBeUndefined(); // the list is light; the evidence comes with the attempt view
    expect(res.body.counts).toEqual({ all: 5, new: 5, normal: 0, needs_followup: 0 });
    expect(res.body.filters.classes).toEqual([{ id: 'C-MATH', name: 'Maths 7A' }, { id: 'C-SCI', name: 'Science 7A' }, { id: 'self', name: null }]);
    expect(res.body.filters.assessments.map((a: { id: string }) => a.id)).toEqual(['A-S', 'A-M', 'A-OWN']);
    expect(res.body.filters.types).toEqual(['paste', 'score_jump', 'speed', 'tab_leave', 'weak_but_correct']);
    expect(JSON.stringify(res.body)).not.toMatch(/F6|F7|F8|signal_only|trigger_confirmation/);
  });

  it('a teacher sees their classes only: assignments set there, and self-paced tests of their curriculum or their own', async () => {
    const maths = await get('maths');
    expect(maths.status).toBe(200);
    expect(maths.body.scope).toBe('classes');
    expect(types(maths)).toEqual(['F1', 'F3']);
    expect(maths.body.filters.classes).toEqual([{ id: 'C-MATH', name: 'Maths 7A' }, { id: 'self', name: null }]);
    expect(types(await get('science'))).toEqual(['F2', 'F4']);
    const idle = await get('idle');
    expect(idle.status).toBe(200);
    expect(idle.body).toMatchObject({ flags: [], total: 0, counts: { all: 0 } });
  });

  it('filters by class (or self-paced), test, strength, status and type; a bad filter is 400', async () => {
    expect(types(await get('director', '?classId=C-MATH'))).toEqual(['F1']);
    expect(types(await get('director', '?classId=self'))).toEqual(['F3', 'F4', 'F5']);
    expect(types(await get('director', '?assessmentId=A-M'))).toEqual(['F1', 'F3', 'F5']);
    expect(types(await get('director', '?strength=medium'))).toEqual(['F3', 'F5']);
    expect(types(await get('director', '?type=tab_leave'))).toEqual(['F2']);
    expect(types(await get('director', '?classId=C-MATH&strength=low'))).toEqual([]);
    const filtered = await get('director', '?strength=high');
    expect(filtered.body.total).toBe(1);
    expect(filtered.body.counts.all).toBe(5); // the counts and choices are for everything in scope
    expect(filtered.body.filters.classes).toHaveLength(3);
    // A teacher filtering on another teacher's class gets nothing, not that class's flags.
    expect(types(await get('maths', '?classId=C-SCI'))).toEqual([]);
    for (const q of ['?strength=huge', '?status=done', '?type=Bad-Type', '?classId=%24ne', '?classId=a&classId=b']) expect((await get('director', q)).status, q).toBe(400);
    // The app's simple query parser never builds objects: "classId[$ne]" is just an unknown key, ignored.
    expect(types(await get('maths', '?classId[$ne]=x'))).toEqual(['F1', 'F3']);
  });

  it('students, parents, academic managers: 403; a school with the switch off: 404', async () => {
    for (const who of ['student', 'parent', 'manager']) expect((await get(who)).status, who).toBe(403);
    expect((await get('otherDirector')).status).toBe(404);
    expect((await request(app).get('/api/exam-integrity/flags')).status).toBe(401);
  });
});

describe('POST /api/exam-integrity/flags/:id/review', () => {
  const idOf = async (attempt: string) => (await mongoose.connection.db!.collection('exam_integrity_flags').findOne({ attemptId: attempt }))!.id as string;

  it('the teacher marks a flag of their class "normal": stored with their name, kept in the history; the list follows', async () => {
    const id = await idOf('ATT-F1');
    const res = await review('maths', id, { status: 'normal', note: '  She typed it in Word first.  ' });
    expect(res.status).toBe(200);
    expect(res.body.flag).toMatchObject({ id, status: 'normal', reviewedByName: 'Ms maths', reviewNote: 'She typed it in Word first.' });
    const stored = await mongoose.connection.db!.collection('exam_integrity_flags').findOne({ id });
    expect(stored!.history.at(-1)).toMatchObject({ by: ids.maths, action: 'reviewed', from: 'new', to: 'normal' });
    const list = await get('maths', '?status=normal');
    expect(types(list)).toEqual(['F1']);
    expect(list.body.flags[0]).toMatchObject({ reviewedByName: 'Ms maths' });
    expect(list.body.counts).toEqual({ all: 2, new: 1, normal: 1, needs_followup: 0 });
  });

  it('a teacher can review a self-paced flag they see; the director any flag of the school; "needs follow-up" too', async () => {
    expect((await review('maths', await idOf('ATT-F3'), { status: 'needs_followup' })).status).toBe(200);
    expect((await review('director', await idOf('ATT-F5'), { status: 'needs_followup' })).body.flag).toMatchObject({ status: 'needs_followup', reviewedByName: 'Ms director', reviewNote: null });
    expect(types(await get('director', '?status=needs_followup'))).toEqual(['F3', 'F5']);
    // Changing one's mind is allowed (the history keeps both).
    expect((await review('director', await idOf('ATT-F5'), { status: 'normal' })).body.flag.status).toBe('normal');
  });

  it('a flag the caller may not see is 404 (another class, a hidden route, another school); bad input is 400; others 403', async () => {
    expect((await review('science', await idOf('ATT-F1'), { status: 'normal' })).status).toBe(404);
    expect((await review('science', await idOf('ATT-F3'), { status: 'normal' })).status).toBe(404);
    expect((await review('maths', await idOf('ATT-F5'), { status: 'normal' })).status).toBe(404);
    expect((await review('director', await idOf('ATT-F6'), { status: 'normal' })).status).toBe(404);
    expect((await review('director', await idOf('ATT-F7'), { status: 'normal' })).status).toBe(404);
    expect((await review('director', await idOf('ATT-F8'), { status: 'normal' })).status).toBe(404);
    expect((await review('director', 'no-such-flag', { status: 'normal' })).status).toBe(404);
    const f2 = await idOf('ATT-F2');
    for (const body of [{ status: 'new' }, { status: 'cheated' }, {}, { status: 'normal', note: { $set: 1 } }]) expect((await review('science', f2, body)).status, JSON.stringify(body)).toBe(400);
    for (const who of ['student', 'parent', 'manager']) expect((await review(who, f2, { status: 'normal' })).status, who).toBe(403);
    const stored = await mongoose.connection.db!.collection('exam_integrity_flags').findOne({ id: f2 });
    expect(stored!.status).toBe('new');
  });
});

describe('the attempt view and locked-exam flags', () => {
  it('a teacher flag and its context: signals come back as context (no review fields), never as flags; questions in order', async () => {
    const db = mongoose.connection.db!;
    await db.collection('assignments').insertOne({ id: 'AS-CTX', classId: 'C-MATH', institutionId: SCHOOL });
    await db.collection('assessmentattempts').insertOne({ id: 'ATT-CTX', studentId: 'S1', institutionId: SCHOOL, assessmentId: 'A-M', assignmentId: 'AS-CTX', status: 'submitted', submittedAt: new Date() });
    await db.collection('assessments').updateOne({ id: 'A-M' }, { $set: { questions: [{ id: 'q1' }, { id: 'q2' }] } });
    const { raiseFlag } = await import('../src/examIntegrity/flagStore');
    await raiseFlag(flag('CTX', { attemptId: 'ATT-CTX', studentId: 'S1', assignmentId: 'AS-CTX', classId: 'C-MATH', type: 'paste' }) as never);
    await raiseFlag(flag('CTX', { attemptId: 'ATT-CTX', studentId: 'S1', assignmentId: 'AS-CTX', classId: 'C-MATH', type: 'score_jump', route: 'signal_only' }) as never);
    const res = await request(app).get('/api/exam-integrity/attempts/ATT-CTX').set('Authorization', auth.maths);
    expect(res.status).toBe(200);
    expect(res.body.flags.map((f: { type: string }) => f.type)).toEqual(['paste']);
    expect(res.body.context.map((f: { type: string }) => f.type)).toEqual(['score_jump']);
    expect(res.body.context[0]).not.toHaveProperty('status');
    expect(res.body.context[0]).toMatchObject({ route: 'signal_only', reason: { ar: 'سبب CTX', en: 'Reason CTX' } });
    expect(res.body.questionIds).toEqual(['q1', 'q2']);
    expect((await request(app).get('/api/exam-integrity/attempts/ATT-CTX').set('Authorization', auth.science)).status).toBe(404);
    // The list never shows the signal on its own.
    expect((await get('maths')).body.flags.filter((f: { attemptId: string }) => f.attemptId === 'ATT-CTX').map((f: { type: string }) => f.type)).toEqual(['paste']);
  });

  it('a locked-exam flag (track C) carries whether it can be reopened, and who reopened it, in the list', async () => {
    const { raiseFlag } = await import('../src/examIntegrity/flagStore');
    await raiseFlag(flag('LOCK', { attemptId: 'ATT-LOCK', studentId: 'S1', assignmentId: 'AS-1', classId: 'C-MATH', type: 'auto_closed', source: 'platform_lock', strength: 'high', detectorVersion: 'platform-lock-v1', evidence: { assignmentId: 'AS-1', attemptId: 'ATT-LOCK', reopenable: true, why: 'page_hidden', closes: 1 } }) as never);
    const row = () => get('maths', '?type=auto_closed').then((r) => r.body.flags[0]);
    expect(await row()).toMatchObject({ source: 'platform_lock', lock: { reopenable: true, reopened: null } });
    expect((await row()).evidence).toBeUndefined();
    const at = new Date();
    await mongoose.connection.db!.collection('exam_integrity_flags').updateOne({ attemptId: 'ATT-LOCK' }, { $set: { 'evidence.reopenable': false, 'evidence.reopened': { by: ids.maths, byName: 'Ms maths', at } } });
    expect(await row()).toMatchObject({ lock: { reopenable: false, reopened: { byName: 'Ms maths' } } });
    // Other sources carry no lock field.
    expect((await get('maths', '?type=paste')).body.flags.every((f: object) => !('lock' in f))).toBe(true);
  });
});
