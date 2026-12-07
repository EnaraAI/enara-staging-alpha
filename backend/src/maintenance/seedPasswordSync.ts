import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { User } from '../models/User';
import { REGISTRY } from './fullSeed/run';

// Seed password sync (owner-approved, 7 Dec 2026): sets the password of every SEED account on the lms-test server to one password
// sent in the POST body (from the GitHub secret SEED_USER_PASSWORD, by .github/workflows/lms-seed-password-sync.yml), so the seed
// accounts sign in with the same password the automated checks hold. A seed account is exactly what the seeds created and the
// test-session route trusts: a users row listed in seed_registry (full, family, Saudi and Waad seeds), or an @lms-test.example
// address (seed-lms-test). Real users are never matched. Only the bcrypt hash is written (cost 10, like the seeds); tokenVersion and
// everything else stay as they are (as when a seed re-runs). The password is never returned, logged or stored. Counts only.

export const SEED_EMAIL_DOMAIN = /@lms-test\.example$/;
export const MIN_SYNC_PASSWORD = 8;
export const MAX_SYNC_PASSWORD = 128;

export class SyncRefused extends Error {}

/** The filter for seed accounts: in seed_registry, or on the seed-lms-test domain. */
export async function seedUserFilter(): Promise<Record<string, unknown>> {
  const ids = (await mongoose.connection.collection(REGISTRY).find({ collection: User.collection.collectionName }, { projection: { ref: 1 } }).toArray()).map((r) => r.ref);
  return { $or: [{ _id: { $in: ids } }, { email: SEED_EMAIL_DOMAIN }] };
}

export function checkSyncPassword(p: unknown): string {
  if (typeof p !== 'string' || !p.trim()) throw new SyncRefused('password is required; nothing was changed');
  if (p.length < MIN_SYNC_PASSWORD) throw new SyncRefused(`password is shorter than ${MIN_SYNC_PASSWORD} characters; nothing was changed`);
  if (p.length > MAX_SYNC_PASSWORD) throw new SyncRefused(`password is longer than ${MAX_SYNC_PASSWORD} characters; nothing was changed`);
  return p;
}

export interface SyncResult { dryRun: boolean; seedUsers: number; byRole: Record<string, number>; matched: number; updated: number; otherUsersUntouched: number }

/** dryRun: counts only, writes nothing (the password is still checked). */
export async function syncSeedPasswords(password: unknown, { dryRun = false }: { dryRun?: boolean } = {}): Promise<SyncResult> {
  const pw = checkSyncPassword(password);
  const filter = await seedUserFilter();
  const byRole = Object.fromEntries(
    (await User.collection.aggregate<{ _id: string | null; n: number }>([{ $match: filter }, { $group: { _id: '$role', n: { $sum: 1 } } }, { $sort: { _id: 1 } }]).toArray()).map((r) => [r._id ?? 'none', r.n]),
  );
  const seedUsers = Object.values(byRole).reduce((a, n) => a + n, 0);
  const otherUsersUntouched = (await User.collection.countDocuments({})) - seedUsers;
  if (dryRun || seedUsers === 0) return { dryRun, seedUsers, byRole, matched: 0, updated: 0, otherUsersUntouched };
  const hash = await bcrypt.hash(pw, 10);
  const r = await User.collection.updateMany(filter, { $set: { password: hash } });
  return { dryRun, seedUsers, byRole, matched: r.matchedCount, updated: r.modifiedCount, otherUsersUntouched };
}
