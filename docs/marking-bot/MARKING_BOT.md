# Marking bot for teachers (Telegram, lms-test)

A teacher marks exam papers from Telegram with Mishkat, with no ENARA account. Growth idea from the marketing channel (owner, 18-19 Dec
2026): WhatsApp first, then Telegram because a Meta Business account is not possible yet. Handwriting (photos) comes later.

## What the teacher does
1. `/start` (or a `t.me/<bot>?start=<source>` link from a teachers' group or an ambassador; the source is kept on the chat).
2. **New class**: the class name, then the student names, one per line. Each student gets a fixed number (list order).
3. **New exam**: the class, the question type (Arabic essay / Arabic short answer / English essay / English short answer), the exam's
   name, the question, the model answer (or skip). Opening an exam closes the one that was open.
4. Papers: one message or one file (PDF, Word .docx, .txt, up to 5 MB) per student, or several papers in one file separated by a line
   `-----`. The first line says whose it is (`الاسم: ...` or `رقم: ...`); a single-paper file may be named after the student
   (`5.pdf`, `أحمد علي.docx`) or carry the name as its caption. When it is unclear, the bot asks with buttons (or the number).
5. Every result starts with the open exam's name and the student; spelling and punctuation are left to the teacher.
6. **Close exam** sends the Excel sheet (every student in list order, "لم تُسلَّم" for missing papers). **Marks sheet**, **My exams**
   and **Student's marks** (one student's history across exams) work any time.

## Keeping exams and students apart (owner's requirement, 19 Dec 2026)
Papers go only to the exam open when they were sent; a paper waiting for "whose is it?" stays tied to its own exam even if another is
opened meanwhile. Results are keyed by (exam, student number): re-sending a student's paper in the same exam replaces the old mark (the
bot says so); the same student in another exam is a separate result.

## Marking
`backend/src/markingBot/grader.ts`: Mishkat7B alone (no v3b runs), on the assessment engine's language rubric without `mechanics`.
Held papers (owner's live test, 19 Dec 2026): a paper gets NO score, only the reason, when Mishkat is unsure (confidence < 0.7), a
criterion could not be read, the essay is over 250 words, or the text talks to the marker. Held papers are not counted against the free
papers and show "تحتاج تصحيحك" in the sheet. Why: Mishkat r3 gave all 7 test essays (240-638 words, human 13-29 of 32) the top level of
every criterion (8/8); the same essays cut to 120 words got 5-6/8, and a 10-word answer 2/8. Its scores on long essays are not usable yet.
A cold Mishkat (scale to zero) is warmed when an exam opens. A paper Mishkat can't mark now is queued (`queue.ts`, collection
`marking_bot_queue`, text kept only until marked, gone after 2 days): the teacher is told once "جاري تصحيح ..." and the mark is sent by
itself when ready (retries at 0.5, 1, 2, 5, 10, then every 15 minutes; after a day the teacher is told the paper got no mark). The bot
never tells a teacher to try again. One chat's updates run one at a time (an album is several updates at once), and a Telegram 429 is
retried after the wait Telegram gives.
Free limit: 30 marked papers per chat (`LMS_MARKING_BOT_FREE_PAPERS`), then a link to make an account (`LMS_MARKING_BOT_SIGNUP_URL`,
default `APP_URL`; there is no public teacher sign-up page yet).

## Data kept (collections `marking_bot_*`)
Chats (step, open exam, papers used, source; expire after 90 days idle), class lists (names), exams (question, model answer), results
(marks and Mishkat's short reasons). Answer text is not stored, except a paper waiting for "whose is it?" (removed once answered).
The bot's records are its own: a teacher here has no school, so the platform's institution-scoped classes and students don't fit; they
can be linked when the teacher makes an account.

## Code
`backend/src/markingBot/`: `bot.ts` (the channel-agnostic core), `types.ts`, `roster.ts`, `papers.ts`, `grader.ts`, `sheet.ts`,
`mongoStore.ts`, `config.ts`, and `telegram/` (`api.ts`, `adapter.ts`, `routes.ts`). A WhatsApp adapter can sit next to `telegram/`
and reuse the core. Route: `POST /api/marking-bot/telegram/webhook`. Tests: `backend/test/markingBot.test.ts`.

## Switching it on (lms-test only; test.enara.app stays frozen)
lms-test runs on the ENARA KSA server (Riyadh), which pulls `lms-test-live` by itself every 2 minutes and reads its secrets from its
own env file (docs/lms/CONTINUOUS_DELIVERY.md). The repository does not name that file or how it is edited, so the two secrets below
are added there by whoever looks after the server, next to the server's other keys. They are never put in GitHub, in the repository
or in chat. Owner steps:
1. In Telegram, open @BotFather, `/newbot`, pick a name and a username; copy the token.
2. On the KSA server, in lms-test's env file, add:
   - `TELEGRAM_BOT_TOKEN`: the token from BotFather.
   - `TELEGRAM_WEBHOOK_SECRET`: any random string of 16 to 256 letters, digits, `_` or `-` (e.g. a password manager's generator).
   Each new version the server starts reads that file, so the next deploy picks them up.
3. This PR is a draft so the E2E pipeline does not merge it on its own. Mark it "Ready for review" when you want it live: after the E2E
   suite passes, the pipeline merges it, and the server deploys it and sets `LMS_MARKING_BOT_ENABLED=true` from
   `deploy/lms-test.flags.json`.
4. Tell Telegram where to send updates: open this in your own browser once, with your two values in place of the brackets:
   `https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://lms-test.enara.app/api/marking-bot/telegram/webhook&secret_token=<SECRET>&allowed_updates=["message","callback_query"]`
   It answers `{"ok":true,...}`.
Rollback: remove the flag's entry from `deploy/lms-test.flags.json` and set `LMS_MARKING_BOT_ENABLED` off in the server's env file
(the pipeline never removes a variable), or delete the webhook with `.../bot<TOKEN>/deleteWebhook`.
