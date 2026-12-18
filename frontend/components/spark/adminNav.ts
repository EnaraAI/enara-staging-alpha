// The school admin menu in the Enara Spark design (docs/ux/UX_REDESIGN_PLAN.md, step 5): seven sections
// instead of ~30 menu items. Each section keeps the existing pages as its tabs, so every page id still works.
//
//   Overview           dashboard
//   People             Accounts · Students · Parents · Bus · Age bands · Accessibility
//   Classes & courses  Classes (teaching) · Curriculum · Lesson plans · Documents
//   Assessments        Create · Review · Assign · Grading · Question bank · Exam integrity
//   Insights           School · Classes · Courses · Outcomes · Objectives · Governance · Research · Learning events
//   AI tutor           Live avatars · Ask Enara · Characters · AI credits · Usage · Savings
//   Settings           LMS connections · LMS status · Saudi tools
//
// Built from the admin's real menu (staffMenuItems), so a page the school hasn't switched on never shows,
// and a page added to the classic menu later lands under "More".
import { buildSections, type SectionSpec } from './teacherNav';

export type AdminSectionId = 'overview' | 'people' | 'classes' | 'assessments' | 'insights' | 'ai' | 'settings' | 'more';

const SPEC: SectionSpec<Exclude<AdminSectionId, 'more'>>[] = [
  { id: 'overview', label: 'Overview', tabs: [{ page: 'dashboard', label: 'Overview' }] },
  {
    id: 'people', label: 'People',
    tabs: [{ page: 'people', label: 'Accounts' }, { page: 'students', label: 'Students' }, { page: 'parents-admin', label: 'Parents' }, { page: 'bus-admin', label: 'Bus' }, { page: 'age-bands', label: 'Age bands' }, { page: 'accessibility', label: 'Accessibility' }],
  },
  {
    id: 'classes', label: 'Classes & courses',
    tabs: [{ page: 'teaching', label: 'Classes' }, { page: 'curriculum', label: 'Curriculum' }, { page: 'lesson-planner', label: 'Lesson plans' }, { page: 'documents', label: 'Documents' }],
  },
  {
    id: 'assessments', label: 'Assessments',
    tabs: [{ page: 'assessment-builder', label: 'Create' }, { page: 'assignments', label: 'Review' }, { page: 'class-assignments', label: 'Assign' }, { page: 'grading', label: 'Grading' }, { page: 'question-bank', label: 'Question bank' }, { page: 'exam-integrity', label: 'Exam integrity · سلامة الاختبارات' }],
  },
  {
    id: 'insights', label: 'Insights',
    tabs: [
      { page: 'school-insights', label: 'School' }, { page: 'class-insights', label: 'Classes' }, { page: 'course-intelligence', label: 'Courses' },
      { page: 'outcomes', label: 'Outcomes' }, { page: 'learning-objectives', label: 'Objectives' }, { page: 'institution-analytics', label: 'Governance' },
      { page: 'engagement', label: 'Research' }, { page: 'learning-events', label: 'Learning events' },
    ],
  },
  {
    id: 'ai', label: 'AI tutor',
    tabs: [{ page: 'live-avatars', label: 'Live avatars' }, { page: 'ai-chat', label: 'Ask Enara' }, { page: 'avatar-characters', label: 'Characters' }, { page: 'credits', label: 'AI credits' }, { page: 'usage', label: 'Usage' }, { page: 'savings', label: 'Savings' }],
  },
  { id: 'settings', label: 'Settings', tabs: [{ page: 'lms', label: 'LMS connections' }, { page: 'lms-status', label: 'LMS status' }, { page: 'saudi', label: 'Saudi tools' }] },
];

export function adminSections(menu: { id: string; label: string }[]) {
  return buildSections(SPEC, menu);
}
