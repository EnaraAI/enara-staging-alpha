import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// A school admin creates teacher and academic manager accounts with a password,
// and gives them a new one when they forget it. The person must choose their
// own password at the first sign-in. Real MongoDB in memory, synthetic accounts.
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

describe('school admin creates staff accounts', () => {
  it('creates a teacher with a generated password that works once and must be changed', async () => {
    const admin = await account('admin');
    const r = await request(app).post('/api/workspace/users').set('Authorization', admin.auth).send({ name: 'Sara Ali', email: 'Sara@School.test', role: 'teacher' });
    expect(r.status).toBe(201);
    expect(r.body.user).toMatchObject({ email: 'sara@school.test', name: 'Sara Ali', role: 'teacher', status: 'active' });
    const temp = r.body.password as string;
    expect(temp).toMatch(/^[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}$/);
    const stored = await M.User.findOne({ email: 'sara@school.test' }).select('+password').lean<any>();
    expect(stored.institutionId).toBe('school-a');
    expect(stored.mustChangePassword).toBe(true);
    expect(stored.password).not.toBe(temp);

    // The password is never shown again.
    const list = await request(app).get('/api/workspace/users').set('Authorization', admin.auth);
    expect(JSON.stringify(list.body)).not.toContain(temp);

    const first = await login('sara@school.test', temp);
    expect(first.status).toBe(200);
    expect(first.body.user.mustChangePassword).toBe(true);
    const auth = `Bearer ${first.body.token}`;
    // Everything else waits until the password is changed.
    const blocked = await request(app).get('/api/curriculums').set('Authorization', auth);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
    expect((await request(app).get('/api/auth/session').set('Authorization', auth)).body.user.mustChangePassword).toBe(true);

    expect((await request(app).post('/api/auth/password/change').set('Authorization', auth).send({ currentPassword: 'wrong-one', newPassword: 'my-own-pass-1' })).body.error.code).toBe('WRONG_PASSWORD');
    expect((await request(app).post('/api/auth/password/change').set('Authorization', auth).send({ currentPassword: temp, newPassword: temp })).body.error.code).toBe('SAME_PASSWORD');
    expect((await request(app).post('/api/auth/password/change').set('Authorization', auth).send({ currentPassword: temp, newPassword: 'short' })).status).toBe(400);
    const changed = await request(app).post('/api/auth/password/change').set('Authorization', auth).send({ currentPassword: temp, newPassword: 'my-own-pass-1' });
    expect(changed.status).toBe(200);
    expect(changed.body.user.mustChangePassword).toBeUndefined();
    // The old session ends; the new token works for everything.
    expect((await request(app).get('/api/auth/session').set('Authorization', auth)).status).toBe(401);
    expect((await request(app).get('/api/curriculums').set('Authorization', `Bearer ${changed.body.token}`)).status).toBe(200);
    expect((await login('sara@school.test', temp)).status).toBe(401);
    const again = await login('sara@school.test', 'my-own-pass-1');
    expect(again.status).toBe(200);
    expect(again.body.user.mustChangePassword).toBeUndefined();
  });

  it('creates an academic manager with a password the admin typed, and records it in the audit trail without the password', async () => {
    const admin = await account('admin');
    const r = await request(app).post('/api/workspace/users').set('Authorization', admin.auth).send({ email: 'am@school.test', role: 'academic_manager', password: 'typed-pass-99' });
    expect(r.status).toBe(201);
    expect(r.body.password).toBe('typed-pass-99');
    expect(r.body.user.name).toBe('am');
    const first = await login('am@school.test', 'typed-pass-99');
    expect(first.body.user).toMatchObject({ role: 'academic_manager', mustChangePassword: true });
    const audit = await mongoose.connection.collection('audit_events').find({ action: 'user_created' }).toArray();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorId: admin.id, institutionId: 'school-a' });
    expect(JSON.stringify(audit)).not.toContain('typed-pass-99');
  });

  it('refuses admins, students, short passwords, taken emails, and people without the right', async () => {
    const admin = await account('admin');
    const post = (body: object, auth = admin.auth) => request(app).post('/api/workspace/users').set('Authorization', auth).send(body);
    expect((await post({ email: 'x@school.test', role: 'admin' })).body.error.code).toBe('INVALID_ROLE');
    expect((await post({ email: 'x@school.test', role: 'student' })).body.error.code).toBe('INVALID_ROLE');
    expect((await post({ email: 'x@school.test', role: 'teacher', password: 'short' })).status).toBe(400);
    expect((await post({ email: 'not-an-email', role: 'teacher' })).status).toBe(400);
    expect((await post({ email: 'x@school.test', role: 'teacher' })).status).toBe(201);
    expect((await post({ email: 'X@school.test', role: 'teacher' })).body.error.code).toBe('USER_EXISTS');
    for (const role of ['teacher', 'academic_manager', 'student']) {
      const other = await account(role);
      expect((await post({ email: `y-${role}@school.test`, role: 'teacher' }, other.auth)).status, role).toBe(403);
    }
    expect(await M.User.countDocuments({ email: /^y-/ })).toBe(0);
  });

  it('always creates the account in the admin\'s own school, whatever the request says', async () => {
    const admin = await account('admin', 'school-a');
    const r = await request(app).post('/api/workspace/users?institutionId=school-b').set('Authorization', admin.auth).send({ email: 'z@school.test', role: 'teacher', institutionId: 'school-b' });
    expect(r.status).toBe(201);
    expect((await M.User.findOne({ email: 'z@school.test' }).lean<any>()).institutionId).toBe('school-a');
  });

  it('revokes an open invitation for the same email', async () => {
    const admin = await account('admin');
    expect((await request(app).post('/api/workspace/invitations').set('Authorization', admin.auth).send({ email: 'inv@school.test', role: 'teacher' })).status).toBe(201);
    expect((await request(app).post('/api/workspace/users').set('Authorization', admin.auth).send({ email: 'inv@school.test', role: 'teacher' })).status).toBe(201);
    expect((await M.Invitation.findOne({ email: 'inv@school.test' }).lean<any>()).status).toBe('revoked');
  });
});

