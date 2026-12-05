### frontend/pages/workspace/LearnerAgeBands.tsx  (131)
- Purpose: the age-band editor ("Learner age bands", Option B). Two tables: classes (band picker per class) and students (own band picker, class, and the band in effect with its source).
- Calls: `fetchAgeBands` GET `/api/age-bands`; `setClassAgeBand` PUT `/api/age-bands/classes/:id` body `{ageBand}`; `setStudentAgeBand` PUT `/api/age-bands/students/:id` body `{ageBand}`. Reloads after each save.
- Sends: `ageBand` = `child` | `teen` | `adult` | `null` ("Not set").
- Renders: banner when `data.adultSchool` ("every student is taught as an adult whatever is set below"); "Read-only view." when `canEdit` is false (Academic Manager). Source labels: `school_setting_adult_learners`, `student_age_band`, `class_age_band`, `no_trusted_learner_age_source`, `invalid_school_setting`. Effective band shown as Child / Teen / Adult / Unknown.
- Confirm: `window.confirm` only when replacing or clearing an already-set band (client-side; server enforces).
- Precedence (text on screen): school adult-learners setting, then student's own band, then class band, else unknown. Band "sets the tutor's tone, examples and step size; it does not change the level or the lesson". No age boundaries defined here.
- Mounted in `App.tsx` at line 618 (Academic Manager block, read-only) and line 732 (role admin, editable).
- Teaching relevance: YES. This is the only place a school sets the age band the tutor uses. How the tutor reads it is server-side (not in this slice).
- Surprises: the adult-learners setting is read here only (`adultSchool` flag); where it is set is not in this slice. The file says Workspace Admin edits, but the route in `App.tsx:618` also renders it for Academic Manager (read-only via `canEdit`).

### frontend/services/geminiService.ts  (145)
- Purpose: legacy tutor entry point `getTutorResponse(history, prompt, lessonContext?)`, plus placeholder helpers.
- Tutor path: (1) `createTutorSessionWithRailway({prompt, history, lessonContext, subjectId:'general-tutor'})`; first non-empty of `response|text|message|answer|reply`, through `stripThinkingContent` (from `components/MessageContent`, not in slice). (2) Fallback POST `/api/me/tutor/sessions` body `{prompt, history, lessonContext}` (direct, not via the railway proxy). If both fail it throws "The AI tutor is unavailable right now. Please try again." No canned answer.
- Other exports: `getEmbedding` is a hash-based pseudo-random 768-dim vector (not a real embedding). `generateSpeech` and `generateImage` return null. `generateAssessment`, `getAssessmentRecommendations`, `generateRubric`, `generateLessonPlan` throw (text says the real feature lives elsewhere). `generateStudyPlan` and `generateInterventionPlan` return fixed template plans, with only the subject names taken from input.
- Connects to: `services/railwayApi.ts`; imports `stripThinkingContent` from `components/MessageContent` (not in slice).
- Teaching relevance: the tutor's text reply path (legacy; the newer client is `apiService.ts`). No teaching logic beyond sending `history` and `lessonContext`.
- Surprises: `getEmbedding` is fake, so any caller relying on it gets noise. The `subjectId` is fixed to `general-tutor`, so no course or lesson is named in the request except through `lessonContext`.

### frontend/services/railwayApi.ts  (86)
- Purpose: "legacy helpers" calling the backend through the `/api/railway` proxy. Exports `getRailwayEndpoint(path)` and `createTutorSessionWithRailway(payload)`.
- Base: `VITE_API_URL || '/api/railway'` with a leading `/api` stripped from the path.
- Sends: POST `{base}/me/tutor/sessions` with the payload plus `prompt` (default "Socratic tutoring query"), bearer token from `apiService.getToken()`. If the response has an `id`, it then POSTs `{base}/me/tutor/sessions/{id}/messages` body `{text: prompt}`. It returns the session with `response` and `text` set to the assistant text.
- Failures: all errors are caught and return null (the caller falls back). No error is shown to the user from here.
- Connects to: `services/geminiService.ts`; `services/apiService.ts` (`getToken`).
- Teaching relevance: this is the request shape the tutor receives (`prompt`, `history`, `lessonContext`, `subjectId`).
- Surprises: (inferred) the same `prompt` goes in the session-create body and again as the first message, so the tutor may record the learner's question twice. `history` and `lessonContext` go only with the create call, not with the message call.

