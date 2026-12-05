## Slice summary

1. Slices: 12 path lists (s00, s01, s06, s31, s32, s33, s34, s35, s36, s53, s54, s55), 341 repo paths in total, all present in the checkout at `scratchpad/lms`. About 4.8 MB in total. Method: LIGHT MODE. Nothing read in full. JSON files were probed by parsed shape (top keys, list counts, first record cut to 160 chars). Code, markdown and workflow files were probed by their first 3 to 10 lines. For the high-care paths (data/assessments, data/kids, data/outcomes, deploy/lms-test) I read the first 40 lines of each non-JSON file.
2. Files skimmed or probed: 341 of 341. Files read fully: 0. The only full-file reads were of the probe output itself.
3. Tutor switches on lms-test (deploy/lms-test.flags.json, 46 features). `ENARA_ENGINE_V2` is a comma list of about 70 switch names. It includes `esl5, planner2, workOn, sessionMemory, learnerProfile, whatWorks, moodleQuiz, workOnTrusted, oneTaskMethod, spacedReview, ruleOnWrong, switchMove, spellingPattern, l1Lexical, childShort, reviewFirst, childRule, adaptiveSpacing, mixedReview, realChat, kidsAudioVisual, avatarSpeaking, kidsSpeaking, ragRewrite, ragReuse, groundedRefusal, topicMemory, methodFromEvidence, repairOnce, injectionCheck, assessTypesV1/Grading/Subjects/Media/Gen, dsGradeFirst, dsAnswerCheck, dsExamples, dsReplyChecks, dsTuning, dsFast, mishkatSplit, mishkat7b, anamNoRecording, liveMute, liveCaptions, liveTimeUsed, liveExpressive`. The full list is in the deploy manifest file.
4. Model switch: `TUTOR_LLM_PROVIDER=deepseek`, `TUTOR_LLM_MODEL=deepseek-ai/DeepSeek-V4.1-Flash-1017`, `TUTOR_LLM_ENDPOINT` = a Modal direct URL (`https://enaraai--ep-deepseek-v4-1-flash-1017-server.us-west.modal.direct/v1`). The manifest says it is on "until the new Anthropic key" and that switching back means `TUTOR_LLM_PROVIDER=anthropic`. `TUTOR_LLM_API_KEY` is Sensitive and set by hand; its value is not in the repo. `lib.mjs` also allows `TUTOR_LLM_PRICE_IN/OUT`, `TUTOR_LLM_GRADE_REASONING` (none|low|high) and `TUTOR_LLM_WARM_MIN` (1 to 30). Only the anthropic and deepseek providers are accepted by the guard. Secret values are not printed here.
5. Knowledge tracing switches: `KT_ENGINE=shadow` (writes `kt_ledger` and `kt_mastery_state`; nothing reads them except reports). `KT_ENGINE_ON_SCHOOLS=LT-SCHOOL-A` (the session plan reads BKT state there). `KT_METHODS=retrievalFirst,fadeByMastery` (LT-SCHOOL-A only). Spacing, interleaving and load caps stay off.
6. Other live switches: `AI_UNPAUSED_SCHOOLS=SA-RIYADH-DEMO:5` (daily cap $5 for that school), `MONGO_MAX_POOL_SIZE=25`, many `LMS_SA_*_SCHOOLS=SA-RIYADH-DEMO` Saudi pack switches, and many `PARENT_*`, `SCHOOL_APP_*` and `LMS_*` switches. The notManaged list (names only, values not printed) includes `RESEND_API_KEY` and `LMS_KEK`.
7. Contradiction to check: the tutor-engine feature text says "kids pack stays off", yet `ENARA_ENGINE_V2` includes `kidsAudioVisual`, `kidsSpeaking` and `childShort`/`childRule`. Those may be grader or tutor paths for kids, not the kids pack (inferred). Verify before wiring kids content.
8. Kids pack (data/kids/prea1): a Pre A1 Starters listen-and-do course. `WORDS.json` has 495 words. `NAMES.json` has 20 names. `NUMBERS.json` has 20 numbers. `OUTCOMES.json` has 10 PREA1-xx can-do statements. `LESSONS.json` has 29 lessons (`lad-NN-topic`), each with `outcomeIds`, `words`, `story`, `chant`, `commands` and `cards`. `A1_LINK.json` links 9 to 12 A1 objectives to extra lessons (`a1link.json`, 9 lessons). Rules are in `WRITER_BRIEF.md`: ages 6 to 8, no pork, alcohol, romance, magic or "wrong", Starters words only, one action per command. Review rounds r1 and r2 exist, with verdict "fix" on most lessons. Reviewers also flagged a child alone at a screen with no friend or book. The kids pack is off per the manifest note.
9. Assessment outcome bank (data/assessments/outcomes, 33 files, A1 and A2): every file has `status: "DRAFT"`, `outcomeId`, `reference`, `matching` and `forms` A/B/C of 9 items each. That is 891 items in total. Errors are targeted by item (for example EC = error correction). Research files say "passed_review_draft" but every file reads DRAFT. This is a contradiction to resolve before use.
10. Placement bank (data/assessments/placement/placement.json): DRAFT, A1 and A2 only, 42 items, skills grammar, vocabulary, reading and writing, `startLevel` A2. Adding B1 to C1 means appending to `levels` and `items`.
11. Curricula (data/curricula/eg-national, 21 files for G4, G5, G6 and G12): `objectives` is an empty list in all of them. The note says objectives come only from the official document and never from model memory. Nothing is loaded yet.
12. data/outcomes/outcomes.json holds 95 DRAFT A1 to A2 outcome records (`schema.json` JSON Schema, 2020-12). Its fields include `verb`, `condition`, `criterion`, `lessonIds` and `parentIds`.
13. Research, A1 and A2 grader validation (research/assessment-validation/a1a2, rounds 1 to 7): REPORT.md (head read) says the deterministic exact agreement is 58% (assignment grader) or 88% (tutor key), both under the 95% target. The stand-in agent reached 94%. Its QWK figures are 0.98 to 1.0. The answers are synthetic. The "independent" reference scorers are the same single agent, so this is not real validation. Rounds 3 to 7 change the graderV2 path only (`ENARA_ENGINE_V2=graderV2`).
14. Assessment bench (data/assessment-bench): 10 domain and language sets (math, science, humanities, language, listening; ar and en), each with 30 items and 90 answers (answers files 40 to 78 KB each). Gold scores are on 0 to 2 points. `baseline.json` records within-1 agreement per set on lms-test-live.
15. Not read or only partly read: `artifacts/human_review/r42/*_blind_package.md` (about 3,270 lines each, head only; they contain answer keys), `lmsTemplatesBundle.ts` (278 KB, generated, head only), `backend/test/*` (head only, names and imports), `research/*/GRADER_STANDIN.json` and `standin_judgments.json` (head only), and the prea1 review JSONs (head only). The `REPORT.md` and `review_*` files were skimmed, not read in full.

