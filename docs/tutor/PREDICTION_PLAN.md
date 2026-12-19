Dec 18, 2026. Mohamed approved building the code-only parts on lms-test (switch `prediction`). See "What is built" at the end.

# Plan: predict each learner's level per skill and outcome, and their next assessment score

**Mohamed's ask:** predict each learner's level per skill and per learning outcome, to serve his
outcomes. The next-assessment prediction is a **score with a range**, not a chance of passing a fixed
90% bar: "A strong student may get 99, a weak one 55."

## Words used here

- **Skill** = one ENARA `LearningObjective`. Knowledge tracing (KT) already tracks one state per
  learner and objective (`kt_mastery_state.skill_id` is the objective id).
- **Outcome** = a group of skills a school reports on: an official NAFS outcome (e.g. `6-4-3-3-1`), a
  spec-table topic group, or a school's own outcome. With no group, the skill is its own outcome.

## 1. Core: level per skill and per outcome

KT today (`backend/src/services/kt/`) is Bayesian knowledge tracing with forgetting: per skill it keeps
P(L) = `p_mastery`, plus `l0`, half-life `H`, `last_evidence_at` and `evidence_count` (guess G from the
item format, slip S, learning T scaled by prerequisites; parameters `kt-v1`).

**Skill level at date t** (KT's own forget step):
- p_s(t) = l0_s + (p_s - l0_s) * 2^(-(t - last_s) / H_s)
- Range: KT gives a point value, so we wrap it in a Beta whose strength grows with evidence:
  p_s(t) ~ Beta(p * m_s, (1 - p) * m_s), m_s = 2 + min(n_s, 20), n_s = evidence count.
  The 80% range is the 10th to 90th percentile. Coverage (section 5) checks this is honest.
- Where KT is off: the same with `StudentObjectiveMastery.masteryEstimate` and its evidence count.
  No evidence at all: the class mean for that skill with m = 2 (a wide range), marked "no evidence".

**Outcome level:**
- M_O(t) = sum over skills s in O of w_Os * p_s(t), with the weights w_Os summing to 1.
- Range: from the same draws as the skills (draw every p_s, compute M_O, take the 10th-90th percentile).
- Weights, first that exists: a teacher's weight; the spec table's topic weight (`sa_specs.topics`);
  the share of the outcome's tagged items that test the skill; equal weights.
- No mapping: an objective in no outcome is its own outcome. An outcome with no linked skill shows
  "not mapped", never a guess (as in `objectiveLinks.ts`: only links a person made count).

## 2. Next-assessment score, from the items it covers

For assessment A taken at date t_A, each item i has points pts_i, skills K(i) (the question's
`objectiveIds`, or a rubric criterion's `objectiveIds` for that criterion's points), author difficulty
d_i (1-5) and format guess G_i (KT's `guessFor`: 1/options for multiple choice, 0.02 free response).

**Chance the learner gets item i right:**
- theta_i = average over s in K(i) of logit(p_s(t_A))   (the learner's skill state on the item)
- q_i = G_i + (1 - G_i) * sigmoid(beta * theta_i + alpha - b_i)
- b_i = item difficulty. Start: b_i = 0.75 * (d_i - 3), so 1 = easy (-1.5) and 5 = hard (+1.5).
  With data: fitted per school, shrunk toward that start (section 4b).
- With alpha = 0, beta = 1 and b_i = 0 this is close to KT's own answer model, p(1 - S) + (1 - p)G.
- Item with no skill: q_i = the learner's smoothed right rate on that kind of assessment, wide range.

**Expected score:**
- E[X_A] = sum over items i of pts_i * q_i;  predicted percent = 100 * E[X_A] / sum of pts_i.

**Range, by simulation (M = 2,000 draws):**
1. Draw every skill's p_s from its Beta (one draw per skill, shared by all its items, so related items
   move together).
2. Compute every q_i, then the item's points: y_i ~ Bernoulli(q_i) * pts_i for 1-point items,
   Binomial(pts_i, q_i) for multi-point and rubric items.
3. Score_m = sum of points. Prediction = mean of Score_m. 80% range = 10th and 90th percentile.

A teacher reads "Predicted 78% (66-88%)"; a strong learner might read 97% (93-99%).

**When the test is not written yet:** build a stand-in from the spec table (topic weights x total
items, difficulty 3), or copy the item mix of the class's last assessment of the same kind. Labelled
"estimated from the plan".

## 3. Inputs (codes only)

- KT state and ledger (`kt_mastery_state`, `kt_ledger`): P(L), l0, H, dates, counts.
- Graded attempts (`AssessmentAttempt`): per question right/wrong, points, criterion points, released only.
- Assessment structure: question ids, `objectiveIds`, points, difficulty, type, option count.
- workOn errors (`ErrorToWorkOn`): open count and codes per objective.
- Mastery records (`StudentObjectiveMastery`) where KT is off.
- Never learner or tutor text. Data and fitted values stay per school (no pooling without Mohamed's
  decision). Prediction rows are erased with the learner (`studentErasure.ts`).

## 4. Model options

- **(a) Aggregate KT directly.** alpha = 0, beta = 1, b_i from author difficulty. No training, works on
  day one. Weak points: KT's P(L) was never checked against real grades, and author difficulty is a
  guess, so scores may be biased and ranges too narrow.
- **(b) Light calibration layer on top.** Per school, a logistic regression on real graded answers:
  logit(P(right)) = alpha + beta * theta_i - b_i + gamma * openErrors_s(capped at 3),
  with b_i shrunk toward 0.75 * (d_i - 3) (strength like 20 answers), refit weekly.
  A one-parameter IRT model with KT as the ability. Needs a few hundred graded answers per school.
- **Recommendation:** start with (a) in shadow, logging predictions from day one (it is (b)'s input
  anyway). Turn on (b) per school once it has the data and beats (a) on the held-out check. Teachers
  see whichever wins. A logistic model with more features comes later only if both miss.

## 5. Calibration and evaluation

- **Held-out:** freeze each learner's prediction when the assessment is released, before any attempt.
  Score only assessments graded and released after that. Fit (b) on earlier assessments only.
- **Score MAE:** mean of |actual percent - predicted percent|, plus bias (mean signed error).
- **Interval coverage:** about 80% of real scores fall inside the 80% range (aim 75-85%). If too low,
  widen per school: half-width = max(simulated half-width, 80th percentile of past |errors|).
- **Per-outcome calibration:** group items by outcome, bin q_i into tenths, compare with the real right
  rate in each bin.
- **Baseline to beat:** the learner's average of their last 3 assessment scores.

## 6. Early warning to the teacher

- Each learner has a target: 90% by default (the 90/90 target), or one the teacher sets.
- **Heading below:** predicted score under the target. **Clearly below:** the top of the 80% range
  under the target.
- Which outcomes: points expected to be lost per outcome, sum over its items of pts_i * (1 - q_i).
  Show the top 2-3 outcomes, with their level and range.
- Before each assessment the teacher sees, per class: learner, predicted score and range, weak outcomes.
- The tutor then focuses on those outcomes: their skills go to the top of the learner's workOn list and
  into KT's review slots (`spacedReview`, `reviewFirst`), within today's caps.

## 7. How it feeds the bandit

- The bandit's reward (METHOD_BANDIT_PLAN.md) is r = 0.6 * (1 + g_now)/2 + 0.4 * (1 + g_later)/2 with
  g = y - p_hat. p_hat is q_i above, for the tutor's check item on the target skill.
- One function serves both, so "right minus expected" means the same thing everywhere. Where KT is off,
  the bandit keeps its recent-rate fallback.

## 8. Measuring the 90/90 target

- Target: each learner scores 90% or more on 90% of their released graded assessments over 12 weeks
  (at least 5 assessments). P_l = (results at 90% or more) / (all released graded results).
- On track: P_l so far is 0.9 or more, and the next predicted score is 90% or more.
- Projected end-of-term count: results so far plus, for each assessment left, the share of simulation
  draws at 90% or more. This share is used only inside the count, never shown as the learner's prediction.
- Report the share of learners on track and their average predicted score, per class and school.

## 9. Mapping data today

**Exists:**
- Questions: `objectiveIds`, `difficulty` (1-5, author-set), `points`; rubric criteria `objectiveIds`.
  Only links a person made count; answers become KT evidence per linked objective.
- Objectives: `prerequisites`, `lessonIds`, `curriculumCodes` (`SA-MOE` codes are ENARA lesson codes,
  not official outcome codes).
- Spec tables (`sa_specs`): objectives x Bloom levels with weights and total items.
- NAFS: 149 official outcomes with 533 indicators; `SaNafsItem.outcome` links each practice item to an
  outcome; `readiness` gives percent right per branch, sub-branch and outcome (80/60 lines), with no prediction.
- Item bank: `objective_code`, `skill_codes`, `difficulty`, and `stats.p_value` / `discrimination` fields.
- Moodle quizzes: the teacher maps a quiz (or a question slot) to one objective.

**Missing:**
- No skill-to-outcome layer: nothing links ENARA objectives to NAFS outcomes (NAFS practice tests are
  built with `objectiveIds: []`, so they never reach KT), and there are no weights.
- Unknown share of questions with `objectiveIds` per school (needs a read-only count on the database).
- No measured item difficulty: no code fills the bank's `p_value`, and KT does not use difficulty.
- No stored prediction or per-learner target.

## 10. KT runs in 2 schools only

- `KT_ENGINE=shadow` on lms-test, with `KT_ENGINE_ON_SCHOOLS=LT-SCHOOL-A,SA-RIYADH-DEMO`. In shadow
  schools KT state is still computed but not used in teaching (test.enara.app has none). So predictions
  can run in shadow in every lms-test school, without changing teaching.
- Extend per school: backfill (`kt/backfill.ts`), check its predictions in shadow, then add the school
  to `KT_ENGINE_ON_SCHOOLS`. One school at a time, each on Mohamed's go.

## 11. Steps (each small, each on Mohamed's go)

1. Read-only mapping report per school: share of questions with objectives, objectives with KT state,
   NAFS items per outcome. Small.
2. Pure predictor module (option a) with unit tests: skill range, outcome roll-up, item q_i, simulation. Small.
3. Shadow logging behind a new named switch: freeze a prediction per learner when an assessment is
   released. Codes only; nobody sees it. Small.
4. Evaluation report on held-out assessments: MAE, bias, coverage, per-outcome calibration, baseline. Small.
5. Outcome layer: link NAFS outcomes and spec topics to objectives (teacher screen), with weights. Medium.
6. Option (b) per school once there is enough data; keep it only if it beats (a). Medium.
7. Teacher early-warning view on lms-test schools, then tutor focus on weak outcomes. Medium.
8. Bandit uses the shared p_hat function (still shadow). Small.
9. Extend KT and predictions to more schools, one at a time.

Rollback at any step: switch off the named switch. Teaching and the bandit go back to today's behaviour.

## What is built (Dec 18, 2026, branch `claude/tutor-lms-prediction`, switch `prediction`, lms-test only)

Option (a): KT aggregated directly, with the item chance from the boosted trees or the Eedi blend (below). No training here, no AI calls, no spending.
The tutor and what students see do not change. Switch off = every route answers 409 and nothing is frozen.

**Fallback item chance = the Eedi blend (model `pred-blend-v2`, replaces section 2's q_i; used when the trees cannot be, see below).** Mohamed's condition: prediction goes live only if
it beats each learner's running accuracy. The offline Eedi check (`docs/tutor/EEDI_SIM_REPORT.md`) found this blend wins
(AUC 0.784 vs 0.718, quiz MAE 21.2 vs 22.1 points, 80% range coverage 84%), so the live prediction now uses the same formula:
- logit(q_i) = -0.72 + 0.44 logit(P_KT) + 0.93 logit(qa_i) + 0.71 logit(run), every p clipped to [0.01, 0.99] first.
- P_KT = mean over the item's skills of P(L)(1 - S) + (1 - P(L)) G: P(L) decayed as before, S the skill's slip (default 0.1), G the
  skill's guess if set, else the format's (capped at 1 - S). An item with no skill drops this term (same other weights).
- qa_i = the question's (or rubric criterion's) right rate on this assessment's earlier released attempts in the same school,
  (right + 5 g) / (n + 5). One read of at most 2,000 attempts, newest first; no history = g.
- run = the learner's right rate on their last 10 released attempts, (right + 2 g) / (n + 2); no answers = g.
- g = the school's right rate on its last 1,000 released attempts, pulled toward 0.64 (Eedi's share right) with weight 20.
- The author-difficulty term b_i is removed: the question's right rate replaces it.
- 80% range: the same 2,000 seeded draws; each draw's per-skill level feeds every item's KT term, then each item's points.
- Weights and priors are named constants in `predictMath.ts` (`BLEND`), overridable in tests. Not yet checked on ENARA data: the
  Eedi weights were fitted with Eedi-fitted KT settings, while live KT uses ENARA's settings. The calibration report shows whether
  the blend beats the running-accuracy baseline on real released results.

**Score model = boosted trees (model `pred-gbdt-v1`), the blend as fallback (Dec 18, Mohamed's go; draft, free, no AI).** The
trees were trained offline on Eedi (`backend/src/scripts/eediSim.ts` on the Eedi branch: AUC 0.798, quiz MAE 20.5 points on Eedi
test students) and copied to `backend/src/services/prediction/eedi_gbdt_v1.json` (150 trees, depth 5, 15 features).
Inference is `gbdt.ts` (pure): P(right) = sigmoid(base + sum of the leaves reached); features are rounded to float32 before each
comparison, as in training. Unit tests reproduce the offline code's scores for fixed feature vectors.
- **When:** every scored unit has a linked skill and the model file loads. Otherwise the blend predicts, and the row and the
  teacher view say why (`fallbackReason`: `unit_without_skill`, `model_unavailable`). Live KT settings are not changed.
- **Features**, frozen at the attempt's start (the teacher view: at the assessment's opening), from the learner's last 50 released
  attempts (one capped read, shared with the blend's running term) and g0 = 0.643 (Eedi's prior, from the JSON):
  KT P(right) for the unit's skills (live ENARA KT, decayed; mean over skills); the unit's right rate over other learners' earlier
  released attempts on this assessment in the school, (r + 5 g0)/(n + 5), and ln(1 + n) (the learner's own answers left out);
  the learner's running rate (r + 2 g0)/(n + 2) and ln(1 + n); the same on the unit's skill and on its topic; last 5/10/20
  (r + g0)/(m + 1); ln(1 + hours) since the last answer on the skill and on anything (-1 if none); answer streak (+-20).
  Partial credit counts its share of points (right in the streak at 0.5 or more). An answer's time is its attempt's submit time.
- **Mapping:** skill = the question's (or rubric criterion's) `objectiveIds`; the skills of earlier answers come from their
  attempt's assessment version (at most 200 versions read). Topic = the objective's outcome codes in the outcome map when it has
  active links, else its curriculum subject (`subjectId`, else curriculum key + `subjectKey`, else the curriculum). A unit with
  several skills counts earlier answers on any of them.
- **Point and range:** the median of 2,000 seeded draws (mean kept). In each draw one shared shift u ~ Normal(0, sigma^2) is
  added to every unit's logit, then each unit's points are drawn. sigma = the JSON's `rangeShift` (a number, `{sigma}`, or a
  table `byHistory`/`buckets` of `{minAnswers, maxAnswers, sigma}` by the learner's earlier answers); until that field exists,
  the named default 0.5 (`DEFAULT_RANGE_SHIFT_SIGMA`), a placeholder that must be replaced by the fitted value.
- **Calibration rows** store the model, mean and median, sigma, the blend's prediction on the same attempt (`alt`), each unit's
  tree q, blend q and its 15 feature values, and the learner-level values. The report adds `byModel` (MAE, bias, coverage per
  model) and `paired` (both models and the running-accuracy baseline on the same rows, and per-answer AUC of each).
- **Not checked on ENARA data:** the KT input was trained on Eedi-fitted KT settings, so with ENARA's live settings it is shifted;
  on synthetic inputs it barely moves the trees' answer, while the question's right rate dominates. Counts on ENARA start small
  (Eedi's question counts covered all training students). The report shows whether the trees beat the blend and running accuracy.

| Step | Status |
|---|---|
| 1. Mapping report per school | Not built |
| 2. Pure predictor module | **Built**: `backend/src/services/prediction/predictMath.ts` (skill range, item q_i by the Eedi blend, 2,000-draw score and 80% range, outcome roll-up, early warning, MAE/coverage/AUC), unit tests in `backend/test/prediction.test.ts` |
| 3. Shadow logging | **Built**, frozen at submit instead of at release: after the attempt is claimed and before its answers become KT evidence (both submit paths), the levels decayed to the attempt's start; one append-only row per attempt in `prediction_calibration` (each unit's q, qa and P_KT, the learner's running rate and the school's g), erased with the learner |
| 4. Evaluation report | **Built**: maintenance `GET /prediction/report?institutionId=&modelVersion=`: MAE, bias, 80%-range coverage overall, per assessment and per skill (each skill's items as a sub-score), and two baselines on the same rows: the last-3-scores MAE and the running-accuracy MAE and bias (the Eedi check's best baseline). Per answer (1-point right/wrong units): AUC of the frozen q against the running rate. Row counts per model version. The actual score is read from the released attempt when the report runs. Per-outcome calibration bins: not built |
| 5. Outcome layer | Read only: outcome levels use the outcome map's `objective_outcome_links` (separate PR), read by collection name; missing or empty = no roll-up. Weights = the link's weight, normalised per outcome. No teacher screen here |
| 6. Option (b) per school | Not built (needs data and fitting) |
| 7. Teacher early-warning view | **Built** (read-only): `GET /api/learning/classes/:classId/predictions` (class-insights guard and school switches) and a "Predicted scores" panel on the Class insights page. No notifications. Tutor focus on weak outcomes: not built |
| 8. Bandit uses the shared p_hat | Not built (`blendP` in predictMath.ts, or `gbdtProb` in gbdt.ts, is the function to share) |
| 9. More schools | Not built |

Differences from the plan, kept small on purpose:
- A skill with no evidence uses the class mean (m = 2) in the teacher view; the frozen prediction uses the skill's L0 (m = 2), so a
  submit reads only the learner's own rows.
- "Test not written yet" (stand-in from the spec table) is not built: with no released assignment the view shows levels only.
- The predicted assessment is the class's next published assignment not yet due, else the most recent one (`?assignmentId=` picks one).
- 90/90 projection (section 8): not built. `shareAtTarget` is computed but never shown.
- The models DKT/SAKT and anything needing training are out of scope.
