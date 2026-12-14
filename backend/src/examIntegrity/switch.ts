// Exam integrity (anti-cheating track A, docs/lms/ANTI_CHEAT.md): one per-school switch, the same pattern as the Saudi pack and
// KT_ENGINE_ON_SCHOOLS. LMS_EXAM_INTEGRITY_SCHOOLS is a comma list of school ids, set on lms-test only (deploy/lms-test.flags.json).
// A school not in the list records nothing and gets no flags. test.enara.app never has it.
export const EXAM_INTEGRITY_FLAG = 'LMS_EXAM_INTEGRITY_SCHOOLS';

const listOf = (v: unknown) => String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/** Is exam integrity on for this school? No school, an empty list or a school not listed: off. */
export function examIntegrityOn(institutionId: string | null | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!institutionId) return false;
  return listOf(env[EXAM_INTEGRITY_FLAG]).includes(institutionId);
}

/** Is it on for any school on this site? (The staff routes answer 404 when it is on for none.) */
export function examIntegrityOnAnywhere(env: NodeJS.ProcessEnv = process.env): boolean {
  return listOf(env[EXAM_INTEGRITY_FLAG]).length > 0;
}

/** The schools it is on for (the daily sweep). */
export function examIntegritySchools(env: NodeJS.ProcessEnv = process.env): string[] {
  return listOf(env[EXAM_INTEGRITY_FLAG]);
}
