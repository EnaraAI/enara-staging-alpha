// Redesign step 4 (docs/ux/UX_REDESIGN_PLAN.md): the teacher's seven sections and the numbers on the
// Spark "Today" cards. Pure frontend modules, imported directly.
import { describe, expect, it } from 'vitest';
import { teacherSections } from '../../frontend/components/spark/teacherNav';
import { sectionOfPage } from '../../frontend/components/spark/studentNav';
import { teacherToday } from '../../frontend/components/spark/teacherTodayStats';
import { SCHOOL_ADMIN_PAGES, staffPageAllowed } from '../../frontend/services/roleRouting';

// The school-staff menu ids (frontend/components/Layout.tsx staffMenuItems), before the teacher filter.
const STAFF_MENU = [
  'dashboard', 'live-avatars', 'course-intelligence', 'institution-analytics', 'students', 'curriculum', 'assignments', 'credits',
  'engagement', 'learning-objectives', 'class-insights', 'school-insights', 'teaching', 'assessment-builder', 'class-assignments',
  'grading', 'question-bank', 'lesson-planner', 'documents', 'ai-chat', 'outcomes', 'learning-events',
];
const teacherMenu = (extra: string[] = []) =>
  [...STAFF_MENU, ...extra].filter((id) => staffPageAllowed('teacher', id)).map((id) => ({ id, label: id }));

describe('teacher sections (frontend components/spark/teacherNav.ts)', () => {
  it('puts every page a teacher can open into the seven sections, Today first', () => {
    const s = teacherSections(teacherMenu(['parents-admin']));
    expect(s.map((x) => x.label)).toEqual(['Today', 'Classes', 'Assessments', 'Grading', 'Lesson plans', 'Content', 'Ask Enara']);
    expect(s[0].tabs[0].page).toBe('teaching');
    expect(s.find((x) => x.id === 'assessments')!.tabs.map((t) => t.label)).toEqual(['Create', 'Review', 'Assign', 'Question bank']);
    expect(s.find((x) => x.id === 'classes')!.tabs.map((t) => t.page)).toContain('parents-admin');
  });

  it('never shows a school-admin page to a teacher', () => {
    const pages = teacherSections(teacherMenu()).flatMap((x) => x.tabs.map((t) => t.page));
    for (const p of SCHOOL_ADMIN_PAGES) expect(pages).not.toContain(p);
    expect(pages).not.toContain('parents-admin');
  });

  it('keeps a page no section names under "More" instead of dropping it', () => {
    const s = teacherSections([...teacherMenu(), { id: 'saudi', label: 'Saudi tools' }]);
    expect(s[s.length - 1]).toEqual({ id: 'more', label: 'More', tabs: [{ page: 'saudi', label: 'Saudi tools' }] });
    expect(sectionOfPage(s, 'question-bank')?.id).toBe('assessments');
    expect(sectionOfPage(s, 'lms-activity-tutor')).toBeUndefined();
  });
});

describe('teacher Today numbers (frontend components/spark/teacherTodayStats.ts)', () => {
  it('adds up the overview and lists the busiest class first', () => {
    const t = teacherToday({
      review: { exceptions: 1, openAppeals: 2, grading: 3, oldestWaitingHours: 5 },
      classes: [
        { id: 'a', courseName: 'Maths 6A', students: 24, awaitingReview: 0, missing: 1 },
        { id: 'b', courseName: 'English 6B', students: 22, awaitingReview: 4, missing: 2 },
      ],
      followUps: [{ id: 'f1', studentName: 'Omar', action: 'check_in', overdue: true }, { id: 'f2', studentName: 'Mona', action: 'check_in' }],
    });
    expect(t).toMatchObject({ needsYou: 3, beingGraded: 3, oldestWaitingHours: 5, awaitingReview: 4, missing: 3, students: 46, overdueFollowUps: 1 });
    expect(t.classes.map((c) => c.id)).toEqual(['b', 'a']);
  });

  it('counts missing numbers as 0, as the classic dashboard shows them', () => {
    const t = teacherToday({ classes: [{ id: 'a', courseName: 'Maths' }] });
    expect(t).toMatchObject({ needsYou: 0, awaitingReview: 0, missing: 0, students: 0, oldestWaitingHours: null, overdueFollowUps: 0 });
  });
});
