# Mishkat retrain: results (1 Dec 2026)

**Verdict:** the bar is missed, so nothing was shipped. lms-test still serves `mishkat-ar-20261124-222e908b`.

**Backup:** `mishkat-bundles:/archive/mishkat-ar-20261124-222e908b`, byte-identical, made before any new bundle was written.

## Data
| What | Count |
|---|---:|
| Clean فصحى answers asked for / written / passed the proofreading pass / passed the code checks | 760 / 751 / 635 / 626 |
| Training rows (clean answers plus injected variants) | 2,585 |
| Held-out set: injected answers + their clean sources + today's 8 Arabic answers | 102 + 30 + 8 = 140 |

- **Hand check (50):** 39 of 40 injections were real errors (the one miss was fixed), and 10 of 10 clean answers were clean.
- **DeepSeek on lms-test:** 442 calls for the data (230k input and 261k output tokens), plus 132 v3b marking calls.

## Modal cost
GPU seconds from the runs, at the assumed $1.10/h for an A10G; CPU, memory and the backup job add a few cents.

| Run | GPU s | Cost |
|---|---:|---:|
| Round 1 | 215 | $0.07 |
| Round 2a | 143 | $0.04 |
| Round 2b | 1,018 | $0.31 |
| Round 2c | 133 | $0.04 |
| Round 2d | 147 | $0.05 |
| **Total** | **1,656** | **about $0.51** |

## The bar (best candidate: r2b)
r2b = over-score penalty 3, LAILA in stage 1 except the 200 re-check essays, all the constructed data.

| Bar line | Result | Pass? |
|---|---|---|
| 1. Never above the true label | 13 scores above it (round 1: 33) | No |
| 2. Lowers on errors (≥ 90%) | raw score lowered on 115 of 120 (95.8%); the rounded score drops in only 62 of the 77 cases where the label drops | No |
| 3. Beats v3b (exact agreement) | grammar 0.914 vs 0.835; mechanics 0.879 vs 0.583 (the old bundle: 0.743 and 0.643) | Yes |
| 4. No drop on LAILA (QWK) | grammar 0.386 vs 0.234, vocabulary 0.545 vs 0.430, but mechanics 0.379 vs 0.470 | No |

**What the 13 misses are:**
- **Borderline essays:** 1–3 grammar errors in 5–8 sentences, which the written mapping marks 1 and the model marks 2. Also a few vowel-letter (ى/ي) or hamza-heavy essays the mapping marks 0 for mechanics and the model marks 1.
- **Today's answers:** ar3 (grammar), ar4 (mechanics) and ar5 (colloquial).
- **Short answers:** 3.

**The tension:** a model harsh enough for line 1 is harsher than the LAILA human raters on real learner essays (line 4).

## Today's 10 answers (grammar / mechanics)
| Answer | True label | Now (old bundle) | r2b | v3b |
|---|---|---|---|---|
| ar1 strong essay | 2/2 | 2/2 | 2/2 | 2/2 |
| ar2 mid essay | 2/2 | 2/2 | 2/2 | 2/2 |
| ar3 grammar errors | 1/2 | 2/2 | 2/2 | 1/1 |
| ar4 spelling and hamza | 2/0 | 2/1 | 2/1 | 1/1 |
| ar5 colloquial (short) | 0/1 | 1/1 | 1/1 | 1/1 |
| ar6 very short, correct | 1/1 | 1/1 | 1/1 | 1/1 |
| ar7 strong (short) | 1/1 | 1/1 | 1/1 | 1/1 |
| ar8 grammar and spelling (short) | 1/0 | 1/1 | **1/0** | 1/1 |
| en1, en2 | 2/2, 1/1 | unchanged (English bundle not retrained) | — | — |

## Next options (owner's choice)
1. **Fine-tune the Arabic encoder** on this data, so the model sees agreement and case errors directly rather than through feature counts. About 1 hour of work and under $2.
2. **Review the mapping thresholds.** For example, essay grammar 2 while fewer than half the sentences have errors, which is closer to the rubric's "most sentences are correct". The labels would change, so this is the owner's decision.
3. **Ship r2b despite the miss,** relying on the LMS merge guard (Mishkat never raises a score above v3b's). This needs the owner's explicit waiver.
