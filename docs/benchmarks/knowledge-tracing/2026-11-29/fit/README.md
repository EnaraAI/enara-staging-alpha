# Knowledge tracing: per-skill parameter fitting, simulation results (29 Nov 2026)

![Fit results](fit-results.png)

**Status: PROVISIONAL.** Free canned runs: the canned grader marks every open answer right. The fitting code is in PR #190 with its switch `fittedParams` **off**. The live defaults on lms-test don't change, and nothing is deployed from this step. KT stays in shadow, and on only for LT-SCHOOL-A. Plan: `docs/specs/knowledge-tracing-fit-plan.md`.

## What was done

1. **Seeds 1–2 runs:** 10 BKT and 2 continuous learners per subject, live defaults, 30-day schedule, for both sudden and gradual forgetting. Each run's ledger was dumped (about 18,700 evidence rows per run).
2. **Fit per skill:**
   - L0, T, S and H by maximum likelihood on a bounded grid with one refinement. G stays per item format.
   - Shrinkage toward the defaults: w = n / (n + k), and the defaults below n_min answers.
   - k and n_min chosen by cross-seed held-out AUC: fit on seed 1 and score seed 2, then the reverse.
3. **Seed 3:** 160 BKT and 40 continuous learners, never used in fitting, with the fitted parameters on every condition's objectives. Compared with the round-3 seed 3 run (same settings, default parameters).

## Choosing the shrinkage (held-out, seeds 1–2)

| Forgetting | Held-out AUC with defaults | Best fitted | Held-out log-lik with defaults | Best fitted | Chosen k, n_min |
|---|---:|---:|---:|---:|---|
| Sudden | 0.6855 | 0.6883 | −0.653 | −0.630 | 500, 300 |
| Gradual | 0.7183 | 0.7211 | −0.602 | −0.578 | 500, 30 |

- Strong shrinkage wins: k = 500, so a skill with about 1,000 answers keeps two thirds of its fit.
- The fitted probabilities are clearly better (log-likelihood), but the ranking (AUC) improves very little.

**Fitted values across the 48 skills (median, with min–max):**

| Forgetting | L0 | T | S | H (days) |
|---|---|---|---|---|
| Sudden | 0.24 (0.09–0.37) | 0.19 (0.10–0.31) | 0.10 | **6.3** (3.5–20.7) |
| Gradual | 0.22 (0.09–0.32) | 0.19 (0.13–0.31) | 0.10 | **15.6** (3.7–28.7) |

- The fit finds that sudden forgetters need short half-lives, and gradual forgetters long ones.
- S sits at its upper bound (0.1) for most skills. The simulated slip, including the weaker-language gap, is higher than the spec allows.
- T is about twice the default: learners in the simulation learn faster than T 0.1 assumes.

## Seed 3: before vs after fitting (B, with A1 for reference; 95% intervals in the chart)

| Measure | Target | Sudden, default | Sudden, fitted | Gradual, default | Gradual, fitted |
|---|---|---:|---:|---:|---:|
| **Next-answer AUC (B)** | 0.75 or more | 0.649 | **0.658** | 0.708 | **0.714** |
| Next-answer AUC (A1) | | 0.735 | 0.735 | 0.760 | 0.761 |
| **Recovery error (B)** | under 0.1 | 0.099 | **0.083** | 0.085 | **0.073** |
| Recovery error (A1) | | 0.098 | 0.073 | 0.084 | 0.060 |
| False mastery, shown as mastered (B) | under 5% | 7.7% | 10.2% | 0.7% | 1.2% |
| Primary: +30-day correctness (B / A1) | B above A1, apart | 0.280 / 0.258 | 0.282 / 0.258 | 0.317 / 0.269 | 0.314 / 0.269 |
| Turns per mastered skill (B / A1) | B below A1 | 21.5 / 23.2 | 21.2 / 23.2 | 15.4 / 21.2 | 15.3 / 21.2 |
| Turns on known skills (B / A1) | lower | 49% / 57% | 50% / 57% | 62% / 64% | 60% / 64% |

## What it means

1. **Fitting makes the engine measure better.** Recovery error drops by 12–16% under both forgetting models, for B and for A1, since they share the engine.
2. **It barely moves AUC.**
   - B goes from 0.649 to 0.658 (sudden) and from 0.708 to 0.714 (gradual), still below 0.75.
   - Per-skill values can't capture the main source of uncertainty: learners differ much more from each other than skills do. The simulated learners each have their own L0, T, S and H.
   - B's sequences are also harder to predict than A1's, because B practises at the edge of what the learner knows.
3. **It doesn't change teaching.** The main score and turns per mastered skill are unchanged within noise. False mastery rises a little, because a higher fitted L0 and T reach the 0.95 display line sooner.
4. **The verdict still depends on the forgetting model.**
   - With gradual forgetting, B beats A1 clearly on the main outcome and on teaching speed.
   - With sudden forgetting, B ties.

## Recommendation

- **Keep the fitting code, with its switch off** (#190). It's ready for real data.
  - Per the spec, fit at 200+ learners and 3+ answers per skill.
  - Turn it on only if it beats the defaults on held-out AUC and log-likelihood on real data.
- **The next AUC lever is per-learner offsets** (Phase 3 in the spec). For example, one learner-level speed and slip factor, the way the forgetting factor is already learned in shadow. In this simulation, that is where the unexplained variation is.
- **Is a paid gate worth running now? No.**
  - Fitting doesn't change B against A1 in the canned runs, and a real-model run wouldn't settle the forgetting question.
  - The best next evidence is still real learners' review outcomes, which the forgetting factor is now logging in shadow on lms-test.
