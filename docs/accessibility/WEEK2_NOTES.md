# Accessibility, week 2: ENARA's voice, picture descriptions, voice commands, symbol board

The owner said "ابدأ أسبوع 2" (start week 2) on 19 Dec 2026. lms-test only. No model training of any kind.

Week 2 builds on week 1 (`WEEK1_NOTES.md`): the same switch, the same settings model and presets, set by the teacher or the director
and locked for the student. Arabic and English are equal everywhere.

## The switch

The same `LMS_ACCESSIBILITY_ENABLED: "true"` (`deploy/lms-test.flags.json`; the Docker E2E stack sets it too). Off: every new route
answers 404 (the lesson picture address too), lessons carry no pictures, and the student's pages are as before.

**Rollback:** remove the switch, as for week 1. Nothing to undo in the database; the new collections can stay
(`lesson_pictures`, `a11y_speech_cache`, `a11y_speech_usage`).

## The four new settings

| Field | What the student gets |
|---|---|
| `enaraVoice` | Read aloud in ENARA's own tutor voice: the reader bar, sentence by sentence, the sentence being read highlighted, with back, play/pause, next, repeat and close. Arabic and English. The device's voice reads a sentence when ENARA's voice can't. |
| `pictureDescriptions` | Each lesson picture's description is shown under it, and read aloud with the lesson. |
| `voiceCommands` | The listening bar: the student moves and answers by voice (list below). |
| `symbolBoard` | A tap-to-build board of symbols that answers and talks to the tutor. |

Week 1 rows have none of the four: they read as off. The PUT body may leave them out (a page from before week 2); left out = off.
Sent, each must be `true` or `false`.

**Presets** (still only fill the form): Sight now also turns on `enaraVoice`, `pictureDescriptions` and `voiceCommands`; Speech
also turns on `symbolBoard`. Hearing is unchanged.

The class/student rule is unchanged (a student's own settings win as a whole; several classes give the most support per field).

## 1. Read aloud in ENARA's voice

- The browser splits the text into sentences and asks `POST /api/me/accessibility/speech { text, lang }` for one sentence at a time
  (the next one while the current one plays). The answer is the sentence's MP3.
- The server (`services/a11yVoice.ts`): from the cache `a11y_speech_cache` when anyone had the same sentence read before (key: voice
  version, language, the spoken text); otherwise from our voice service (`services/ourVoice.ts`, VoxCPM2 on Modal, engine switch
  `ourVoice`, metered there as `enara_voice` audio seconds), then cached. **A lesson sentence is made once and replayed for every
  student after that.**
- The ElevenLabs fallback of the live call is **not** used here (it costs per character). When our voice can't speak now (not
  configured, asleep, failing), the answer is 503 and the browser reads that sentence with the device's voice, then keeps the device's
  voice for a minute before asking ENARA's voice again.
- Cost guard: at most 20,000 new (not cached) characters per student per day (`a11y_speech_usage`); over it, 429 and the device voice
  reads. Cached sentences are free and not counted.
- The voice's GPU sleeps when unused: a student page with `enaraVoice` on wakes it once (`POST /api/me/accessibility/speech/warm`,
  at most one wake a minute per server, the same page wake the live call uses).
- The lesson read aloud is: title, the course summary, the lesson text, the picture descriptions (when `pictureDescriptions` is on)
  and the knowledge-check questions with their numbered choices. Tutor replies and quiz questions have their own Read aloud buttons
  as in week 1.
- Arabic: digits are read as fusha words (`speakFushaNumbers`). Lesson text without tashkeel is read as written (see limits).

## 2. Lesson pictures and their descriptions

Before week 2 a lesson had no pictures (course uploads are PDF or audio). Now a teacher adds pictures to a lesson on the
Accessibility page, section "Lesson pictures and their descriptions":

- PNG, JPG or WebP, up to 2 MB (type and first bytes checked), at most 20 per lesson. Kept in the database (`lesson_pictures`) like
  the Saudi pack's question images, served at an unguessable address `/api/accessibility-public/lesson-picture/<id>` with no sign-in
  (an `<img>` sends no header). Lesson illustrations only.
- Every picture has a description (up to 600 characters). Students get it as the picture's **alt text** (screen readers read it),
  and with `pictureDescriptions` on it is shown under the picture and read aloud with the lesson.
