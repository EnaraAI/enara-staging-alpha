# Exam integrity (anti-cheating): schema note

Owner's plan, approved 14 Dec 2026 ("go", 7:55 PM Cairo). Tracks: **A** builds the stores, the rule-based flags, the review page and
the confirmation question; **B** tunes the thresholds and adds Mishkat flags; **C** adds shuffling, device and two-places checks
and Safe Exam Browser. This note is for tracks B and C.

**The rule:** the system raises a **flag with evidence** and never punishes on its own. It never changes a grade, never blocks a
submission, and never tells the student they were flagged. Flags are seen only by the teacher (their own classes) and the director
(the school admin, the whole school). Parents and students never see them.

## The switch

`LMS_EXAM_INTEGRITY_SCHOOLS`: a comma list of school ids (institutionId). On lms-test it is `SA-RIYADH-DEMO`
(`deploy/lms-test.flags.json`); in the e2e stack it is the same (`e2e/docker-compose.yml`, scenario 74). Off for a school means:

- nothing is recorded;
- the exam page shows no notice;
- `/api/exam-integrity/*` answers 404 for that school's staff.

When no school has it, the whole `/api/exam-integrity` router is 404. Code: `backend/src/examIntegrity/switch.ts`.

test.enara.app: frozen until Mohamed reopens.

## What is recorded (step 1)

Covered: ENARA's own two test-taking pages.

- **Class assignments**: `frontend/pages/StudentAssignments.tsx`, all questions on one page. A question counts as "opened" when
  most of it comes into view, or when the student taps or types in it.
- **Self-paced tests**: `frontend/pages/AssessmentInterface.tsx`, one question per screen. The question shown is the one opened.

Not covered:

- Moodle quizzes, which are taken inside Moodle where ENARA has no page.
- The kids app quizzes (Tutor track).

The start-attempt responses (`POST /api/me/assignments/:id/attempts`, `POST /api/me/assessments/:id/attempts`) carry
`integrity: { enabled }`. When it is on, the page shows one line to the student, in their language:

- Arabic: "حرصًا على عدالة الاختبار، تسجّل هذه الصفحة مغادرتك لها ولصق النصوص أو نسخها (دون محتواها). لا تُستخدم الكاميرا ولا الميكروفون."
- English: "To keep tests fair, this page notes when you leave it and when you paste or copy text (never the text itself). No camera or
  microphone is used."

There is no camera, no microphone, and no screen capture. Answer text and pasted or copied text are **never** sent, only lengths.

### The client

The client is `frontend/services/examIntegrity.ts` (the recorder) and `frontend/components/ExamIntegrity.tsx` (the hook and the
notice). How it sends:

- Events are queued and sent every 10 s, or at 20 events, in batches of at most 50.
- A page going to the background sends at once (keepalive), since it may never come back.
- Retries are safe: the server stores each `(attemptId, pageId, seq)` once.
- A 429, a 5xx or a network error retries; any other refusal stops the recorder.
- A device id is kept in `localStorage` key `enara_exam_device`. The server stores only a hash of it with the school id.

### Endpoint

`POST /api/me/exam-integrity/events` (students only).

```json
{ "attemptId": "…", "device": "8-64 [A-Za-z0-9-]", "pageId": "…", "sentAt": 1765700000000, "framed": false,
  "events": [ { "type": "paste", "at": 1765700000000, "seq": 7, "questionId": "q2", "textLength": 22 } ] }
```

Responses:

- `200 { enabled, recorded, duplicates, dropped }`.
- `enabled: false`: the school's switch is off, and the page stops.
- `400`: a bad batch, with the field named.
- `404`: not the student's attempt.
- `409 ATTEMPT_CLOSED`: more than 10 min after the submit. Last batches up to 10 min after the submit are accepted.

The server's own rules:

- Times use the server clock. Each batch's clock skew (`now − sentAt`) is applied, and the original client time is kept as
  `clientAt`.
- Events from before the attempt started (with 2 min of grace) or from the future (1 min) are dropped.
- At most 3000 events per attempt.

### Collection `exam_integrity_events` (model `ExamIntegrityEvent`)

| Field | Meaning |
|---|---|
| `id`, `institutionId`, `studentId`, `attemptId` | who and which attempt (`AssessmentAttempt.id`) |
| `kind` | `assignment` or `assessment` (self-paced) |
| `assessmentId`, `assignmentId` | the test; `assignmentId` is null for self-paced |
| `type` | see the list below |
| `questionId` | the question it happened on (null for page-level events) |
| `at` / `clientAt` / `receivedAt` | server-clock time / the browser's own time / when stored. Removed after 180 days (TTL on `receivedAt`) |
| `awayMs` | on `page_visible` and `window_focus`: how long the student was away |
| `textLength` | on `paste` and `copy`: number of characters, never the text |
| `answerLength` | on `question_answered` for written answers: number of characters (none for a choice) |
| `deviceHash` | sha256(`institutionId:device`), first 32 hex characters. The same browser gives the same hash within one school |
| `pageId`, `seq` | one page load, and the event's order on it. A second `pageId` means a reload or a second tab or device |
| `ua` | browser family only, e.g. `Chrome/Android` |
| `framed` | the page ran inside a frame (LMS). Blur is not recorded in frames, because a frame loses focus too easily |

