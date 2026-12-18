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

- **Outcome target, per learner:** each learner scores 90% or more on 90% of their released, graded
  assessments over a 12-week term. This is the yardstick the bandit is judged by. The short-term
  reward in section 3 is only the day-to-day signal that it learns from.
- **How it is measured:** released, graded assessments only (assignments a teacher released, Moodle
  quizzes that came back with grades). For each learner with at least 5 such assessments in the term:
  P = (assessments scored 90% or more) / (all their released graded assessments). The learner meets
  the target when P >= 0.9. Report the share of learners who meet it, plus their average score.
- **Compared how:** learners taught while the bandit picked, against learners taught by the rules
  alone, in the same schools and the same terms, so harder or easier tests don't skew the result.
- **Caveat:** this needs real students and a full term of graded work. lms-test has no real students,
  so shadow mode and ktSim can't measure it; they can only check the short-term reward. Teachers
  also set the tests, so a high pass rate can mean easier tests: that is why the average score is
  reported next to it.

## The algorithm (formulas)

Thompson sampling with a Beta posterior per method, shrunk toward similar learners.

1. **Allowed methods:** A(x) = methods that pass `usable()` and planner2's `allowedMain` for context x.
2. **Cluster:** c(x) = subject profile x age band x level band x lesson shape.
3. **Posterior for learner l and method a:**
   - prior from the rules: (a0, b0) = (8, 2) if the rules picked a, else (1, 2)
     (tuned from (4,2)/(1,1) after banditSim: with ~12 allowed methods the bandit disagreed with the rules ~88% of the time with no data)
   - cluster mean: m(c,a) = (S(c,a) + 1) / (S(c,a) + F(c,a) + 2)
   - learner's own count: n(l,a) = S(l,a) + F(l,a)
   - cluster weight, shrinking as the learner's own count grows, and never more than the cluster's own evidence:
     k(l,a) = min( k0 * n0 / (n0 + n(l,a)), n(c,a) ), with k0 = 10 and n0 = 10
     (no own data: the cluster counts like up to 10 answers; at 30 own answers, 2.5; an empty cluster adds nothing)
   - alpha(l,a) = a0 + k(l,a) * m(c,a) + S(l,a)
   - beta(l,a) = b0 + k(l,a) * (1 - m(c,a)) + F(l,a)
   - S and F are summed rewards r and (1 - r) from step 5, for that learner or cluster.
4. **Pick:** draw theta(a) ~ Beta(alpha(l,a), beta(l,a)) for each a in A(x); pick a* = argmax theta(a).
   Log each method's chance of being picked, pi(a), from about 1,000 draws (needed for step 7).
5. **Reward (section 3):** g_now = average over at most 2 items of (y - p_hat), where y = 1 if right
   with no hint and no answer released, and p_hat is the predicted chance of right (KT or recent rate).
   g_later = y_review - p_hat_review. Each g is between -1 and 1, but a Beta update needs a value
   between 0 and 1, so each part is mapped with (1 + g) / 2:
   r = 0.6 * (1 + g_now) / 2 + 0.4 * (1 + g_later) / 2, which is always between 0 and 1.
   If one part is missing, use the other alone. r = 0.5 means "as expected".
6. **Update:** alpha gains r and beta gains 1 - r, that is S(l,a*) += r and F(l,a*) += 1 - r;
   the same for the cluster c.
7. **Offline check (inverse propensity):** V(new) = (1/N) * sum over logged decisions t of
   r(t) * [new policy picks a(t)] / pi(t)(a(t)).
8. **Success target:** P(l) as above; meets if P(l) >= 0.9 with n >= 5 graded assessments in 12 weeks.

The numbers (8,2), (1,2), k0 = 10, n0 = 10, 60/40 and 1,000 draws are starting values to tune in the offline report.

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

## Offline report

Built Dec 18, 2026 (steps 1-3 only, owner approved, shadow only on lms-test; students see no change). Step 4 (live share) is not
built: nothing lets the bandit's pick reach a student.

**What was built**
- `methodBandit` named-only switch (`engineV2.ts`, not in "all"); on lms-test in `ENARA_ENGINE_V2` (features[29]).
- Pure picker `backend/src/services/methodBandit.ts`: `SOFT_RULES`, `armsFor`, `clusterKey`, `contextCodes`, `posterior`, `pick`,
  `reward`, exactly as "The algorithm (formulas)" (priors (4,2)/(1,1), k0 = n0 = 10, Marsaglia-Tsang Beta draws with a seeded RNG,
  1,000 draws for the pick chances, 60/40 reward). `armsFor` uses `usableFor` exported from `pedagogyPolicy.ts`, the same gate
  `planWithTrace` uses.
