# Knowledge tracing: answers on gate 1, and the plan for gate 2

Status: **plan only. Nothing is built or run until Mohamed says "go".** KT stays in shadow on lms-test, and on only for LT-SCHOOL-A. test.enara.app is frozen until Mohamed reopens it.

## Part 1. Answers to questions 1–3 (from the code and the gate 1 results)

### Q1. Which estimator scored A0 and A1?
**The KT engine, in all three conditions.** mastery-v1 was never scored.
- The sim runs `KT_ENGINE=shadow` for every school and `on` only for B. So every answer in A0 and A1 also goes through the KT engine and is written to `kt_ledger`.
- Recovery error, AUC and Brier come from those ledger rows. False mastery comes from `kt_mastery_state`.
- So "A1 measures better" (AUC 0.762 against B's 0.746) means the **same BKT engine** measured better on the answers A1 produced. It does not mean mastery-v1 measures better than BKT. We do not know yet how mastery-v1 compares.
- A1's 0% false mastery has a small base. On A1's answers, KT reached 0.95 on only 84 skills, against 254 in B. Fewer "mastered" calls means fewer chances to be wrong.
- **Fix in gate 2:** score mastery-v1's own estimate on the same answers, next to BKT's. Then we can state plainly which one measures better.

### Q2. When is "turns per mastered skill" counted?
**When the hidden state is mastered, not when the tutor declares it.**
- The metric is total turns ÷ skills that were not known (hidden) at the start and are known (hidden) at the end.
- B's 0.95 line does not inflate the count directly.
- It costs B turns in another way. B keeps teaching skills the learner already knows, because its estimate lags behind the truth. See the next section.

### The review lead (turn budget): confirmed in code, but it is not the main cause
- **The lead is true.** Neither the sim (`ktSim.ts:234`) nor the live tutor (`learningContext.ts:201`) passes `turnBudget`. So `reviewTurns = floor(20 × 0.2) = 4`, which is 4 of 6 turns in a 6-turn session.
- **A second issue makes it worse.** A wrong answer that is the skill's latest evidence counts as an "assessment error". In the sim every practice item is an assessment answer, so a single miss pushes that skill into review, mid-session.
- **What it actually cost.** I measured this with a free local run: canned tutor replies, 8 B learners × 30 turns, real session plan.

| What B's turns went to | Share |
|---|---|
| Review turns | 23% of turns (56 of 240) |
| …of which on the skill just missed (practice it would do anyway) | 73% |
| …of which on another skill | 6% of all turns |
| …of which on a skill the learner already knew | 9 turns |

- **The bigger cause.** Turns on a skill the hidden learner **already knew**:

| Condition | Share of turns on a known skill | Turns |
|---|---|---|
| B | **51%** | 123 of 240 |
| A1 | 31% | |
| A0 | 29% | |

  - B is slow to declare mastery. It needs 0.95 from default parameters, and production skills also need a confirming answer. So it keeps practising skills that are already learned.
  - On the plus side, B almost never teaches a skill whose prerequisites are unknown: 1 turn, against 47% of A1's turns and 69% of A0's.
  - These are small fake-mode numbers. The real run will log the same counters.

### Q3. Why is Math false mastery 9.3%?
**Mostly small numbers.** It is 4 wrong "mastered" calls out of 43, from 3 of the 40 learners. The interval is 0–20%. A0 and A1 had 0 out of 23 and 0 out of 25.

The three suspects:
- **Numeric guess rates: not the cause.**
  - Numeric items reach the engine as short-answer, which uses the fill-blank guess of 0.05.
  - The hidden learner uses the numeric guess, also 0.05. They match.
  - Math does have 12 true/false items (guess 0.5), but the engine knows that rate.
- **Multi-skill blame: not exercised.** Every sim item is tagged to exactly one skill, so the blame split never ran. This is a gap in the sim, not an explanation.
- **The fractions → ratio → equations chain: the likely cause, not yet proven.**
  - In the hidden learner, a skill learns at a quarter of the rate while a prerequisite is unknown.
  - The engine uses a fixed learning rate (T 0.1) and lowers only the starting level for missing prerequisites. So on skills deep in the chain it over-credits practice.
  - Math has the deepest chain, four steps from equivalent fractions to two-step equations.
- **Why I can't prove it yet:** gate 1 stored counts, not which skills were wrongly mastered. Gate 2 logs the skill of every answer and every false-mastery call.

## Part 2. Plan for gate 2 (items 4–11)

### Step 0. Real session shape from lms-test (read-only)
- Add a read-only `session-stats` action to `kt-lmstest-ops.yml`. It reports:
  - the median tutor turns per session;
  - the median sessions per learner per week, and the median gap between sessions;
  - only over real learners, leaving out test and sim accounts.
- No writes, and no test.enara.app.
- **Caveat:** lms-test may have very few real sessions. Its evidence backfill found 0. If fewer than 30 real sessions exist, I'll report the count and use a stated fallback for Mohamed to confirm: 10 turns, 3 sessions a week, 30 days, which is 13 sessions.

### PR A: `claude/tutor-kt-8-plan-tuning` (session plan and engine, tested)
- **Turn budget (lead):** `sessionPlan` gets the real session length.
  - The sim passes its turns per session.
  - The live tutor passes the school's median from Step 0, or a configured default.
- **Item 9, review only what is due:**
  - Missed answers no longer enter review. They stay with the current skill, or with errors-to-work-on.
  - `reviewTurns = min(due skills, round(budget × 0.2))`, and 0 when the budget is under 5.
- **Item 10, move-on lines:**
  - Recognition skills move on at 0.90.
  - Production skills keep 0.95 plus one unaided item.
  - Both lines are config in `KT_THRESHOLDS`, not code paths.
- **Item 11, a stricter "mastered":**
  - P ≥ the line, plus unaided correct answers on **two different days**.
  - A new state field, `unaided_correct_days`, holds distinct dates and is capped at a small list. The field is additive, so existing rows default to empty.
  - parents and teachers still see mastery-v1, so nothing changes on their screens.
- **Variant switches:** each rule can be turned on or off by a sim flag, so tuning needs no code changes between runs.
- Unit tests in `test/kt/plan.test.ts`, plus the E2E suite on the PR.

### PR B: `claude/tutor-kt-9-sim-v2` (simulation and metrics)
- **Item 4, spacing effect:**
  - After an unaided correct recall at or after the due time, the hidden half-life grows by a factor of 1.5 at each such recall. The factor is configurable.
  - Run with `--spacing on|off`, and report both.
  - The oracle tracks the true half-life in both modes.
- **Item 5, realistic schedule:**
  - The session days and turns come from Step 0, over at least 30 days.
  - Retention is measured at +7 and +30 days after the last session.
- **Item 6, seeds:**
  - Learner profiles and hidden draws are keyed on the seed, so seed 3 means new learners.
  - Tuning uses seeds 1–2 only. Seed 3 is run once, for the gate, after the variant is frozen.
- **Item 7, a tie is a tie:** a "B beats A0/A1" check passes only when B's 95% interval does not overlap either baseline's interval.
- **Item 8, primary outcome:**
  - Expected unaided correctness across **all** skills of the subject at +30 days.
  - The same turn budget applies in every condition. Failed tutor calls are counted, and the turn is still spent.
  - This is reported first, with its own pass rule.
- **Q1 and Q3 fixes:**
  - Score mastery-v1's estimate next to BKT on every answer.
  - Log the skill per answer and the skill of each false-mastery call.
  - Report false mastery under both definitions: P ≥ line only, and the item 11 rule.
  - Add a few two-skill items so the blame split is exercised.
- A fake-mode CI run stays on every sim PR.

### Seed protocol and variants
- **Tuning on seeds 1–2:** smaller, at 20 BKT and 5 continuous learners per subject, with spacing on.
  - A0 and A1 run once per seed, because the variants don't change them.
  - B runs 4 variants, each adding one change to the last:
    1. fixed turn budget;
    2. + due-only review;
    3. + 0.90 for recognition skills;
    4. + the two-day mastered rule.
  - I pick the variant that does best on the primary outcome across seeds 1–2, and report the pick before seed 3.
- **Gate on seed 3:** full size (40 + 10 per subject), the frozen variant, all three conditions. It runs twice: spacing on and spacing off.
- **Item 11 check:** report false mastery for Math and for continuous learners, with and without the two-day rule.

### Cost and time (assuming the fallback schedule: 13 sessions × 10 turns = 130 turns per learner per condition)
| Run | Turns (one tutor call each) | Learner-voice calls (Anthropic) | Voice cost |
|---|---:|---:|---:|
| Tuning, seed 1 (A0 + A1 + 4 B variants, 100 learners) | 78,000 | 78,000 | ≈ $330 |
| Tuning, seed 2 | 78,000 | 78,000 | ≈ $330 |
| Gate, seed 3, spacing on (200 learners × 3) | 78,000 | 78,000 | ≈ $330 |
| Gate, seed 3, spacing off | 78,000 | 78,000 | ≈ $330 |
| **Total** | **≈ 312,000** | **≈ 312,000** | **≈ $1,300** |

- **Basis:**
  - The voice uses the sim's current setting, `claude-opus-5-5` at low effort, at about 450 input and 120 output tokens per call (≈ $0.004).
  - Tutor and grader calls go to lms-test's own model on Modal, as in gate 1 (≈ 312,000 plus about 13% grader calls). That is about 10× gate 1.
- **Time:**
  - Gate 1 did about 700 calls a minute in 4 parallel jobs.
  - At 8 jobs, each run of about 78,000 turns takes about 2–3.5 hours.
  - About a day end to end, with a pause between tuning and seed 3 to report the pick.
  - Modal capacity and Anthropic rate limits are the main risks.
- **Cheaper option, for Mohamed to choose:**
  - Use template voice for the tuning runs on seeds 1–2, and the Anthropic voice only for the seed 3 gate. This costs ≈ $660.
  - Right or wrong never depends on the voice.
  - The standing rule says simulations run through the Anthropic API, so the default above uses it throughout.
- If Step 0 gives a different schedule, I'll rescale this table before any paid run.

### Order
1. Step 0, the read-only session stats. Report the numbers and rescale the cost.
2. PR A and PR B, each merged after the E2E suite passes. KT stays in shadow.
3. After Mohamed adds `ANTHROPIC_API_KEY` and says go: tuning on seeds 1–2, then report the pick.
4. Seed 3 gate, spacing on and off. Report to `docs/benchmarks/knowledge-tracing/<date>/`, with the chart.

**Needed from Mohamed:** "go"; the `ANTHROPIC_API_KEY` secret; the choice between the full Anthropic voice (≈ $1,300) and template voice for tuning (≈ $660).
