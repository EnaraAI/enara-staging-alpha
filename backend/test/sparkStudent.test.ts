import { describe, expect, it } from 'vitest';
import { sectionOfPage, studentSections } from '../../frontend/components/spark/studentNav';
import { averageProgress, newestFirst, scoreSummary } from '../../frontend/components/spark/studentHomeStats';

// Redesign step 3 (docs/ux/UX_REDESIGN_PLAN.md): the student's Spark menu has five sections, each keeping
// the existing pages as tabs, and the Home cards' numbers come only from the student's own data.

const all = { progress: true, assignments: true, studyPlan: true, oldAssessments: true };

describe('student Spark menu (frontend components/spark/studentNav.ts)', () => {
  it('has five sections and keeps every classic page as a tab', () => {
    const sections = studentSections(all);
    expect(sections.map((s) => s.label)).toEqual(['Home', 'My courses', 'Assignments', 'Tutor', 'Progress']);
    const pages = sections.flatMap((s) => s.tabs.map((t) => t.page)).sort();
    expect(pages).toEqual(['assessments', 'assignments-student', 'courses', 'dashboard', 'progress', 'results', 'study-plan']);
  });

  it('drops tabs for features that are off, and the Assignments section when it would be empty', () => {
    const sections = studentSections({ progress: false, assignments: false, studyPlan: false, oldAssessments: false });
    expect(sections.map((s) => s.id)).toEqual(['home', 'courses', 'tutor', 'progress']);
    expect(sections.find((s) => s.id === 'progress')?.tabs.map((t) => t.page)).toEqual(['results']);
    expect(sections.find((s) => s.id === 'home')?.tabs.map((t) => t.page)).toEqual(['dashboard']);
  });

  it('finds the section of a page, so links like "See all results" light the right menu item', () => {
    const sections = studentSections(all);
    expect(sectionOfPage(sections, 'results')?.id).toBe('progress');
    expect(sectionOfPage(sections, 'study-plan')?.id).toBe('home');
    expect(sectionOfPage(sections, 'assessments')?.id).toBe('assignments');
    expect(sectionOfPage(sections, 'lms-tutor')).toBeUndefined();
  });
});

describe('student Home numbers (frontend components/spark/studentHomeStats.ts)', () => {
  it('averages scored results only, oldest to newest for the trend', () => {
    const s = scoreSummary([
      { score: 90, date: '2026-12-03' }, { score: undefined, date: '2026-12-04' }, { score: 60, date: '2026-12-01' }, { score: 75, date: '2026-12-02' },
    ]);
    expect(s).toEqual({ average: 75, count: 3, trend: [60, 75, 90], change: null });
  });

  it('gives a change only with six or more scores: last three against the three before', () => {
    const s = scoreSummary([50, 50, 50, 70, 70, 70].map((score, i) => ({ score, date: `2026-12-0${i + 1}` })));
    expect(s.change).toBe(20);
  });

  it('says nothing (null, no trend) when there is no data', () => {
    expect(scoreSummary([])).toEqual({ average: null, count: 0, trend: [], change: null });
    expect(scoreSummary([{ score: 80 }]).trend).toEqual([]);
    expect(averageProgress([])).toBeNull();
    expect(averageProgress([{ progressPct: 40 }, { progressPct: 61 }])).toBe(51);
  });

  it('lists recent results newest first, whatever order the API sends', () => {
    const list = [{ id: 'a', date: '2026-11-20' }, { id: 'b', date: '2026-12-08' }, { id: 'c', date: '2026-12-01' }];
    expect(newestFirst(list).map((r) => r.id)).toEqual(['b', 'c', 'a']);
    expect(list.map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });
});
