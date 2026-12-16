# Plan: train r3 on 4 common criteria (rubric training round)

Owner GO 15 Dec 2026, 11:14 PM Cairo, with one change (below). This version was written at about 11:25 PM, before any training, and committed to branch `claude/lms-mishkat-rubric-train` (`scripts/mishkat-rubric-train/PLAN_RUBRIC_TRAIN.md`). LMS track, no PR, nothing live.

## What changed from the first version
- **Before:** one rubric per education system, each row carrying its system id and that system's own rubric and scale.
- **Now (owner, 11:14 PM):** official Arab essay rubrics (Qatar CAST, Bahrain grade 9, Egypt, Morocco, Lebanon, Algeria) nearly all measure the same four things. So Mishkat is trained to give **one mark (0–2) for each of 4 common criteria**:
  - **content** (المحتوى والأفكار)
  - **organisation** (التنظيم والترابط)
  - **language**: linguistic correctness (السلامة اللغوية: النحو والمفردات والأسلوب)
  - **mechanics** (الإملاء وعلامات الترقيم)
- Each system's own criteria and weights come from the 4 marks through a **fixed mapping** (below). There is no per-system training.
- **Dropped:** the per-system rubric text, the system id in rows, and the "renumbered levels" rubric-reading rows. With one fixed rubric they are not needed.

## The fixed mapping (written before training)
**Into the 4** (human labels for training and evaluation). binq = CAST 0–5 → 0 (0–1), 1 (2–3), 2 (4–5); round = half up.

| Source (system) | content | organisation | language | mechanics |
|---|---|---|---|---|
| LAILA / QAES (Qatari CAST, 0–5; relevance 0–2) | relevance (0–2) | binq(organization) | binq(round(mean(grammar or QAES structure, vocabulary, style))) | binq(mechanics) |
| AR-ASAG (Algerian answer key, 0–5) | mark ≤ 1.5 → 0, ≤ 3.5 → 1, else 2 | — | — | — |
| Egyptian short answers (answer key, 0–5) | same as AR-ASAG | — | — | — |
| AR-AES (Saudi university, two raters 0–4) | mean ≤ 4/3 → 0, ≤ 8/3 → 1, else 2 (r3's own edges) | — | — | — |
| ELLIPSE (English, 1–5; r3's own edges, 2.5 / 3.5) | — | cohesion | mean(grammar, syntax, vocabulary, phraseology) | conventions |

- **CAST development is not used.** It overlaps content and organisation. Putting it into content would cap the LAILA task gate at 0.93 by construction (measured on LAILA outside the 200, human against human).
- **The ceiling for language** (human against human, LAILA outside the 200): grammar 0.87, vocabulary 0.91. So the grammar gate is tight by construction.

**Back out of the 4** (fixed):
- LMS / LAILA 5 traits: task ← content; grammar ← language; vocabulary ← language; organisation ← organisation; mechanics ← mechanics.
- Answer-key mark out of 5 ← content × 2.5.
- Another system's weights (for example CAST's 7 traits or an Egyptian 4-part split) are a fixed weighted sum of the 4. No system has test data for this beyond what is listed.
- **r3 and DeepSeek on the 4:** content ← task; organisation ← organisation; language ← round(mean(grammar, vocabulary)); mechanics ← mechanics. Short-answer marks go to content with the same 1.5 / 3.5 edges.

## Data (all public, human-marked; no DeepSeek or model-made labels)
| System | Source | Licence | Training rows |
|---|---|---|---|
| Qatari CAST | LAILA outside the 200 | CC BY-NC-ND 4.0 (owner accepted the risk on 2 Dec) | 2,800 on the 4-criteria rubric, natural level mix |
| Algerian answer key | AR-ASAG, the 43 questions r3 already trained on | CC BY 4.0 | 1,000, content only |
| Saudi university | AR-AES | no licence; authors' permission needed (owner accepted the risk on 2 Dec) | 500, content only |
| English | ELLIPSE train | CC BY 4.0 | 300, organisation + language + mechanics |
| Replay | r3's own rows in today's LMS formats (LAILA 5 traits 500, AR-ASAG content 200, ELLIPSE 100), from r3's builder (commit 3b37b0aa3), read-only | as above | 800 |

- **Request format.** Each row is a plain LMS request: the 4-criteria rubric (fixed Arabic descriptors), the task or question (+ model answer for short answers), and the answer. The reply gives one level and the level's descriptor as the reason.
- **Variation.** 30% of rows get a random subset or order of the 4 criteria. Short-answer rows carry content only.
- **Never used:** QAES (all of it), the Egyptian set (the whole system is held out), LAILA-200, and the AR-ASAG questions r3 held out.

## Held out
- **The only Arabic essay data with human marks is Qatari-rubric data** (LAILA, QAES, and TAQEEM, which is inside LAILA). So no essay **system** can be held out.
- **Held-out system:** Egyptian answer-key short answers.
  - Tested on dev questions 1/8/19/21 (the 200 held-out answers from `scripts/mishkat-rubric/split.json`).
- **Held-out source, seen system:** QAES 50 (Qatari CAST, a new population; nothing is tuned on it).
- **Held-out questions, seen system:** AR-ASAG, the 124 held-out answers on the 5 questions r3 never saw.

## Fixed settings (no choice on any test data)
- Warm start from r3. LoRA as r3's, lr 5e-5, 1 epoch, loss on the reply, length-bucketed batches (the `sa_ft.py` recipe). One config only.
- The **end checkpoint** is evaluated. If training stops early, the last saved checkpoint is evaluated.

## Gates (all must pass to call it a candidate)
1. LAILA-200: no original trait drops more than 0.03 against r3 as served today, after the fixed mapping back to LAILA's 5 traits.
2. Short answers on the 500 test: QWK ≥ 0.81 with the served per-point method ("r3 as today": v3 wording, cutoff 0.52, no tuning). Regression check only.
3. The held-out Egyptian system: content QWK of the adapter ≥ r3's best rubric prompt there, with the paired difference reported.

## Report
- Per system and per common criterion: QWK with 95% CIs for r3 default, r3 with the 4-criteria rubric (prompt only), and the new adapter.
- Paired differences with r3, and with DeepSeek v3b / B where per-item scores already exist (QAES 50 v3b, LAILA-200 v3b, the 500 B and v3b). No new DeepSeek calls.

## Cost and guard
- Training: about 35–45 minutes on one L40S, about $1.2–1.5. Evaluation: one job, about $0.3–0.4. **Total about $1.6–1.9.**
- Spend stop: today's workspace bill (about $9.90 at the start) + the next step must stay under **$13.00**. Stop at once on any limit or disabled reply.

## Amendment, 16 Dec (owner GO at 10:02 AM Cairo; the spend limit was raised by only $3)
- **Hard cap: $2.20 of new spend** for training and evaluation together. It is measured as the change in the whole-workspace Modal bill from the reading just before training.
- **Trimmed to fit the cap:** training runs 420 of the 544 steps, a fixed random subset of the length-bucketed batches with seed 11, with checkpoints at 210 and 420. It also stops after 40 minutes of training.
- **Evaluation order:** the LAILA-200 trait gate first, then the 500-answer short-answer gate, then the rest. If the cap stops the evaluation early, the gates are kept.
- **Watchdog:**
  - reads the bill every 5 minutes during training, and every 2 minutes during evaluation;
  - stops if no 5th training step appears within 15 minutes;
  - caps the training call at 65 minutes;
  - stops at once, without retrying, on any spend-limit or disabled reply.
- Everything else in this plan stands.
