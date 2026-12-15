import { createHash } from 'crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LOCKED_MESSAGES, sebConfigKey, sebJson, sebSettings, toPlistXml, type PlistDict } from '../src/services/lockedExam';

// Locked exam (anti-cheating step 7, services/lockedExam.ts, docs/lms/LOCKED_EXAM_SEB.md): only Safe Exam Browser with
// the exam's own settings may start, save or submit it. The Config Key is computed as SEB computes it; the check is
// SHA256(URL + key), from SEB's headers or from SEB's JavaScript API forwarded by the exam page. A student is never
// locked out by mistake: reads are never gated, the teacher can let one student in or unlock the exam at any time.

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

describe('SEB Config Key (unit)', () => {
  it('builds SEB-JSON as SEB does: sorted case-insensitively (allowWlan before allowWLAN), no whitespace, no originatorVersion', () => {
    const json = sebJson({ originatorVersion: 'SEB_Win_3.0', zeta: 1, allowWLAN: true, allowWlan: false, Alpha: 'x', nested: { b: 2, A: [1, { y: true, X: 'a' }] } });
    expect(json).toBe('{"allowWlan":false,"allowWLAN":true,"Alpha":"x","nested":{"A":[1,{"X":"a","y":true}],"b":2},"zeta":1}');
  });
  it('removes empty dictionaries (also ones left empty), keeps empty arrays, and does not escape backslashes or slashes', () => {
    expect(sebJson({ a: {}, b: { c: {} }, d: [], e: 'C:\\exam\\a/b', f: 'سلام' })).toBe('{"d":[],"e":"C:\\exam\\a/b","f":"سلام"}');
  });
  it('the Config Key is SHA256 of the SEB-JSON and ignores originatorVersion', () => {
    const s: PlistDict = { startURL: 'https://x.test/', allowQuit: true };
    expect(sebConfigKey(s)).toBe(sha('{"allowQuit":true,"startURL":"https://x.test/"}'));
    expect(sebConfigKey({ ...s, originatorVersion: 'SEB_OSX_3.4' })).toBe(sebConfigKey(s));
  });
  it("ENARA's exam settings: a pinned key (any change to the file changes every exam's key, on purpose and visibly)", () => {
    const s = sebSettings('https://lms-test.enara.app', 'asg-00000000-0000-4000-8000-000000000000');
    expect(s.startURL).toBe('https://lms-test.enara.app/?exam=asg-00000000-0000-4000-8000-000000000000');
    expect(s.sendBrowserExamKey).toBe(true);
    expect(sebConfigKey(s)).toBe(PINNED_KEY);
    const xml = toPlistXml(s);
    expect(xml).toContain('<key>startURL</key>\n  <string>https://lms-test.enara.app/?exam=asg-00000000-0000-4000-8000-000000000000</string>');
    expect(xml).toContain('<key>browserWindowWebView</key>\n  <integer>3</integer>');
    // A speaking exam's file allows the microphone, so its key differs.
    expect(sebConfigKey(sebSettings('https://lms-test.enara.app', 'asg-00000000-0000-4000-8000-000000000000', { microphone: true }))).not.toBe(PINNED_KEY);
  });
});
// Checked once against Moodle's two real SEB-generated test vectors (macOS 2.1.4 and Windows 2.2.3) with the same code.
const PINNED_KEY = '028a463010d0de8aefde9daa7c6f09c393157d5fbe19fca4c8231bf4393566cf';

