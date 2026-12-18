# Plan: give the floating tutor panel the course and lesson

Status: plan only, for lms-test. Nothing is built until Mohamed says "go". Dec 18, 2026.

## Where things stand (code on lms-test-live, b3e1c69)

- The floating panel (`frontend/components/AIAssistant.tsx:179`) creates every session with
  `createTutorSession(undefined, undefined, 'AI Tutor chat')`, so it has no course and no lesson.
- The Moodle "AI tutor session" activity (`frontend/pages/LmsActivity.tsx`) knows the class
  (`classId`, from `lms_contexts.enaraClassId`), but its Start button only calls `onOpenTutor()`.
  The class is dropped.
- Learner memory, assessment errors and the teaching method all come from one place:
  `buildTeachingContext` in `backend/src/services/learningContext.ts`. It returns nothing unless the
  session resolves to a learning objective (`resolveTeachingObjective`: the session's objective, or an
  approved objective on the session's lesson). A course alone resolves to "none".
- So even passing the course is not enough. The panel also needs an objective when there is no lesson.

## Teaching methods today (same gate)

- Picked in `pedagogyPolicy.ts` (ped-v2) and `lessonPlanner.ts` (planner2), only inside `buildObjectiveContext`.
- Order: teacher-assigned method → weak prerequisite (remediation) → misconception type (analogy,
  worked example, error analysis) → mastery level (Socratic when no evidence, direct instruction,
  guided practice, independent practice, retrieval practice when mastered).
- planner2 first picks a lesson shape (PPP, TTT, task-based, listen-and-do) from age, level, goal and a
  3-item quick check, then the main method inside it.
- methodFromEvidence: the method that worked for this learner before (from the whatWorks data) can win.
- KT methods (retrievalFirst, fadeByMastery) act only where KT is on: LT-SCHOOL-A and SA-RIYADH-DEMO.
- On in `deploy/lms-test.flags.json`: planner2, methodFromEvidence, levelExplicit, reviewFirst,
  spacedReview, oneTaskMethod, switchMove. Off: methodSelect.
- The floating panel gets none of this today. It gets ordinary tutoring.

## The plan

1. **Panel takes a context.** Add optional `courseId`, `lessonId` and `objectiveId` props to `AIAssistant`.
   When they change, start a new session with them, or reuse the last session for the same lesson.
   - App passes them from the page the student is on: the course page's open lesson, an assignment's
     course, or the Moodle activity's class.
   - `LmsActivity` passes `classId` to `onOpenTutor(classId)`. `buildCourseTree` already accepts a class id.
2. **No lesson, only a course** (the usual Moodle case). Add a fallback in `resolveTeachingObjective`,
   behind a new engine switch `panelContext`:
   - first, the objective of the top item in the learner's workOn list for that course;
   - else, the weakest approved objective in the course's current lesson (first lesson not completed);
   - else, none.
   It is recorded as resolution `course_fallback`, so it can be told apart in the logs.
3. **No course at all** (dashboard, or a student with several courses). Keep ordinary tutoring, but still
   add the learner brief: profile, last session's summary, and the top 3 workOn items across courses.
   Today those lines only come with an objective, so this needs a small split in `learningContext.ts`.
4. **The header shows what the tutor is on.** A small line under "ENARA Tutor", like "Math · Fractions",
   so the student knows the tutor knows. Tapping it lets them switch to "General".
5. **Checks.**
   - Unit tests for the fallback order and the no-course brief.
   - A new E2E scenario:
     - open the Moodle tutor activity as a seeded student with a released wrong answer;
     - the first reply's stored plan names that objective and a method;
     - the header shows the course;
     - the panel opened from the dashboard still works with no course.
   - A read-only E2E step that reads `/api/learning/settings` and the school's flags as school admin, and
     logs whether adaptive pedagogy is on and shadow mode is off for each seeded school.
6. **Rollout.** Branch `claude/tutor-lms-panel-context`, PR with E2E, auto-deploy to lms-test only,
   switch `panelContext` on in `deploy/lms-test.flags.json`. Off means today's behaviour.

## Adaptive pedagogy and shadow mode on lms-test

- `backend/src/maintenance/lmsTestSeed.ts:116` turns every school feature on for the lms-test schools,
  `adaptive_pedagogy_enabled` included, and never sets `learningSettings.shadowMode`, whose default is off.
- So it should be on. I couldn't read the live database from here, though. Step 5 adds the read-only check.

## Not in this plan

- No change to what the tutor reads or how the method is picked.
- No Moodle section-to-lesson mapping. A teacher-chosen lesson on the Moodle activity (custom parameter
  `enara_lesson`) could come later.
- AI stays paused on lms-test except SA-RIYADH-DEMO and SA-JEDDAH-WAAD.
