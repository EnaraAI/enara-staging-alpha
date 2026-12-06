# Plan: GPU memory snapshot for the live voice (enara-voice)

Owner approved, 6 Dec 2026. lms-test.enara.app only; test.enara.app is frozen until Mohamed reopens it.

## Why
A cold voice makes the first lesson wait about 2 minutes (6 Dec, 6:52 PM Cairo: first audio after 129 s; model load 106–122 s).
The side-by-side test app `enara-voice-snap` restored from a snapshot in 9.2 s, with first audio 0.4 s later.

## Change (branch `claude/lms-voice-snapshot-live`)
1. `deploy/modal/enara-voice/app.py`: the snapshot code tried on `claude/lms-voice-snapshot` (off unless the config asks for it).
2. `deploy/modal/enara-voice/config.json`: `"snapshot": true` for the live app. LoRA `e1_s1400` at strength 1.0, unchanged.
3. `.github/workflows/enara-voice.yml` (run by hand after the merge, as the voice was deployed for #258):
   - timed cold starts that warm the snapshots;
   - one measured cold start;
   - one short fusha sentence through lms-test while that container is up;
   - containers stopped at the end, with a GPU budget guard.

## Steps
1. PR to `lms-test-live`. The E2E suite passes, then the pipeline merges and deploys to lms-test and runs the health check.
2. Run `enara-voice` on `lms-test-live` with `coldboots=3`, `lmscheck=true`, `smoke=false`:
   - deploy the live app with the snapshot on;
   - force at least 3 cold starts, then more until one restore is under 30 s (at most 5);
   - measure one more cold start and its first audio;
   - check one fusha sentence on lms-test; it must come from our voice;
   - stop the containers.
3. GPU budget for this: under $1. No container is kept warm.

## Caveat
Modal makes 2–3 snapshots per GPU type after each deploy. Until they exist, a cold start still takes about 2.5 minutes. Step 2 warms them.

## Roll back
Set `"snapshot": false` (or remove it) and run `enara-voice` again.
