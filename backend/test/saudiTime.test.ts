import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultSaConfig, DEFAULT_TIME_BASELINES, validateSaConfig } from '../src/saudi/config';
import { SAUDI_SCHOOL_ID } from '../src/maintenance/fullSeed/saudiPlan';

// Saudi pack PR 8: time saved (baselines, recorded task times, the monthly question, the dashboard and its export).
describe('the baselines (school settings)', () => {
  it('six tasks with estimated manual minutes, editable', () => {
    expect(DEFAULT_TIME_BASELINES.map((b) => b.task)).toEqual(['lesson_plan', 'test_analysis', 'group_plan', 'parent_report', 'spec_table', 'import']);
    const c = JSON.parse(JSON.stringify(defaultSaConfig())); c.timeBaselines[0].minutes = 60;
    expect(validateSaConfig(c).timeBaselines[0].minutes).toBe(60);
    c.timeBaselines[0].minutes = 0;
    expect(() => validateSaConfig(c)).toThrow();
    const old = JSON.parse(JSON.stringify(defaultSaConfig())); delete old.timeBaselines;
    expect(validateSaConfig(old).timeBaselines).toHaveLength(6);
  });
});

describe('recording and the dashboard (in-memory database)', () => {
  let mongo: MongoMemoryServer;
  let app: ReturnType<typeof import('../src/app').createApp>;
  let T: typeof import('../src/saudi/time/time');
  const PW = 'saudi-time-test-pw';
  const math = { id: '', role: 'teacher' }; const science = { id: '', role: 'teacher' }; const admin = { id: '', role: 'admin' };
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
    math.id = await id('noura.alotaibi@riyadh.school.enara.app'); science.id = await id('fahad.alshehri@riyadh.school.enara.app'); admin.id = await id('admin@riyadh.school.enara.app');
    T = await import('../src/saudi/time/time');
    app = (await import('../src/app')).createApp();
  }, 120_000);
  afterAll(async () => { for (const k of ['LMS_SA_PACK_SCHOOLS', 'LMS_SA_TIMESAVED_SCHOOLS']) delete process.env[k]; await mongoose.disconnect(); await mongo.stop(); });

  it('a task\'s minutes from opening to finishing, capped at 120, at least 1, counted once; unknown tasks refused', async () => {
    const at = (min: number) => new Date(Date.now() + min * 60_000);
    const a = await T.startTask(math, SAUDI_SCHOOL_ID, { task: 'lesson_plan', ref: 'lp_1' });
    expect(await T.finishTask(math, SAUDI_SCHOOL_ID, a.id, at(12))).toMatchObject({ minutes: 12, baseline: 45, saved: 33 });
    expect(await T.finishTask(math, SAUDI_SCHOOL_ID, a.id, at(50))).toMatchObject({ minutes: 12, already: true });
    const b = await T.startTask(math, SAUDI_SCHOOL_ID, { task: 'test_analysis' });
    expect(await T.finishTask(math, SAUDI_SCHOOL_ID, b.id, at(600))).toMatchObject({ minutes: 120, baseline: 120, saved: 0 });
    const c = await T.startTask(science, SAUDI_SCHOOL_ID, { task: 'parent_report' });
    expect(await T.finishTask(science, SAUDI_SCHOOL_ID, c.id, at(0))).toMatchObject({ minutes: 1, saved: 19 });
    await T.startTask(science, SAUDI_SCHOOL_ID, { task: 'group_plan' }); // never finished: not counted
    await expect(T.startTask(math, SAUDI_SCHOOL_ID, { task: 'coffee' })).rejects.toMatchObject({ statusCode: 400 });
    await expect(T.finishTask(science, SAUDI_SCHOOL_ID, a.id)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('the monthly question: once a month per teacher', async () => {
    expect(await T.surveyState(math, SAUDI_SCHOOL_ID)).toMatchObject({ due: true, question: 'كم وفّرت من الوقت هذا الأسبوع؟' });
    await T.answerSurvey(math, SAUDI_SCHOOL_ID, { answer: '2to4' });
    await T.answerSurvey(math, SAUDI_SCHOOL_ID, { answer: 'none' }); // the first answer of the month stays
    expect(await T.surveyState(math, SAUDI_SCHOOL_ID)).toMatchObject({ due: false, answered: '2to4' });
    expect((await T.surveyState(admin, SAUDI_SCHOOL_ID)).due).toBe(false);
    await expect(T.answerSurvey(science, SAUDI_SCHOOL_ID, { answer: 'lots' })).rejects.toMatchObject({ statusCode: 400 });
  });

  it('the dashboard (school for the admin, own for a teacher) and the CSV case-study export', async () => {
    const d = await T.dashboard(admin, SAUDI_SCHOOL_ID, {});
    expect(d.totals).toEqual({ done: 3, minutesInEnara: 133, savedMinutes: 52 });
    expect(d.tasks.find((t) => t.task === 'lesson_plan')).toMatchObject({ done: 1, averageMinutes: 12, savedMinutes: 33 });
    expect(d.teachers.map((t) => t.name)).toEqual(['نورة العتيبي', 'فهد الشهري']);
    expect(d.survey).toMatchObject({ answers: 1, averageHoursPerWeek: 3 });
    expect(d.note).toMatch(/تقديرات/);
    const own = await T.dashboard(science, SAUDI_SCHOOL_ID, {});
    expect(own.totals.done).toBe(1);
    expect(own.teachers.map((t) => t.name)).toEqual(['فهد الشهري']);
    const csv = await T.exportCsv(admin, SAUDI_SCHOOL_ID, {});
    expect(csv.body.startsWith('﻿')).toBe(true);
    expect(csv.body).toContain('تحضير درس,45,1,12,33');
    expect(csv.body).toContain('نورة العتيبي');
  });

  it('routes: 404 unless the switch is on; the export is for the school admin', async () => {
    const login = async (email: string) => (await request(app).post('/api/auth/login').send({ email, password: PW })).body.token;
    const t = await login('noura.alotaibi@riyadh.school.enara.app'); const a = await login('admin@riyadh.school.enara.app');
    process.env.LMS_SA_PACK_SCHOOLS = SAUDI_SCHOOL_ID;
    expect((await request(app).get('/api/sa/time/dashboard').set('Authorization', `Bearer ${t}`)).status).toBe(404);
    process.env.LMS_SA_TIMESAVED_SCHOOLS = SAUDI_SCHOOL_ID;
    expect((await request(app).get('/api/sa/time/dashboard').set('Authorization', `Bearer ${t}`)).status).toBe(200);
    expect((await request(app).get('/api/sa/time/export.csv').set('Authorization', `Bearer ${t}`)).status).toBe(403);
    const x = await request(app).get('/api/sa/time/export.csv').set('Authorization', `Bearer ${a}`);
    expect(x.status).toBe(200);
    expect(x.headers['content-type']).toContain('text/csv');
  });
});
