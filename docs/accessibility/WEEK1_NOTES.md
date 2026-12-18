# Accessibility, week 1: settings set by the teacher

The owner said "go" on 18 Dec 2026. lms-test only.

A teacher or the director (workspace admin) sets accessibility settings for a student or for a whole class. The student gets them
switched on and locked: there is no student page or route that changes them. A student who wants a change asks their teacher.
Arabic and English are equal everywhere: every new line is in both, and Arabic lines are right to left.

## The switch

`LMS_ACCESSIBILITY_ENABLED: "true"` (`deploy/lms-test.flags.json`; the Docker E2E stack sets it too).

Off (or unset): every new route answers 404, the menu item is hidden, and the student's pages are exactly as before. Saved
settings stay in the database and do nothing.

**Rollback:** remove the feature entry from `deploy/lms-test.flags.json` (or set the switch to anything but `true`). Nothing to undo
in the database; the collection `accessibility_profiles` can stay.

## The settings

| Field | Values | What the student gets |
|---|---|---|
| `textSize` | 100, 150, 200 | the whole page's text at that size |
| `highContrast` | on/off | yellow on black, with clear borders and focus outlines |
| `reduceMotion` | on/off | no animations or transitions (the device's own "reduce motion" is honoured too, whenever settings exist) |
| `readAloud` | on/off | a "Read aloud" button (the device's own voice) on lesson text, quiz questions and tutor replies |
| `captionsDefault` | on/off | live call captions start on (the student can still turn them off for that call) |
| `visualAlerts` | on/off | live call: a flashing "Your turn" bar when the tutor finishes, and the "about 2 minutes left" bar flashes |
| `typeInsteadOfSpeaking` | on/off | live call: a typed answer box; speaking exam: the typed answer box is offered and chosen at the start (marked as a written accommodation, as before) |
| `extraWaitSeconds` | 0, 3, 6 | live call: the tutor waits that much longer after the student stops before answering; more words in that time join the answer. The tutor's nudge after a question waits longer too |
| `noPronunciationMarks` | on/off | live call: no pronunciation clips are scored or shown |

**Presets** (Sight, Hearing, Speech) only fill in the form; they are not stored.

- Sight: text 200%, high contrast, reduce motion, read aloud.
- Hearing: captions on, visual alerts.
- Speech: type instead of speaking, 6 extra seconds, no pronunciation marks.

Also, while the switch is on and the student has settings: the page's `lang` and `dir` follow the student's interface language
(Arabic: `ar`, right to left). With the switch on, speech typing in the course tutor listens in Arabic for an Arabic course (it was
always English).

## Who can do what

| | Read | Write |
|---|---|---|
| Director (admin) | the whole school | any student or class in the school |
| Teacher | the classes they teach and the students in them | the same |
| Academic manager | the whole school | no (403) |
| Student | only their own effective settings (`GET /api/me/accessibility`) | no (403; there is no student write route) |

The school always comes from the signed-in account. A student or class in another school, or (for a teacher) one they don't teach,
is not found (404). Every change is written to the audit log (`accessibility_profile_changed`, with the old and new settings).

## Class and student: which wins

1. A student's own settings win as a whole (nothing from the class is mixed in).
2. Without their own settings, the student's classes count. With several classes, each field takes the most support: the largest
   text size and wait, and a switch is on if any class has it on.
3. Neither: nothing changes for that student.

The staff page shows each student's effective settings and where they come from.

## Routes

- `GET /api/accessibility`: the page's list (classes and students in reach, their settings, effective settings, `canEdit`).
- `PUT /api/accessibility/students/:id` and `PUT /api/accessibility/classes/:id`: body `{ "settings": { ...all nine fields } }`, or
  `{ "settings": null }` to clear. Every field is required, with the exact values above; anything else is 400.
- `GET /api/me/accessibility`: the student's effective settings, `locked: true`.

A class here is a course class (`CourseInstance`).

## Where it is

- Backend: `models/AccessibilityProfile.ts`, `services/accessibility.ts`, `controllers/accessibility.controller.ts`,
  `routes/accessibility.routes.ts`; the typed speaking answer in `services/speakingExam.ts`; pronunciation in `avatar.controller.ts`.
- Front end: `pages/workspace/AccessibilitySettings.tsx` (menu: Accessibility · إمكانية الوصول, for teachers, directors and
  academic managers), `services/accessibility.ts`, `components/AccessibilityStudent.tsx` (the student's locked note and Read
  aloud), `accessibility.css`, `components/enara/LiveAvatarModal.tsx`, `services/avatarVoice.ts`.

## Tests

- `backend/test/accessibility.test.ts`: the switch, validation, who may write, and the class/student rule.
- `backend/test/accessibilityRoutes.test.ts`: the routes with a database (a teacher of another class, a student, another school,
  audit, clearing).
- `e2e/tests/85-accessibility.spec.ts`: the director sets the presets for a student; the student sees large text, high contrast,
  the locked note, captions on at the start of a live call and the typed answer box; a teacher of another class and a teacher of
  another school are refused. It clears the settings at the end.

## Known limits

- With the Arabic interface the whole page turns right to left; some English-only staff labels then read right to left too.
- Read aloud uses the device's voices; a device with no Arabic voice reads Arabic poorly.
- Sign language is not part of week 1.
