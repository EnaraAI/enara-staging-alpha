# Knowledge tracing gate 2: free tuning results (29 Nov 2026, interim)

![Tuning results](tuning-results.png)

**Status:** interim. 4 of the 12 seed 1–2 tuning runs are done. The rest, and the fast-track runs, are still running. No paid run has happened (there is no budget). The real-model gate on seed 3 waits for Mohamed.

## What these runs are

- **Code:** the real ENARA session plan and knowledge tracing engine (PRs #187 and #188).
- **Tutor replies:** canned. This makes the runs free.
- **Learners:** 20 simulated BKT learners per run, 5 per subject (Arabic, English, Math, Physics).
- **Schedules:**
  - **30-day:** the fallback Mohamed set (10 turns, 3 sessions a week, 30 days, 13 sessions). The real session shape on lms-test can be measured once #188 is deployed.
  - **Gate 1:** 5 sessions × 6 turns, to compare like for like.
- **Spacing effect:** on.
- **Limits:**
  - The canned grader marks every open answer right.
  - A0 (plain tutor) is not comparable without the real model.
  - These runs compare B's rule options, not the final gate.

## The rule changes tested

| Change | In the live defaults? |
|---|---|
| Lasting "mastered" status (only a failed unaided review removes it) | yes |
| T_eff: learning scaled by prerequisite mastery | yes |
| Real session length, so review takes floor(20%) of the turns | yes |
| Review covers due skills only | yes |
| Recognition skills move on at 0.90 | yes |
| Two-day rule, with a skill that only lacks its second day stepping aside for the rest of today | yes |
| Step aside at 0.8 | no: no gain, more false mastery |
| Only prerequisites with evidence count for L0_eff and T_eff | switch; being tuned |
| Cold-start fast track | switch; being tuned |
| Default half-life (H) of 7, 14 or 30 days | being tuned |

## Results

**1. Turns on skills the learner already knew (B, with A1 for reference)**

| Schedule | Old rules | New rules | A1 |
|---|---|---|---|
| 30-day | 59% | **46%** | 59% |
| Gate 1 | 50% | **46%** | 38% |

- On the realistic 30-day schedule, B is now well below A1.
- On gate 1's short schedule, B is still 8 points above A1. The rest is cold starts: the engine starts every skill at 0.2, but many simulated learners already know skills from day one, and B confirms each one before moving on.
- These changes did not move the number:
  - prerequisite scaling off;
  - evidence-only prerequisites;
  - H 14;
  - no two-day rule (44.5%);
  - step aside at 0.8 (41%, but with more false mastery).

**2. False mastery in B** (skills shown as mastered that the learner doesn't know; target under 5%)

| Setting | False mastery |
|---|---|
| New rules, H 7, 30-day | 9.8% |
| New rules, H 14, 30-day | 10.1% |
| Step aside at 0.8, 30-day | 13.4% |
| New rules, H 14, gate 1 | 3.6% |
| No two-day rule, gate 1 | 5.9% |

- **Cause:** almost every case is a skill the learner really learned and later forgot (12 of 13 at H 7, and 15 of 15 at H 14).
- The simulated fast forgetters have half-lives of 3–5 days, while the engine assumes 7 or more, so a skill is still shown as mastered after the learner forgot it.
- A longer H makes this worse, not better.
- **Next:** test a shorter default, H 4 (already queued).

**3. Recovery error** (the engine's estimate against the oracle; target under 0.1)
- B is under target on every setting: 0.085–0.097.
- T_eff hurts A0 and A1, where practice happens with untested prerequisites, because an untested prerequisite counts as 0.2.

| Condition | T_eff on | T_eff off |
|---|---|---|
| A0 | 0.132 | 0.097 |
| A1 | 0.119 | 0.093 |

- Counting only prerequisites with evidence brings A0 back to 0.101 on the 30-day schedule, against 0.121 with plain T_eff.

**4. 30-day schedule, new rules: B against the baselines**

| Measure | B | A0 | A1 |
|---|---|---|---|
| Primary: unaided correctness over all skills at +30 days | **0.300** | 0.242 | 0.260 |
| Turns per newly mastered skill | **19.8** | 47.3 | 25.0 |
| Recovery error | 0.091 | 0.121 | 0.082 |

- B leads on the primary outcome, but the 95% intervals overlap at 20 learners, so by the tie rule it is a tie.
- mastery-v1, scored on the same answers, measures worse than BKT: recovery error 0.28 against 0.09.

## Settings that work so far

- **Keep:** the new rules (lasting status, real session length, due-only review, recognition at 0.90, two-day rule with the step-aside).
- **Keep T_eff, but count only prerequisites that have evidence.** It leaves B unchanged and fixes A0's and A1's measurement.
- **Default H: not settled.** 7 and 14 give the same result, so 30 brings nothing. H 4 is being tested against false mastery.
- **Off:** step aside at 0.8.
- **Being tuned:** the cold-start fast track, after 2 or 3 right answers.

## Still running (free)

- The rest of seeds 1–2: H 30, evidence-only prerequisites at each H, and seed 2 for every setting.
- Stage 2: H 4, and the fast track after 2 or 3 right answers.
- Then a provisional canned seed 3 gate.
- The real-model seed 3 gate waits for budget.
