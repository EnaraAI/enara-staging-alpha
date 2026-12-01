# Mishkat constructed data: injected errors with known labels (owner go, 1 Dec 2026)

**CONSTRUCTED / SYNTHETIC. No learner wrote any of it. Development only.**
- No CC BY-SA text and no LAILA text is stored here.
- The plan is in `docs/tutor/MISHKAT_RETRAIN_PLAN.md`.

## Files
- **`clean-ar.json`:** 626 clean Modern Standard Arabic answers (292 essays, 334 short answers) on Saudi-curriculum style questions.
  - Written by DeepSeek on lms-test.
  - Kept only when a DeepSeek proofreading pass returned the text unchanged, hunspell-ar flagged no misspelled word (apart from correct words its dictionary lacks), and no colloquial word appears.
  - 760 were asked for, 751 written, 635 passed the proofreading pass, and 626 passed the code checks.
- **`constructed-ar.json`:** the training rows, 2,585 in all. For each clean answer there is the clean text (`-v0`) and up to 4 variants with errors injected by code (`deploy/lms-test/mishkat/constructed/inject.py`).
- **`holdout-ar.json`:** 30 clean answers and their variants (132 rows, of which 102 have errors). These are never trained on.
- **`check-ar.json`:** the 8 Arabic answers of the lms-test check of 1 Dec 2026 (run 46699712588), labelled by an error count under the same mapping.
- **`holdout-all.json`:** `holdout-ar.json` plus `check-ar.json`, 140 rows: the fixed held-out set for the bar.

## Labels
Labels come from the injected errors through the written mapping in `inject.py` (`essay_label`, `short_label`), never from a model.

**Error kinds:**
- **Mechanics:** hamza, ة→ه, ى↔ي, a missing full stop.
- **Grammar:** case endings and mood (tanween fath dropped; المعلمون↔المعلمين; أن يذهبوا→أن يذهبون), gender agreement (ـية adjective, common adjectives, هذا/هذه, الذي/التي), colloquial words.

**Essays (0–2), from the share of sentences with an error of that kind:**
- Mechanics: ≤ 25% → 2; ≤ 60% with fewer than 2 errors per sentence → 1; otherwise 0.
- Grammar: ≤ 25% → 2; otherwise 1 (0 only for mostly colloquial).

**Short answers (0–1):**
- The score is 0 when errors of that kind reach 1 per 6 words ("hard to read / understand").
- One or two colloquial words alone do not lower grammar (owner rule, 23 Nov 2026).
- The finer internal training target, with r = error density divided by the threshold:
  - below the threshold: t = 1 − 0.45·r, from 1 down to 0.55;
  - at or above it: t = 0.45·(2 − r), from 0.45 down to 0.
  - The served output still rounds to 0/1.

**Training spread (rows):**

| | 0 | 1 | 2 |
|---|---:|---:|---:|
| Essay mechanics | 342 | 285 | 718 |
| Essay grammar | — | 357 | 988 |
| Short mechanics | 402 | 838 | — |
| Short grammar | 22 | 1218 | — |

## Round 3: mapping v2 (owner, 1 Dec 2026 evening)
All rows are relabelled from their recorded errors (`inject.relabel`); the injected texts did not change.

**Essays, both criteria**, by the share s of sentences with an error of that kind:
- s < 0.5 → 2 (most sentences correct);
- s < 0.9 → 1 (many errors);
- s ≥ 0.9 → 0 (errors in most sentences).

**Calibration against LAILA** (`laila-calibration.json`):
- 1,500 LAILA essays, not the 200 re-check essays, with mechanics errors estimated per sentence by hunspell.
- The best thresholds were 0.60 / 0.95, with QWK 0.301 against the human levels. The rubric-worded 0.50 / 0.90 got 0.297.
- Spelling errors hardly separate the human levels 0 and 1 (both average 85% of sentences with a miss), so a 0 is kept for nearly every sentence.

**Short answers:** any error of that kind → 0 (owner, 1 Dec 2026). This replaces the 23 Nov colloquial exception for short answers. The internal target is 1.0 when clean, 0.45 for one error, and 0.1 lower for each extra error.

**Extra training data:** one heavy-grammar variant (`-v5`) per training essay (269 rows), so that essay grammar 0 exists in training. The held-out set is unchanged and still unseen.

**Today's check answers:**
- ar3 → grammar 0 (errors in 9 of 9 sentences).
- ar8 → grammar 0 and mechanics 0.
- ar4 → mechanics 0.
- ar5 → grammar 0.

## Round 4 (owner, 1 Dec 2026 night)
**More essay level 0 for training** (held-out set unchanged):
- One variant per training essay that reaches mechanics 0 (`-zm`, 265 rows).
- One that reaches grammar 0 where the grammar injectors find enough places (`-zg`, 36 rows, each repeated 3 times to weight the rare level).

**Calibration shift for short answers:** capped so that no clean short answer in the calibration slice drops below 0.5.

**New hard check in `rt_bar.py` (bar line 5):** every clean short answer in the held-out set keeps 1/1.
