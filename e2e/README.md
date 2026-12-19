# ENARA LMS end-to-end suite (Moodle in Docker + Playwright)

Fake data only. Never points at lms-test.enara.app or test.enara.app. Never
sends a real email (owner rule): ENARA runs without RESEND_API_KEY and LMS
emails only in capture mode (rendered and recorded in lms_email_log, never
sent); `scripts/up.sh` stops if a key is set or LMS emails are on without
capture. Needs no
repository secrets: `scripts/gen-env.sh` generates every secret and test
password per run into `e2e/.env` (git-ignored).

## What runs

| Container | What |
|---|---|
| `caddy` | https for `moodle.school.test` and `enara.tool.test` (two different sites, as a school's Moodle and ENARA are), certificates from Caddy's own CA (`tls internal`). Serves the ENARA SPA like the Vercel project and proxies the API paths |
| `moodle` | `moodlehq/moodle-php-apache:8.3` + a Moodle checkout (`MOODLE_SRC`); trusts Caddy's CA; cURL security opened for the private network |
| `postgres` | Moodle's database (17; also ENARA's `DATABASE_URL`, needed in production mode) |
| `mongo` | ENARA's database on `enara-lms-test.local` (the maintenance routes accept only `enara-lms-test.*` hosts) |
| `enara` | `Dockerfile.staging-single`, `NODE_ENV=production`, `ENARA_STAGING=true`, every LMS switch on, multi-class switches as on lms-test. LMS emails on but **captured, never sent** (`LMS_EMAIL_CAPTURE`, no `RESEND_API_KEY`; `docs/lms/LMS_EMAILS.md`). No AI tutor or avatar provider and AI paused (as lms-test today): nothing in the suite calls an AI service |