let mongo: MongoMemoryServer;
let app: ReturnType<typeof import('../src/app').createApp>;
let signAccessToken: typeof import('../src/auth/jwt').signAccessToken;
let M: Record<string, mongoose.Model<any>>;
const SITE = 'https://exam.school.test';
const ALT = 'https://alt.school.test';

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  Object.assign(process.env, {
    NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h',
    JWT_ISSUER: 'enara-backend', JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
    CORS_ALLOWED_ORIGINS: `${SITE},${ALT}`, FRONTEND_URL: SITE, ENARA_ORCHESTRATOR_URL: 'http://127.0.0.1:9999', ENARA_API_KEY: 'test-orchestrator-key',
    AI_ENGINE_URL: 'http://127.0.0.1:9998', AWS_S3_BUCKET: 'test-bucket', TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false',
    LMS_LOCKED_EXAM_ENABLED: 'true',
  });
  (await import('../src/config/env')).resetConfigForTests();
  ({ signAccessToken } = await import('../src/auth/jwt'));
  M = {};
  for (const name of ['User', 'Institution', 'Curriculum', 'CourseInstance', 'Student', 'Assignment', 'AssessmentAttempt']) M[name] = (await import(`../src/models/${name}`))[name];
  const a = await import('../src/models/Assessment');
  M.Assessment = a.Assessment;
  M.AssessmentVersion = a.AssessmentVersion;
  await mongoose.connect(mongo.getUri());
  for (const m of Object.values(M)) await m.createIndexes();
  app = (await import('../src/app')).createApp();
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

let n = 0;
async function bearer(role: 'student' | 'teacher' | 'admin', studentId?: string) {
  n += 1;
  const email = `${role}${n}@x.com`;
  const user = await M.User.create({ email, password: 'x', role, name: email, status: 'active', institutionId: 'instA', studentId });
  const auth = `Bearer ${signAccessToken({ id: user._id.toString(), email, role, institutionId: 'instA', studentId })}`;
  const h = (r: request.Test, headers: Record<string, string> = {}) => { r.set('Authorization', auth); for (const [k, v] of Object.entries(headers)) r.set(k, v); return r; };
  return {
    id: user._id.toString(),
    get: (url: string, headers?: Record<string, string>) => h(request(app).get(url), headers),
    post: (url: string, body: object = {}, headers?: Record<string, string>) => h(request(app).post(url), headers).send(body),
    put: (url: string, body: object, headers?: Record<string, string>) => h(request(app).put(url), headers).send(body),
    patch: (url: string, body: object) => h(request(app).patch(url)).send(body),
  };
}

let teacher: Awaited<ReturnType<typeof bearer>>;
let s1: Awaited<ReturnType<typeof bearer>>;
let s2: Awaited<ReturnType<typeof bearer>>;
beforeEach(async () => {
  await Promise.all(Object.values(M).map((m) => m.deleteMany({})));
  await mongoose.connection.collection('rate_limits').deleteMany({});
  (await import('../src/services/featureFlags')).forgetFeatureFlags();
  process.env.LMS_LOCKED_EXAM_ENABLED = 'true';
  // The director says Safe Exam Browser is installed on the school's devices (off by default: see test 13).
  await M.Institution.create({ id: 'instA', name: 'A', features: { teaching_workflow_enabled: true }, examSettings: { sebInstalled: true } });
  await M.Curriculum.create({ id: 'cur', name: 'Maths', courseName: 'Maths', institutionId: 'instA', summary: 's', lastUpdated: '2026-01-01', status: 'deployed', assignedBatches: ['b'], chapters: [] });
  teacher = await bearer('teacher');
  await M.CourseInstance.create({ id: 'cls', courseId: 'm', courseName: 'Maths 7', institutionId: 'instA', academicYear: '2026', batchId: 'b', curriculumId: 'cur', studentIds: [], instructorIds: [teacher.id], visibility: 'student' });
  await M.Student.create([{ id: 'stu1', name: 'Amira', email: 'a@x.com', grade: '7', institutionId: 'instA', batchId: 'b' }, { id: 'stu2', name: 'Bilal', email: 'b@x.com', grade: '7', institutionId: 'instA', batchId: 'b' }]);
  s1 = await bearer('student', 'stu1');
  s2 = await bearer('student', 'stu2');
});

