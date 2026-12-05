import http from 'http';
import type { AddressInfo } from 'net';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// /api/admin/avatar-characters (CONTRACT_AVATAR_FACTORY.md): admins only, server side. Every route is called as every role, with the
// factory not configured (503 "factory not configured" for admins) and configured (a local stub factory that records each call).
// No session: 401. Every other role: 403, and the factory is never called. Upload, publish, unpublish and retry write audit rows.

let mongo: MongoMemoryServer;
let app: ReturnType<typeof import('../src/app').createApp>;
const auth: Record<string, string | undefined> = {};
const ADMINS = ['admin', 'enara_admin'];
const OTHERS = ['teacher', 'student', 'parent', 'academic_manager'];
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 2)]);
const GIF = Buffer.from('GIF89a' + 'x'.repeat(64));

const ROUTES: { method: 'get' | 'post'; path: string; upload?: boolean }[] = [
  { method: 'get', path: '/api/admin/avatar-characters' },
  { method: 'get', path: '/api/admin/avatar-characters/voices' },
  { method: 'get', path: '/api/admin/avatar-characters/ch1' },
  { method: 'get', path: '/api/admin/avatar-characters/ch1/files/photo_check.png' },
  { method: 'post', path: '/api/admin/avatar-characters', upload: true },
  { method: 'post', path: '/api/admin/avatar-characters/ch1/publish' },
  { method: 'post', path: '/api/admin/avatar-characters/ch1/unpublish' },
  { method: 'post', path: '/api/admin/avatar-characters/ch1/retry' },
];

// The stub factory: contract shapes; records method, path, auth header and the multipart body text.
type Call = { method: string; path: string; auth?: string; body: string };
const calls: Call[] = [];
let stub: http.Server;
let stubUrl = '';
let publishStatus = 200;
let fileType = 'image/png';
const RECORD = { id: 'ch1', name: 'Huda', lang: 'ar', voice_id: 'v-ar-woman', state: 'ready', published: true, created_at: '2026-12-05T10:00:00Z', cost_usd: 2.8 };

