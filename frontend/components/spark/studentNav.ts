// The student menu in the Enara Spark design (docs/ux/UX_REDESIGN_PLAN.md, step 3): five sections
// instead of seven tabs. Each section keeps the existing pages as its tabs, so every page id (and every
// link that opens one, e.g. "See all results") still works.
//
//   Home         Today (dashboard) · Study plan
//   My courses   courses
//   Assignments  To do (assignments-student) · Assessments (the old assessments list)
//   Tutor        opens the AI tutor panel (not a page)
//   Progress     My progress (knowledge map) · Results

export type StudentSectionId = 'home' | 'courses' | 'assignments' | 'tutor' | 'progress';

export interface StudentSection {
  id: StudentSectionId;
  label: string;
  /** The section's pages, in tab order; the first one opens when the section is chosen. Empty for Tutor. */
  tabs: { page: string; label: string }[];
}

export interface StudentFeatures {
  progress: boolean;
  assignments: boolean;
  studyPlan: boolean;
  /** The old assessments list (shown only while a student still has old-style assessments). */
  oldAssessments: boolean;
}

export function studentSections(f: StudentFeatures): StudentSection[] {
  const sections: StudentSection[] = [
    { id: 'home', label: 'Home', tabs: [{ page: 'dashboard', label: 'Today' }, ...(f.studyPlan ? [{ page: 'study-plan', label: 'Study plan' }] : [])] },
    { id: 'courses', label: 'My courses', tabs: [{ page: 'courses', label: 'My courses' }] },
  ];
  const work = [
    ...(f.assignments ? [{ page: 'assignments-student', label: 'To do' }] : []),
    ...(f.oldAssessments ? [{ page: 'assessments', label: 'Assessments' }] : []),
  ];
  if (work.length) sections.push({ id: 'assignments', label: 'Assignments', tabs: work });
  sections.push({ id: 'tutor', label: 'Tutor', tabs: [] });
  sections.push({
    id: 'progress',
    label: 'Progress',
    tabs: [...(f.progress ? [{ page: 'progress', label: 'My progress' }] : []), { page: 'results', label: 'Results' }],
  });
  return sections;
}

/** The section a page belongs to; pages outside the menu (an LMS activity, an assessment) belong to none. */
/** Pages opened from a list (no tab of their own) light up the section of the list they came from. */
export const PARENT_PAGE: Record<string, string> = { 'student-profile': 'students', 'student-analytics': 'students' };
export const navPageOf = (page: string) => PARENT_PAGE[page] ?? page;

export function sectionOfPage<S extends { tabs: { page: string }[] }>(sections: S[], page: string): S | undefined {
  return sections.find((s) => s.tabs.some((t) => t.page === page));
}
