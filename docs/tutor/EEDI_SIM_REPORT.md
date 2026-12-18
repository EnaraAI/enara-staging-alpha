# Eedi offline check of our knowledge-tracing engine

Generated 2026-12-18T18:49:58.017Z. Free, CPU only: no neural model, no paid service; BKT settings fitted on training students by grid search. Script: `backend/src/scripts/eediSim.ts`; raw numbers: `eedi_sim_metrics.json`. Run time 5 min.

## What was run

- Data: public Eedi NeurIPS 2020 Education Challenge, tasks 1-2 (15,867,850 answers).
- Split by student, seed 2020: 95,074 training students (fits and baseline 2 only), 23,897 test students. Every number below is on test students.
- Scored: 3,199,002 test answers; 460,725 quiz attempts (each student's second attempt onward).
- Skills: Eedi's deepest (leaf) subjects; 296 skills seen in test. One skill per question.
- KT, live defaults: L0 0.2, T 0.1, S 0.1, H 7 days, guess 0.25. P(correct) = P(L)(1-S) + (1-P(L))G, P(L) decayed to the answer time.
- KT, fitted: the same engine functions with per-skill L0, T, S, G fitted on training students (see below).
- KT, fitted + difficulty: logit(p) = -0.72 + 0.44 logit(KT fitted) + 0.93 logit(question accuracy) + 0.71 logit(student running accuracy), fitted on 3,000,026 training answers.
- Quiz: the state at the quiz start predicts every question; point = mean P(correct), 80% range from independent per-question answers.

## Next answer

| Model | AUC (higher better) | Log-loss (lower better) | Brier (lower better) | Mean predicted |
|---|---|---|---|---|
| Our KT, live defaults | 0.649 | 0.666 | 0.236 | 56% |
| Our KT, fitted | 0.689 | 0.600 | 0.206 | 65% |
| Our KT, fitted + difficulty | 0.784 | 0.531 | 0.179 | 64% |
| Baseline 1: student running accuracy | 0.718 | 0.583 | 0.200 | 66% |
| Baseline 2: question accuracy (train students) | 0.684 | 0.602 | 0.208 | 64% |
| Baseline 3: student last quiz score | 0.659 | 1.140 | 0.242 | 65% |

Actual share right: 64%.

## Next quiz score

| Model | MAE, points (lower better) | 80% range coverage | Mean range width, points |
|---|---|---|---|
| Our KT, live defaults | 32.1 | 64% | 56.7 |
| Our KT, fitted | 26.0 | 77% | 56.0 |
| Our KT, fitted + difficulty | 21.2 | 84% | 49.3 |
| Baseline 1: student running accuracy | 22.1 | n/a | n/a |
| Baseline 2: question accuracy (train students) | 27.0 | 74% | 54.3 |
| Baseline 3: student last quiz score | 25.6 | n/a | n/a |

## Fitted settings

- Method: maximum likelihood by grid search (coarse grid, then coordinate sweeps on fine grids) with the engine's own update and forgetting; G <= 0.35, S <= 0.3, T 0.01-0.5. 7,876,252 of 12,668,848 training answers used (at most 60,000 per skill, whole student sequences, students in a seeded order).
- Starting half-life H (global, pooled log-loss): 3 d 0.6218, 7 d 0.6206, 14 d 0.6193, 30 d 0.6179, 180 d 0.6163. Chosen: 180 days (the engine maximum: forgetting barely helps). The engine still halves H after a wrong answer and doubles it after a right one.
- Global: L0 0.54, T 0.01, S 0.15, G 0.35.
- Per skill: 247 skills fitted, 49 on the global values (< 500 training answers). 10th / median / 90th percentile: L0 0.38 / 0.54 / 0.74; T 0.01 / 0.01 / 0.05; S 0.125 / 0.15 / 0.2; G 0.275 / 0.35 / 0.35.
- At the fit caps: 0 skills with S = 0.3, 148 with G = 0.35. Outside the engine's stored bounds (S <= 0.1, G <= 0.3): 230 skills on S, 182 on G.

## Per top-level topic

| Topic | Answers | AUC defaults | AUC fitted | AUC fitted + diff. | AUC best baseline | Quiz MAE defaults | fitted | fitted + diff. | best baseline |
|---|---|---|---|---|---|---|---|---|---|
| Number | 1,497,096 | 0.653 | 0.691 | 0.788 | 0.724 | 32.1 | 25.2 | 20.5 | 21.3 |
| Algebra | 718,313 | 0.645 | 0.685 | 0.779 | 0.716 | 31.6 | 26.7 | 21.6 | 22.6 |
| Geometry and Measure | 696,285 | 0.640 | 0.678 | 0.775 | 0.710 | 32.1 | 26.6 | 21.9 | 22.7 |
| Data and Statistics | 273,820 | 0.641 | 0.685 | 0.783 | 0.707 | 33.0 | 27.1 | 22.3 | 23.4 |
| Advanced Pure | 12,543 | 0.663 | 0.689 | 0.789 | 0.731 | 38.5 | 29.8 | 22.2 | 22.1 |
| Maths-Others | 861 | 0.581 | 0.591 | 0.767 | 0.762 | 31.9 | 21.9 | 14.5 | 15.5 |
| Advanced Statistics | 59 | 0.499 | 0.477 | 0.531 | 0.615 | 45.6 | 52.4 | 46.6 | 38.1 |
| Advanced Mechanics | 25 | 0.298 | 0.298 | 0.558 | 0.622 | 62.0 | 38.0 | 26.7 | 0.0 |

## Top 20 skills by volume (next answer AUC)

| Skill | Answers | Defaults | Fitted | Fitted + diff. | Running acc. | Question acc. | Last quiz |
|---|---|---|---|---|---|---|---|
| Place Value | 102,444 | 0.674 | 0.701 | 0.790 | 0.729 | 0.692 | 0.679 |
| Linear Equations | 87,237 | 0.667 | 0.699 | 0.790 | 0.731 | 0.691 | 0.662 |
| Mental Addition and Subtraction | 80,669 | 0.678 | 0.711 | 0.801 | 0.740 | 0.688 | 0.684 |
| Mental Multiplication and Division | 66,536 | 0.678 | 0.709 | 0.812 | 0.753 | 0.699 | 0.689 |
| Fractions of an Amount | 62,325 | 0.658 | 0.697 | 0.790 | 0.730 | 0.671 | 0.668 |
| Laws of Indices | 55,702 | 0.655 | 0.685 | 0.763 | 0.711 | 0.637 | 0.649 |
| Adding and Subtracting Fractions | 53,310 | 0.659 | 0.697 | 0.801 | 0.742 | 0.662 | 0.676 |
| BIDMAS | 52,580 | 0.679 | 0.705 | 0.779 | 0.713 | 0.671 | 0.652 |
| Area of Simple Shapes | 51,968 | 0.653 | 0.682 | 0.764 | 0.706 | 0.643 | 0.650 |
| Converting between Fractions and Decimals | 49,960 | 0.682 | 0.722 | 0.801 | 0.752 | 0.654 | 0.686 |
| Percentages of an Amount | 49,334 | 0.624 | 0.665 | 0.792 | 0.715 | 0.690 | 0.657 |
| Linear Sequences (nth term) | 46,152 | 0.619 | 0.660 | 0.782 | 0.698 | 0.690 | 0.645 |
| Writing Expressions | 45,282 | 0.609 | 0.645 | 0.761 | 0.693 | 0.668 | 0.644 |
| Adding and Subtracting Negative Numbers | 44,042 | 0.646 | 0.675 | 0.784 | 0.719 | 0.682 | 0.657 |
| Substitution into Formula | 43,963 | 0.635 | 0.677 | 0.790 | 0.724 | 0.682 | 0.658 |
| Prime Numbers and Prime Factors | 40,210 | 0.633 | 0.661 | 0.762 | 0.713 | 0.655 | 0.657 |
| Factors and Highest Common Factor | 39,944 | 0.602 | 0.642 | 0.775 | 0.708 | 0.688 | 0.655 |
| Multiples and Lowest Common Multiple | 39,094 | 0.656 | 0.682 | 0.780 | 0.718 | 0.692 | 0.664 |
| Averages (mean, median, mode) from a List of Data | 37,864 | 0.645 | 0.676 | 0.774 | 0.717 | 0.664 | 0.657 |
| Rounding to the Nearest Whole (10, 100, etc) | 35,859 | 0.647 | 0.685 | 0.790 | 0.718 | 0.680 | 0.661 |

## Plain takeaways

- Fitting the settings helped: AUC 0.649 -> 0.689 (+0.039), log-loss 0.666 -> 0.600, quiz MAE 32.1 -> 26.0 points, 80% range coverage 64% -> 77%.
- Average prediction: defaults 56%, fitted 65%, fitted + difficulty 64%, against 64% actual (fitted: close to actual).
- Adding question difficulty and the student's running accuracy: AUC 0.784, quiz MAE 21.2 points. That is 0.065 AUC ahead of the best baseline on AUC (Baseline 1: student running accuracy, 0.718) and 0.9 points better than the best baseline on quiz scores (Baseline 1: student running accuracy, 22.1).
- In the blend the largest weight is on question accuracy (0.93; all three inputs are on the same logit scale). Best overall: AUC Our KT, fitted + difficulty, log-loss Our KT, fitted + difficulty, quiz Our KT, fitted + difficulty.
- Shipping these settings as they are would need wider engine bounds: 230 skills fit S above 0.1 and 182 fit G above 0.3.

## Limits

- Settings and blend weights are fitted on training students and scored on other (test) students; the blend's KT input on training students is in-sample for the KT settings.
- Eedi questions are 4-option multiple choice from UK maths; one skill per question (2394 questions list more than one deepest subject; the first is used); no prerequisites, no hints, no tutor turns.
- A quiz attempt is a run of the same QuizId in the student's time order. Within a quiz, next-answer predictions update after each answer; the quiz-score prediction does not.
- The 80% range assumes answers are independent given the predictions; a discrete score makes the range a little wider than 80%.
- Grid search finds a good point on the grid, not the exact optimum. Running accuracy is smoothed toward the training average with prior weight 2, question accuracy with weight 5.
