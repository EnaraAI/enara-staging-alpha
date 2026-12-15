# Device flags: `two_places` and `same_device`

Anti-cheating track C, step 6, second part. The owner said "go" on 14 Dec 2026.

These are flags only. A flag is evidence for the teacher (their own classes) and the director (the whole school) to look at. It
never changes a grade, never blocks the student, and the student never sees it. It is stored with track A's flags
(`docs/lms/ANTI_CHEAT.md`) with `source: 'device'`, and it is reviewed the same way ("normal" or "needs follow-up").

## What they mean

| Flag | Raised when | Strength |
|---|---|---|
| `two_places` | one attempt is worked on from two devices **at the same time**: the work goes back and forth between them, and each move takes under 2 minutes | low: comes back to a device 2 times. Medium: 3 times, or 2 times with answers given on both devices. High: 5 times with answers on both |
| `same_device` | one device is used for two **different students'** attempts at the **same test** | low: one right after the other, within 10 minutes. Medium: at the same time. High: back and forth between the two students 2 times or more (each move means signing in again on that browser) |

Each flag gives one sentence in fusha Arabic and one in English, for example:

- استُخدم الجهاز نفسه في هذه المحاولة وفي محاولة طالبٍ آخر في الاختبار نفسه في الوقت ذاته.
- The same device was used for this attempt and for another student's attempt at the same test at the same time.

## What never raises a flag

- **Moving once** from one device to another, for example resuming on a phone when the laptop dies. A second device used for a
  while in the middle (laptop, then phone, then laptop) is still only one return.
- **Two tabs** in one browser: that is one device with two pages.
- **The ENARA page inside Moodle and the same page in its own tab** on one computer. Browsers keep a framed page's storage apart,
  so this can look like two devices. Two devices with the same browser family, where one is always inside Moodle and the other
  never is, count as one place.
- **A glance**: one lone event on the other device, such as unlocking a phone that still shows the test, between two stretches of
  work.
- **Events a few seconds out of order** between two devices. Each device's clock is corrected on its own, so a very short stretch
  right next to the other device's work is not counted.
- **Classmates with the same kind of phone.** A device is the random id the browser keeps for ENARA, not the phone model.
- **Another test** on the same school computer, or the same student's own other attempt.
- **The server's own events**, such as an in-platform lock closing a test (`deviceHash: 'server'`, `docs/lms/PLATFORM_LOCK.md`).
  They are no device, and every student's look the same, so they are left out.
- **The same assessment given to a class and taken self-paced**: these are matched separately.

## The data used

Only track A's events store (`exam_integrity_events`):

- the device, which is the hash of the browser's random ENARA id;
- the page, the time and the event type;
- the browser family (for example "Chrome/Android") and whether the page was inside Moodle.

There is no IP address, no fingerprint and no answer text. The evidence holds:

- short device labels (the first 8 characters of the hash);
- the browser family, times and counts;
- the work's timeline, at most 40 stretches;
- for `same_device`, the other attempt's id and student id, at most 20 of them.

## When it runs

- When an attempt is submitted.
- Again when the page's last batch of events arrives after the submit.
- In the daily sweep (`/api/cron/daily`), which covers submitted attempts from the last 14 days. A classmate on the same device
  may submit later.

Running again is safe. There is one flag per attempt, type and source, and it is updated in place. A teacher's review is never
reset. When `same_device` finds other attempts, those attempts are checked again too, so both students' flags name each other.

## Switches

- `LMS_EXAM_DEVICE_FLAGS_ENABLED=true` (site switch, in `deploy/lms-test.flags.json`).
- The school must also be in `LMS_EXAM_INTEGRITY_SCHOOLS` (track A's per-school switch).
- test.enara.app has neither: frozen until Mohamed reopens it.
- Rollback: remove the flag entry. No new device flags are raised; existing flags stay for review.

## Code

- `backend/src/examIntegrity/device.config.ts`: every number, and `DEVICE_VERSION`. Bump it with any change; each flag records
  the version.
- `backend/src/examIntegrity/deviceChecks.ts`: the checks. They are pure.
- `backend/src/examIntegrity/runDeviceChecks.ts`: reads the events, raises the flags, runs the sweep.
- Tests:
  - `backend/test/examIntegrityDevice.test.ts`: every innocent case above, each strength, both languages, and on the database
    the switches, both students' flags, that a re-run keeps the review, and the sweep;
  - `e2e/tests/82-exam-device-flags.spec.ts`.

## Limits

- A student who clears the browser's data, or uses a private window, gets a new device id. Two students who share one device
  that way are not linked.
- Two people working on one attempt from two devices **one after the other** (a single hand-over) look like a resume and raise
  nothing. That is on purpose, to protect the student who really did change devices.
