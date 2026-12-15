# Plan: Mishkat vs DeepSeek on Arabic short answers

Written at 6:25 PM Cairo, 15 Dec 2026. This is before any training and before any new score was seen. The owner's go came at 6:16 PM.

Branch: `claude/lms-mishkat-sa-train` (LMS track). No PR, nothing ships.
Modal: app `mishkat-sa-ft` and volume `mishkat-sa`, both new. All jobs are ephemeral `modal run`.
- The live `mishkat-allam` app is never called or touched, and there is no /health.
- r3 and the base weights are mounted read-only.
- No Anthropic. DeepSeek runs once, only for the baselines, and none of its output goes into training.

## Data and split (fixed now)
- Data: the Egyptian social-studies set, Zenodo 18630360, pinned by sha256 ee04db8b…. It is downloaded on the GitHub runner only and never committed.
  - After `cleanRows` it has 4,232 unique answers on 22 questions.
- **Test** (scored once, at the very end): questions 3, 6, 16, 17 and 22, 100 answers each, 500 in all.
  - These include run 2's original 50 (seed 20261215).
  - The other 90 per question are drawn with seed 20261218, 18 per teacher-mark bin (0–1, 1.5–2.5, 3–3.5, 4–4.5, 5), with any shortfall filled at random.
  - Result of the draw: 205 / 108 / 59 / 72 / 56 answers per bin. Question 17 has almost no high marks.
- **Validation**: 4 questions drawn with seed 20261219 from the non-test questions whose model answer has at least 2 points. The draw gave **1, 8, 19 and 21**.
  - 100 answers each (20 per bin, shortfall filled at random), 400 in all.
  - Never trained on. Used to choose the checkpoint, the wording set (K) and the cutoff.
- **Train**: the other 13 questions (2, 4, 5, 7, 9, 10, 11, 12, 13, 14, 15, 18, 20), 2,449 answers.
  - The code checks that no test or validation question reaches training.
- Code: `backend/src/scripts/mishkatSaSplit.ts` (it reuses `cleanRows`, `drawSample` and `pointsOf`).

## Prompts
- One request per point, in the served format.
  - v1, v2 and v3 are exactly `requestFor` from run 5.
  - **v4** = v3 with a generic stem ("أجب عن السؤال إجابة قصيرة.").
  - **v5** = v1's two levels, the point as the title, and the full model answer as context.
- P(point present) = P(1) at the level digit, from the top-20 logprobs, as the service computes it.
- Mark = 5 × (points counted) / (number of points). QWK is taken on 6 levels after rounding half up, as in run 5.

## Step 1: LoRA on r3 (warm start)
Two configs are trained in parallel on one L40S each, lr 5e-5, 1 epoch, with checkpoints at the half and at the end.

- **A, certain labels only.**
  - Mark 0 → every point absent (858 point rows).
  - Mark 5 → every point present (400 point rows, each in 2 wordings, so 800 rows).
  - Each row uses one of v1–v5, drawn with a seed.
- **B = A plus the middle marks as an answer-level soft target.**
  - 1,500 point rows from answers marked 0.5–4.5.
  - The target at the level digit is P(1) = mark / 5, a soft cross-entropy on the digit only.
  - B counts only if it wins on validation.
- No word-overlap guesses, no cross-question negatives, no DeepSeek labels.
- **Mix**, so nothing regresses: r3's own human-marked rows, rebuilt with r3's builder (commit 3b37b0aa3, read-only).
  - 300 AR-ASAG train rows and 150 LAILA rows from outside the 200.
- Recipe: the midlen/partial `train()`, with loss on the reply, length-bucketed batches, AdamW + cosine and bf16.

## Step 2: self-consistency
- **Why the wordings and not sampling:** P(1) at the digit does not depend on sampling. A sampled digit is just a coin flip with probability P(1), so it adds noise and no information. The real variation is therefore the 5 wordings.
- For each model and K = 1–5, the K wordings are the top K by validation QWK, each at its own best cutoff.
- P(1) is averaged over the K wordings. The cutoff is searched over 0.02–0.98 in steps of 0.02.
- The highest validation QWK wins (Pearson breaks ties), as in run 5.
- **"+ cutoff"** means K = 1. **"+ SC"** means the best K between 2 and 5.

## Choices made on validation only (committed before the test)
Validation job: r3 plus the 4 checkpoints (A-half, A-end, B-half, B-end), all 5 wordings, 7,000 requests per model.
- **Checkpoint:** the highest validation QWK over its K/cutoff options. r3 is kept if nothing beats it.
- **The 4 test configurations:**
  - r3 + cutoff
  - r3 + SC
  - new LoRA + cutoff
  - new LoRA + SC
- **"r3 as today"**: v3 with τ 0.52 (REPORT5 step 1), reported as well, unchanged.
- **Primary Mishkat entry:** whichever of the 4 has the highest validation QWK.
- The choices are written to `scripts/mishkat-sa/sa_choice.json` and committed before the test job starts.

## Step 3: the final test (once)
- **Mishkat:** r3 and the chosen checkpoint on the 500 answers, all 5 wordings, in one ephemeral job. The same job runs the LAILA-200 regression.
- **DeepSeek (a):** run 4's method B (fixed prompt, 1 call per answer, through tutor-relay, temperature 0).
  - Only an answer with no reply (a network error or timeout) is retried, once. A judged answer is never retried.
- **DeepSeek (b):** the live v3b engine (`gradeOpenAnswer`, as lms-test runs it, without Mishkat) on the same 500.
  - The item uses the points as a checklist, plus accuracy and clarity.
  - Mark = 5 × points / max. Points-only is also reported.
- **Metrics vs the teachers:** QWK with a 95% bootstrap CI (2,000 resamples), Pearson, exact, within-1, bias, and mid-range share (teacher 2–3.5 → predicted 1.5–3.5).
  - Every method is also scored on the answers that all methods marked.
- **Verdict:** a paired bootstrap of QWK(Mishkat primary) − QWK(DeepSeek B), over the same answers.
  - "Beats" means the 95% CI of that difference is above 0.
  - "Ties" means it includes 0.
  - "Behind" means it is below 0.
  - Questions are few (5), so a per-question table is shown too.
- **Regressions:**
  - LAILA-200: no trait may drop more than 0.03 against r3 in the same job.
  - Partial credit on the old 50 (a subset of the test): reported.
  - The 66 mid-length essays (inside LAILA-200): reference only.

## Budget and safety
- Estimate:
  - training about $1.0 (two parallel jobs, about 11 and 17 minutes)
  - validation about $0.3
  - test about $0.3
  - DeepSeek about $0.1 (B) plus about $0.3 (v3b)
  - total about $2.0, cap $4
- The bill is read before, between and after each job.
- The DeepSeek runner has a spend guard: it stops if today's workspace bill reaches $6.40 + $4.00 = $10.40.
- Any workspace-limit or disabled reply stops at once, and I tell main at once.
- Secrets are masked, and data and text never go into the artifact (ids, probabilities and marks only).
