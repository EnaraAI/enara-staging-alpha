# Eedi offline check of our knowledge-tracing engine

Generated 2026-12-18T18:06:41.693Z. Free, CPU only: no model, no training, no tuning. Script: `backend/src/scripts/eediSim.ts`; raw numbers: `eedi_sim_metrics.json`.

## What was run

- Data: public Eedi NeurIPS 2020 Education Challenge, tasks 1-2 (15,867,850 answers).
- Split by student, seed 2020: 95,074 training students (used only for baseline 2), 23,897 test students.
- Scored: 3,199,002 test answers; 460,725 quiz attempts (each student's second attempt onward).
- Skills: Eedi's deepest (leaf) subjects; 296 skills seen in test. One skill per question.
- Engine: the live KT functions with live defaults (L0 0.2, T 0.1, S 0.1, H 7 days, guess 0.25). P(correct) = P(L)(1-S) + (1-P(L))G, P(L) decayed to the answer time.
- Quiz: the state at the quiz start predicts every question; point = mean P(correct), 80% range from independent per-question answers.

## Next answer (test students)

| Model | AUC (higher better) | Log-loss (lower better) | Brier (lower better) | Mean predicted |
|---|---|---|---|---|
| Our KT engine | 0.649 | 0.666 | 0.236 | 56% |
| Baseline 1: student running accuracy | 0.718 | 0.583 | 0.200 | 66% |
| Baseline 2: question accuracy (train students) | 0.684 | 0.602 | 0.208 | 64% |
| Baseline 3: student last quiz score | 0.659 | 1.140 | 0.242 | 65% |

Actual share right: 64%.

## Next quiz score (test students)

| Model | MAE, points (lower better) | 80% range coverage | Mean range width, points |
|---|---|---|---|
| Our KT engine | 32.1 | 64% | 56.7 |
| Baseline 1: student running accuracy | 22.1 | n/a | n/a |
| Baseline 2: question accuracy (train students) | 27.0 | 74% | 54.3 |
| Baseline 3: student last quiz score | 25.6 | n/a | n/a |

## Per top-level topic

| Topic | Answers | AUC ours | AUC best baseline | Quiz MAE ours | Quiz MAE best baseline |
|---|---|---|---|---|---|
| Number | 1,497,096 | 0.653 | 0.724 | 32.1 | 21.3 |
| Algebra | 718,313 | 0.645 | 0.716 | 31.6 | 22.6 |
| Geometry and Measure | 696,285 | 0.640 | 0.710 | 32.1 | 22.7 |
| Data and Statistics | 273,820 | 0.641 | 0.707 | 33.0 | 23.4 |
| Advanced Pure | 12,543 | 0.663 | 0.731 | 38.5 | 22.1 |
| Maths-Others | 861 | 0.581 | 0.762 | 31.9 | 15.5 |
| Advanced Statistics | 59 | 0.499 | 0.615 | 45.6 | 38.1 |
| Advanced Mechanics | 25 | 0.298 | 0.622 | 62.0 | 0.0 |

## Top 20 skills by volume (next answer AUC)

| Skill | Answers | Ours | Running acc. | Question acc. | Last quiz |
|---|---|---|---|---|---|
| Place Value | 102,444 | 0.674 | 0.729 | 0.692 | 0.679 |
| Linear Equations | 87,237 | 0.667 | 0.731 | 0.691 | 0.662 |
| Mental Addition and Subtraction | 80,669 | 0.678 | 0.740 | 0.688 | 0.684 |
| Mental Multiplication and Division | 66,536 | 0.678 | 0.753 | 0.699 | 0.689 |
| Fractions of an Amount | 62,325 | 0.658 | 0.730 | 0.671 | 0.668 |
| Laws of Indices | 55,702 | 0.655 | 0.711 | 0.637 | 0.649 |
| Adding and Subtracting Fractions | 53,310 | 0.659 | 0.742 | 0.662 | 0.676 |
| BIDMAS | 52,580 | 0.679 | 0.713 | 0.671 | 0.652 |
| Area of Simple Shapes | 51,968 | 0.653 | 0.706 | 0.643 | 0.650 |
| Converting between Fractions and Decimals | 49,960 | 0.682 | 0.752 | 0.654 | 0.686 |
| Percentages of an Amount | 49,334 | 0.624 | 0.715 | 0.690 | 0.657 |
| Linear Sequences (nth term) | 46,152 | 0.619 | 0.698 | 0.690 | 0.645 |
| Writing Expressions | 45,282 | 0.609 | 0.693 | 0.668 | 0.644 |
| Adding and Subtracting Negative Numbers | 44,042 | 0.646 | 0.719 | 0.682 | 0.657 |
| Substitution into Formula | 43,963 | 0.635 | 0.724 | 0.682 | 0.658 |
| Prime Numbers and Prime Factors | 40,210 | 0.633 | 0.713 | 0.655 | 0.657 |
| Factors and Highest Common Factor | 39,944 | 0.602 | 0.708 | 0.688 | 0.655 |
| Multiples and Lowest Common Multiple | 39,094 | 0.656 | 0.718 | 0.692 | 0.664 |
| Averages (mean, median, mode) from a List of Data | 37,864 | 0.645 | 0.717 | 0.664 | 0.657 |
| Rounding to the Nearest Whole (10, 100, etc) | 35,859 | 0.647 | 0.718 | 0.680 | 0.661 |

## Plain takeaways

- Best next-answer ranking (AUC): Baseline 1: student running accuracy. Best calibrated (log-loss): Baseline 1: student running accuracy. Ours: AUC 0.649, log-loss 0.666.
- Best quiz-score guess: Baseline 1: student running accuracy (MAE 22.1 points). Ours: 32.1 points; our 80% range held the real score 64% of the time (target 80%).
- Our engine predicts 56% right on average against 64% actual: it underrates students on average. Our engine knows nothing about how hard each question is; baseline 2 knows only that.

## Limits

- Defaults only, nothing fitted to Eedi: this checks the engine as it ships, not what BKT could do with fitted parameters.
- Eedi questions are 4-option multiple choice from UK maths; one skill per question (2394 questions list more than one deepest subject; the first is used); no prerequisites, no hints, no tutor turns.
- A quiz attempt is a run of the same QuizId in the student's time order. Within a quiz, our next-answer predictions update after each answer; the quiz-score prediction does not.
- The 80% range assumes answers are independent given the skill states; a discrete score makes the range a little wider than 80%.
- Baselines 1 and 3 are smoothed toward the training average for the first answers (prior weight 2); baseline 2 toward it with weight 5.