- **Flagged:** a picture with no description is marked "No description" and counted at the top of the section ("N pictures have no
  description"); the student page says the teacher can see it.
- **Draft with AI:** one press sends that one picture to the picture-reading model ENARA already has (Anthropic, the existing
  `ANTHROPIC_API_KEY`, model `ANTHROPIC_VISUAL_MODEL`, default `claude-haiku-5-5`; no new provider or key), in Arabic or English,
  metered as feature `a11y_picture_description`. The draft is saved and marked "AI draft: check it"; the teacher edits it like any
  description. **A picture is sent to the model at most once** (`aiDraftedAt`, claimed in one write so two presses never send it twice;
  a model failure releases the claim). A picture that already has a description is never sent. Nothing is drafted in bulk.
- With no Anthropic key on the server (the tutor model on lms-test is DeepSeek, which can't read pictures), the button is disabled
  and the page says to write the description.

Routes (same roles as week 1: the director for the school, a teacher for the classes they teach, the academic manager reads):

- `GET /api/accessibility/pictures`: classes in reach, their lessons and pictures, `missing`, `aiAvailable`, `canEdit`.
- `POST /api/accessibility/classes/:id/lessons/:lessonId/pictures` (multipart `picture`, optional `description`).
- `PUT /api/accessibility/pictures/:id { description }` (`""` clears it: flagged again).
- `POST /api/accessibility/pictures/:id/draft { lang }`: 409 if described or drafted before, 503 with no picture-reading model.
- `DELETE /api/accessibility/pictures/:id`.

A teacher who doesn't teach a class with that course, and anyone from another school, get 404; students get 403.
Audit log: `lesson_picture_added`, `picture_description_changed` (from, to, source: teacher or ai), `lesson_picture_removed`; the
new settings go into week 1's `accessibility_profile_changed` like the others.

## 3. Voice commands

The listening bar (bottom left): one button starts and stops listening, a red light and "Listening for commands…" while it listens
(amber "Listening to your answer…" in dictation), EN / ع for the listening language, the last thing heard and what was done, and the
command list. It uses the browser's speech recognition, as the course tutor's microphone button does.

| Say | Or | Does |
|---|---|---|
| next | التالي | next lesson; next sentence while reading |
| back | رجوع | previous lesson or sentence |
| read | اقرأ | read this lesson aloud |
| repeat | كرر | read the sentence again |
| pause | توقف | stop reading |
| choose 2 | اختر ٢ / الخيار الثاني | pick choice 2 of the first unanswered knowledge-check question |
| answer | جاوب | then say the answer: it is written into the tutor's message box |
| submit | إرسال | send the answer (also at the end of the answer: "… submit") |
| cancel | إلغاء | drop the answer |
| help | مساعدة | show or hide the list |

Only a short phrase (four words or fewer, "please"/"من فضلك" ignored) is a command, so ordinary speech is never taken as one. The bar
steps aside during a live call (the call has its own listening).

## 4. Symbol board

Emoji symbols (letters for the choices; no outside symbol library), each with an English and an Arabic label: talk (yes, no, I don't
know, repeat please, help me, I'm finished, I understand, I don't understand, slower please, wait), choices (A–D, true, false),
numbers 0–10 (digits in a row make one number: 1, 2 → 12) and a few words (I, want, like, more, an example, the answer is, a break,
water, happy, sad, tired). Tapped symbols build a sentence in the board's language (EN / عربي); Hear reads it (ENARA's voice when
`enaraVoice` is on), Undo, Clear, Send.

- Lesson: in the tutor chat; Send sends it to the tutor as the student's message.
- Live call: above the typed answer box (week 1); Send sends it as the student's answer.
- Speaking exam (typed accommodation): "Add to answer" puts it in the typed answer, sent with the exam's own Send (still marked as a
  written accommodation).

## Where it is

- Backend: `models/AccessibilityProfile.ts` (four fields), `services/accessibility.ts`, `models/LessonPicture.ts`,
  `models/A11ySpeech.ts`, `services/a11yVoice.ts`, `services/pictureDescriptions.ts`, `controllers/accessibilityWeek2.controller.ts`,
  `routes/accessibility.routes.ts` (and the public picture router in `app.ts`), `routes/me.routes.ts`, the lesson pictures in
  `services/studentCourseService.ts`.
- Front end: `services/enaraReader.ts`, `services/voiceCommands.ts`, `services/symbols.ts`, `components/AccessibilityStudent.tsx`
  (reader bar, listening bar, lesson pictures, symbol board), `pages/CoursePage.tsx`, `components/enara/LiveAvatarModal.tsx`
  (and `LiveAvatarModalLazy.tsx`), `components/SpeakingExam.tsx`, `pages/workspace/AccessibilitySettings.tsx`, `accessibility.css`.

## Tests

- `backend/test/accessibilityWeek2.test.ts`: the four settings (optional, booleans, merge), the spoken text and cache key, made once
  then from the cache (no second voice call), voice off or failing (503, nothing cached, allowance given back), the daily cap, the
  picture checks, the AI draft at most once (no model, already described, another school, a failure releases the claim).
- `frontend/services/accessibilityWeek2.test.ts` (`node --import tsx --experimental-test-module-mocks --test ...`): sentences,
  commands in both languages, dictation, commands reaching the page, symbol sentences, presets.
- `e2e/tests/91-accessibility-week2.spec.ts`: the teacher turns on the four settings, adds a picture (flagged), describes it; other
  teachers and the student are refused; no AI draft for a described picture; the picture address works with no sign-in; the server
  voice answers 503 in the stack and a student without the setting gets 403; the student sees the picture with the description as
  alt text, the ENARA-voice reader (highlight, pause, next), voice commands (help, read, pause, back, answer → submit) and the symbol
  board sending to the tutor. The voice's audio and the speech recognition are stood in for in the browser. Settings and the picture
  are removed at the end. Scenario 85 now expects the presets' new fields.

## Known limits

- **Arabic tashkeel:** lesson text without full tashkeel is sent as written, so ENARA's voice may guess a vowel (the live tutor writes
  tashkeel itself; there is no diacritiser for lesson text yet).
- **First sentence after a quiet spell:** the voice's GPU takes up to about 2 minutes to wake. The page wakes it when it opens; until
  it answers, sentences are read with the device's voice (heard as a different voice).
- **Highlighting** is in the reader bar (the list of sentences), not inside the lesson text itself.
- **Voice commands** use the browser's speech recognition: Chrome, Edge and Safari; not Firefox (the bar says so). It listens in one
  language at a time (EN / ع). The live call's own listening (ourListen) is not used for commands.
- **Picture drafting** needs the existing Anthropic key on the server. Where only the DeepSeek tutor model is configured (lms-test
  today, unless the key is set) the button is disabled and teachers write descriptions.
- Pictures exist only where teachers add them on the Accessibility page; pictures inside PDFs and question images (which already
  have alt text) are not covered.
- Cost: ENARA's voice is metered at `ENARA_VOICE_USD_PER_HOUR` per hour of speech made (cached replays cost nothing); a picture draft
  is one small model call per picture (about 2,000 input and up to 300 output tokens).
