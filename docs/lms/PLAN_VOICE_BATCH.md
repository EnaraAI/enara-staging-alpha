# Plan: one voice card for 12 lessons (enara-voice, batched)

Owner approved, 6 Dec 2026 (PLAN_COST_50EGP, voice track; "مفيش فرق اعتمد التسريع" after the before/after samples).
lms-test.enara.app only; test.enara.app is frozen until Mohamed reopens it.

## Why
- Today one L40S container speaks for about 2 lessons: VoxCPM makes one sentence at a time.
- That is about $1.2–1.5 per lesson-hour. The target is $0.25 or less.

## What we measured (6 Dec, test apps only, live app untouched)
- **Engine:** nano-vllm-voxcpm (github a710128/nanovllm-voxcpm, pinned commit). It puts sentences from different lessons into one forward pass.
- **Same voice:** our LoRA `e1_s1400` at full strength, same reference clips, same settings (cfg 2, 10 steps). The LoRA is folded into the weights once (`W + alpha/r · B·A`), the same math the old path runs at every step.
- **Ramp:** real fusha (diacritised), Egyptian and English sentences, 3 min per level (`costtest.py`):

| Lessons | L4 first audio p95 | L4 RTF p95 | L40S first audio p95 | L40S RTF p95 |
|---|---|---|---|---|
| 2 | 115 ms | 0.32 | 68 ms | 0.17 |
| 4 | 139 ms | 0.40 | 74 ms | 0.20 |
| 8 | 171 ms | 0.46 | 76 ms | 0.20 |
| 12 | 170 ms | 0.54 | 77 ms | 0.22 |

  No errors. On the L4 at 12 lessons, 3 of 368 sentences had a playback gap of up to 74 ms.
- **Quality:** Whisper character errors 0.9% → 0.3%. Voice similarity to our reference 0.952 → 0.946. The owner listened to 3 samples before and after.
- **Cost:** an L4 container (GPU + 4 CPU + 16 GB) is about $1.1/h. At 12 lessons that is about **$0.09 per lesson-hour**.
- **Real endpoint, L4:** the smoke test's first audio was p50 410 ms (live old path on L40S: 536 ms), RTF 0.38 (old: 0.55).
- **Snapshot:** a restored cold start took 11.1 s, with first audio 0.45 s after it. The engine runs inside the voice process, so the GPU memory snapshot holds it.
- **Phrase cache:** not built. Praise and short connectors are ~11% of tutor sentences but only ~3% of spoken audio.

## Change (branch `claude/lms-voice-batch`)
1. **`deploy/modal/enara-voice/app.py`:** `"engine": "batch"` (new, default) or `"single"` (the old one-sentence path, kept as the switch). The HTTP API is unchanged, so the LMS and its ElevenLabs fallback are unchanged.
2. **`config.json`:** `"engine": "batch"`, `"gpu": "L4"`, plus the `"batch"` settings: 16 sentences per pass, a new container after 10 at once.
3. **`enara-voice.yml`:** a `lessons` input runs 3 real lessons at once on lms-test (`voicelessons.mjs`: fusha, Egyptian, English; real ENARA tutor; DeepSeek plays the learner).
4. **`costtest.py` + `enara-voice-cost.yml`:** the ramp test, for later re-runs, on test apps only.

## Steps
1. PR to `lms-test-live`. E2E passes, the pipeline merges and deploys lms-test.
2. Run `enara-voice` on `lms-test-live` with `coldboots=3`, `smoke=true`. This deploys the live app and warms the snapshots. Every container is stopped at the end.
3. Run `enara-voice` with `lessons=true`: 3 real lessons at once. Then read the cost per lesson-hour from the Modal bill.

## Roll back
Set `"engine": "single"`, `"gpu": "L40S"` and run `enara-voice` again.

## Follow-up: late reply starts on `/api/avatar/speak` (branch `claude/lms-voice-speak-order`)
**What we saw.** In the 3 real lessons, 4 of 24 turns started speaking 2.9–7.3 s after the first sentence was asked. The other 20 started within 2.2 s (median 1.44 s).
**Where the time went.** Not the voice: the server's first audio was at most 132 ms. Not the brain or tashkeel: the clock starts after the sentence's text exists, and `/speak` adds no tashkeel. In all 4 slow turns, a later sentence of the same reply got its audio before the first one. The cause is the queue:
- Each `/speak` request first writes the call's speech count.
- Two sentences asked at the same moment race on that write.
- The later one joins the one-sentence-at-a-time queue first, so the first sentence waits for its whole stream.

`inOrder()` (#268) already fixed this for speech inside the reply stream, but not for `/speak`.
**Who hits it.** The browser speaks inside the reply stream when the voice is on, so real lessons use the fixed path. `/speak` is used by the error lines, by a reply that is not streamed with speech, and by our lesson test.
**Fix.**
1. The browser sends each sentence's number in the call (`seq`).
2. The voice queue lets a sentence join only after the one before it has joined, waiting at most 1 s if that one never arrives.
3. Requests without `seq` work as before.
4. `voicelessons.mjs` now speaks inside the reply stream like the browser (`speak: true`), and also reports the reply start: from the learner's words being sent to the first audio. `SPEECH=speak` keeps the old one-request-per-sentence mode, which sends `seq`.
5. A unit test reproduces the slow turn (20 s without the fix) and passes with it.
