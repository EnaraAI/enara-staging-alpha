import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// smartScreen proof lessons (services/smartBoard.ts ciSmartScreenOverride): the board for ONE call while the switch is off, only
// with the header, the CI token, the test-session guard (test cluster or isolated staging, never production) and a seed learner.

const TOKEN = 'c'.repeat(40);
const TEST_URI = 'mongodb+srv://u:p@enara-lms-test.abc123.mongodb.net/enara_staging_alpha';
const ENV: NodeJS.ProcessEnv = { MAINTENANCE_ENDPOINTS_ENABLED: 'true', MAINTENANCE_CI_TOKEN: TOKEN, NODE_ENV: 'test' };
const HEADERS = { 'x-enara-smart-screen': 'on', 'x-enara-ci-token': TOKEN };
let mongo: MongoMemoryServer;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await mongoose.connection.collection('users').insertMany([
    { email: 'lt-s1@lms-test.example', password: 'x', role: 'student', status: 'active', tokenVersion: 0, name: 'S' },
    { email: 't1@lms-test.example', password: 'x', role: 'teacher', status: 'active', tokenVersion: 0, name: 'T' },
    { email: 'real@school.example.com', password: 'x', role: 'student', status: 'active', tokenVersion: 0, name: 'R' },
  ]);
}, 120_000);
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

describe('ciSmartScreenOverride', () => {
  it('on for a seed learner with the header and the CI token on a test server', async () => {
    const { ciSmartScreenOverride } = await import('../src/services/smartBoard');
    expect(await ciSmartScreenOverride(HEADERS, 'lt-s1@lms-test.example', ENV, TEST_URI)).toBe(true);
  });

  it('off without the header, with another value, or without a matching CI token', async () => {
    const { ciSmartScreenOverride } = await import('../src/services/smartBoard');
    const me = 'lt-s1@lms-test.example';
    expect(await ciSmartScreenOverride({}, me, ENV, TEST_URI)).toBe(false);
    expect(await ciSmartScreenOverride({ ...HEADERS, 'x-enara-smart-screen': 'yes' }, me, ENV, TEST_URI)).toBe(false);
    expect(await ciSmartScreenOverride({ ...HEADERS, 'x-enara-ci-token': 'c'.repeat(39) + 'd' }, me, ENV, TEST_URI)).toBe(false);
    expect(await ciSmartScreenOverride({ 'x-enara-smart-screen': 'on' }, me, ENV, TEST_URI)).toBe(false);
    expect(await ciSmartScreenOverride(HEADERS, me, { ...ENV, MAINTENANCE_CI_TOKEN: 'short' }, TEST_URI)).toBe(false);
  });

  it('off on any server the test-session guard refuses (switch off, other database, production marker)', async () => {
    const { ciSmartScreenOverride } = await import('../src/services/smartBoard');
    const me = 'lt-s1@lms-test.example';
    expect(await ciSmartScreenOverride(HEADERS, me, { ...ENV, MAINTENANCE_ENDPOINTS_ENABLED: undefined }, TEST_URI)).toBe(false);
    expect(await ciSmartScreenOverride(HEADERS, me, ENV, 'mongodb+srv://u:p@enara-production.x.net/enara')).toBe(false);
    expect(await ciSmartScreenOverride(HEADERS, me, { ...ENV, NODE_ENV: 'production' }, TEST_URI)).toBe(false);
    expect(await ciSmartScreenOverride(HEADERS, me, { ...ENV, FRONTEND_URL: 'https://enara.app' }, TEST_URI)).toBe(false);
  });

  it('off for anyone but a seed learner', async () => {
    const { ciSmartScreenOverride } = await import('../src/services/smartBoard');
    expect(await ciSmartScreenOverride(HEADERS, 't1@lms-test.example', ENV, TEST_URI)).toBe(false);
    expect(await ciSmartScreenOverride(HEADERS, 'real@school.example.com', ENV, TEST_URI)).toBe(false);
    expect(await ciSmartScreenOverride(HEADERS, undefined, ENV, TEST_URI)).toBe(false);
  });
});
