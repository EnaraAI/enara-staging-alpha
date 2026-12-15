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
`integrity: { enabled }`. The page shows the student **nothing** about it: no notice line, in either language (the owner's
decision, 14 Dec 2026; step 1 had shipped a one-line notice, removed in step 2).

There is no camera, no microphone, and no screen capture. Answer text and pasted or copied text are **never** sent, only lengths.

### The client

The client is `frontend/services/examIntegrity.ts` (the recorder) and `frontend/components/ExamIntegrity.tsx` (the hook). How it sends:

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

## Flags (the store)

Collection `exam_integrity_flags`, model `ExamIntegrityFlag`. It is generic: a detector is a `type` + `source` and its evidence is
JSON.

| Field | Meaning |
|---|---|
| `id`, `institutionId`, `studentId`, `attemptId`, `assessmentId`, `assignmentId`, `classId`, `subject`, `assessmentTitle` | what was flagged (copied for the list's filters) |
| `type` | snake_case, 2–40 characters: `weak_but_correct`, `score_jump`, `speed`, `tab_leave`, `paste` (track A); others for B and C (e.g. `two_places`) |
| `source` | snake_case, 2–30 characters: who raised it, e.g. `rules` (track A), `mishkat` (track B), `device` (track C) |
| `strength` | `low`, `medium` or `high` |
| `route` | where it goes: `flag_teacher` (shown to the teacher and the director), `trigger_confirmation` (kept out of their view; starts the silent confirmation question, step 8) or `signal_only` (stored only: context for other flags and tuning). Only `flag_teacher` flags are returned by the staff endpoints. A change is written to `history` (`route_changed`) |
| `score` | 0..1, optional (the detector's own number) |
| `reason` | `{ ar, en }`: one sentence each, Arabic in فصحى, shown to staff |
| `evidence` | JSON for the review page, at most 20 KB. Facts only (counts, times, levels), never student text |
| `status` | `new` → `normal` (طبيعي) or `needs_followup` (يحتاج متابعة) |
| `reviewedBy`, `reviewedByName`, `reviewedAt`, `reviewNote` | the last review |
| `confirmation` | step 8: the confirmation question's result, shown next to the flag |
| `detectorVersion` | which version of the detector raised it |
| `history[]` | `{ at, by, action: raised / strength_changed / route_changed / reviewed, from, to, note }` |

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
- `GET /attempts/:attemptId` gives `{ attempt, summary, events, flags }`. It is 404 when the attempt is out of scope. `flags`
  (route `flag_teacher` only): `id type source strength route score reason evidence status reviewedByName reviewedAt reviewNote
  confirmation detectorVersion createdAt updatedAt`.

## Rule-based flags (steps 2 and 2b)

Code: `backend/src/examIntegrity/rules.ts` (the rules, pure), `runRules.ts` (gathers the facts from the database), and
**`rules.config.ts` (every threshold, one file)**. They make no AI calls. Flags have `source: 'rules'` and
`detectorVersion: RULES_VERSION` (`rules-v2` since step 2b; `rules-v1` raised `weak_but_correct`, which step 2b replaced with
`unexpected_correct`; old `weak_but_correct` flags stay as they were and the page still shows them).

When they run, for schools with the switch on only, in the background (never delaying or changing a grade):

- when a grade is final: class assignments in `services/grading.ts` `updateLearningIntelligence`; self-paced tests at submit;
- when the page's last batch of events (`attempt_closed`) arrives after the submit;
- in the daily cron (`/api/cron/daily`, job `examIntegrity`): graded attempts of the last 14 days, again, since classmates who
  submit later change the class numbers.

**Routing:** `RULES.routes` in `rules.config.ts` sets each rule's `route` (step 2b, owner-approved):

| Route key | Route | What happens |
|---|---|---|
| `unexpected_correct` | `flag_teacher` | z at or above the 0.1% level: a **medium** flag for the teacher and the director. The 2 silent confirmation questions (step 8) are asked too; their result is shown as evidence and does not change the flag |
| `unexpected_correct_review` | `trigger_confirmation` | z at the 1% review level, **only with 30+ questions**: no flag at first. The 2 confirmation questions are asked; a medium flag only when both are wrong (step 8 sets `confirmation.bothWrong`; a re-run then keeps it `flag_teacher`). Skipped for 10–29 questions |
| `score_jump`, `speed`, `tab_leave`, `paste` | `signal_only` | context only: stored, shown on another flag's detail ("Context from this test"), never a flag on their own |

Changing a route is a config change only; the next run (the daily sweep covers 14 days) moves existing flags and writes it to
their history.

Running again is safe: one flag per attempt and rule, updated in place, and a review is never reset. A rule that no longer finds
anything leaves an existing flag as it is. When the data is too thin, a rule raises nothing.

A question is **hard** when its difficulty (1–5) is at least 4, or its Bloom level (1–6) at least 4, or at most 40% of at least 5
classmates got it right.

| Type | Raised when | Strength |
|---|---|---|
| `unexpected_correct` | far more answers right than the student's level **before the test started** and the questions' difficulty predict (track B's model, below). Only questions that cannot be guessed count (typed numeric, short answer, written; never multiple choice or true/false), at least 10 of them | medium |
| `score_jump` | score ≥ 60% and at least 25 points above the average of the student's last 3–5 graded tests in the same subject (other tests, before this one), and at least 2 standard deviations. Not on a retake | +25 low, +35 medium, +50 high |
| `speed` | a hard question right in at most 35% of the class median time for it (at least 5 classmates' times) and at most 50% of the student's own median on the other questions (at least 3). Under 3 s counts twice | 1 low, 2 medium, 3 high |
| `tab_leave` | leaves of at least 2 s (page hidden, or another window) | 3 leaves or 60 s away: low; 5 or 180 s medium; 10 or 420 s high |
| `paste` | pastes of at least 20 characters into written answers | 1 answer or 20 characters: low; 2 or 150 medium; 4 or 500 high |

Each flag has its reason in Arabic (فصحى) and English, e.g. "حصل على 100٪ في هذا الاختبار، ومتوسطه في آخر 5 اختبارات في المادة
نفسها 0٪." Its evidence holds facts only: question and objective ids, levels before the test, times, counts, lengths and earlier
scores (never student text).

### Unexpected correct answers (`unexpected_correct`, step 2b)

Track B's model (`research/anti-cheat/thresholds.json`, "unexpected_correct"), numbers in `RULES.unexpectedCorrect`:

- For each question that cannot be guessed: p_i = sigmoid(logit(L_i) + logit(d_i) − logit(0.65)), clipped to [0.02, 0.98].
- L_i: P(mastery) before the start, not updated during the test: knowledge tracing kt-v1 with forgetting up to the start — the
  KT ledger where KT is on for the school, else kt-v1 replayed from the evidence recorded before the start (same engine, the
  skill's parameters; L0 0.2, T 0.1, S 0.1, G 0.02 free response, 0.25 multiple choice). The weakest of the question's objectives
  with at least 3 pieces of evidence; none → 0.5.
- d_i: classmates' right rate on the question in this test, with at least 5 classmates (the student left out); else 0.6.
- z = (answers right − Σp_i) / √Σp_i(1 − p_i). Right = marked correct or full points.
- Thresholds by number of questions (flag ~0.1% of honest students / review ~1%): 10–14: 6.13 / 3.71; 15–19: 6.14 / 4.01;
  20–29: 5.99 / 4.16; 30–39: 6.42 / 4.72; 40+: 6.41 / 5.12. To be recalibrated on real ENARA data.
- Evidence: `level` (flag or review), `z`, `thresholds`, `items`, `right`, `expected`, `confirm` (2 questions on the skill of the
  right answer the model expected least: `questionId`, `objectiveId`, `objectiveTitle`, `p`) and per question `right`, `p`,
  `level`, `levelSource` (`kt_ledger`, `kt_replay` or `default`), `classmatesRightRate`, `classmates` (at most 60, the least
  expected right answers first).
- Reason, e.g. "أجاب إجابةً صحيحة عن 9 من 10 أسئلةٍ مكتوبة، والمتوقع بحسب مستواه قبل الاختبار نحو 3." / "Answered 9 of 10
  written-answer questions correctly; from their level before this test, about 3 were expected."

### Confirmation questions (step 8)

When an `unexpected_correct` flag is raised at flag or review level (`backend/src/examIntegrity/confirmation.ts`):

- Two typed questions on the objective in `evidence.confirm` (the right answer the model expected least) that the student
  has not seen: first short-answer questions from the school's other published tests (not drafts or archived ones) that the
  student never started (answer at most 60 characters on one line, text not repeated from the flagged test), then approved
  numeric bank items on the objective's code (school or global, plain number, no unit). Picked in a fixed order per flag, so
  re-runs pick the same ones.
- They go into the student's normal review queue (`ReviewItem`, `sourceKey` `integrity-confirm:<flagId>:<n>`, due now,
  topic = objective title), first in the queue so a backlog of older reviews does not hold them back. The student sees an
  ordinary exercise ("Start review" on the dashboard): `/api/me/reviews` gives them `kind: "practice"`, Quick review labels
  them "Practice" / "تدريب", and the next step reads "Short practice questions" (never "questions you missed before"); a
  wrong answer does not say it comes back. Nothing mentions integrity. Quick review is in the student's screen language
  (`uiLanguage`: English, or Arabic right to left; `frontend/services/quickReviewText.ts`). They add no knowledge-tracing
  evidence, and each one is retired after its first answer.
- The flag's `confirmation`: `state` `sent` → `both_wrong` or `not_both_wrong` once both are answered (`right`, `bothWrong`,
  `answeredAt`), or `skipped` with `why` `no_objective` or `too_few_questions`. History: `confirmation_sent`,
  `confirmation_skipped`.
- The page: before sending, what will be asked; once sent, what was asked and the result; not asked, why ("لم تُطرح، إذ لا
  توجد أسئلةٌ كافية على هذا الهدف لم يرها من قبل").
- Flag level: the result is evidence only, shown beside the flag ("أجاب صحيحًا عن 1 من 2" / "1 of 2 answered right", "أخطأ في الاثنين" / "both answered wrong").
- Review level (route `trigger_confirmation`): both wrong moves the flag to `flag_teacher` (history `route_changed`), and the
  page says why it is shown. Anything else leaves it hidden from the teacher.
- Never punishes; at most one confirmation per flag (atomic claim on `confirmation: null`).

`summarizeEvents` also gives `periods`: each leave (`from`, `to`, `ms`, `kind` hidden or blur, `questionId`), at most 200.

## The exam integrity page (step 3)

"سلامة الاختبارات / Exam integrity" (`frontend/pages/teaching/ExamIntegrityPage.tsx`, page id `exam-integrity`), in the staff menu
(classic sidebar, and the Assessments section in the Spark design) for a teacher or the director of a school with the switch on
(`GET /status` answers 200). Fusha Arabic (right to left) or English, chosen on the page (remembered in this browser; the first
visit follows the browser's language). Works at phone width.

- **List:** the flags in the caller's scope, newest first, with the counts by status (All / New / Needs follow-up / Normal) and
  filters by class (or self-paced tests), test, strength and kind. Each row: strength, kind, status, the reason, the student, the
  class, the test and when it was raised.
- **Detail:** who, which test and when; the reason; the two buttons "طبيعي / Normal" and "يحتاج متابعة / Needs follow-up" with an
  optional note (the reviewer's name and time are stored, and every decision goes into the flag's history; a decision can be
  changed); the evidence: what the rule looked at (the questions by number, levels before the test, times, earlier scores, paste
  lengths; never student text), the page's recorded facts and each time away; the other flags on the same test.
  For `unexpected_correct` the evidence starts with one plain line ("أجاب صحيحًا عن 10 من 10، وكان المتوقع بحسب مستواه في هذا
  الهدف نحو سؤالٍ واحد. هذا أعلى بكثير من المعتاد."), then the questions, right answers, the expected number and the confirmation
  questions; the model's numbers (z and its threshold, and per question the chance of a right answer, the level before the test
  and the classmates' rate) are under "تفاصيل فنية / Technical details", closed at first.

Endpoints (same rules as above: the director the whole school, a teacher their classes, everyone else 403, switch off 404):

- `GET /flags?classId=&assessmentId=&strength=&status=&type=` gives `{ scope, flags, total, more, counts, filters }`. `classId=self`
  means self-paced tests. Only route `flag_teacher`. A bad filter is 400. At most the newest 2000 flags in scope are read and 200
  are returned (`more` says when there are more). Filter choices and counts are for everything in scope.
- `POST /flags/:flagId/review` with `{ status: 'normal' | 'needs_followup', note? }` gives the flag's new status, reviewer name,
  time and note. A flag the caller may not see (another class, a hidden route, another school) is 404.
- `GET /attempts/:attemptId` also gives `questionIds` (the test's question ids in order) so the page can say "Question 3".

## Installing Safe Exam Browser for a whole school (locked exams)

A locked exam opens SEB by itself when the student opens it in a normal browser (`docs/lms/LOCKED_EXAM_SEB.md`). That works
only where SEB is installed. Schools install it centrally, so students never install it themselves.

- **Windows (Intune, Configuration Manager or Group Policy):**
  - Deploy the official installer (`SEB_x.y.z_SetupBundle.exe`, from safeexambrowser.org) silently: `SEB_x.y.z_SetupBundle.exe /install /quiet /norestart`.
  - It registers the `seb://` and `sebs://` links.
  - Nothing exam-specific is needed: each ENARA exam carries its own settings (the `.seb` file).
- **macOS (Apple Business Manager or Apple School Manager, plus an MDM such as Jamf or Intune):**
  - Assign "Safe Exam Browser" from the Mac App Store as a device app, or push the `.pkg` from safeexambrowser.org.
  - Start SEB once on a test Mac and note which permissions macOS asks for. Grant the ones an MDM can grant in advance with a PPPC profile for SEB.
- **iPad (Apple School Manager plus an MDM):**
  - Assign Safe Exam Browser from the App Store ("SafeExamBrowser") as a device app.
  - Optional: Automatic Assessment Configuration lets SEB lock the iPad with no extra profile.
  - iPad/iPhone is also where students who came from Moodle sign in inside SEB with the one-time code.
- **Chrome and Edge (all platforms):**
  - The policy `AutoLaunchProtocolsFromOrigins` stops the browser's "Open Safe Exam Browser?" question, for ENARA only.
  - Example: `[{"protocol":"sebs","allowed_origins":["https://<school>.enara.app"]},{"protocol":"seb","allowed_origins":["https://<school>.enara.app"]}]`.
  - Set it through Intune or GPO (`Software\Policies\Google\Chrome` or `…\Microsoft\Edge`), or through the Google Admin console.
  - Without it, the student answers the question each time, unless they tick "Always allow".
- **Chromebooks:** SEB does not exist for ChromeOS. Use the in-platform lock (`docs/lms/PLATFORM_LOCK.md`); on a locked exam, a Chromebook student continues under it (below).
- **Limits:**
  - The browser has the last word: it asks first (unless the policy above is set), and does nothing when SEB is missing. Either way the student sees the usual box with "Open in Safe Exam Browser" after 3.5 seconds.
  - It does not open SEB by itself for a student who came from Moodle on a computer. SEB there cannot take the one-time sign-in code, so they would land on a sign-in page they cannot use. They continue under the in-platform lock. On iPad it works.
  - Safari on iPad/iPhone: still to be confirmed on the owner's iPhone.

## Never a lock-out: a locked exam without Safe Exam Browser (owner decision, 15 Dec 2026)

- **Fallback:** on a "Locked exam (Safe Exam Browser)" assignment, a request without a valid SEB Config Key / Browser Exam Key is
  not refused. The student takes the exam under the in-platform lock: the same rules first, heartbeats, closing on a tab or app
  switch, and the teacher's one-click reopen. The server enforces it (questions only after the rules are confirmed; heartbeats
  required), never the plain flow. SEB's auto-open still runs first; the box after it says, in the student's UI language only
  (fusha Arabic), that they can continue in the platform's locked mode, with a "Continue with the in-platform lock" button.
- **Mode on the attempt:** the server records the mode(s) used on the attempt (`AssessmentAttempt.examModes`: `seb`,
  `platform_lock`, `normal`, in order). The assignment page's roster shows "Taken in: Safe Exam Browser" or "Taken in: In-platform
  lock" (both in order when the student switched). The fallback lock's automatic close raises the same `auto_closed` flag.
- **Director setting:** "Safe Exam Browser is installed on our school's devices" (`Institution.examSettings.sebInstalled`), off
  by default. Only when it is on do teachers see "Locked exam (Safe Exam Browser)"; otherwise Normal and In-platform lock. The API
  refuses a new locked exam with `409 SEB_NOT_INSTALLED`. Existing locked exams in a school with it off keep working through the fallback.
- **Details and tests:** `docs/lms/LOCKED_EXAM_SEB.md`, `backend/test/lockedExam.test.ts` (tests 2, 8, 11 to 13),
  `e2e/tests/75-locked-exam.spec.ts`, `e2e/tests/80-platform-lock.spec.ts`.

## For track C

- Device and two-places checks: read `exam_integrity_events` by `(institutionId, deviceHash, at)` and by `(attemptId)` for
  `pages`/`devices`. IP addresses are not stored. If C needs them, store a hash, never the address.
- Shuffling and Safe Exam Browser do not change these stores. Raise C's flags with `source: 'device'` (or another snake_case
  name).
- In-platform lock (`docs/lms/PLATFORM_LOCK.md`): an automatic close writes the server's own event `attempt_auto_closed`
  (page and device `server`, never accepted from a page; left out of the summary's page and device counts) and raises a high
  flag `auto_closed` with `source: 'platform_lock'`. Its `evidence.reopenable` and `evidence.reopened` drive the Reopen button.

## For track B

- Thresholds for the rule-based flags: `backend/src/examIntegrity/rules.config.ts`. Bump `RULES_VERSION` with any change.
- Mishkat flags use `source: 'mishkat'` with their own `type`s, and the same `raiseFlag`.
