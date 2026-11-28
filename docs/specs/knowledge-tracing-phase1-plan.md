# Knowledge tracing: Phase 1 implementation plan (APPROVED 29 Nov 2026, with the owner's changes below)

Spec: `docs/specs/knowledge-tracing.md`, 29 Nov 2026. It is not in the repo yet; PR 1 adds it.
**Owner decisions (29 Nov).**
- **Who builds what:** the Tutor session builds PRs 1–4, 6 and 7 on `claude/tutor-kt-*`. The LMS session builds PR 5 (the export interface).
- **Models in the simulation:** the tutor runs on its live model (DeepSeek V4.1 Flash) in every condition. The simulated learner's voice runs on the Anthropic API. The open-answer grader runs as it does live.
- **First run:** science is Grade 8 physics, forces and motion, bilingual, on Egyptian national and Cambridge codes. Curricula are CEFR for English and the Egyptian national curriculum for Arabic, math and science; Cambridge comes after.
- **Language of instruction:** set per school, overridable per class and subject.
- **Real runs:** ask the owner before every real run until the first cost estimate has been seen.

Scope: **Phase 1 only.** That is the BKT engine on quiz and assessment evidence, forgetting, the format and hint adjustments, the ledger and mastery state, the review queue in the tutor, and the simulation harness. No code changes until you approve.
Where it runs: lms-test.enara.app only. test.enara.app and its database stay frozen until you reopen them.

## 0. What already exists (built on, not replaced)

