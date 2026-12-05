// What users see of the Mishkat7B engine (owner, 3 Dec 2026): it is "Mishkat" only, never the base model's name. The engine id is
// `mishkat@<version>` with the version reduced to its round (`r3`): the service's version string ("mishkat-allam-r3-a28dd1e") loses its
// "mishkat-allam-" prefix and the commit hash. Grades stored before this change carry the long id; publicMishkatAnswer maps them when
// they are read (no data migration). Internal names (the switch mishkat7b, MISHKAT7B_* settings, module names) are not shown to users.

const PREFIX = /^mishkat-allam[-@]?/i;
const COMMIT = /-[0-9a-f]{7,40}$/i;
const BASE_MODEL = /\s*\(?\bALLaM\b\)?/gi;

/** The service's version reduced to what users see: "mishkat-allam-r3-a28dd1e" -> "r3". */
export function mishkatShortVersion(version: string): string {
  const v = String(version ?? '').trim().replace(PREFIX, '').replace(PREFIX, '').replace(COMMIT, '');
  return v || 'r';
}

/** The engine id of Mishkat7B grades: `mishkat@<round>`. */
export const engineId7b = (version: string): string => `mishkat@${mishkatShortVersion(version)}`;

/** An engine id or rule as users may see it: a long Mishkat7B id ("mishkat-allam@mishkat-allam-r3-a28dd1e") becomes "mishkat@r3";
 *  anything else is unchanged. */
export function publicEngineId(id: unknown): unknown {
  if (typeof id !== 'string' || !/allam/i.test(id)) return id;
  return engineId7b(id.replace(/^mishkat-allam@/i, ''));
}

const cleanReason = (r: unknown): unknown => (typeof r === 'string' && /allam/i.test(r) ? r.replace(BASE_MODEL, '').trim() || 'scored by Mishkat' : r);

type Crit = { rule?: unknown; reason?: unknown; [k: string]: unknown };
/** One graded answer as it leaves the server (teacher review, the learner's result): engine id, Mishkat diagnostics, criterion rules
 *  and reasons without the base model's name. Answers without a Mishkat7B grade are returned as they are. */
export function publicMishkatAnswer<T>(a: T): T {
  if (!a || typeof a !== 'object') return a;
  const x = a as unknown as { engine?: unknown; mishkat?: { version?: unknown }; criteria?: Crit[]; criterionScores?: Crit[]; grader?: unknown };
  const touched = /allam/i.test(JSON.stringify([x.engine, x.mishkat, x.grader, x.criteria, x.criterionScores]));
  if (!touched) return a;
  const fix = (list?: Crit[]) => (Array.isArray(list) ? list.map((c) => ({ ...c, ...(c.rule !== undefined ? { rule: publicEngineId(c.rule) } : {}), ...(c.reason !== undefined ? { reason: cleanReason(c.reason) } : {}) })) : list);
  const plain = typeof (a as { toObject?: () => unknown }).toObject === 'function' ? (a as unknown as { toObject: () => typeof x }).toObject() : x;
  return {
    ...plain,
    ...(plain.engine !== undefined ? { engine: publicEngineId(plain.engine) } : {}),
    ...(plain.grader !== undefined && typeof plain.grader === 'string' ? { grader: plain.grader.replace(/^mishkat:(.*)$/i, (_m, id: string) => `mishkat:${publicEngineId(id)}`) } : {}),
    ...(plain.mishkat ? { mishkat: { ...plain.mishkat, ...(plain.mishkat.version !== undefined ? { version: publicEngineId(plain.mishkat.version) } : {}) } } : {}),
    ...(plain.criteria ? { criteria: fix(plain.criteria) } : {}),
    ...(plain.criterionScores ? { criterionScores: fix(plain.criterionScores) } : {}),
  } as unknown as T;
}
