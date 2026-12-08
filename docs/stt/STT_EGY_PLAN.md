# Egyptian listening: plan to ship on lms-test (8 Dec 2026)

**Owner decision (8 Dec 2026, about 2:15 PM Cairo):** GO on this plan with a hard cap of **$15 more**, on the new Modal workspace (`MODAL2` token). Train with `masri_podcast` and `masri100` (CC BY-NC 4.0): Mohamed is in contact with their owners. Shipping (A/B, routing) is a separate step that needs the owner's OK and a before/after; the live `enara-listen` setting is not changed by this plan.

Branch `claude/lms-stt-egyptian`, Modal workspace `mohamedsaberelkholy` (secret `MODAL2_TOKEN_*`). Test apps `stt-egy-*` only; the live `enara-listen` app is changed only through a PR. test.enara.app stays frozen.

**Where we are.** Live Arabic listening runs the base model `omniASR_LLM_1B`. The best tuned checkpoint is `r2a_s3600`: egy 36.7 (base 36.6), mixed 44.8 (base 48.0), kids 19.4 (base 44.0), fusha 5.9 (base 4.9), en 9.6 (base 9.0), egy2 19.7 (base not measured yet).
Round 3 (`r3a`) made things worse: «أنا أنا…» loops on 6 of 60 egy clips, and Egyptian came out as fusha (mse 41 → 50–53).

## 0. Close the gaps first (about $1, 1 hour)
- Score the **base** model on egy2. It was never scored there (that run hit the disabled workspace), so we cannot yet claim a gain.
- Grow the human-checked set: MasriSpeech-Eval from 50 to 300 clips. The 98 pod clips come from 4 speakers, use machine references, and share their 3 channels with training, so they flatter us.
- Split off a **dev** part to pick checkpoints, and keep test for the final number. Until now checkpoints were picked on test.
- Count loop-like texts (a 1–3 word run repeated 4+ times, or more than 4.5 words a second) in the r2 training data.
- **Licence:** `masri_podcast` and `masri100` are CC BY-NC 4.0 and mTEDx is BY-NC-ND. These are non-commercial licences.
  - Decided 8 Dec (about 2:15 PM Cairo): Mohamed approved training with `masri_podcast` and `masri100`; he is in contact with their owners. mTEDx (fusha replay) is still open for shipping.

## 1. Ship bar (same decode as live, all sets, against the live base model)
| Set | Bar |
|---|---|
| egy2-mse (human references, 300 clips) | at least 15% fewer errors than base (relative), and at most 35% WER |
| egy2 all | at least 10% fewer errors than base (relative) |
| egy (60 long TV clips) | at most 34.0 (base 36.6). One loop clip moves this set by about 4 points, so it is a guard, not the target |
| mixed | at most 45.0 (base 48.0) |
| kids (Omnilingual path) | at most 25.0 (base 44.0) |
| fusha | at most base + 0.5 (5.4), also with the msa hint |
| en | at most base + 0.5 (9.5). English lessons stay on Whisper; this covers only the fallback path |
| loops | 0 clips with a run repeated 4+ times, on every set |

## 2. Fix the loops without training (about $2)
- **Decode** (`listen.py _greedy`):
  - Cap the output at prefix + 8 + k × audio seconds, with k set from the dev p99 of tokens per second (today it is 30 per second).
  - Repetition penalty of 1.15 on tokens from the last 32.
  - `no_repeat_ngram` of 4, applied to the generated text only.
  - Run the compression-ratio stop every 16 tokens instead of every 250.
- **Detector and fallback:** if a final still has a run repeated 4+ times, or more than 5 words a second, re-decode it once with the base model, which is loaded in the same process.
  - Log `LOOP_FALLBACK` with the clip length only. No text and no student id.
- Run this on base, `r2a_s3600` and `r3a_s1500` over every set (one eval run). If `r2a_s3600` with the fixes passes section 1, skip section 3.

## 3. Round 4, only if section 2 is not enough (about $5, H100 for 30 minutes plus one eval)
- **Data, r4 (licence permitting):**
  - Drop loop-like and too-fast texts from the training data.
  - Cap `masri100` at 15 h. It is one speaker and 32% of the Egyptian hours in r2.
  - Add `masri_elders` back (it failed with an HF 502 in r2).
  - Raise the podcast confidence threshold from 0.8 to 0.9.
- **Start and settings:** start from `r2a_s3600`. lr 1e-5 with a short warm-up, 2000 steps, and save and score every 500 steps on **dev**.
  - Mix: Egyptian 75, fusha 12, English 13 (`--weights`).
  - Why: r3a's 30% fusha replay pulled Egyptian toward fusha, while r2's roughly 10–20% replay kept fusha within 1 point.
- One variant only, plus the section 2 decode. Stop if dev egy2 does not beat `r2a_s3600` by 1 point at step 1000.

