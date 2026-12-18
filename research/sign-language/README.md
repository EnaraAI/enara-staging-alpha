# Sign-language data (accessibility track)

One-off data job. **No model training happens here**: it only downloads public data and turns videos into hand and body
position data. CPU only, on the company Modal account (MODAL2 workspace).

## What is in the Modal Volume `enara-sign-data`

| Path | What |
|---|---|
| `raw/karsl/<signer 01-03>/<train or test>/...` | KArSL raw videos, KArSL-100 signs only (IDs 0071-0170), unpacked from the `0071-0170.7z` archive of each signer and split (6 archives, about 18.2 GB as listed on Drive); depth/skeleton streams, if any, are dropped. A `<archive>.unpacked.json` marker replaces each archive. |
| `raw/isharah/...` | Isharah public sample, everything in the folder |
| `keypoints/<source>/<same path>.npy` | one file per clip: frames x 75 x 3, float16. Rows 0-32 pose, 33-53 left hand, 54-74 right hand (MediaPipe Holistic). x, y are relative to the frame, z relative depth. NaN where nothing was detected. Face is not stored. |
| `labels.csv` | source, sign_id, signer, split, raw_path, keypoints_path, frames, fps, hand_rate (share of frames with a hand) |
| `manifest.json` | exact counts and sizes per source, failures, rough Modal cost estimate |
| `plan.json` | the Drive listing and size estimates the run decided from |
| `logs/extract/*.json` | per-batch extraction results |

Sources (public Google Drive folders):
- KArSL raw videos: `1R8ZI6a1xgRNqUThDFA-X4RT7FJh9WeRr`. KArSL-100 RGB frames (`1s79m5iD_guAWtiQ-tButqZNWXYPQJPCa`) are only
  listed and reported, as a fallback if the raw folder can't be fetched for KArSL-100 alone.
- Isharah public sample: `1rWb4SKT1GqA5Y6_S_0Vb-H9AaX1kBSWf`. **The full Isharah set needs a registration** with its authors;
  only the public sample is here.

Guards: the KArSL part stops (and reports the folder structure and sizes) if KArSL-100 would be over ~40 GB, for example when the
folder only has archives with all 502 signs. The Isharah sample stops over 15 GB.

## How to rerun

Push to the branch `claude/lms-sign-data-run`; `.github/workflows/sign-data.yml` runs
`modal run research/sign-language/modal_data.py --stage all` with the MODAL2 secrets and prints Modal's billed cost at the end.
Reruns are cheap: files already in the volume are skipped, and clips that already have keypoints are skipped.

Stages: `--stage plan` (list and estimate only), `--stage download` (plan + download), `--stage all` (plus keypoints and manifest).
Downloads go file by file with gdown (its folder download stops at 50 files) and back off on Drive quota errors; a batch that keeps
hitting the quota leaves the rest for the next run.

To read the data: `modal volume get enara-sign-data manifest.json` (or `labels.csv`, or a `keypoints/...` folder).
