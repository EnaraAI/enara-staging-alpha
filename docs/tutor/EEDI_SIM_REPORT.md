# Eedi offline check of our knowledge-tracing engine

Generated 2026-12-19T07:13:48.269Z. Free, CPU only: no neural model, no paid service, no GPU; every model is fitted on training students inside the script (grid search, logistic regression, small boosted trees in plain TypeScript). Script: `backend/src/scripts/eediSim.ts` (+ `eediGbdt.ts`); raw numbers: `eedi_sim_metrics.json`. Run time 74 min.

## Noise floor (read this first)

- A quiz score is a few right/wrong answers, so it is noisy even when we know each question's true chance. If our per-question probabilities were exactly right, a perfect predictor would still miss the quiz score by **16.9 points** on average (the noise floor; 14.8 if it predicts the most likely middle score instead of the average).
- Best model now: Cold start: boosted trees, median score, **17.4 points** MAE, so **0.5 points above the floor**. The earlier best (Our KT, fitted + difficulty) is 21.2, 4.3 above the floor.
- In squared terms, noise is about 65% of the best model's error (noise 23.0 points RMS of 28.6 RMS). The part a better model could still remove is about 16.9 points RMS.
- Quiz length: median 7 questions (10th-90th percentile 1-10, mean 6.5). Short quizzes are the main reason the floor is high: with the same per-question noise, a 20-question test would have a floor of 7.4 points and a 40-question test 5.2.
- Model-free check (split-half: each attempt's questions split at random into two halves, which share the student and the moment): noise 17.5 points RMS against the model's 17.8, which implies a floor of about 13.4 points. Split-half reliability of a quiz score (Spearman-Brown) 0.69.
- Parallel quiz check: on 343,791 attempts that follow another quiz of the same student within 7 days, the previous score misses by 26.3 points (boosted trees 21.1, direct model 18.7 on the same attempts); different quizzes differ in difficulty, so this is not a floor.

| Questions per attempt | Attempts | Share | Floor, points | Floor, split-half | Boosted trees MAE | Direct model MAE | Our KT, fitted + difficulty MAE |
|---|---|---|---|---|---|---|---|
| 1-4 | 152,916 | 33% | 27.1 | 19.5 | 28.4 | 23.2 | 30.0 |
| 5-9 | 240,714 | 52% | 12.4 | 12.4 | 16.6 | 16.2 | 17.2 |
| 10-14 | 50,531 | 11% | 10.0 | 10.1 | 15.0 | 14.9 | 15.6 |
| 15-19 | 12,226 | 3% | 8.0 | 8.1 | 13.7 | 13.6 | 14.4 |
| 20+ | 4,338 | 1% | 6.7 | 6.9 | 12.9 | 12.7 | 14.0 |

Same per-question noise, other test lengths (each attempt's probabilities resampled to that many questions):

| Questions | 5 | 10 | 15 | 20 | 40 |
|---|---|---|---|---|---|
| Floor, points | 14.9 | 10.5 | 8.5 | 7.4 | 5.2 |

How: per test attempt, S = 100 x share right with independent answers at the boosted trees' per-question probabilities (frozen at the quiz start); floor = E|S - E S|, exact by DP over the number right (Poisson-binomial). With the KT fitted + difficulty probabilities the floor is 17.2.

## Improvements

This round tried six ideas, each measured on test students with everything frozen at the test start, fitted on training students only (the old models stay in every table below, so the change is visible): (1) ability ratings and decay (an ability-adjusted question easiness from training students, online Elo-style ratings overall / per topic / per skill and the P(right) they expect, accuracies decayed by answers and by days, a difficulty-adjusted residual, PFA counts per skill); (2) test-level features (the test's mean easiness and spread, recent quiz scores, accuracy trend, how many of the test's skills the student has practised); (3) a direct test-score model trained on built tests and quiz attempts of training students, stacking the per-answer models with those features (boosted trees, median and 10th/90th percentile, 80% range by split conformal on held-out training students); (4) a small search over tree settings; (5) ASSISTments: its richer columns of earlier answers (hints, first action, bottom hint, attempts, first-response time) and a range from a quantile model of the score; (6) the noise floor recomputed per test kind; (7) cold start for students with little history: class features from the other students of the class (Eedi GroupId; ASSISTments student_class_id and school_id), only their answers before the test start, and the student's own accuracy shrunk toward the class's (rows at the end of the table, by the student's earlier answers).

Error = mean absolute error in points; in brackets the gap above the limit (old floor for both, so the gaps compare). Limit = noise floor of that test kind (from the old boosted trees' per-question probabilities; in brackets from the improved trees'). Simple guess = the student's running accuracy. Coverage target 78-82%.

| Test kind | Error, old best -> new best | Limit | Simple guess | 80% range coverage, old -> new |
|---|---|---|---|---|
| Built 20-question tests (57,733) | 12.0 -> 11.4 (gap 4.7 -> 4.1) | 7.3 (7.3) | 13.4 | 81% -> 80% |
| Built 40-question tests (12,474) | 10.7 -> 10.0 (gap 5.5 -> 4.8) | 5.2 | 11.9 | 82% -> 81% |
| Real Eedi quizzes, 20+ questions (4,338) | 12.7 -> 12.3 (gap 6.1 -> 5.6) | 6.7 (6.6) | 14.0 | 82% -> 82% |
| All Eedi quizzes (median 7 questions) (460,725) | 18.2 -> 17.7 (gap 1.3 -> 0.8) | 16.9 (16.7) | 22.1 | 81% -> 83% |
| ASSISTments, 20+ problems, strictly frozen (178) | 19.3 -> 18.6 (gap 12.4 -> 11.6) | 7.0 | 26.3 | 74% -> 84% |
| ASSISTments, 20+ problems, told the length bucket (178) | 19.3 -> 15.7 (gap 12.4 -> 8.7) | 7.0 | 26.3 | 74% -> 76% |
| ASSISTments, 40+ problems, strictly frozen (17) | 20.5 -> 19.7 (gap 15.8 -> 15.0) | 4.7 (4.7) | 33.2 | 71% -> 76% |
| ASSISTments, 40+ problems, told the length bucket (17) | 20.5 -> 17.7 (gap 15.8 -> 13.0) | 4.7 (4.7) | 33.2 | 71% -> 71% |
| **Cold start, by the student's earlier answers: error before -> after the class features** | | | | |
| Built 20-question tests, 0-19 earlier answers (10,528) | 13.5 -> 12.7 (gap 6.1 -> 5.3) | 7.4 | 16.0 | 80% -> 79% |
| Built 20-question tests, 20-99 earlier answers (21,357) | 11.5 -> 11.1 (gap 4.2 -> 3.8) | 7.3 | 13.1 | 80% -> 80% |
| Built 20-question tests, 100+ earlier answers (25,848) | 10.6 -> 10.4 (gap 3.3 -> 3.1) | 7.3 | 12.6 | 80% -> 80% |
| Built 40-question tests, 0-19 earlier answers (2,670) | 12.3 -> 11.5 (gap 7.1 -> 6.2) | 5.2 | 14.8 | 80% -> 80% |
| Built 40-question tests, 20-99 earlier answers (4,092) | 10.0 -> 9.6 (gap 4.8 -> 4.5) | 5.2 | 11.3 | 82% -> 82% |
| Built 40-question tests, 100+ earlier answers (5,712) | 8.9 -> 8.8 (gap 3.7 -> 3.6) | 5.2 | 11.0 | 81% -> 81% |
| All Eedi quizzes, 0-19 earlier answers (49,812) | 17.8 -> 17.1 (gap 3.3 -> 2.5) | 14.6 | 21.1 | 82% -> 82% |
| All Eedi quizzes, 20-99 earlier answers (189,431) | 17.3 -> 17.0 (gap 1.7 -> 1.3) | 15.6 | 20.7 | 82% -> 83% |
| All Eedi quizzes, 100+ earlier answers (221,482) | 18.0 -> 17.8 (gap -0.5 -> -0.6) | 18.4 | 23.5 | 84% -> 84% |
| First quiz attempt, no earlier answer (23,897) | 19.5 -> 18.2 (gap 6.3 -> 5.0) | 13.2 | 23.1 | 71% -> 75% |
| ASSISTments, 20+ problems, 0-19 earlier answers (strictly frozen) (50) | 22.3 -> 22.5 (gap 15.3 -> 15.5) | 7.0 | 30.8 | 88% -> 86% |
| ASSISTments, 20+ problems, 20-99 earlier answers (strictly frozen) (66) | 17.3 -> 16.5 (gap 10.5 -> 9.7) | 6.8 | 27.0 | 79% -> 86% |
| ASSISTments, 20+ problems, 100+ earlier answers (strictly frozen) (62) | 16.9 -> 17.9 (gap 9.9 -> 10.8) | 7.1 | 21.9 | 85% -> 89% |

Old best / new best model per row: Built 20-question tests: New: boosted trees, median score / Improved: direct test-score model; Built 40-question tests: New: boosted trees, median score / Improved: direct test-score model; Real Eedi quizzes, 20+ questions: New: direct quiz-score model / Improved: direct test-score model; All Eedi quizzes (median 7 questions): New: boosted trees, median score / Improved: boosted trees, median score; ASSISTments, 20+ problems, strictly frozen: New: boosted trees / Improved: boosted trees (ratings, decay, tuned); ASSISTments, 20+ problems, told the length bucket: New: boosted trees / Improved: direct assignment-score model (fitted on 10+ assignments, told the length bucket, like the old residual range); ASSISTments, 40+ problems, strictly frozen: New: boosted trees / Improved: boosted trees, median score; ASSISTments, 40+ problems, told the length bucket: New: boosted trees / Improved: direct assignment-score model (fitted on 10+ assignments, told the length bucket, like the old residual range). Old range: shared shift or residual quantiles (the best old range, section "Range fix"); new range: the direct model's 80% range (split conformal).

Cold-start rows: error of the best improved model (no class features) -> the best cold-start model (the same models refitted with the class features: classmates' answers strictly before the test start, the student left out); limit and simple guess (running accuracy; for first attempts the prior accuracy) for that group; coverage of Improved: direct test-score model -> Cold start: direct test-score model, Improved: boosted trees, median score -> Cold start: boosted trees, median score, Improved: direct assignment-score model, strictly frozen (fitted on all assignments, not told the length) -> Cold start: direct assignment-score model, strictly frozen. Best models per row: Built 20-question tests, 0-19 earlier answers: Improved: direct test-score model -> Cold start: direct test-score model; Built 20-question tests, 20-99 earlier answers: Improved: direct test-score model -> Cold start: direct test-score model; Built 20-question tests, 100+ earlier answers: Improved: direct test-score model -> Cold start: direct test-score model; Built 40-question tests, 0-19 earlier answers: Improved: direct test-score model -> Cold start: direct test-score model; Built 40-question tests, 20-99 earlier answers: Improved: direct test-score model -> Cold start: direct test-score model; Built 40-question tests, 100+ earlier answers: Improved: direct test-score model -> Cold start: direct test-score model; All Eedi quizzes, 0-19 earlier answers: Improved: boosted trees, median score -> Cold start: boosted trees, median score; All Eedi quizzes, 20-99 earlier answers: Improved: boosted trees, median score -> Cold start: boosted trees, median score; All Eedi quizzes, 100+ earlier answers: Improved: boosted trees, median score -> Cold start: boosted trees, median score; First quiz attempt, no earlier answer: Improved: boosted trees, median score -> Cold start: boosted trees, median score; ASSISTments, 20+ problems, 0-19 earlier answers (strictly frozen): Improved: boosted trees (ratings, decay, tuned) -> Cold start: boosted trees (+ class features); ASSISTments, 20+ problems, 20-99 earlier answers (strictly frozen): Improved: boosted trees (ratings, decay, tuned) -> Cold start: boosted trees (+ class features); ASSISTments, 20+ problems, 100+ earlier answers (strictly frozen): Improved: boosted trees (ratings, decay, tuned) -> Cold start: direct assignment-score model, strictly frozen.

### Which ideas helped, and by how much

- Next answer, held-out training students (log-loss of the settings search on 400,000 rows, lower is better): old features and settings 0.505; settings search alone (idea 4) 0.505 (+0.0001); improvement features alone (idea 1) 0.498 (-0.0072); both 0.498 (-0.0073). Best settings: depth 8, min leaf 1000, L2 5.
- Next answer, test students: AUC 0.804 -> 0.810, log-loss 0.510 -> 0.503 (old boosted trees -> improved: better); live-feature trees AUC 0.798 -> 0.808, log-loss 0.515 -> 0.506 (better).
- Built 20-question tests, test students (MAE): old trees, median 12.0 -> improved trees, median (ideas 1, 4) 11.5 (-0.5) -> direct test model (ideas 2, 3) 11.4 (-0.1).
- Built 40-question tests, test students (MAE): old trees, median 10.7 -> improved trees, median (ideas 1, 4) 10.3 (-0.4) -> direct test model (ideas 2, 3) 10.0 (-0.3).
- Real Eedi quizzes with 20+ questions (MAE): old trees, median 12.8 -> old direct quiz model 12.7 (-0.1) -> improved trees, median 12.5 (-0.3) -> direct test model 12.3 (-0.2).
- ASSISTments 20+ problems (MAE): old trees, median 19.4 -> improved trees, median (ideas 1, 4, 5) 18.7 (-0.7) -> direct model, strictly frozen (all assignments, length not told) 22.9 (+4.2) -> direct model fitted on 10+ assignments, told the length bucket 15.7 (-7.3).
- ASSISTments 40+ problems (MAE): old trees, median 20.6 -> improved trees, median (ideas 1, 4, 5) 19.7 (-0.9) -> direct model, strictly frozen (all assignments, length not told) 23.2 (+3.5) -> direct model fitted on 10+ assignments, told the length bucket 17.7 (-5.4).
- ASSISTments caution: a skill builder stops when the student masters the skill, so its length is known only at the end and long assignments are mostly the students who struggled. The old residual range was already fitted on 10+ assignments by length bucket (20-39 / 40+); the direct model "fitted on 10+ assignments, told the length bucket" uses that knowledge the same way, on its point too, so read its row as the same selected, hard case. The "strictly frozen" model is fitted on every training assignment and not told the length: it is the fair frozen-at-the-start number.
- The direct built-test model uses most (share of split gain): new trees: mean P(correct) 64%, new trees: median score 17%, old trees: mean P(correct) 4%, new live-feature trees: mean P(correct) 1%, decayed accuracy (50 answers) 1%.
- Improvement features among the improved trees' top 12 (share of split gain): rating expected P(correct) 80%, question easiness (ability-adjusted, train) 1%, ability rating (topic) 1%, difficulty-adjusted residual (30-answer half-life) 1%, hours since last answer in topic 1%.
- 80% ranges: Built 20-question tests 81% -> 80% (width 35.0 -> 36.8 points); Built 40-question tests 82% -> 81% (width 34.2 -> 33.0 points); Real Eedi quizzes, 20+ questions 82% -> 82% (width 40.0 -> 74.8 points); All Eedi quizzes (median 7 questions) 81% -> 83% (width 35.0 -> 89.1 points); ASSISTments, 20+ problems, strictly frozen 74% -> 84% (width 47.5 -> 73.0 points); ASSISTments, 20+ problems, told the length bucket 74% -> 76% (width 47.5 -> 47.3 points); ASSISTments, 40+ problems, strictly frozen 71% -> 76% (width 46.5 -> 71.5 points); ASSISTments, 40+ problems, told the length bucket 71% -> 71% (width 46.5 -> 43.4 points).
- ASSISTments ranges, 20+ problems: shared shift 68%, residual quantiles 74%, direct model (10+, length bucket) with conformal step 76%, the same with residuals by predicted score 75%, strictly frozen direct model 84%.
- Strugglers (20+ problems, real score under 40, 56): mean error old trees median +18.6 -> direct model (10+, length bucket) +17.6 points, strictly frozen direct model +32.3 (+ = predicted too high); coverage 68% (old residual quantiles) / 66% (old shared shift) -> 71% (direct model, 10+, length bucket) / 71% (strictly frozen).
- Strugglers (20+ problems, running accuracy before it under 60%, 35): mean error old trees median -9.9 -> direct model (10+, length bucket) -5.0 points, strictly frozen direct model +2.7 (+ = predicted too high); coverage 69% (old residual quantiles) / 60% (old shared shift) -> 74% (direct model, 10+, length bucket) / 91% (strictly frozen).

### Plain takeaways (improvements)

- Built 20-question tests: error 12.0 -> 11.4 points (-0.6); the gap above the limit drops 4.7 -> 4.1 (12% of it closed). Keep the new model (Improved: direct test-score model).
  80% range: 81% -> 80% (in the 78-82% target).
- Built 40-question tests: error 10.7 -> 10.0 points (-0.7); the gap above the limit drops 5.5 -> 4.8 (13% of it closed). Keep the new model (Improved: direct test-score model).
  80% range: 82% -> 81% (in the 78-82% target).
- Real Eedi quizzes, 20+ questions: error 12.7 -> 12.3 points (-0.4); the gap above the limit drops 6.1 -> 5.6 (7% of it closed). Keep the new model (Improved: direct test-score model).
  80% range: 82% -> 82% (outside the 78-82% target; the old range was in it, so keep the old range here).
- All Eedi quizzes (median 7 questions): error 18.2 -> 17.7 points (-0.5); the gap above the limit drops 1.3 -> 0.8 (36% of it closed). Keep the new model (Improved: boosted trees, median score).
  80% range: 81% -> 83% (outside the 78-82% target; the old range was in it, so keep the old range here).
- ASSISTments, 20+ problems, strictly frozen: error 19.3 -> 18.6 points (-0.7); the gap above the limit drops 12.4 -> 11.6 (6% of it closed). Keep the new model (Improved: boosted trees (ratings, decay, tuned)).
  80% range: 74% -> 84% (outside the 78-82% target).
- ASSISTments, 20+ problems, told the length bucket: error 19.3 -> 15.7 points (-3.7); the gap above the limit drops 12.4 -> 8.7 (30% of it closed). Keep the new model (Improved: direct assignment-score model (fitted on 10+ assignments, told the length bucket, like the old residual range)).
  80% range: 74% -> 76% (outside the 78-82% target).
- ASSISTments, 40+ problems, strictly frozen: error 20.5 -> 19.7 points (-0.8); the gap above the limit drops 15.8 -> 15.0 (5% of it closed). Keep the new model (Improved: boosted trees, median score).
  80% range: 71% -> 76% (outside the 78-82% target).
- ASSISTments, 40+ problems, told the length bucket: error 20.5 -> 17.7 points (-2.8); the gap above the limit drops 15.8 -> 13.0 (18% of it closed). Keep the new model (Improved: direct assignment-score model (fitted on 10+ assignments, told the length bucket, like the old residual range)).
  80% range: 71% -> 71% (outside the 78-82% target).

### Plain takeaways (cold start)

- Built 20-question tests, 0-19 earlier answers (10,528): class features help, 13.5 -> 12.7 points (-0.8; gap above the limit 6.1 -> 5.3, 13% of it closed); simple guess 16.0. 80% range 80% -> 79%.
- Built 20-question tests, 20-99 earlier answers (21,357): class features help, 11.5 -> 11.1 points (-0.4; gap above the limit 4.2 -> 3.8, 9% of it closed); simple guess 13.1. 80% range 80% -> 80%.
- Built 20-question tests, 100+ earlier answers (25,848): class features help, 10.6 -> 10.4 points (-0.1; gap above the limit 3.3 -> 3.1, 4% of it closed); simple guess 12.6. 80% range 80% -> 80%.
- Built 40-question tests, 0-19 earlier answers (2,670): class features help, 12.3 -> 11.5 points (-0.8; gap above the limit 7.1 -> 6.2, 12% of it closed); simple guess 14.8. 80% range 80% -> 80%.
- Built 40-question tests, 20-99 earlier answers (4,092): class features help, 10.0 -> 9.6 points (-0.3; gap above the limit 4.8 -> 4.5, 6% of it closed); simple guess 11.3. 80% range 82% -> 82%.
- Built 40-question tests, 100+ earlier answers (5,712): no real change (8.9 -> 8.8); simple guess 11.0. 80% range 81% -> 81%.
- All Eedi quizzes, 0-19 earlier answers (49,812): class features help, 17.8 -> 17.1 points (-0.7; gap above the limit 3.3 -> 2.5, 22% of it closed); simple guess 21.1. 80% range 82% -> 82%.
- All Eedi quizzes, 20-99 earlier answers (189,431): class features help, 17.3 -> 17.0 points (-0.3; gap above the limit 1.7 -> 1.3, 21% of it closed); simple guess 20.7. 80% range 82% -> 83%.
- All Eedi quizzes, 100+ earlier answers (221,482): class features help, 18.0 -> 17.8 points (-0.2; gap above the limit -0.5 -> -0.6); simple guess 23.5. 80% range 84% -> 84%.
- First quiz attempt, no earlier answer (23,897): class features help, 19.5 -> 18.2 points (-1.3; gap above the limit 6.3 -> 5.0, 21% of it closed); simple guess 23.1. 80% range 71% -> 75%.
- ASSISTments, 20+ problems, 0-19 earlier answers (strictly frozen) (50): worse with the class features (22.3 -> 22.5); keep the improved model here; simple guess 30.8. 80% range 88% -> 86%.
- ASSISTments, 20+ problems, 20-99 earlier answers (strictly frozen) (66): class features help, 17.3 -> 16.5 points (-0.8; gap above the limit 10.5 -> 9.7, 8% of it closed); simple guess 27.0. 80% range 79% -> 86%.
- ASSISTments, 20+ problems, 100+ earlier answers (strictly frozen) (62): worse with the class features (16.9 -> 17.9); keep the improved model here; simple guess 21.9. 80% range 85% -> 89%.
- First attempts: the class guess alone (classmates' earlier accuracy) 20.2 points against the global guess 23.1.
- ASSISTments next answer by history (log-loss, improved -> cold-start trees, class and school features): 0-19 (11,721 answers) 0.513 -> 0.506; 20-99 (16,175 answers) 0.514 -> 0.509; 100+ (17,983 answers) 0.506 -> 0.502; shrink k = 10 (overall), 10 (skill); class and school numbers only from other students' answers with a smaller order_id than the assignment start (brute-force check: class max difference 0, school 0).
- Next answer by history (log-loss, improved -> cold-start trees; live-feature trees in brackets): 0-19 (477,940 answers) 0.513 -> 0.504 (0.515 -> 0.505); 20-99 (1,409,170 answers) 0.506 -> 0.502 (0.508 -> 0.503); 100+ (1,311,892 answers) 0.497 -> 0.495 (0.500 -> 0.497).
- Class features among the top 15 inputs of the cold-start correction trees (share of their split gain): class skill accuracy (classmates) 19%, class mean ability rating (classmates) 3%, classmates seen 3%, class answers (classmates, earlier) 3%, class accuracy (classmates, earlier) 2%, class skill answers (classmates) 2%. Shrink weight k = 10 (overall), 10 (topic), fitted on training students.
- No leak: class numbers use only other students' answers strictly before the test start (Eedi DateAnswered), never the student's own; a brute-force check on 2000 sampled answers matched exactly (max difference 0). 11,838 classes, 15,867,850 answers with a class; index and rating pass 19s.
- Live export (`docs/tutor/eedi_gbdt_model.json`): replaced, because the improved live-feature trees replace it: held-out training students' log-loss 0.503 improved against 0.513 old (decided before any test student); on test students next-answer log-loss 0.506 against 0.515, built 20-question tests 11.9 against 12.4 points. Cold start: the cold-start live-feature trees (with the class features) take the export: held-out training students' log-loss 0.499 against 0.503 for the current choice; on test students next-answer log-loss 0.501, built 20-question tests 11.4 points. All its inputs can be computed live from ENARA's own answer log (recipes in the file); the question easiness and the question accuracy must come from ENARA's own students; the class inputs from the live class totals of the other students in the class (classNote in the file).

## Range fix

The old 80% range treats each answer in an assessment as independent. One student's answers in one assessment move together (current ability, topic, the day), so the real score spreads more and the old range is too narrow on long tests. Two fixes, both fitted on training students only (part B, which the answer models never saw), compared on test students:

- **(b) Shared shift**: every question of an assessment gets the same shift u ~ Normal(0, sigma^2) on the logit scale (the model's logits scaled by sqrt(1 + pi sigma^2 / 8), so the average P(right) stays the model's own). sigma depends on how many earlier answers the student has, and on the kind of test (one sitting, or built over days, which drifts). Fitted by maximum likelihood of the training students' assessment scores (Poisson-binomial, u integrated by 20-point Gauss-Hermite quadrature: exact and deterministic, so no random draws to seed). The range: of the ranges next to the 10th-90th percentile, the one holding nearest 80% of that distribution (whole-number scores make the plain percentile range hold more than 80%, often 85-90% on short tests).
- **(c) Residual quantiles**: the 10th and 90th percentile of (real score - median prediction) on training students, by assessment length (nudged one step where ties make it hold more than 80% of those training residuals), added to the median. Calibrated by construction, but the same width for every student.

Cells are "80% coverage / mean width in points"; target coverage 78-82%. MAE is the boosted trees' median score (independent answers); the floor is the noise floor of that test kind.

| Test | Count | Floor | Running accuracy MAE | Boosted trees median MAE | Above floor | (a) old independent | (b) shared shift | (c) residual quantiles |
|---|---|---|---|---|---|---|---|---|
| All Eedi quizzes (median 7 questions) | 460,725 | 16.9 | 22.1 | 18.2 | 1.3 | 85% / 47.7 | 81% / 35.0 | 80% / 48.9 |
| Real Eedi quizzes, 15+ questions | 16,564 | 7.7 | 14.8 | 13.4 | 5.7 | 64% / 24.4 | 81% / 38.3 | 79% / 41.3 |
| Real Eedi quizzes, 20+ questions | 4,338 | 6.7 | 14.0 | 12.8 | 6.1 | 59% / 21.2 | 82% / 40.0 | 79% / 38.4 |
| Built 20-question tests (over days) | 57,733 | 7.3 | 13.4 | 12.0 | 4.7 | 66% / 23.3 | 81% / 35.0 | 81% / 34.0 |
| Built 40-question tests (over days) | 12,474 | 5.2 | 11.9 | 10.7 | 5.5 | 54% / 16.6 | 82% / 34.2 | 81% / 32.0 |
| ASSISTments, 20+ problems | 178 | 7.0 | 26.3 | 19.4 | 12.5 | 41% / 22.2 | 68% / 43.2 | 74% / 47.5 |
| ASSISTments, 40+ problems | 17 | 4.7 | 33.2 | 20.6 | 15.9 | 18% / 14.9 | 53% / 40.3 | 71% / 46.5 |

Other points and models with the shared shift (MAE in points; coverage old -> shared shift). "Promised" is the share of the model's own distribution inside its range (the old rule gives 80% or more because scores are whole numbers right; the shared-shift range takes the one nearest 80%): coverage near the promise means a calibrated distribution.

| Test | Shift median MAE | Shift mean MAE | Promised (a) -> (b) | Blend (KT + difficulty) MAE | Blend coverage | Live-feature trees coverage |
|---|---|---|---|---|---|---|
| All Eedi quizzes (median 7 questions) | 18.1 | 20.2 | 93% -> 81% | 21.2 | 84% -> 81% | 84% -> 81% |
| Real Eedi quizzes, 15+ questions | 13.5 | 13.5 | 89% -> 81% | 14.3 | 62% -> 81% | 63% -> 81% |
| Real Eedi quizzes, 20+ questions | 12.7 | 12.9 | 87% -> 80% | 14.0 | 56% -> 81% | 58% -> 82% |
| Built 20-question tests (over days) | 12.0 | 12.1 | 88% -> 80% | 12.9 | 64% -> 81% | 65% -> 81% |
| Built 40-question tests (over days) | 10.7 | 10.7 | 86% -> 80% | 11.5 | 51% -> 82% | 52% -> 82% |
| ASSISTments, 20+ problems | 20.1 | 19.3 | 87% -> 80% | 21.4 | 35% -> 71% | n/a |
| ASSISTments, 40+ problems | 21.3 | 20.5 | 85% -> 80% | 26.8 | 18% -> 59% | n/a |

Fitted sigma (logit scale) by the student's earlier answers before the assessment (* = too few training assessments in that row: the pooled value):

| Earlier answers | Boosted trees, one sitting | Boosted trees, over days | Live-feature trees, one sitting | Live-feature trees, over days | Blend, one sitting | Blend, over days | ASSISTments boosted trees | ASSISTments blend |
|---|---|---|---|---|---|---|---|---|
| 0-19 | 1.10 | 1.02 | 1.11 | 1.03 | 1.12 | 1.05 | 1.17 | 1.50 |
| 20-99 | 0.94 | 0.83 | 0.95 | 0.85 | 0.95 | 0.85 | 0.83 | 1.03 |
| 100-399 | 0.89 | 0.71 | 0.90 | 0.75 | 0.94 | 0.78 | 0.78 | 0.80 |
| 400+ | 0.84 | 0.69 | 0.88 | 0.74 | 0.99 | 0.83 | 0.79 | 0.83 |
| pooled | 0.94 | 0.82 | 0.95 | 0.84 | 0.97 | 0.86 | 0.90 | 1.06 |

Fitted on 120,000 of 300,049 part-B quiz attempts (all with 15+ questions, a systematic sample of the rest) and 17,000 part-B built tests (37,646 of 20 questions, 7,850 of 40 questions); 264 s. ASSISTments: fitted on 938 assignments with 10+ problems of 695 training students kept out of the answer models.
Residual quantiles (points added to the median): quizzes 1-4 questions [-33.3, +50.0], 5-9 questions [-28.6, +22.2], 10-14 questions [-30.0, +18.2], 15-19 questions [-26.3, +17.6], 20+ questions [-20.7, +19.2]; built tests 20 [-20.0, +15.0], 40 [-20.0, +12.5]; ASSISTments 20-39 [-23.8, +25.0], 40+ [-23.1, +26.7] (too few: all 10+).

### Plain takeaways (range fix)

- Eedi long tests (Real Eedi quizzes, 15+ questions; Real Eedi quizzes, 20+ questions; Built 20-question tests (over days); Built 40-question tests (over days)): the old range covers 54%-66% (mean width 21.3 points). Shared shift: 81%-82% (width 36.9), in the 78-82% target on 3 of 4. Residual quantiles: 79%-81% (width 36.4), in target on 4 of 4.
- On Eedi long tests both fixes land about as close to 80% (average miss 1.6 and 0.9 points of coverage); residual quantiles give narrower ranges on average (36.4 against 36.9 points). The shared shift sizes each student's range to the model's own uncertainty; residual quantiles give every student of a length the same width.
- Short quizzes (460,725 attempts, median 7 questions): with so few possible scores the old percentile range holds well over 80% of its own distribution, while the shared-shift range takes the one nearest 80%. Old range covers 85% (promises 93%), shared shift 81% (promises 81%), residual quantiles 80%. Coverage matches the promise, so the shared-shift range is calibrated there too.
- Point estimates barely move: the shared-shift median is -0.1 to +0.8 points of the old median's MAE on every test kind; the mean stays the model's mean.
- sigma (boosted trees, one sitting) falls as the student's history grows (1.10, 0.94, 0.89, 0.84 from least to most earlier answers); over days it is 0.82 pooled against 0.94 in one sitting.
- ASSISTments 20+ problems: old 41% / 22.2, shared shift 68% / 43.2, residual quantiles 74% / 47.5. Long skill-builder assignments are mostly students who struggled (the model predicts 1.9 points too low on average), so a centred range has to be wide to cover them.
- The live app can use the same range: sigma for the exported live-feature trees is in `eedi_gbdt_model.json` (field rangeShift, with the steps), one sitting 1.11 / 0.95 / 0.90 / 0.88 and over days 1.03 / 0.85 / 0.75 / 0.74 by earlier answers 0-19 / 20-99 / 100-399 / 400+.

## Longer tests

Eedi quizzes are short (median 7 questions), so the quiz-score error above sits close to a high noise floor. Here the same models predict longer assessments: Eedi's own long quizzes, longer tests built from real Eedi answers, and ASSISTments 2009-2010 assignments. Every number is on held-out (test) students, with everything frozen at the start of the assessment.

### Real long Eedi quizzes

15+ questions: 16,564 attempts (4% of all), mean 19.3 questions, floor 7.7 points; 20+ questions: 4,338 attempts (1% of all), mean 27.8 questions, floor 6.7 points.

| Model | 15+ MAE | above floor | 80% range coverage | 20+ MAE | above floor | 80% range coverage |
|---|---|---|---|---|---|---|
| Our KT, fitted + difficulty | 14.3 | 6.6 | 62% | 14.0 | 7.3 | 56% |
| New: boosted trees | 13.5 | 5.8 | 64% | 12.9 | 6.2 | 59% |
| New: boosted trees, median score | 13.4 | 5.7 | 64% | 12.8 | 6.1 | 59% |
| New: boosted trees, live features only | 13.9 | 6.2 | 63% | 13.2 | 6.6 | 58% |
| Improved: boosted trees (ratings, decay, tuned) | 13.0 | 5.3 | 66% | 12.5 | 5.8 | 60% |
| Improved: boosted trees, median score | 12.9 | 5.2 | 66% | 12.5 | 5.8 | 60% |
| Improved: boosted trees, live features only | 13.2 | 5.5 | 65% | 12.8 | 6.1 | 60% |
| Cold start: boosted trees (+ class features) | 12.7 | 5.0 | 67% | 12.2 | 5.6 | 61% |
| Cold start: boosted trees, median score | 12.6 | 4.9 | 67% | 12.1 | 5.5 | 61% |
| Cold start: boosted trees, live features only (+ class features) | 12.7 | 5.0 | 67% | 12.2 | 5.5 | 61% |
| Baseline 1: student running accuracy | 14.8 | 7.1 | n/a | 14.0 | 7.3 | n/a |
| Baseline 2: question accuracy (train students) | 18.8 | 11.1 | 48% | 19.0 | 12.4 | 41% |
| New: direct quiz-score model | 13.4 | 5.7 | 96% | 12.7 | 6.1 | 95% |
| Improved: direct test-score model | 12.8 | 5.1 | 81% | 12.3 | 5.6 | 82% |

### Longer tests built from real Eedi answers

20 questions: 57,733 tests (from 298,803 quiz starts tried), spanning on average 5.0 days and 3.2 quizzes, floor 7.3 points, mean score 65.1; 40 questions: 12,474 tests (from 380,098 quiz starts tried), spanning on average 6.5 days and 5.6 quizzes, floor 5.2 points, mean score 63.9.

| Model | 20q MAE | above floor | 80% range coverage | 40q MAE | above floor | 80% range coverage |
|---|---|---|---|---|---|---|
| Our KT, fitted + difficulty | 12.9 | 5.5 | 64% | 11.5 | 6.3 | 51% |
| New: boosted trees | 12.1 | 4.8 | 66% | 10.7 | 5.6 | 54% |
| New: boosted trees, median score | 12.0 | 4.7 | 66% | 10.7 | 5.5 | 54% |
| New: boosted trees, live features only | 12.4 | 5.1 | 65% | 11.2 | 6.0 | 52% |
| Improved: boosted trees (ratings, decay, tuned) | 11.7 | 4.3 | 68% | 10.3 | 5.2 | 56% |
| Improved: boosted trees, median score | 11.5 | 4.2 | 68% | 10.3 | 5.1 | 56% |
| Improved: boosted trees, live features only | 11.9 | 4.5 | 67% | 10.6 | 5.4 | 55% |
| Cold start: boosted trees (+ class features) | 11.3 | 3.9 | 69% | 9.9 | 4.7 | 57% |
| Cold start: boosted trees, median score | 11.2 | 3.8 | 69% | 9.8 | 4.6 | 57% |
| Cold start: boosted trees, live features only (+ class features) | 11.4 | 4.0 | 69% | 10.1 | 4.9 | 57% |
| Baseline 1: student running accuracy | 13.4 | 6.1 | n/a | 11.9 | 6.7 | n/a |
| Baseline 2: question accuracy (train students) | 19.0 | 11.7 | 44% | 18.7 | 13.5 | 29% |
| Improved: direct test-score model | 11.4 | 4.1 | 80% | 10.0 | 4.8 | 81% |

How: for each test student, at each quiz start from the second attempt on: the next N answers in that quiz's main top-level topic within 14 days (answers from the starting quiz on, any quiz), when there are N; a new window in the same topic starts only at a quiz start after the previous window's last answer (no shared answers). Every model predicts the share right over the N answers from the state frozen at the window start (features at time t0, nothing of the window known; each question keeps its own quiz's id and length). Floor: exact Poisson-binomial from the boosted trees' per-question probabilities.

### ASSISTments 2009-2010 skill builder assignments

Source: ASSISTments 2009-2010 skill builder data (skill_builder_data.csv, Hugging Face mirror Unggi/assistment09_raw_data). 275,458 first-attempt answers (original = 1) of 4,217 students; split by student (3,389 training, 828 test). Assignment = (student, assignment id); kept when it has 20+ problems.
20+ problems: 178 test assignments, mean 29.0 problems, floor 7.0 points, mean score 50.0; 40+ problems: 17 test assignments, mean 63.5 problems, floor 4.7 points, mean score 45.2.

| Model | 20+ MAE | above floor | 80% range coverage | 40+ MAE | above floor | 80% range coverage |
|---|---|---|---|---|---|---|
| KT fitted + difficulty (blend refitted here) | 21.4 | 14.4 | 35% | 26.8 | 22.1 | 18% |
| KT fitted per skill (no forgetting) | 24.1 | 17.1 | 28% | 28.2 | 23.5 | 6% |
| Boosted trees (16 generic features) | 19.3 | 12.4 | 41% | 20.5 | 15.8 | 18% |
| Boosted trees, median score | 19.4 | 12.5 | 41% | 20.6 | 15.9 | 18% |
| Improved: boosted trees (ratings, hints, tuned; 5-fold average) | 18.6 | 11.6 | 40% | 19.8 | 15.1 | 24% |
| Improved: boosted trees, median score | 18.7 | 11.7 | 40% | 19.7 | 15.0 | 24% |
| Improved: direct assignment-score model, strictly frozen (fitted on all assignments, not told the length) | 22.9 | 16.0 | 84% | 23.2 | 18.5 | 76% |
| Improved: direct assignment-score model (fitted on 10+ assignments, told the length bucket, like the old residual range) | 15.7 | 8.7 | 76% | 17.7 | 13.0 | 71% |
| Baseline: student running accuracy | 26.3 | 19.3 | n/a | 33.2 | 28.5 | n/a |
| Baseline: problem accuracy (train students) | 19.5 | 12.5 | 43% | 22.2 | 17.5 | 24% |

Models: adapted from the Eedi models, all fitted on ASSISTments training students (the blend and the boosted trees on 2694 of them; 695 kept out for the range fix): KT per skill (skill_id; 71 of 112 skills fitted, the rest on the global fit; no timestamps, so no forgetting), the KT + difficulty blend refitted here, boosted trees on 16 generic features (KT fitted P(correct), KT fitted P(L), problem accuracy (train), problem answers (train), student running accuracy, student answers so far, skill accuracy (student), skill answers (student), last 5 accuracy, last 10 accuracy, last 20 accuracy, answer streak, same problem before, problem set accuracy (train), problem set answers (student), problem set accuracy (student)), and two baselines. No quiz-structure, time-gap or past-quiz features: the file has no timestamps and skill builders are not fixed quizzes.

### Plain takeaways (longer tests)

- 20-question tests: best Cold start: boosted trees, median score misses by 11.2 points against a floor of 7.3, so 3.8 points above it (the floor is 66% of the error). Running accuracy alone: 13.4. Boosted trees' 80% range covers 66%.
- 40-question tests: best Cold start: boosted trees, median score misses by 9.8 points against a floor of 5.2, so 4.6 points above it (the floor is 53% of the error). Running accuracy alone: 11.9. Boosted trees' 80% range covers 54%.
- Compared with the short quizzes (best 17.4, 0.5 points above a floor of 16.9): on 20 and 40 questions the floor drops to 7.3 and 5.2 points and the best error to 11.2 and 9.8; the gap above the floor (3.8 and 4.6 points) grows on longer tests: there the model, not the answer noise, is the main limit, so better features or models can still help.
- Real Eedi quizzes with 20+ questions (4,338): best Cold start: boosted trees, median score 12.1 points, 5.5 above a floor of 6.7.
- ASSISTments assignments with 20+ problems: best Improved: direct assignment-score model (fitted on 10+ assignments, told the length bucket, like the old residual range) 15.7 points, 8.7 above a floor of 7.0; on average it predicts 1.6 points too low (mean score 50.0). Skill-builder assignments end when the student masters the skill (usually 3 right in a row), so the long ones are mostly the students who struggled: read these as a hard case, not a typical test.

## What was run

- Data: public Eedi NeurIPS 2020 Education Challenge, tasks 1-2 (15,867,850 answers).
- Split by student, seed 2020: 95,074 training students (all fits and baseline 2 only), 23,897 test students. Every number below is on test students.
- Scored: 3,199,002 test answers; 460,725 quiz attempts (each student's second attempt onward).
- Skills: Eedi's deepest (leaf) subjects; 296 skills seen in test. One skill per question.
- KT, live defaults: L0 0.2, T 0.1, S 0.1, H 7 days, guess 0.25. P(correct) = P(L)(1-S) + (1-P(L))G, P(L) decayed to the answer time.
- KT, fitted: the same engine functions with per-skill L0, T, S, G fitted on training students (see below).
- KT, fitted + difficulty: logit(p) = -0.72 + 0.44 logit(KT fitted) + 0.93 logit(question accuracy) + 0.71 logit(student running accuracy), fitted on 3,000,026 training answers.
- New, rich features (29, all from earlier answers only): fitted KT P(L) and P(correct); question accuracy and answer count (training students; on training rows the student's own answers removed); the student's running accuracy overall, per skill, per area and per top-level topic, with counts; last 5/10/20 accuracy; hours since the last answer on the skill and overall; answer streak; whether the student saw the same question before; the quiz's accuracy on training students; quiz length; earlier attempts at the quiz; last, mean and spread of past quiz scores; days since the last quiz; answers and accuracy so far in this attempt.
- New, logistic, rich features: plain logistic regression on the standardised features (2,000,000 rows). New, boosted trees: 300 trees (depth 6, learning rate 0.1, early stopping), 3,000,054 training rows from 22,575 training students; 283 s on one CPU core.
- New, direct quiz-score model: boosted trees that predict the quiz percentage itself (median, and 10th/90th percentile for the range) from quiz-level features (the boosted trees' mean, median and spread for the quiz, the other models' means, past quiz scores and their spread, quiz accuracy on training students, quiz length, earlier attempts). Fitted on 211,640 quiz attempts of 15,875 other training students (a 25% share kept out of the answer models, so their inputs are out of sample); the 80% range is calibrated on 57,800 further attempts (split conformal, +0.0 points on each side).
- Quiz (all per-question models): the state at the quiz start predicts every question; point = mean P(correct) (or the median score where stated), 80% range from independent per-question answers.

## Next answer

| Model | AUC (higher better) | Log-loss (lower better) | Brier (lower better) | Mean predicted |
|---|---|---|---|---|
| Our KT, live defaults | 0.649 | 0.666 | 0.236 | 56% |
| Our KT, fitted | 0.689 | 0.600 | 0.206 | 65% |
| Our KT, fitted + difficulty | 0.784 | 0.531 | 0.179 | 64% |
| New: logistic, rich features | 0.794 | 0.522 | 0.175 | 64% |
| New: boosted trees | 0.804 | 0.510 | 0.170 | 64% |
| New: boosted trees, live features only | 0.798 | 0.515 | 0.173 | 64% |
| Improved: boosted trees (ratings, decay, tuned) | 0.810 | 0.503 | 0.168 | 64% |
| Improved: boosted trees, live features only | 0.808 | 0.506 | 0.169 | 64% |
| Cold start: boosted trees (+ class features) | 0.814 | 0.499 | 0.166 | 64% |
| Cold start: boosted trees, live features only (+ class features) | 0.812 | 0.501 | 0.167 | 64% |
| Baseline 1: student running accuracy | 0.718 | 0.583 | 0.200 | 66% |
| Baseline 2: question accuracy (train students) | 0.684 | 0.602 | 0.208 | 64% |
| Baseline 3: student last quiz score | 0.659 | 1.140 | 0.242 | 65% |

Actual share right: 64%.

## Next quiz score

Noise floor: 16.9 points.

| Model | MAE, points (lower better) | Above the floor | RMSE | Mean error (+ = too high) | 80% range coverage | Mean range width, points |
|---|---|---|---|---|---|---|
| Our KT, live defaults | 32.1 | 15.2 | 37.7 | -16.6 | 64% | 56.7 |
| Our KT, fitted | 26.0 | 9.2 | 31.3 | +1.0 | 77% | 56.0 |
| Our KT, fitted + difficulty | 21.2 | 4.3 | 27.4 | +0.5 | 84% | 49.3 |
| New: logistic, rich features | 21.0 | 4.1 | 27.2 | +2.1 | 84% | 48.9 |
| New: boosted trees | 20.2 | 3.4 | 26.3 | +0.9 | 85% | 47.7 |
| New: boosted trees, live features only | 20.5 | 3.6 | 26.6 | +1.8 | 84% | 47.7 |
| Improved: boosted trees (ratings, decay, tuned) | 19.8 | 2.9 | 25.9 | +0.4 | 86% | 47.2 |
| Improved: boosted trees, live features only | 19.9 | 3.1 | 26.1 | +1.3 | 85% | 47.2 |
| Cold start: boosted trees (+ class features) | 19.5 | 2.6 | 25.6 | +0.4 | 86% | 46.9 |
| Cold start: boosted trees, live features only (+ class features) | 19.5 | 2.7 | 25.8 | +1.3 | 86% | 46.7 |
| Baseline 1: student running accuracy | 22.1 | 5.2 | 28.4 | +2.5 | n/a | n/a |
| Baseline 2: question accuracy (train students) | 27.0 | 10.2 | 32.9 | +2.8 | 74% | 54.3 |
| Baseline 3: student last quiz score | 25.6 | 8.8 | 36.5 | +0.3 | n/a | n/a |
| New: boosted trees, median score | 18.2 | 1.3 | 29.2 | -0.1 | 85% | 47.7 |
| New: direct quiz-score model | 18.3 | 1.4 | 28.7 | -0.2 | 95% | 90.8 |
| Improved: boosted trees, median score | 17.7 | 0.8 | 28.8 | -0.6 | 86% | 47.2 |
| Improved: direct test-score model | 17.8 | 0.9 | 28.2 | -0.5 | 83% | 89.1 |
| Cold start: boosted trees, median score | 17.4 | 0.5 | 28.6 | -0.7 | 86% | 46.9 |
| Cold start: direct test-score model | 17.5 | 0.7 | 27.9 | -0.3 | 83% | 88.4 |

## Live-feature model (for ENARA)

- Boosted trees on the 39 features ENARA can compute live (KT fitted P(correct), question accuracy (train), question answers (train), student running accuracy, student answers so far, skill accuracy (student), skill answers (student), topic accuracy (student), topic answers (student), last 5 accuracy, last 10 accuracy, last 20 accuracy, hours since last answer on skill, hours since last answer, answer streak, question easiness (ability-adjusted, train), ability rating (overall), ability rating (topic), ability rating (skill), rating expected P(correct), decayed accuracy (10-answer half-life), decayed accuracy (50-answer half-life), decayed accuracy (3-day half-life), decayed accuracy (30-day half-life), decayed topic accuracy (20-answer half-life), difficulty-adjusted residual (30-answer half-life), skill rights (PFA), skill wrongs (PFA), hours since last answer in topic, class accuracy (classmates, earlier), class answers (classmates, earlier), class topic accuracy (classmates), class topic answers (classmates), class skill accuracy (classmates), class skill answers (classmates), class mean ability rating (classmates), classmates seen, student accuracy shrunk to class, student topic accuracy shrunk to class topic). 225 trees, depth 6 (capped at 250 trees, depth 6, to keep the file small), learning rate 0.2 (improved part), 0.1 (correction trees); same training rows as the full boosted trees.
- Next answer: AUC 0.812, log-loss 0.501 (full 29-feature boosted trees 0.804 / 0.510). Quiz MAE 19.5 points (full 20.2). Built tests: 20 questions 11.4, 40 questions 10.1.
- Cold-start version: the improved live-feature trees plus 75 correction trees that also read the class inputs (classmates' earlier answers, the student left out; shrink k = 10 / 10). ENARA can keep the class totals live; recipes and classNote in the file.
- Uses most (share of split gain, the correction trees): class skill accuracy (classmates) 32%, question accuracy (train) 7%, question easiness (ability-adjusted, train) 5%, student answers so far 5%, answer streak 5%, class answers (classmates, earlier) 4%.
- Exported to `docs/tutor/eedi_gbdt_model.json` (225 trees, feature order and how each feature is computed). Check: the JSON, read back and walked as written, gives the same P(correct) as the model in memory on 5,000 test answers (max difference 4.7e-7).
- Its KT input uses the Eedi-fitted KT settings; ENARA's live settings differ, so that input will be shifted until ENARA fits its own settings (or the model is refitted without it).

## What the new models use most

- Boosted trees (share of split gain): question accuracy (train) 30%, last 20 accuracy 18%, student running accuracy 11%, last 10 accuracy 11%, topic accuracy (student) 5%, answer streak 4%.
- Direct quiz model: boosted trees: median score 47%, boosted trees: mean P(correct) 43%, boosted trees: score spread 5%, quiz length 4%, mean question accuracy (train) 0%, KT fitted + difficulty: mean P(correct) 0%.

## Fitted settings

- Method: maximum likelihood by grid search (coarse grid, then coordinate sweeps on fine grids) with the engine's own update and forgetting; G <= 0.35, S <= 0.3, T 0.01-0.5. 7,876,252 of 12,668,848 training answers used (at most 60,000 per skill, whole student sequences, students in a seeded order).
- Starting half-life H (global, pooled log-loss): 3 d 0.6218, 7 d 0.6206, 14 d 0.6193, 30 d 0.6179, 180 d 0.6163. Chosen: 180 days (the engine maximum: forgetting barely helps). The engine still halves H after a wrong answer and doubles it after a right one.
- Global: L0 0.54, T 0.01, S 0.15, G 0.35.
- Per skill: 247 skills fitted, 49 on the global values (< 500 training answers). 10th / median / 90th percentile: L0 0.38 / 0.54 / 0.74; T 0.01 / 0.01 / 0.05; S 0.125 / 0.15 / 0.2; G 0.275 / 0.35 / 0.35.
- At the fit caps: 0 skills with S = 0.3, 148 with G = 0.35. Outside the engine's stored bounds (S <= 0.1, G <= 0.3): 230 skills on S, 182 on G.

## Per top-level topic

| Topic | Answers | AUC defaults | AUC fitted + diff. | AUC boosted trees | AUC best baseline | Quiz MAE fitted + diff. | boosted trees | direct model | best baseline |
|---|---|---|---|---|---|---|---|---|---|
| Number | 1,497,096 | 0.653 | 0.788 | 0.809 | 0.724 | 20.5 | 19.5 | 17.7 | 21.3 |
| Algebra | 718,313 | 0.645 | 0.779 | 0.798 | 0.716 | 21.6 | 20.6 | 18.6 | 22.6 |
| Geometry and Measure | 696,285 | 0.640 | 0.775 | 0.795 | 0.710 | 21.9 | 20.9 | 18.9 | 22.7 |
| Data and Statistics | 273,820 | 0.641 | 0.783 | 0.804 | 0.707 | 22.3 | 21.1 | 18.9 | 23.4 |
| Advanced Pure | 12,543 | 0.663 | 0.789 | 0.817 | 0.731 | 22.2 | 21.1 | 18.9 | 22.1 |
| Maths-Others | 861 | 0.581 | 0.767 | 0.780 | 0.762 | 14.5 | 14.2 | 12.8 | 15.5 |
| Advanced Statistics | 59 | 0.499 | 0.531 | 0.572 | 0.615 | 46.6 | 49.1 | 49.7 | 38.1 |
| Advanced Mechanics | 25 | 0.298 | 0.558 | 0.519 | 0.622 | 26.7 | 33.2 | 0.0 | 0.0 |

## Top 20 skills by volume (next answer AUC)

| Skill | Answers | Defaults | Fitted | Fitted + diff. | Rich logistic | Boosted trees | Running acc. | Question acc. | Last quiz |
|---|---|---|---|---|---|---|---|---|---|
| Place Value | 102,444 | 0.674 | 0.701 | 0.790 | 0.798 | 0.809 | 0.729 | 0.692 | 0.679 |
| Linear Equations | 87,237 | 0.667 | 0.699 | 0.790 | 0.797 | 0.808 | 0.731 | 0.691 | 0.662 |
| Mental Addition and Subtraction | 80,669 | 0.678 | 0.711 | 0.801 | 0.809 | 0.819 | 0.740 | 0.688 | 0.684 |
| Mental Multiplication and Division | 66,536 | 0.678 | 0.709 | 0.812 | 0.822 | 0.831 | 0.753 | 0.699 | 0.689 |
| Fractions of an Amount | 62,325 | 0.658 | 0.697 | 0.790 | 0.799 | 0.809 | 0.730 | 0.671 | 0.668 |
| Laws of Indices | 55,702 | 0.655 | 0.685 | 0.763 | 0.772 | 0.779 | 0.711 | 0.637 | 0.649 |
| Adding and Subtracting Fractions | 53,310 | 0.659 | 0.697 | 0.801 | 0.810 | 0.821 | 0.742 | 0.662 | 0.676 |
| BIDMAS | 52,580 | 0.679 | 0.705 | 0.779 | 0.785 | 0.796 | 0.713 | 0.671 | 0.652 |
| Area of Simple Shapes | 51,968 | 0.653 | 0.682 | 0.764 | 0.772 | 0.781 | 0.706 | 0.643 | 0.650 |
| Converting between Fractions and Decimals | 49,960 | 0.682 | 0.722 | 0.801 | 0.811 | 0.817 | 0.752 | 0.654 | 0.686 |
| Percentages of an Amount | 49,334 | 0.624 | 0.665 | 0.792 | 0.802 | 0.813 | 0.715 | 0.690 | 0.657 |
| Linear Sequences (nth term) | 46,152 | 0.619 | 0.660 | 0.782 | 0.790 | 0.802 | 0.698 | 0.690 | 0.645 |
| Writing Expressions | 45,282 | 0.609 | 0.645 | 0.761 | 0.765 | 0.777 | 0.693 | 0.668 | 0.644 |
| Adding and Subtracting Negative Numbers | 44,042 | 0.646 | 0.675 | 0.784 | 0.791 | 0.801 | 0.719 | 0.682 | 0.657 |
| Substitution into Formula | 43,963 | 0.635 | 0.677 | 0.790 | 0.796 | 0.809 | 0.724 | 0.682 | 0.658 |
| Prime Numbers and Prime Factors | 40,210 | 0.633 | 0.661 | 0.762 | 0.768 | 0.778 | 0.713 | 0.655 | 0.657 |
| Factors and Highest Common Factor | 39,944 | 0.602 | 0.642 | 0.775 | 0.783 | 0.793 | 0.708 | 0.688 | 0.655 |
| Multiples and Lowest Common Multiple | 39,094 | 0.656 | 0.682 | 0.780 | 0.789 | 0.798 | 0.718 | 0.692 | 0.664 |
| Averages (mean, median, mode) from a List of Data | 37,864 | 0.645 | 0.676 | 0.774 | 0.783 | 0.797 | 0.717 | 0.664 | 0.657 |
| Rounding to the Nearest Whole (10, 100, etc) | 35,859 | 0.647 | 0.685 | 0.790 | 0.797 | 0.807 | 0.718 | 0.680 | 0.661 |

## Plain takeaways

- Quiz scores: best Cold start: boosted trees, median score at 17.4 points against a noise floor of 16.9. The earlier best (Our KT, fitted + difficulty) was 21.2: the new models close 88% of the gap to the floor (4.3 -> 0.5 points above it).
- Most of the remaining error is noise (97% of the best MAE is the floor): a big further drop needs longer quizzes or reporting a range, not a better model.
- Best new quiz model: Improved: boosted trees, median score (17.7 points, 80% range coverage 86%, width 47.2). Direct model range coverage 95% (target 80%).
- Next answer: best AUC Cold start: boosted trees (+ class features) 0.814, best log-loss Cold start: boosted trees (+ class features) 0.499; earlier best KT fitted + difficulty 0.784 / 0.531; best baseline Baseline 1: student running accuracy 0.718.
- Fitting the KT settings helped: AUC 0.649 -> 0.689 (+0.039), quiz MAE 32.1 -> 26.0 points. Best baseline on quiz scores: Baseline 1: student running accuracy, 22.1.
- Shipping the fitted KT settings as they are would need wider engine bounds: 230 skills fit S above 0.1 and 182 fit G above 0.3.

## Limits

- The noise floor assumes answers within an attempt are independent given the probabilities, and uses our model's probabilities: if they are less sharp than the truth, the true floor is a little lower. The split-half check does not use the model but counts difficulty differences between the halves as noise (leans high) and misses a student's good or bad day that hits both halves (leans low).
- All models are fitted on training students and scored on other (test) students. KT settings are fitted on all training students, so the KT input of the blend and of the new models is in-sample for the KT settings on training rows; the direct quiz model is fitted on students the answer models never saw.
- On training rows question and quiz accuracy leave the student out; on test rows they use all training students (slightly more data than in training).
- Eedi questions are 4-option multiple choice from UK maths; one skill per question (2394 questions list more than one deepest subject; the first is used); no prerequisites, no hints, no tutor turns.
- A quiz attempt is a run of the same QuizId in the student's time order. Within a quiz, next-answer predictions update after each answer; quiz-score predictions use only what was known at the quiz start.
- Per-question 80% ranges in the tables after "Range fix" assume independent answers (the old range); a discrete score makes them a little wider than 80%. The shared-shift range (Range fix) drops that assumption with one normal shift per assessment; real dependence may have more structure (for example a shift that changes within a multi-day test).
- The direct model's range is calibrated on held-out training students (split conformal), so its coverage on test students should be near 80%.
- Longer built tests mix questions from several quizzes in one topic over up to 14 days, predicted from the state at the first quiz start: the student keeps learning during the window, which counts as model error here (a real long test is taken in one sitting). Students and moments with enough answers in one topic are more engaged than average.
- Grid search finds a good point on the grid, not the exact optimum. Boosted trees use 64 bins per feature and early stopping on held-out training students; no hyper-parameter search.
