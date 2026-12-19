# Interest picker for learners

Owner go: 19 Dec 2026 ("ابنيها"). lms-test only; test.enara.app is frozen until Mohamed reopens it.

## What it is
- Look (owner, 19 Dec: the first icon cards looked too childish): calm chips like the Calm tutor chat: white, a thin grey line icon, one blue for chosen ones (the icon stays, with a check beside the label), no coloured circles.
- In the new-account product tour (`frontend/components/ProductTour.tsx`), right after Welcome, a learner sees a grid of icon cards (Reddit style) and picks **3 to 5** interests. "Save" stays off below 3; a 6th card cannot be added; "Not now" moves on without saving; "Skip tour" ends the tour as before.
- Later, the learner changes them from the account menu, **My interests** (classic header and Spark shell), in a dialog with the same grid.
- One language on screen at a time: the learner's screen language (`uiLanguage`), Arabic (fusha, right to left) or English, with a ع / EN button that saves the choice (the same setting as the Assignments page's button).

## Data and rules (learner memory phase 3, docs/tutor/LEARNER_MEMORY_PHASE1.md)
- Fixed list only, no free text: the 16 codes of `INTERESTS` in `backend/src/models/LearnerMemory.ts` (animals, football, sports, music, art, cooking, games, science, space, cars, travel, reading, films, nature, technology, fashion). Labels and icons: `frontend/components/InterestPicker.tsx`.
- Saved with the existing `PUT /api/learning/students/me/profile` (learners may write only their own interests; teachers cannot; school admins and parents can, as before). Up to 5 codes; the 3-minimum is the picker's own rule.
- Same `LearnerProfile` record a parent or school admin edits, so the tutor's brief line "Interests (for examples when it fits; never ask about them)" reads it whoever chose (`profileLines`, `memoryLines`: course-page tutor and the floating panel with `panelContext`).
- Nothing sensitive; deleted with the learner (studentErasure), as every learner-memory record.
- Off with the `learnerProfile` engine switch: the API answers 404 and the step and the menu item are not shown.

## Checks
- E2E scenario 91 (`e2e/tests/91-interest-picker.spec.ts`): Arabic tour at phone width, 3-to-5 rule, save, "Not now", English from the account menu, admin read, teacher and other learner refused.
- The suite's "Skip tour" handlers also match the Arabic label (تخطّي الجولة).
