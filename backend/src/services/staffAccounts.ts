import { randomInt } from 'crypto';
import bcrypt from 'bcryptjs';
import { getConfig } from '../config/env';

// School-made staff accounts: a school admin creates a teacher or academic
// manager with a password (or gives one a new password). The password is shown
// to the admin once and only its hash is stored; the person must then choose
// their own password before anything else works (User.mustChangePassword).
export const ADMIN_CREATABLE_ROLES = ['teacher', 'academic_manager'] as const;
export type AdminCreatableRole = (typeof ADMIN_CREATABLE_ROLES)[number];

// No look-alike characters (0/O, 1/l/I), so it can be read out or typed from paper.
const LOWER = 'abcdefghijkmnpqrstuvwxyz';
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const DIGITS = '23456789';
const ALL = LOWER + UPPER + DIGITS;

/** A random temporary password like "Kx7p-Mq3r-Tz9w": 12 characters plus two dashes. */
export function generateTemporaryPassword(): string {
  const pick = (set: string) => set[randomInt(set.length)];
  const chars = [pick(LOWER), pick(UPPER), pick(DIGITS), ...Array.from({ length: 9 }, () => pick(ALL))];
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return [chars.slice(0, 4), chars.slice(4, 8), chars.slice(8)].map((g) => g.join('')).join('-');
}

export const hashPassword = (password: string) => bcrypt.hash(password, getConfig().bcryptRounds);
