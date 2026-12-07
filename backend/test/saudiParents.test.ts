import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSaudiPlan, SAUDI_BATCH, SAUDI_EMAIL_DOMAIN } from '../src/maintenance/fullSeed/saudiPlan';
import { riyadhDay } from '../src/saudi/day';

// The Saudi demo school's parents (saudi-v11; owner, 6 Dec 2026): about one parent per two or three learners, Saudi names,
// parent01..13@riyadh.school.enara.app; a father and a mother of student01 and his grade 2 brother student25; a parent of student13
// and student26; consent given; one link still pending; weekly summaries on Thursday afternoon, Riyadh time, keyed on the Riyadh day.
// Passwords: the server's SEED_USER_PASSWORD only. Idempotent, and removed with the Saudi batches.

const NOW = new Date('2026-12-06T10:00:00Z'); // a Sunday
const plan = buildSaudiPlan(NOW);
const docsOf = (m: string) => plan.docs.filter((d) => d.model === m).map((d) => d.doc as Record<string, any>);
const userOf = (email: string) => docsOf('User').find((u) => u.email === email)!;
const studentOf = (n: number) => docsOf('Student').find((s) => s.email === `student${String(n).padStart(2, '0')}@${SAUDI_EMAIL_DOMAIN}`)!;

describe('the plan', () => {
  const parents = docsOf('User').filter((u) => u.role === 'parent');
  const links = docsOf('ParentLearnerLink');

  it('13 parents for 32 learners, parent01..13@, Saudi names, no school on the account (as the full seed)', () => {
    expect(SAUDI_BATCH).toBe('saudi-v13');
    expect(parents.map((p) => p.email)).toEqual(Array.from({ length: 13 }, (_, i) => `parent${String(i + 1).padStart(2, '0')}@${SAUDI_EMAIL_DOMAIN}`));
    expect(docsOf('Student')).toHaveLength(33); // v13 adds the test learner (no parent)
    for (const p of parents) {
      expect(p.name).toMatch(/^[؀-ۿ ]+$/);
      expect(p.name.split(' ')).toHaveLength(3);
      expect(p).toMatchObject({ role: 'parent', status: 'active', tokenVersion: 0 });
      expect(p.institutionId).toBeUndefined();
      expect(p.password).toBeUndefined(); // the hash is added at run time from SEED_USER_PASSWORD
    }
    expect(docsOf('ParentProfile')).toHaveLength(13);
    expect(docsOf('ParentProfile').every((p) => p.language === 'ar' && p.signIn === 'password' && p.emailVerifiedAt)).toBe(true);
  });

  it('parent01 (father) and parent02 (mother) of student01 and his grade 2 brother student25; parent03 of student13 and student26', () => {
    const linksOf = (email: string) => links.filter((l) => l.parentUserId === String(userOf(email)._id)).map((l) => l.studentId).sort();
    const [s1, s13, s25, s26] = [studentOf(1), studentOf(13), studentOf(25), studentOf(26)];
    expect(linksOf(`parent01@${SAUDI_EMAIL_DOMAIN}`)).toEqual([s1.id, s25.id].sort());
    expect(linksOf(`parent02@${SAUDI_EMAIL_DOMAIN}`)).toEqual([s1.id, s25.id].sort());
    expect(linksOf(`parent03@${SAUDI_EMAIL_DOMAIN}`)).toEqual([s13.id, s26.id].sort());
    expect(s25.grade).toBe('الصف الثاني الابتدائي');
    expect(s1.grade).toBe('الصف الأول المتوسط');
    // Siblings share the father's line and family; the father's own name is that line.
    expect(s25.name.split(' ').slice(1)).toEqual(s1.name.split(' ').slice(1));
    expect(s26.name.split(' ').slice(1)).toEqual(s13.name.split(' ').slice(1));
    expect(userOf(`parent01@${SAUDI_EMAIL_DOMAIN}`).name).toBe(s1.name.split(' ').slice(1).join(' '));
    expect(new Set(docsOf('Student').map((s) => s.name)).size).toBe(33);
  });

  it('link states as the full seed: owner (first guardian) or full (second), active with consent given; one pending', () => {
    expect(links).toHaveLength(16);
    const p2 = String(userOf(`parent02@${SAUDI_EMAIL_DOMAIN}`)._id);
    for (const l of links) expect(l.role).toBe(l.parentUserId === p2 ? 'full' : 'owner');
    const pending = links.filter((l) => l.status === 'pending');
    expect(pending).toHaveLength(1);
    expect(pending[0].consent).toBe('pending');
    expect(links.filter((l) => l.status === 'active').every((l) => l.consent === 'captured')).toBe(true);
    expect(new Set(links.map((l) => l.id)).size).toBe(16);
    // Every linked learner is a seeded Saudi learner.
    const ids = new Set(docsOf('Student').map((s) => s.id));
    expect(links.every((l) => ids.has(l.studentId) && l.institutionId === 'SA-RIYADH-DEMO')).toBe(true);
  });

  it('weekly summaries: Thursday 16:00 Riyadh, keyed on the Riyadh day, never before the link or in the future', () => {
    const sends = docsOf('ParentEmailSend');
    expect(sends.length).toBeGreaterThan(20);
    for (const s of sends) {
      const at = s.at as Date;
      expect(at.getUTCDay()).toBe(4);
      expect(at.getUTCHours()).toBe(13);
      expect(s.key).toBe(`weekly:${s.parentUserId}:${riyadhDay(at)}`);
      expect(at.getTime()).toBeLessThan(NOW.getTime());
      const link = docsOf('ParentLearnerLink').find((l) => l.parentUserId === s.parentUserId && l.studentId === s.studentId)!;
      expect(link.status).toBe('active');
      expect(at.getTime()).toBeGreaterThanOrEqual((link.createdAt as Date).getTime() - 60_000);
    }
    expect(new Set(sends.map((s) => s.key)).size).toBe(sends.length);
    expect(docsOf('ReminderLog').every((r) => r.kind === 'weekly_summary' && String(r.subject).startsWith('ملخص الأسبوع'))).toBe(true);
    // The pending parent gets none.
    expect(sends.some((s) => s.parentUserId === String(userOf(`parent13@${SAUDI_EMAIL_DOMAIN}`)._id))).toBe(false);
  });

  it('the same ids on every build (idempotent upserts)', () => {
    expect(buildSaudiPlan(NOW).docs.map((d) => String(d.doc._id))).toEqual(plan.docs.map((d) => String(d.doc._id)));
  });
});

