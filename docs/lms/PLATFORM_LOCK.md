# In-platform lock (anti-cheating)

An exam mode for written class assignments. The student takes the test in ENARA's own page, in full screen where the device
allows it. If they leave the page, the test closes at once and the answers so far are submitted. The teacher or the director
reopens it with one click, and the student carries on in the same attempt.

Each assignment has one exam mode:

- **Normal:** any browser, nothing locked.
- **In-platform lock:** this page.
- **Locked exam (Safe Exam Browser):** `docs/lms/LOCKED_EXAM_SEB.md`. A student without Safe Exam Browser takes it under this
  lock (its fallback, any format, whether or not this page's switch is on). Offered only when the director ticks "Safe Exam
  Browser is installed on our school's devices".

## The switch

`LMS_EXAM_PLATFORM_LOCK_ENABLED=true` (lms-test: `deploy/lms-test.flags.json`; e2e stack: `e2e/docker-compose.yml`).

- **Off:**
  - The mode is not offered.
  - The API refuses `platformLock: { enabled: true }` with `409 PLATFORM_LOCK_UNAVAILABLE`.
  - Nothing is enforced: locked assignments start like normal ones.
  - Attempts closed so far stay submitted. They can still be reopened while the switch is on.
- **test.enara.app:** frozen until Mohamed reopens it.

## Teacher and director

- **New assignment:** "Exam mode" offers Normal, In-platform lock and Locked exam (Safe Exam Browser), only the modes this site
  has switched on.
  - In-platform lock is for written answers only. Another format goes back to Normal.
  - A locked mode closes the AI tutor until the assignment ends, because opening the tutor would leave the page.
- **School default:** the director sets it on Class assignments ("School default exam mode"). It starts as Normal.
  - New assignment starts with the default. The teacher can still choose another mode.
  - The default is used by the page only. An API create without `platformLock` stays Normal.
- **Assignment page:** "In-platform lock: on/off", with a button. A change applies to attempts that start afterwards. An
  attempt already started keeps how it started.
- **Roster:**
  - A test the lock closed shows "Closed automatically: <reason> · <time>" with **Reopen**.
  - After a reopen it shows "Reopened by <name> · <time>".
- **Exam integrity page** (schools with exam integrity on):
  - Each close raises a high flag `auto_closed` (`source: platform_lock`), reason «أُغلق الاختبار تلقائيًا بسبب مغادرة الصفحة».
  - **Reopen / إعادة فتح** is on the flag. It is the same action as on the roster.
- **API:**
  - `platformLock: { enabled }` on `POST /api/assignments` and `PATCH /api/assignments/:id`.
  - Errors: `400 PLATFORM_LOCK_WRITTEN_ONLY`; `400 EXAM_MODE_CONFLICT` together with a locked exam.
  - `GET/PUT /api/assignments/exam-settings` `{ defaultMode }`. Only the director can PUT.
  - Audit log: `assignment_platform_lock_changed`, `school_exam_default_changed`.

## Student

1. **Start, or Continue, shows the rules first**, in the student's UI language only (Arabic right to left):
   - stay on the page;
   - opening another tab or app, leaving the page, or leaving full screen closes the test and submits the answers so far;
   - refreshing or closing the page also closes it;
   - copy, paste and the right-click menu are off;
   - the teacher can reopen it.

   No question is sent before the student confirms (`POST …/attempts` without `platformLockAccepted: true` gives
   `409 PLATFORM_LOCK_CONFIRM`).
2. **Confirming asks for full screen** (inside the click, as browsers require).
   - iPhone Safari has no full screen for pages, so only the "left the page" rule applies there.
   - An LMS frame without `allow="fullscreen"` also has none.
3. **While the test is open** (`frontend/components/PlatformLock.tsx`):
   - **Closes it:**
     - `visibilitychange` to hidden (another tab or app, phone locked, page closed);
     - `pagehide`;
     - leaving full screen (only after full screen was entered);
     - leaving the exam page inside ENARA.
   - **Never closes it:** a blur alone (focus moving to another window).
   - **Blocked:** copy, cut, paste, drop and the right-click menu.
   - **A heartbeat every 5 seconds** while the page is visible.
4. **The close**:
   - `POST …/attempts/:attemptId/leave { why, answers }` with `keepalive`, so it lands even while the page closes. It carries
     the answers on screen, unsaved ones too.
   - The page then shows "This test was closed / أُغلق هذا الاختبار" with the reason and the time.
   - There is no new attempt until the teacher reopens this one (`409 PLATFORM_LOCK_CLOSED`).

## Server (authoritative)

`backend/src/services/platformLock.ts`, `controllers/meAssignments.controller.ts`, `controllers/platformLock.controller.ts`.

- **A close is a real submit**, by `system:platform-lock`: the saved draft plus what the leaving page sent. It is graded like
  any submit (answer-key questions at once; open answers by the grader or the teacher).
  - It happens once. A second signal, or the student's own submit that got there first, changes nothing.
  - If the submit fails, the attempt stays open.
- **Silent page:** an attempt whose last heartbeat (or draft save) is older than 30 seconds is closed as `heartbeat_lost`, with
  the saved answers only.
  - It is checked on every request about the attempt: page load, start, save, submit, heartbeat, and the teacher's assignment
    page.
  - A daily cron sweeps the rest (`cron.routes.ts`, `platformLock`).
- **Restarts never count:** the 30 seconds are counted from the later of the last heartbeat and the server's own start, so a
  deploy never closes a test.
- **Time limit:** over the time limit, the time limit closes it (saved answers only), not the lock.
- **Recorded on the attempt** (`AssessmentAttempt.platformLock`): `acceptedAt`, `lastBeatAt`, `closedAt`, `why`
  (`page_hidden` | `fullscreen_exit` | `heartbeat_lost`), `closes`, and `reopens[]` (`at`, `by`, `byName`, `expiresAt`).
  `reopenCount` is on the attempt too.
- **Exam integrity** (`LMS_EXAM_INTEGRITY_SCHOOLS`): each close writes the server's own event `attempt_auto_closed` (page and
  device `server`) and raises the flag.
  - A page can never send this event (`400`).
  - The integrity summaries leave it out of the page and device counts.