---

## s00 (17 .github and root files, 30 total lines in slice header)

- `.github/scripts/check-bundle-secrets.sh`: CI check that fails if the built frontend bundle contains provider credentials or direct provider calls. Teaching: none.
- `.github/workflows/assessment-bench.yml`: PR gate running the assessment bench. Uses `TUTOR_LLM_API_KEY` secret only when present. Teaching: grades bench answers with the real engine.
- `.github/workflows/kt-engine.yml`: knowledge tracing tests (`backend/test/kt`) on a throwaway Mongo. Teaching: KT plan tests, no secrets.
- `.github/workflows/kt-lmstest-ops.yml`: KT backfill and report on lms-test through its maintenance route. Teaching: fills `kt_ledger`.
- `.github/workflows/kt-sim.yml`: KT simulation (fake, then real), 1+1 learners, throwaway DB.
- `.github/workflows/lms-deploy.yml` (308 lines): continuous delivery to lms-test, called after the E2E suite passes. Applies `deploy/lms-test.flags.json` through the CLI. Teaching: none.
- `.github/workflows/lms-e2e.yml` (250 lines): LTI 1.3 end-to-end suite with Moodle, Postgres, Mongo and Playwright in the runner.
- `.github/workflows/lms-roleplay-sim.yml`: liveRolePlay PR 4 simulation (8 learners, 4 subjects), switch off vs on, through `/api/maintenance/llm-compare` on the lms-test DeepSeek model. Teaching: yes, live tutor roleplay.
- `.github/workflows/lms-test-daily.yml`: daily `GET /api/cron/daily` on lms-test (email digests, roster sync, reminders). Teaching: none.
- `.github/workflows/lms-test-expressive-shots.yml`: expressive avatar screenshots on lms-test, modes "dry" and "calls" from `plan.json`. Teaching: avatar expression.
- `.github/workflows/sa-ai-check.yml`: Saudi pack PR 9 real AI check on the demo school (SA-RIYADH-DEMO) after AI was switched on.
- `.github/workflows/sa-demo-test.yml`: one-off demo: creates 7A's writing test (Arabic short answer, English essay), graded by Mishkat7B, idempotent.
- `.github/workflows/sa-mishkat-check.yml`: Saudi PR 16. Eight Arabic (فصحى) answers graded through v3b, Mishkat and the merge. Teaching: Arabic grading.
- `.github/workflows/sa-mishkat-sim.yml`: Saudi PR 17. Mishkat simulation on a synthetic dataset (`mishkat-sim/dataset.json`).
- `.github/workflows/sa-nafs-check.yml`: Saudi PR 15. A few real NAFS generator and judge calls on lms-test. Teaching: NAFS-style practice items.
- `.github/workflows/sa-release-exposure.yml`: one-off that returns "unknown cost" exposure on four lms-test counters (owner approved).
- `.github/workflows/tutor-subject-eval.yml`: subject test set with fake maths and science questions, keyword baseline, informational only.
- `CLAUDE.md`: rules for every Claude Code session. Not read in full (head 10 lines).
- `Dockerfile.staging-single`: single-container staging image for Railway. Teaching: none.
- `README.md`: staging deployment source for ENARA Integrated Alpha. Teaching: none.
- `REPOSITORY_FILES.txt` (587 lines): file manifest. Teaching: none.
- `STAGING_REPOSITORY_MANIFEST.md` (82 lines): repository manifest table. Teaching: none.
- `api/index.js`: Vercel function entry for the Express backend. Teaching: none.
- `artifacts/human_review/r42/README.md`: r4.2 expert review package, status READY_WITH_DISCLOSED_GAPS. Head only.
- `artifacts/human_review/r42/educator_rubric_decisions.md` (262 lines): decision worksheet for expert reviewers. Head only.
- `artifacts/human_review/r42/extraction_validation_report.md` (82 lines): extraction validation, source commit fc6a487. Head only.
- `artifacts/human_review/r42/final/blind_package_audit.md`: 17 of 17 checks PASS (2026-11-12).
- `artifacts/human_review/r42/final/final_reviewer_A_package/reviewer_A_blind_package.md` (2,758 lines) and `final_reviewer_B_package/reviewer_B_blind_package.md` (2,758 lines): blind expert review packages containing course answer keys. Head only. Must not be shared with the tutor.
- `artifacts/human_review/r42/final/workbook_dry_run_report.md`: dry run of the scoring workbook, PASS in both paste modes.
- `artifacts/human_review/r42/reviewer_A_blind_package.md` (3,270 lines) and `reviewer_B_blind_package.md` (3,270 lines): earlier versions of the same packages. Head only.

