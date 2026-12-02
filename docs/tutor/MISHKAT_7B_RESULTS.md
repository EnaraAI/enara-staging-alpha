# Mishkat 7B: ALLaM fine-tune results (2 Dec 2026)

**Setup**
- **Model:** ALLaM-7B-Instruct-preview, commit a28dd1e. The model card says `license: apache-2.0` and the model is not gated.
- **Training:** LoRA (r 16) on Modal.
- **Evaluation:** vLLM on one L40S, scale-to-zero.
- **Scope:** offline only. lms-test and test.enara.app were not touched.
- **Results data:** branch `claude/tutor-mishkat-7b-results-ft` (numbers and levels by id only).

**Rounds**

| Round | Training data | Epochs |
|---|---|---|
| r0 | none (zero-shot) | — |
| r1 | human-scored English (ELLIPSE, ASAP 2.0), AR-ASAG, model-marked pools, constructed and book data; about 14.8k examples | 1 |
| r2 | r1 data + LAILA (minus the 200 re-check essays) + AR-AES + Saudi DeepSeek answers | 2 |
| r3 | same mix as r2, with the Saudi labels cleaned and capped by the fusha rule; 27,034 examples | 2 |

- **r2** was stopped by the owner after about 34 minutes of training, with no evaluation.
- **LAILA and AR-AES** are in training by owner decision; he accepts the licence risk. The 200 LAILA re-check essays stay held out.
- **r3's Saudi cleaning:** closed items removed; 219 garbled model answers removed by a DeepSeek check.

## The target, stated honestly
- **Within-1-level agreement on ENARA's 0–2 scale** is the owner's 95% target.
  - It is met on every criterion of every set in r1 and r3, at 0.975–1.00.
  - On a 3-level scale it is close to automatic: human raters (0.98–0.995), v3b and Mishkat also pass it.
- **The meaningful bar** is exact agreement and QWK against human raters, set next to how often two human raters agree with each other.

## Results (exact agreement / QWK)

**LAILA, 200 Arabic essays (re-check set, held out)**

The labels are the dataset's final (combined) scores. The fair comparison is the model against a single rater, set next to rater 1 against rater 2.

| Criterion | r1 | r3 | r3 vs rater 1 | r3 vs rater 2 | Rater 1 vs rater 2 | v3b (same 200) | Mishkat r6b |
|---|---|---|---|---|---|---|---|
| grammar | 0.64 / 0.31 | **0.82 / 0.75** | 0.79 / 0.68 | 0.76 / 0.67 | 0.73 / 0.61 | 0.60 / 0.16 | 0.69 / 0.57 |
| mechanics | 0.59 / 0.45 | **0.82 / 0.72** | 0.81 / 0.69 | 0.81 / 0.71 | 0.74 / 0.61 | 0.68 / 0.30 | 0.75 / 0.58 |
| organisation | 0.64 / 0.47 | **0.83 / 0.79** | 0.76 / 0.72 | 0.79 / 0.73 | 0.73 / 0.68 | 0.70 / 0.59 | 0.70 / 0.58 |
| task completion | 0.83 / 0.52 | **0.92 / 0.86** | 0.88 / 0.79 | 0.89 / 0.76 | 0.86 / 0.78 | 0.73 / 0.53 | 0.59 / 0.47 |
| vocabulary | 0.68 / 0.49 | **0.82 / 0.76** | 0.78 / 0.70 | 0.75 / 0.67 | 0.66 / 0.57 | 0.66 / 0.46 | 0.72 / 0.60 |

- **Against a single rater,** r3 agrees with each rater as well as or better than the two raters agree with each other, on every criterion.
- **It beats v3b and Mishkat r6b on every criterion.**
- **Caveat:** LAILA training and test share the same prompts and the same rater pool. Unseen Saudi classroom essays may be harder.

**ELLIPSE test, 200 English essays (the same 200 as v3b)**

| Criterion | r1 | r3 | v3b | Mishkat English |
|---|---|---|---|---|
| grammar | 0.70 / 0.56 | 0.67 / 0.51 | 0.60 / 0.11 | 0.62 / 0.42 |
| mechanics | 0.67 / 0.51 | 0.68 / 0.48 | 0.60 / 0.13 | 0.62 / 0.41 |
| organisation | 0.64 / 0.45 | 0.61 / 0.39 | 0.54 / 0.33 | 0.60 / 0.30 |
| vocabulary | 0.73 / 0.48 | 0.70 / 0.37 | 0.64 / 0.21 | 0.67 / 0.47 |

- **r3 still beats v3b on every criterion.**
- **But r3 slipped slightly from r1** on English QWK, and its vocabulary is below Mishkat English (0.37 vs 0.47).
- ELLIPSE publishes no two-rater split, so there is no human-human row.

**Other sets**

| Set | r1 | r3 |
|---|---|---|
| ASAP 2.0, 2 held-out prompts (holistic) | 0.81 / 0.67 | 0.80 / 0.68 |
| AR-ASAG, held-out questions (content) | 0.69 / 0.70 | 0.73 / 0.76 |

**Saudi simulation, 320 answers**
- Reference = the criteria where markers A (Sonnet) and B (Opus) agree. A vs B overall agreement is 0.89–0.95.

| Criterion | r1 | r3 |
|---|---|---|
| grammar | 0.62 / 0.56 | 0.68 / 0.63 |
| mechanics | 0.68 / 0.64 | 0.80 / 0.78 |
| organisation | 0.79 / 0.79 | 0.60 / 0.65 |
| task completion | 0.85 / 0.22 | 0.92 / 0.57 |
| vocabulary | 0.92 / 0.92 | 0.70 / 0.73 |

