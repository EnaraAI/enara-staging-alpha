# Plan: MuseTalk 1.5 as the live teacher on lms-test

7 Dec 2026, LMS track, branch `claude/lms-avatar-musetalk-live`. Waiting for Mohamed's "go" on this plan before anything is deployed.

## What I found first

- **The PR pipeline does not ship the renderer.**
  - The live teacher on lms-test runs on the Modal app `avatar-live-body`. Its code is `avatar-hybrid/modal_live.py`, with `AV_BODY=1`, 3 lessons per card and 3 cards.
  - It is deployed by hand through `avatar-hybrid.yml` (`livebodydeploy`).
  - That file and workflow are not on `lms-test-live`. The lms-e2e, merge and lms-deploy chain only ships the website.
- **There is a clean place to plug MuseTalk in.**
  - Each card runs one model child process. It reads `{expr, reset, fr, sid}` plus 405 ms of audio, and writes back the frames of one 200 ms tick.
  - With `AV_BATCH=1`, all waiting lessons are served in one go. My MuseTalk engine does exactly this.
- **Unknown: the CPU side at 13 lessons.** My ramp measured only the GPU work. On the real card, every lesson's video is also encoded for LiveKit on the card's 8 CPU cores. 3 per card is proven; 13 is not.

## Steps

1. **Branch from `lms-test-live`.** Bring in today's `modal_live.py`, taken from the commit `avatar-live-body` runs now (read from `modal app history`), and the MuseTalk engine from `mtlight.py`.
2. **New model child.** It speaks the same protocol, so nothing else in the app changes. Inside it:
   - The fast (TAESD) decoder, and all GPU work on one fixed thread.
   - A 4 s audio history per lesson for whisper.
   - The mouth weight comes from the audio level, with the 205 ms look-ahead used for the fade-in.
   - The brows come from the speech level and the sentence's expression (`expr`).
   - Frames are returned without the logo; the app adds it, as today.
3. **Switch.** `livebody.renderer` sets `AV_RENDERER`:
   - `musetalk` is the default on lms-test.
   - `liveportrait` is today's LivePortrait + SPADE child, unchanged.
   - Characters without MuseTalk materials fall back to today's renderer by themselves. For now, only the default teacher has materials.
   - `livebody.per_card` is set to 13 only with MuseTalk. Rollback is `renderer: liveportrait`, `per_card: 3`, then redeploy.
4. **Checks before any full card**, on a separate test app name:
   - A CPU-only check (imports and materials).
   - A boot probe, with `modal app logs -f` and pipefail.
   - A card load test with real LiveKit publishing, 3 → 6 → 10 → 13 lessons. It stops at the first level that fails.
   - If 13 doesn't hold because of the CPU, I ship the highest level that passes and say so.
5. **PR into `lms-test-live`.** It carries the renderer code and config, and the deploy step: after the merge, lms-deploy starts the renderer deploy when renderer files changed, the same way it already does for enara-listen. The renderer deploy then:
   - deploys `avatar-live-body`,
   - opens one room as a health check,
   - redeploys the previous commit if that check fails.
6. **Order on the PR.**
   - Opened as a draft, so E2E runs but nothing deploys.
   - Marked ready only after the load test passes. E2E green then merges and deploys.
   - I send one line per deploy.
7. **One real lesson on lms-test.** Run in CI by a seed user: lesson → our voice → MuseTalk stream. The room is recorded to an mp4, plus 4 stills, saved under `scratchpad/avatarlight/musetalk/live/`.

## Cost and rules

- **Modal cap: $1.00.** Rough estimate: probe $0.05, card load test $0.30, deploy health check $0.05, real lesson $0.15. I stop and report before going over.
- **Frozen:** nothing on test.enara.app.
- **Spending:** no Anthropic API.
- **Secrets:** used only as `${{ secrets.X }}`, never printed.

