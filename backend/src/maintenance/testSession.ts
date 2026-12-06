import { Router, type NextFunction, type Request, type Response } from 'express';
import mongoose from 'mongoose';
import { getConfig } from '../config/env';
import { isStagingMode, KNOWN_NON_STAGING_HOSTS, stagingProblems } from '../config/stagingGuard';
import { signAccessToken } from '../auth/jwt';
import { User } from '../models/User';
import { SignInEvent } from '../models/SignInEvent';
import { logger } from '../utils/logging';
import { maintenanceAuthorised, maintenanceTokens, mongoHost, TEST_CLUSTER_HOST_PREFIX } from './guards';
import { REGISTRY } from './fullSeed/run';

// POST /api/maintenance/test-session: a short-lived session for ONE seed learner on the LMS test site, so automated checks
// (deploy/lms-test/livetutor, the smart-screen proof lessons) can sign in without any password. It changes no password.
//
// Its own guard, for this route only (the other maintenance routes keep guards.ts unchanged). Every request must pass ALL of:
//   1. MAINTENANCE_ENDPOINTS_ENABLED=true and a maintenance token configured (as guards.ts);
//   2. the database is the test cluster (as guards.ts) OR the server is an isolated staging deployment: ENARA_STAGING=true and
//      stagingProblems() empty (database enara_staging_alpha, staging-only secrets, staging buckets, no production origin);
//   3. no production marker (NODE_ENV=production without ENARA_STAGING, or a production/frozen site in FRONTEND_URL or
//      CORS_ALLOWED_ORIGINS);
// or the route answers 404 as if it did not exist; then 401 without the maintenance Bearer token.
// The account: a learner (role student), active, never signed out everywhere or given a new password (tokenVersion 0: a password
// reset and a logout both raise it), created by a seed (an @lms-test.example address from seed-lms-test, or a users row listed in
// seed_registry by the full seed), and with no successful sign-in from a browser a person uses (only automated clients).
// The session lives at most 30 minutes; at most 10 are issued per hour. Each one is audited (account, role and expiry, never the token).
// Seed PARENTS too (owner, 6 Dec 2026: a screenshot of the Saudi parent home): role parent, active, tokenVersion 0, never signed in
// from a person's browser, and listed in seed_registry (no email-domain shortcut for parents). The token carries exactly what a
// parent's own sign-in carries (role parent, its id and email; no school, no learner): the parent screens and nothing wider.
// Admins, managers and teachers are always refused.

export const TEST_SESSION_MAX_MINUTES = 30;
export const TEST_SESSIONS_PER_HOUR = 10;
export const TEST_SESSION_AUDIT = 'maintenance_test_sessions';
const SEED_DOMAIN = '@lms-test.example';
// A site that must never hand out such a session: production, the shared sandbox and the frozen test.enara.app.
const PROTECTED_HOSTS = [...KNOWN_NON_STAGING_HOSTS, 'test.enara.app'];
// Clients our own checks sign in with (Node's fetch, Playwright's headless Chrome). The user agent is sent by the client, so this
// only tells a person's browser from our checks; the strong markers are the seed registry, the role and tokenVersion 0.
const AUTOMATED_AGENT = /^(?:node|undici|axios\/[\d.]+)$|HeadlessChrome|Playwright/i;

const hostsIn = (value: string): string[] =>
  value
    .split(',')
    .map((v) => {
      try {
        return new URL(v.trim()).hostname.toLowerCase();
      } catch {
        return '';
      }
    })
    .filter(Boolean);

/** Why this server must never issue a test session (null: no production marker). */
export function productionMarker(env: NodeJS.ProcessEnv): string | null {
  if ((env.NODE_ENV ?? '').trim() === 'production' && !isStagingMode(env)) return 'NODE_ENV=production without ENARA_STAGING';
  const hosts = [...hostsIn(env.FRONTEND_URL ?? ''), ...hostsIn(env.CORS_ALLOWED_ORIGINS ?? '')];
  const hit = hosts.find((h) => PROTECTED_HOSTS.includes(h));
  return hit ? `a production or frozen site (${hit})` : null;
}

/** The route exists: switched on, a token configured, a test database or an isolated staging server, and no production marker. */
export function testSessionAllowed(env: NodeJS.ProcessEnv, mongoUri: string): boolean {
  if (env.MAINTENANCE_ENDPOINTS_ENABLED !== 'true') return false;
  if (!maintenanceTokens(env).length) return false;
  if (productionMarker(env)) return false;
  const testCluster = (mongoHost(mongoUri) ?? '').startsWith(TEST_CLUSTER_HOST_PREFIX);
  const isolatedStaging = isStagingMode(env) && stagingProblems(env).length === 0;
  return testCluster || isolatedStaging;
}

export class TestSessionRefused extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

const inSeedRegistry = async (id: unknown): Promise<boolean> =>
  Boolean(await mongoose.connection.collection(REGISTRY).findOne({ collection: User.collection.collectionName, ref: id }, { projection: { _id: 1 } }));