## s01 (14 files)

- `artifacts/human_review/r42/reviewer_A_blind_package.md`, `reviewer_B_blind_package.md`: see s00 (duplicate paths in s01).
- `backend/.env.example` (57 lines): sample env, NODE_ENV=production, PORT=3001. Head only.
- `backend/Dockerfile`: node:20-alpine build. Teaching: none.
- `backend/README.md`: one line, "backend-engine". Teaching: none.
- `backend/assets/dictionaries/NOTICE.md`: licence notes for spelling dictionaries used by the rules-first grader (`backend/src/assessment/text/dictionaries.ts`). Teaching: spelling checks.
- `backend/assets/dictionaries/en_US/README_en_US.txt`: en_US Hunspell dictionary readme (2020.12.07). Teaching: spelling only.
- `backend/assets/dictionaries/enara/allow-ar.txt` (39 lines): ENARA's own Arabic allow-list (school words, Egyptian places, loanwords). Adding a word means it is never counted as a misspelling. Teaching: Arabic spelling.
- `backend/assets/dictionaries/enara/allow-en.txt` (42 lines): ENARA's own English allow-list (local words, school words). Names with a capital are never checked. Teaching: English spelling.
- `backend/benchmarks/ltc-v1/cases.mjs` (266 lines): Language Teaching Benchmark v1.0 case generator, original lessons and learner profiles. Head only.
- `backend/benchmarks/ltc-v1/judge.ts` (142 lines): secondary LLM judge for the benchmark, sequential, writes provisional scores. Head only. Teaching: judges tutor replies.
- `backend/benchmarks/ltc-v1/run.ts` (264 lines): tutor harness that runs frozen cases through the real tutor route. Head only.
- `backend/benchmarks/ltc-v1/run_trusted_age.ts` (286 lines): same harness with a trusted-age fixture variant. Head only.
- `backend/benchmarks/ltc-v1/score.mjs` (144 lines): deterministic scorer (`scoring_spec_v1.json`) combined with judge scores. No network. Head only.

## s06 (31 email and LMS template files)

- `backend/src/email/lms/lmsTemplatesBundle.ts` (340 lines, 278 KB): generated bundle of the LMS email templates. Do not edit; regenerate with `scripts/email/bundle-lms-templates.ts`. Head only.
- `backend/src/email/logoInline.ts`: base64 logo for a CID inline attachment (`LOGO_CONTENT_ID = 'enara-logo'`). Head only.
- Parent emails, each with an `.html` and a `.json` pair (AR and EN, `dir="rtl"` on AR):
  - `parent-email-verify` (P6): 6-digit code. Approved 2026-11-18.
  - `parent-invite` (P1): invitation with link codes and secret-code warning. Approved.
  - `parent-link-confirmed` (P2). Approved.
  - `parent-link-ended` (P3). Approved.
  - `parent-new-results` (P5): new result for child, with `TEST_NAME`. Approved.
  - `parent-school-notice` (S1): `status: "draft"`, `approvedOn` null. Not approved.
  - `parent-sign-in-code` (P7): 6-digit sign-in code. Approved.
  - `parent-weekly-summary-ar.html`: listed; its `.json` and EN pair not probed.
- Common fields in the JSON: `from` "The Enara Team <noreply@test.enara.app>", `alias`, `languages` ["en"], `group` "parents", `variables` (NAME, plus others). Teaching: none.

## s31 (48 test files and configs)

