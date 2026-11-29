# Knowledge tracing gate 2: free tuning results, seeds 1–2 (29 Nov 2026)

![Tuning results](tuning-results.png)

## What these runs are

- **Code:** the real ENARA session plan and knowledge tracing engine, as deployed to lms-test today:
  - #187 at 11:21 AM;
  - #188 at 11:48 AM;
  - plus the switches in #189, which is not merged and has every switch off by default.
- **Tutor replies:** canned. No money is spent.
- **Learners:** 20 simulated BKT learners per run (5 per subject).
- **Seeds:** 1 and 2. Every setting ran on both.
- **Schedule:** 30 days, 3 sessions a week, 10 turns a session (13 sessions), with the spacing effect on.
- **Limits:**
  - the canned grader marks every open answer right;
  - A0 (plain tutor) is not comparable without the real model;
  - this is not the gate.
- **How to read the chart:** dot = mean of seeds 1–2; line = the widest 95% interval of the two seeds.
- **Common to every setting:** the new rules:
  - a lasting "mastered" status;
  - the real session length;
  - review covers due skills only;
  - recognition skills move on at 0.90;
  - the two-day rule, with a skill that only lacks its second day stepping aside for the rest of today.

## Results (B, mean of seeds 1–2)

| Setting | False mastery (shown as mastered, not due) | False mastery (P ≥ 0.95 now) | Turns on known skills | Primary: +30-day correctness | Turns per mastered skill | Recovery error |
|---|---:|---:|---:|---:|---:|---:|
| **H 7 (default)** | 10.2% | 1.4% | 48% | **0.302** | 19.0 | 0.094 |
| H 14 | 10.5% | 2.2% | 47% | 0.293 | 20.2 | 0.092 |
| H 30 | 8.4% | 5.8% | 48% | 0.298 | 17.6 | 0.083 |
| H 4 | 9.8% | 8.2% | 47% | 0.296 | 21.3 | 0.096 |
| H 7 + fast track after 2 | 11.8% | 1.1% | **44%** | 0.293 | 20.2 | 0.098 |
| H 7 + fast track after 3 | 10.5% | 4.7% | 49% | 0.302 | 18.1 | 0.094 |
| H 4 + fast track after 2 | 10.4% | 9.3% | 46% | 0.296 | 20.4 | 0.099 |
| H 7 + learner forgetting | **9.1%** | 12.9% | 47% | 0.293 | 19.4 | 0.093 |
| H 4 + learner forgetting | 10.9% | 6.8% | 48% | 0.293 | 20.7 | 0.093 |

A1 (ENARA today) in the same runs: 57% of turns on known skills, primary outcome 0.266, 23.4 turns per mastered skill.

**Recovery error for A0 and A1** (where practice happens with weak prerequisites):

| Setting | A0 | A1 |
|---|---:|---:|
| T_eff from all prerequisites | 0.120–0.122 | 0.080–0.091 |
| T_eff from prerequisites with evidence only | **0.100–0.102** | 0.080–0.091 |

Evidence-only prerequisites bring A0 back to the 0.1 line and make no difference to B.

## What we learned

1. **No setting gets false mastery under 5%.** Every setting lands between 8% and 12%, and the intervals overlap.
   - The cause is the review line, not the tuning:
     - a skill shows as mastered while its estimate stays at or above 0.8;
     - if the estimate is accurate, about 1 in 10 of those skills is one the learner has lost (the average of 1 − P over 0.8–1.0);
     - that is the number we see.
   - Almost every false case is a skill the learner learned and then forgot.
   - Reaching 5% needs a higher review line: a skill shows as "due" sooner and is reviewed more often. A free test at 0.9 is running now.
2. **Learner forgetting works as a detector.** After a few reviews, fast forgetters average a factor of 0.76 and slow ones 1.72.
   - It lowers false mastery only a little: 9.1% against 10.2% at H 7, which is within the noise.
   - It doesn't change turns on known skills.
3. **The default half-life barely matters on its own.**
   - H 4 adds turns: 21.3 per mastered skill.
   - H 30 is close to H 7 on most measures.
   - H 7 has the best primary outcome (0.302) and false mastery by P ≥ 0.95 of only 1.4%.
4. **The fast track after 2 right answers** cuts turns on known skills to 44%, but raises false mastery to 11.8%. After 3, it gains nothing.
5. **Against A1:**
   - B uses fewer turns on known skills (44–49% against 57%).
   - B needs fewer turns per mastered skill (18–21 against 23).
   - B has a higher primary outcome (0.29–0.30 against 0.27), though the intervals still overlap at 20 learners.

## Settings chosen so far

- **Keep:** the new rules; T_eff from **prerequisites with evidence only**; **H 7**.
- **Learner forgetting:** keep it built (#189), switch off for now. Turn it on if the 0.9 review-line test shows it helps there.
- **Fast track:** off. Its turn saving costs too much false mastery.
- **Open:** the review line, 0.8 or 0.9. This decides whether false mastery can reach 5%. Results in about 20 minutes.

## Next (all free)

1. The review-line test: 0.9 against 0.8, with and without learner forgetting, on seeds 1–2.
2. The read-only lms-test session shape (now running), to set the provisional gate's schedule.
3. The provisional canned gate on seed 3 at full size: 160 BKT + 40 continuous learners, so the intervals are tight. It's labelled provisional: canned grader, A0 not comparable.

The real-model gate waits for budget. The smallest one costs about $157–196 at most, before allowing for longer sessions (up to about $245); details in the chat.