- Grammar, mechanics and task completion rose. Organisation and vocabulary fell.
- The model is still well below the A vs B agreement on this set.

**Saudi held-out books, 418 answers** (DeepSeek-marked; agreed and fusha-capped labels)

| Criterion | r3 |
|---|---|
| content | 0.94 / 0.90 |
| task completion | 0.96 / 0.86 |
| organisation | 0.92 / 0.86 |
| grammar | 0.87 / 0.75 |
| mechanics | 0.85 / 0.69 |
| vocabulary | 0.77 / 0.76 |

- This reference is DeepSeek, so v3b's biases are built in.
- Its human-human column is 1.0 by construction, because only agreed labels were kept.

## Serving (vLLM, one L40S, scale-to-zero)

| Measure | Value |
|---|---|
| Valid JSON | 98–100% (r0: 26–52%) |
| Latency, one at a time, warm | p50 0.6–2.9 s; p95 under 3.1 s |
| Cold start | about 2–3 minutes of model load |
| $ per essay, warm, one at a time | about $0.0015 |
| $ per essay, batched | about $0.0001–0.0003 |
| $ per cold start | about $0.06–0.10 |

## Cost

**Modal**

| Item | Cost |
|---|---|
| r3 (training 125 min on an H100, plus evaluation) | $8.46 |
| r2 (stopped) | about $2.2 |
| r1 (training about 33 min, plus evaluations) | about $2.8 |
| Cancelled zero-shot baseline, worst case | about $2.6 |
| Failed attempts | cents |
| **Total** | **about $16 of the $50** |

**DeepSeek** (lms-test `llm-compare`; does not reserve test spend, and the counter stayed at $12.06)
- Saudi generation: about $4.5.
- Model-answer check: about $0.08.

## What blocks the rest
1. **Exact agreement of 95%** isn't reachable on human-scored essays: two trained raters agree only 66–86% of the time. On LAILA, r3 is already at or above rater-vs-rater agreement.
2. **English slipped slightly in r3,** most of all vocabulary. A round that weights ELLIPSE up, or 1.5 epochs, would likely recover it.
3. **The Saudi simulation shows organisation and vocabulary dropping in r3.**
   - The DeepSeek Saudi labels and the fusha cap pull these toward v3b's style.
   - Two different DeepSeek models as markers would help; the repo has no `TUTOR_LLM_API_KEY`.
4. **No real Saudi student answers with teacher marks yet.**
   - Every Saudi number here is against model-marked or simulated data.
   - 100–200 real answers marked by teachers is the next decisive test.

## Round 4 (2 Dec 2026, evening): source-grounded items. Not shipped; r3 stays live
**Setup**
- Warm start from r3, 1 epoch, lr 1e-4, 31,653 examples.
- Added to the r3 data:
  - ELLIPSE ×2;
  - source-grounded items: 60 bench training items with their 180 gold answers, plus 528 DeepSeek answers, agreed marks only, to the bench training half and to 28 Saudi passages.
- Held out: the 60 even-numbered bench items (180 answers).
- Cost: training 73 min on an H100 plus evaluation, $5.13. DeepSeek source generation: about $0.82.

**Bar** (set by the owner through the LMS session). All lines must pass; round 4 failed, so nothing was promoted.

| Bar line | r4 | Compared with | Pass? |
|---|---|---|---|
| Source: accuracy_vs_source (exact / QWK) | 0.828 / 0.878 | v3b 0.844 / 0.895 | No (just below) |
| Source: points, pooled (exact / QWK) | 0.929 / 0.856 | v3b 0.957 / 0.913 | No |
| Source: structure (exact / QWK) | 0.928 / 0.763 | v3b 0.933 / 0.778 | about level |
| LAILA vs r3 (QWK) | grammar 0.740 (0.750), mechanics 0.706 (0.722), organisation 0.800 (0.787), task completion 0.859 (0.857), vocabulary 0.777 (0.762) | r3 in brackets | No (grammar and mechanics a little lower) |
| Saudi held-out vs r3 (QWK) | content 0.905, grammar 0.778, mechanics 0.688, organisation 0.900, task completion 0.855, vocabulary 0.758 | r3 0.904 / 0.746 / 0.689 / 0.857 / 0.856 / 0.758 | about level (organisation and grammar up) |
| Saudi simulation vs r3 (QWK) | grammar 0.638, mechanics 0.762, organisation 0.728, task completion 0.474, vocabulary 0.818 | r3 0.631 / 0.776 / 0.651 / 0.568 / 0.728 | mixed |
| ELLIPSE back to r1 (exact / QWK) | grammar 0.685 / 0.551, mechanics 0.660 / 0.484, organisation 0.605 / 0.428, vocabulary 0.695 / 0.437 | r1 0.70 / 0.56, 0.67 / 0.51, 0.64 / 0.45, 0.73 / 0.48 | No (better than r3, not yet r1) |

- ASAP held-out: 0.82 / 0.71. AR-ASAG: 0.74 / 0.77. Within-1 is 0.995–1.00 everywhere. JSON validity 97–100%.

**Why it falls short on source items**
- Only about 700 source-grounded training answers, against a v3b prompt tuned on this same bench with the bench author's gold.
- The Saudi books gave only 28 clean passages out of 300 pages.

**What would close it**
- More source-grounded items: about 2–3k answers on new passages, from the Saudi reading units and generated passages.
- A dedicated epoch on them.
