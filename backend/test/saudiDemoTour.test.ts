import { readFileSync } from 'fs';
import { join } from 'path';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { SA_DEMO_TOUR_EMAILS, SA_DEMO_TOUR_FLAG, saDemoTourOn } from '../src/saudi/demoTour';
import { ADMIN_STEPS, FORBIDDEN_TARGETS, SA_DEMO_EMAILS, STUDENT_STEPS, atStepPath, onOpenPage, saDemoRoleOf } from '../../frontend/components/saDemoTour/steps';

// Saudi demo guided tour (docs/saudi/SA_DEMO_TOUR.md): the gate GET /api/sa-demo-tour says "on" only for the two demo accounts and
// only while LMS_SA_DEMO_TOUR=true. The step config follows the read-only demo script and never names a button that generates
// content live, imports, calls or takes tutor input.

const ADMIN = 'admin@riyadh.school.enara.app';
const STUDENT = 'student01@riyadh.school.enara.app';

describe('saDemoTourOn (the gate)', () => {
  it('is on only with the switch "true" and one of the two demo emails', () => {
    const on = { [SA_DEMO_TOUR_FLAG]: 'true' } as NodeJS.ProcessEnv;
    expect(saDemoTourOn(ADMIN, on)).toBe(true);
    expect(saDemoTourOn(STUDENT, on)).toBe(true);
    expect(saDemoTourOn('  Admin@Riyadh.School.Enara.App ', on)).toBe(true);
    expect(saDemoTourOn(' TRUE ', on)).toBe(false); // an email, not the switch
    expect(saDemoTourOn(ADMIN, { [SA_DEMO_TOUR_FLAG]: ' TRUE ' } as NodeJS.ProcessEnv)).toBe(true); // trimmed, any case
    for (const other of ['student02@riyadh.school.enara.app', 'noura.alotaibi@riyadh.school.enara.app', 'admin@jeddah.school.enara.app', 'admin@riyadh.school.enara.app.evil.test', '', null, undefined]) {
      expect(saDemoTourOn(other, on), String(other)).toBe(false);
    }
  });
  it('is off for everyone while the switch is off, unset or not exactly "true"', () => {
    for (const v of [undefined, '', 'false', '1', 'yes', 'on']) {
      const env = (v === undefined ? {} : { [SA_DEMO_TOUR_FLAG]: v }) as NodeJS.ProcessEnv;
      expect(saDemoTourOn(ADMIN, env), String(v)).toBe(false);
      expect(saDemoTourOn(STUDENT, env), String(v)).toBe(false);
    }
  });
  it('front end and back end list the same two accounts', () => {
    expect([...SA_DEMO_EMAILS]).toEqual([...SA_DEMO_TOUR_EMAILS]);
    expect(saDemoRoleOf(ADMIN)).toBe('admin');
    expect(saDemoRoleOf(STUDENT)).toBe('student');
    expect(saDemoRoleOf('student02@riyadh.school.enara.app')).toBeNull();
    expect(saDemoRoleOf(null)).toBeNull();
  });
});

describe('GET /api/sa-demo-tour', () => {
  let mongo: MongoMemoryServer;
  let app: ReturnType<typeof import('../src/app').createApp>;
  const auth: Record<string, string> = {};

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    Object.assign(process.env, {
      NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h',
      JWT_ISSUER: 'enara-backend', JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
      CORS_ALLOWED_ORIGINS: 'http://localhost:5173', ENARA_ORCHESTRATOR_URL: 'http://127.0.0.1:9999', ENARA_API_KEY: 'test-orchestrator-key',
      AI_ENGINE_URL: 'http://127.0.0.1:9998', AWS_S3_BUCKET: '', TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false', ANTHROPIC_API_KEY: '', CRON_SECRET: 'test-cron-secret-32-characters-min',
      API_RATE_LIMIT_MAX: '100000',
    });
    (await import('../src/config/env')).resetConfigForTests();
    await mongoose.connect(mongo.getUri());
    const { User } = await import('../src/models/User');
    const { signAccessToken } = await import('../src/auth/jwt');
    const people: [string, string, string, Record<string, string>][] = [
      ['admin', ADMIN, 'admin', { institutionId: 'SA-RIYADH-DEMO' }],
      ['student', STUDENT, 'student', { institutionId: 'SA-RIYADH-DEMO', studentId: 'STU-SA-001' }],
      ['teacher', 'noura.alotaibi@riyadh.school.enara.app', 'teacher', { institutionId: 'SA-RIYADH-DEMO' }],
      ['student02', 'student02@riyadh.school.enara.app', 'student', { institutionId: 'SA-RIYADH-DEMO', studentId: 'STU-SA-002' }],
      ['otherAdmin', 'admin@other.school.test', 'admin', { institutionId: 'OTHER' }],
    ];
    for (const [key, email, role, extra] of people) {
      const u = await User.create({ email, password: 'x', role, name: key, status: 'active', ...extra });
      auth[key] = `Bearer ${signAccessToken({ id: u._id.toString(), email: u.email, role: u.role, institutionId: u.institutionId, studentId: u.studentId } as never)}`;
    }
    app = (await import('../src/app')).createApp();
  }, 120_000);

  afterEach(() => { delete process.env[SA_DEMO_TOUR_FLAG]; });
  afterAll(async () => {
    await mongoose.disconnect();
    await mongo.stop();
  });

  const get = (who?: string) => {
    const q = request(app).get('/api/sa-demo-tour');
    return who ? q.set('Authorization', auth[who]) : q;
  };

  it('no session: 401', async () => {
    process.env[SA_DEMO_TOUR_FLAG] = 'true';
    expect((await get()).status).toBe(401);
  });

  it('switch on: on for the two demo accounts only; never cached', async () => {
    process.env[SA_DEMO_TOUR_FLAG] = 'true';
    for (const who of ['admin', 'student']) {
      const res = await get(who);
      expect(res.status, who).toBe(200);
      expect(res.body, who).toEqual({ on: true });
      expect(res.headers['cache-control'], who).toBe('no-store');
    }
    for (const who of ['teacher', 'student02', 'otherAdmin']) {
      const res = await get(who);
      expect(res.status, who).toBe(200);
      expect(res.body, who).toEqual({ on: false });
    }
  });

  it('switch off: off for everyone, the demo accounts included', async () => {
    for (const v of [undefined, 'false']) {
      if (v === undefined) delete process.env[SA_DEMO_TOUR_FLAG]; else process.env[SA_DEMO_TOUR_FLAG] = v;
      for (const who of ['admin', 'student', 'teacher', 'otherAdmin']) expect((await get(who)).body, `${who} ${v}`).toEqual({ on: false });
    }
  });
});

