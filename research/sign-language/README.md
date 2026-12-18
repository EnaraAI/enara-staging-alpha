# Sign-language data (accessibility track)

One-off data job. **No model training happens here**: it only downloads public data and turns videos into hand and body
position data. CPU only, on the company Modal account (MODAL2 workspace).

## What is in the Modal Volume `enara-sign-data`

| Path | What |
|---|---|
| `raw/karsl/rgb_frames/<signer 01-03>/<train or test>/0071-0170.7z` | KArSL-100 RGB frames (default source since Dec 18): 6 archives, 5.0 GB as listed on Drive. Kept packed on the volume (hundreds of thousands of small JPEGs would slow the volume); each is unpacked on a container's own disk only to make keypoints. |
| `raw/karsl/<signer>/<split>/...` | KArSL raw videos, only with `--karsl raw` (the `0071-0170.7z` archives, ~18.2 GB). Drive refused all six on Dec 18 ("too many users have viewed or downloaded this file recently"); kept for a later retry. |
| `raw/isharah/...` | Isharah public sample, everything in the folder |
| `keypoints/<source>/<same path>.npy` | one file per clip: frames x 75 x 3, float16. Rows 0-32 pose, 33-53 left hand, 54-74 right hand (MediaPipe Holistic). x, y are relative to the frame, z relative depth. NaN where nothing was detected. Face is not stored. |
| `labels.csv` | source, sign_id, signer, split, raw_path, keypoints_path, frames, fps, hand_rate (share of frames with a hand) |
| `manifest.json` | exact counts and sizes per source, failures, rough Modal cost estimate |
| `plan.json` | the Drive listing and size estimates the run decided from |
| `logs/extract/*.json` | per-batch extraction results (videos) |
| `logs/frames/*.json` | one index per frames archive: every clip inside it, its sign, signer, split, frames and hand_rate |

Sources (public Google Drive folders):
- KArSL-100 RGB frames: `1s79m5iD_guAWtiQ-tButqZNWXYPQJPCa` (default, `--karsl frames`). In `labels.csv` its `raw_path` is
  `<archive>::<folder inside the archive>`.
- KArSL raw videos: `1R8ZI6a1xgRNqUThDFA-X4RT7FJh9WeRr` (`--karsl raw`, for a later retry).
- Isharah public sample: `1rWb4SKT1GqA5Y6_S_0Vb-H9AaX1kBSWf`. **The full Isharah set needs a registration** with its authors;
  only the public sample is here.

Guards: the frames source stops over 30 GB, or if it holds loose files (over 20,000) instead of archives; each frames archive stops making keypoints after 100 minutes (a rerun resumes). The raw KArSL part stops (and reports the folder structure and sizes) if KArSL-100 would be over ~40 GB, for example when the
folder only has archives with all 502 signs. The Isharah sample stops over 15 GB.

## How to rerun

Push to the branch `claude/lms-sign-data-run`; `.github/workflows/sign-data.yml` runs
`modal run research/sign-language/modal_data.py --stage all --karsl frames` with the MODAL2 secrets and prints Modal's billed cost at the end.
Reruns are cheap: files already in the volume are skipped, and clips that already have keypoints are skipped.

Stages: `--stage plan` (list and estimate only), `--stage download` (plan + download), `--stage all` (plus keypoints and manifest).
Downloads go file by file with gdown (its folder download stops at 50 files) and back off on Drive quota errors; a batch that keeps
hitting the quota leaves the rest for the next run.

To read the data: `modal volume get enara-sign-data manifest.json` (or `labels.csv`, or a `keypoints/...` folder).