- Shadow hook in `buildObjectiveContext` (new decision only): one `MethodBanditLog` row per soft decision. The plan the student gets
  is the rules' plan, unchanged.
- Reward job `methodBanditReward.ts` (`settleRewards`), run fire-and-forget at the start of the hook for that learner, and on demand
  with `POST /api/maintenance/method-bandit/settle` (one school, a limit).
- Read-only report `GET /api/maintenance/method-bandit/report[?institutionId=]`: logs, agreement rate, arm spread, logs per soft
  rule, reward status counts, mean reward per taught arm; no learner ids.
- Simulator `backend/src/scripts/banditSim.ts` (`npx tsx src/scripts/banditSim.ts --seed 1`): free, code only, made-up learners.
- Both new collections are erased with the learner (`studentErasure.ts`).

**Deviations from the plan**
- Logs go to a separate `MethodBanditLog` collection (`method_bandit_logs`), with per-school counts in `MethodBanditStat`
  (`method_bandit_stats`), instead of new fields on `PedagogicalDecision`. Each log row links to its decision by `decisionId`.
  This keeps decision rows unchanged while the switch is off and makes the shadow data easy to drop.
- The real ktSim "bandit on" condition is not run: ktSim calls a paid model. It waits for Mohamed's OK.
- Roleplay and subject evals are not run (paid model calls); the shadow hook changes no prompt, so they are unaffected.

**Judgment calls**
- Soft rules: M7d_WHAT_WORKED, M8_NOVICE_EXPLICIT, M9_APPLICATION_GAP, M10_BY_MASTERY, planner2's P2_TASK_CASE and P3_TASK_PROBLEM,
  and FALLBACK (the shape default). P1_L1_CONTRAST is treated as hard: it is a misconception row placed before M7a.
- Also no shadow row when planner2's switchMove changed the main method, or KT marked the target stuck.
- The rules' pick is always an arm (M10 picks without asking `usable()`). `prerequisite_remediation` is never an arm (M2 only).
- Immediate reward: the first reply carrying the new decisionId is skipped, because its verdict grades the answer to the item set
  before the new method was used; the next 1-2 graded replies on the target objective count. The later part reuses the decision's
  p_hat (no estimate at review time is stored). Stats are credited once, when a row is done, to the arm actually taught (the
  rules' pick in shadow mode).

**Simulator results (made-up learners, not real teaching effect)**, 200 learners x 30 decisions, seeds 1-3.
First run with the starting values (4,2)/(1,1) and k = k0*n0/(n0+n):

| Seed | Rules: share right | Bandit: share right | Best allowed arm | Bandit picked a non-rules arm |
|---|---|---|---|---|
| 1 | 0.541 | 0.564 | 0.819 | 0.88 |
| 2 | 0.470 | 0.494 | 0.751 | 0.88 |
| 3 | 0.497 | 0.540 | 0.799 | 0.89 |

That disagreed with the rules about 88% of the time even with no data: 12+ arms share the chance, and the cluster's
pseudo-counts at m = 0.5 diluted the rule prior. Tuned (18 Dec 2026): rule prior (8,2), other arms (1,2), and the cluster
weight capped at the cluster's own count, k = min(k0*n0/(n0+n), n_c), so an empty cluster adds nothing:

| Seed | Rules: share right | Bandit: share right | Best allowed arm | Bandit picked a non-rules arm (all / last third) |
|---|---|---|---|---|
| 1 | 0.541 | 0.552 | 0.819 | 0.55 / 0.62 |
| 2 | 0.470 | 0.482 | 0.751 | 0.56 / 0.62 |
| 3 | 0.497 | 0.518 | 0.799 | 0.56 / 0.63 |

No pick ever fell outside `armsFor`. Still to watch before any step 4:
- Arms are many more than "3-6": about 12 with planner2 (PPP allows most main methods) and about 15 without it.
- Both conditions are far below the best allowed arm (about 0.8), because 30 decisions per learner is little data for
  12+ arms. Real gains will come from pooling across similar learners over time, and need the live share to measure.