describe('the tour steps (read-only demo script)', () => {
  const all = [...ADMIN_STEPS, ...STUDENT_STEPS];

  it('never point at or name a forbidden button (selectors, open targets and text)', () => {
    for (const s of all) {
      const parts = [s.text, ...(s.targets ?? []).flatMap((t) => [t.sel, t.inner ?? '', t.text?.source ?? '']), ...(s.open ?? []).flatMap((t) => [t.sel, t.inner ?? '', t.text?.source ?? ''])];
      for (const p of parts) for (const bad of FORBIDDEN_TARGETS) expect(bad.test(p), `${s.id}: "${p}" matches ${bad}`).toBe(false);
    }
  });

  it('cover the forbidden list the owner gave', () => {
    const named = ['Start call', 'AI draft', 'sa-plan-draft-remedial', 'إعادة الصياغة', 'Visualize', 'Quick assessment', 'textarea', 'sa-import-confirm', 'Explanation', 'data-tour="progress"', 'study-plan'];
    for (const n of named) expect(FORBIDDEN_TARGETS.some((r) => r.test(n)), n).toBe(true);
  });

  it('leader: dashboard, then /sa analysis (maths, approved plans), import, spec, lessons, parents, behaviour, NAFS, portfolio, time saved', () => {
    const order: string[] = [];
    for (const s of ADMIN_STEPS) if (order[order.length - 1] !== s.path) order.push(s.path);
    expect(order).toEqual(['/', '/sa/analysis', '/sa/import', '/sa/spec', '/sa/lessons', '/sa/parents', '/sa/behaviour', '/sa/nafs', '/sa/portfolio', '/sa/time']);
    expect(ADMIN_STEPS[0].page).toBe('dashboard');
    const maths = ADMIN_STEPS.find((s) => s.id === 'a-levels')!;
    expect(maths.open?.[0].text?.test('اختبار نهاية الفترة الرياضيات')).toBe(true);
    expect(ADMIN_STEPS.find((s) => s.id === 'a-import')!.warn).toBe(true);
  });

  it('student: home, then results; nothing else', () => {
    expect(STUDENT_STEPS.every((s) => s.path === '/')).toBe(true);
    expect(STUDENT_STEPS.map((s) => s.page)).toEqual(['dashboard', 'dashboard', 'results', 'results']);
  });

  it('ids are unique; every text is Arabic; every step has a place', () => {
    expect(new Set(all.map((s) => s.id)).size).toBe(all.length);
    for (const s of all) {
      expect(/[؀-ۿ]/.test(s.text), s.id).toBe(true);
      expect(/[A-Za-z]{3,}/.test(s.text.replace('Excel', '')), `${s.id} has no Latin words`).toBe(false);
      expect(s.path === '/' || s.path.startsWith('/sa/'), s.id).toBe(true);
    }
  });

  it('where a step lives', () => {
    const levels = ADMIN_STEPS.find((s) => s.id === 'a-levels')!;
    expect(atStepPath(levels, '/sa/analysis/AS-SA-MATH-1')).toBe(true);
    expect(atStepPath(levels, '/sa/analysis')).toBe(false);
    expect(onOpenPage(levels, '/sa/analysis/')).toBe(true);
    expect(atStepPath(ADMIN_STEPS[0], '/')).toBe(true);
    expect(atStepPath(ADMIN_STEPS[0], '/sa/time')).toBe(false);
    expect(atStepPath(ADMIN_STEPS.find((s) => s.id === 'a-import')!, '/sa/import/')).toBe(true);
  });

  it('the switch is set on lms-test and in the E2E stack', () => {
    const flags = JSON.parse(readFileSync(join(__dirname, '../../deploy/lms-test.flags.json'), 'utf8'));
    expect(flags.features.some((f: { flags: Record<string, string> }) => f.flags[SA_DEMO_TOUR_FLAG] === 'true')).toBe(true);
    expect(readFileSync(join(__dirname, '../../e2e/docker-compose.yml'), 'utf8')).toMatch(/LMS_SA_DEMO_TOUR: "true"/);
  });
});