## 4. How it ships (behind a flag, lms-test only)
- **Route by lesson language,** with no dialect detector at first:
  - `ar` (Egyptian) lessons use the tuned card.
  - `msa`/fusha lessons and the fallback stay on base, so fusha cannot regress.
  - The setting goes in `listen.json` (`"ar_card": …`, `"ar_share": 0.5`), A/B per lesson.
  - A detector router comes later, only if the A/B shows fusha speech inside `ar` lessons getting worse.
- **Deploy:** bake the card into the image. Off means removing `ar_card`, which is a PR through the pipeline.
- **Live checks:** the scale ramp (stt-scale) at 5 students per L40S with two models per process.
  - Final p95 at most 1.4 s (today 1.28 s), no lost sentence ends, memory fits.
  - One day of A/B on lms-test: the loop-fallback rate, the empty-final rate, and p50/p95 per arm.
- **Done** means the E2E suite passes on the PR. Report one line per deploy.

## 5. Cost and time (Cairo time)
- **Spent so far, about $12.4 of the track's $15:**
  - 7 Dec, old `enaraai` workspace: $9.15.
  - 8 Dec, old workspace: $0.22.
  - 8 Dec, new workspace: $2.98.
  - Volume storage is not counted (about 50 GB on the new workspace).
- **This plan:** sections 0+2 about $3; section 3 about $5; ramp and A/B about $4. **Hard cap $15 more (approved 8 Dec), total about $27.4.**
  - `stt/egy/budget.py` runs before every stage in `stt-egy.yml`: it sums Modal billing of the `stt-egy*` apps since 8 Dec, takes off the $2.98 spent on the new workspace before the GO, and refuses a stage if that plus the stage's estimate passes $15 (also if billing cannot be read). Every stage has a time limit.

## Progress (Cairo time)
- 8 Dec: plan written; owner GO and data decision (about 2:15 PM).
- **Time:** sections 0–2 by about 6:00 PM today. Section 3 plus the A/B PR on 9 Dec. A/B readout on 10 Dec.
- 8 Dec, 2:30 PM, section 0 (run 48057104236): egy3 = MasriSpeech-Eval, human references, 300 clips (dev 100 / test 200, 26 min), checked against every r1/r2 training text. r2 training texts with a loop: 0.44% (podcast), 0.11% (masri100).
- 8 Dec, 2:50 PM, section 0 (run 48057854357, today's decode):

| Model | egy2 all | egy2 pod (machine refs) | egy2 mse | egy3 dev | egy3 test |
|---|---|---|---|---|---|
| base (live) | 28.3 | 23.8 | 40.8 | 36.4 | 40.8 |
| r2a s3600 | 19.7 | 11.9 | 41.2 | 38.2 | 43.0 |
| r3a s1500 | 21.8 | 11.6 | 50.2 | 41.5 | 48.5 |

  The tuned models win only on the clips whose references are the podcast dataset's own ASR output; on human references they do not beat base. Tokens per audio second: p99 19.6, max 27.5 (cap for section 2: 25 per second + 16).
- 8 Dec, 3:10 PM, section 2 (run 48059455284): loop fix v1 (cap 25 tokens/s + 16, loop stop, compression check every 16 tokens) keeps every set within 0.4 points except the looping ones (egy: r2a s3600 36.7 -> 33.9, 32.7 with fallback to base); v2 (repetition penalty 1.15) is worse on most sets and is dropped. No checkpoint passes section 1: on human references (egy2-mse, egy3) r2a s3600 is worse than base (egy3 test 42.7 vs 40.4), and fusha/en are 0.6-1.0 over. The tuned model writes some Egyptian as fusha («أريد أن» for «عايزاك»). Spend since the GO: $4.96.
- 8 Dec, 3:25 PM, fusha-style check (run 48062679789, read-only): fusha-heavy texts are only 1.7% of masri_podcast and 1.2% of masri100 (about 2.8 h of 171 h); mtedx (fusha replay) 11.5%; the test references 0-1%. There is no Egyptian source to filter, so the round-4 gate ("start only with a data fix backed by evidence") is not met: **round 4 not started**.

## Recommendation (8 Dec, 3:30 PM)
- Do not ship a tuned checkpoint. Against base on human references r2a s3600 is worse (egy3 test 42.7 vs 40.4, egy2-mse 41.2 vs 40.8) and fusha/en are 0.6-1.0 over; its wins (egy 32.7 vs 36.4, mixed 44.8 vs 48.0, kids 19.4 vs 44.0) do not cover Egyptian student speech.
- Candidate for a separate, owner-approved change: the v1 decode on the live base model (loop stop): same tokens on every clip except 4 looping ones (egy 36.6 -> 36.4, egy3 test 40.8 -> 40.4). Needs a same-container latency before/after first (p50 344 vs 685 ms came from different containers).
- To make Egyptian better than base we need human-checked Egyptian transcripts (ask the dataset owners Mohamed is in contact with whether they have them, or label a few hours of our own with consent), and a scorer that folds spelling conventions (split clitics «بيقدمها لك», «ما بتعرفش») to separate spelling from hearing.
- Spend since the GO: $4.96 of $15 (total on the new workspace since 8 Dec: $7.94).