describe('school admin gives a new password', () => {
  it('ends open sessions, the old password stops working, and the new one must be changed', async () => {
    const admin = await account('admin');
    const made = await request(app).post('/api/workspace/users').set('Authorization', admin.auth).send({ email: 't@school.test', role: 'teacher' });
    const first = await login('t@school.test', made.body.password);
    const changed = await request(app).post('/api/auth/password/change').set('Authorization', `Bearer ${first.body.token}`).send({ currentPassword: made.body.password, newPassword: 'forgotten-pass' });
    const session = `Bearer ${changed.body.token}`;
    expect((await request(app).get('/api/curriculums').set('Authorization', session)).status).toBe(200);

    const reset = await request(app).post(`/api/workspace/users/${made.body.user.id}/password`).set('Authorization', admin.auth).send({});
    expect(reset.status).toBe(200);
    expect(reset.body.password).toMatch(/^[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}$/);
    expect((await request(app).get('/api/curriculums').set('Authorization', session)).status).toBe(401);
    expect((await login('t@school.test', 'forgotten-pass')).status).toBe(401);
    const next = await login('t@school.test', reset.body.password);
    expect(next.body.user.mustChangePassword).toBe(true);
  });

  it('only for teachers and academic managers in the admin\'s own school, never for themselves', async () => {
    const admin = await account('admin');
    const otherAdmin = await account('admin');
    const student = await account('student');
    const foreign = await account('teacher', 'school-b');
    const teacher = await account('teacher');
    const reset = (id: string, auth = admin.auth) => request(app).post(`/api/workspace/users/${id}/password`).set('Authorization', auth).send({});
    expect((await reset(admin.id)).body.error.code).toBe('SELF_PASSWORD_RESET');
    expect((await reset(otherAdmin.id)).status).toBe(403);
    expect((await reset(student.id)).status).toBe(403);
    expect((await reset(foreign.id)).status).toBe(404);
    expect((await reset('not-an-id')).status).toBe(404);
    expect((await reset(admin.id, teacher.auth)).status).toBe(403);
    expect((await reset(teacher.id)).status).toBe(200);
  });

  it('a password reset by email also clears the change-password step', async () => {
    const admin = await account('admin');
    await request(app).post('/api/workspace/users').set('Authorization', admin.auth).send({ email: 'mail@school.example', role: 'teacher' });
    const { requestPasswordReset } = await import('../src/services/accountTokens');
    const token = await requestPasswordReset('mail@school.example', { sendMail: false });
    expect((await request(app).post('/api/auth/password-reset/confirm').send({ token, password: 'chosen-by-mail' })).status).toBe(200);
    const r = await login('mail@school.example', 'chosen-by-mail');
    expect(r.status).toBe(200);
    expect(r.body.user.mustChangePassword).toBeUndefined();
  });
});

describe('everyone can change their own password', () => {
  it('works for an account that was never asked to', async () => {
    await M.User.create({ email: 'own@school.test', password: await (await import('bcryptjs')).default.hash('first-pass-1', 4), role: 'teacher', name: 'Own', institutionId: 'school-a' });
    const first = await login('own@school.test', 'first-pass-1');
    expect(first.body.user.mustChangePassword).toBeUndefined();
    const r = await request(app).post('/api/auth/password/change').set('Authorization', `Bearer ${first.body.token}`).send({ currentPassword: 'first-pass-1', newPassword: 'second-pass-2' });
    expect(r.status).toBe(200);
    expect((await login('own@school.test', 'second-pass-2')).status).toBe(200);
  });
});
