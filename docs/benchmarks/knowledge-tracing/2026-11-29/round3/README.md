# Knowledge tracing gate 2, round 3: false-mastery fixes and the forgetting model (29 Nov 2026)

![Round 3 gate](round3-gate.png)

**Status: PROVISIONAL.** Free canned runs: the canned grader marks every open answer right, and A0 is not comparable. No paid run. KT stays in shadow on lms-test, and on only for LT-SCHOOL-A. No deploys in this round: the code is in draft PR #189, with every switch off by default.

## What Mohamed asked

1. **Against false mastery:**
   - (a) show "mastered" only while P ≥ 0.95;
   - (b) a fixed check-up review 7 days after mastery;
   - each on its own, then together.
2. **Check how much the result depends on the simulation's forgetting model:** add gradual forgetting (smooth decay, like the engine assumes) alongside today's sudden, all-at-once forgetting.
3. Choose on seeds 1–2, then run one provisional seed 3 gate at 160 BKT learners.

## What was built (#189)

- **Display line** (`displayLine`): a mastered skill shows as "mastered" only while its decayed P is at or above the line. Below it, the skill shows as learning, or as due once it's under the review line. Teach-next is unchanged: the lasting status still governs it.
- **Check-up** (`checkupDays`): a mastered skill not practised for N days becomes due for review.
- **Gradual hidden forgetting** (`--forgetting gradual`):
  - a known skill keeps a memory strength that decays smoothly toward its starting level;
  - a right answer has chance strength × (1 − S) + (1 − strength) × G;
  - the skill counts as known while its strength is at least 0.5;
  - practice refreshes the strength.
- **Tests:** 77 knowledge tracing tests pass.

## Choosing on seeds 1–2 (20 BKT learners per run, mean of two seeds)

| Setting | Forgetting | False mastery (shown as mastered) | Primary +30 days | Turns per mastered skill | Review share |
|---|---|---:|---:|---:|---:|
| Base (review line 0.8) | sudden | 10.2% | 0.302 | 19.0 | 11% |
| **(a) display line 0.95** | sudden | **1.9%** | 0.302 | 19.0 | 11% |
| (b) check-up after 7 days | sudden | 10.4% | 0.300 | 19.3 | 12% |
| (a) + (b) | sudden | 5.8% | 0.300 | 19.3 | 12% |
| Base | gradual | 0.6% | 0.337 | 14.5 | 12% |
| (a) display line 0.95 | gradual | 0.0% | 0.337 | 14.5 | 12% |
| (b) check-up after 7 days | gradual | 0.4% | 0.336 | 15.3 | 13% |
| (a) + (b) | gradual | 0.0% | 0.336 | 15.3 | 13% |

**Chosen: (a) alone.**
- It cuts false mastery the most, and changes nothing else, because it only changes what is shown.
- The check-up adds review without helping.

**Chosen settings:**
- the new rules (lasting status, real session length, due-only review, recognition at 0.90, two-day rule);
- T_eff from prerequisites with evidence only;
- H 7;
- review line 0.8;
- **display line 0.95**;
- check-up, learner forgetting and fast track off.

## Provisional gate on seed 3 (160 BKT + 40 continuous learners, 30-day schedule, 95% intervals)

| Check | Target | Sudden: B | Sudden: A1 | Sudden: result | Gradual: B | Gradual: A1 | Gradual: result |
|---|---|---|---|---|---|---|---|
| **Primary: +30-day correctness** | B above A0 and A1, apart | 0.280 [0.260, 0.299] | 0.258 [0.240, 0.274] | tie | **0.317** [0.299, 0.335] | 0.269 [0.250, 0.287] | **pass** |
| Retention +7 days | B above, apart | 0.413 | 0.340 | pass | 0.526 | 0.376 | pass |
| False mastery, shown as mastered | under 5% | 7.7% [4.1, 12.2] | 2.5% | **fail** | 0.7% | 0.0% | pass |
| False mastery, P ≥ 0.95 now | reported | 6.4% | 1.6% | | 0.7% | 0.0% | |
| False mastery, lasting status including due | reported | 11.7% | 5.3% | | 0.8% | 0.5% | |
| Recovery error | under 0.1 | 0.099 | 0.098 | pass | 0.085 | 0.084 | pass |
| Next-answer AUC | 0.75 or more | 0.649 | 0.735 | **fail** | 0.708 | 0.760 | **fail** |
| Turns per mastered skill | B below, apart | 21.5 | 23.2 | tie | **15.4** | 21.2 | **pass** |
| Turns on known skills | reported | 49% | 57% | | 62% | 64% | |
| Next-item correctness | B above, apart | 0.592 | 0.651 | fail | 0.663 | 0.685 | fail |
| **Checks passed** | | | | **2 of 7** | | | **5 of 7** |

- **A0 (plain tutor), primary outcome:** 0.246 sudden, 0.259 gradual.
- **mastery-v1, recovery error:** about 0.27 in B, against 0.085–0.099 for BKT.

## What it means

1. **The forgetting model decides the verdict.**
   - If real learners forget gradually, as the engine assumes, B clearly beats ENARA today on the main outcome and on teaching speed, with false mastery under 1%.
   - If they lose skills all at once, B only ties.
   - The simulation can't tell us which is true; only real learner data can.
2. **The 0.95 display line helps a lot under sudden forgetting** (10.2% → 1.9% in tuning), but at 160 learners it is 7.7%. Small runs keep overstating it.
3. **AUC fails in every setting** (0.65–0.71). B practises at the edge of what the learner knows, where outcomes are hardest to predict, so a lower AUC partly follows from the plan's design. It is still a measure the gate asks for.

## Is a real paid gate worth running now?

**Not yet.** My recommendation:
- **What a paid run would add:**
  - the real open-answer grader;
  - a real A0.
- **What it wouldn't settle:** B's and A1's choices come from code, so the paid run would not change the B-against-A1 picture much. It also can't settle the main open question, which is how real learners forget.
- **Better next step, free:**
  - keep KT in shadow;
  - turn it on for one real class (LT-SCHOOL-A is already on);
  - let real review outcomes show whether forgetting is sudden or gradual. The per-learner forgetting factor (#189) can already estimate this.
- **Then:** run the paid gate once the forgetting model is known, with the smallest version at ≤ $157–196 (up to ≈ $245 with longer sessions).
