# Plan: many-point short answers (r3, no training)

Written at 8:58 PM Cairo, 15 Dec 2026, before any new score. Owner-approved goal: make r3 beat DeepSeek B on Arabic short answers
by fixing questions whose model answer has many points. LMS track, branch `claude/lms-mishkat-sa-train`, no PR, nothing ships.
Nothing live: `mishkat-allam` is never called, no /health. No Anthropic. No DeepSeek output is used for tuning.

## Fairness
- The weak spot (q17, 9 points) was found on the test, which has been used once. This is the test's second use; the report says so.
- Diagnosis and every choice use only non-test data:
  - dev: questions 1, 8, 19, 21 (cached r3 P(1)s, wordings v1-v5);
  - the training questions with 2+ points: 5, 7, 13, 14, 15 (all their answers). r3 never trained on this set, and nothing is
    trained here, so they are clean data for r3.
- The choice is written to `mp_choice.json` and committed before the test is scored. The test is then scored once.

## What dev already shows (cached, no spend)
- On dev, the 5-point questions are calibrated: share of points found tracks teacher mark / 5, almost no false points on mark-0
  answers (q19 0.85, q21 0.84 QWK). Dev cannot show the many-point problem, so more non-test many-point data is needed.
- Combining wordings (min/max of v1, v3, v4, v5) does not beat v3 at 0.52 on dev.

## Step 1: one diagnosis job (r3 only, ephemeral `modal run`, app `mishkat-sa-ft`)
- Non-test training questions with 2+ points (5, 7, 13, 14, 15; 1,045 answers, 3,777 points): r3, wordings v1-v7.
- Dev (400 answers, 1,400 points): r3, the two new wordings v6 and v7 (v1-v5 are cached).
- New wordings (served request format, one point per request):
  - **v6 "this point only"**: v3, plus the other points listed in the task as "scored separately, not here"; level 0 also covers
    "only other points or general talk". Aims at one student sentence being credited to several overlapping points.
  - **v7 "specific content"**: v3 with levels that say a general remark on the topic does not count.
- About 29,000 requests of 32 tokens; estimate about $0.25.

## Step 2: candidates, all fixed now (CPU, no spend)
A **many-point rule** applies only when the model answer has n >= 5 points. Answers with n < 5 keep r3 as today (v3, cutoff 0.52),
so test questions 3, 6 and 22 cannot change.
- B0: r3 as today (v3, 0.52).
- C1 n-dependent cutoff: v3, cutoff for n >= 5 from the grid 0.02-0.98.
- C2-C6 other wordings: v1, v2, v5, v6, v7 each with its own cutoff for n >= 5.
- C7 mapping curve: mark = 5 x (share present, v3 at 0.52)^g, g in 0.5-3.0 (step 0.05).
- C8 isotonic: teacher mark against share present (v3 at 0.52), fitted on the non-test n >= 5 answers.
- C9 cap n: mark = 5 x min(k, c) / c, c from 2 to n.
- C10 stricter consensus: a point counts if min(P(1) v3, P(1) v6 or v7) >= cutoff.

## Selection rule (fixed now)
- Score: QWK (6 levels, rounding half up, as before) on the pooled non-test answers with n >= 5 (q13, q14, q19, q21; 639 answers).
- Ties: Pearson.
- A candidate replaces B0 only if it gains at least +0.01 on that score AND the pooled QWK on all non-test multi-point answers
  (q1, 5, 7, 8, 13, 14, 15, 19, 21) does not drop.
- If nothing passes, B0 stays and the test is not re-scored.

## Step 3: the test, once
- If the choice uses only v1-v5, the cached r3 P(1)s on the 500 (run 49600196559) are scored; no GPU.
- If it uses v6 or v7, one ephemeral job runs r3 with that wording on the 500 test answers' points only (2,300 requests).
- DeepSeek B marks are reused from run 49600196559 (no new DeepSeek calls).
- Report: overall QWK with CI; q17 and the other questions separately; the old 50; paired r3 - DeepSeek B with a 2,000-resample
  bootstrap CI. Constraint: overall must stay at or above 0.81.

## Budget and safety
- Estimate under $0.6 in all (diagnosis about $0.25, test about $0.15 if needed). Owner target: under about $2.
- Spend guard: stop if today's workspace bill reaches $11.00 (it was about $8.87), or on any spend-limit or disabled reply.
- Data stay on the runner; the artifact holds ids, marks and probabilities only.
