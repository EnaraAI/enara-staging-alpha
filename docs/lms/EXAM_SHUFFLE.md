# A different order for each student (anti-cheating step 6)

On a class assignment, each student's attempt can show the questions and the choices in its own order. A student sitting
next to another sees question 3 where the neighbour has question 5, and "100 °C" as the first choice where the neighbour
has it third. Grading does not change.

## The switch

`LMS_EXAM_SHUFFLE_ENABLED=true` (lms-test: `deploy/lms-test.flags.json`; e2e stack: `e2e/docker-compose.yml`).

- Off: the option is not shown, the API refuses `shuffleOrder: true` (`409 SHUFFLE_UNAVAILABLE`), and new attempts come as
  written. Attempts that already started shuffled keep their order, so nothing moves in the middle of an exam.
- test.enara.app: frozen until Mohamed reopens it.

## Teacher

- **New assignment:** "A different order for each student", ticked by default, for written answers only. It is not offered
  for a conversation exam or a speaking exam, because those follow the questions as written.
- **Assignment page:** "Question order: different for each student" or "the same for everyone", with a button to change it.
  A change applies to attempts that start afterwards; a student who already started keeps their order.
- API: `shuffleOrder: true | false` on `POST /api/assignments` and `PATCH /api/assignments/:id`. A non-written format gives
  `400 SHUFFLE_WRITTEN_ONLY`. A change is written to the audit log (`assignment_shuffle_changed`).

## How the order is made

`backend/src/services/examShuffle.ts`, pure, with no database.

- When an attempt starts, it is marked `shuffled: true` if the assignment has the option, the switch is on and the format is
  written. The decision is stored on the attempt (`AssessmentAttempt.shuffled`).
- The order comes from the attempt id: sha256 ranks, the same rule questionBridge already uses for ordering and matching items.
  The same attempt gets the same order on every start, reload, resume and device. Two attempts almost never get the same order.
- The start response (`POST /api/me/assignments/:id/attempts`) sends the questions in that order. Nothing else changes: the
  stored questions, the keys, the result page and the teacher's views keep the written order.

What never moves:

| What | Why |
|---|---|
| True / false, and any list of two choices | nothing worth moving |
| "All of the above", "None of these", "كل ما سبق", "لا شيء مما سبق" | stay last, after the shuffled choices; if one is not last as written, the list stays as written |
| Choices that name other choices ("Both A and B", "1 and 2", "أ و ب", "كلاهما", "above") | the list stays as written |
| Questions on the same reading passage (same passage image) | stay together and in their order, as one block |
| A test where a question points at another by place ("question 3", "the previous question", "السؤال السابق") | the questions keep their order (choices still move) |
| Engine ordering and matching items | already shuffled by the engine (fixed per question) |

Engine choice items (`mcq`) move by option id. Written choices move by text.

## Why grading cannot change

- Answers are kept by question id, never by position.
- A choice answer is the choice's own text (or, for engine items, the option id), never "the second option". The page sends
  the text the student picked, and grading compares it with the key.

## Not covered

- Self-paced tests (`AssessmentInterface.tsx`): that page sends choice positions, so their order is left as written.
- Moodle quizzes: Moodle has its own "Shuffle within questions" setting.
- Item variants ("نسخ مختلفة من نفس السؤال"): the question bank has no variants yet. This needs an owner decision.

## Tests

- **Unit** (`backend/test/examShuffle.test.ts`): same seed, same order; seeds differ; nothing added, dropped or edited;
  grading is the same in every order (English and Arabic); the places that never move; engine items.
- **API** (`backend/test/examShuffle.attempts.test.ts`):
  - Six students: own orders; the same order on every start, with saved answers; right answers are marked right and wrong
    answers wrong.
  - Not ticked: as written.
  - Turned on or off later: a started attempt keeps its order.
  - Switch off: refused, and started attempts keep their order.
  - Written only.
- **E2E** (`e2e/tests/76-exam-shuffle.spec.ts`):
  - The teacher's option, ticked by default and not offered for a conversation exam; the assignment page says so.
  - Student A, English UI: own order; saves; after a reload, the same order and answers; 6 / 6.
  - Student B, Arabic UI: another order; resumes on a second sign-in with the same order and answers; only the two Arabic
    questions right, giving 2 / 6 on exactly q2 and q4.