| Already in the repo | Role in Phase 1 |
|---|---|
| `LearningObjective`: objectives with `prerequisiteObjectiveIds`, `subjectId`, `curriculumId`, en/ar `translations`, no cycles (`objectiveGraph.ts`) | **Becomes the Skill.** Each objective gets new knowledge-tracing fields; no second skill collection. |
| `LearningEvidence` + `evidencePolicy.ts` (evidence-v2) + `evidenceProcessor.ts` | **The source of Phase 1 evidence.** Quiz, diagnostic and spaced-review answers that the answer key grades. Tutor turns are still not evidence; that is Phase 2. |
| `masteryModel.ts` (mastery-v1, a heuristic, not a probability) + `StudentObjectiveMastery` | **Stays live** and keeps feeding parents, teachers and the tutor until the Phase 1 gate passes. BKT runs beside it ("shadow" mode). |
| `retention.ts` (ret-v1, fixed intervals) + `ObjectiveRetentionState`; `reviewService.ts` (`ReviewItem`, per question) | With BKT switched on, the BKT due list replaces ret-v1 for objectives. Per-question review items stay, and their answers become evidence. |
| `GradeLedger` (append-only, enforced in code; PDPL erasure is the one writer) | **The pattern to copy** for the mastery ledger. |
| `learningContext.ts`: `buildObjectiveContext` (the tutor's per-turn context, 23 methods) | **Where the review queue and next-skill choice plug into the tutor.** |
| `integrations/lms/core/types.ts`, `adapters/lti13/*` | The mastery export interface goes in `core`. The engine never imports from `integrations`. |
| `scripts/rolePlaySim.ts` + `lms-roleplay-sim.yml` | **The pattern for the harness.** The real tutor runs in a throwaway database, and models are called through lms-test's maintenance route. |

## 1. Schema changes

All additive; old documents stay valid. Migrations run through `backend/src/migrations` with a dry run first.

**1a. Skill = LearningObjective, new optional fields**
- `kt: { L0, T, G?, S, H, paramVersion }`
  - Defaults come from the spec: L0 0.2 (or from a placement test), T 0.1, S 0.1 (0.15 for the youngest age band), H 7 days.
  - Bounds are checked on save: T 0.01–0.5, G ≤ 0.3, S ≤ 0.1/0.15, H 1–180.
- `skillType: 'recognition' | 'production'`, default `recognition`.
- `curriculumCodes: [{ framework, code }]`, e.g. `CEFR:B1.2`, `EG-NC:...`, `CAM:...`.
- `prerequisites: [{ objectiveId, strength 0–1 }]`.
  - Filled from `prerequisiteObjectiveIds` with strength 1. The old field is kept in sync, so existing callers keep working.
- `subjectId` becomes required for any objective that knowledge tracing tracks.

**1b. KtSubject (new, config).** One document per subject: `id`, `name`, `levelRange`, `frameworks[]`, `extractorId` (stored now, used in Phase 2), `languageOfInstruction` default.
- Subjects are data. The engine reads only ids from them.
- `shared` is a reserved id for cross-subject skills. Phase 1 creates the shape only; nothing routes to it until Phase 2.

**1c. ItemFormat (new, config).** `id`, `name`, `defaultGuess`.
- Seeded from the grading engine's closed graders:

| Format | Default guess |
|---|---|
| `mcq` | 1/options at grade time |
| `true_false` | 0.5 |
| `matching` | 1/pairs |
| `ordering` | 1/n! (capped at 0.3) |
| `dropdown` | 1/options |
| `numeric`, `fill_blank` | 0.05 |
| `free_response` (open, spoken, worked) | 0.02 |

**1d. KtEvidenceEvent: the mastery ledger (new, APPEND-ONLY).** Collection `kt_ledger`.
- Fields from the spec:
  - Ids: `event_id`, `learner_id`, `institution_id`, `subject_id`, `skill_id`.
  - Source: `source` (quiz / assessment / conversation / voice), `item_format`.
  - Evidence: `score s`, `confidence c`, `support h`, `method_id`, `error_cause`, `misconception_id` (null in Phase 1), `quote`.
  - Bookkeeping: `occurred_at`, `extractor_version`, `param_version`, `p_before`, `p_after`.
- Extra: `source_evidence_id` (the `LearningEvidence` row) and `kind` (`evidence` | `replay` | `invalidation`).
- Append-only is enforced like `GradeLedger`: Mongoose update, replace and delete hooks throw, and saving an existing document throws. A test greps the source so only the PDPL erasure path (`studentErasure.ts`) writes raw.
- Unique key `(source_evidence_id, skill_id, param_version, kind, replay_run_id)`. `replay_run_id` is `live` for incremental writes and a fresh id for each replay, so replaying the same evidence twice under one `param_version` (for example, two invalidations) never collides.
- Invalidating evidence never edits a row: it appends an `invalidation` row and replays.
- **Late or re-graded evidence** (teacher-verified, or AI-graded open answers graded after the fact) replays that learner and skill from the evidence's `occurred_at` under a new `replay_run_id`. The state then matches what in-order processing would have produced.

**1e. KtMasteryState (new, cached projection).** `learner_id`, `skill_id`, `p_mastery`, `half_life`, `last_evidence_at`, `evidence_count`, `opportunities` (for "stuck"), `param_version`.
- Rebuilt from the ledger at any time with `ktReplay(learner?, skill?, paramVersion, fromOccurredAt?)`. A test checks that the rebuild equals the incremental result exactly, including an out-of-order case: late evidence with an earlier `occurred_at` triggers a replay from that point, and the result equals processing everything in time order.

**1f. Indexes.** `kt_ledger (learner_id, skill_id, occurred_at)` and `kt_mastery_state (learner_id, skill_id)` unique. Both are added with the migration.

**PDPL.** Both new collections join `studentErasure.ts`: ledger rows are anonymised like the grade ledger, and state rows are deleted. Covered by the existing erasure test.

## 2. The mastery service (subject- and LMS-agnostic)

`backend/src/services/kt/` holds pure functions in `engine.ts` (no database, no subjects, no LMS) plus a thin `ktService.ts` for database work.

1. **Forget.**
   - `P(L) ← L0 + (P(L) − L0) · 2^(−Δt/H)`, with Δt in days since the last evidence on that skill.
   - H doubles after an unaided success at or after the due time and halves after an unaided failure, clamped to 1–180 days.
2. **Evidence.**
   - BKT posteriors for right and wrong, using `G_eff = G + (1 − G)·h`.
   - Graded and uncertain evidence combines as `P' = c·[s·P(L|right) + (1−s)·P(L|wrong)] + (1−c)·P(L)`.
3. **Learn.** `P_next = P' + (1 − P')·T`.
4. **Adjustments.**
   - Guess comes from `ItemFormat`, or from the item's option count where known.
   - `h` comes from `assistanceLevel`: none 0, hint 0.33, guided 0.66, worked_solution 1.
   - The confidence `c` for answer-key grading is 1.0; teacher-verified is 1.0; AI-graded open answers carry the grader's own confidence.
5. **Several skills on one answer.**
   - A right answer updates every skill on the item.
   - For a wrong answer, blame goes to the skill named on the item, else it is split in proportion to `1 − P(L)` of each skill.
   - Phase 1 items carry their skills from the existing question-to-objective tagging.
6. **Error cause.**
   - Phase 1 quiz evidence has none, so it counts as `concept`. If a grader marks an answer `careless`, it is treated as a slip: only S is used, and the step-3 learning still applies.
   - Language routing waits for Phase 2. The field and the code path exist now and are tested with fixtures.
7. **Prerequisites at cold start.** `L0_eff = L0 · min(1, mean prerequisite mastery ÷ 0.95)` for a skill's first evidence.
8. **Determinism.**
   - Same ledger and same `param_version` give the same numbers.
   - `p_before` and `p_after` are stored on every event, so any number can be traced back to its answers.

**Wiring.**
- `evidenceProcessor` already turns events into `LearningEvidence`. After it writes evidence, it calls `ktService.applyEvidence(evidence)` when `KT_ENGINE` is `shadow` or `on`.
- Like mastery-v1, it never throws into the student's action.
- A replay job backfills lms-test's existing evidence under `kt-v1`, with a dry run that reports counts first.

**Switch.** `KT_ENGINE = off | shadow | on`, per school, set in `deploy/lms-test.flags.json`. Production stays `off` and frozen.
- **shadow:** the ledger and state are written, but nothing reads them except reports.
- **on:** the tutor reads them (section 3).

## 3. The review queue in the tutor

All reads go through `ktService.sessionPlan(learner, subject, goal)`, called at session start and cached for the session. `buildObjectiveContext` then reads its result. Every rule below takes its numbers from config.

1. **Review first.**
   - Due = decayed `P(L)` below 0.8 on a skill the learner has evidence for.
   - The latest assessment errors join from the existing `ReviewItem` and `errorsToWorkOn`.
   - They open the session and are capped at 20% of turns, using the session turn budget the tutor already has.
2. **Next skill.**
   - Candidates are skills whose prerequisites are all at 0.8 or above and whose own `P(L)` is below 0.95, in curriculum order (`code` / `order`) for the session's goal.
   - This reuses `objectiveGraph.readyToLearn`, with `isMet = p ≥ 0.8`.
3. **Move on.**
   - A skill counts as mastered at 0.95.
   - Production skills also need one unaided free-response item before moving on. The plan sets `needsConfirmation` and the tutor asks for it.
4. **Stuck.**
   - After 10 opportunities on a skill without reaching 0.95, the plan sets `stuck`.
   - The tutor then switches method, using the next-best method from the existing 23-method registry (no bandit until Phase 3), checks `weakPrerequisites`, and steps back if one is below 0.8.
   - Every event logs `method_id`.
5. **Coexistence.** When `on`, ret-v1's objective schedule is ignored for that school, so there is one source of "due". `ReviewItem` keeps working per question.

**Reporting in Phase 1.**
- A read-only API (`GET /api/kt/state?learner&subject`) returns each skill's state (mastered / learning / due / not started), its trend and links to its evidence.
- Parent and teacher screens keep mastery-v1 until the gate passes and you say go. Their switch is Phase 2.

## 4. LMS-agnostic export (interface only in Phase 1)

- `integrations/lms/core/masteryExport.ts` defines:
  - `MasteryExportRecord`: learner, skill id, curriculum codes, state, `p`, trend, evidence URL, `param_version`.
  - `MasteryAdapter.push(records)`.
  - An adapter registry keyed by platform.
- Phase 1 ships the interface, a contract test suite every adapter must pass, and an in-memory test adapter. **The Moodle adapter is Phase 2** (competency frameworks plus gradebook), the first entry in the registry with no special case.
- **Rules:**
  - The engine and `ktService` import nothing from `integrations`; a test greps for this.
  - Nothing is pushed to any LMS in Phase 1.

## 5. Simulation harness (the Phase 1 gate)

`backend/src/scripts/ktSim.ts` plus `backend/sim/kt/` for fixtures. It runs in a throwaway Mongo database, like `rolePlaySim.ts`.

**Subjects (fixtures, data only).** Each has 10–14 skills with prerequisites, curriculum codes, and recognition/production pairs where relevant. Each skill has 6+ items in mixed formats, with English, Arabic and mixed-language answers.
- **English (as a foreign language):** CEFR A2–B1 grammar and vocabulary skills.
- **Arabic (first language):** grammar and comprehension on national-curriculum codes.
- **Math:** fractions → ratio → linear equations.
- **Science (proposed):** Grade 8 physics, forces and motion. See question 1.

**Simulated learners.**
- 40 per subject, 160 in all.
- Each has a hidden true mastery per skill that follows BKT with known parameters drawn per learner by:
  - age band;
  - prior knowledge;
  - forgetting speed (H);
  - a language-of-instruction gap, which raises wrong-answer odds on items in the weaker language.
- **Whether an answer is right comes from code:** P(correct) = L(1−S) + (1−L)G_eff, with the seed fixed.
- **An LLM only words the answer** in English, Arabic or a mix, matching the correctness already decided. It never decides correctness. Wrong answers use a plausible error for the skill.
- **Hidden learning is defined the same way in every condition.**
  - Each practice item on a skill is a learning opportunity at the learner's hidden T.
  - Each tutor explanation of that skill is also a learning opportunity, at its own smaller hidden rate T_explain (proposed 0.3 × T).
  - Which skill an explanation teaches is tagged by code from the tutor's turn (its target objective), never judged by the tutor itself.
  - So the simulation measures teaching, not only item order.
- Forgetting follows hidden H across simulated days; the clock is injected, so +7 and +30 days run instantly.

**Three conditions, same learners, same items, same seeds.**
- **A0, plain AI tutor:** the same live model (DeepSeek V4.1 Flash) with only the course materials, and no ENARA engine around it.
- **A1, today's ENARA tutor:** `KT_ENGINE=off` and adaptive mastery context off.
- **B, ENARA with knowledge tracing:** `KT_ENGINE=on`, so review first, next skill and move-on all come from section 3.
- **B must beat both A0 and A1.** B vs A1 shows what knowledge tracing itself adds.
- All three use the same live model and the real grading engine. Closed items are graded deterministically; open items use the open grader as it runs live. A1 and B also use the real tutor route (`createApp`, the real message route).
- **Also run learners whose hidden model is not BKT** (for example, slow continuous learning), and report everything for both learner types.

**Metrics.** Each comes with a 95% confidence interval (bootstrap over learners) and a per-subject table. Section 6 has the Phase 1 gate.

| Metric | Target |
|---|---|
| Mastery recovery error: mean \|ENARA's P(L) − an oracle BKT's P(L)\|, where the oracle knows each learner's true parameters and sees the same evidence | < 0.1 (B; mastery-v1 in A1 is reported for reference) |
| Brier score of P(L) against the hidden 0/1 state, for BKT and non-BKT learners | Reported (lower is better) |
| Next-answer AUC | ≥ 0.75 |
| Turns to mastery per skill | B < A0 and B < A1 |
| Retention at +7 and +30 simulated days | B > A0 and B > A1 |
| False mastery: marked mastered while hidden true < 0.5 | < 5% |
| Next-item correctness: unaided after help | B > A0 and B > A1 |
| Language-error routing | Reported as n/a until Phase 2 |

**Cost and runs.**
- `--fake` mode needs no network and checks the wiring on every PR.
- A real run is `workflow_dispatch` only. I'll estimate the token cost before the first real run and wait for your OK if it is above a limit you set.
- Reports go to `docs/benchmarks/knowledge-tracing/<date>/`: the table, the configs and the seeds.

## 6. Tests per feature (GitHub Actions); deploy to lms-test only

| Workflow / job | Runs on | Checks |
|---|---|---|
| `kt-engine.yml` › unit | PRs touching `services/kt/**`, `models/Kt*`, `LearningObjective` | Hand-computed BKT steps for each formula; bounds and clamping; G_eff by format and hint; half-life doubling and halving; blame split; prerequisite L0_eff; random checks that 0 ≤ P ≤ 1 and that answering right never lowers P(L) after the evidence step; same input gives the same output |
| `kt-engine.yml` › ledger (Mongo service) | Same | Append-only: every update, replace and delete throws; only erasure writes raw (grep); idempotent reprocessing; two invalidations of one evidence row don't collide (`replay_run_id`); late evidence replays from its `occurred_at`; projection rebuild equals the incremental result, including the out-of-order case; PDPL erasure covers both collections |
| `kt-engine.yml` › agnostic | Same | Grep: no subject names or LMS imports in `services/kt/**`; the 4-subject fixtures load from data; the adapter contract suite passes with the in-memory adapter |
| `kt-engine.yml` › tutor plan | Same | `sessionPlan`: review first (20% cap), next-skill order, 0.95 move-on, production confirmation, stuck after 10 opportunities with a prerequisite step-back |
| `kt-sim.yml` › fake | Every KT PR | Harness wiring with canned replies; the metric code runs on a fixture where the answer is known |
| `kt-sim.yml` › real | Manual only | The gate run (section 5); writes a report artifact |
| `lms-e2e.yml` › new scenario 45 | Every PR (as now) | On lms-test with `KT_ENGINE=on` for the test school: a quiz answered makes ledger rows and state; a new tutor session opens with the due skill; the state API shows it |

**Deploying.** Each PR merges only when its own tests and the E2E suite pass. The existing pipeline (`lms-deploy.yml`) then deploys to lms-test, runs the health check, and rolls back if it fails. Flags change on lms-test only, in this order: `shadow` first (backfill and watch), then `on` for the test school.

## 7. PRs, in order

Each is small and separately tested.
1. Spec into `docs/specs/`, with the recovery-error metric changed to "gap to an oracle BKT with the learner's true parameters, below 0.1" and the Brier score added; plus the schema (1a–1f), migrations with a dry run, and `ItemFormat` and `KtSubject` seeds.
2. The pure engine (section 2) and its unit tests.
3. The ledger writer, projection and replay (including `replay_run_id` and late-evidence replay); `shadow` mode on lms-test. The backfill report includes the **share of items with objective tags, per subject**, because untagged items produce no evidence.
4. The tutor session plan and review queue (section 3) behind `on`; E2E scenario 45.
5. The mastery export interface, its contract tests and the test adapter (section 4).
6. The simulation harness, fixtures and metrics (section 5), plus the fake-mode workflow.
7. The gate run: report and your decision on Phase 2.

## Open questions (answered 29 Nov; see "Owner decisions" at the top)

All seven are answered. One new item: T_explain (the hidden learning rate for tutor explanations) is proposed at 0.3 × T. The Tutor session confirms it, or proposes another value, in PR 6.

## Risks

- **Two mastery numbers at once.** mastery-v1 and BKT will disagree during shadow mode. Only mastery-v1 is shown to people until the gate passes, and both are logged so they can be compared.
- **Quiz-only evidence is thin.** With Phase 1 on quizzes only, many skills will sit near L0. Recovery error may look good only on skills with many items. The report shows error by evidence count.
- **The simulation can flatter BKT.** Mitigations:
  - recovery error is measured against an oracle BKT, not the hidden 0/1 state;
  - the Brier score is reported for BKT and non-BKT learners;
  - the gate leans on turns to mastery, retention and next-item correctness against both A0 and A1.
- **Guessed parameters.** The defaults are guesses. The gate checks the mechanics, not calibration; fitting is Phase 3.
- **Tutor behaviour change.** Review first and stuck switching change real sessions. They stay behind `on`, for the test school only on lms-test, and are tested end to end before any wider use.
- **Ledger growth.** One row per evidence and skill. Indexes and replay are scoped per learner and skill; there is a size report after the backfill.
- **Privacy.** Learner quotes are stored in the ledger. They are covered by PDPL erasure and the 13-month rules where they apply; I'll confirm whether quotes should expire sooner.
