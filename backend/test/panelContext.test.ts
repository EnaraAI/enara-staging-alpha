import { afterEach, describe, expect, it } from 'vitest';
import { engineV2 } from '../src/services/engineV2';
import { noCourseBrief, pickCourseObjective } from '../src/services/learningContext';

// panelContext (docs/tutor/PANEL_LESSON_PLAN.md): the floating tutor panel and the Moodle tutor activity know the course but
// usually not the lesson. The objective then comes from the top error to work on in that course, else the weakest objective
// of the current lesson, else none.
const objectives = [
  { id: 'o-a', code: 'MATH-1', lessonIds: ['l-1'] },
  { id: 'o-b', code: 'MATH-2', lessonIds: ['l-2'] },
  { id: 'o-c', code: 'MATH-3', lessonIds: ['l-2'] },
];

describe('panelContext: course fallback objective', () => {
  it('the top error to work on in this course wins', () => {
    const r = pickCourseObjective({ objectives, errorObjectiveIds: ['o-c', 'o-a'], mastery: new Map(), currentLessonId: 'l-2' });
    expect(r.objectiveId).toBe('o-c');
  });
  it('errors on objectives of another course are skipped', () => {
    const r = pickCourseObjective({ objectives, errorObjectiveIds: ['other-course-objective', 'o-a'], mastery: new Map(), currentLessonId: 'l-2' });
    expect(r.objectiveId).toBe('o-a');
  });
  it('no error: the weakest objective of the current lesson (unassessed counts as 0.5)', () => {
    const r = pickCourseObjective({ objectives, errorObjectiveIds: [], mastery: new Map([['o-b', 0.8]]), currentLessonId: 'l-2' });
    expect(r.objectiveId).toBe('o-c');
    expect(r.candidates).toEqual(['o-c', 'o-b']);
  });
  it('a tie is broken by code', () => {
    const r = pickCourseObjective({ objectives, errorObjectiveIds: [], mastery: new Map(), currentLessonId: 'l-2' });
    expect(r.objectiveId).toBe('o-b');
  });
  it('no error and no current lesson, or a lesson with no objective: none (ordinary tutoring)', () => {
    expect(pickCourseObjective({ objectives, errorObjectiveIds: [], mastery: new Map() }).objectiveId).toBeUndefined();
    expect(pickCourseObjective({ objectives, errorObjectiveIds: [], mastery: new Map(), currentLessonId: 'l-9' }).objectiveId).toBeUndefined();
  });
});

describe('panelContext switch', () => {
  afterEach(() => { delete process.env.ENARA_ENGINE_V2; });
  it('is named-only: "all" does not turn it on', () => {
    process.env.ENARA_ENGINE_V2 = 'all';
    expect(engineV2('panelContext')).toBe(false);
    process.env.ENARA_ENGINE_V2 = 'workOn,panelContext';
    expect(engineV2('panelContext')).toBe(true);
  });
  it('off: no learner brief for a turn with no course (today\'s behaviour)', async () => {
    process.env.ENARA_ENGINE_V2 = 'workOn,sessionMemory,learnerProfile';
    expect(await noCourseBrief({ institutionId: 'SCHOOL', studentId: 'S1', firstTurn: true })).toBeNull();
  });
});
