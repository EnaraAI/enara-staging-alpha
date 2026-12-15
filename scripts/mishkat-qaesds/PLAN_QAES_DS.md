# QAES essays: Mishkat r3 vs DeepSeek (v3b). Plan, fixed before any new scoring

15 Dec 2026, 9:50 PM Cairo. LMS track, branch `claude/lms-mishkat-qaes-vs-ds` (no PR, no merge). Nothing live: `mishkat-allam` is never called or redeployed, no /health. No Anthropic. No DeepSeek output is ever used to fit or choose anything for Mishkat.

## Split
- **Dev (tune and diagnose only):** the 50 QAES essays of stage 1 (seed 20261215: 43 drawn by total-score band, 7 at random). Heavily looked at already.
- **Test (scored once, at the very end):** all the other **145** QAES essays. No subset: r3's outputs for them already exist (below), and v3b on 145 fits the budget.
- Why all 145 and not a subset: more essays give tighter CIs, and nothing extra is spent on Mishkat.
- Disclosed contact with the 145 before this plan: stage 1 scored all 195 in GPU job 3 (run 49560696811) and counted unreadable JSON replies over all 195; `m0_levels.py` printed the human level shares of all 195 (in REPORT_S1). No prediction was ever compared with a test label. Nothing below uses the 145 until the final step.
- Caveat: the dev 50 over-samples the lowest and highest total-score bands, so the test (84 of 145 in the 16–20 band) has fewer extremes. QWK on the test will likely be lower for every grader; the comparison is paired on the same essays.

## Scores used
- **r3 as today:** r3's per-level probabilities from stage-1 GPU job 3 (`r3_probs.jsonl`, group `qaes`, version `mishkat-r3-a28dd1e`, the live r3 weights and serving prompt, LMS Arabic essay rubric, task = QAES's own Arabic prompt). Level = top probability. No new GPU for the test. (The live run used our translated stem; on the 50 both read ~0 QWK, and only the Arabic-prompt group exists for the 145.)
- **v3b (DeepSeek):** the 50 from run 3b (49531131468), reused. The 145: one run of `mishkatEvalV3b.ts` as is (gradeOpenAnswer, two runs combined, tutor-relay, same flags, same stems), one batch, no retries. Spend bound in the script set so the real cost stays under about $1 (run 3b: $0.14 real for 50, about a quarter of the list-price estimate). Report how many essays it reached.
- **Humans:** QAES final marks mapped as before (relevance 0–2 as is; structure→grammar, mechanics, vocabulary, organization: 0–1→0, 2–3→1, 4–5→2). Rater 1 vs rater 2 on the same mapping.

## Fix 1: calibration and mapping on r3's probabilities (tuned on the 50 only)
Per trait, a continuous score, then two cut points into levels 0/1/2.
- Scores (8 candidates):
  1. own-trait logit, log p2 − log(p0 + p1)
  2. own-trait expected score, p1 + 2·p2
  3. mean of the 5 traits' logits (r3's overall quality signal)
  4. half own-trait logit + half mean logit
  5–8. each of 1–4 minus a length term: the residual after a least-squares fit of the score on log(word count), fitted on the training fold ("long means top" debias).
- Cut points: the pair that maximises QWK on the training essays (grid over the training scores' midpoints; ties go to the pair closest to the training human shares).
- Isotonic mapping is not a separate candidate: with 3 ordered levels, isotonic then rounding is a pair of cut points.
- **Selection by CV on the 50:** 5-fold CV stratified by human level, repeated 40 times (seed 20261215); out-of-fold levels pooled per repeat, QWK, mean over repeats. Per trait, the candidate with the best mean CV QWK wins.
- **Honest dev estimate:** nested CV (the 8-way choice made inside each outer fold), reported next to the chosen one.
- Freeze: the chosen candidate per trait is refitted on all 50, and its settings (score, length slope, cuts) are written to `frozen_fix.json` and committed **before** the test is scored.

## Fix 2: prompt changes (only if fix 1 clearly fails)
- Trigger: nested-CV QWK of fix 1 below v3b's QWK on the 50 on 3 or more traits.
- Then: r3 rescored on the 50 only, through the same request contract (QAES-style descriptors, stem wording), on the ephemeral scoring app, one GPU job; pick by the same CV; then one GPU job on the 145. Bill read before and after.

## Fix 3: training
Only if 1 and 2 clearly fail, only on non-test data, and it must pass both gates (LAILA-200 no trait down more than 0.03; short answers ≥ 0.81 on the 500-answer test). Not planned.

## Report on the 145 (once)
Per trait: QWK with 95% bootstrap CI (2,000 resamples of essays) for r3 as today, the frozen fix, and v3b; paired difference fix − v3b with a paired bootstrap CI; level shares against the humans; rater 1 vs rater 2. Cost and run links.
- Side check, if the fix would apply in production: the same frozen mapping on LAILA-200 essays of 250+ words (r3 probabilities from job 3), and short answers (unchanged: they never reach the long-essay path).

## Money
- Workspace bill today about $9.20 when this started. Stop everything at $12.50, or on any spend-limit or disabled reply. Target under about $3 in total; expected spend is only the v3b test run (about $0.40–0.80) unless fix 2 is triggered.

## Amendment 1 (9:54 PM Cairo, before the test or any new scoring; first written with a wrong clock time, 10:25 PM)
- **Mapping changed from max-QWK cuts to share-matched cuts.** On the dev 50, max-QWK cuts were unstable: nested CV 0.12 / 0.30 / 0.21 / 0.39 / 0.18 (task / grammar / vocabulary / organisation / mechanics), well below their own CV (0.26–0.48).
- Share-matched cuts put the two cut points where the training essays' level counts equal the training humans' counts. Nested CV: **0.28 / 0.36 / 0.39 / 0.41 / 0.25**. v3b on the same 50: 0.09 / 0.45 / 0.06 / 0.33 / 0.16.
- This is one extra look at the dev 50 (both mappings, nested CV), so the dev numbers are slightly optimistic. The test is untouched.
- Fix 2 is **not** triggered: fix 1's nested CV is below v3b on 1 trait (grammar), not 3.
- **Frozen (refit on all 50, `frozen_fix.json`):**
  - task: mean of the 5 traits' logits
  - grammar: half own logit + half mean logit, minus 3.92 × log(words)
  - vocabulary: mean logit
  - organisation: mean logit
  - mechanics: own logit minus 6.15 × log(words)
- Word count = whitespace tokens of the essay text, as in stage 1.
