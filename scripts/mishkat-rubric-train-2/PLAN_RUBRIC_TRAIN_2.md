# Mishkat: next training round (plan only)
Written 16 Dec, 11:10 AM Cairo, after the 4-criteria round failed both gates. This plan covers no runs, no Modal and no spend until the owner gives a new go. LMS track, branch `claude/lms-mishkat-rubric-train`. Nothing live.

## 1. What failed, and why
- **LAILA-200 content/task dropped 0.065** (0.865 to 0.800). Essays and short answers shared one "content" criterion:
  - for essays it meant CAST relevance;
  - for short answers it meant answer-key correctness.

  LAILA's own task trait was lost. Only 12 of the 200 essays sit at the middle level, so a few changed marks move the QWK a lot.
- **Short answers scored 0.806, against the 0.81 bar** (r3 scored 0.812).
  - The round replayed no rows in r3's short-answer points format.
  - Trimming to 420 of 544 steps may have added to this.
- **The round did not fix QAES over-marking.** The model still gives the top level to 45–50 of the 50 essays.
- **The Egyptian held-out system got worse:** content 0.68 against 0.78. The adapter's 3-step mark is too coarse for 0–5 answers.
- **The main lesson:** r3 mapped into the 4 criteria *after* marking already matched or beat the trained 4-criteria adapter. Training the 4-criteria framing added nothing.

## 2. Fixes, cheapest and most likely first
| # | Fix | Cost | Pick? |
|---|---|---|---|
| A | Drop 4-criteria training. Keep r3's own traits and convert to each system's criteria with the fixed map at serving time. Use the answer-key prompt for short answers (S6 gave 0.80 marks on the Egyptian set; S3 gave 0.70 on AR-ASAG). | $0 GPU, LMS code only | **Yes, first** |
| B | Train on each source's own traits (LAILA keeps its task trait), not a shared "content" criterion. | in the round | **Yes** |
| C | Replay about 1,000 short-answer rows in r3's points format. These come from sources r3 already trained on, never the test or held-out questions. | small | **Yes** |
| D | Run the full epoch with no trimming, at a lower learning rate (3e-5 instead of 5e-5), to stay closer to r3. | in the round | **Yes** |
| E | Level-balancing: oversample LAILA essays at the low and middle levels per trait, by inverse frequency, capped at ×3. This targets the over-marking. | small | **Yes** |
| F | Length-debias term | in the round | No. We have no evidence yet that length drives the over-marking; first check it on existing outputs at $0. |
| G | A per-trait head instead of generated JSON | engineering, and changes serving | No, not now |

- **Pick: A + B + C + D + E.**
  - A gives the system-rubric behaviour without training.
  - The round then aims only at the real gaps: QAES over-marking (E), without losing LAILA (B, D) or short answers (C).
- The 4-criteria framing stays as a fixed conversion at the output, not as a training target.

## 3. Data split (unchanged)
- **Never used:**
  - the 145 QAES test essays;
  - the Egyptian 500-answer test (questions 3/6/16/17/22), used only as the regression gate;
  - LAILA-200, used only as the final gate and never to pick anything.
- **Held out:**
  - the Egyptian system (dev questions 1/8/19/21, 200 answers);
  - QAES 50 as a held-out source (nothing tuned on it);
  - the AR-ASAG held-out questions.
- The only Arabic essay data with human marks is Qatari-rubric data, so no essay system can be held out.
- No DeepSeek output is used to tune Mishkat, and no new DeepSeek calls are made.

## 4. Gates (all on the fixed end checkpoint; QWK with 95% CIs, paired against r3)
**Must pass:**
1. LAILA-200: no original trait drops more than 0.03.
2. The 500 test: QWK of 0.81 or above.
3. The Egyptian held-out set: content does not drop more than 0.03.

**Target:**
4. QAES 50:
   - mean trait QWK at least 0.10 above r3, with the paired CI above 0;
   - top-level share at 70% or less, where it is 92–100% now.

**"Beats DeepSeek", per system, using existing scores only:**
- **Qatari, LAILA-200:** a higher QWK than v3b, with the paired CI above 0, on at least 3 of the 4 common criteria. r3 already meets this.
- **Qatari, QAES 50:** the same rule against v3b. Today r3 loses on organisation (0.09 against 0.33).
- **Short answers, the 500 test:** the paired CI above 0 against DeepSeek B. Today Mishkat is about 0.03 behind.
- **Egyptian, AR-ASAG and Saudi:** no DeepSeek scores exist, so we can't make a claim there.

## 5. Cost and budget
- **Estimate:**
  - about 6,500 training rows, about 650 steps on one L40S, about 40 minutes: about $1.45;
  - evaluation of r3 and the new adapter: about $0.25;
  - **about $1.70 in total, about 75 minutes.**
  - The last round's real cost was $0.96 for 420 steps plus $0.25 for evaluation.
- **Hard cap: $1.90 of new spend.** It is measured as the change in the whole-workspace bill from the reading just before training.
  - The owner confirms the limit has at least $1.00 of headroom beyond the cap for live lessons.
  - If not, steps are trimmed to fit, and the trim is recorded before the run.
- **Bill check and watchdog (as last round):**
  - read the bill before starting;
  - read it every 5 minutes during training, and every 2 minutes during evaluation;
  - stop if no 5th step appears within 15 minutes;
  - cap the training call at 65 minutes;
  - stop at once, without retrying, on any spend-limit or disabled reply;
  - evaluate the gates first.

## 6. Go/no-go after the run
- **GO to an lms-test trial** (nothing live; the owner decides any live use) only if must-pass gates 1–3 all pass **and** the QAES target (4) is met.
- **Gates 1–3 pass but 4 does not:** no-go on the adapter. Keep r3 and ship fix A only.
  - Further essay training then needs new human-marked essays outside the forbidden sets.
- **Any of gates 1–3 fails:** no-go. r3 stays, and there is no rerun without a new plan.