### frontend/services/avatarService.ts  (75)
- Purpose: admin-side avatar catalogue for the "live avatars" screen (`AdminAvatarControlCenter`, which is in `components/enara/`, not in slice).
- Behaviour: no backend call. `fetchAvatarsList`, `fetchAvatarConfig`, `saveAvatarConfig`, `saveAdminAvatar`, `toggleAvatarActiveStatus` all read and write `localStorage` keys `enara_avatars_list` and `enara_avatar_config`. Falls back to `MOCK_AVATARS` / `DEFAULT_AVATAR_CONFIG` (from `../constants`, not in slice). `fetchAvatarAnalytics` returns `MOCK_AVATAR_ANALYTICS`.
- New avatar defaults: provider `enara-webrtc`, `avatarModelId` `laura`, `voiceId` `en-US-JennyNeural`, `latencyMs` fixed 170, `rating` fixed 5.0, id `av-` plus the last 4 digits of `Date.now()`.
- Connects to: `components/enara/AdminAvatarControlCenter.tsx` (imports these names); `App.tsx` lines 666 and 751.
- Teaching relevance: none directly. Which face the learner gets is decided elsewhere (`apiService` `/api/tutor-faces`, `/api/me/tutor-face`).
- Surprises: avatar choices and config are per browser only, never shared, never on the database. Analytics are mock. So an admin's "saved" avatar does not reach students through this file. The real tutor-face API is in `apiService.ts` (lines ~894-914) and is not used here.

