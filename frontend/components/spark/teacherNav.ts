// The teacher menu in the Enara Spark design (docs/ux/UX_REDESIGN_PLAN.md, step 4): seven sections
// instead of a long list. Each section keeps the existing pages as its tabs, so every page id (and every
// link that opens one) still works.
//
//   Today         teaching (the teaching dashboard)
//   Classes       Class insights · Objectives · Outcomes · Parents · Accessibility
//   Assessments   Create (assessment-builder) · Review (assignments) · Assign (class-assignments) · Question bank · Exam integrity
//   Grading       grading
//   Lesson plans  Lesson planner · Curriculum
//   Content       documents
//   Ask Enara     ai-chat
//
// Built from the teacher's real menu (staffMenuItems), so a page the teacher can't open never shows, and a
// page added to the classic menu later lands under "More" instead of disappearing.

export type TeacherSectionId = 'today' | 'classes' | 'assessments' | 'grading' | 'lesson-plans' | 'content' | 'ask' | 'more';

export interface TeacherSection {
  id: TeacherSectionId;
  label: string;
  /** The section's pages, in tab order; the first one opens when the section is chosen. */
  tabs: { page: string; label: string }[];
}

const SPEC: { id: Exclude<TeacherSectionId, 'more'>; label: string; tabs: { page: string; label: string }[] }[] = [
  { id: 'today', label: 'Today', tabs: [{ page: 'teaching', label: 'Today' }] },
  {
    id: 'classes', label: 'Classes',
    tabs: [{ page: 'class-insights', label: 'Class insights' }, { page: 'learning-objectives', label: 'Objectives' }, { page: 'outcomes', label: 'Outcomes' }, { page: 'parents-admin', label: 'Parents' }, { page: 'accessibility', label: 'Accessibility' }],
  },
  {
    id: 'assessments', label: 'Assessments',
    tabs: [{ page: 'assessment-builder', label: 'Create' }, { page: 'assignments', label: 'Review' }, { page: 'class-assignments', label: 'Assign' }, { page: 'question-bank', label: 'Question bank' }, { page: 'exam-integrity', label: 'Exam integrity · سلامة الاختبارات' }],
  },
  { id: 'grading', label: 'Grading', tabs: [{ page: 'grading', label: 'Grading' }] },
  { id: 'lesson-plans', label: 'Lesson plans', tabs: [{ page: 'lesson-planner', label: 'Lesson planner' }, { page: 'curriculum', label: 'Curriculum' }] },
  { id: 'content', label: 'Content', tabs: [{ page: 'documents', label: 'Documents' }] },
  { id: 'ask', label: 'Ask Enara', tabs: [{ page: 'ai-chat', label: 'Ask Enara' }] },
];

export interface SectionSpec<Id extends string> { id: Id; label: string; tabs: { page: string; label: string }[] }

/** Sections from the pages a role's menu offers: each spec keeps only the tabs the menu has, empty sections
 *  drop out, and every menu page no spec names goes under "More" (so nothing disappears). */
export function buildSections<Id extends string>(spec: SectionSpec<Id>[], menu: { id: string; label: string }[]): { id: Id | 'more'; label: string; tabs: { page: string; label: string }[] }[] {
  const offered = new Set(menu.map((m) => m.id));
  const used = new Set<string>();
  const sections: { id: Id | 'more'; label: string; tabs: { page: string; label: string }[] }[] = [];
  for (const s of spec) {
    const tabs = s.tabs.filter((t) => offered.has(t.page) && !used.has(t.page));
    tabs.forEach((t) => used.add(t.page));
    if (tabs.length) sections.push({ id: s.id, label: s.label, tabs });
  }
  const rest = menu.filter((m) => !used.has(m.id)).map((m) => ({ page: m.id, label: m.label }));
  if (rest.length) sections.push({ id: 'more', label: 'More', tabs: rest });
  return sections;
}

/** The teacher's sections from the pages their menu offers (ids and labels of staffMenuItems). */
export function teacherSections(menu: { id: string; label: string }[]): TeacherSection[] {
  return buildSections(SPEC, menu);
}