const MCQ = { id: 'q1', type: 'multiple-choice', text: '2 + 2 = ?', options: ['3', '4', '5'], correctAnswer: '4', explanation: '', points: 1 };
async function assign(extra: Record<string, unknown> = {}) {
  const created = await teacher.post('/api/assessments', { title: 'Unit test', subject: 'Math', curriculumId: 'cur', lifecycle: 'published', questions: [MCQ] });
  const r = await teacher.post('/api/assignments', { assessmentId: created.body.id, classId: 'cls', dueAt: new Date(Date.now() + 86_400_000).toISOString(), ...extra });
  expect(r.status).toBe(201);
  return r.body;
}
const keyFor = (origin: string, id: string) => sebConfigKey(sebSettings(origin, id));
const sebHeaders = (url: string, key: string, bek?: { url?: string; key: string }) => ({
  'X-SafeExamBrowser-ConfigKeyHash': sha(url + key),
  ...(bek ? { 'X-SafeExamBrowser-RequestHash': sha((bek.url ?? url) + bek.key) } : {}),
});
const pageProof = (urls: string[], ck: string, bek?: string) => ({ 'X-Enara-Seb-Page': Buffer.from(JSON.stringify({ urls, ck, bek })).toString('base64url') });

describe('messages (unit)', () => {
  it('never a dead end: both offer the in-platform lock; the Arabic names the buttons in Arabic; "Safe Exam Browser" at most once, in brackets', () => {
    for (const m of Object.values(LOCKED_MESSAGES)) {
      expect(m.ar).toContain('«المتابعة بالقفل داخل المنصة»');
      expect(m.ar.replace(/ \(Safe Exam Browser\)/, '')).not.toMatch(/[A-Za-z]/);
      expect(m.en).toContain('"Continue with the in-platform lock"');
      expect(m.en).not.toMatch(/[\u0600-\u06FF]/);
    }
    expect(LOCKED_MESSAGES.seb_settings_differ.ar).toContain('«افتح في متصفح الامتحانات الآمن»');
    expect(LOCKED_MESSAGES.seb_settings_differ.en).toContain('"Open in Safe Exam Browser"');
  });
});
const CONFIRM = { platformLockAccepted: true };
const modesOf = async (attemptId: string) => ((await M.AssessmentAttempt.findOne({ id: attemptId }).lean()) as any).examModes;