Event types:

| Type | Meaning |
|---|---|
| `attempt_opened` | the page started recording |
| `question_opened` | a question was shown or worked on (not repeated while it stays current) |
| `question_answered` | an answer was chosen; for typed answers, sent after 2.5 s without typing |
| `page_hidden`, `page_visible` | the tab or app went to the background, then came back |
| `window_blur`, `window_focus` | another window took the focus while the page stayed visible. A blur inside a hidden period is not counted twice |
| `paste`, `copy` | in an answer box (paste) or anywhere on the page (copy) |
| `attempt_closed` | submitted, or the page was left |

Indexes:

- unique `(attemptId, pageId, seq)`;
- `(attemptId, at)`;
- `(institutionId, assessmentId, type)`;
- `(institutionId, deviceHash, at)`, for track C;
- `(studentId, at)`;
- TTL on `receivedAt`.

### Summary

`summarizeEvents(events, { endAt })` in `backend/src/examIntegrity/summary.ts` is pure, with no database. It gives:

- **Totals:** `leaves` (`hiddenLeaves` + `blurLeaves`), `awayMs`, `longestAwayMs`, `pastes`, `pasteChars`, `copies`, `pages`,
  `devices`.
- **Per question:** `firstOpenedAt`, `firstAnsweredAt`, `viewToAnswerMs` (from first shown to first answer, minus time away),
  `leaves`, `awayMs`, `pastes`, `pasteChars`, `copies`, `answerLength`.

Rules:

- Away time is paired per page.
- A period still open at the end runs to `endAt` (the submit).
- `viewToAnswerMs` never makes an answer look faster than it was.

## Flags (the store; detectors from step 2)

Collection `exam_integrity_flags`, model `ExamIntegrityFlag`. It is generic: a detector is a `type` + `source` and its evidence is
JSON.

| Field | Meaning |
|---|---|
| `id`, `institutionId`, `studentId`, `attemptId`, `assessmentId`, `assignmentId`, `classId`, `subject`, `assessmentTitle` | what was flagged (copied for the list's filters) |
| `type` | snake_case, 2–40 characters: `weak_but_correct`, `score_jump`, `speed`, `tab_leave`, `paste` (track A); others for B and C (e.g. `two_places`) |
| `source` | snake_case, 2–30 characters: who raised it, e.g. `rules` (track A), `mishkat` (track B), `device` (track C) |
| `strength` | `low`, `medium` or `high` |
| `score` | 0..1, optional (the detector's own number) |
| `reason` | `{ ar, en }`: one sentence each, Arabic in فصحى, shown to staff |
| `evidence` | JSON for the review page, at most 20 KB. Facts only (counts, times, levels), never student text |
| `status` | `new` → `normal` (طبيعي) or `needs_followup` (يحتاج متابعة) |
| `reviewedBy`, `reviewedByName`, `reviewedAt`, `reviewNote` | the last review |
| `confirmation` | step 8: the confirmation question's result, shown next to the flag |
| `detectorVersion` | which version of the detector raised it |
| `history[]` | `{ at, by, action: raised / strength_changed / reviewed, from, to, note }` |

Indexes:

- unique `(attemptId, type, source)`: one flag per detector per attempt;
- `(institutionId, status, createdAt)`;
- `(institutionId, classId, createdAt)`;
- `(institutionId, assessmentId)`;
- `(studentId, createdAt)`.

Writes go only through `backend/src/examIntegrity/flagStore.ts`:

- `raiseFlag(input)` creates the flag or updates it (strength, score, reason, evidence). Raising it again never resets a review.
  A strength change is written to `history`.
- `reviewFlag(id, 'normal' | 'needs_followup', reviewer, note?)`. `new` is refused. Who may review is checked by the caller with
  `scope.ts`.

Both collections are removed when a student is erased (`services/studentErasure.ts`, `docs/multi-class/ARCHIVE_NOTES.md`).

## Who sees what (`backend/src/examIntegrity/scope.ts`)

| Role | Sees |
|---|---|
| `admin` (the director) | every attempt and flag of their school |
| `teacher` | **assignments:** attempts whose assignment's class is one they teach. **Self-paced tests:** the student is in the group of one of their classes, and the test is their own or on that class's curriculum. So the science teacher of 7A does not see a maths test of 7A |
| everyone else | 403: student, parent, academic manager, ENARA staff. Easy to add if the owner wants it |
| a school with the switch off | 404 |

Staff endpoints (`/api/exam-integrity`, `Cache-Control: no-store`):

- `GET /status` gives `{ enabled, scope: 'school' | 'classes', classes }`.
- `GET /attempts/:attemptId` gives `{ attempt, summary, events }`. It is 404 when the attempt is out of scope.

## For track C

- Device and two-places checks: read `exam_integrity_events` by `(institutionId, deviceHash, at)` and by `(attemptId)` for
  `pages`/`devices`. IP addresses are not stored. If C needs them, store a hash, never the address.
- Shuffling and Safe Exam Browser do not change these stores. Raise C's flags with `source: 'device'` (or another snake_case
  name).

## For track B

- Thresholds for the rule-based flags will be in one config file from step 2, named here when it lands.
- Mishkat flags use `source: 'mishkat'` with their own `type`s, and the same `raiseFlag`.
