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

## Which number to use
- **Rank and filter by `conf_at0`, or by `conf_at0_seg` (the same averaged over 1.2 s segments).** Higher is better.
  - Real LRW-AR anchors score about 0.25.
  - Clips with no sync, or with audio shifted by 5 frames or more, score about 0.
  - Suggested filter: keep a clip if `conf_at0_seg >= 0.10` and `|offset| <= 2`.
- `confidence` (LSE-C style) is reported for comparison with papers. It is taken at the best offset, so it does not
  drop for a constant audio-video shift.

## Results (2 Dec 2026, LRW-AR test, n=1,990)

| | fine-tuned | pretrained Wav2Lip SyncNet |
|---|---|---|
| offset within 0±1 / 0±2 frames | 81.2% / 98.4% | 61.2% / 93.6% |
| median `conf_at0`: aligned / +5 / +10 frames | 0.245 / −0.004 / −0.006 | |
| AUC aligned vs +5 (`conf_at0`) | 0.980 | 0.826 |

Our videos (fine-tuned, `conf_at0_seg`):

| video | `conf_at0_seg` |
|---|---|
| LRW-AR anchors | 0.25 |
| LAM f / m2 | 0.16 / 0.12 |
| v1 EARLY f / m2 | 0.03 / 0.01 |
| v2 subspace f / m2 | 0.03 / 0.03 |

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
