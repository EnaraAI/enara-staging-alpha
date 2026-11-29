# Knowledge tracing gate 2: provisional gate on seed 3 (29 Nov 2026)

![Provisional gate](provisional-gate.png)

**Status: PROVISIONAL, and not passed.** Free canned run: the tutor replies are canned, the canned grader marks every open answer right, and A0 (plain tutor) is not comparable without the real model. The real-model gate waits for budget.

## What ran

- **Code:** the engine and session plan deployed to lms-test today (#187 at 11:21 AM, #188 at 11:48 AM), plus the switches in #189.
- **Settings:** the ones chosen in tuning (`../tuning/`):
  - the new rules: lasting mastered status, real session length, review covers due skills only, recognition at 0.90, the two-day rule with the second-day step-aside;
  - T_eff from prerequisites with evidence only;
  - default half-life of 7 days;
  - **review line 0.9** (a mastered skill shows as due below 0.9);
  - learner forgetting and fast track off.
- **Learners:** seed 3, new learners never used in tuning. 160 BKT learners and 40 continuous learners: 40 + 10 per subject in Arabic, English, Math and Physics.
- **Spacing effect:** on.
- **Two schedules:**
  - **Fallback (the gate):** 30 days, 3 sessions a week, 10 turns, so 13 sessions and 130 turns per learner.
  - **Today's lms-test shape:**
    - from the read-only check: median 2 tutor turns per session, 1 session a week (441 sessions, 125 learners, last 90 days);
    - that is 5 sessions and 10 turns per learner in 30 days;
    - these look like test sessions, not real study.
- **Scale:** about 141,000 canned tutor and grader calls, 27 minutes, 0 errors. Cost: $0.

## Results: fallback schedule (BKT learners, 95% intervals)

| Check | Target | B (ENARA + KT) | A0 (plain) | A1 (ENARA today) | Result |
|---|---|---|---|---|---|
| **Primary: unaided correctness over all skills, +30 days** | B above both, intervals apart | **0.279** [0.259, 0.297] | 0.246 [0.229, 0.262] | 0.258 [0.240, 0.275] | **tie** (B highest; intervals overlap) |
| Retention, +7 days | B above both, apart | **0.414** [0.386, 0.439] | 0.310 | 0.340 [0.318, 0.361] | **pass** |
| Turns per newly mastered skill | B below both, apart | **22.0** [20.6, 23.4] | 50.0 | 23.2 [21.7, 24.9] | tie with A1; far below A0 |
| Turns on skills already known | reported | 51% | 50% | 57% | B below A1 |
| False mastery, shown as mastered (not due) | B under 5% | 10.0% [7.7, 12.9] | 3.8% | 6.0% | **fail** |
| False mastery, P ≥ 0.95 now | reported | 5.6% | 2.9% | 1.6% | |
| False mastery, lasting status including due | reported | 10.1% | 3.8% | 5.3% | |
| Recovery error vs the oracle | B under 0.1 | 0.102 [0.096, 0.107] | 0.100 | 0.098 | **fail** (just over) |
| Next-answer AUC | B 0.75 or more | 0.661 | 0.693 | 0.735 | **fail** |
| Next-item correctness after help | B above both, apart | 0.608 | 0.616 | 0.651 | **fail** |
| Share of turns that were review | reported | 15.4% | 0 | 0 | |

**mastery-v1 on the same answers, against BKT:**

| Measure | mastery-v1 | BKT |
|---|---|---|
| Recovery error | 0.27 | 0.10 |
| Brier score | 0.21 | 0.16 |
| AUC | 0.63 | 0.66 |

BKT measures better.

**Skills most often wrongly called mastered (B):**
- Arabic mubtada–khabar (identify): 15 times
- Math equivalent fractions: 11
- English present simple: 10
- Math adding and subtracting fractions: 10
- Physics distance and displacement: 9

## Results: today's lms-test shape (10 turns a month)

| Check | B | A0 | A1 |
|---|---|---|---|
| Primary, +30 days | 0.228 | 0.225 | 0.228 |
| Turns per newly mastered skill | 12.7 | 15.2 | 9.2 |
| Turns on known skills | 42% | 32% | 30% |
| False mastery, shown as mastered | 0% | | |
| Recovery error | 0.104 | | |
| Review share | 0% | | |

With 2 turns a session, no tutor makes a difference: B and A1 tie at 0.228, and there is no room for review (20% of 2 turns rounds down to 0). Knowledge tracing needs real study time to show its value.

## What it means, in plain words

1. **The gate is not passed, even in the free canned run.**
2. **What works:**
   - B keeps knowledge better after 7 days, by a clear margin.
   - B gets the highest score on the primary outcome, but still as a tie with A1 at 160 learners.
   - B needs far fewer turns than a plain tutor, and slightly fewer than ENARA today.
3. **False mastery stays around 10%.**
   - The 0.9 review line looked like 5.5% in tuning, but that was 20 learners per run. At 160 learners it is 10%.
   - The cause is the simulated learners' all-or-nothing forgetting: a skill can be lost entirely within days, while the engine's estimate decays smoothly.
   - Raising the review line further, or reviewing mastered skills on a fixed schedule, is the next lever. Both cost more review turns.
4. **Measurement got a little worse.** Recovery error is 0.102, against 0.075 at gate 1, and AUC is 0.661. The lasting status and the two-day rule make B practise more mixed skills, and the engine's default parameters fit them less well. Per-skill parameter fitting (Phase 3) is the planned fix.
5. **lms-test's current usage is too thin to measure anything.** We need real classes for a real session shape.

## Next

- **Free:**
  - test a stricter display, mastered only above 0.95 decayed, or a fixed review after 7 days, against false mastery;
  - look at why B's AUC fell.
- **Paid, waiting for approval:** the real-model gate on seed 3. The smallest version costs about $157–196 at most, or up to about $245 if longer sessions add 30% to the context.
- **KT on lms-test:** stays in shadow, and on only for LT-SCHOOL-A.