describe('the seed (in-memory database)', () => {
  let mongo: MongoMemoryServer;
  let app: ReturnType<typeof import('../src/app').createApp>;
  const PW = 'saudi-parents-test-pw';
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
    app = (await import('../src/app')).createApp();
  }, 120_000);
  afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });

  it('parents from the server password only, twice without duplicates; the parent sees both children; remove takes them all', async () => {
    const { ensureSaudiSeed, removeFullSeed, fullSeedStatus } = await import('../src/maintenance/fullSeed/run');
    // No password on the server: nothing written.
    await expect(ensureSaudiSeed(NOW, {})).rejects.toThrow(/SEED_USER_PASSWORD/);
    expect(await mongoose.connection.collection('users').countDocuments({ role: 'parent' })).toBe(0);
    const env = { SEED_USER_PASSWORD: PW };
    const out = await ensureSaudiSeed(NOW, env);
    expect(out).toMatchObject({ batch: 'saudi-v13', ran: true });
    expect(JSON.stringify(out)).not.toContain(PW);
    const { runSaudiSeed } = await import('../src/maintenance/fullSeed/run');
    await runSaudiSeed(undefined, NOW, env); // a re-run in place
    const db = mongoose.connection;
    expect(await db.collection('users').countDocuments({ role: 'parent' })).toBe(13);
    expect(await db.collection('parent_learner_links').countDocuments({})).toBe(16);
    for (const u of await db.collection('users').find({ role: 'parent' }).toArray()) expect(u.password).toMatch(/^\$2[aby]\$/);
    // Every parent row is in the registry (so the test session and the remove both know it as seed data).
    const parentIds = (await db.collection('users').find({ role: 'parent' }).toArray()).map((u) => u._id);
    expect(await db.collection('seed_registry').countDocuments({ collection: 'users', ref: { $in: parentIds } })).toBe(13);

    // parent01 signs in with the server password and sees student01 and student25.
    const login = await request(app).post('/api/auth/login').send({ email: `parent01@${SAUDI_EMAIL_DOMAIN}`, password: PW });
    expect(login.status, JSON.stringify(login.body)).toBe(200);
    const kids = await request(app).get('/api/parents/learners').set('Authorization', `Bearer ${login.body.token}`);
    expect(kids.status, JSON.stringify(kids.body)).toBe(200);
    const listed = JSON.stringify(kids.body);
    expect(listed).toContain(studentOf(1).id);
    expect(listed).toContain(studentOf(25).id);

    await removeFullSeed('saudi-v13');
    expect(await db.collection('users').countDocuments({ role: 'parent' })).toBe(0);
    expect(await db.collection('parent_learner_links').countDocuments({})).toBe(0);
    expect((await fullSeedStatus('saudi-v13')).total).toBe(0);
  });
});
