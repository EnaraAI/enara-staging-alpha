# Eedi offline check of our knowledge-tracing engine

Generated 2026-12-18T19:57:49.974Z. Free, CPU only: no neural model, no paid service, no GPU; every model is fitted on training students inside the script (grid search, logistic regression, small boosted trees in plain TypeScript). Script: `backend/src/scripts/eediSim.ts` (+ `eediGbdt.ts`); raw numbers: `eedi_sim_metrics.json`. Run time 13 min.

## Noise floor (read this first)

- A quiz score is a few right/wrong answers, so it is noisy even when we know each question's true chance. If our per-question probabilities were exactly right, a perfect predictor would still miss the quiz score by **16.9 points** on average (the noise floor; 14.8 if it predicts the most likely middle score instead of the average).
- Best model now: New: boosted trees, median score, **18.2 points** MAE, so **1.3 points above the floor**. The earlier best (Our KT, fitted + difficulty) is 21.2, 4.3 above the floor.
- In squared terms, noise is about 62% of the best model's error (noise 23.0 points RMS of 29.2 RMS). The part a better model could still remove is about 18.0 points RMS.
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

## What was run

- Data: public Eedi NeurIPS 2020 Education Challenge, tasks 1-2 (15,867,850 answers).
- Split by student, seed 2020: 95,074 training students (all fits and baseline 2 only), 23,897 test students. Every number below is on test students.
- Scored: 3,199,002 test answers; 460,725 quiz attempts (each student's second attempt onward).
- Skills: Eedi's deepest (leaf) subjects; 296 skills seen in test. One skill per question.
- KT, live defaults: L0 0.2, T 0.1, S 0.1, H 7 days, guess 0.25. P(correct) = P(L)(1-S) + (1-P(L))G, P(L) decayed to the answer time.
- KT, fitted: the same engine functions with per-skill L0, T, S, G fitted on training students (see below).
- KT, fitted + difficulty: logit(p) = -0.72 + 0.44 logit(KT fitted) + 0.93 logit(question accuracy) + 0.71 logit(student running accuracy), fitted on 3,000,026 training answers.
- New, rich features (29, all from earlier answers only): fitted KT P(L) and P(correct); question accuracy and answer count (training students; on training rows the student's own answers removed); the student's running accuracy overall, per skill, per area and per top-level topic, with counts; last 5/10/20 accuracy; hours since the last answer on the skill and overall; answer streak; whether the student saw the same question before; the quiz's accuracy on training students; quiz length; earlier attempts at the quiz; last, mean and spread of past quiz scores; days since the last quiz; answers and accuracy so far in this attempt.
- New, logistic, rich features: plain logistic regression on the standardised features (2,000,000 rows). New, boosted trees: 300 trees (depth 6, learning rate 0.1, early stopping), 3,000,054 training rows from 22,575 training students; 234 s on one CPU core.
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
| Baseline 1: student running accuracy | 22.1 | 5.2 | 28.4 | +2.5 | n/a | n/a |
| Baseline 2: question accuracy (train students) | 27.0 | 10.2 | 32.9 | +2.8 | 74% | 54.3 |
| Baseline 3: student last quiz score | 25.6 | 8.8 | 36.5 | +0.3 | n/a | n/a |
| New: boosted trees, median score | 18.2 | 1.3 | 29.2 | -0.1 | 85% | 47.7 |
| New: direct quiz-score model | 18.3 | 1.4 | 28.7 | -0.2 | 95% | 90.8 |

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

- Quiz scores: best New: boosted trees, median score at 18.2 points against a noise floor of 16.9. The earlier best (Our KT, fitted + difficulty) was 21.2: the new models close 70% of the gap to the floor (4.3 -> 1.3 points above it).
- Most of the remaining error is noise (93% of the best MAE is the floor): a big further drop needs longer quizzes or reporting a range, not a better model.
- Best new quiz model: New: boosted trees, median score (18.2 points, 80% range coverage 85%, width 47.7). Direct model range coverage 95% (target 80%).
- Next answer: best AUC New: boosted trees 0.804, best log-loss New: boosted trees 0.510; earlier best KT fitted + difficulty 0.784 / 0.531; best baseline Baseline 1: student running accuracy 0.718.
- Fitting the KT settings helped: AUC 0.649 -> 0.689 (+0.039), quiz MAE 32.1 -> 26.0 points. Best baseline on quiz scores: Baseline 1: student running accuracy, 22.1.
- Shipping the fitted KT settings as they are would need wider engine bounds: 230 skills fit S above 0.1 and 182 fit G above 0.3.

## Limits

- The noise floor assumes answers within an attempt are independent given the probabilities, and uses our model's probabilities: if they are less sharp than the truth, the true floor is a little lower. The split-half check does not use the model but counts difficulty differences between the halves as noise (leans high) and misses a student's good or bad day that hits both halves (leans low).
- All models are fitted on training students and scored on other (test) students. KT settings are fitted on all training students, so the KT input of the blend and of the new models is in-sample for the KT settings on training rows; the direct quiz model is fitted on students the answer models never saw.
- On training rows question and quiz accuracy leave the student out; on test rows they use all training students (slightly more data than in training).
- Eedi questions are 4-option multiple choice from UK maths; one skill per question (2394 questions list more than one deepest subject; the first is used); no prerequisites, no hints, no tutor turns.
- A quiz attempt is a run of the same QuizId in the student's time order. Within a quiz, next-answer predictions update after each answer; quiz-score predictions use only what was known at the quiz start.
- Per-question 80% ranges assume independent answers; a discrete score makes them a little wider than 80%. The direct model's range is calibrated on held-out training students (split conformal), so its coverage on test students should be near 80%.
- Grid search finds a good point on the grid, not the exact optimum. Boosted trees use 64 bins per feature and early stopping on held-out training students; no hyper-parameter search.
