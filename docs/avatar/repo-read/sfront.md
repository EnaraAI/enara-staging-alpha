# sfront notes: e2e tests, frontend pages and services (slices s43, s47-s52)

## Slice summary
1. Scope: 248 paths in 7 slices. 16 frontend files read in full: the tutor and avatar services, the voice and speech modules, `expressiveCues`, `micCheck`, `lmsNewTab`, `retryPolicy`, and the school age-band screen `pages/workspace/LearnerAgeBands.tsx`. 7 more were read in part (grep and sections): `App.tsx`, `apiService.ts`, `server.ts`, `roleRouting.ts`, `StudentManagement.tsx`, `stagingGuard.ts`, `AIChat.tsx` (head only). The other 224 were skimmed (header and exports only; the kids picture index JSON was head-checked). 44 research JSON and MD files in s52 were listed only, not read.
2. Tutor text chat, real path: `apiService.ts` `createTutorSession` / `sendTutorMessage` / streamed `messages/stream` on `/api/me/tutor/sessions`. The older `geminiService.ts` and `railwayApi.ts` do the same calls through `/api/railway` with a fallback. Inferred: the learner's prompt goes in the create body and again as the first message, so it may be recorded twice.
3. Tutor reply shown through `services/tutorMarkdown.ts`: streaming completion, maths as Unicode (x², ¾, ×, ÷), citations as `#cite-n` chips, and for kids `simplifyForKids` (no headings or lists). Maths is text only; there is no LaTeX rendering.
4. Live avatar voice (`avatarVoice.ts`): mic goes to ElevenLabs realtime (Scribe, VAD 0.6 s, language detection) using a token from `POST /api/avatar/session/:id/stt-token`. Each sentence is spoken with `POST /api/avatar/speak` and played as 16 kHz PCM into the Anam lip-sync sink (gain 2.2). Each finished learner sentence goes to the tutor through `onUtterance(text, 'english' | 'arabic')`.
5. Voice guards: echo suppression (`isEcho`, 6 s), repeat suppression (5 s), talk-over-avatar needs 3 or more words, off-language speech (only en and ar accepted) gets "say it again", AUTH and quota errors are fatal, reconnect gives up after 3 quick closes (`retryPolicy.ts`).
6. Pronunciation: `utteranceRecorder.ts` keeps 12 s of mic audio and sends a WAV clip to `/session/:id/pronunciation` (adults only, decided by the server).
7. Avatar admin is not on the backend: `avatarService.ts` reads and writes `localStorage` only (`enara_avatars_list`, `enara_avatar_config`) with mock analytics. The real face choice is `/api/tutor-faces` and `/api/me/tutor-face` (in `apiService.ts`). Legacy in-memory `/api/avatar/*` and `/api/gemini/*` in `server.ts` call providers directly; they are 404 in staging, and `stagingGuard.ts` refuses to start with `GEMINI_API_KEY` or `AVATAR_API_KEY` set.
8. Relay: `relay.ts` routes STT and live traffic through `https://rt.enara.app` (health check 3 s, cached 60 s), falling back to direct. Any visitor can override it with `localStorage 'enara.relay'` (inferred risk).
9. Kids mode: `App.tsx` renders `KidsApp` (lazy, not in slice) when `role=student` and `uiMode='kids'`, re-read at load. Staff set it with a checkbox in `StudentManagement.tsx`. `GET /api/me/tutor/speaking` returns `{microphone, liveCall}` (kidsSpeaking switch; e2e 18 expects both true on lms-test). Kids pictures: `public/kids/pics/index.json` (about 320 words, ENARA's own SVGs, e2e 17). Kids LMS tab map is in `roleRouting.ts`.
10. Age bands, the school screen: `pages/workspace/LearnerAgeBands.tsx` (App line 732, admin only; line 618 read-only for Academic Manager). Routes GET `/api/age-bands`, PUT `/api/age-bands/students/:id` and `/classes/:id`, body `{ageBand: child|teen|adult|null}`. Order: school adult-learners setting, then student band, then class band, else unknown. The band sets tone, examples and step size, not the level. The adult-learners setting is shown here (`adultSchool`) but is set outside this slice.
11. Expressive cues (`expressiveCues.ts`): only `happy, warm, supportive, curious, concerned` pass. The cue goes as its own line, never spoken or captioned, and reaches the video tutor only.
12. Speech text (`speechText.ts`): replies are cleaned for the voice (no Markdown, citations or LaTeX; maths in words, English or Arabic). Header says a backend copy must be kept in step (backend file not read).
13. Mic checks (`micCheck.ts`, `lmsNewTab.ts`): inside an LMS frame the mic can be blocked; Safari opens a blank tab in the click, then points it at ENARA (one-time link). Telemetry POST `/api/lms/telemetry/mic`.
14. Tests in slice pin down: echo and repeat rules, Arabic and English detection, tutor maths and kids simplification, the retry rules, and the relay fallback. The e2e scenarios 17-19, 46-49 (kids, tutor markdown, live captions, expressive, roleplay, time used) describe these features; the headers were read, the bodies were not.
15. Gaps for the wiring task: the tutor's own teaching logic, the `KidsApp` screens, `LiveAvatarModal.tsx`, the `TutorText` component, and `backend/src/services/speechText.ts` are outside this slice and were not read. Which band the tutor applies is decided server-side and was not checked.


## Slice s43
- `e2e/tests/11-parents-p2.spec.ts` (203 lines): // Scenario 11 (Parents P2, docs/parents/P2_NOTES.md). Switches on as on lms-test:
- `e2e/tests/12-parents-p3.spec.ts` (115 lines): // Scenario 12 (Parents P3, docs/parents/P3_NOTES.md). PARENT_GRADES_AFTER_REVIEW_ENABLED
- `e2e/tests/13-parents-p4.spec.ts` (143 lines): // Scenario 13 (Parents P4, docs/parents/P4_NOTES.md). PARENT_EMAILS_ENABLED on, as on
- `e2e/tests/14-parents-p5.spec.ts` (69 lines): // Scenario 14 (Parents P5, docs/parents/P5_NOTES.md). PARENT_CSV_INVITES_ENABLED on, as on
- `e2e/tests/15-errors-to-work-on.spec.ts` (81 lines): // Scenario 15: learner memory phase 1, "errors to work on" (ENARA_ENGINE_V2 workOn, as on lms-test). Fake data only; AI stays paused.
- `e2e/tests/16-moodle-quiz-errors.spec.ts` (71 lines): // Scenario 16: errors to work on from Moodle's OWN quizzes (ENARA_ENGINE_V2 moodleQuiz + workOn, as on lms-test). Fake data only.
- `e2e/tests/17-kids-audio-visual.spec.ts` (20 lines): // Scenario 17 (NEXT_PLAN item 1, kidsAudioVisual): the picture choices for children under 9. The pictures are served from ENARA's own
- `e2e/tests/18-kids-speaking.spec.ts` (10 lines): // Scenario 18 (kidsSpeaking, owner go 21 Nov 2026): on lms-test children can speak to the tutor (the kids chat microphone) and to the live
- `e2e/tests/19-tutor-markdown.spec.ts` (75 lines): // Scenario 19 (tutor replies shown as formatted text, 21 Nov 2026): the learner opens the AI tutor
- `e2e/tests/20-parents-all-subjects.spec.ts` (107 lines): // Scenario 20 (docs/parents/ALL_SUBJECTS_PLAN.md, PARENT_ALL_SUBJECTS_ENABLED on, as on lms-test):
- `e2e/tests/21-engine-closed-types.spec.ts` (145 lines): // Scenario 21 (assessment engine P1b, docs/tutor/ASSESSMENT_ENGINE_PLAN.md §10; ENARA_ENGINE_V2 assessTypesV1 on, as on lms-test):
- `e2e/tests/22-engine-open-review.spec.ts` (78 lines): // Scenario 22 (assessment engine P2a, docs/tutor/ASSESSMENT_ENGINE_PLAN.md §3; ENARA_ENGINE_V2 assessGrading on, as on lms-test).
- `e2e/tests/23-engine-subjects.spec.ts` (70 lines): // Scenario 23 (assessment engine P3a, docs/tutor/ASSESSMENT_ENGINE_PLAN.md §3; ENARA_ENGINE_V2 assessSubjects on, as on lms-test).
- `e2e/tests/24-engine-listening.spec.ts` (56 lines): // Scenario 24 (assessment engine P3b, docs/tutor/ASSESSMENT_ENGINE_PLAN.md §3; ENARA_ENGINE_V2 assessMedia on, as on lms-test).
- `e2e/tests/25-item-bank.spec.ts` (51 lines): // Scenario 25 (assessment engine P4, docs/tutor/ASSESSMENT_ENGINE_PLAN.md §6; ENARA_ENGINE_V2 assessGen on, as on lms-test).
- `e2e/tests/26-engine-code.spec.ts` (14 lines): // Scenario 26 (owner, 23 Nov 2026): the programming-question grader was a misunderstanding and is switched OFF everywhere
- `e2e/tests/27-school-app-a1.spec.ts` (92 lines): // Scenario 27 (docs/lms/PARENTS_SCHOOL_APP_PLAN.md, step a1; SCHOOL_APP_*_ENABLED on as on lms-test):
- `e2e/tests/28-school-app-a2.spec.ts` (114 lines): // Scenario 28 (docs/lms/PARENTS_SCHOOL_APP_PLAN.md, step a2): the parent school screens, on a phone (390 px).
- `e2e/tests/29-school-app-a3.spec.ts` (75 lines): // Scenario 29 (docs/lms/PARENTS_SCHOOL_APP_PLAN.md, step a3): the school admin's screens on the staff Parents page.
- `e2e/tests/30-school-app-a4.spec.ts` (63 lines): // Scenario 30 (docs/lms/PARENTS_SCHOOL_APP_PLAN.md, step a4): school notice emails, through the parent email safety path (captured).
- `e2e/tests/31-school-app-b1.spec.ts` (80 lines): // Scenario 31 (docs/lms/PARENTS_SCHOOL_APP_PLAN.md, step b1): fees and instalments, display only (ENARA never takes payments).
- `e2e/tests/32-school-app-b2.spec.ts` (79 lines): // Scenario 32 (docs/lms/PARENTS_SCHOOL_APP_PLAN.md, step b2): the fee screens.
- `e2e/tests/33-school-app-b3.spec.ts` (44 lines): // Scenario 33 (docs/lms/PARENTS_SCHOOL_APP_PLAN.md, step b3): fee receipts.
- `e2e/tests/34-school-app-c1.spec.ts` (63 lines): // Scenario 34 (docs/lms/PARENTS_SCHOOL_APP_PLAN.md, step c1): buses (stop times only; no live GPS).
- `e2e/tests/35-school-app-c2.spec.ts` (77 lines): // Scenario 35 (docs/lms/PARENTS_SCHOOL_APP_PLAN.md, step c2): the bus screens.
- `e2e/tests/36-school-app-d1.spec.ts` (79 lines): // Scenario 36 (docs/lms/PARENTS_SCHOOL_APP_PLAN.md, step d1): requests to the office and consent forms (tap-to-sign record).
- `e2e/tests/37-school-app-d2.spec.ts` (93 lines): // Scenario 37 (docs/lms/PARENTS_SCHOOL_APP_PLAN.md, step d2): the request and consent screens.
- `e2e/tests/38-school-app-e1.spec.ts` (92 lines): // Scenario 38 (docs/lms/PARENTS_SCHOOL_APP_PLAN.md, step e1): the parents' assistant, with the plan's safety tests.
- `e2e/tests/39-school-app-e2.spec.ts` (86 lines): // Scenario 39 (docs/lms/PARENTS_SCHOOL_APP_PLAN.md, step e2): the assistant on a phone, English and Arabic.
- `e2e/tests/40-school-app-moodle.spec.ts` (51 lines): // Scenario 40: the parents school app's Moodle connector (client answer 1). Fake data on the test Moodle.
- `e2e/tests/41-school-app-mappings.spec.ts` (90 lines): // Scenario 41: saved column mappings for imports. A school's own export uses its own column names:
- `e2e/tests/42-bus-live-map.spec.ts` (122 lines): // Scenario 42: the live bus map (owner "go" 25 Nov 2026: the supervisor's phone shares the position during a trip).
- `e2e/tests/43-bus-door-to-door.spec.ts` (99 lines): // Scenario 43: door to door (owner "go" 25 Nov 2026: the parent sets the home, the school confirms; all notices on; the supervisor
- `e2e/tests/44-family-account.spec.ts` (51 lines): // Scenario 44: the family account (owner "go" 25 Nov 2026). Mona Hassan signs in with her email and password and sees her three
- `e2e/tests/45-platform-status.spec.ts` (26 lines): // Scenario 45: the design app's "Models & Mishkat" screen reads GET /api/platform/status (LMS_DESIGN_PLATFORM_STATUS, as on
- `e2e/tests/46-knowledge-tracing.spec.ts` (100 lines): // Scenario 46: knowledge tracing Phase 1 (docs/specs/knowledge-tracing-phase1-plan.md §6), KT_ENGINE=on for LT-SCHOOL-A as on lms-test.
- `e2e/tests/46-live-mute.spec.ts` (75 lines): // Scenario 46 (live tutor quick fix 1, switch liveMute): in a live call the learner can turn their microphone off
- `e2e/tests/47-live-captions.spec.ts` (119 lines): // Scenario 47 (live tutor quick fix 2, switch liveCaptions): a captions toggle in the live call, off by default and
- `e2e/tests/48-live-expressive.spec.ts` (81 lines): // Scenario 48 (live tutor item 5, switch liveExpressive): the expressive avatar. Voice-only call (lib/liveCall.ts: no
- `e2e/tests/48-live-time-used.spec.ts` (115 lines): // Scenario 48 (live tutor quick fix 3, switch liveTimeUsed): GET /api/me/tutor/live-usage (read only) gives the
- `e2e/tests/49-live-roleplay.spec.ts` (114 lines): // Scenario 49 (live tutor item 4, role-play lessons; switch liveRolePlay on): the scene card in the live call. Voice-only call as in
- `e2e/tests/50-saudi-pack.spec.ts` (90 lines): // Scenario 50: the Saudi pack loads (docs/saudi/SAUDI_PACK.md; LMS_SA_PACK_SCHOOLS=SA-RIYADH-DEMO, as on lms-test). The Saudi school
- `e2e/tests/51-saudi-import.spec.ts` (66 lines): // Scenario 51: Noor / Madrasati import (Saudi pack PR 1; LMS_SA_IMPORT_SCHOOLS=SA-RIYADH-DEMO, as on lms-test). The maths teacher of
- `e2e/tests/52-saudi-analysis.spec.ts` (74 lines): // Scenario 52: test analysis and plans (Saudi pack PR 2; LMS_SA_ANALYSIS_SCHOOLS=SA-RIYADH-DEMO, as on lms-test). The maths teacher of
- `e2e/tests/53-saudi-spec.spec.ts` (61 lines): // Scenario 53: table of specifications (Saudi pack PR 3; LMS_SA_SPEC_SCHOOLS=SA-RIYADH-DEMO, as on lms-test). The maths teacher of the
- `e2e/tests/54-saudi-lessons.spec.ts` (64 lines): // Scenario 54: lesson plans on the Saudi template (Saudi pack PR 4; LMS_SA_LESSONS_SCHOOLS=SA-RIYADH-DEMO, as on lms-test). The school
- `e2e/tests/55-saudi-parent-report.spec.ts` (61 lines): // Scenario 55: the parent report (Saudi pack PR 5; LMS_SA_PARENTS_SCHOOLS=SA-RIYADH-DEMO, as on lms-test). The maths teacher opens a
- `e2e/tests/56-saudi-behaviour.spec.ts` (63 lines): // Scenario 56: behaviour notes (Saudi pack PR 6; LMS_SA_BEHAVIOUR_SCHOOLS=SA-RIYADH-DEMO, as on lms-test). The maths teacher notes a
- `e2e/tests/57-saudi-portfolio.spec.ts` (58 lines): // Scenario 57: the teacher performance file (Saudi pack PR 7; LMS_SA_PORTFOLIO_SCHOOLS=SA-RIYADH-DEMO, as on lms-test). The maths teacher
- `e2e/tests/58-saudi-time-saved.spec.ts` (68 lines): // Scenario 58: time saved (Saudi pack PR 8; LMS_SA_TIMESAVED_SCHOOLS=SA-RIYADH-DEMO, as on lms-test). The maths teacher prepares and
- `e2e/tests/59-saudi-curriculum.spec.ts` (50 lines): // Scenario 59: the school's textbook structure (Saudi pack PR 11; LMS_SA_CURRICULUM_SCHOOLS=SA-RIYADH-DEMO, as on lms-test). The demo
- `e2e/tests/60-saudi-nafs.spec.ts` (81 lines): // Scenario 60: NAFS-style practice (Saudi pack PR 12; LMS_SA_NAFS_SCHOOLS=SA-RIYADH-DEMO, as on lms-test). The maths teacher sees the
- `e2e/tests/61-saudi-test-images.spec.ts` (108 lines): // Scenario 61: images in ENARA tests (Saudi pack PR 14). The maths teacher builds a practice test from one image-only official item
- `e2e/tests/62-saudi-nafs-judge.spec.ts` (50 lines): // Scenario 62: the exam generator's rubric and judge (Saudi pack PR 15), with the E2E stand-in model (LMS_E2E_MOCK_AI, never on
- `e2e/tests/63-mishkat7b.spec.ts` (76 lines): // Scenario 63 (switch mishkat7b, as on lms-test): Mishkat7B, the ALLaM-7B grader, scores an essay through the real grading path, with
- `e2e/tests/webkit.spec.ts` (27 lines): // Scenario 7, Safari (WebKit): Safari has no frame-policy API, so before the
- `e2e/tsconfig.json` (13 lines): no header
- `frontend/.env.example` (8 lines): # Server-side Gemini API key
### frontend/App.tsx  (786)  [PARTIAL: kids, age-band and tutor parts read; rest skimmed]
- Kids: `KidsApp` is lazy-loaded from `./kids/KidsApp` (not in slice). `usesKidsApp(role, user)` = role `student` AND `user.uiMode === 'kids'`. When true, the student branch returns `<KidsApp userName tourPending sharedAssessmentId sharedCourseId lmsAssignmentId lmsPage lmsStudent onSignOut/>` and no other student layout. `kidsMode` is re-read with `refreshSession()` at load, so staff can switch a student to kids at any time. Progress, assignments and study-plan probes are skipped when kids (lines 348-369).
- Tutor drawer (`isTutorOpen`, `handleAskTutor`, `tutorMessage`, `tutorSessionId`) is only in the standard student layout, not in the kids branch.
- Age bands: `<LearnerAgeBands/>` at line 618 (Academic Manager) and 732 (admin only).
- Live avatars: `AdminAvatarControlCenter` at lines 666 and 751 (`page === 'live-avatars'`).
- Teaching relevance: where kids and standard students diverge; the tutor entry point for standard students.
- Surprises: the kids branch passes no `onAskTutor`, so tutor access for kids is inside `KidsApp` (not in slice).

- `frontend/DOCUMENTATION.md` (154 lines): # Enara: The Intelligence Layer for Education - Platform Documentation
- `frontend/Dockerfile` (16 lines): # Route client-side API calls through the same-origin proxy instead of the old Railway host.
- `frontend/Dockerfile.staging` (21 lines): # Staging frontend image (Railway, service enara-staging-frontend).
- `frontend/PLATFORM_DOCUMENTATION.md` (115 lines): # Enara: The Intelligence Layer for Education - Platform Documentation
- `frontend/bus/BusApp.tsx` (267 lines): // Live bus map: the bus supervisor's phone, at /bus. Sign in once with the code from the school (the phone keeps a bus token,
- `frontend/bus/bus.css` (44 lines): /* The bus supervisor's phone page (/bus): big buttons, high contrast, logical properties for Arabic. */

## Slice s47
- `frontend/pages/CurriculumCenter.tsx` (2000 lines): no header | exports: CurriculumCenter 
- `frontend/pages/DemoPortal.tsx` (106 lines): // Public partner demo page (/demo): one click opens a fresh, private demo | exports: DemoPortal 
- `frontend/pages/Diagnostic.tsx` (179 lines): // A short adaptive check: one question at a time, chosen by the server. No | exports: Diagnostic 
- `frontend/pages/EnaraAdminDashboard.tsx` (1043 lines): no header | exports: EnaraAdminDashboard 
- `frontend/pages/EnaraCreditManagement.tsx` (734 lines): no header | exports: EnaraCreditManagement 
- `frontend/pages/InstitutionAnalytics.tsx` (328 lines): no header | exports: InstitutionAnalytics 
- `frontend/pages/Integrations.tsx` (1030 lines): // Validation State | exports: Integrations 
- `frontend/pages/KnowledgeMap.tsx` (401 lines): // A student's learning objectives with their mastery estimate, how much | exports: KnowledgeMap 
- `frontend/pages/LearningEvents.tsx` (218 lines): // Admin explorer for the learning event log: what students did, when, and | exports: LearningEvents 
- `frontend/pages/LearningObjectives.tsx` (447 lines): // Admins (and later teachers) define a curriculum's learning objectives and | exports: LearningObjectives 
- `frontend/pages/LmsActivity.tsx` (274 lines): // LMS Phase 8 ("more activities, no grade"): the page an LMS activity opens | exports: ACTIVITY_PAGE studentProblemText teacherProblemText LmsActivityStudent LmsActivityOverview 
- `frontend/pages/LmsConnections.tsx` (457 lines): // "LMS connections" (Phase 1a): register an LMS by hand (LTI 1.3), see its | exports: LmsConnections 
- `frontend/pages/LmsLaunch.tsx` (126 lines): // Landing page for a launch from an LMS: /lms/launch#lt=<one-time token>, or | exports: onLmsLaunchPath LmsLaunch LmsFrameBar LmsPreviewBanner 
- `frontend/pages/LmsOnboarding.tsx` (182 lines): // LMS step 2 (ENARA admins): "New school". One form makes the school, its | exports: LmsOnboarding 
- `frontend/pages/LmsPicker.tsx` (359 lines): // LMS Phase 2: the activity picker, shown inside the LMS when a teacher clicks | exports: onLmsPickerPath LmsPicker 
- `frontend/pages/LmsProblems.tsx` (208 lines): // LMS Phase 1b: the "Problems" section of LMS connections. Failed or warned | exports: LmsProblems 

## Slice s48
- `frontend/pages/LmsSchoolStatus.tsx` (412 lines): // LMS step 2: the school connection status page (S5: school admins for their | exports: Lang initialLang formatElapsed LangSwitch InviteBox LmsSchoolStatus 
- `frontend/pages/Login.css` (186 lines): /* Sign-in "Floating Classroom" (redesign concept B, chosen 31 Oct 2026).
- `frontend/pages/Login.tsx` (443 lines): // Sign-in "Floating Classroom" (redesign concept B). The sign-in flow is the | exports: PARENT_LINK_INTENT_KEY Login 
- `frontend/pages/ManagementDashboard.tsx` (333 lines): no header | exports: ManagementDashboard 
- `frontend/pages/ParentCodeTools.tsx` (149 lines): // Parents P2 (PARENT_CODE_TOOLS_ENABLED) on the staff Parents page: | exports: SHEET_SECRET SHEET_NO_MOODLE ParentCodeTools 
- `frontend/pages/ParentCsvInvites.tsx` (124 lines): // Parents P5 (PARENT_CSV_INVITES_ENABLED + the school's "CSV invites" setting): the school | exports: ParentCsvInvites 
- `frontend/pages/ParentSchoolSettings.tsx` (89 lines): // The school admin's parent settings on the staff Parents page (audited on the server): | exports: ParentSchoolSettings 
- `frontend/pages/ParentsAdmin.tsx` (143 lines): // Parents P1 (PARENT_SETTINGS_ENABLED): the "Parents" page. | exports: ParentsAdmin 
- `frontend/pages/ResearchInsights.tsx` (1338 lines): // ---- Formatting helpers (null → "—") ---- | exports: ResearchInsights 
- `frontend/pages/SchoolAppAdmin.tsx` (601 lines): // Parents school app (a3): the school admin's screens on the staff Parents page. | exports: SchoolAppAdmin 
- `frontend/pages/SchoolInsights.tsx` (244 lines): // School-wide learning analytics for admins. Every number has its definition | exports: SchoolInsights 
- `frontend/pages/StudentAssignments.tsx` (497 lines): // Student assignments (Phase 3): work set by teachers with due dates. Enara | exports: StudentAssignments 
- `frontend/pages/StudentDashboard.tsx` (446 lines): // GET /api/me/dashboard | exports: StudentDashboard 
- `frontend/pages/StudentDeepAnalytics.tsx` (506 lines): /** Plain-language explanation of each backend risk flag, using the student's own numbers. */ | exports: StudentDeepAnalytics 

## Slice s49
### frontend/pages/StudentManagement.tsx  (1468)  [PARTIAL: kids switch read by grep]
- Kids switch: `uiMode` checkbox "Enara Kids: Show this student the kids interface: bigger buttons, simpler words, stars instead of scores", on both the add form (line ~1035) and the edit form (line ~1428). "Kids" badge in the student list (line ~577, 670).
- Teaching relevance: YES. Staff set the kids interface here; this sets `uiMode` on the student.
- Surprises: the kids choice is a plain checkbox; no age check here.

- `frontend/pages/StudentProfile.tsx` (1028 lines): no header | exports: StudentProfile 
- `frontend/pages/StudyPlan.tsx` (72 lines): // Study plan (Phase 3): what to do next and why, built from the student's | exports: StudyPlan 
- `frontend/pages/TestResults.tsx` (778 lines): // GET /api/me/results item | exports: TestResults 
- `frontend/pages/schoolApp/xlsx.ts` (158 lines): // A small .xlsx reader and writer for the school app imports, with no library: an .xlsx file is a zip of XML parts. | exports: readXlsx toCsv writeXlsx 
- `frontend/pages/teaching/AssessmentBuilder.tsx` (421 lines): // Assessment builder (Phase 3): drafts, questions with points and rubrics, | exports: AssessmentBuilder 
- `frontend/pages/teaching/ClassAssignments.tsx` (277 lines): // Class assignments (Phase 3): give a published assessment version to a | exports: ClassAssignments 
- `frontend/pages/teaching/GradeHistory.tsx` (144 lines): // Grade history (grade ledger, GRADE_LEDGER_ENABLED): every attempt of one | exports: REASON_LABEL GradeHistory 
- `frontend/pages/teaching/GradingReview.tsx` (395 lines): // Grading oversight (autograde-v1). Enara grades, checks and releases results | exports: mishkatVersion SubmissionReview GradingReview 
- `frontend/pages/teaching/LessonPlanner.tsx` (180 lines): // Lesson planner (Phase 3): AI drafts a plan from the lesson, objectives and | exports: LessonPlanner 
- `frontend/pages/teaching/QuestionBank.tsx` (128 lines): // Assessment engine P4 (docs/tutor/ASSESSMENT_ENGINE_PLAN.md §6.4): the question bank. Generate items (checked by code and by a judge | exports: QuestionBank 
- `frontend/pages/teaching/SpeakingExamSettings.tsx` (162 lines): // P4 teacher controls for English speaking exams. Everything here is checked | exports: DEFAULT_SPEAKING SpeakingForm speakingPayload SpeakingSettingsFields SpeakingPreview SpeakingAttemptsPanel 
- `frontend/pages/teaching/TeachingDashboard.tsx` (295 lines): // Teaching dashboard (Phase 3): the teacher's classes, review backlog, | exports: TeachingDashboard 
- `frontend/pages/teaching/cefrRubric.ts` (113 lines): // English CEFR rubric presets for open responses and speaking exams. | exports: CefrSkill CEFR_BANDS cefrCriteria 
### frontend/pages/workspace/AIChat.tsx  (184)  [head only]
- Purpose: "AI Chat (P3)" for staff: answers only from approved documents, via `askEducatorChat`, conversation list, documents list, usage chip. Not the student tutor.

- `frontend/pages/workspace/Documents.tsx` (183 lines): // Documents (P2): teaching materials with honest scan and extraction states. | exports: Documents 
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

- `frontend/pages/workspace/Outcomes.tsx` (137 lines): // P4 outcomes: what was observed for the students in your scope. "Gap | exports: Outcomes 
- `frontend/pages/workspace/People.tsx` (136 lines): // People (Workspace Admin, P22): the school's accounts and invitations. | exports: People 
- `frontend/pages/workspace/SavingsCenter.tsx` (135 lines): // P5 AI Savings Center (Workspace Admin): compares what the school pays for | exports: SavingsCenter 
- `frontend/pages/workspace/Usage.tsx` (122 lines): // P5 Usage (Workspace Admin): your school's AI usage from the usage ledger, | exports: Usage 

## Slice s50
- `frontend/parents/CodeStart.tsx` (143 lines): // Parents P1 (PARENT_CODE_SIGNUP_ENABLED), owner decision a): the code-first | exports: CODE_START_TEXT SecretCodeWarning CodeStart 
- `frontend/parents/EmailSignIn.tsx` (107 lines): // Parents P2 (PARENT_EMAIL_SIGNIN_ENABLED): passwordless sign-in on the Parents | exports: EMAIL_SIGNIN_TEXT emailCodeError EmailSignIn 
- `frontend/parents/ParentsApp.tsx` (267 lines): // ENARA Parents Portal: a parent mode inside the ENARA app, under /parents. | exports: Theme 
- `frontend/parents/api.ts` (144 lines): // Parents Portal API client (backend/src/parents/routes.ts). Every call reads | exports: Tier LinkRole LearnerChip LearnerHeader StatusDay WeeklyStatus 
- `frontend/parents/codeFormat.ts` (17 lines): // Parent link code input mask: ENR-XXXX-XXXX (8 characters after the prefix). | exports: CODE_CHARS CODE_PLACEHOLDER formatCodeInput 
- `frontend/parents/i18n.ts` (357 lines): // Parents Portal copy, English and Arabic (Modern Standard Arabic, fusha). Learner-specific text from | exports: Lang Bi bi num T Strings 
- `frontend/parents/parents.css` (788 lines): /* ENARA Parents Portal — mobile-first, Spark palette, logical properties only
- `frontend/parents/screens/Account.tsx` (171 lines): no header | exports: Account 
- `frontend/parents/screens/Actions.tsx` (109 lines): /** How many things wait on the parent: consents to answer and overdue instalments (the Actions badge). */ | exports: actionsCount Actions 
- `frontend/parents/screens/Activity.tsx` (136 lines): // All subjects: a chosen subject shows only its sessions. | exports: Activity 
- `frontend/parents/screens/AddEmail.tsx` (101 lines): // Parents P2 (PARENT_EMAIL_SIGNIN_ENABLED), owner decision b): "Add your email | exports: AddEmail 
- `frontend/parents/screens/BusLive.tsx` (110 lines): /** Polls the child's live bus every 15 s while the page is visible. Null until the first answer; trips empty outside a trip. */ | exports: useBusLive BusLiveCard PickupPoint 
- `frontend/parents/screens/ChatChart.tsx` (166 lines): // Charts under the assistant's answers about results (owner "go" 25 Nov 2026). Drawn here from the data the server built from released | exports: ChatChart 
- `frontend/parents/screens/Controls.tsx` (84 lines): // Controls (v2 in the spec; built because it is cheap). Settings are saved but | exports: Controls 
- `frontend/parents/screens/Home.tsx` (135 lines): // All subjects: a chosen subject shows its own page; "All subjects" shows the week, the subject cards and the real cards below. | exports: Home 
- `frontend/parents/screens/LinkChild.tsx` (77 lines): // Enter a school-issued parent link code -> minimal preview -> confirm. | exports: LinkChild 
- `frontend/parents/screens/MemoryCard.tsx` (57 lines): // Learner memory for parents: the child's "errors to work on" (plain words) and up to 5 interests the tutor may use in examples. | exports: MemoryCard 
- `frontend/parents/screens/Messages.tsx` (53 lines): // Redesign step 1: the Messages tab. The ENARA assistant is a normal chat row (first), then what the school sends: | exports: Messages 
- `frontend/parents/screens/Progress.tsx` (155 lines): // All subjects: English (and "All subjects") keep the CEFR view; another subject shows its own outcomes and results. | exports: Progress 
- `frontend/parents/screens/School.tsx` (442 lines): // Parents school app (a): one child's school information, read from the school's own sheets (or, later, its system). | exports: SchoolView School 
- `frontend/parents/screens/SchoolChat.tsx` (99 lines): // Parents school app, step (e): the assistant. Answers come only from what the school shares for THIS child (the server builds them | exports: SchoolChat 
- `frontend/parents/screens/SchoolIndex.tsx` (19 lines): // Design A: the School tab. Today's classes first, then one row per section the school has on; each row opens that section. | exports: SchoolIndex 
- `frontend/parents/screens/ShareSheet.tsx` (71 lines): // "Share this week": the weekly summary as one shareable card, on demand. | exports: ShareSheet 
- `frontend/parents/screens/Subjects.tsx` (253 lines): // All subjects (docs/parents/ALL_SUBJECTS_PLAN.md): the subject chips, the "All subjects" overview, one subject's page and the | exports: ALL SubjectChips HelpCard MiniRing subjectColor SubjectRows 
- `frontend/parents/screens/Today.tsx` (311 lines): // Redesign step 2: the parts of the Today tab. Motion is CSS only (rings fill, the bus status dot pulses, the hero's sparks drift). No movi | exports: LESSONS_TARGET DAYS_TARGET Hero NeedsYou BusCard TodayClasses 
- `frontend/parents/shared.tsx` (52 lines): /** The status line shown above every tab: icon + title + one-line reason (never colour alone). */ | exports: StatusLine Updated ClassFilter 
- `frontend/parents/ui.tsx` (149 lines): // Shared bits of the Parents Portal: language context, icons, badges. | exports: PCtx ParentsCtx useP makeCtx Icon AssistantStar 
- `frontend/parents/useLive.ts` (37 lines): // Real-time data: fetch on mount, when the key changes, when the parent pulls | exports: useLive 
- `frontend/postcss.config.js` (24 lines): // lms-speed-3: Tailwind at build time (tailwind.config.js), run on tailwind.css only, so the other
### frontend/public/kids/pics/index.json  (324)
- Data: `_source` says ENARA's own drawn picture set (21 Nov 2026), Cambridge Pre A1 Starters words. `words` maps a word to its SVG slug (about 320 entries, inferred from 324 lines). Images at `/kids/pics/{slug}.svg`.
- Connects to: e2e `17-kids-audio-visual.spec.ts`; the kids picture choices (the kids app, not in slice).
- Teaching relevance: YES (kids vocabulary pictures).

- `frontend/railway.staging.toml` (12 lines): # Railway config for the staging frontend (project enara-staging-alpha,
- `frontend/saudi/AnalysisPage.tsx` (189 lines): // Test analysis and group plans (Saudi pack PR 2): mastery per objective, missed skills, the five levels, and a plan per group | exports: AnalysisList AnalysisReport 
- `frontend/saudi/BehaviourPage.tsx` (93 lines): // Behaviour notes (Saudi pack PR 6): a teacher notes a learner of their classes from a fixed list (positive / needs follow-up); an | exports: BehaviourPage 

## Slice s51
- `frontend/saudi/CurriculumPage.tsx` (136 lines): // The school's textbook structure (Saudi pack PR 11): grade -> semester -> subject -> unit -> lesson -> pages, entered by the school | exports: CurriculumPage 
- `frontend/saudi/ImportPage.tsx` (167 lines): // Noor / Madrasati import: choose the file -> check each column -> dry run (matched / not matched / why) -> import -> export back. | exports: ImportPage 
- `frontend/saudi/LessonsPage.tsx` (131 lines): // Lesson plans on the school's template (تحضير الدروس). The fields are the commonly used ones, renamed / added / hidden by the s | exports: LessonList LessonEditor 
- `frontend/saudi/NafsPage.tsx` (338 lines): // NAFS-style practice (Saudi pack PR 12; outcome level since PR 13): the official 2026 outcomes and indicators (ETEC), items that target on | exports: NafsPage 
- `frontend/saudi/ParentReport.tsx` (134 lines): // A learner's report for their parents (Saudi pack PR 5). The teacher's screen (/sa/parents/<learner>) and the parent's link | exports: ReportView ParentStudentList ParentReportStaff PublicParentReport 
- `frontend/saudi/PortfolioPage.tsx` (103 lines): // The teacher performance file (ملف الإنجاز): the school's elements and weights (secondary source, editable in the settings), the | exports: PortfolioPage 
- `frontend/saudi/SaudiApp.tsx` (114 lines): // Saudi pack (docs/saudi/SAUDI_PACK.md): the school's Saudi tools at /sa, in Arabic, right to left. Staff of a school with the pack | exports: SaRoute parseSaPath onSaudiPath SaudiApp 
- `frontend/saudi/SettingsPage.tsx` (282 lines): // The school's Saudi settings: semesters, mark distribution, subjects, early grades, mastery and classification levels, logo. | exports: SettingsPage 
- `frontend/saudi/SpecPage.tsx` (165 lines): // Table of specifications (جدول المواصفات): topics (the subject's objectives) down the side, Bloom levels across the top, weig | exports: SpecList SpecEditor 
- `frontend/saudi/TimePage.tsx` (64 lines): // Time saved (Saudi pack PR 8): the manual-time estimates (the school's, labelled as estimates) against the time spent in ENARA on | exports: TimePage 
- `frontend/saudi/api.ts` (188 lines): // Saudi pack API (/api/sa; backend/src/saudi). Every call 404s while the pack is off for the school. | exports: SaFeature PlanKind SaStatus SaComponent SaDistribution SaLevel 
- `frontend/saudi/saudi.css` (121 lines): /* Saudi pack (/sa): Arabic, right to left, printable. Plain CSS so print pages do not depend on the app's utility classes. */
- `frontend/saudi/timer.ts` (19 lines): // Time saved (Saudi pack PR 8): a task's time in ENARA runs from opening its screen to finishing it (save / approve / share / build / | exports: TimeTask setTimeTracking useTaskTimer 
### frontend/server.ts  (580)  [PARTIAL: avatar and Gemini routes and staging switch read by grep]
- `/api/railway` is proxied unchanged to `${BACKEND_URL}/api` (line 66). `/uploads` also proxied.
- Staging (`ENARA_STAGING=true`): `/api/avatar` and `/api/gemini` return 404 ("Not available in staging") (line 72-76).
- Not staging: an in-process legacy avatar service with in-memory state (`avatarConfig`, provider default `enara-webrtc`, `AVATAR_API_KEY`, `AVATAR_API_ENDPOINT` default `/api/avatar`, `AVATAR_MODEL_ID`, `AVATAR_VOICE_ID` default `en-US-JennyNeural`, default avatar `Athena_Expressive_Interactive_v3`). Routes: GET `/api/avatar/list`, POST `/api/avatar/admin/save`, POST `/api/avatar/admin/toggle`, GET and POST `/api/avatar/config`, POST `/api/avatar/session/new` (calls `${apiEndpoint}/v1/streaming.new`), POST `/session/start` (`streaming.start`), POST `/speak` (`streaming.task`), POST `/session/stop`, GET `/analytics`. A provider `elevenlabs-did` also appears in the list.
- POST `/api/gemini/generate` calls Google Gemini directly with `GEMINI_API_KEY`, model `gemini-3.6-flash`, bypassing the AI gateway.
- Teaching relevance: none directly; this is the direct-provider path the staging rules forbid.
- Surprises: in production this server still calls providers directly, bypassing the AI Gateway and budgets (the file's own staging comment says so). Avatar config is in memory only (lost on restart).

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

- `frontend/services/avatarVoiceInline.test.ts` (70 lines): // No network or browser APIs here: only the playback queue is under test.
- `frontend/services/chartPayload.ts` (103 lines): // Typed, versioned chart payload for educator analytics (chart-v1). The | exports: CHART_VERSION CHART_TYPES CHART_UNITS ChartType ChartUnit ChartSeries 
### frontend/services/expressiveCues.ts  (17)
- Purpose: the expressive cue set for the video tutor (liveExpressive). The server picks one cue per tutor turn and sends it as its own line `{"cue":"happy"}`, never inside the reply text.
- Exports: `EXPRESSIVE_CUES = ['happy','warm','supportive','curious','concerned']` (only these five pass), `ExpressiveCue`, `isExpressiveCue`, `cueTag(cue)` returns `"[cue] "` for the Anam talk stream, `cueAtSeconds(charsBefore)` = chars divided by 14, rounded to 0.1 s.
- Rules from the header: a cue is never spoken by ENARA's voice, never captioned, never kept in the transcript. Inline in the talk stream when Anam speaks; as a `director_note_cue` data message when ENARA's voice is passed through.
- Teaching relevance: YES, for the live tutor's expression (emotion picked from the lesson's verdict, server-side).
- Surprises: "angry, sad, distressed, laughter, unknown" are dropped by design.

### frontend/services/geminiService.ts  (145)
- Purpose: legacy tutor entry point `getTutorResponse(history, prompt, lessonContext?)`, plus placeholder helpers.
- Tutor path: (1) `createTutorSessionWithRailway({prompt, history, lessonContext, subjectId:'general-tutor'})`; first non-empty of `response|text|message|answer|reply`, through `stripThinkingContent` (from `components/MessageContent`, not in slice). (2) Fallback POST `/api/me/tutor/sessions` body `{prompt, history, lessonContext}` (direct, not via the railway proxy). If both fail it throws "The AI tutor is unavailable right now. Please try again." No canned answer.
- Other exports: `getEmbedding` is a hash-based pseudo-random 768-dim vector (not a real embedding). `generateSpeech` and `generateImage` return null. `generateAssessment`, `getAssessmentRecommendations`, `generateRubric`, `generateLessonPlan` throw (text says the real feature lives elsewhere). `generateStudyPlan` and `generateInterventionPlan` return fixed template plans, with only the subject names taken from input.
- Connects to: `services/railwayApi.ts`; imports `stripThinkingContent` from `components/MessageContent` (not in slice).
- Teaching relevance: the tutor's text reply path (legacy; the newer client is `apiService.ts`). No teaching logic beyond sending `history` and `lessonContext`.
- Surprises: `getEmbedding` is fake, so any caller relying on it gets noise. The `subjectId` is fixed to `general-tutor`, so no course or lesson is named in the request except through `lessonContext`.

- `frontend/services/inflight.test.ts` (40 lines): no header
- `frontend/services/inflight.ts` (14 lines): // Speed (lms-speed-2): identical read requests that are already in flight share one network call. | exports: createInflight 
### frontend/services/lmsNewTab.ts  (50)
- Purpose: "Open in new tab" that works in Safari for the mic inside an LMS frame. `openLmsNewTab(target, {bearer, feature})` opens `about:blank` synchronously in the click, then after `lmsNewTabUrl` answers it points the tab at ENARA (`w.location.replace`). Returns `opened`, `blocked` (with the url, for a plain link) or `failed`.
- Telemetry: `reportNewTabOpened` calls `apiService.reportMicTelemetry` with `event: 'new_tab_opened'`.
- Connects to: `apiService` (`lmsNewTabUrl`, `reportMicTelemetry`); `micCheck.ts`.
- Teaching relevance: none directly (access to the mic and the tutor from an LMS page).
- Surprises: sets `w.opener = null` by hand, because `noopener` is not used.

### frontend/services/micCheck.ts  (236)
- Purpose: microphone check before a speaking exam, the tutor's voice input or the live avatar starts. Pure helpers, no side effects at load.
- Exports: `isInFrame`, `browserFamily(ua)`, `isSafari`, `showSafariFrameHint`, `classifyMicError(error, inFrame)` (NotAllowed or Security error gives `denied`, or `blocked_in_frame` inside a frame; NotFound or Overconstrained gives `no_microphone`; NotReadable or Abort gives `busy`; TypeError gives `unsupported`), `classifySpeechRecognitionError` (Web Speech API strings: `not-allowed`, `service-not-allowed`, `audio-capture`), `micPolicy(doc)` (Permissions Policy, no prompt), `likelyMicStatus`, `quickMicCheck()` (on load, no prompt), `probeMic({video?})` (getUserMedia, then stops every track), `micTelemetryEvent(status)`, `micMessage(status, lang)` (EN and AR texts; `newTab: true` only for `blocked_in_frame`).
- Telemetry events: `mic_ok`, `mic_blocked_in_frame`, `mic_denied`, `mic_none`, `mic_busy`, `new_tab_opened`.
- Connects to: `lmsNewTab.ts`; `apiService.reportMicTelemetry` (POST `/api/lms/telemetry/mic`, line ~1585).
- Teaching relevance: indirect. Blocks the speaking exam and the tutor voice when the mic is not available; the message tells the learner what to do.
- Surprises: the Web Speech API (`classifySpeechRecognitionError`) is still named as the tutor's voice input, so a browser speech path exists alongside ElevenLabs (inferred). Safari cannot be checked in advance (inline comment).

### frontend/services/railwayApi.ts  (86)
- Purpose: "legacy helpers" calling the backend through the `/api/railway` proxy. Exports `getRailwayEndpoint(path)` and `createTutorSessionWithRailway(payload)`.
- Base: `VITE_API_URL || '/api/railway'` with a leading `/api` stripped from the path.
- Sends: POST `{base}/me/tutor/sessions` with the payload plus `prompt` (default "Socratic tutoring query"), bearer token from `apiService.getToken()`. If the response has an `id`, it then POSTs `{base}/me/tutor/sessions/{id}/messages` body `{text: prompt}`. It returns the session with `response` and `text` set to the assistant text.
- Failures: all errors are caught and return null (the caller falls back). No error is shown to the user from here.
- Connects to: `services/geminiService.ts`; `services/apiService.ts` (`getToken`).
- Teaching relevance: this is the request shape the tutor receives (`prompt`, `history`, `lessonContext`, `subjectId`).
- Surprises: (inferred) the same `prompt` goes in the session-create body and again as the first message, so the tutor may record the learner's question twice. `history` and `lessonContext` go only with the create call, not with the message call.

- `frontend/services/relay.test.ts` (27 lines): // The relay check: reachable -> its URL; unreachable or slow -> null (direct);
### frontend/services/relay.ts  (55)
- Purpose: live calls reach the video and speech services through Enara's relay (`https://rt.enara.app`, or `VITE_RELAY_URL`). Falls back to direct connection when the relay does not answer.
- Behaviour: `relayBase()` calls GET `{base}/health` with a 3 s timeout, caches the answer for 60 s. `markRelayDown()` marks it failed after a connection error. `relayWsBase` turns http into ws.
- Overrides: `?relay=off`, `?relay=<url>`, or `localStorage 'enara.relay'` set to `off` or a URL. Works for any visitor, not only tests.
- Connects to: `avatarVoice.ts`; `relay.test.ts`; `relay/worker.js` (the Cloudflare worker, in slice, skimmed only).
- Teaching relevance: none directly (transport).
- Surprises: any visitor can point the relay at another URL through localStorage (inferred risk: audio and tokens would go there). The override is not limited to test builds.

- `frontend/services/retryPolicy.test.ts` (38 lines): // P20: read-only requests retry a 503 + Retry-After with jitter; nothing else is re-sent.
### frontend/services/retryPolicy.ts  (30)
- Purpose: retry rules. `retryDelayMs(method, status, retryAfter, attempt)`: only GET, only 503 with a numeric `Retry-After`, at most `MAX_RETRIES = 2`, wait is `Retry-After` plus jitter up to 2 s, capped at 10 s. POST, PUT, PATCH and DELETE are never re-sent.
- Live transcription reconnect: `transcriptionReconnectDelayMs(quickCloses, fatal)` gives 500 ms doubling, capped at 8 s, and stops after `MAX_QUICK_CLOSES = 3` quick closes (under 10 s, `QUICK_CLOSE_MS`) or on a fatal error.
- Connects to: `apiService` (read requests), `avatarVoice.ts`; `retryPolicy.test.ts`.
- Teaching relevance: none directly (reliability of the live call).
- Surprises: none. The stated reason is that each reconnect buys a paid token.

### frontend/services/roleRouting.ts  (154)  [PARTIAL]
- `KIDS_TAB_FOR_PAGE`: `dashboard`→home, `courses`→learning, `progress`→progress, `assignments-student`→assignments, `study-plan`→plan, `results`→results. `kidsTabForLmsPage(page)` falls back to `home`.
- `ACADEMIC_MANAGER_PAGES` includes `{page:'age-bands', label:'Learner age bands (view)'}`.
- Teaching relevance: where a kids student lands from an LMS launch.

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

- `frontend/services/sse.test.ts` (21 lines): no header
- `frontend/services/sse.ts` (20 lines): // Parses a server-sent-events stream into `data:` JSON events, across chunk | exports: createSseParser 
- `frontend/services/toastService.ts` (40 lines): /** | exports: ToastMessage toast 
- `frontend/services/tutorDiagnostic.ts` (290 lines): // In-memory diagnostic log store | exports: DiagnosticLogCycle getDiagnosticLogs subscribeDiagnosticLogs addDiagnosticLog clearDiagnosticLogs runTutorDiagnosticCycle 
- `frontend/services/tutorMarkdown.test.ts` (110 lines): // Run with: node --import tsx --test services/tutorMarkdown.test.ts
### frontend/services/tutorMarkdown.ts  (269)
- Purpose: tutor replies as learners see them (`TutorText`). Pure text steps on the model's Markdown before react-markdown renders it (raw HTML shown as text).
- Exports: `completeStreamingMarkdown` (closes open `**`, `*`, `_`, backtick and code fence while streaming; hides a lone marker on the last line), `prettifyMaths` (x^2 to x², `\frac{3}{4}` to ¾, `3*4` to `3 × 4`, `12 / 4` to `12 ÷ 4`, `3/4` to ¾, `sqrt(x)` to √x, LaTeX symbols such as `\pi`, `\leq`, `\theta` to characters; `$...$` only when it looks like maths), `toSuperscript`, `prettyFraction`, `linkCitations` (`[1]` or `[١]` to `[1](#cite-1)`), `simplifyForKids` (headings to bold lines, list markers and quotes removed, numbered lists kept as `1\.`), `firstStrongDir` (rtl or ltr), `prepareTutorMarkdown(text, {streaming, simple})` (runs the steps in that order).
- Code and URLs are masked before any change.
- Connects to: `tutorMarkdown.test.ts` (kids and maths cases); `TutorText` component (not in slice); the `simple` flag comes from the caller (not in slice).
- Teaching relevance: YES. The learner sees the reply after this step: maths as Unicode, citations as chips, and for children (`simple`) no headings or lists.
- Surprises: no LaTeX rendering; maths is text only. Kids mode is only the `simple` flag here; which replies get it is decided elsewhere.

- `frontend/services/utteranceRecorder.test.ts` (20 lines): // avatarSpeaking: the clip sent for pronunciation is a 16 kHz mono 16-bit WAV (the server accepts only that).

## Slice s52
### frontend/services/utteranceRecorder.ts  (71)
- Purpose: keeps the last 2 to 12 s of mic audio in a ring buffer (16 kHz mono Int16) so the sentence just finished can be sent as a WAV clip for pronunciation feedback. Nothing is kept beyond the buffer; `stop()` zeroes it.
- Exports: `RATE = 16000`, `toPcm16k`, `wav`, `base64`, `class UtteranceRecorder` (`start`, `lastClip(seconds)` returns null under 0.5 s, `stop`).
- Mic: `getUserMedia` with echoCancellation, noiseSuppression, mono. Uses `ScriptProcessorNode` (deprecated API).
- Sent by: `components/enara/LiveAvatarModal.tsx` line ~611 (not in slice): POST `/session/{id}/pronunciation` body `{audio: base64(clip), reference_text}` through `avatarFetch`.
- Teaching relevance: pronunciation feedback for English or Arabic speech during a live call.
- Surprises: the header says "adults only; the server says when", so the gate is server-side. No kids check in this file. `ScriptProcessorNode` may be removed by browsers.

- `frontend/services/videoCompression.ts` (73 lines): // Compresses lesson videos in the browser before they go to storage: H.264 at | exports: MAX_COMPRESS_INPUT_BYTES CompressedVideo compressVideo 
- `frontend/services/voiceText.test.ts` (47 lines): // Live calls (2 Nov): each sentence reached the tutor twice while the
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

### frontend/stagingGuard.ts  (51)
- Purpose: refuses to start the frontend server in staging unless isolated. `frontendStagingProblems(env)`: `BACKEND_URL` must be https (or http to `*.railway.internal`), must not be a known production host (`enara.app`, `www.enara.app`, two Vercel sandbox hosts, two Railway or Render production hosts) and not localhost. `GEMINI_API_KEY` and `AVATAR_API_KEY` must be unset. `NODE_ENV` must be `production`.
- Connects to: `server.ts` (line 14).
- Teaching relevance: none.
- Surprises: keep the host list in step with `backend/src/config/stagingGuard.ts` (a backend test checks this, not in slice).

- `frontend/tailwind.config.js` (15 lines): // Tailwind CSS, compiled at build time (lms-speed-3). Same version (3.4.17) and the same theme as the
- `frontend/tailwind.css` (5 lines): /* lms-speed-3: Tailwind at build time. Imported last in index.tsx so it comes after the other
- `frontend/tsconfig.json` (31 lines): // The Cloudflare Worker has its own runtime types: worker/tsconfig.json.
- `frontend/types.ts` (574 lines): // 'kids' shows this student the Enara Kids interface. | exports: UserRole LearningEngineProfile Student NextBestAction RiskPrediction AdaptiveProfile 
- `frontend/vite-env.d.ts` (1 lines): /// <reference types="vite/client" />
- `frontend/vite.config.ts` (20 lines): // ffmpeg.wasm starts its own worker; pre-bundling breaks the worker URL in dev.
- `package.json` (6 lines): no header
- `railway.staging-single.toml` (11 lines): # ENARA staging, single service ($0 plan). Service root directory: repository
- `relay/worker.js` (97 lines): // Enara realtime relay (Cloudflare Worker, rt.enara.app).
- `research/assessment-review/a1a2/CEFR_CHECK_TASK.md` (9 lines): # CEFR level check (DRAFT) — independent reviewer N
- `research/assessment-review/a1a2/CEFR_check_R1.json` (5 lines): no header
- `research/assessment-review/a1a2/CEFR_check_R2.json` (5 lines): no header
- `research/assessment-review/a1a2/CEFR_check_R3.json` (5 lines): no header
- `research/assessment-review/a1a2/CONSOLIDATED.json` (1936 lines): no header
- `research/assessment-review/a1a2/CONSOLIDATED2.json` (1021 lines): no header
- `research/assessment-review/a1a2/CONSOLIDATED3.json` (700 lines): no header
- `research/assessment-review/a1a2/CONSOLIDATED4.json` (492 lines): no header
- `research/assessment-review/a1a2/CONSOLIDATED5.json` (336 lines): no header
- `research/assessment-review/a1a2/CONSOLIDATED_FINAL.json` (1008 lines): no header
- `research/assessment-review/a1a2/DECISIONS_TASK.md` (9 lines): # A1–A2 user decisions — implementation task (DRAFT)
- `research/assessment-review/a1a2/FINAL_REVIEW_TASK.md` (7 lines): # Re-review task, A1–A2 round 2 (DRAFT)
- `research/assessment-review/a1a2/FIX2_TARGETS.json` (946 lines): no header
- `research/assessment-review/a1a2/OUTCOME_STATUS.json` (217 lines): no header
- `research/assessment-review/a1a2/REREVIEW2_TASK.md` (5 lines): # Re-review task, A1–A2 round 2 (DRAFT)
- `research/assessment-review/a1a2/REREVIEW3_TASK.md` (5 lines): # Re-review task, A1–A2 round 2 (DRAFT)
- `research/assessment-review/a1a2/REREVIEW4_TASK.md` (5 lines): # Re-review task, A1–A2 round 2 (DRAFT)
- `research/assessment-review/a1a2/REREVIEW_TASK.md` (5 lines): # Re-review task, A1–A2 round 2 (DRAFT)
- `research/assessment-review/a1a2/REVIEWER_TASK.md` (13 lines): # Independent reviewer task, A1–A2 (DRAFT)
- `research/assessment-review/a1a2/REVISED_TARGETS.json` (251 lines): no header
- `research/assessment-review/a1a2/REVISED_TARGETS2.json` (167 lines): no header
- `research/assessment-review/a1a2/REVISED_TARGETS3.json` (49 lines): no header
- `research/assessment-review/a1a2/REVISED_TARGETS4.json` (48 lines): no header
- `research/assessment-review/a1a2/REVISED_TARGETS5.json` (56 lines): no header
- `research/assessment-review/a1a2/REVISED_TARGETS6.json` (194 lines): no header
- `research/assessment-review/a1a2/VERIFY_TASK.md` (5 lines): # Verification check, A1–A2 fixes (DRAFT) — independent reviewer N
- `research/assessment-review/a1a2/consolidate.py` (216 lines): #!/usr/bin/env python3
- `research/assessment-review/a1a2/consolidate2.py` (110 lines): #!/usr/bin/env python3
- `research/assessment-review/a1a2/consolidate3.py` (94 lines): #!/usr/bin/env python3
- `research/assessment-review/a1a2/consolidate4.py` (85 lines): #!/usr/bin/env python3
- `research/assessment-review/a1a2/consolidate5.py` (80 lines): #!/usr/bin/env python3
- `research/assessment-review/a1a2/consolidate_final.py` (105 lines): #!/usr/bin/env python3
- `research/assessment-review/a1a2/final_R1.json` (125 lines): no header
- `research/assessment-review/a1a2/final_R2.json` (227 lines): no header
- `research/assessment-review/a1a2/final_R3.json` (18 lines): no header
- `research/assessment-review/a1a2/rereview2_R1.json` (77 lines): no header
- `research/assessment-review/a1a2/rereview2_R2.json` (89 lines): no header
- `research/assessment-review/a1a2/rereview2_R3.json` (14 lines): no header
- `research/assessment-review/a1a2/rereview3_R1.json` (8 lines): no header
- `research/assessment-review/a1a2/rereview3_R2.json` (8 lines): no header
- `research/assessment-review/a1a2/rereview3_R3.json` (14 lines): no header
- `research/assessment-review/a1a2/rereview4_R1.json` (8 lines): no header
- `research/assessment-review/a1a2/rereview4_R2.json` (17 lines): no header
- `research/assessment-review/a1a2/rereview4_R3.json` (8 lines): no header
