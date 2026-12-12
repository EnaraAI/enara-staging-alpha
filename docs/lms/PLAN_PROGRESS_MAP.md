# Progress map: backend routes (owner go, 12 Dec 2026)

Switch: `PARENT_PROGRESS_MAP_ENABLED` (default off; on for lms-test in `deploy/lms-test.flags.json`). test.enara.app: frozen until Mohamed reopens.

## What already existed (not rebuilt)

- Data: `StudentObjectiveMastery` (mastery per skill), `LearningObjective` (skills, lessons, prerequisites), `ObjectiveRetentionState` (review schedule per skill).
- `GET /api/learning/students/:studentId/knowledge-map`: the learner's map. Student: own only. Teacher: only a student in a class they teach. Admin: own school.
- `GET /api/learning/classes/:classId/insights`: the class summary (heatmap, common gaps). Teacher: only their own class. Admin: own school.

## What this adds (switch on)

1. **Parent route** `GET /api/parents/learners/:studentId/progress-map`
   - Only a parent with an active link to that child (`requireLearner`); any other child is 403. The school's "parent access: off" and an ended link still apply.
   - Plain view only: per subject, each skill as `mastered` / `learning` / `not_started`, plus `reviewDue`, and counts. No scores, estimates, evidence, codes or lesson ids (an allow-list in `parentMapView`).
   - A school without mastery tracking: `available: false`, empty.
2. **Reviews due on the map**: each skill on the knowledge map gets `reviewDue` and `nextReviewAt`.
3. **Teacher's view narrowed to their subject**: on a student's map a teacher now sees only the skills of the subjects they teach that student (before: every subject of the student). The class summary was already limited to the class's teacher.

## Data separation (who sees what)

| Viewer | Sees |
|---|---|
| Student | own map, all subjects |
| Parent | own linked child only, plain view |
| Teacher | students of their classes, their own subject(s) only; class summary of their own classes |
| School admin | own school |
| Another school's teacher/admin | nothing (404) |

## Tests

- `backend/test/progressMap.test.ts` (no database): the teacher's subjects, review due, the parent view's allow-list.
- E2E scenario 72: student, two teachers of different subjects, a teacher and admin of another school, three parents (own child, another child of the same school, another school), and the class summary.

## Open (owner's decision)

- **Results held for the teacher (Parents P3):** a parent's skill states are computed from all the child's answers, including work the teacher has not released yet. No score is shown, but a state can change before release. Say if states should wait for the release too.
- **Screens:** this is backend only. The parent page and the student page for the map are not built.
