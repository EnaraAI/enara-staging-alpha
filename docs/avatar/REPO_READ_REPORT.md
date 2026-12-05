# Repo read report (branch lms-test-live) — for the owner

How it was read: 2,974 text files. Teaching, tutor, avatar, models, services, routes and the main docs were read in
full. Tests, emails, admin screens, LMS plumbing and data files were skimmed (header + names). 67 slices of raw
simulation rating packages were not read line by line. Notes per slice: docs/avatar/repo-read/.

## 1. What exists
- One function builds the whole teaching brief from the databases: `buildTeachingContext` (services/learningContext.ts).
  It holds: method choice (23 methods, pedagogyPolicy), lesson planner (planner2: 4 lesson shapes), kids pack lines,
  errors to work on, session memory, learner profile, knowledge-tracing session plan, load caps, age band.
- English-lesson engine: services/languageTurnPipeline.ts (ltc-v1), shared by chat and voice, with rule bank,
  example guard, hint ladder, hidden grading line.
- Text chat (tutor.controller) and the repo's own avatar (avatar.controller, Anam face) BOTH call these two.
- Model swap exists: TUTOR_LLM_* env (OpenAI-compatible). lms-test already runs DeepSeek this way.

## 2. Gaps
- Our avatar (AVTR-1 on Modal) is outside the backend: it uses none of the above. This is the main gap.
- Repo avatar vs chat: method sent to the model is fixed 'socratic'; brief is compact (method name only);
  no load-caps check, no review-first opening, no textbook line, no teaching record saved per reply.
- All switches default OFF (ENARA_ENGINE_V2 + per-school flags). lms-test has about 55 on; kidsPack, graderV2,
  liveRolePlay off; knowledge tracing on for one school only.
- Provider guard accepts only anthropic | deepseek; no main-then-fallback chain; Gemma has no price entry
  (spending guard refuses an unpriced model).
- No fusha / Egyptian detection in the engine; Arabic replies are fixed Egyptian. No Arabic error library.
- Learner language memory = English error codes only. Tutor turns do not update mastery (graded answers do).
- Gemma must write the hidden grading line reliably; not yet checked on the repo prompts.
- All evidence in the repo is simulated learners; the repo's own reports say the engine does not yet beat a plain tutor.

## 3. Plan (waits for the owner's go)
1. Brain = the backend. Our avatar calls the backend avatar route for every turn; our stack is only face + voice.
2. Add provider "own" (Gemma on vLLM) as main, DeepSeek as fallback, with a price entry. Behind a switch.
3. Close the avatar-vs-chat gaps listed above (method from the plan, full brief, load caps, review first, record).
4. Turn on the teaching switches and school flags for the test school; kids pack included.
5. Add fusha / Egyptian / English reply language to the engine (from the cmp stage logic).
6. Check with the repo's own tools (/llm-check, /tutor-eval, avatarLanguageLink test) before any GPU spend.
Work goes on a new branch cut from lms-test-live; lms-test-live itself stays untouched.