async function usedByAPerson(userId: string): Promise<boolean> {
  const signIns = await SignInEvent.find({ userId, result: 'success' }, { userAgent: 1 }).lean();
  return signIns.some((s) => !AUTOMATED_AGENT.test(String(s.userAgent ?? 'node').trim()));
}

/** The seed account (a learner, or a parent the seed created) this session may be for, or why not. Reads only; changes nothing. */
export async function seedSessionAccount(emailRaw: unknown) {
  const email = typeof emailRaw === 'string' ? emailRaw.trim().toLowerCase() : '';
  const found = email && email.length <= 254 ? await User.findOne({ email }).select('role').lean() : null;
  if (found?.role !== 'parent') return seedLearner(emailRaw);
  const user = (await User.findOne({ email }).lean())!;
  if (user.status !== 'active') throw new TestSessionRefused(404, 'NOT_A_SEED_LEARNER', 'no active seed account with that email');
  if ((user.tokenVersion ?? 0) !== 0) throw new TestSessionRefused(403, 'ACCOUNT_CHANGED', 'the account was signed out everywhere or given a new password');
  // Parents: the seed registry only (an address on the seed domain is not enough).
  if (!(await inSeedRegistry(user._id))) throw new TestSessionRefused(403, 'NOT_SEEDED', 'only accounts a seed created');
  if (await usedByAPerson(String(user._id))) throw new TestSessionRefused(403, 'USED_BY_A_PERSON', 'the account has signed in from a browser outside the automated checks');
  return user;
}

/** The seed learner this session may be for, or why not. Reads only; changes nothing. */
export async function seedLearner(emailRaw: unknown) {
  const email = typeof emailRaw === 'string' ? emailRaw.trim().toLowerCase() : '';
  if (!email || email.length > 254 || !/^[^\s@$]+@[^\s@$]+$/.test(email)) throw new TestSessionRefused(400, 'EMAIL_REQUIRED', 'email (a seed learner) is required');
  const user = await User.findOne({ email }).lean();
  if (!user || user.status !== 'active') throw new TestSessionRefused(404, 'NOT_A_SEED_LEARNER', 'no active seed learner with that email');
  if (user.role !== 'student') throw new TestSessionRefused(403, 'NOT_A_LEARNER', 'only learner and seed parent accounts');
  if ((user.tokenVersion ?? 0) !== 0) throw new TestSessionRefused(403, 'ACCOUNT_CHANGED', 'the account was signed out everywhere or given a new password');
  const seeded = email.endsWith(SEED_DOMAIN) || (await inSeedRegistry(user._id));
  if (!seeded) throw new TestSessionRefused(403, 'NOT_SEEDED', 'only accounts a seed created');
  if (await usedByAPerson(String(user._id))) throw new TestSessionRefused(403, 'USED_BY_A_PERSON', 'the account has signed in from a browser outside the automated checks');
  return user;
}

const router = Router();

router.use((_req: Request, _res: Response, next: NextFunction) => {
  if (!testSessionAllowed(process.env, getConfig().mongoUri)) return next('router');
  next();
});
router.use((req: Request, res: Response, next: NextFunction) => {
  if (!maintenanceAuthorised(req.headers.authorization)) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  next();
});

router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = (req.body ?? {}) as { email?: unknown; minutes?: unknown };
    const minutes = body.minutes === undefined ? TEST_SESSION_MAX_MINUTES : Number(body.minutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > TEST_SESSION_MAX_MINUTES) {
      res.status(400).json({ error: `minutes must be a whole number from 1 to ${TEST_SESSION_MAX_MINUTES}` });
      return;
    }
    const audit = mongoose.connection.collection(TEST_SESSION_AUDIT);
    const now = new Date();
    if ((await audit.countDocuments({ at: { $gt: new Date(now.getTime() - 3600_000) } })) >= TEST_SESSIONS_PER_HOUR) {
      res.status(429).json({ error: `at most ${TEST_SESSIONS_PER_HOUR} test sessions per hour` });
      return;
    }
    const user = await seedSessionAccount(body.email);
    const expiresAt = new Date(now.getTime() + minutes * 60_000);
    const token = signAccessToken(
      { id: String(user._id), email: user.email, role: user.role, studentId: user.studentId, institutionId: user.institutionId, tokenVersion: user.tokenVersion ?? 0 },
      { expiresInSeconds: minutes * 60 },
    );
    // The audit row and log line: the account, its role and the expiry, never the token.
    await audit.insertOne({ at: now, userId: String(user._id), email: user.email, role: user.role, expiresAt });
    logger.info('maintenance_test_session', { userId: String(user._id), email: user.email, role: user.role, expiresAt: expiresAt.toISOString() });
    res.set('Cache-Control', 'no-store').json({ token, expiresAt: expiresAt.toISOString(), user: { id: String(user._id), email: user.email, role: user.role } });
  } catch (e) {
    if (e instanceof TestSessionRefused) {
      logger.info('maintenance_test_session_refused', { code: e.code });
      res.status(e.status).json({ error: e.message, code: e.code });
      return;
    }
    next(e);
  }
});

export default router;