Tests only. Each line says what the test pins down, from its imports and header.
- `backend/test/saudiNafs.test.ts`, `saudiPack.test.ts`, `saudiParentReport.test.ts`, `saudiPortfolio.test.ts`, `saudiSpec.test.ts`, `saudiTime.test.ts`: Saudi pack behaviour (NAFS practice, the school pack routes, the parent report, the teacher portfolio, the specification table, Saudi time). Teaching: Saudi curriculum features.
- `backend/test/saudiOfficialDefaults.test.ts`: `defaultSaConfig`, `validateSaConfig`, `SA_SOURCES`, Madrasati header mapping.
- `backend/test/schoolApp/busLive.test.ts`, `buses.test.ts`, `chat.test.ts` (parents' assistant chat: `checkModelReply`, `codeAnswer`, `requestOffer`, `topicOf`), `chatAnalytics.test.ts` (parent analytics answers), `emails.test.ts`, `fees.test.ts`, `importSpec.test.ts`, `moodleSync.test.ts`, `requests.test.ts` (consent text hash), `retention.test.ts` (retention days default), `seed.test.ts` (full seed plan): school app features.
- `backend/test/security.test.ts` (873 lines): auth, bcrypt, JWT and HMAC checks. Head only. Teaching: none.
- `backend/test/sendTemplate.test.ts`: template sending through a mocked send function.
- `backend/test/simIsolation.test.ts`: checks that simulation code does not reach the live path (reads files).
- `backend/test/spacedReview.test.ts`: `applyOutcome`, `reviewDue`, `scheduleWrong`, `SPACED_DAYS`. Teaching: yes, spaced review of errors.
- `backend/test/speechText.test.ts`: speech chunk cleaner, strips markdown for speech. Teaching: avatar speech.
- `backend/test/speed4ColdStart.test.ts`, `speed4bIndexSync.test.ts`, `speed5BatchedRateLimit.test.ts`: performance behaviour of the lms-test serverless build (health without DB wait, index sync, batched rate-limit counters).
- `backend/test/spokenInput.test.ts`: `SPOKEN_INPUT_RULE`, `guardSpokenMarker`, `misheardNote`, `spokenVerdictGuard`. Teaching: yes, spoken learner input.
- `backend/test/strandLog.test.ts`: `detectTurnSignals`, `deriveLearnerContext`, `selectLanguageMoves`, `STRANDS`, `strandSplit`. Teaching: yes, tutor strands and language moves.
- `backend/test/studentPhotos.test.ts`: student photo upload.
- `backend/test/subjectEval.test.ts`: `score`, `groupOf` for the subject eval.
- `backend/test/teach2.test.ts` (272 lines): reads source files to check teaching wiring. Teaching: yes. Head only.
- `backend/test/teacherAttendance.test.ts`, `teachingFeatures.test.ts`: teacher attendance and teaching features on Mongo memory server.
- `backend/test/topicMemory.test.ts`: `lastSessionLine`, `sessionTopics`, `summarizeTurns`, `topicMemoryOn` from `services/learnerMemory`. Teaching: yes, learner memory.
- `backend/test/tutorFallback.test.ts` (268 lines): tutor fallback behaviour. Teaching: yes.
- `backend/test/tutorWritingFixes.test.ts`: `spellingSlip`, `lexicalTransfer`, `planLesson`, `SWITCH_ORDER`, `PlannerSignals` from `services/lessonPlanner`. Teaching: yes, planner and writing fixes.
- `backend/test/ui/journeyServer.ts` (99 lines): P15 UI harness, in-memory Mongo, backend and SPA on one origin. Test only.
- `backend/test/ui/p15UiJourney.cjs` (150 lines): Playwright journey, local only.
- `backend/test/ui/p19UiIsolation.cjs` (114 lines): Playwright tenant isolation, second school "TB_".
- `backend/test/usageLedger.test.ts`: usage ledger on Mongo memory server. Teaching: AI spend metering.
- `backend/test/vendorNeutral.test.ts`: `IDENTITY_RULE`, `publicVersion` (no vendor name in public output). Teaching: identity rule.
- `backend/test/visualCheck.test.ts`: `VISUAL_RULES_EXTRA`, `contentProblems`, `fixSvgLayout`, `svgProblems`. Teaching: visuals.
- `backend/test/visualSpec.test.ts`: `parseVisualSpec`, `renderVisualSpec`, `sanitizeVisualHtml`. Teaching: visuals.
- `backend/test/workOnTrusted.test.ts`: `trustedWrong`, `oneTaskMethodText`, `ONE_TASK_METHOD_LINE`. Teaching: yes, trusted errors and the one-task method.
- `backend/tsconfig.json`: strict TypeScript config, src/** only.
- `backend/vitest.config.ts`: keeps tests off real services. Teaching: none.

## s32 (8 assessment-bench files)

- `data/assessment-bench/baseline.json` (17 lines): within-1 agreement per set on lms-test-live. Keys: `runs` (p2b-first, p3-v2), `within1` (10 sets), `latencyMs` (p50, p95), `costEstimateUsdPerAnswer`. Updated 2026-11-23. Teaching: grading baseline.
- `data/assessment-bench/humanities/ar/answers.json` (1,669 lines): 90 answers. Fields: `id`, `itemId`, `band` (weak...), `answer`, `gold` (point_1..point_3).
- `data/assessment-bench/humanities/ar/items.json` (496 lines): 30 items, `type` short_answer, `level` grade 4, `stem`, `source`.
- `data/assessment-bench/humanities/en/answers.json` (1,659 lines): 90 answers, same shape.
- `data/assessment-bench/humanities/en/items.json` (489 lines): 30 items, grade 4, Nile source text.
- `data/assessment-bench/language/ar/answers.json` (1,598 lines): 90 answers, gold keys task_completion, grammar_accuracy, mechanics...
- `data/assessment-bench/language/ar/items.json` (287 lines): 30 items, `model_answer`, stems about family.
- `data/assessment-bench/language/en/answers.json` (1,560 lines), `language/en/items.json` (302 lines): 30 items, level A1.
- `data/assessment-bench/listening/ar/answers.json` (1,560 lines): 90 answers.

Teaching relevance for s32: the bench grades short answers by domain and language. Gold scores are 0 to 2 points per criterion.

## s33 (11 assessment-bench files)

- `data/assessment-bench/listening/ar/items.json` (468 lines): 30 items on transcripts (for example a bus trip), `source` text.
- `data/assessment-bench/listening/en/answers.json`, `listening/en/items.json` (468 lines): 30 items, level A1.
- `data/assessment-bench/math/ar/answers.json` (1,736 lines): 90 answers, `answer` is an object `{steps, final}`, gold keys final_answer, method_choice, execution, representation.
- `data/assessment-bench/math/ar/items.json` (423 lines): 30 `math_steps` items.
- `data/assessment-bench/math/en/answers.json` (1,734 lines), `math/en/items.json` (422 lines): same shape, English.
- `data/assessment-bench/science/ar/answers.json` (1,662 lines): 90 answers, gold point_1, point_2, reasoning, terminology.
- `data/assessment-bench/science/ar/items.json` (487 lines): 30 items, grade 5, `points` list.
- `data/assessment-bench/science/en/answers.json` (1,679 lines), `science/en/items.json` (493 lines): same, English.

## s34 (16 A1 outcome files)

Each file is `status: "DRAFT"`, `outcomeId`, `reference` (EGP/Cambridge/EVP reference), `matching` (item-type plan) and `forms` A, B, C of 9 items each. Errors are targeted (Arabic-L1 patterns cited from the Framework §9).
- `EN-F-A1-GR-article-a-an.json` (446 lines): a/an by first sound; Arabic-L1 note.
- `EN-F-A1-GR-article-the.json` (448 lines): the for second mention; Arabic-L1 over-use of "the".
- `EN-F-A1-GR-can-ability.json` (456 lines): can and can't; Arabic-L1 "can + to" and "can + -s".
- `EN-F-A1-GR-capitals-full-stops.json` (444 lines): orthography; the spoken variant is for the kids pack.
- `EN-F-A1-GR-copula-be.json` (458 lines): be in present affirmative; Arabic-L1 copula omission.
- `EN-F-A1-GR-possessive-adjectives.json` (446 lines): my, your, his, her, our, their.
- `EN-F-A1-GR-prepositions-time.json` (455 lines): at, on, in; Arabic-L1 single preposition.
- `EN-F-A1-GR-there-is-are.json` (458 lines): there is/are; Arabic-L1 have for existence.
- `EN-F-A1-GR-word-order-svo.json` (461 lines): SVO plus time and place.
- `EN-F-A1-VO-classroom-objects.json` (485 lines): EVP A1 classroom words.
- `EN-F-A1-VO-common-adjectives.json` (440 lines): adjectives and opposites.
- `EN-F-A1-VO-days-months.json` (506 lines): days and months, spelling.
- `EN-F-A1-VO-family.json` (458 lines): family words.
- `EN-F-A1-VO-food-drink.json` (473 lines): food and drink.
- `EN-F-A1-VO-home-rooms.json` (483 lines): house and home.
- `EN-F-A1-VO-numbers-time.json` (550 lines): numbers and clock time.

Teaching relevance: these are the item banks the grader and the tutor key use (per round 3 onward, `ANSWERS_TASK.md` says they are the final bank). The status is DRAFT in every file.

## s35 (17 A2 outcome files)

Same shape as s34: `status` DRAFT, `forms` A/B/C, 9 items each.
- `EN-F-A2-FN-polite-requests.json` (542 lines): Can I have..., I would like..., please.
- `EN-F-A2-GR-comparatives.json` (445 lines), `conjunctions.json` (443 lines: but, because, and), `frequency-adverbs.json` (452 lines), `going-to.json` (458 lines), `much-many.json` (449 lines), `past-questions-did.json` (441 lines), `past-simple-irregular.json` (446 lines), `past-simple-regular.json` (444 lines), `present-continuous.json` (458 lines), `some-any.json` (452 lines), `third-person-s.json` (443 lines; the "does" fix is in research round 5).
- `EN-F-A2-VO-appearance.json` (498 lines), `clothes-shopping.json` (511 lines), `jobs-workplaces.json` (454 lines), `make-do.json` (443 lines), `weather.json` (452 lines).

## s36 (54 files: placement, curricula, kids, outcomes, deploy)

- `data/assessments/placement/placement.json` (1,065 lines): DRAFT, v0.1.0, levels A1 and A2, `startLevel` A2, skills grammar, vocabulary, reading, writing. 42 items, for example `PL-A1-GR-01` (multiple choice, "I have ___ apple"). Teaching: placement. Gap: only A1 and A2.
- `data/curricula/eg-national/g12/` (10 files): arabic, biology, chemistry, geography, history, math, philosophy_logic, physics, psychology_sociology. Each has `grade` G12, `subject`, `domain`, `subject_title` (ar and en), `tracks` (science, literary, maths), `source` (document, year, status), and `objectives` as an empty list. The note says objectives come only from the official document.
- `data/curricula/eg-national/g4/` (4 files) and `g5/` (4 files) and `g6/` (4 files): arabic, math, science, social_studies. Same shape, `objectives` empty.
- `data/kids/prea1/A1_LINK.json` (17 lines): `_note` and `outcomes` (12 entries, for example `EN-F-A1-VO-days-months`). It links the Pre A1 listen-and-do lessons to A1 objectives.
- `data/kids/prea1/ITEM_SENTENCES_COURSE.json` (88 lines): list of 86 course sentences, with a typo in the first ("a a restaurant"). Gap: check before use.
- `data/kids/prea1/ITEM_SENTENCES_TESTS.json` (1,274 lines): list of 1,272 test sentences. The first one is a garbled concatenation of several sentences. Gap: check before use.
- `data/kids/prea1/LESSONS.json` (1,483 lines): 29 lessons. Keys: `id` (lad-01-hello ...), `outcomeIds` (for example PREA1-04, 02, 03), `topic`, `words`, `story`, `chant`, `commands`, `cards`. Teaching: yes, the kids listen-and-do lessons.
- `data/kids/prea1/NAMES.json` (22 lines): 20 Starters names (Alex ...).
- `data/kids/prea1/NUMBERS.json` (25 lines): source note and 20 number words.
- `data/kids/prea1/OUTCOMES.json` (108 lines): 10 PREA1-01 to PREA1-10 Can Do statements with `skill`, `examples` and `source` (Cambridge YL Can Do, 2023).
- `data/kids/prea1/SOURCE.json` (8 lines): sources, `wordsImportedAt` 2026-11-19, 495 words, 10 Can Do statements.
- `data/kids/prea1/WORDS.json` (4,565 lines): 495 entries, each `{word, pos, forms}`.
- `data/kids/prea1/lessons/TOPICS.json`: `part1` to `part4` topic lists (lad-01 ... lad-16).
- `data/kids/prea1/lessons/WRITER_BRIEF.md` (33 lines, read fully as a folder brief): writer rules for the 5-lesson kids parts. Hard rules: Starters words only (checked by `kidsLessonCheck.ts`), story 4 to 6 lines of at most 10 words, chant 4 to 8 lines, commands 5 to 8 single actions, outcomeIds always include PREA1-04, cards `card:<noun>`. Culture rules: no pork, alcohol, romance, magic, monsters, getting lost; never say "wrong" or "bad".
- `data/kids/prea1/lessons/WRITER_BRIEF_A1.md` (18 lines): part 2, writes 9 lessons, one per A1 objective in `A1_LINK.json`, practising that objective's `focus`. Only the right form is modelled.
- `data/kids/prea1/lessons/a1link.json` (47 lines): 9 lessons (for example `lad-21-days`).
- `data/kids/prea1/lessons/fixA.json` (506 lines), `fixB.json` (504 lines): 10 corrected lessons each (`lad-01-hello`, `lad-11-school`).
- `data/kids/prea1/lessons/part1.json` ... `part4.json` (27 to 32 lines): 5 lessons each (hello, family, school, food ...).
- `data/kids/prea1/review/REVIEW_BRIEF.md` (19 lines, read as the folder brief): reviewer checklist for age fit, culture and safety, teaching quality and English. Output as JSON with verdicts `ok` or `fix`.
- `data/kids/prea1/review/a1_r1.json` (32 lines): 9 lessons, verdict "fix".
- `data/kids/prea1/review/r1_a.json` (50 lines), `r1_b.json` (64 lines): round 1 reviews, 10 lessons each, verdict "fix".
- `data/kids/prea1/review/r2_a.json` (38 lines), `r2_b.json` (29 lines): round 2 reviews. The child-alone-at-a-screen problem is flagged again.
- `data/outcomes/outcomes.json` (2,760 lines): DRAFT, v0.1.0, A1 to A2 only, 95 outcome records. First id `EN-C-A1-RD-very-short-texts`. Fields `id`, `level`, `cefr`, `skill`, `statement`, and more.
- `data/outcomes/schema.json` (255 lines): JSON Schema 2020-12 for an outcome record: 13 required fields, 18 properties, and `allOf` rules (for example `notMeasurableReason` when `NOT_MEASURABLE_YET`).
- `deploy/lms-test.flags.json` (148 lines): 46 features (names, docs, flags) and `notManaged` (22 names, reasons only). Full switch values are in the Slice summary. Teaching: yes, switch and model settings. Secret values are not in the file.
- `deploy/lms-test/cli.mjs` (381 lines): CD steps for lms-test (guard, apply-flags, deployment, wait-serving, check-site, maintenance, saudi-seed, rollback, report). Only lms-test.enara.app. Teaching: none.
- `deploy/lms-test/cli.test.mjs` (165 lines): runs the CLI against a fake Vercel and a fake site. Pins down that tokens are never printed.
- `deploy/lms-test/lib.mjs`: pure rules. `EXTRA_FLAG_NAMES` lists `ENARA_ENGINE_V2`, `TUTOR_LLM_*`, `AI_UNPAUSED_SCHOOLS` and `MONGO_MAX_POOL_SIZE`. `TUTOR_LLM_PROVIDER` is `anthropic|deepseek` only. `TUTOR_LLM_ENDPOINT` must match `https://enaraai--…modal.direct/v1`. `TUTOR_LLM_GRADE_REASONING` is none, low or high. Head only (lines 84 to 97 read).
- `deploy/lms-test/lib.test.mjs`: pins the flag rules. The tutor list is comma-separated and may be up to 1,000 characters. Any other `ENARA_*` name is refused, including `ENARA_ENGINE_V3` and `ENARA_SECRET`. Head only (not read in full).
- `deploy/lms-test/fake-fetch.test-helper.mjs`: fake fetch for the CLI tests.
- `deploy/lms-test/expressive/index.mjs` (37 lines): builds `shots/INDEX.md` from `results.json` and `spoken.json`. It flags a spoken cue word at the start of the tutor line (happy, warm, supportive, curious...). Teaching: avatar cue words.
- `deploy/lms-test/expressive/plan.json` (45 lines): dry mode, maxCalls 6, callsUsed 4, learners adult, child, teen. Teaching: avatar tests. Admin account is an email address; not repeated here.

## s53 (37 research files, assessment-review and assessment-validation a1a2)

- `research/assessment-review/a1a2/review_R1.json` (156 lines), `review_R2.json` (37 lines), `review_R3.json` (210 lines): first reviews of the A1 and A2 banks, `flags` with `target`, `check` (C3, C6...), `problem`, plus `passed_note`. R1 read all 33 banks.
- `rereview_R1.json` (9 lines), `rereview_R2.json` (10 lines), `rereview_R3.json` (39 lines): second review round, `checked` 245 items.
- `verify_R1.json`, `verify_R2.json`, `verify_R3.json` (up to 55 lines): verification of the fixes. R3 still shows one unresolved item (`EN-F-A1-VO-classroom-objects-B-6`, key "desk" shown in the prompt).
- `research/assessment-validation/a1a2/REPORT.md` (341 lines, head read): grader validation report, DRAFT. Deterministic exact agreement 58% (assignment grader) and 88% (tutor key). Stand-in 94%. Targets are 95% and QWK 0.8. Notes on the synthetic answers and on the non-independent reference.
- `answers.json` (1,206 lines): 100 synthetic learner answers (`answerId`, `itemId`, `outcomeId`, `level`, `itemType`, `group`). Note says written by an agent. Teaching: none (test data).
- `answers_design.json` (406 lines): design intent per answer. Not given to scorers.
- `build_answers.py` (137 lines): builds the answers and the design file.
- `build_standin.py` (56 lines): builds the agent stand-in replies for the eval-v2 prompts. Not the production grader.
- `harness.ts` (98 lines): offline harness calling the real `gradeAnswers`, `evaluateAgainstKey`. Run from `backend/`.
- `reference.json` (1,029 lines): majority of three agent passes (one agent). Not independent.
- `results.json` (1,665 lines): summary and 100 rows with `det_assignment`, `det_tutor`, `response`, `reference`.
- `round2/AGREEMENT.json`, `GRADER_DET.json` (102 lines), `GRADER_STANDIN.json` (102 lines), `REFERENCE.json` (106 lines), `scorerS1.json`, `scorerS2.json`, `scorerS3.json` (105 lines each), `standin2.json` (2 lines), `SCORING_INPUT.json` (1,503 lines), `harness2.ts` (61 lines), `SCORER_TASK.md` (6 lines). Round 2: 100 answers, blind agent scorers, graded by the deterministic arm and the stand-in arm.
- `round3/AGREEMENT3.json` (400 lines), `ANSWERS_TASK.md`, `GRADER_DET.json` (902 lines, 150 rows), `GRADER_RUN_TASK.md`, `GRADER_STANDIN.json` (620 lines), `GRADER_V2_TASK.md` (16 lines: graderV2 usage map and fixes), `REFERENCE.json` (1,352 lines), `SCORER_TASK.md`, `agreement3.py`, `answers.json` (1,352 lines, 150 answers), `answers_design.json`, `build_reference.py`, `harness3.ts` (sets `ENARA_ENGINE_V2='graderV2'`), `scorer_S1..S3.json` (752 lines each), `standin3.ts`, `standin_judgments.json`. Round 3 has 150 answers.

## s54 (33 research files, round 3 to round 4)

- `round3/answers.json` ... (listed in s53; this slice starts with `round3/answers.json`).
- `round3/answers_design.json`, `build_reference.py`, `harness3.ts`, `scorer_S1..S3.json`, `standin3.ts`, `standin_judgments.json`: see s53.
- `round4/AGREEMENT4.json` (316 lines): deterministic and det+standin agreement, `by_type`, `disagreements`.
- `round4/ANSWERS_TASK.md`: "NEW, do not reuse round 3". Use the final item bank.
- `round4/FIX_TASK.md` (13 lines): graderV2 fixes after round 3, user-authorised. OFF path must stay the same.
- `round4/GRADER_DET.json` (902 lines, 150 rows), `GRADER_RUN_TASK.md` (its header still says "Round 3"; stale), `GRADER_STANDIN.json` (662 lines, 110 rows), `REFERENCE.json` (1,352 lines), `SCORER_TASK.md` (header says "Round 3"; stale).
- `round4/agreement4.py`, `answers.json` (1,352 lines, 150 answers, form A, outcome `EN-F-A1-GR-article-a-an`), `answers_design.json` (1,052 lines), `build_reference.py`, `harness4.ts` (sets `ENARA_ENGINE_V2='graderV2'`), `scorer_S1..S3.json` (752 lines each), `standin4.ts` (53 lines), `standin_judgments.json` (517 lines, 35 short and 74 rubric judgments).
- `round5/AGREEMENT5.json` (430 lines): deterministic, det+standin and `production_flow` arms.
- `round5/ANSWERS_TASK.md`, `round5/DOES_FIX_TASK.md` (8 lines): graderV2 "does" fix for third-person-s. The bank key "Karim does his homework at home." needs an "He does his homework" variant.
- `round5/FIX_TASK.md` (17 lines): "fix the remaining causes first, then ESL...". Changes only on the graderV2 path.
- `round5/GRADER_DET.json` (902 lines), `GRADER_RUN_TASK.md` (header says "Round 3", stale), `GRADER_STANDIN.json` (620 lines, 103 rows; the rawReply shows `criteria` rubric output).
- `round5/REFERENCE.json` (1,352 lines), `round5/SAFETY_TASK.md` (8 lines): rule that exact items whose outcome is vocabulary, spelling or case must not be auto-passed when graderV2 is ON.
- `round5/SCORER_TASK.md`, `round5/agreement5.py`, `round5/answers.json` (1,352 lines), `answers_design.json` (902 lines), `build_reference.py`, `harness5.ts` (sets graderV2 ON), `scorer_S1..S3.json` (752 lines each), `standin5.ts` (54 lines), `standin_judgments.json` (493 lines).
- `round6/AGREEMENT6.json` (40 lines): exact agreement 1.0 on 18 items, free QWK 0.732, 4 disagreements.
- `round6/ANSWERS_TASK.md`: 40 new answers on the outcomes changed by the irregular-forms fix (third-person-s, copula-be, ...).
- `round6/FIX_RESULT.md` (75 lines): irregular forms (has, does, goes) in the target-form scorer, graderV2 path only.
- `round6/GRADER_DET.json` (242 lines, 40 rows), `GRADER_DET_round5_rerun.json` (902 lines), `IRREG_FIX_TASK.md` (9 lines: teach the target-form scorer `backend/src/services/graderV2.ts` the irregular third-person forms).
- `round6/REFERENCE.json` (362 lines), `SCORER_TASK.md` (header "Round 3", stale), `answers.json` (362 lines, 40 answers), `answers_design.json` (402 lines), `build_reference.py`, `harness6.ts` (header says "Round 5 Path A"; stale), `scorer_S1..S3.json` (202 lines each).

## s55 (42 research files, round 5 to round 7)

- `round5/GRADER_STANDIN.json`, `REFERENCE.json`, `SAFETY_TASK.md`, `SCORER_TASK.md`, `agreement5.py`, `answers.json`, `answers_design.json`, `build_reference.py`, `harness5.ts`, `scorer_S1..S3.json`, `standin5.ts`, `standin_judgments.json`: see s54 round 5.
- `round6/AGREEMENT6.json`, `ANSWERS_TASK.md`, `FIX_RESULT.md`, `GRADER_DET.json`, `GRADER_DET_round5_rerun.json`, `IRREG_FIX_TASK.md`, `REFERENCE.json`, `SCORER_TASK.md`, `answers.json`, `answers_design.json`, `build_reference.py`, `harness6.ts`, `scorer_S1..S3.json`: see s54 round 6.
- `round7/AGREEMENT7.json` (152 lines): exact agreement 0.92 on 75 items, free QWK 0.845 on 75 items, `by_type` (gap_fill, free_production, multiple_choice, transfer, error_correction, controlled_gap_fill, controlled_choice), 15 disagreements (for example "an old" for article a/an).
- `round7/ANSWERS_TASK.md`: "FINAL, NEW" 150 answers. Uses the final item bank (only outcomes with status `passed_review_draft`; but all bank files say DRAFT, see Slice summary 9).
- `round7/FIX_RESULT.md` (28 lines): graderV2 target-form scorer, final grader fix. Only the graderV2-ON path changed.
- `round7/FIX_TASK.md` (14 lines): round-7 fix instructions, user instruction.
- `round7/GRADER_DET.json` (902 lines, 150 rows): first row R7-001 gets score 0 ("an old" not matched) with `needsAiEvaluation=true`.
- `round7/REFERENCE.json` (1,352 lines), `answers.json` (1,352 lines, 150 answers, first `R7-001` "an old"), `answers_design.json` (752 lines, `intendedBucket`, `category`), `build_reference.py`, `harness7.ts` (sets `ENARA_ENGINE_V2='graderV2'`; header says "Round 5 Path A"; stale), `RERUN_round5.json` (902 lines), `RERUN_round6.json` (242 lines), `SCORER_TASK.md` (header "Round 3", stale), `scorer_S1..S3.json` in round 7 (not in this list; scorer files for round 7 are not in the slice).

Reading caveats: for the research folders, I read file names and the top keys or first record only. The task-brief .md files were read as their first 3 to 10 lines.
