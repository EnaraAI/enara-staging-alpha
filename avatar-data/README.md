# avatar-data: ready-made datasets for the realistic avatar teacher

Prepared for `PLAN_HEAD_BODY.md` (head steps r-m, r0–r3; body steps j0–j5). Data only, no training.

## Where the data lives

- **Modal Volume `avatar-data-cache`**, under `/datasets/<name>/`.
  - Training runs on Modal too, so mount the volume there: `modal.Volume.from_name("avatar-data-cache")`.
  - There is nothing in git or in Actions artifacts, and no copy in R2 (the repo has no R2 secret).
- Each dataset folder has a `_manifest.json` with files, bytes, hours, the finish time and the estimated Modal cost.
- `_tiny/` subfolders hold the small test samples each stage ran first. You can ignore them.

## Datasets

STATUS_TABLE

## Formats

### Face-crop clips (LRW-AR; ViSpeR would use the same if its videos become reachable)
Prepared with `dsprep.process_clip`, using MediaPipe FaceMesh on CPU. Each clip is stored as tar shards (WebDataset layout), one key per clip:

| file | content |
|---|---|
| `<key>.mp4` | 256×256 face crop at 25 fps, H.264 (crf 20), no audio. The box is smoothed over time and its size is constant within a clip. |
| `<key>.wav` | 16 kHz mono PCM covering the same time range. Frame *i* matches samples `[640·i, 640·(i+1))`. |
| `<key>.npz` | Per frame: `box` (x0, y0, side in source pixels), `found` (face detected), `lips` (the 40 MediaPipe lip landmarks, xy normalised to the crop, float16), `lip_idx`. |
| `<key>.json` | Label (`word`, `split`), source path, frame count, face-detected fraction, and LRW-AR's own per-clip csv text. |

Clips where a face was found in less than 80% of frames are dropped, and so are clips shorter than 0.5 s. The manifest counts them under `rejected`.

### Motion / feature sets
These keep the original layout of each source; nothing is converted. See each section below.

## How to run

The workflow is `.github/workflows/avatar-data.yml`. It runs on every push to `claude/avatar-data` that touches `avatar-data/**`.

- `avatar-data/run.json` lists the stages to run:
  - `"name"` is a full run;
  - `"name:N"` is a tiny test on N items;
  - `"ytrunner"` is the one-off YouTube check from the Actions runner.
- Each stage is one Actions job and one ephemeral Modal app (CPU only).
- Each stage is resumable: files already on the volume are skipped.
- Code:
  - `modal_data.py` holds the stages;
  - `dsprep.py` holds the face crop and audio helper.