## 7 Dec 2026: head and shoulders, then the HD head set (owner)
- 4:55 PM: head-and-shoulders framing live (`live.json` framing head; the listen clip only; switch back: half_body).
- HD head set (PR #293, owner GO 6:50 PM): the listen clip composed again at 1080p with a steadier matte and edge-band colour
  smoothing, head window x1.25 (632x550 out), MuseTalk materials rebuilt (mouth box 167x228 px), calmer brows in head framing.
  Card check at 13 lessons per card (run 47857892338) against the 720p head run (47833644766):

  | | 720p head | HD x1.25 |
  |---|---|---|
  | Rooms ok / viewer fps min | 13/13 / 19.71 | 13/13 / 19.96 |
  | Late chunks / gaps > 200 ms | 185 / 47 | 8 / 2 |
  | Silhouette shimmer (band diff) | 2.43 | 1.06 |
  | Mouth sharpness (Laplacian var.) | 18.6 | 25.5 |
  | SyncNet LSE-C, whole recording (2 rooms) | 1.25 / 1.83 | 3.09 / 3.19 |

  Switch back: `musetalk.hd` 0. Head steadying (`stab`) stays off: run 47865249942 halved the sway but brought the
  shoulder shimmer back and lowered LSE-C; the sway is to be solved with real listening clips (realism plan step 2).

## 8 Dec 2026: MuseTalk fine-tuned on the generated teacher, plus the listening chain (prepared, NOT deployed)
Branch `claude/lms-avatar-mt-finetune` (owner GO 7 Dec 10:45 PM, cap $25). Workflows `avatar-mt-ft.yml` (prep / train),
`avatar-mt-eval.yml`, `avatar-mt-chain.yml`, `avatar-mt-peek.yml` (read only); code `avatar-hybrid/mt_ft.py`, `mtft_eval.py`.
- Data: 15 generated talking clips (26 s, 544x704, 25 fps); c12 (fusha) and c13 (Egyptian) held out. LongCat's -2 frame
  offset removed (audio 80 ms later): SyncNet offset -2 -> 0 on all 15 clips.
- Training: the official MuseTalk stage-2 loop (pinned MuseTalk commit) from the live UNet on one H100, 170 min, 9,756
  steps; checkpoint every 30 min, each one rendered on the held-out audio by the live child code (HD x1.25 head window).

| | LSE-C c12 / c13 (offset) | mouth sharpness | silhouette shimmer | mouth-box frame diff |
|---|---|---|---|---|
| live UNet (today) | 5.26 / 4.59 (-1) | 17.5 / 18.3 | 1.05 / 1.00 | 4.1 / 4.0 |
| ckpt 1 (30 min) | 8.40 / 7.62 (+1) | 24.1 / 24.2 | 1.00 / 1.06 | 6.2 / 6.1 |
| ckpt 2 (1 h) | 8.49 / 7.62 (+1) | 27.8 / 28.8 | 1.06 / 1.05 | 6.8 / 6.7 |
| ckpt 3 (1 h 30) | 8.43 / 7.72 (+1) | 31.1 / 32.0 | 1.05 / 1.06 | 7.1 / 6.9 |
| **ckpt 4 (2 h), chosen** | 8.34 / 7.61 (+1) | 32.5 / 33.4 | 1.02 / 1.02 | 7.0 / 6.8 |
| ckpt 4 + local colour match | 8.18 / 7.47 (+1) | 32.5 / 33.4 | 1.05 / 1.06 | 6.9 / 6.7 |
| ckpt 5 (2 h 30) | 8.44 / 7.69 (+1) | 32.4 / 33.2 | 1.06 / 1.06 | 6.9 / 6.7 |

- Card check on the test app avatar-live-load4f (13 lessons, 60 s, the HD run's settings; recordings scored with the same
  SyncNet scorer and picture measures):

| card run | late chunks | gaps > 200 ms | LSE-C room 0 / 1 (offset) | speech LSE-C | mouth sharpness | silhouette |
|---|---|---|---|---|---|---|
| 47857892338 live UNet (HD, today) | 8 | 2 | 3.09 / 3.19 (-4 / -3) | 4.25 / 4.18 | 21.4 / 20.6 | 1.14 / 1.18 |
| 47957629349 checkpoint 4 only | 0 | 57 (49 in 2 rooms) | 4.84 / 5.23 (-1 / -2) | 6.89 / 8.23 | 29.6 / 30.4 | 1.18 / 1.19 |
| 47956752794 checkpoint 4 + chain | 176 | 65 | 1.33 room 1 (room 0 recording damaged) | | | |
| 47955242491 checkpoint 4 + chain + colour match | 212 | 1 | 1.08 / 1.46 | | | |

  The 57 gaps of the checkpoint-4 run are on the delivery side: the card had 0 late chunks (time to frames p95 104 ms),
  49 of the gaps are in 2 of 13 rooms, every gap is short (231-277 ms), no viewer stall. The chain set puts the card
  behind (not ready); the colour match costs ~70 ms of host time per step and does not clear the chin (not ready).
- Deploy change for checkpoint 4 alone (Mohamed's decision, not done): `avatar-hybrid/live.json` musetalk key
  `"unet": "/work/mtft/ckpt/unet-6979.pth"`, and `avatar-hybrid/deploy_body.sh` line 24 adds
  `AV_MT_UNET=$(jq -r ".$R.unet // \"\"" $J)`; code already on the branch: `hyb/lips.py` (MT_UNET), `musetalk_live.py`
  (TensorRT cache name per UNet), `modal_live.py` (image env MT_UNET). The first boot builds the new TensorRT engine
  (about 3.5 min, once). Rollback: remove the key (or "") and redeploy.
- Calm base (8 Dec owner: "he still shakes his head"): the steadiest generated listening clip (blink_01, 124 frames,
  starts and ends on the start pose) as a one-clip set in today's layout (`AV_MT_LISTEN=calm`: /work/livebody/hdcalm125,
  /mtw/mat_hdcalm125). Face-box centre range at the 1100x550 canvas: today's listen clip 5.75 x 9.5 px (0.47 px/frame),
  blink_01 3.5 x 1.5 px (0.24 px/frame). Card run 47991823408 (checkpoint 4 + calm base): head motion in the recordings
  4.4-6.0 x 0.7-0.9 px (today 9.4-9.9 x 6.7-6.8 px), speech LSE-C 6.10 / 6.87 (today 4.25 / 4.18), whole recording
  3.67 / 2.38 at offset -4 / -5; 73 late chunks, all in one card-wide burst at 6.6-10.8 s (40-111 ms late; the steps
  themselves as fast as run 3: launch p50 17.7 ms, frames p95 99.6 ms), 2 gaps. The 0-8 late-chunk bar is not met in
  this one run. Repeat (run 47993905691): 4 late chunks (no burst), 7 gaps, speech LSE-C 6.99 / 7.16, whole 4.81 / 4.74 at
  offset -1 / -3 (checkpoint-4 run 47957629349: 6.89 / 8.23, 4.84 / 5.23 at -1 / -2). Deploy keys (not done): `"unet"` as above plus `"listen": "calm"` exported as `AV_MT_LISTEN`.

## 8 Dec 2026: motion plan step 1 (speaking / listening sets), NOT deployed (step 2a skipped by the owner)
- Profiling (card run 47996721545, `AV_PROF=1`): late chunks are run-to-run, not the clip set (chain 212 / 176 / 4,
  calm 73 / 4). The card process's event loop stalls 30-115 ms in the first ~7 s; GC is not it (2 pauses of 26 ms).
- Speaking clips: 8 Wan2.2 A14B clips at the head crop (`motion_gen.py`, `avatar-motion.yml`); set (owner):
  listening blink_01 + still_01, speaking s_nod + s_nodbrow + s_turn, head-stabilised (frame-to-frame phase
  correlation, Gaussian sigma 2.5 frames, max 3 px): `/work/livebody/hdmotionst125`, `/mtw/mat_hdmotionst125`;
  `AV_MT_LISTEN=motion`, `AV_MT_SET=motionst`, `AV_MT_MOTION=sets` (MotionSched).
- Card run 48004942056: 20 late chunks (bar 0-8: not met), 10 gaps; speech LSE-C 6.68 / 7.56, whole 4.88 / 4.65
  (offset -3 / -3) vs calm run 47993905691 6.99 / 7.16, 4.81 / 4.74; head steps > 0.6 px in the recordings 7 / 8
  (calm base 74 / 94, clusters of ~30 every ~10 s; live phone lesson 48000596723: 261 in 92 s, 12 clusters).
- Listen-only stabilised calm set (`AV_MT_LISTEN=calmst`: stabilised blink_01, forward loop) + checkpoint 4, card run
  48007740286: 0 late chunks, 13 gaps; speech LSE-C 7.76 / 7.78, whole 5.47 / 5.17 (offset -1 / -2); head steps > 0.6 px
  7 / 8 (calm 74 / 94); silhouette band 2.01 / 2.56 (calm 0.79 / 0.84): fails the silhouette bar (~1.0). Not for deploy.
- Head-only stabilised calm clip (`AV_MT_LISTEN=calmhm`: blink_01, only the head moved, feathered ellipse
  cx 550 / cy 205 / 100 x 128 px / feather 9 at 1100x550; forward loop, no ping-pong; /work/livebody/hdcalmhm125,
  /mtw/mat_hdcalmhm125). Offline: forward loop alone does not help (the twitch is inside the clip); whole-frame
  stabilising (sub-pixel 2.42, whole-pixel 2.26) moves the shoulders' outline. Card runs with checkpoint 4:
  48012016936 (28 late chunks, repeated by rule) and 48013480467: 0 late chunks, 43 viewer-side gaps; speech LSE-C
  7.68 / 7.60, whole 5.05 / 5.15 (offset -2 / -2) vs calm 6.99 / 7.16, 4.81 / 4.74; head steps > 0.6 px 42 / 47
  (calm 74 / 94); silhouette 0.94 / 1.03 (calm 0.79 / 0.84). Passes the owner's bars. Deploy: `"listen": "calmhm"`.
