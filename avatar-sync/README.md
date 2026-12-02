# avatar-sync: Arabic lip-sync scorer (plan step r-m)

Gives every talking-head video a lip-sync score, so bad clips are filtered out and versions are ranked by a number.

## What it is
- **Model:** the Wav2Lip "expert" SyncNet architecture, initialised from its public weights (HF mirror
  `camenduru/Wav2Lip`, cached once on our volume), then fine-tuned on LRW-AR train with a contrastive loss.
  - Positives: aligned 5-frame lower-face window + 0.2 s of mel.
  - Negatives: the same clip's audio shifted by ±2 to ±15 frames, and other clips' audio.
- **Face crop:** MediaPipe FaceMesh, the same code (`syncscore/dsprep.py`) that built the LRW-AR shards. Video is
  resampled to 25 fps and audio to 16 kHz inside the scorer.
- **Outputs** (`syncscore/core.py` has the exact definitions):
  - `confidence`: LSE-C style, median minus minimum of the distance-per-offset curve (±15 frames). Higher is better.
  - `distance`: LSE-D style, the minimum of that curve. Lower is better.
  - `offset`: the best audio-video offset in frames at 25 fps. Positive means the audio comes later than the mouth.
  - `conf_at0` and `dist_at0`: the same at offset 0. These also penalise a constant audio-video shift.

## Use

```bash
python avatar-sync/score.py clip.mp4 --ckpt syncnet_ar.pt          # one JSON line per video
```

```python
from syncscore import score            # sys.path += ["avatar-sync"]
score("clip.mp4", ckpt="/work/syncscore/ckpt/syncnet_ar.pt")
```

On Modal, mount the volume `avatar-sync-work` at `/work`. The checkpoint is at
`/work/syncscore/ckpt/syncnet_ar.pt`. Add `syncscore` with `add_local_python_source`, and use the image from
`modal_sync.py`.

## Run
`.github/workflows/avatar-sync.yml` runs the stages listed in `run.json`: `fetch`, `prep`, `train` and `score`.
`tiny: N` runs a dry run on N clips per shard.

**Data:** LRW-AR shards are read from `avatar-data-cache:/datasets/lrwar/shards`. Nothing is written there.
