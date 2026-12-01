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

---

# Round 3 (owner go, 1 Dec 2026 evening): mapping v2 + Arabic encoder fine-tune

**Verdict:** the bar is missed again, so nothing was shipped. lms-test still serves `mishkat-ar-20261124-222e908b`; the backup is unchanged.

## What changed
- **Mapping v2:**
  - Essays: 2 while fewer than half the sentences have an error of that kind, 1 up to 90%, 0 at 90% or more.
  - Short answers: any error → 0.
  - Calibration against 1,500 LAILA essays (not the 200 re-check essays): the best thresholds got QWK 0.301; the rubric-worded 0.5/0.9 got 0.297. It is recorded in `data/mishkat-constructed/laila-calibration.json`.
  - Every row was relabelled from its recorded errors, and 269 heavy-grammar essay variants were added to training (2,854 rows). The held-out set was relabelled only.
- **Encoder fine-tune:** CAMeLBERT-MSA, all weights, 3 epochs, run `20261201-cf871e6`.
  - Data: LAILA minus the 200 re-check essays (7,659), AR-AES (2,046), AR-ASAG (2,133), the pool ×2 (964) and the constructed rows ×2 (5,708).
  - The held-out texts were excluded.
- **Calibration shift:** learned on a 10% slice of the constructed training answers, never the held-out set, and written into the head's bias. For short answers it is −0.30 (grammar) and −0.20 (mechanics); for essays it is about 0.

## Candidates
| Candidate | Exact (grammar / mechanics) | Above the label | Rounded drop where the label drops | LAILA QWK (grammar / vocabulary / mechanics) |
|---|---|---:|---|---|
| r3a: FT encoder, LAILA in stage 1 | 0.921 / 0.864 | 19 | 69/85 | 0.521 / 0.644 / 0.297 |
| r3b: FT encoder | 0.929 / 0.857 | 18 | 70/85 | 0.586 / 0.699 / 0.607 |
| r3c: base encoder, LAILA in stage 1 | 0.871 / 0.807 | 26 | 64/85 | 0.457 / 0.605 / 0.419 |
| r4a: r3b + calibration | 0.857 / 0.900 | 8 | 74/85 | 0.607 / 0.687 / 0.602 |
| **r4b: r3b + calibration + over-score penalty 6** | **0.900 / 0.900** | **6** | **77/85** | **0.569 / 0.683 / 0.571** |
| Old bundle | 0.707 / 0.700 | | | 0.234 / 0.430 / 0.470 |
| v3b | 0.705 / 0.576 | | | |

## The bar for r4b
| Bar line | Result | Pass? |
|---|---|---|
| 1. Never above the true label | 6 scores above it: ar3 grammar 1 (label 0), ar4 mechanics 1 (label 0), and 4 borderline essays at 2 where the label is 1 | No |
| 2. Lowers on errors (≥ 90%) | raw score lowered on 98.3%, but the rounded score drops in only 77 of the 85 cases where the label drops | No |
| 3. Beats v3b | grammar 0.900 vs 0.705; mechanics 0.900 vs 0.576 | Yes |
| 4. No drop on LAILA | every criterion is higher, mechanics 0.571 vs 0.470 | Yes |

**Watch:** ar6 (very short and correct) drops to grammar 0 with the calibration shift. On the pool, 96.5% of correct short answers are still not scored down.

## Today's answers under r4b (grammar / mechanics)
| Answer | True label (v2) | Now (old bundle) | r4b |
|---|---|---|---|
| ar1 | 2/2 | 2/2 | 2/2 |
| ar2 | 2/2 | 2/2 | 2/2 |
| ar3 | 0/2 | 2/2 | 1/2 |
| ar4 | 2/0 | 2/1 | 2/1 |
| ar5 | 0/1 | 1/1 | **0/1** |
| ar6 | 1/1 | 1/1 | 0/1 (too low) |
| ar7 | 1/1 | 1/1 | 1/1 |
| ar8 | 0/0 | 1/1 | **0/0** |
| en1, en2 | | unchanged | |

## Modal cost
| Item | Cost |
|---|---:|
| Round 3: fine-tune (549 GPU s) | $0.17 |
| Round 3: five head runs | $0.65 |
| **Round 3 total** | **about $0.81** (cap $3) |
| **All rounds** | **about $1.32** |

These are estimates from GPU seconds at $1.10/h.

---

# Round 4 (owner go, 1 Dec 2026 night; cap $1)

**Verdict:** the bar is missed, so nothing was shipped. lms-test still serves `mishkat-ar-20261124-222e908b`; the backup is unchanged.

## What changed
- **More essay level 0 (training only):**
  - mechanics 0: +265 essays;
  - grammar 0: +36 essays, each repeated 3 times. The grammar injectors find too few places in most essays to reach 90% of sentences.
- **Short-answer calibration shift:** capped so that no clean short answer drops below 0.5.
- **Bar line 5:** every clean short answer in the held-out set keeps 1/1.

## Candidates
| Candidate | Exact (grammar / mechanics) | Above the label | Rounded drop where the label drops | LAILA QWK (grammar / vocabulary / mechanics) | Clean short answers keep 1/1 |
|---|---|---:|---|---|---|
| **r5a: shift capped by clean constructed answers (short answers −0.12 / −0.20)** | **0.950 / 0.850** | **8** | **79/85** | **0.578 / 0.701 / 0.520** | **17 of 17** |
| r5b: shift also capped by the pool (short answers 0 / 0) | 0.936 / 0.807 | 17 | 70/85 | 0.578 / 0.701 / 0.520 | 17 of 17 |

## The bar for r5a
| Bar line | Result | Pass? |
|---|---|---|
| 1. Never above the true label | 8 scores above it: ar3 grammar 1 (label 0), ar4 mechanics 1 (label 0), ar8 grammar 1 (label 0), and 5 borderline essays at 2 where the label is 1 | No |
| 2. Lowers on errors | raw score lowered on 95.9%, but the rounded score drops in only 79 of the 85 cases where the label drops | No |
| 3. Beats v3b | grammar 0.950 vs 0.705; mechanics 0.850 vs 0.576 | Yes |
| 4. No drop on LAILA | grammar 0.578, vocabulary 0.701, mechanics 0.520 (old: 0.234 / 0.430 / 0.470) | Yes |
| 5. Clean short answers keep 1/1 | 17 of 17, ar6 included | Yes |

## Today's answers under r5a (grammar / mechanics)
| Answer | True label (v2) | Now (old bundle) | r5a |
|---|---|---|---|
| ar1 | 2/2 | 2/2 | 2/2 |
| ar2 | 2/2 | 2/2 | 2/2 |
| ar3 | 0/2 | 2/2 | 1/2 |
| ar4 | 2/0 | 2/1 | 2/1 |
| ar5 | 0/1 | 1/1 | **0/1** |
| ar6 | 1/1 | 1/1 | 1/1 |
| ar7 | 1/1 | 1/1 | 1/1 |
| ar8 | 0/0 | 1/1 | 1/**0** |
| en1, en2 | | unchanged | |

## Modal cost
| Item | Cost |
|---|---:|
| Round 4 | about $0.12 (cap $1) |
| All rounds | about $1.44 |

These are estimates from GPU seconds at $1.10/h.

## Why it stops here
The rest of line 1 comes from two places:
- **Essay level 0** (ar3 grammar, ar4 mechanics): very few examples, because injection by code reaches 90% of sentences in only a few essays.
- **A handful of essays on the 50% line.**

More rounds of the same kind give diminishing returns. A real fix needs real learner essays marked at level 0, or a broader grammar injector.
