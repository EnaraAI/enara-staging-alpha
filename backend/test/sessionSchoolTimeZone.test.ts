import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Staff screens show dates on the school's clock (frontend services/uiFormat.ts): sign-in and GET /api/auth/session send a staff
// member's school time zone (Institution.timeZone) as schoolTimeZone. Students and parents do not get it; a school without a valid
// zone sends none. No AI provider is involved.
let mongo: MongoMemoryServer;
let app: ReturnType<typeof import('../src/app').createApp>;
let User: mongoose.Model<any>;
let Institution: mongoose.Model<any>;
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
  User = (await import('../src/models/User')).User;
  Institution = (await import('../src/models/Institution')).Institution;
  await User.createIndexes();
  app = (await import('../src/app')).createApp();
  await Institution.create({ id: 'tz-riyadh', name: 'Riyadh school', timeZone: 'Asia/Riyadh', features: {} });
  await Institution.create({ id: 'tz-none', name: 'No zone', features: {} });
  await Institution.create({ id: 'tz-bad', name: 'Bad zone', timeZone: 'Not/AZone', features: {} });
}, 120_000);
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });

const PW = 'school-zone-password-1';
async function account(email: string, role: string, institutionId: string) {
  await User.create({ email, password: await bcrypt.hash(PW, 4), role, name: email, status: 'active', institutionId });
}
const login = (email: string) => request(app).post('/api/auth/login').send({ email, password: PW });

describe("the school's clock in the session", () => {
  it('teachers and school admins get their school zone, at sign-in and from the session', async () => {
    await account('teacher@tz.test', 'teacher', 'tz-riyadh');
    await account('admin@tz.test', 'admin', 'tz-riyadh');
    const t = await login('teacher@tz.test');
    expect(t.status).toBe(200);
    expect(t.body.user.schoolTimeZone).toBe('Asia/Riyadh');
    expect((await login('admin@tz.test')).body.user.schoolTimeZone).toBe('Asia/Riyadh');
    const s = await request(app).get('/api/auth/session').set('Authorization', `Bearer ${t.body.token}`);
    expect(s.status).toBe(200);
    expect(s.body.user.schoolTimeZone).toBe('Asia/Riyadh');
  });

  it('none for a school without a valid zone', async () => {
    await account('teacher@none.test', 'teacher', 'tz-none');
    await account('teacher@bad.test', 'teacher', 'tz-bad');
    expect((await login('teacher@none.test')).body.user).not.toHaveProperty('schoolTimeZone');
    expect((await login('teacher@bad.test')).body.user).not.toHaveProperty('schoolTimeZone');
  });
});