### frontend/services/avatarVoice.ts  (410)
- Purpose: ElevenLabs voice for the live avatar (used when the backend reports `speech: 'elevenlabs'`). Mic goes to ElevenLabs realtime transcription (Scribe); the reply is spoken as 16 kHz PCM and paced to real time into the Anam sink, which lip-syncs only.
- Exports: `class AvatarVoice`, `interface AudioSink {sendAudioChunk, endSequence}`, `interface VoiceCallbacks`; re-exports `SentenceSplitter`, `languageOfText`, `VoiceLanguage`.
- Routes (via `avatarFetch`, prefix `/api/avatar`): POST `/session/{sessionId}/stt-token` returns `{token, model_id}`. POST `/speak` body `{session_id, text (cleaned), language}`, one call per sentence, returns PCM stream. A 503 with `error.code === 'AVATAR_VOICE_UNAVAILABLE'` calls `onVoiceUnavailable` (call switches to the video tutor's own voice).
- Transcription: `Scribe.connect` with `commitStrategy: VAD`, `vadSilenceThresholdSecs: 0.6`, `includeLanguageDetection: true`, `includeTimestamps: true`, browser echo cancellation, noise suppression, AGC. Uses `baseUri` `{relayWs}/s` when the relay answers.
- Callbacks: `onUtterance(text, language)` (a finished learner sentence, the tutor answers it), `onHearing` (live partial text), `onInterrupt`, `onSpeaking` (captions), `onNotCaught` (off-language: ask again), `onVoiceUnavailable`, `onError`.
- Rules: own-echo guard (`isEcho` against the avatar's last spoken words, 6 s window). Repeat guard (same text within 5 s, from `voiceText.ts`). Talk over the avatar only if at least 3 words (`interrupt()`). Each committed sentence rotates to a new transcription session. Off-language text (`isOffLanguage`) triggers `onNotCaught` and rotation. `AUTH_ERROR` and `QUOTA_EXCEEDED` are fatal (no reconnect). Reconnect delay from `retryPolicy.transcriptionReconnectDelayMs`. Mic off (`setMicMuted`, liveMute) closes the session; nothing is sent.
- Audio: output gain `OUTPUT_GAIN = 2.2` (hard-coded). `say()` fetches `/speak` per sentence. `sayInline()` takes PCM chunks already in the reply stream. Chunks are paced at 32000 bytes per second.
- Connects to: `apiService.avatarFetch`, `relay.ts`, `speechText.ts`, `voiceText.ts`, `sentenceSplitter.ts`, `retryPolicy.ts`, `@elevenlabs/client`; used by `components/enara/LiveAvatarModal.tsx` (not in slice).
- Teaching relevance: YES. Every finished learner sentence goes to the tutor through `onUtterance`, with the detected language (English or Arabic). Language is decided by script first (Arabic letters are Arabic).
- Surprises: the file header says the mic streams "straight to ElevenLabs", but the code sends it through the relay when the relay answers. The `/speak` text is sent after `stripMarkdownForSpeech`, so the server receives the spoken form, not the reply.

### frontend/services/utteranceRecorder.ts  (71)
- Purpose: keeps the last 2 to 12 s of mic audio in a ring buffer (16 kHz mono Int16) so the sentence just finished can be sent as a WAV clip for pronunciation feedback. Nothing is kept beyond the buffer; `stop()` zeroes it.
- Exports: `RATE = 16000`, `toPcm16k`, `wav`, `base64`, `class UtteranceRecorder` (`start`, `lastClip(seconds)` returns null under 0.5 s, `stop`).
- Mic: `getUserMedia` with echoCancellation, noiseSuppression, mono. Uses `ScriptProcessorNode` (deprecated API).
- Sent by: `components/enara/LiveAvatarModal.tsx` line ~611 (not in slice): POST `/session/{id}/pronunciation` body `{audio: base64(clip), reference_text}` through `avatarFetch`.
- Teaching relevance: pronunciation feedback for English or Arabic speech during a live call.
- Surprises: the header says "adults only; the server says when", so the gate is server-side. No kids check in this file. `ScriptProcessorNode` may be removed by browsers.

### frontend/services/voiceText.ts  (81)
- Purpose: text helpers for the live avatar's voice.
- Exports: `VoiceLanguage = 'english' | 'arabic'`, `languageOfText` (Arabic letters at least a third of Latin letters means Arabic), `toVoiceLanguage(code, text)` (script first, then the detector's code), `voiceWords`, `isEcho(heard, spoken)` (longest in-order run of words; 4 or more, or 60 percent, means echo), `REPEAT_WINDOW_MS = 5000`, `isRepeatUtterance`, `isOffLanguage(text, code)` (rejects Greek, Cyrillic, Hebrew, Devanagari, Thai, CJK, Hangul, etc., and any language code other than en or ar), `notCaughtLine(language)`.
- `notCaughtLine` text: EN "Sorry, I didn't catch that. Could you say it again?"; AR "معلش، مسمعتكش كويس. ممكن تقولها تاني؟".
- Connects to: `avatarVoice.ts`; `voiceText.test.ts`.
- Teaching relevance: language handling for live speech. Only English and Arabic are accepted; mixing is allowed.
- Surprises: the header records a real bug (2 Nov): each sentence reached the tutor twice while the session rotated; the repeat window is the fix.

### frontend/services/webAudioSink.ts  (55)
- Purpose: `WebAudioSink implements AudioSink`: plays the tutor's 16 kHz PCM in the browser for voice-only calls when the video avatar cannot connect.
- Behaviour: each chunk becomes an `AudioBufferSourceNode` scheduled right after the previous one (no gaps). `setMuted(true)` sets gain 0 (liveMute: speech keeps being scheduled, only unheard). `stopPlayback()` stops all sources (used on interrupt, caller not in slice). `endSequence()` is a no-op.
- Connects to: `avatarVoice.ts` (type `AudioSink`).
- Teaching relevance: the voice path when the avatar is down (same reply, no video).
- Surprises: none beyond the no-op `endSequence`.

### frontend/services/expressiveCues.ts  (17)
- Purpose: the expressive cue set for the video tutor (liveExpressive). The server picks one cue per tutor turn and sends it as its own line `{"cue":"happy"}`, never inside the reply text.
- Exports: `EXPRESSIVE_CUES = ['happy','warm','supportive','curious','concerned']` (only these five pass), `ExpressiveCue`, `isExpressiveCue`, `cueTag(cue)` returns `"[cue] "` for the Anam talk stream, `cueAtSeconds(charsBefore)` = chars divided by 14, rounded to 0.1 s.
- Rules from the header: a cue is never spoken by ENARA's voice, never captioned, never kept in the transcript. Inline in the talk stream when Anam speaks; as a `director_note_cue` data message when ENARA's voice is passed through.
- Teaching relevance: YES, for the live tutor's expression (emotion picked from the lesson's verdict, server-side).
- Surprises: "angry, sad, distressed, laughter, unknown" are dropped by design.

### frontend/services/sentenceSplitter.ts  (46)
- Purpose: `SentenceSplitter` cuts streamed reply text into speakable sentences as it arrives.
- Rules: the first phrase may end at a comma, colon, semicolon or Arabic comma once it has 8 or more characters (so speech starts sooner). After that, sentences end at `.!?؟` or a newline. Longer than 220 characters with no boundary: cut at the last space before 200. `flush()` returns the rest.
- Connects to: `avatarVoice.ts` (re-exported as `SentenceSplitter`).
- Teaching relevance: how long each spoken chunk is; no teaching content.

### frontend/services/speechText.ts  (127)
- Purpose: what the tutor's voice says. `stripMarkdownForSpeech(text, {keepEdges})` removes code fences and backticks (keeps words), link targets and URLs, citation markers `[1]`, and Markdown symbols, and turns simple maths into words. `SpeechChunkCleaner` does the same for streamed pieces (holds back the last half-word).
- Maths in words: English ("times", "divided by", "over", "squared", "cubed", "to the power of", "the square root of", "plus or minus", "is less than or equal to", "is about", "pi", "degrees") and Arabic equivalents. Chooses Arabic words if the text has Arabic letters.
- Connects to: `avatarVoice.ts`; used for `/speak` text and Anam's talk stream. Header says `backend/src/services/speechText.ts` is the same code and must be kept in step (backend copy not in slice, not checked).
- Teaching relevance: how formulas are spoken (reads "x squared", not "x^2").
- Surprises: duplicated code with the backend, kept in sync by comment only.

### frontend/services/relay.ts  (55)
- Purpose: live calls reach the video and speech services through Enara's relay (`https://rt.enara.app`, or `VITE_RELAY_URL`). Falls back to direct connection when the relay does not answer.
- Behaviour: `relayBase()` calls GET `{base}/health` with a 3 s timeout, caches the answer for 60 s. `markRelayDown()` marks it failed after a connection error. `relayWsBase` turns http into ws.
- Overrides: `?relay=off`, `?relay=<url>`, or `localStorage 'enara.relay'` set to `off` or a URL. Works for any visitor, not only tests.
- Connects to: `avatarVoice.ts`; `relay.test.ts`; `relay/worker.js` (the Cloudflare worker, in slice, skimmed only).
- Teaching relevance: none directly (transport).
- Surprises: any visitor can point the relay at another URL through localStorage (inferred risk: audio and tokens would go there). The override is not limited to test builds.

### frontend/services/tutorMarkdown.ts  (269)
- Purpose: tutor replies as learners see them (`TutorText`). Pure text steps on the model's Markdown before react-markdown renders it (raw HTML shown as text).
- Exports: `completeStreamingMarkdown` (closes open `**`, `*`, `_`, backtick and code fence while streaming; hides a lone marker on the last line), `prettifyMaths` (x^2 to x², `\frac{3}{4}` to ¾, `3*4` to `3 × 4`, `12 / 4` to `12 ÷ 4`, `3/4` to ¾, `sqrt(x)` to √x, LaTeX symbols such as `\pi`, `\leq`, `\theta` to characters; `$...$` only when it looks like maths), `toSuperscript`, `prettyFraction`, `linkCitations` (`[1]` or `[١]` to `[1](#cite-1)`), `simplifyForKids` (headings to bold lines, list markers and quotes removed, numbered lists kept as `1\.`), `firstStrongDir` (rtl or ltr), `prepareTutorMarkdown(text, {streaming, simple})` (runs the steps in that order).
- Code and URLs are masked before any change.
- Connects to: `tutorMarkdown.test.ts` (kids and maths cases); `TutorText` component (not in slice); the `simple` flag comes from the caller (not in slice).
- Teaching relevance: YES. The learner sees the reply after this step: maths as Unicode, citations as chips, and for children (`simple`) no headings or lists.
- Surprises: no LaTeX rendering; maths is text only. Kids mode is only the `simple` flag here; which replies get it is decided elsewhere.

### frontend/services/retryPolicy.ts  (30)
- Purpose: retry rules. `retryDelayMs(method, status, retryAfter, attempt)`: only GET, only 503 with a numeric `Retry-After`, at most `MAX_RETRIES = 2`, wait is `Retry-After` plus jitter up to 2 s, capped at 10 s. POST, PUT, PATCH and DELETE are never re-sent.
- Live transcription reconnect: `transcriptionReconnectDelayMs(quickCloses, fatal)` gives 500 ms doubling, capped at 8 s, and stops after `MAX_QUICK_CLOSES = 3` quick closes (under 10 s, `QUICK_CLOSE_MS`) or on a fatal error.
- Connects to: `apiService` (read requests), `avatarVoice.ts`; `retryPolicy.test.ts`.
- Teaching relevance: none directly (reliability of the live call).
- Surprises: none. The stated reason is that each reconnect buys a paid token.

### frontend/services/micCheck.ts  (236)
- Purpose: microphone check before a speaking exam, the tutor's voice input or the live avatar starts. Pure helpers, no side effects at load.
- Exports: `isInFrame`, `browserFamily(ua)`, `isSafari`, `showSafariFrameHint`, `classifyMicError(error, inFrame)` (NotAllowed or Security error gives `denied`, or `blocked_in_frame` inside a frame; NotFound or Overconstrained gives `no_microphone`; NotReadable or Abort gives `busy`; TypeError gives `unsupported`), `classifySpeechRecognitionError` (Web Speech API strings: `not-allowed`, `service-not-allowed`, `audio-capture`), `micPolicy(doc)` (Permissions Policy, no prompt), `likelyMicStatus`, `quickMicCheck()` (on load, no prompt), `probeMic({video?})` (getUserMedia, then stops every track), `micTelemetryEvent(status)`, `micMessage(status, lang)` (EN and AR texts; `newTab: true` only for `blocked_in_frame`).
- Telemetry events: `mic_ok`, `mic_blocked_in_frame`, `mic_denied`, `mic_none`, `mic_busy`, `new_tab_opened`.
- Connects to: `lmsNewTab.ts`; `apiService.reportMicTelemetry` (POST `/api/lms/telemetry/mic`, line ~1585).
- Teaching relevance: indirect. Blocks the speaking exam and the tutor voice when the mic is not available; the message tells the learner what to do.
- Surprises: the Web Speech API (`classifySpeechRecognitionError`) is still named as the tutor's voice input, so a browser speech path exists alongside ElevenLabs (inferred). Safari cannot be checked in advance (inline comment).

### frontend/services/lmsNewTab.ts  (50)
- Purpose: "Open in new tab" that works in Safari for the mic inside an LMS frame. `openLmsNewTab(target, {bearer, feature})` opens `about:blank` synchronously in the click, then after `lmsNewTabUrl` answers it points the tab at ENARA (`w.location.replace`). Returns `opened`, `blocked` (with the url, for a plain link) or `failed`.
- Telemetry: `reportNewTabOpened` calls `apiService.reportMicTelemetry` with `event: 'new_tab_opened'`.
- Connects to: `apiService` (`lmsNewTabUrl`, `reportMicTelemetry`); `micCheck.ts`.
- Teaching relevance: none directly (access to the mic and the tutor from an LMS page).
- Surprises: sets `w.opener = null` by hand, because `noopener` is not used.

### frontend/App.tsx  (786)  [PARTIAL: kids, age-band and tutor parts read; rest skimmed]
- Kids: `KidsApp` is lazy-loaded from `./kids/KidsApp` (not in slice). `usesKidsApp(role, user)` = role `student` AND `user.uiMode === 'kids'`. When true, the student branch returns `<KidsApp userName tourPending sharedAssessmentId sharedCourseId lmsAssignmentId lmsPage lmsStudent onSignOut/>` and no other student layout. `kidsMode` is re-read with `refreshSession()` at load, so staff can switch a student to kids at any time. Progress, assignments and study-plan probes are skipped when kids (lines 348-369).
- Tutor drawer (`isTutorOpen`, `handleAskTutor`, `tutorMessage`, `tutorSessionId`) is only in the standard student layout, not in the kids branch.
- Age bands: `<LearnerAgeBands/>` at line 618 (Academic Manager) and 732 (admin only).
- Live avatars: `AdminAvatarControlCenter` at lines 666 and 751 (`page === 'live-avatars'`).
- Teaching relevance: where kids and standard students diverge; the tutor entry point for standard students.
- Surprises: the kids branch passes no `onAskTutor`, so tutor access for kids is inside `KidsApp` (not in slice).

### frontend/services/apiService.ts  (1887)  [PARTIAL: tutor, live, avatar, age-band and kids routes read by grep and short sections]
- Tutor (student): GET `/api/me/tutor/speaking` returns `{microphone, liveCall}` (`getTutorSpeaking`, the kidsSpeaking switch). GET `/api/me/tutor/live-usage` returns `LiveUsage` (`callsUsedToday`, `callsLeftToday`, `dailyLimit`, `secondsUsedToday`, `minutesUsedToday`, `maxCallSeconds`), null on 404. GET and POST `/api/me/tutor/sessions` (body `{courseId, lessonId, title}`), GET and DELETE `/api/me/tutor/sessions/:id`, POST `/api/me/tutor/sessions/:id/messages` body `{text, context}`, a streamed reply at `/api/me/tutor/sessions/:id/messages/stream` (read as P20, body not read), POST `/api/me/tutor/visualize` body `{html}`, POST `/api/me/tutor/handoff` body `{kind, refId}`.
- Tutor face: GET and PUT `/api/tutor-faces` (school admin), PUT `/api/tutor-faces/student-options`, GET and PUT `/api/me/tutor-face` (student pick). This is the live avatar face path, not `avatarService.ts`.
- Avatar: `avatarFetch(path)` = `fetch('/api/avatar' + path)`, raw fetch, `keepalive` option. Paths used in slice: `/session/{id}/stt-token`, `/speak`. Used by `LiveAvatarModal.tsx` (not in slice): `/artifact/{id}`, `/session/{id}` (DELETE), `/session/{id}/fallback`, `/query-stream`, `/session/{id}/pronunciation`, `/session/{id}/heartbeat`, `/session/{id}/language`, `/session` (create).
- Speaking practice: POST `/api/me/assignments/:id/attempts/:attemptId/speaking/begin` (body `{mode, consent}`), POST `.../speaking/turn` (form upload or `{text, turnCount}`), POST `/api/speaking/preview`, GET `/api/assignments/:id/speaking-attempts`, POST `.../speaking/remove-transcript`.
- Age bands: GET `/api/age-bands`, PUT `/api/age-bands/students/:id` and `/api/age-bands/classes/:id` body `{ageBand}`, type `AgeBandOverview` (`values`, `adultSchool`, `canEdit`, `classes`, `students` with `effective {ageBand, source, status}`).
- Kids: `SessionUser.uiMode?: 'standard' | 'kids'` ("'kids' only for a student the school moved"). `getTutorSpeaking` comment: "kidsSpeaking: may the kids app show the chat microphone and the live call".
- Telemetry: POST `/api/lms/telemetry/mic` (keepalive) inside `reportMicTelemetry`.
- Teaching relevance: this is the real client for the tutor, live avatar, speaking exams and age bands. Read it in full when wiring the tutor to the database.
- Surprises: `geminiService.ts` and `railwayApi.ts` duplicate the tutor session calls outside this file.

### frontend/server.ts  (580)  [PARTIAL: avatar and Gemini routes and staging switch read by grep]
- `/api/railway` is proxied unchanged to `${BACKEND_URL}/api` (line 66). `/uploads` also proxied.
- Staging (`ENARA_STAGING=true`): `/api/avatar` and `/api/gemini` return 404 ("Not available in staging") (line 72-76).
- Not staging: an in-process legacy avatar service with in-memory state (`avatarConfig`, provider default `enara-webrtc`, `AVATAR_API_KEY`, `AVATAR_API_ENDPOINT` default `/api/avatar`, `AVATAR_MODEL_ID`, `AVATAR_VOICE_ID` default `en-US-JennyNeural`, default avatar `Athena_Expressive_Interactive_v3`). Routes: GET `/api/avatar/list`, POST `/api/avatar/admin/save`, POST `/api/avatar/admin/toggle`, GET and POST `/api/avatar/config`, POST `/api/avatar/session/new` (calls `${apiEndpoint}/v1/streaming.new`), POST `/session/start` (`streaming.start`), POST `/speak` (`streaming.task`), POST `/session/stop`, GET `/analytics`. A provider `elevenlabs-did` also appears in the list.
- POST `/api/gemini/generate` calls Google Gemini directly with `GEMINI_API_KEY`, model `gemini-3.6-flash`, bypassing the AI gateway.
- Teaching relevance: none directly; this is the direct-provider path the staging rules forbid.
- Surprises: in production this server still calls providers directly, bypassing the AI Gateway and budgets (the file's own staging comment says so). Avatar config is in memory only (lost on restart).

### frontend/stagingGuard.ts  (51)
- Purpose: refuses to start the frontend server in staging unless isolated. `frontendStagingProblems(env)`: `BACKEND_URL` must be https (or http to `*.railway.internal`), must not be a known production host (`enara.app`, `www.enara.app`, two Vercel sandbox hosts, two Railway or Render production hosts) and not localhost. `GEMINI_API_KEY` and `AVATAR_API_KEY` must be unset. `NODE_ENV` must be `production`.
- Connects to: `server.ts` (line 14).
- Teaching relevance: none.
- Surprises: keep the host list in step with `backend/src/config/stagingGuard.ts` (a backend test checks this, not in slice).

### frontend/pages/StudentManagement.tsx  (1468)  [PARTIAL: kids switch read by grep]
- Kids switch: `uiMode` checkbox "Enara Kids: Show this student the kids interface: bigger buttons, simpler words, stars instead of scores", on both the add form (line ~1035) and the edit form (line ~1428). "Kids" badge in the student list (line ~577, 670).
- Teaching relevance: YES. Staff set the kids interface here; this sets `uiMode` on the student.
- Surprises: the kids choice is a plain checkbox; no age check here.

### frontend/services/roleRouting.ts  (154)  [PARTIAL]
- `KIDS_TAB_FOR_PAGE`: `dashboard`→home, `courses`→learning, `progress`→progress, `assignments-student`→assignments, `study-plan`→plan, `results`→results. `kidsTabForLmsPage(page)` falls back to `home`.
- `ACADEMIC_MANAGER_PAGES` includes `{page:'age-bands', label:'Learner age bands (view)'}`.
- Teaching relevance: where a kids student lands from an LMS launch.

### frontend/pages/workspace/AIChat.tsx  (184)  [head only]
- Purpose: "AI Chat (P3)" for staff: answers only from approved documents, via `askEducatorChat`, conversation list, documents list, usage chip. Not the student tutor.

### frontend/public/kids/pics/index.json  (324)
- Data: `_source` says ENARA's own drawn picture set (21 Nov 2026), Cambridge Pre A1 Starters words. `words` maps a word to its SVG slug (about 320 entries, inferred from 324 lines). Images at `/kids/pics/{slug}.svg`.
- Connects to: e2e `17-kids-audio-visual.spec.ts`; the kids picture choices (the kids app, not in slice).
- Teaching relevance: YES (kids vocabulary pictures).

