# Learning-science methods: final simulation report (30 Nov 2026)

These are free canned runs only: no paid model calls, seed 5, condition B. Each comparison is ENARA + KT today against ENARA + KT + the method, using the same learners and a paired bootstrap with a 95% interval. The numbers are for BKT learners.

The no-harm bar fails a method if any of these happens:
- +30-day correctness goes lower;
- false mastery goes higher;
- turns per mastered skill rise by more than 5%;
- turns on known skills go higher.

## Results

"No effect" means the simulated learners get no benefit from the method itself, so this is the no-harm test. "Paper effect" means they get the benefit the papers report, so this is a plumbing check. Columns:
- **+30-day**: +30-day correctness.
- **False mastery**: shown as mastered while not really known.
- **Turns/mastered**: turns per mastered skill.
- **On known**: share of turns spent on skills already known.

| Method | Effect | Forgetting | +30-day | False mastery | Turns/mastered | On known | No-harm bar |
|---|---|---|---|---|---|---|---|
| 1 Retrieval first | none | sudden | 0.267 → 0.293 (+0.026) | 0.057 → 0.049 | 21.3 → 20.9 (−1.8%) | 0.483 → 0.505 (+0.022) | FAIL: on known |
| | none | gradual | 0.307 → 0.316 (+0.009) | 0.007 → 0.003 | 15.3 → 16.0 (+4.3%) | 0.615 → 0.643 (+0.028) | FAIL: on known |
| | paper | sudden | 0.232 → 0.319 (+0.087) | 0.133 → 0.020 | 21.3 → 19.6 (−7.9%) | 0.506 → 0.539 | PASS |
| | paper | gradual | 0.271 → 0.353 (+0.082) | 0.013 → 0.000 | 15.2 → 15.9 (+4.0%) | 0.607 → 0.614 | PASS |
| 2 Spacing (1 review turn in 2-turn sessions) | none | sudden | 0.228 → 0.225 (−0.003) | 0.000 → 0.103 | 11.7 → 18.1 (+55%) | 0.419 → 0.459 | FAIL: all four |
| | none | gradual | 0.231 → 0.237 (+0.006) | 0.000 → 0.000 | 10.1 → 12.4 (+23%) | 0.488 → 0.564 | FAIL: turns, on known |
| | paper | sudden | 0.195 → 0.193 | 0.000 → 0.111 | 11.6 → 17.0 (+48%) | 0.382 → 0.417 | FAIL: turns |
| | paper | gradual | 0.196 → 0.200 | 0.000 → 0.000 | 10.4 → 13.2 (+27%) | 0.463 → 0.541 | FAIL: turns, on known |
| 3 Fading (math + physics) | none | sudden | 0.271 → 0.271 (0.000) | 0.037 → 0.076 (interval crosses 0) | 20.3 → 19.4 (−4.5%) | 0.505 → 0.538 (+0.033) | FAIL: on known |
| | none | gradual | 0.308 → 0.314 (+0.006) | 0.013 → 0.000 | 15.3 → 15.0 (−2.3%) | 0.628 → 0.640 | PASS |
| | paper | sudden | 0.215 → 0.223 | 0.143 → 0.172 | 20.0 → 18.7 (−6.5%) | 0.540 → 0.545 | PASS |
| | paper | gradual | 0.255 → 0.260 | 0.024 → 0.000 | 14.6 → 14.0 (−4.3%) | 0.637 → 0.662 | PASS |
| 4 Interleaving | none | sudden | 0.267 → 0.269 | 0.057 → 0.076 | 21.3 → 22.6 (+6.3%) | 0.483 → 0.522 | FAIL: turns, on known |
| | none | gradual | 0.307 → 0.303 (−0.004) | 0.007 → 0.005 | 15.3 → 16.3 (+6.8%) | 0.615 → 0.638 | FAIL: +30-day, turns, on known |
| | paper | sudden | 0.232 → 0.231 | 0.133 → 0.095 | 21.3 → 23.5 (+10%) | 0.506 → 0.527 | FAIL: turns |
| | paper | gradual | 0.271 → 0.268 | 0.013 → 0.000 | 15.2 → 16.8 (+10%) | 0.607 → 0.660 | FAIL: turns, on known |
| 5 Load caps | none | both | identical to today by design (the canned tutor's drafts are never over the caps) | | | | PASS (trivially) |
| | paper | sudden | 0.232 → 0.237 | 0.133 → 0.057 | 21.3 → 20.2 (−5.4%) | 0.506 → 0.495 | PASS |
| | paper | gradual | 0.271 → 0.270 | 0.013 → 0.000 | 15.2 → 15.0 (−1.4%) | 0.607 → 0.599 | PASS |
| All five together | none | sudden | 0.267 → 0.290 (+0.023) | 0.057 → 0.035 | 21.3 → 23.0 (+8.0%) | 0.483 → 0.554 | FAIL: turns, on known |
| | none | gradual | 0.307 → 0.311 | 0.007 → 0.000 | 15.3 → 18.0 (+17.5%) | 0.615 → 0.668 | FAIL: turns, on known |
| | paper | sudden | 0.232 → 0.333 (+0.101) | 0.133 → 0.038 | 21.3 → 21.6 (+1.2%) | 0.506 → 0.616 | FAIL: on known |
| | paper | gradual | 0.271 → 0.364 (+0.093) | 0.013 → 0.000 | 15.2 → 17.7 (+16.4%) | 0.607 → 0.662 | FAIL: turns, on known |

![chart](learning-science-results.png)

Sample sizes:
- **No-effect runs:** 40 learners per subject (+10 continuous).
- **Paper-effect runs:** 10 learners per subject (+2 continuous).

Fading changes only procedural subjects, so it was compared on math and physics only.

## What it means

- **Spacing (2) and interleaving (4) cost turns and give nothing back.** Both clearly fail. Keep them off.
- **Retrieval first (1) and fading (3) fail only on "turns on known skills", by +0.02 to +0.03.** Neither lowers +30-day correctness. Retrieval first raises it even with no teaching effect. The likely reason for the extra known-skill turns is that learners know more with the method on, so more turns land on skills they already know. This is likely, not proven. Under the bar as written, both fail.
- **Load caps (5) passes,** but the simulation can't really test it. The real effect is the tutor rewriting overlong turns, which only the live model does. It also still waits on your iPhone check.

## Recommendation for LT-SCHOOL-A (your decision; nothing has been switched)

1. **Retrieval first** (`retrievalFirst`): **on**. This needs you to accept the "turns on known" exception above. It gives the biggest +30-day gain and is the best-supported method in the papers.
2. **Fading** (`fadeByMastery`): **on**, with the same exception. It is neutral to slightly positive and affects procedural subjects only.
3. **Load caps** (`ENGINE_V2 loadCaps`): **on after your iPhone check**.
4. **Spacing** (`reviewFloor`, `ktReviewSource`) and **interleaving** (`interleaveReview`): **off**.

If you'd rather keep the bar strict, only load caps qualifies.

## Deploys to lms-test (Cairo time, all passed the health check)

| PR | What | Deployed |
|---|---|---|
| #194 | Plan | 10:59 AM |
| #195 | Simulation move model | 11:03 AM |
| #196 | Retrieval first | 11:16 AM |
| #197 | Spacing | 11:35 AM |
| #198 | Fading | 11:53 AM |
| #199 | Interleaving (one E2E re-run for unrelated scenario 41; one hung deploy check re-run) | 12:35 PM |
| #200 | Load caps | 12:50 PM |

All switches are off by default. KT stays in shadow, on only for LT-SCHOOL-A.

## Notes

- **Splitting across GitHub Actions** was not done. When the "split them" message came, only 5 runs were left, about 10 minutes from done, which was faster than setting up a matrix. One run had been lost to the earlier disk-full crash; it was re-run locally and finished at 3:27 PM.
- **Seed 4** wasn't needed: none of the methods has a threshold that was tuned. Every number above is on seed 5.
- **The paper effects are assumptions written into the simulated learners.** They show the wiring works, not that the methods work for real learners.
- **Not tested:** retrieval first + fading + load caps together, without spacing and interleaving. That would take one more free run (about 1 hour) if you want it before switching on.

## Combined run: retrieval first + fading + load caps (owner go, 30 Nov 2026)

The same set-up as above. The bar for this combination: +30-day correctness not lower, false mastery not higher, and turns per mastered skill at most 5% higher. "Turns on known" is waived by the owner.

| Effect | Forgetting | +30-day | False mastery | Turns/mastered | On known (waived) | Bar |
|---|---|---|---|---|---|---|
| none | sudden | 0.267 → 0.294 (+0.027 [+0.021, +0.032]) | 0.057 → 0.060 (interval crosses 0) | 21.3 → 20.8 (−2.3%) | +0.029 | PASS |
| none | gradual | 0.307 → 0.318 (+0.010 [+0.007, +0.014]) | 0.007 → 0.003 | 15.3 → 15.9 (+3.9%) | +0.021 | PASS |
| paper | sudden | 0.232 → 0.329 (+0.097) | 0.133 → 0.017 | 21.3 → 18.6 (−12.5%) | +0.046 | PASS |
| paper | gradual | 0.271 → 0.352 (+0.081) | 0.013 → 0.000 | 15.2 → 15.2 (0.0%) | +0.028 | PASS |

Result: switch on retrievalFirst and fadeByMastery for LT-SCHOOL-A (KT_METHODS). Load caps stay off until the iPhone check.
