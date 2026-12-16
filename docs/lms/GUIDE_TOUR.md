# Guide accounts and their guided tour

Owner GO, 16 Dec 2026 (Cairo). lms-test.enara.app only. test.enara.app is frozen until Mohamed reopens it.

## What it is

Three sign-in accounts that show an on-screen guided tour. The tour explains every page in the account's menu and the main buttons.

| Role | Email | Who they are |
|---|---|---|
| Student | `guide.student@school.enara.app` | A Grade 7A learner at Nile Valley International School, with a real-looking history (copied from a seeded classmate) |
| Teacher | `guide.teacher@school.enara.app` | Teaches Grade 7A English, Maths and Science, so the student is in their classes |
| Admin | `guide.admin@school.enara.app` | Nile Valley's school admin |

- **Password:** the shared seed password (GitHub secret `SEED_USER_PASSWORD`), the same as every other seeded account. It is never written anywhere in the repo.
- **Language:** Egyptian Arabic (right to left) by default. The ع/EN button in the callout switches to plain English. One language is shown at a time. The choice is remembered. The ع/EN switch on the student's assignments page moves the tour with it.
- **Opens by itself** the first time the account signs in. After that, the app's Tour button (or "ابدأ الجولة" / "Start the tour") starts it again.
- **Steps:** student 14, teacher 21, admin 38. A step whose page is not in the account's menu on that day is passed over, and the numbering counts only the steps shown. For example, Exam integrity is on only for the Saudi demo school, and some pages depend on a school's switches.

## Safety

- The tour **never presses anything** on the page. Its Next button only moves to the next page (the same way the menu does) or highlights something.
- **Paid actions are only explained, never started.** They are marked "للعرض بس" / "Look only":
  - Start a live call (Live AI Tutor);
  - typing to the AI tutor;
  - Visualize;
  - Explanation on a result;
  - Draft with AI (assessments);
  - the school assistant.
- **Never targeted at all:** sign out, delete or remove, publish or release, submit, import, save, approve, regenerate, text inputs, and the Saudi demo tour's own elements.
- While the tour is open, the page underneath takes no clicks.
- Both lists are in `frontend/components/guideTour/steps.ts` (`PAID_ACTIONS`, `FORBIDDEN_TARGETS`). The unit tests fail if a step points at one of them.

## Switch and gate

- **Switch:** `LMS_GUIDE_TOUR` (`deploy/lms-test.flags.json`; also on in the E2E stack). It is off everywhere else.
- **Gate:** `GET /api/guide-tour` answers `{on: true}` only when the switch is on and the signed-in email is one of the three above. It reads and writes nothing.
- **Every other account:** nothing is shown and the gate is never called. The browser only calls it for the three guide emails.
- When the switch is on for a guide account, the app's product tour hands over to this tour.
- The Saudi demo tour (`LMS_SA_DEMO_TOUR`) is separate and unchanged.

## How the accounts are made

- Part of the full seed, batch `guide-v1`, listed in `seed_registry` like every seeded record. That means the seed password sync covers them.
- The deploy step (`cli.mjs saudi-seed`, maintenance `ensure-saudi`) makes them once if they are missing, and re-adds the teacher to the three classes. Running it again changes nothing.
- Maintenance actions on `POST /api/maintenance/full-seed`:
  - `guide-status`: counts the records;
  - `run-guide`: writes or refreshes them;
  - `remove-guide`: removes exactly its own records and takes the teacher off the classes.
- On the KSA lms-test server, these maintenance calls are answered by `backend/src/maintenance/stagingSeed.ts`. There, `ensure-saudi` and `guide-status` are served, and removal is not.
- Code: `backend/src/maintenance/fullSeed/guidePlan.ts` and `run.ts`. Gate: `backend/src/guideTour/gate.ts`.

## Checks

- **Unit tests** (`backend/test/guideTour.test.ts`):
  - the gate: on and off, guide and other emails, no session;
  - every item in each role's real menu (classic and Spark) has a step;
  - no step points at a forbidden action, and every paid one is marked look-only;
  - Arabic and English exist for every step;
  - the seed plan, and seed run, ensure and remove.
- **E2E** (`e2e/tests/84-guide-tour.spec.ts`):
  - the gate;
  - for each role: the first step in Arabic, Next crossing to another page, English, back, skip and restart;
  - the teacher at phone width;
  - another account sees no tour and makes no request.
- **Screenshots** of every step on lms-test: push to `claude/lms-guide-tour-shots-run` (workflow `lms-test-guide-tour-shots.yml`, harness `deploy/lms-test/guide-tour/shots.mjs`). The PNGs are the run's artifact.
- **Sign-in check:** the seed password sync workflow also signs in as the three guide accounts (HTTP status only).

## Known limits

- The student's tutor, Live AI Tutor and Visualize buttons only appear inside an opened lesson. The tour explains them while showing the course list; it does not open a lesson.
- The per-school grade switch is not built yet. The admin's LMS step explains grades going to Moodle as it works today.
- Exam integrity is on only for the Saudi demo school, so the teacher and admin tours pass over that step at Nile Valley.