Scenarios (`tests/`, run in order, one worker): 1 registration + launches + preview,
2 picker, 3 page links + due date, 4 grades, 5 roster + "Changed in LMS",
6 School B isolation, 7 mic checks (Chrome; `webkit.spec.ts` for Safari),
8 step 2 onboarding, timed (Test School C: "New school" → invite → one-link
registration → connection check → status page → first launches; under 15 minutes), 9 Phase 8 activities
(tutor, live avatar, diagnostic: no grade column, the "not set up" message
without any AI call, the teacher overview, mic blocked → new tab)), …, 15 learner memory "errors to work on" (a released wrong answer is recorded; it waits while
an attempt is left; ready once the assessment is over; teacher list, learner list without sources, other school
blocked, teacher dismiss; ENARA_ENGINE_V2 as on lms-test, AI paused), …, 19 tutor reply formatting (the learner's
tutor chat with a MOCK Markdown reply given by Playwright routes, no AI call: no raw `**` or `#`, maths readable,
citation chip, model HTML shown as text), …, 46 live tutor call controls (a seeded student's voice-only call with every
provider faked by Playwright, `lib/liveCall.ts`, nothing paid: microphone off/on, tutor voice off/on), 47 live
captions (off by default and remembered; tutor and learner lines as clean text; Arabic right to left; beside the visual aid; phone), 48 live
calls used and left today (`GET /api/me/tutor/live-usage`, read only; course page, call start screen, in the call, the warning
before the maximum length, the kids app's tutor; "no calls left" on the start buttons), …, 64 avatar characters (admins only on every route: no session 401, teacher, student and parent 403; the
school admin uploads a photo and sees the six steps run with their pictures, the preview video, the publish switch and Retry, in
English and Arabic; the factory is a stand-in in the ENARA container, `maintenance/avatarFactoryMock.ts`; "factory not configured"),
65 live avatar gesture tags (switch avatarGestures: the tutor's [g:explain] tags, cut mid-way across chunks, never reach a caption, the
page, a spoken sentence or the call's history, in English and Arabic; each spoken sentence carries its final gesture by the code rules;
the reply stream is a stand-in in the ENARA container, `maintenance/liveGesturesMock.ts`, running the live call's own gesture code),
66 live avatar speaks the tutor's replies (switch avatarLiveTutor: "avs" as the lesson opens, ENARA's voice until the teacher's video
arrives, each sentence's MP3 and gesture to the gateway in order with seq increasing across replies and final on the last, no audio
for them in the browser, barge-in -> interrupt before the next reply, a gateway error -> ENARA's voice for that reply, the teacher
leaving -> "avs" again, every teacher busy (503 at "avs") -> ENARA's voice and "avs" again after 60 s, "avx:stop" at the end, the visual panel next to the avatar in English and Arabic; no room: nothing sent; the
gateway and the call's server side are stand-ins in the ENARA container, `maintenance/avatarLiveMock.ts`, built from the live call's
own parts, and the page's LiveKit room module is replaced by a stand-in the test drives), …, 74 exam integrity events
(`LMS_EXAM_INTEGRITY_SCHOOLS=SA-RIYADH-DEMO`; `docs/lms/ANTI_CHEAT.md`: a Saudi learner takes a class assignment in Arabic at phone
width and a self-paced test in English on a desktop, leaves the page, switches window and pastes; no notice is shown to her; times, counts
and lengths are stored, never the pasted text or an answer; the maths teacher and the director see them, the science and English
teachers 404, the learner and a parent 403, another school 404; another learner cannot write to the attempt), 76 exam integrity
rules (`docs/lms/ANTI_CHEAT.md`: the same learner fails five maths quizzes on a fresh objective, then gets 10 of 10 typed answers
on it right in the app, leaving the page three times and pasting into a written answer; the maths teacher and the director get one
flag, unexpected_correct (medium, with the model's facts), and three context signals (score_jump, tab_leave, paste: signal_only,
never listed alone), each with an Arabic and an English reason and its evidence; the grade is unchanged and the learner sees
nothing; the science teacher 404, the learner and a parent 403), 78 exam integrity page (`docs/lms/ANTI_CHEAT.md`: a learner of 7A,
weak on a fresh objective, gets 10 of 10 typed answers right, leaving the page and pasting; the maths teacher opens "سلامة
الاختبارات" from the menu, in Arabic and right to left, sees her classes only, filters by the test, opens the unexpected_correct
flag (reason, the model's facts, the 2 confirmation questions planned, the questions by number, the context from the same test)
and marks it "طبيعي", then sees the page in English; the director, at phone width, sees the whole school and marks it "يحتاج
متابعة"; the science teacher sees no flag and cannot review it; the learner and a parent get 403, and the learner's app has no
link), …, 91 learner interest picker (`docs/lms/INTEREST_PICKER.md`: the tour's grid of icon cards in Arabic at phone width, 3 to 5
picks, Save, "Not now"; English from the account menu's "My interests"; the school admin reads them, a teacher and another learner
cannot write them).

## CI

`.github/workflows/lms-e2e.yml`: pull requests from `claude/lms-*` branches and
manual runs. Artifacts: `lms-e2e-<moodle>` (Playwright report, test results,
summary, docker logs) and `e2e-screenshots-<moodle>` (key screenshots + summary).
The screenshots are also force-pushed as one orphan commit to branch `e2e-results`.

## Locally

```bash
cd e2e
npm ci && npx playwright install chromium webkit   # once (plus install-deps)
git clone --depth 1 -b MOODLE_405_STABLE https://github.com/moodle/moodle.git ../../moodle-src
docker build -f ../Dockerfile.staging-single -t enara-e2e:local ..
./scripts/gen-env.sh && ./scripts/hosts.sh
MOODLE_SRC=../../moodle-src ./scripts/up.sh
npx playwright test && node scripts/summary.mjs
./scripts/down.sh
```

Without building the image, `docker-compose.local.yml` runs ENARA from a local
`backend/dist` and `frontend/dist` (see the file).
