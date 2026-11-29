# Knowledge tracing gate: the experiment and its results (29 Nov 2026)

![Gate results](gate-results.png)

## What we tested

**Question:** does ENARA teach better when it knows what each learner has mastered? This feature is called knowledge tracing (KT).

**How:** we ran simulated learners through the real ENARA tutor on lms-test and compared three tutors:

| Condition | What it is |
|---|---|
| **A0** plain tutor | The same AI tutor with no learner model. |
| **A1** ENARA today | Today's mastery-v1 picks what to teach. |
| **B** ENARA + KT | The new KT engine tracks each skill (BKT with forgetting) and plans the session: review first, then the next ready skill, then move on at 95% mastery. |

**The learners:**
- Each simulated learner has a hidden true state per skill. It learns from practice, learns less from explanations (30% of the practice rate), and forgets over time.
- The tutor never sees that hidden state. It only sees the learner's answers, just like a real student.
- Because we know the hidden truth, we can score how well each tutor *measures* the learner and how well it *teaches* them.
- Two kinds of learner:
  - **160 BKT learners**, whose hidden model matches the engine's assumptions. This is the gate.
  - **40 "continuous" learners**, who learn slowly and gradually. This is a stress test.

**The setup:**
- **Subjects:** Arabic, English (EFL), Math and Physics, with 12 skills and 72 items each.
- **Sessions:** 5 per learner on days 0, 1, 3, 6 and 10, with 6 turns each.
- **Tutor model:** the same in all conditions (DeepSeek V4.1 Flash, lms-test's tutor). Open answers were graded by that model.
- **Scale:** about 32,000 model calls in 45 minutes, with 2 failed calls and 0 errors.
- **Benchmark:** an "oracle" BKT that knows each learner's true parameters. It is the best estimate any BKT tracker could reach.

## What we measured

| Metric | Meaning | Gate target |
|---|---|---|
| Recovery error | How far ENARA's mastery estimate is from the oracle's | B < 0.1 |
| Next-answer AUC | How well the estimate predicts the next right or wrong answer | B ≥ 0.75 |
| False mastery | Share of skills marked "mastered" that the learner hasn't truly mastered | B < 5% |
| Turns per mastered skill | Teaching speed | B lowest |
| Retention +7 / +30 days | Expected correctness later, without help | B highest |
| Next-item correctness | Correct on the next item after help | B highest |

## Results (BKT learners, all subjects; 95% intervals in brackets)

| Metric | B (ENARA + KT) | A0 (plain) | A1 (today) | Pass? |
|---|---|---|---|---|
| Recovery error | **0.075** [0.070–0.081] | 0.085 | 0.069 | ✓ |
| Next-answer AUC | **0.746** [0.730–0.760] | 0.721 | 0.762 | ✗ just under |
| False mastery | **3.5%** [1.2–6.5%] | 2.5% | 0% | ✓ |
| Turns per mastered skill | **15.8** [14.6–17.2] | 15.4 | 13.9 | ✗ |
| Retention +7 days | **0.281** | 0.269 | 0.272 | ✓ (intervals overlap) |
| Retention +30 days | **0.227** | 0.225 | 0.225 | ✓ (intervals overlap) |
| Next-item correctness | **0.576** | 0.439 | 0.513 | ✓ |

**Gate: not passed (5 of 7).**

**Per subject (B):**

| Subject | Recovery error | AUC | Turns per mastered skill (B / A0 / A1) |
|---|---|---|---|
| Arabic | 0.068 | 0.752 | 16.2 / 12.4 / 13.2 |
| English | 0.069 | 0.725 | 14.8 / 17.4 / 12.9 |
| Math | 0.085 | 0.730 | 17.4 / 15.6 / 16.7 |
| Physics | 0.080 | 0.767 | 15.2 / 17.4 / 13.3 |

In Math, false mastery for B was 9.3%. Every other subject was under 5%.

**Continuous learners (stress test):**
- False mastery: B 67%, A0 84%, A1 76%.
- AUC: B 0.60.
- All three tutors call these learners "mastered" too early. B does so the least.

## What it means

- **Measuring: good.** KT tracks learners within 0.075 of the oracle, using default parameters only.
- **Teaching: not faster yet.** B needs about 2 more turns per mastered skill than ENARA today.
  - B's own rules cause this: up to 20% of turns go to review, and it waits for 95% before moving on.
  - Those same rules lift next-item correctness to the best of the three (0.576).
- **Retention: small gains.** By design, the simulated learners' forgetting does not slow with review. So review can only help by relearning.
- **AUC: one point short.** Fitting parameters per skill (Phase 3) should close it.

## Caveats

- **Learner wording came from templates, not an AI voice,** because there is no Anthropic key. Right or wrong answers never depended on the wording, so the numbers stand.
  - To re-run with the AI voice: add the `ANTHROPIC_API_KEY` repository secret and push to `claude/tutor-kt-sim-run`.
- **One seed.** Intervals are bootstrap over learners.

## Next steps (recommended)

1. **Keep KT in shadow** on lms-test, and on only for LT-SCHOOL-A.
2. **Tune the session plan, then re-run this gate.** Candidate changes:
   - review only when it is due;
   - a lower move-on line for recognition skills;
   - a stricter review budget.
3. **Add the Anthropic key** so the re-run uses the real learner voice.

Full tables: `gate/report.md`. Raw numbers: `gate/results.json`.
