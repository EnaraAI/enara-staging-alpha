import { afterEach, describe, expect, it } from 'vitest';
import { parentMapView, progressMapEnabled, reviewDue, viewerCurriculumIds } from '../src/services/progressMap';

// Progress map (docs/lms/PLAN_PROGRESS_MAP.md): the data-separation rules that need no database.

describe('the switch', () => {
  afterEach(() => { delete process.env.PARENT_PROGRESS_MAP_ENABLED; });
  it('off unless set', () => {
    expect(progressMapEnabled()).toBe(false);
    process.env.PARENT_PROGRESS_MAP_ENABLED = 'true';
    expect(progressMapEnabled()).toBe(true);
    process.env.PARENT_PROGRESS_MAP_ENABLED = 'off';
    expect(progressMapEnabled()).toBe(false);
  });
});

describe('a teacher sees only the subjects they teach this student', () => {
  const classes = [
    { curriculumId: 'ENG', instructorIds: ['t-eng'] },
    { curriculumId: 'MATH', instructorIds: ['t-math', 't-both'] },
    { curriculumId: 'SCI', instructorIds: ['t-both'] },
    { curriculumId: null, instructorIds: ['t-eng'] },
  ];
  it('their own subjects only', () => {
    expect(viewerCurriculumIds({ id: 't-eng', role: 'teacher' }, classes)).toEqual(['ENG']);
    expect(viewerCurriculumIds({ id: 't-both', role: 'teacher' }, classes)).toEqual(['MATH', 'SCI']);
  });
  it('a teacher of none of the student\'s classes sees nothing', () => {
    expect(viewerCurriculumIds({ id: 't-other', role: 'teacher' }, classes)).toEqual([]);
    expect(viewerCurriculumIds({ id: 't-eng', role: 'teacher' }, [])).toEqual([]);
  });
  it('the student and the school\'s admin are not narrowed', () => {
    expect(viewerCurriculumIds({ id: 's1', role: 'student' }, classes)).toBeNull();
    expect(viewerCurriculumIds({ id: 'a1', role: 'admin' }, classes)).toBeNull();
  });
});

describe('review due', () => {
  const now = new Date('2026-12-12T10:00:00Z');
  it('only a scheduled review whose time has come', () => {
    expect(reviewDue({ scheduled: true, nextReviewAt: new Date('2026-12-11T10:00:00Z') }, now)).toBe(true);
    expect(reviewDue({ scheduled: true, nextReviewAt: '2026-12-13T10:00:00Z' }, now)).toBe(false);
    expect(reviewDue({ scheduled: false, nextReviewAt: new Date('2026-12-01T10:00:00Z') }, now)).toBe(false);
    expect(reviewDue({ scheduled: true }, now)).toBe(false);
    expect(reviewDue(undefined, now)).toBe(false);
  });
});

describe('what a parent sees', () => {
  const objectives = [
    { id: 'o1', code: 'ENG-1', title: 'Daily routines', curriculumId: 'ENG', masteryStatus: 'mastered', masteryEstimate: 0.93, evidenceCount: 7, lessonIds: ['l1'], reviewDue: true },
    { id: 'o2', code: 'ENG-2', title: 'Past simple', curriculumId: 'ENG', masteryStatus: 'developing', masteryEstimate: 0.41, evidenceStrength: 'moderate', isGap: true, weakPrerequisites: [{ id: 'o1', code: 'ENG-1', depth: 1 }] },
    { id: 'o3', code: 'M-1', title: 'Fractions', curriculumId: 'MATH', masteryStatus: 'not_assessed', masteryEstimate: null },
    { id: 'o4', code: 'M-2', title: 'Equations', curriculumId: 'MATH', masteryStatus: 'proficient', masteryEstimate: 0.8 },
    { id: 'o5', code: 'M-3', title: 'Ratios', curriculumId: 'MATH', masteryStatus: 'something-new' },
  ];
  const view = parentMapView(objectives, new Map([['ENG', 'English'], ['MATH', 'Maths']]));
  it('subjects with their skills, in three plain states, and reviews due', () => {
    expect(view.subjects.map((s) => s.name)).toEqual(['English', 'Maths']);
    expect(view.subjects[0].skills).toEqual([
      { id: 'o1', title: 'Daily routines', state: 'mastered', reviewDue: true },
      { id: 'o2', title: 'Past simple', state: 'learning', reviewDue: false },
    ]);
    expect(view.subjects[0].counts).toEqual({ mastered: 1, learning: 1, not_started: 0, reviewDue: 1 });
    expect(view.subjects[1].counts).toEqual({ mastered: 1, learning: 0, not_started: 2, reviewDue: 0 });
    expect(view.totals).toEqual({ mastered: 2, learning: 1, not_started: 2, reviewDue: 1 });
  });
  it('no scores, estimates, evidence, codes or lesson ids reach a parent', () => {
    const text = JSON.stringify(view);
    for (const hidden of ['masteryEstimate', 'evidence', 'ENG-1', 'M-1', 'lessonIds', 'weakPrerequisites', 'isGap', '0.93', '0.41', 'masteryStatus']) expect(text, hidden).not.toContain(hidden);
    for (const s of view.subjects) for (const k of s.skills) expect(Object.keys(k).sort()).toEqual(['id', 'reviewDue', 'state', 'title']);
  });
});
