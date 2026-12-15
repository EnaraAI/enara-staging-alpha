# Locked exams with Safe Exam Browser (anti-cheating step 7)

A teacher can mark an ENARA exam as **Locked exam** (Arabic: امتحان مقفول). Students then take it in
[Safe Exam Browser](https://safeexambrowser.org/) (SEB), with this exam's settings.

**Never a lock-out (owner decision, 15 Dec 2026).** A student without SEB is never refused. They take the exam under the
in-platform lock instead (`docs/lms/PLATFORM_LOCK.md`): they confirm the rules first, the page sends heartbeats, leaving the
page closes and submits the test, and the teacher reopens it with one click. The server enforces this: a request without SEB on
a locked exam gets the in-platform lock, never the plain flow. The attempt records the mode used (`examModes`: `seb`,
`platform_lock`), and the teacher sees it on the assignment page.

**Only where SEB is installed.** Teachers are offered "Locked exam" only when the director ticks "Safe Exam Browser is installed
on our school's devices" (off by default). Existing locked exams keep working when it is off, through the fallback.

Moodle quizzes have their own SEB rule (Moodle's `quizaccess_seb`), covered at the end.

## Switch

- `LMS_LOCKED_EXAM_ENABLED=true` (env). On for lms-test in `deploy/lms-test.flags.json`, and on in the E2E stack.
- While it is off:
  - nothing is locked, even on assignments saved as locked;
  - the .seb file answers 404;
  - turning the option on is refused with `409 LOCKED_EXAM_UNAVAILABLE`.
- test.enara.app: frozen until Mohamed reopens it.

## What the teacher does

- **The director first:** on Class assignments, tick "Safe Exam Browser is installed on our school's devices"
  (`Institution.examSettings.sebInstalled`, `PUT /api/assignments/exam-settings { sebInstalled }`, the director only). Off by
  default. While it is off, teachers see Normal and In-platform lock only, and the API refuses a new locked exam with
  `409 SEB_NOT_INSTALLED` (changing or unlocking an existing one is always allowed). Turning it off moves a "Locked exam" school
  default back to Normal.
- **New assignment:** Exam mode "Locked exam (Safe Exam Browser)" (teacher pages are in English). The AI tutor is set to "Not available" for that assignment.
- **On the assignment page** (the "Locked exam" panel):
  - **Unlock** at any time.
  - The roster says how each student took it: "Taken in: Safe Exam Browser", "Taken in: In-platform lock", or both in order.
    A test the fallback lock closed shows "Closed automatically" with **Reopen**, as for the in-platform lock.
  - The old "Allow without Safe Exam Browser" is gone: a student without SEB takes the exam under the in-platform lock. Students
    already listed (`allowedStudentIds`, kept for old data) are treated the same way.
  - The links: "Open in Safe Exam Browser" (`sebs://…`), the settings file (`…/api/seb/config/<assignment>.seb`), and the SEB download page.
  - The **Config Key** of the settings file, to check a school's SEB setup.
- **API:** `lockedExam` on `POST /api/assignments` and `PATCH /api/assignments/:id`:
  - `{ enabled, allowedStudentIds, configKeys, browserExamKeys }`;
  - `configKeys`: extra Config Keys from the school's own .seb files;
  - `browserExamKeys`: when listed, the request must match one of them as well.

## What the student sees

- **Normal browser, first:** the page opens SEB by itself. It shows "Opening Safe Exam Browser…" («جارٍ فتح متصفح الامتحانات الآمن…») and follows the `sebs://` link with this exam's settings, with no click (`frontend/services/seb.ts` `shouldAutoOpenSeb`).
  - It tries once per exam per tab, then again only after two minutes. A reload in the same tab shows the box at once.
  - It never tries inside SEB (SEB with other settings gets its own message, below).
  - It does not try for a student who came from the LMS on a computer. SEB there cannot take the one-time code (below), so it would open on a sign-in page they cannot use. On iPad/iPhone it does try.
  - The browser decides what happens next:
    - Chrome and Edge ask "Open Safe Exam Browser?" first, also in a page framed by Moodle. A school can skip that question with the browser policy below.
    - Until the student answers, that tab takes no clicks; either answer frees it. Automated tests cannot answer, so they move on in a new tab.
    - If SEB is not installed, the browser usually does nothing. Safari on iPhone shows an error box.
  - After 3.5 seconds the usual box shows (below), so a student is never left waiting.
  - Central install for schools: `docs/lms/ANTI_CHEAT.md`, "Installing Safe Exam Browser for a whole school".
- **Normal browser, then:** the box in the student's UI language only. It says they can continue in the platform's locked mode,
  with three buttons. English: "Open in Safe Exam Browser", "Download Safe Exam Browser", "Continue with the in-platform lock".
  Arabic (right to left, fusha): «افتح في متصفح الامتحانات الآمن»، «حمّل متصفح الامتحانات الآمن»، «المتابعة بالقفل داخل المنصة».
  The Arabic names the app as "Safe Exam Browser" once, in brackets, isolated left to right so the brackets and full stop stay in place.
  - "Continue with the in-platform lock" shows the in-platform lock's rules; the student confirms them and takes the exam under it.
  - Reading the assignment and its results is never blocked.
- **SEB with this exam's settings:** a note "Locked exam: Safe Exam Browser checked", then the exam as usual. After submitting there is an "Exit Safe Exam Browser" link.
- **SEB with other settings:** told the settings differ, and to press "Open in Safe Exam Browser" (or continue with the in-platform lock). It is not told to install SEB.
- **Changing mode during an attempt:** an attempt started under the fallback and resumed in SEB carries on there (the lock's clock
  stops, since SEB keeps the student on the exam). An attempt started in SEB and opened in a normal browser asks for the rules first;
  save and submit wait for that.

### Students who came from Moodle (no ENARA password)

- An LMS student's ENARA account has a random password they never see, so they cannot use ENARA's sign-in page inside SEB.
- In their LMS session, "Open in Safe Exam Browser" works like this:
  1. It makes a fresh one-time code: the same code as "Open in new tab" (60 seconds, used once, bound to the account, the LMS link and this exam).
  2. It adds the code to the link: `sebs://…/<assignment>.seb??hc=<code>`.
  3. SEB adds it to its start address (the setting `startURLAppendQueryParameter`).
  4. The exam page trades the code once for the student's session and removes it from the address.
  5. A used or expired code shows "go back and press Open in Safe Exam Browser again" in the student's language (the link carries it as `ul=ar|en`; otherwise the device language).
- SEB documents `startURLAppendQueryParameter` as **SEB for iOS (iPad/iPhone) only**.
  - On Windows and Mac, an LMS-only student lands on ENARA's sign-in page and cannot sign in.
  - They take the exam under the in-platform lock instead. The teacher panel says so.

## How the check works (backend `services/lockedExam.ts`)

- **Settings file.** ENARA serves one .seb file per exam: `GET /api/seb/config/<assignment>.seb`.
  - No sign-in needed; only for a published or closed locked assignment.
  - It is a plain plist with the start page `/?exam=<assignment>` and the quit page `/?seb_quit=1`.
  - Reload is allowed; camera off; microphone only for a speaking exam.
- **Config Key.** SHA-256 of the settings in SEB's own JSON form:
  - keys sorted case-insensitively;
  - empty dictionaries removed;
  - no `originatorVersion`.
  - This was checked against SEB-made keys from SEB 2.1.4 (Mac) and 2.2.3 (Windows).
  - The E2E suite computes it again with its own code (`e2e/lib/seb.ts`), on ENARA's file and on Moodle's.
- **Two ways a request is accepted.** Both use SEB's own formula: SHA-256 of the full URL plus the key.
  - **Headers:** `X-SafeExamBrowser-ConfigKeyHash`, and `X-SafeExamBrowser-RequestHash` for the Browser Exam Key. SHA-256 of the request URL plus the key.
    - URLs tried: the host the student used, every allowed site, and the `/api/railway/…` form of front ends built that way.
  - **SEB's JavaScript API**, forwarded by the page in `X-Enara-Seb-Page`. SEB for iOS does not add the headers to the page's own requests.
    - The page URL must be on one of ENARA's own sites. It is tried with and without `#…`.
- **The mode of each request** (`modeFor` in `meAssignments.controller.ts`): SEB verified → `seb`; otherwise → the in-platform lock
  (start needs `platformLockAccepted`, then heartbeats; save, submit, the conversation exam and the speaking turns check it). This
  works whether or not `LMS_EXAM_PLATFORM_LOCK_ENABLED` is on. The mode is added to the attempt's `examModes` at each start or resume.
- **No refusals any more:** `GET /api/me/assignments/:id` gives `lockedExam { required, allowed, reason: seb_missing |
  seb_settings_differ, fallback: 'platform_lock', message: { ar, en }, links }` and `platformLock { enabled }`; the page shows the
  message for the student's UI language. A non-SEB start without the rules confirmed is `409 PLATFORM_LOCK_CONFIRM`.
- **Accepted keys:** one per allowed site (lms-test and the KSA site share one server), plus the teacher's own.

### Limits (said plainly)

- The keys travel with each request. A technical student could copy them from a real SEB session and replay them from another browser, the same as with Moodle's rule.
  - The lock raises the bar a lot; it is not unforgeable.
- SEB on a student's own device is the student's machine. Leaving SEB is allowed (`allowQuit`), and that ends the session.

## Moodle quizzes

- ENARA does not create Moodle quizzes. It only reads them (scenario 16), and its activity picker adds LTI activities, so there is no ENARA path to change there.
- Moodle has its own rule, `quizaccess_seb`, in core since Moodle 3.9. On a Moodle quiz:
  - **Settings → Safe Exam Browser → Require the use of Safe Exam Browser:** "Yes – Configure manually", "Yes – Upload my own config" or "Yes – Use an existing template".
  - **"Show Safe Exam Browser download button":** Yes.
- **lms-test's MoodleCloud site** (`lms-test-enara.moodlecloud.com`): a teacher sets this by hand in each quiz's settings; nothing in ENARA changes it.
- **E2E:** scenario 75 creates such a quiz with `e2e_cli.php quiz-seb` and checks two things:
  - Moodle refuses a normal browser (with Moodle's "Launch Safe Exam Browser" and "Download Safe Exam Browser" buttons, and no "Attempt quiz");
  - Moodle's Config Key equals the one `e2e/lib/seb.ts` computes from Moodle's own settings.
- A Moodle LTI activity that opens a **locked ENARA exam** follows ENARA's rule above, not Moodle's.

## Tests

- **Backend:** `backend/test/lockedExam.test.ts`.
  - Key algorithm and pinned key.
  - The fallback (no refusal, the rules first), headers and page paths, other site, settings differ.
  - The school's own keys and Browser Exam Keys.
  - The old exception is not SEB; unlock; the .seb file; switch off.
  - Without SEB all the way (graded, roster mode, reopen, resumed in SEB); started in SEB then a normal browser.
  - The director's "Safe Exam Browser is installed" setting (off: not offered, refused; existing exams keep working).
- **E2E:** `e2e/tests/75-locked-exam.spec.ts`.
  - The teacher's option.
  - The director's setting: off hides "Locked exam"; on offers it.
  - Normal browser (desktop and phone width), one language per UI: the box with "Continue with the in-platform lock"; the student
    continues under the lock, leaves the page, it closes and is graded; the teacher sees "Taken in: In-platform lock".
  - "SEB" (a stand-in for SEB's JavaScript API) starts, answers English and Arabic questions, submits and is graded; the teacher sees "Taken in: Safe Exam Browser".
  - Settings differ; header path.
  - An LMS student's one-time code into SEB.
  - Moodle's quiz rule.

## Once on a real iPhone (owner)

Automation cannot run SEB itself. Please try these once on lms-test, using a seeded student and a seeded teacher account.

1. **Install.** Install "SEB" (Safe Exam Browser) from the App Store.
2. **Lock an exam.** As teacher.a2, on Class assignments, create an assignment with "Locked exam" ticked for Science 8A.
3. **Normal browser.** As a Science 8A student in Safari, open the exam. Expect the box in your UI language only, with "Continue with the in-platform lock" (no plain Start button).
4. **Open in SEB.** Press "Open in Safe Exam Browser" and allow it to open in SEB.
   - Expect: SEB opens ENARA's exam page.
   - Sign in there (this seeded student has a password).
   - Expect: "Locked exam: Safe Exam Browser checked" and a Start button.
5. **Take the exam.** Start, answer, reload once with SEB's reload button, submit. Expect the answers kept after reload and the result shown.
6. **Exit.** Press "Exit Safe Exam Browser" (or quit SEB). Expect SEB to close.
7. **From Moodle (the LMS-only path).**
   - Open the exam from a Moodle LTI activity in the Moodle app or Safari, and press "Open in Safe Exam Browser" inside the Moodle page.
   - Expect: SEB opens and you are **already signed in** on the exam.
   - If it says the link expired, note how long SEB took to open. The code lasts 60 seconds.
8. **What to send back:**
   - which steps failed;
   - a screenshot of any message;
   - the iOS version and the SEB version (SEB → Settings → About).
