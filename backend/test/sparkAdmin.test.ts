// Redesign step 5 (docs/ux/UX_REDESIGN_PLAN.md): the school admin's seven sections and the numbers on the
// Spark Overview cards. Pure frontend modules, imported directly.
import { describe, expect, it } from 'vitest';
import { adminSections } from '../../frontend/components/spark/adminNav';
import { teacherSections } from '../../frontend/components/spark/teacherNav';
import { attentionList, coursesByRisk, weekTrend } from '../../frontend/components/spark/adminOverviewStats';

// The school-admin menu ids (frontend/components/Layout.tsx staffMenuItems), every optional page switched on.
const ADMIN_MENU = [
  'dashboard', 'live-avatars', 'course-intelligence', 'institution-analytics', 'students', 'curriculum', 'assignments', 'credits',
  'engagement', 'learning-objectives', 'class-insights', 'school-insights', 'teaching', 'assessment-builder', 'class-assignments',
  'grading', 'question-bank', 'lesson-planner', 'documents', 'ai-chat', 'outcomes', 'people', 'age-bands', 'usage', 'savings',
  'learning-events', 'lms', 'lms-status', 'parents-admin', 'bus-admin', 'saudi', 'avatar-characters',
].map((id) => ({ id, label: id }));

describe('school admin sections (frontend components/spark/adminNav.ts)', () => {
  it('fits all ~30 admin pages into seven sections, Overview first, nothing under "More"', () => {
    const s = adminSections(ADMIN_MENU);
    expect(s.map((x) => x.label)).toEqual(['Overview', 'People', 'Classes & courses', 'Assessments', 'Insights', 'AI tutor', 'Settings']);
    expect(s[0].tabs[0].page).toBe('dashboard');
    const pages = s.flatMap((x) => x.tabs.map((t) => t.page));
    expect(pages.sort()).toEqual(ADMIN_MENU.map((m) => m.id).sort());
  });

  it('shows only the pages the school has switched on', () => {
    const s = adminSections(ADMIN_MENU.filter((m) => !['lms', 'lms-status', 'saudi', 'bus-admin'].includes(m.id)));
    expect(s.map((x) => x.id)).not.toContain('settings');
    expect(s.find((x) => x.id === 'people')!.tabs.map((t) => t.page)).not.toContain('bus-admin');
  });

  it('teachers keep their own seven sections', () => {
    expect(teacherSections([{ id: 'teaching', label: 'x' }, { id: 'grading', label: 'y' }]).map((x) => x.id)).toEqual(['today', 'grading']);
  });
});

describe('admin Overview numbers (frontend components/spark/adminOverviewStats.ts)', () => {
  const wk = (n: number[]) => n.map((v, i) => ({ weekStart: `w${i}`, label: `W${i}`, activeStudents: v, lessonsCompleted: 0, assessmentsSubmitted: 0, tutorQuestions: 0 }));

  it('leaves out the current, unfinished week and compares the last two full weeks', () => {
    expect(weekTrend(wk([10, 12, 15, 3]), 'activeStudents')).toEqual({ trend: [10, 12, 15], change: 3 });
    expect(weekTrend(wk([10, 4]), 'activeStudents')).toEqual({ trend: [], change: null });
    expect(weekTrend(undefined, 'activeStudents')).toEqual({ trend: [], change: null });
  });

  it('lists the reasons for attention largest first and drops empty ones', () => {
    expect(attentionList({ atRiskStudents: 5, lowScores: 2, inactive: 4, overdue: 0, notStarted: 1 }, 14).map((r) => [r.label, r.count]))
      .toEqual([['No activity for 14+ days', 4], ['Low scores', 2], ['Not started yet', 1]]);
    expect(attentionList(undefined)).toEqual([]);
  });

  it('puts the courses with the most students at risk first', () => {
    expect(coursesByRisk([{ courseName: 'B', atRiskStudents: 1 }, { courseName: 'A', atRiskStudents: 1 }, { courseName: 'C', atRiskStudents: 3 }]).map((c) => c.courseName))
      .toEqual(['C', 'A', 'B']);
  });
});
