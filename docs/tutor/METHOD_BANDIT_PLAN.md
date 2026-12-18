# Plan: a learning method picker (contextual bandit) inside the rule guardrails

Plan only. Nothing built or switched on until Mohamed says go.
Dec 18, 2026.

## The idea in one paragraph

The rule tables keep deciding which teaching methods are *allowed* and keep the hard cases (teacher's
choice, weak prerequisite, review openers). Where the tables today fall through to a soft choice, a
Thompson-sampling bandit picks among the allowed methods instead, learning from what happened next for
this learner and for similar learners. It starts in shadow mode: it logs what it would have picked
next to what the rules picked, and students see no change.

## Success target (Mohamed, Dec 18, 2026)

- **Outcome target:** 90% of learners pass 90% of their assessments with a score of 90% or more.
  This is the yardstick the bandit is judged by. The short-term reward in section 3 is only the
  day-to-day signal that it learns from.
- **How it is measured:** released, graded assessments only (assignments a teacher released, Moodle
  quizzes that came back with grades). Per learner, the share of their assessments scored 90% or more,
  over a rolling term (about 12 weeks), counting learners with at least 5 graded assessments in that
  window. The school then counts the share of learners at or above 90%.
- **Compared how:** learners taught while the bandit picked, against learners taught by the rules
  alone, in the same schools and the same terms, so harder or easier tests don't skew the result.
- **Caveat:** this needs real students and a full term of graded work. lms-test has no real students,
  so shadow mode and ktSim can't measure it; they can only check the short-term reward. Teachers
  also set the tests, so a high pass rate can mean easier tests: report average scores too.

## 1. Where it plugs in

- `buildObjectiveContext` (`backend/src/services/learningContext.ts:81`) builds the `PlanInput`, then
  picks the plan at about line 269: `const plan = lesson ? lesson.plan : selectTeachingPlan(input)`.
  The bandit hook goes right after this line.
- The rule rows are `METHOD_RULES` in `pedagogyPolicy.ts` (M1_TEACHER ... M10_BY_MASTERY, first row wins).
  `planWithTrace` already returns `ruleId`. planner2's `planLesson` (`lessonPlanner.ts:254`) calls it
  with `allowPrimary = allowedMain(id, shape, s, teacher)` and the shape default as fallback.
- Today's learning hook: `bestMethodFor` (`learnerMemory.ts:272`) sets `input.evidenceMethod` at
  `learningContext.ts:218`; row `M7d_WHAT_WORKED` uses it with reason `WHAT_WORKED_FOR_LEARNER`.
  The bandit replaces this row's job; the row stays as is while the bandit is in shadow.
- **Hard rows (bandit never runs):** M1_TEACHER, M2_PREREQUISITE, M3_REVIEW_OPENING,
  M4_RETENTION_LAPSED, M5_SWITCH, M6_PERSISTENT, M7a-c (misconception rows), planner2's switchMove,
  and a KT "stuck" step-back. **Soft rows (bandit picks):** M7d, M8, M9, M10, the planner2 inserted
  rows, and the shape default.
- **Arm set** = main methods that pass both today's gates: `usable()` in `planWithTrace` (levelExplicit
  gate, `triedWithoutImprovement`, `minGrade`, no answer-withholding methods for novices) and, with
  planner2, `allowedMain` for the lesson shape (age and level gates in `methodGateOk`, teacher-only
  methods). Typically 3-6 arms.
- **Logging:** `PedagogicalDecision` (`backend/src/models/PedagogicalDecision.ts`) already stores
  strategy, reasons, shape, `methodRule`, `masteryAtDecision`. Add optional fields: `banditVersion`,
  `banditArms`, `banditPick`, `banditProbs` (per-arm pick chance), `banditContextKey`. Older rows stay
  valid. Each reply's `meta.teaching.decisionId` (`TutorMessage.ts`, `TeachingMeta`) links later
  answers back to the decision. Note: a decision row is written only when the plan changes in a session.

## 2. Context features (codes only, never learner text)

- Subject profile (`subjectProfile`: procedural / discussion / applied) and course level (`levelRank`).
- Age band from `loadTrustedAgeBand` (child / teen / adult / unknown).
- Mastery status and estimate (`StudentObjectiveMastery`), bucketed.
- Misconception category present (conceptual, procedural, misinterpretation, l1_transfer, none).
- Weak-prerequisite flag (always false on soft rows, kept for logging).
- Lesson shape (PPP, TTT, TASK, LAD) and shape row.
- First turn of the session or not.
- Open errors-to-work-on count, bucketed 0 / 1-2 / 3+ (`errorsForTutor`, `errorsToWorkOn.ts`).
- KT mastery probability for the target skill, bucketed, only where `ktMode` is on
  (`backend/src/services/kt/`, LT-SCHOOL-A and SA-RIYADH-DEMO today).

## 3. Reward

What exists to build on:
- `recordTutorOutcome` / `recordOutcomeForError` (`errorsToWorkOn.ts`, called from
  `tutor.controller.ts` around lines 545-563): right / wrong per objective, with quality `easy`
  (first try, no hint) or `assisted`.