function startStub(): Promise<void> {
  stub = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const path = req.url ?? '';
      calls.push({ method: req.method ?? '', path, auth: req.headers.authorization, body: Buffer.concat(chunks).toString('latin1') });
      const json = (status: number, body: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (req.method === 'GET' && path === '/characters') return json(200, [RECORD]);
      if (req.method === 'GET' && path === '/voices') return json(200, [{ voice_id: 'v-ar-woman', label_ar: 'امرأة', label_en: 'Woman', gender: 'female', age: 'adult', langs: ['ar'] }]);
      if (req.method === 'GET' && path === '/characters/ch1') return json(200, { ...RECORD, steps: [{ key: 'photo_check', label_ar: 'فحص الصورة', label_en: 'Photo check', state: 'ok', message_ar: '', message_en: '', image: 'photo_check.png' }], preview: 'preview.mp4' });
      if (req.method === 'GET' && path.startsWith('/characters/ch1/files/')) { res.writeHead(200, { 'Content-Type': fileType }); res.end(PNG); return; }
      if (req.method === 'POST' && path === '/characters') return json(200, { id: 'ch2', state: 'queued' });
      if (req.method === 'POST' && path === '/characters/ch1/publish') return publishStatus === 200 ? json(200, { ...RECORD, published: true }) : json(publishStatus, { detail: 'Not every step is ok yet.' });
      if (req.method === 'POST' && /^\/characters\/ch1\/(unpublish|retry)$/.test(path)) return json(200, { ...RECORD, published: false });
      json(404, { detail: 'not found' });
    });
  });
  return new Promise((resolve) => stub.listen(0, '127.0.0.1', () => { stubUrl = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`; resolve(); }));
}

const configure = (on: boolean) => {
  process.env.AVATAR_FACTORY_URL = on ? stubUrl : '';
  process.env.AVATAR_FACTORY_TOKEN = on ? 'unit-test-factory-token' : '';
};

const call = (who: string | undefined, r: (typeof ROUTES)[number], photo: Buffer = PNG) => {
  let q = (request(app) as any)[r.method](r.path);
  if (who && auth[who]) q = q.set('Authorization', auth[who]);
  if (r.upload) return q.field('name', 'Huda').field('lang', 'ar').field('voice_id', 'v-ar-woman').attach('photo', photo, { filename: 'me.png', contentType: 'image/png' });
  return r.method === 'post' ? q.send({}) : q;
};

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
  const roles: Record<string, string> = { admin: 'admin', enara_admin: 'enara-admin', teacher: 'teacher', student: 'student', parent: 'parent', academic_manager: 'academic_manager' };
  for (const [key, role] of Object.entries(roles)) {
    const u = await User.create({ email: `${key}@avatar.test`, password: 'x', role, name: key, status: 'active', ...(role === 'enara-admin' ? {} : { institutionId: 'avatar-school' }), ...(role === 'student' ? { studentId: 'AV-S1' } : {}) });
    auth[key] = `Bearer ${signAccessToken({ id: u._id.toString(), email: u.email, role: u.role, institutionId: u.institutionId, studentId: u.studentId } as never)}`;
  }
  await startStub();
  app = (await import('../src/app')).createApp();
}, 120_000);

afterAll(async () => {
  configure(false);
  await new Promise((r) => stub.close(r));
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  calls.length = 0;
  publishStatus = 200;
  fileType = 'image/png';
  await mongoose.connection.collection('rate_limits').deleteMany({}).catch(() => undefined);
});

const audits = async () => (await mongoose.connection.collection('audit_events').find({ action: /^avatar_character\./ }).toArray()) as unknown as { action: string; actorRole: string; targetId?: string; detail: Record<string, unknown> }[];

describe('avatar characters: role matrix, factory not configured', () => {
  it('no session 401, non-admins 403, admins 503 "factory not configured" on every route', async () => {
    configure(false);
    for (const r of ROUTES) {
      expect((await call(undefined, r)).status, `anonymous ${r.method} ${r.path}`).toBe(401);
      for (const who of OTHERS) expect((await call(who, r)).status, `${who} ${r.method} ${r.path}`).toBe(403);
      for (const who of ADMINS) {
        const res = await call(who, r);
        expect(res.status, `${who} ${r.method} ${r.path}`).toBe(503);
        expect(res.body.error.code).toBe('AVATAR_FACTORY_UNAVAILABLE');
        expect(res.body.message).toBe('Avatar factory not configured');
      }
    }
    expect(calls).toEqual([]);
  });
});

describe('avatar characters: role matrix, factory configured', () => {
  it('no session 401 and non-admins 403 on every route; the factory is never called for them', async () => {
    configure(true);
    for (const r of ROUTES) {
      expect((await call(undefined, r)).status, `anonymous ${r.method} ${r.path}`).toBe(401);
      for (const who of OTHERS) {
        const res = await call(who, r);
        expect(res.status, `${who} ${r.method} ${r.path}`).toBe(403);
        expect(JSON.stringify(res.body)).not.toContain('Huda');
      }
    }
    expect(calls).toEqual([]);
  });

  it('admins reach every route; the factory gets the bearer token; the token never reaches the browser', async () => {
    configure(true);
    for (const who of ADMINS) {
      for (const r of ROUTES) {
        const res = await call(who, r);
        expect(res.status, `${who} ${r.method} ${r.path}`).toBe(r.upload ? 201 : 200);
        expect(JSON.stringify(res.body ?? '')).not.toContain('unit-test-factory-token');
        expect(JSON.stringify(res.headers)).not.toContain('unit-test-factory-token');
      }
    }
    expect(calls.length).toBe(ROUTES.length * ADMINS.length);
    expect(calls.every((c) => c.auth === 'Bearer unit-test-factory-token')).toBe(true);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toContain('POST /characters/ch1/retry');
  });

  it('list, voices and one character pass the contract shapes through', async () => {
    configure(true);
    const list = await call('admin', ROUTES[0]);
    expect(list.body.characters[0]).toMatchObject({ id: 'ch1', state: 'ready', published: true });
    const voices = await call('admin', ROUTES[1]);
    expect(voices.body.voices[0]).toMatchObject({ voice_id: 'v-ar-woman', label_ar: 'امرأة' });
    const one = await call('enara_admin', ROUTES[2]);
    expect(one.body.steps[0]).toMatchObject({ key: 'photo_check', image: 'photo_check.png' });
    expect(one.body.preview).toBe('preview.mp4');
  });

  it('streams a file with its image type; refuses other types and unsafe names', async () => {
    configure(true);
    const ok = await call('admin', ROUTES[3]);
    expect(ok.status).toBe(200);
    expect(ok.headers['content-type']).toBe('image/png');
    expect(ok.headers['x-content-type-options']).toBe('nosniff');
    fileType = 'text/html';
    expect((await call('admin', ROUTES[3])).status).toBe(502);
    const bad = await request(app).get('/api/admin/avatar-characters/ch1/files/..%2F..%2Findex.json').set('Authorization', auth.admin!);
    expect(bad.status).toBe(404);
    const badId = await request(app).get('/api/admin/avatar-characters/a%2Fb').set('Authorization', auth.admin!);
    expect(badId.status).toBe(404);
  });
});

describe('avatar characters: upload', () => {
  it('forwards jpg and png with name, language, voice and created_by; writes an audit row', async () => {
    configure(true);
    for (const photo of [PNG, JPG]) {
      const res = await call('admin', ROUTES[4], photo);
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ id: 'ch2', state: 'queued' });
    }
    const sent = calls.filter((c) => c.method === 'POST' && c.path === '/characters');
    expect(sent.length).toBe(2);
    for (const field of ['name="photo"', 'name="name"', 'Huda', 'name="lang"', 'name="voice_id"', 'v-ar-woman', 'name="created_by"']) expect(sent[0].body).toContain(field);
    expect(sent[1].body).toContain('Content-Type: image/jpeg');
    const rows = (await audits()).filter((a) => a.action === 'avatar_character.upload' && a.detail.outcome === 'ok');
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows[0]).toMatchObject({ actorRole: 'admin', targetId: 'ch2' });
    expect(JSON.stringify(rows)).not.toContain('Huda');
  });

  it('checks the file type by its bytes, the 15 MB limit and the fields, before the factory is called', async () => {
    configure(true);
    const gif = await call('admin', ROUTES[4], GIF);
    expect(gif.status).toBe(400);
    expect(gif.body.error.code).toBe('PHOTO_TYPE');
    const big = await call('admin', ROUTES[4], Buffer.concat([PNG, Buffer.alloc(15 * 1024 * 1024)]));
    expect(big.status).toBe(413);
    expect(big.body.error.code).toBe('PHOTO_TOO_LARGE');
    const base = () => request(app).post('/api/admin/avatar-characters').set('Authorization', auth.admin!);
    expect((await base().field('name', 'Huda').field('lang', 'ar').field('voice_id', 'v1')).body.error.code).toBe('PHOTO_REQUIRED');
    expect((await base().field('name', ' ').field('lang', 'ar').field('voice_id', 'v1').attach('photo', PNG, 'p.png')).body.error.code).toBe('NAME_INVALID');
    expect((await base().field('name', 'Huda').field('lang', 'fr').field('voice_id', 'v1').attach('photo', PNG, 'p.png')).body.error.code).toBe('LANG_INVALID');
    expect((await base().field('name', 'Huda').field('lang', 'both').field('voice_id', '../x').attach('photo', PNG, 'p.png')).body.error.code).toBe('VOICE_INVALID');
    expect(calls).toEqual([]);
  });
});

describe('avatar characters: publish, unpublish, retry', () => {
  it('each writes an audit row; a factory refusal (409) passes through and is audited as failed', async () => {
    configure(true);
    for (const a of ['publish', 'unpublish', 'retry']) {
      const res = await request(app).post(`/api/admin/avatar-characters/ch1/${a}`).set('Authorization', auth.enara_admin!);
      expect(res.status, a).toBe(200);
    }
    publishStatus = 409;
    const refused = await request(app).post('/api/admin/avatar-characters/ch1/publish').set('Authorization', auth.admin!);
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toBe('Not every step is ok yet.');
    const rows = await audits();
    for (const a of ['publish', 'unpublish', 'retry']) expect(rows.some((r) => r.action === `avatar_character.${a}` && r.targetId === 'ch1' && r.detail.outcome === 'ok' && r.actorRole === 'enara-admin'), a).toBe(true);
    expect(rows.some((r) => r.action === 'avatar_character.publish' && r.detail.outcome === 'failed' && r.actorRole === 'admin')).toBe(true);
  });

  it('an unreachable factory is a 502, not a crash', async () => {
    process.env.AVATAR_FACTORY_URL = 'http://127.0.0.1:1';
    process.env.AVATAR_FACTORY_TOKEN = 'unit-test-factory-token';
    const res = await request(app).get('/api/admin/avatar-characters').set('Authorization', auth.admin!);
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('AVATAR_FACTORY_UNREACHABLE');
  });
});

describe('factoryConfig', () => {
  it('needs both values; https, or http only to this machine', async () => {
    const { factoryConfig } = await import('../src/services/avatarFactory');
    expect(factoryConfig({})).toBeNull();
    expect(factoryConfig({ AVATAR_FACTORY_URL: 'https://enaraai--avatar-factory-web.modal.run' })).toBeNull();
    expect(factoryConfig({ AVATAR_FACTORY_URL: 'https://enaraai--avatar-factory-web.modal.run/', AVATAR_FACTORY_TOKEN: 't' })).toEqual({ url: 'https://enaraai--avatar-factory-web.modal.run', token: 't' });
    expect(factoryConfig({ AVATAR_FACTORY_URL: 'http://factory.example.com', AVATAR_FACTORY_TOKEN: 't' })).toBeNull();
    expect(factoryConfig({ AVATAR_FACTORY_URL: 'http://127.0.0.1:3001/__e2e/avatar-factory', AVATAR_FACTORY_TOKEN: 't' })).not.toBeNull();
    expect(factoryConfig({ AVATAR_FACTORY_URL: 'not a url', AVATAR_FACTORY_TOKEN: 't' })).toBeNull();
  });
});
