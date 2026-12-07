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
