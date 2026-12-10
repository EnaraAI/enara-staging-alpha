import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// CSV import: a school admin creates many teacher and academic manager accounts
// from a file. Checked first (nothing created), then created with one-time
// temporary passwords. Real MongoDB in memory, synthetic accounts.
let mongo: MongoMemoryServer;
let app: ReturnType<typeof import('../src/app').createApp>;
let signAccessToken: typeof import('../src/auth/jwt').signAccessToken;
let M: Record<string, mongoose.Model<any>>;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  Object.assign(process.env, {
    NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h',
    JWT_ISSUER: 'enara-backend', JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
    CORS_ALLOWED_ORIGINS: 'http://localhost:5173', AWS_S3_BUCKET: '', TRUST_PROXY: 'false',
  });
  for (const k of ['ANTHROPIC_API_KEY', 'DATABASE_URL', 'RESEND_API_KEY']) delete process.env[k];
  (await import('../src/config/env')).resetConfigForTests();
  await mongoose.connect(mongo.getUri());
  ({ signAccessToken } = await import('../src/auth/jwt'));
  M = {
    User: (await import('../src/models/User')).User,
    Institution: (await import('../src/models/Institution')).Institution,
    Invitation: (await import('../src/models/AccountToken')).Invitation,
  };
  app = (await import('../src/app')).createApp();
}, 120_000);
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
beforeEach(async () => {
  await Promise.all(Object.values(M).map((m) => m.deleteMany({})));
  await mongoose.connection.collection('rate_limits').deleteMany({});
  await mongoose.connection.collection('audit_events').deleteMany({}).catch(() => undefined);
  (await import('../src/middleware/auth.middleware')).forgetInstitutionStatus();
});

let n = 0;
async function account(role: string, institutionId = 'school-a') {
  n += 1;
  const email = `${role}${n}@staff.test`;
  const user = await M.User.create({ email, password: 'x', role, name: email, status: 'active', institutionId });
  return { id: user._id.toString(), auth: `Bearer ${signAccessToken({ id: user._id.toString(), email, role, institutionId } as any)}` };
}
const login = (email: string, password: string) => request(app).post('/api/auth/login').send({ email, password });

describe('import staff from a CSV file', () => {
  const rows = [
    { line: 2, name: 'Sara Ali', email: 'Sara@School.test', role: 'Teacher' },
    { line: 3, name: 'Omar Hassan', email: 'omar@school.test', role: 'Academic Manager' },
    { line: 4, name: 'منى', email: 'mona@school.test', role: 'معلمة' },
    { line: 5, name: 'Bad', email: 'not-an-email', role: 'teacher' },
    { line: 6, name: 'Head', email: 'head@school.test', role: 'admin' },
    { line: 7, name: 'Sara again', email: 'sara@school.test', role: 'teacher' },
    { line: 8, name: 'Taken', email: 'taken@school.test', role: 'teacher' },
  ];

  it('checks first without creating anything, then creates the ready rows with temporary passwords', async () => {
    const admin = await account('admin');
    await M.User.create({ email: 'taken@school.test', password: 'x', role: 'teacher', name: 'T', status: 'active', institutionId: 'school-b' });

    const check = await request(app).post('/api/workspace/users/import').set('Authorization', admin.auth).send({ rows, dryRun: true });
    expect(check.status).toBe(200);
    expect(check.body).toMatchObject({ dryRun: true, ready: 3, created: 0, skipped: 4 });
    expect(check.body.rows.map((r: any) => [r.line, r.status, r.reason ?? r.role])).toEqual([
      [2, 'ready', 'teacher'], [3, 'ready', 'academic_manager'], [4, 'ready', 'teacher'],
      [5, 'skipped', 'Email is not valid'], [6, 'skipped', 'Role must be Teacher or Academic Manager'],
      [7, 'skipped', 'This email is on an earlier row'], [8, 'skipped', 'An account with this email already exists'],
    ]);
    expect(JSON.stringify(check.body)).not.toMatch(/password/);
    expect(await M.User.countDocuments({ institutionId: 'school-a' })).toBe(1);

    const run = await request(app).post('/api/workspace/users/import').set('Authorization', admin.auth).send({ rows });
    expect(run.status).toBe(201);
    expect(run.body).toMatchObject({ dryRun: false, created: 3, skipped: 4 });
    const created = run.body.rows.filter((r: any) => r.status === 'created');
    expect(created.map((r: any) => r.email)).toEqual(['sara@school.test', 'omar@school.test', 'mona@school.test']);
    for (const r of created) expect(r.password).toMatch(/^[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}$/);
    const stored = await M.User.find({ institutionId: 'school-a', role: { $ne: 'admin' } }).lean<any[]>();
    expect(stored.map((u) => [u.email, u.role, u.mustChangePassword])).toEqual(expect.arrayContaining([
      ['sara@school.test', 'teacher', true], ['omar@school.test', 'academic_manager', true], ['mona@school.test', 'teacher', true],
    ]));
    // The other school's account is untouched.
    expect((await M.User.findOne({ email: 'taken@school.test' }).lean<any>()).institutionId).toBe('school-b');

    const first = await login('omar@school.test', created[1].password);
    expect(first.status).toBe(200);
    expect(first.body.user.mustChangePassword).toBe(true);

    // Uploading the same file again creates nobody.
    const again = await request(app).post('/api/workspace/users/import').set('Authorization', admin.auth).send({ rows });
    expect(again.body).toMatchObject({ created: 0 });
  });

  it('limits the file size, and only school admins can import', async () => {
    const admin = await account('admin');
    const many = Array.from({ length: 51 }, (_, i) => ({ name: `T${i}`, email: `t${i}@school.test`, role: 'teacher' }));
    const big = await request(app).post('/api/workspace/users/import').set('Authorization', admin.auth).send({ rows: many });
    expect(big.status).toBe(400);
    expect(big.body.error.code).toBe('TOO_MANY_ROWS');
    expect((await request(app).post('/api/workspace/users/import').set('Authorization', admin.auth).send({ rows: [] })).status).toBe(400);
    for (const role of ['teacher', 'academic_manager', 'student']) {
      const other = await account(role);
      const r = await request(app).post('/api/workspace/users/import').set('Authorization', other.auth).send({ rows: rows.slice(0, 1), dryRun: true });
      expect(r.status).toBe(403);
    }
    expect(await M.User.countDocuments({ email: 'sara@school.test' })).toBe(0);
  });
});