describe('locked exams', () => {
  it('1. the teacher turns it on: the AI tutor is closed, the links and the Config Key are shown; a normal assignment is unchanged', async () => {
    const locked = await assign({ lockedExam: { enabled: true }, tutorPolicy: 'allowed' });
    expect(locked.lockedExam).toMatchObject({ enabled: true, configKeys: [], browserExamKeys: [], allowedStudentIds: [] });
    expect(locked.tutorPolicy).toBe('blocked');
    const detail = await teacher.get(`/api/assignments/${locked.id}`);
    expect(detail.body.assignment.lockedExamInfo).toMatchObject({
      configUrl: `${SITE}/api/seb/config/${locked.id}.seb`, openInSebUrl: `sebs://exam.school.test/api/seb/config/${locked.id}.seb`,
      downloadUrl: 'https://safeexambrowser.org/download_en.html', configKey: keyFor(SITE, locked.id),
    });
    expect(detail.body.assignment.lockedExamInfo.configKeysAllSites).toEqual([keyFor(SITE, locked.id), keyFor(ALT, locked.id)]);
    const normal = await assign();
    expect(normal.lockedExam).toBeUndefined();
    expect((await s1.post(`/api/me/assignments/${normal.id}/attempts`)).status).toBe(201);
    expect((await teacher.get('/api/assignments/classes')).body.features).toMatchObject({ lockedExam: true, lockedExamPanel: true });
  });

  it('2. a normal browser is never refused: the page offers the in-platform lock; no question before its rules are confirmed', async () => {
    const a = await assign({ lockedExam: { enabled: true } });
    const read = await s1.get(`/api/me/assignments/${a.id}`);
    expect(read.status).toBe(200);
    expect(read.body.lockedExam).toMatchObject({
      required: true, allowed: false, reason: 'seb_missing', fallback: 'platform_lock',
      downloadUrl: 'https://safeexambrowser.org/download_en.html', openInSebUrl: `sebs://exam.school.test/api/seb/config/${a.id}.seb`,
    });
    expect(read.body.lockedExam.message.ar).toContain('«المتابعة بالقفل داخل المنصة»');
    expect(read.body.platformLock).toMatchObject({ enabled: true, beatEveryMs: 5000, lostAfterMs: 30000, closed: null });
    expect(read.body.canStart).toBe(true);
    const r = await s1.post(`/api/me/assignments/${a.id}/attempts`);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('PLATFORM_LOCK_CONFIRM');
    expect(await M.AssessmentAttempt.countDocuments({})).toBe(0);
    const ok = await s1.post(`/api/me/assignments/${a.id}/attempts`, CONFIRM);
    expect(ok.status).toBe(201);
    expect(ok.body.platformLock).toMatchObject({ enabled: true });
    expect(ok.body.questions).toHaveLength(1);
    expect(await modesOf(ok.body.attempt.id)).toEqual(['platform_lock']);
    expect((await s1.get('/api/me/assignments')).body.assignments[0].lockedExam).toBe(true);
  });

  it("3. SEB with this exam's settings (headers for the request URL) starts, saves and submits; the grade is right", async () => {
    const a = await assign({ lockedExam: { enabled: true } });
    const key = keyFor(SITE, a.id);
    const url = (p: string) => `${SITE}${p}`;
    const startPath = `/api/me/assignments/${a.id}/attempts`;
    const start = await s1.post(startPath, {}, sebHeaders(url(startPath), key));
    expect(start.status).toBe(201);
    expect(start.body.platformLock).toBeUndefined(); // SEB: no in-platform lock
    const att = start.body.attempt.id;
    expect(await modesOf(att)).toEqual(['seb']);
    const draftPath = `/api/me/assignments/${a.id}/attempts/${att}/draft`;
    expect((await s1.put(draftPath, { answers: { q1: '4' } }, sebHeaders(url(draftPath), key))).status).toBe(200);
    // The same attempt from a normal browser: only under the in-platform lock, confirmed first (never the plain flow).
    const outside = await s1.put(draftPath, { answers: { q1: '3' } });
    expect(outside.status).toBe(409);
    expect(outside.body.error.code).toBe('PLATFORM_LOCK_CONFIRM');
    const submitPath = `/api/me/assignments/${a.id}/attempts/${att}/submit`;
    const sub = await s1.post(submitPath, { answers: { q1: '4' } }, sebHeaders(url(submitPath), key));
    expect(sub.status).toBe(200);
    const t = await M.AssessmentAttempt.findOne({ id: att }).lean() as any;
    expect(t.answers[0]).toMatchObject({ questionId: 'q1', isCorrect: true });
    // Its result is never gated.
    expect((await s1.get(`/api/me/assignments/${a.id}/attempts/${att}/result`)).status).toBe(200);
  });

  it('4. the request URL as SEB saw it: the host the student used (another allowed site) also works; a hash for another URL does not', async () => {
    const a = await assign({ lockedExam: { enabled: true } });
    const p = `/api/me/assignments/${a.id}/attempts`;
    expect((await s1.post(p, {}, { Host: 'alt.school.test', ...sebHeaders(`${ALT}${p}`, keyFor(ALT, a.id)) })).status).toBe(201);
    const b = await assign({ lockedExam: { enabled: true } });
    const q = `/api/me/assignments/${b.id}/attempts`;
    const wrongUrl = await s2.post(q, {}, sebHeaders(`${SITE}/api/me/assignments/other/attempts`, keyFor(SITE, b.id)));
    expect(wrongUrl.status).toBe(409);
    expect(wrongUrl.body.error.code).toBe('PLATFORM_LOCK_CONFIRM'); // not SEB with this exam's settings: the in-platform lock
    // A front end built with VITE_API_URL=/api/railway: SEB hashed /api/railway/<path>, its proxy forwards /api/<path>.
    expect((await s2.post(q, {}, sebHeaders(`${SITE}/api/railway/me/assignments/${b.id}/attempts`, keyFor(SITE, b.id)))).status).toBe(201);
  });

  it('5. SEB with other settings (another key, or SEB user agent only) is told its settings differ, not to install SEB', async () => {
    const a = await assign({ lockedExam: { enabled: true } });
    const p = `/api/me/assignments/${a.id}/attempts`;
    const other = await s1.post(p, {}, sebHeaders(`${SITE}${p}`, 'f'.repeat(64)));
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe('PLATFORM_LOCK_CONFIRM');
    const g = `/api/me/assignments/${a.id}`;
    const told = await s1.get(g, sebHeaders(`${SITE}${g}`, 'f'.repeat(64)));
    expect(told.body.lockedExam).toMatchObject({ allowed: false, reason: 'seb_settings_differ', fallback: 'platform_lock' });
    expect(told.body.lockedExam.message.ar).toMatch(/بإعدادات غير إعدادات هذا الامتحان/);
    const ua = await s1.get(g, { 'User-Agent': 'Mozilla/5.0 (iPhone) SEB/3.4' });
    expect(ua.body.lockedExam.reason).toBe('seb_settings_differ');
    // A key for another exam does not open this one in SEB mode.
    const b = await assign({ lockedExam: { enabled: true } });
    expect((await s1.post(p, {}, sebHeaders(`${SITE}${p}`, keyFor(SITE, b.id)))).body.error.code).toBe('PLATFORM_LOCK_CONFIRM');
  });

  it("6. SEB's JavaScript API values forwarded by the page (iOS): the page URL must be on this site; with or without #fragment", async () => {
    const a = await assign({ lockedExam: { enabled: true } });
    const key = keyFor(SITE, a.id);
    const page = `${SITE}/?exam=${a.id}`;
    const p = `/api/me/assignments/${a.id}/attempts`;
    expect((await s1.post(p, {}, pageProof([page], sha(page + key)))).status).toBe(201);
    // SEB may hash the URL with or without its fragment.
    expect((await s2.post(p, {}, pageProof([`${page}#top`], sha(page + key)))).status).toBe(201);
    // A page on another site is ignored (its hash proves nothing about this site).
    await M.AssessmentAttempt.deleteMany({});
    const foreign = 'https://evil.test/?exam=x';
    expect((await s1.post(p, {}, pageProof([foreign], sha(foreign + key)))).body.error.code).toBe('PLATFORM_LOCK_CONFIRM');
    // Malformed proof headers are ignored, never an error.
    expect((await s1.post(p, {}, { 'X-Enara-Seb-Page': 'not-base64-json' })).body.error.code).toBe('PLATFORM_LOCK_CONFIRM');
    const status = await s1.get(`/api/me/assignments/${a.id}`, pageProof([page], sha(page + key)));
    expect(status.body.lockedExam).toMatchObject({ required: true, allowed: true, via: 'page' });
  });

  it("7. the school's own SEB keys: an added Config Key works; listed Browser Exam Keys are then required too", async () => {
    const own = 'a'.repeat(64);
    const bek = 'b'.repeat(64);
    const a = await assign({ lockedExam: { enabled: true, configKeys: [own.toUpperCase()] } });
    expect(a.lockedExam.configKeys).toEqual([own]);
    const p = `/api/me/assignments/${a.id}/attempts`;
    expect((await s1.post(p, {}, sebHeaders(`${SITE}${p}`, own))).status).toBe(201);
    const b = await assign({ lockedExam: { enabled: true, browserExamKeys: [bek] } });
    const q = `/api/me/assignments/${b.id}/attempts`;
    expect((await s2.post(q, {}, sebHeaders(`${SITE}${q}`, keyFor(SITE, b.id)))).body.error.code).toBe('PLATFORM_LOCK_CONFIRM');
    expect((await s2.post(q, {}, sebHeaders(`${SITE}${q}`, keyFor(SITE, b.id), { key: bek }))).status).toBe(201);
    const bad = await teacher.post('/api/assessments', { title: 'x', subject: 'Math', curriculumId: 'cur', lifecycle: 'published', questions: [MCQ] });
    const refused = await teacher.post('/api/assignments', { assessmentId: bad.body.id, classId: 'cls', dueAt: new Date(Date.now() + 86_400_000).toISOString(), lockedExam: { enabled: true, configKeys: ['not-a-key'] } });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/64 characters/);
  });

  it('8. never a lock-out: without SEB the in-platform lock (the old "without SEB" exception is not SEB); the teacher can unlock', async () => {
    const a = await assign({ lockedExam: { enabled: true } });
    const p = `/api/me/assignments/${a.id}/attempts`;
    expect((await s1.post(p)).body.error.code).toBe('PLATFORM_LOCK_CONFIRM');
    const outsider = await teacher.patch(`/api/assignments/${a.id}`, { lockedExam: { allowedStudentIds: ['nobody'] } });
    expect(outsider.status).toBe(400);
    const allow = await teacher.patch(`/api/assignments/${a.id}`, { lockedExam: { allowedStudentIds: ['stu1'] } });
    expect(allow.status).toBe(200);
    // Kept for old data, but a student without SEB still takes it under the in-platform lock (never the plain flow).
    expect((await s1.post(p)).body.error.code).toBe('PLATFORM_LOCK_CONFIRM');
    expect((await s1.get(`/api/me/assignments/${a.id}`)).body.lockedExam).toMatchObject({ allowed: false, via: null, fallback: 'platform_lock' });
    expect((await s1.post(p, CONFIRM)).status).toBe(201);
    const off = await teacher.patch(`/api/assignments/${a.id}`, { lockedExam: { enabled: false } });
    expect(off.body.lockedExam.enabled).toBe(false);
    const plain = await s2.post(p);
    expect(plain.status).toBe(201);
    expect(plain.body.platformLock).toBeUndefined();
    expect(await modesOf(plain.body.attempt.id)).toEqual(['normal']);
    expect((await s2.get(`/api/me/assignments/${a.id}`)).body.lockedExam).toBeNull();
  });

  it('9. the .seb file: only for a locked, published assignment; its Config Key is the one the server accepts', async () => {
    const a = await assign({ lockedExam: { enabled: true } });
    const r = await request(app).get(`/api/seb/config/${a.id}.seb`);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toMatch(/^application\/seb/);
    expect(r.headers['cache-control']).toMatch(/no-store/);
    const text = r.text || Buffer.from(r.body).toString('utf8');
    expect(text).toContain(`<string>${SITE}/?exam=${a.id}</string>`);
    expect(text).not.toMatch(/stu1|Amira|@x\.com/);
    const viaAlt = await request(app).get(`/api/seb/config/${a.id}.seb`).set('Host', 'alt.school.test');
    expect(viaAlt.text || Buffer.from(viaAlt.body).toString('utf8')).toContain(`<string>${ALT}/?exam=${a.id}</string>`);
    const normal = await assign();
    expect((await request(app).get(`/api/seb/config/${normal.id}.seb`)).status).toBe(404);
    expect((await request(app).get('/api/seb/config/..%2Fetc.seb')).status).toBe(404);
  });

  it('10. switch off: nothing is locked, the .seb file is gone, and turning it on is refused in plain words', async () => {
    const a = await assign({ lockedExam: { enabled: true } });
    process.env.LMS_LOCKED_EXAM_ENABLED = 'false';
    expect((await s1.post(`/api/me/assignments/${a.id}/attempts`)).status).toBe(201);
    expect((await s1.get(`/api/me/assignments/${a.id}`)).body.lockedExam).toBeNull();
    expect((await request(app).get(`/api/seb/config/${a.id}.seb`)).status).toBe(404);
    const again = await teacher.patch(`/api/assignments/${a.id}`, { lockedExam: { enabled: true } });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('LOCKED_EXAM_UNAVAILABLE');
    expect((await teacher.get('/api/assignments/classes')).body.features).toMatchObject({ lockedExam: false });
  });

  it('11. without SEB: the in-platform lock all the way (graded), the teacher sees the mode and reopens; resumed in SEB the lock stops', async () => {
    const a = await assign({ lockedExam: { enabled: true } });
    const base = `/api/me/assignments/${a.id}/attempts`;
    const att = (await s1.post(base, CONFIRM)).body.attempt.id;
    expect((await s1.post(`${base}/${att}/heartbeat`)).status).toBe(200);
    expect((await s1.put(`${base}/${att}/draft`, { answers: { q1: '4' } })).status).toBe(200);
    const left = await s1.post(`${base}/${att}/leave`, { why: 'page_hidden', answers: { q1: '4' } });
    expect(left.body).toEqual({ closed: true, why: 'page_hidden' });
    const closed = (await M.AssessmentAttempt.findOne({ id: att }).lean()) as any;
    expect(closed.status).toBe('submitted');
    expect(closed.answers[0]).toMatchObject({ questionId: 'q1', isCorrect: true });
    // The teacher's roster: the mode used, and the automatic close with Reopen.
    const row = (await teacher.get(`/api/assignments/${a.id}`)).body.roster.find((r: any) => r.studentId === 'stu1');
    expect(row).toMatchObject({ examModes: ['platform_lock'], autoClosed: { attemptId: att, why: 'page_hidden' } });
    expect((await s1.post(base, CONFIRM)).body.error.code).toBe('PLATFORM_LOCK_CLOSED');
    expect((await teacher.post(`/api/assignments/${a.id}/attempts/${att}/reopen`)).status).toBe(200);
    // Resumed in Safe Exam Browser: no lock there (SEB keeps the student on the exam), its clock stops; the mode is recorded.
    const key = keyFor(SITE, a.id);
    const inSeb = await s1.post(base, {}, sebHeaders(`${SITE}${base}`, key));
    expect(inSeb.status).toBe(201);
    expect(inSeb.body.attempt.id).toBe(att);
    expect(inSeb.body.platformLock).toBeUndefined();
    let doc = (await M.AssessmentAttempt.findOne({ id: att }).lean()) as any;
    expect(doc.examModes).toEqual(['platform_lock', 'seb']);
    expect(doc.platformLock.acceptedAt).toBeNull();
    const hb = `${base}/${att}/heartbeat`;
    expect((await s1.post(hb, {}, sebHeaders(`${SITE}${hb}`, key))).body.error.code).toBe('NOT_PLATFORM_LOCKED');
    // Out of SEB again: the rules first.
    expect((await s1.put(`${base}/${att}/draft`, { answers: { q1: '4' } })).body.error.code).toBe('PLATFORM_LOCK_CONFIRM');
    expect((await s1.post(base, CONFIRM)).status).toBe(201);
    const sub = await s1.post(`${base}/${att}/submit`, { answers: { q1: '4' } });
    expect(sub.status).toBe(200);
    doc = (await M.AssessmentAttempt.findOne({ id: att }).lean()) as any;
    expect(doc.answers[0]).toMatchObject({ isCorrect: true });
    expect(doc.examModes).toEqual(['platform_lock', 'seb']);
  });

  it('12. started in SEB, then a normal browser: save and submit wait for the lock to be confirmed; then it is the in-platform lock', async () => {
    const a = await assign({ lockedExam: { enabled: true } });
    const base = `/api/me/assignments/${a.id}/attempts`;
    const key = keyFor(SITE, a.id);
    const att = (await s1.post(base, {}, sebHeaders(`${SITE}${base}`, key))).body.attempt.id;
    expect((await s1.put(`${base}/${att}/draft`, { answers: { q1: '3' } })).body.error.code).toBe('PLATFORM_LOCK_CONFIRM');
    expect((await s1.post(`${base}/${att}/submit`, { answers: { q1: '3' } })).body.error.code).toBe('PLATFORM_LOCK_CONFIRM');
    expect((await s1.post(`${base}/${att}/heartbeat`)).body.error.code).toBe('PLATFORM_LOCK_CONFIRM');
    expect(((await M.AssessmentAttempt.findOne({ id: att }).lean()) as any).status).toBe('in-progress');
    const resumed = await s1.post(base, CONFIRM);
    expect(resumed.body).toMatchObject({ attempt: { id: att }, platformLock: { enabled: true } });
    const doc = (await M.AssessmentAttempt.findOne({ id: att }).lean()) as any;
    expect(doc.examModes).toEqual(['seb', 'platform_lock']);
    expect(doc.platformLock).toMatchObject({ closes: 0, reopens: [] });
    expect(doc.platformLock.acceptedAt).toBeTruthy();
    expect((await s1.put(`${base}/${att}/draft`, { answers: { q1: '4' } })).status).toBe(200);
    expect((await s1.post(`${base}/${att}/leave`, { why: 'fullscreen_exit' })).body).toEqual({ closed: true, why: 'fullscreen_exit' });
    const row = (await teacher.get(`/api/assignments/${a.id}`)).body.roster.find((r: any) => r.studentId === 'stu1');
    expect(row.examModes).toEqual(['seb', 'platform_lock']);
  });

  it('13. the director\'s "Safe Exam Browser is installed": off by default (Locked exam not offered, refused); existing locked exams keep working', async () => {
    await M.Institution.updateOne({ id: 'instA' }, { $unset: { examSettings: 1 } });
    const existing = await M.Assignment.create({
      id: 'asg-existing', institutionId: 'instA', classId: 'cls', assessmentId: (await assign()).assessmentId, assessmentVersion: 1, title: 'Old locked exam',
      state: 'published', opensAt: new Date(Date.now() - 60_000), dueAt: new Date(Date.now() + 86_400_000), timeZone: 'UTC', latePolicy: 'not_accepted', maxAttempts: 1,
      releasePolicy: 'auto', answerReveal: 'after-close', tutorPolicy: 'blocked', format: 'written', lockedExam: { enabled: true, configKeys: [], browserExamKeys: [], allowedStudentIds: [] },
      extensions: [], createdBy: teacher.id, history: [],
    });
    const settings = await teacher.get('/api/assignments/exam-settings');
    expect(settings.body).toMatchObject({ sebInstalled: false, sebAvailable: true, modes: ['normal'], canChange: false });
    expect((await teacher.get('/api/assignments/classes')).body.features).toMatchObject({ lockedExam: false, lockedExamPanel: true });
    const created = await teacher.post('/api/assessments', { title: 'x', subject: 'Math', curriculumId: 'cur', lifecycle: 'published', questions: [MCQ] });
    const refused = await teacher.post('/api/assignments', { assessmentId: created.body.id, classId: 'cls', dueAt: new Date(Date.now() + 86_400_000).toISOString(), lockedExam: { enabled: true } });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('SEB_NOT_INSTALLED');
    // The existing locked exam: a student without SEB takes it under the in-platform lock; the teacher can still change or unlock it.
    expect((await s1.post(`/api/me/assignments/${existing.id}/attempts`, CONFIRM)).body.platformLock).toMatchObject({ enabled: true });
    expect((await teacher.patch(`/api/assignments/${existing.id}`, { title: 'Old locked exam (renamed)' })).status).toBe(200);
    expect((await teacher.patch(`/api/assignments/${existing.id}`, { lockedExam: { enabled: false } })).status).toBe(200);
    expect((await teacher.patch(`/api/assignments/${existing.id}`, { lockedExam: { enabled: true } })).body.error.code).toBe('SEB_NOT_INSTALLED');
    // Only the director changes it; with it on, "Locked exam" is offered and can be the default; off again, that default goes back to Normal.
    expect((await teacher.put('/api/assignments/exam-settings', { sebInstalled: true })).status).toBe(403);
    const director = await bearer('admin');
    expect((await director.put('/api/assignments/exam-settings', { defaultMode: 'locked_exam' })).body.error.code).toBe('EXAM_MODE_UNAVAILABLE');
    const on = await director.put('/api/assignments/exam-settings', { sebInstalled: true, defaultMode: 'locked_exam' });
    expect(on.body).toMatchObject({ sebInstalled: true, defaultMode: 'locked_exam', modes: ['normal', 'locked_exam'] });
    expect((await teacher.get('/api/assignments/classes')).body.features).toMatchObject({ lockedExam: true });
    expect((await teacher.post('/api/assignments', { assessmentId: created.body.id, classId: 'cls', dueAt: new Date(Date.now() + 86_400_000).toISOString(), lockedExam: { enabled: true } })).status).toBe(201);
    const off = await director.put('/api/assignments/exam-settings', { sebInstalled: false });
    expect(off.body).toMatchObject({ sebInstalled: false, defaultMode: 'normal' });
  });
});