- **Rate limits:** heartbeat and leave have their own limit of 120 per minute per user, and are left out of the general per-IP
  limit (a whole year group behind one school IP).

## Reopen (`POST /api/assignments/:id/attempts/:attemptId/reopen`)

- **Who:** the class's teacher (their own classes) or the director (the whole school). Nobody else, ENARA staff included (403).
- **Refused (409):**
  - `NOT_AUTO_CLOSED`: not closed by the lock, or already reopened;
  - `ASSIGNMENT_CLOSED`: open the assignment again first;
  - `NEWER_ATTEMPT`;
  - `GRADING_RUNNING`: the grader is working on it, try again in a minute;
  - `OTHER_ATTEMPT_OPEN`.
- **The same attempt goes back to in progress:**
  - the student's answers come back as the draft;
  - no clock runs until the student confirms the rules again;
  - with a time limit, the time that was left when it closed counts from the reopen (for a silent page, the time left at its
    last heartbeat, since the close itself can come much later).
- **After the due date:** an extension for that student to the end of that time, or 30 minutes without a time limit. It is
  recorded like a teacher's extension.
- **The grade is undone everywhere it went:**
  - **Attempt:** score, points, grading status, release, submit time and the grader's bookkeeping are cleared. The history keeps
    every step.
  - **Learning evidence:** the attempt's graded events are marked `supersededBy: reopen:<attempt>:<n>`, and the evidence made
    from them is invalidated (kept, with who and why), so mastery is computed again without them. The next grade writes new
    events under keys with `:r<n>` (`services/grading.ts` `evidenceKeyBase`).
  - **Grade ledger:** a `reopened` entry ("Reopened by a teacher (closed automatically before)").
  - **LMS gradebook:** the cell is cleared while the attempt is open again: no score, `InProgress` / `NotReady`, with the
    comment "Reopened by the teacher…". This applies with the "latest" policy, or "best" when no other attempt counts. The new
    grade is sent when it is submitted again.
  - **Exam integrity flag:** `evidence.reopenable` becomes false, with who reopened it and when, and a history line.
  - **Audit log:** `assignment_attempt_reopened`.
- **Cannot be undone:** an email or notification already sent about the first result (for example to a parent).
- **A second close** after a reopen raises the same flag again (reopenable again) and can be reopened again.

## Tests

- `backend/test/platformLock.attempts.test.ts`, in English and Arabic:
  - the rules first; heartbeat; blur refused;
  - leave closes with saved and unsaved answers, graded right;
  - silent for 30 s; restart protection; a student's own submit is never a close; an attempt started before the lock;
  - the flag and the server event;
  - the reopen undoes the attempt, evidence, ledger and LMS, then the student finishes and the new grade counts with new
    evidence keys;
  - extension after the due date; the school default.
- `e2e/tests/80-platform-lock.spec.ts` (Saudi demo school, science 7A):
  - the director's default and the teacher's Exam mode;
  - English desktop: the rules, blur does not close, a tab switch closes (2 / 4); the teacher reopens from the assignment page;
    she finishes (4 / 4);
  - Arabic phone: the rules, leaving closes (1 / 4); the director reopens from «سلامة الاختبارات»; leaving full screen closes
    it again and the teacher reopens it a second time; she finishes (4 / 4);
  - screenshots in both languages at desktop and phone width.

## Limits

- **A browser cannot see everything:** a second device, or a phone beside the screen, is out of its reach. Exam integrity's
  device and timing checks, and the teacher in the room, cover the rest.
- **Some actions hide the page on a phone:** locking the screen, a call, a notification that opens another app. The teacher
  reopens the test in one click.
- **Desktop:** another monitor or a window over the browser that never hides the page is not seen. For a fully locked computer,
  use Safe Exam Browser.
