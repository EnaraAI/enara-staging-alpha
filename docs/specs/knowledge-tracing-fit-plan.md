# Knowledge tracing: per-skill parameter fitting (plan)

Status: approved by Mohamed (29 Nov 2026) as a free step, tested in simulation only.
- The live defaults on lms-test don't change.
- The fitting code ships with its switch off.
- KT stays in shadow, and on only for LT-SCHOOL-A.
- No paid or real-model runs.

## Why

B's next-answer AUC is 0.65–0.71, against a target of 0.75.
- A1's higher AUC is the same BKT engine scoring A1's easier-to-predict sequences.
- mastery-v1 itself predicts worse: AUC 0.63, recovery error 0.27.
- The engine runs on one set of default parameters (L0 0.2, T 0.1, S 0.1, H 7) for every skill. Skills differ, so fitting each skill's parameters from its evidence is the fix.

## What is fitted

| Parameter | Fitted? | Bounds | Notes |
|---|---|---|---|
| L0 (prior mastery) | yes | 0.01–0.9 | The main cause of cold-start turns on skills the learner already knows. Fitting it replaces fitting G. |
| T (learning rate) | yes | 0.01–0.5 | |
| S (slip) | yes | 0–0.1 (youngest 0.15) | The spec's bounds. |
| H (half-life, days) | yes | 1–180 | Fitted from the gaps between evidence. |
| G (guess) | **no** | | |

Why G is not fitted per skill:
- G comes from each item's format (true/false 0.5, multiple choice 1/options, numeric 0.05, open 0.02).
- A skill mixes formats, so one fitted G would be wrong for most of its items.
- The format guesses are known by construction, so L0 is fitted in G's place.

## Method

1. **Data:** the live `kt_ledger` evidence rows of a skill, grouped by learner in time order. Each row has the score, confidence, support and the format guess G that was used.
2. **Likelihood:** for each candidate (L0, T, S, H), replay the engine over each learner's sequence: forget, predict, update, learn. Sum the log-likelihood of each answer, using the predicted chance of a right answer, P(1 − S) + (1 − P) G_eff.
3. **Search:** a grid over the bounds, then one refinement around the best point. With 4 parameters and a small grid, this is exact and fast, with no local optima. It does the job EM would do here.
4. **Shrinkage toward the defaults:**
   - each parameter becomes w · fitted + (1 − w) · default, with w = n / (n + k), where n is the skill's number of answers;
   - below a minimum evidence n_min, the skill keeps the defaults.
5. **Choosing k and n_min:**
   - fit on seed 1 learners and score held-out AUC and log-likelihood on seed 2 learners, then the reverse;
   - pick the k (20, 50, 100, 200) and n_min (30, 100, 300) with the best held-out score.

## Reproducibility

- **Per-skill fit version:** each fit gets a `fit_version` (a hash of the fitted values and the data cut-off), stored with the skill's parameters in `kt_skill_params`.
- **Ledger rows:** every row records the `fit_version` and the parameters it used (`params` already holds L0, T, S, G, H0). A rebuild replays each row with its own stored parameters, so it reproduces the fit exactly.
- **Engine version:** `param_version` (kt-v1) stays the engine version. Changing it per skill would break the ledger's de-duplication.

## Live switch (off)

- **`KT_TUNING.fittedParams`** (default false): when on, `ktService` uses a skill's row in `kt_skill_params` in place of the defaults. A skill's own hand-set `kt` parameters still win over the fit.
- **`ktFit` script:** fits from the ledger and writes `kt_skill_params`. It's a dry run unless told to write. It is not run on lms-test now: lms-test has almost no evidence.

## Simulation protocol (no leakage)

1. **Seeds 1–2:**
   - run 10 BKT and 2 continuous learners per subject;
   - use the live defaults, the 30-day schedule, and sudden and gradual forgetting separately;
   - dump the ledger from each run.
2. **Fit:**
   - fit on seeds 1–2 only, separately for each forgetting model;
   - choose k and n_min by the cross-seed held-out score.
3. **Seed 3 provisional gate:**
   - 160 BKT and 40 continuous learners, never used in fitting, with the fitted parameters loaded (`--params`);
   - both forgetting models.
4. **Compare with the round-3 seed 3 gate** (same settings, default parameters), for B and A1:
   - AUC;
   - false mastery;
   - recovery error;
   - the +30-day main score;
   - turns per mastered skill.

## Deliverables

1. **PR `claude/tutor-kt-11-fit`:**
   - `services/kt/fit.ts` (pure, tested);
   - `scripts/ktFit.ts` (live, dry run by default);
   - `scripts/ktSimFit.ts` (simulation fitting and cross-validation);
   - the `kt_skill_params` model;
   - the switch, off;
   - simulation options `--dump-ledger` and `--params`;
   - tests;
   - spec update.
2. **Report:** `docs/benchmarks/knowledge-tracing/2026-11-29/fit/`, as an md and a chart.