- `languageTurn` markers: `answeringCheck`, `assessment.verdict`, `hintLevel`, `answerReleased`.
- `practiceTurn` (other subjects): verdict and `answeringCheck`, but no hint level.
- Mastery and KT updates (`masteryAtDecision` vs later estimate; KT ledger).
- `sessionMethodOutcome` in `learnerMemory.ts` already defines "independent success".

Proposed reward per decision (0 to 1):
- **Immediate (60%)**: the next 1-2 graded check items on the target objective after the method's
  explanation are right, unassisted (hint level 0, no answer released).
- **Delayed (40%)**: the next spaced review of that objective (errors-to-work-on review or KT review,
  1+ days later) is right.
- No answer within the session = missing, not 0. Delayed part fills in when the review happens.

Guards against easy-item bias:
- Score against expectation: reward = right minus the predicted chance of right (KT posterior where on,
  else the learner's recent rate on that objective). A method that asks easy items gains nothing.
- Skip points the learner already knows (fadeKnown counts of 2+ independent rights).
- Only items on the decision's target objective; at most 2 items per decision.
- The delayed check uses the same review items whatever the method, so it is the fairest part.

## 4. Cold start

- **Prior from the rules:** the rule table's own pick gets a stronger prior (e.g. Beta(4,2)); other
  allowed arms a weak one (Beta(1,1)). With no data the bandit mostly agrees with the rules.
- **Pooling:** global -> cluster (subject profile x age band x level band x shape) -> learner.
  Learner counts shrink toward the cluster until they have enough of their own.
- **Per-learner evidence:** seed learner pseudo-counts from `whatWorksFor` (sessions,
  withIndependentSuccess), down-weighted because it is observational.
- Start with Beta-Bernoulli per cluster and arm (simple, explainable). A logistic Thompson model on
  the features can come later if clusters get too thin.

## 5. Teacher override and fixed guardrails

- A teacher-assigned method always wins (M1). Teacher-only methods (`project_based`) never become arms.
- Hard rows in section 1 never move. The bandit picks the **main** method only; supporting methods,
  modifiers and planner2's post-pick gates run unchanged.
- Integrity rules stay outside the bandit: open assessment items are never given (`removeExamItems`,
  workOn guard texts), answer release only after two genuine tries (releaseAfterTwo), exam-integrity
  and locked-exam rules, child reply limits (childShort, loadCaps).
- A teacher can see the method and its reason code on the decision, as today.

## 6. Privacy

- Codes and counts only, same as the learner memory rules. No learner or tutor text is stored.
- Stats are kept per school; pooling never mixes schools without Mohamed's decision.
- Bandit rows are erased with the learner (`studentErasure.ts` already erases `pedagogical_decisions`;
  add any new collection there).

## 7. Offline evaluation before any switch-on

- **Shadow logs:** agreement rate with the rules, arm spread, how often each soft row fires.
- **Off-policy estimate:** inverse propensity (and doubly robust) from logged propensities. Honest
  limit: the rules are deterministic, so rule-only logs cannot score arms the rules never pick. A real
  estimate needs a small randomised share (step 4 below).
- **Simulators:** `backend/src/scripts/ktSim.ts` (`kt-sim.yml`, hidden learners whose rightness comes
  from code) can add a condition "bandit on". `lms-roleplay-sim.yml` (`rolePlaySim.ts`) checks replies
  still read well; `tutor-subject-eval.yml` (`npm run eval:subjects`) checks retrieval is unaffected.
- **Gate to leave shadow (Mohamed's go):** in ktSim the bandit is at least as good as the rules on
  learning gain, no guardrail broken in any log, and shadow agreement is sensible (not 100%, not near 0).

## 8. Tie to the panel work

- On lms-test today the floating panel creates sessions with no course or lesson (`AIAssistant.tsx`), so no objective,
  so `buildObjectiveContext` never runs and there is no method choice.
- `panelContext` (named-only switch in `engineV2.ts`, plan
  `/mnt/project-files/tutor-calm-chat/PANEL_LESSON_PLAN.md`) adds course and lesson, plus a
  `course_fallback` objective. Every panel session with a course then yields a method decision.
- That is far more decisions for the bandit. Log `objectiveResolution` as a context code so
  `course_fallback` sessions can be compared with lesson sessions.

## 9. Steps

1. **Shadow logging** (small): new `methodBandit` named-only switch in `engineV2.ts` (not in "all"),
   a pure picker module, the hook after the plan line, the new decision fields. Add `methodBandit` to
   `ENARA_ENGINE_V2` in `deploy/lms-test.flags.json`. Students see no change.
2. **Reward job** (small): fill rewards on logged decisions from turn markers and later reviews.
3. **Offline report** (medium): shadow stats, ktSim "bandit on" condition, roleplay and subject evals.
4. **Small live share, test schools only, after Mohamed's go** (small): e.g. 10-20% of soft decisions
   in SA-RIYADH-DEMO and SA-JEDDAH-WAAD (the only AI-on schools). Needs a per-school list name allowed
   by `deploy/lms-test/lib.mjs`.
5. **Review** with Mohamed: IPS estimate from the live share, guardrail logs. Widen, hold or remove.
6. Later: misconception rows as strong priors instead of hard rows; logistic Thompson. Each on its own go.

Rollback at any step: remove `methodBandit` from the switch list. The rules alone decide again.
