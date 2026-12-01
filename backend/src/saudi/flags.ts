// Saudi pack switches (docs/saudi/SAUDI_PACK.md). Per school, off by default, the same pattern as KT_ENGINE_ON_SCHOOLS: each
// switch is a comma list of school ids, set on lms-test only (deploy/lms-test.flags.json). A school id not in a list has the
// feature off. Every feature also needs the pack itself on for that school (LMS_SA_PACK_SCHOOLS).
//
//   LMS_SA_PACK_SCHOOLS      the pack: Saudi settings (two semesters, mark distribution, classification levels)
//   LMS_SA_IMPORT_SCHOOLS    PR 1: Noor / Madrasati Excel import and export
//   LMS_SA_ANALYSIS_SCHOOLS  PR 2: test analysis and remedial plans
//   LMS_SA_SPEC_SCHOOLS      PR 3: table of specifications
//   LMS_SA_LESSONS_SCHOOLS   PR 4: lesson plans on the school's template
//   LMS_SA_CURRICULUM_SCHOOLS PR 11: the school's textbook structure (grade, semester, subject, unit, lesson, pages)
//   LMS_SA_NAFS_SCHOOLS      PR 12: NAFS-style practice items (teacher-approved) and the readiness report
//
// test.enara.app never has these switches.
export const SA_FEATURES = ['pack', 'import', 'analysis', 'spec', 'lessons', 'parents', 'behaviour', 'portfolio', 'timesaved', 'curriculum', 'nafs'] as const;
export type SaFeature = (typeof SA_FEATURES)[number];

export const SA_FLAG_NAMES: Record<SaFeature, string> = {
  pack: 'LMS_SA_PACK_SCHOOLS',
  import: 'LMS_SA_IMPORT_SCHOOLS',
  analysis: 'LMS_SA_ANALYSIS_SCHOOLS',
  spec: 'LMS_SA_SPEC_SCHOOLS',
  lessons: 'LMS_SA_LESSONS_SCHOOLS',
  parents: 'LMS_SA_PARENTS_SCHOOLS',
  behaviour: 'LMS_SA_BEHAVIOUR_SCHOOLS',
  portfolio: 'LMS_SA_PORTFOLIO_SCHOOLS',
  timesaved: 'LMS_SA_TIMESAVED_SCHOOLS',
  curriculum: 'LMS_SA_CURRICULUM_SCHOOLS',
  nafs: 'LMS_SA_NAFS_SCHOOLS',
};

const listOf = (v: unknown) => String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/** Is this Saudi feature on for this school? Unknown school, empty list or missing pack: off. */
export function saFeatureOn(feature: SaFeature, institutionId: string | null | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!institutionId) return false;
  if (!listOf(env[SA_FLAG_NAMES.pack]).includes(institutionId)) return false;
  return feature === 'pack' || listOf(env[SA_FLAG_NAMES[feature]]).includes(institutionId);
}

/** Every feature's state for one school (the app's tabs). */
export function saFeatures(institutionId: string | null | undefined, env: NodeJS.ProcessEnv = process.env): Record<SaFeature, boolean> {
  return Object.fromEntries(SA_FEATURES.map((f) => [f, saFeatureOn(f, institutionId, env)])) as Record<SaFeature, boolean>;
}

/** Is the pack on for any school on this site? (The routes 404 when it is on for none.) */
export function saPackOnAnywhere(env: NodeJS.ProcessEnv = process.env): boolean {
  return listOf(env[SA_FLAG_NAMES.pack]).length > 0;
}
