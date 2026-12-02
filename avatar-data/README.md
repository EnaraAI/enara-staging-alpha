# avatar-data: ready-made datasets for the realistic avatar teacher

Prepared for `PLAN_HEAD_BODY.md` (head steps r-m, r0–r3; body steps j0–j5). Data only, no training.

## Where the data lives

- **Modal Volume `avatar-data-cache`**, under `/datasets/<name>/`.
  - Training runs on Modal too, so mount the volume there: `modal.Volume.from_name("avatar-data-cache")`.
  - There is nothing in git or in Actions artifacts, and no copy in R2 (the repo has no R2 secret).
- Each dataset folder has a `_manifest.json` with files, bytes, hours, the finish time and the estimated Modal cost.
- `_tiny/` subfolders hold the small test samples each stage ran first. You can ignore them.

## Datasets

Sizes are on the volume. Costs are Modal's own billing figures (CPU only, no GPU).

**Total: about 294 GB on the volume. Total Modal spend: $5.74** (2 Dec 2026, including probes, tiny tests and retries).

| Dataset | Plan step | What we have | Size | Path on volume | Cost |
|---|---|---|---|---|---|
| **LRW-AR** (OSF rz49x) | r3: MSA viseme check | All of it. 19,962 clips (100 MSA words; 15,975 train / 1,997 val / 1,990 test), **6.76 h**. All clips prepared, 0 rejected | 2.3 GB | `/datasets/lrwar/shards/lrwar-00NN.tar` (50 shards), `LRW-AR.zip`, `license.txt` | $0.83 |
| **ViSpeR Arabic** (HF `tiiuae/visper`) | r-m, r3 | **Metadata only.** 27,675 train video ids plus the TEDx/wild test lists. Per video: segments (start/end), the Arabic transcript, and per-frame 5-point face landmarks. **No videos**: YouTube blocks downloads from Modal and from the GitHub runner ("confirm you're not a bot"). | 13.7 GB | `/datasets/visper_ar/meta/arabic_{train,test}/Arabic/...` and `videos_ids_*_ar.txt` | $0.03 |
| **MuAViC Arabic** (= mTEDx ar-ar, OpenSLR 100) | r-m | **Audio and text only.** 109 Arabic TEDx talks, **18.8 h** of segments (train: 95 talks, 11,821 segments, 16.1 h; valid: 1.5 h; test: 1.2 h). Per talk: .flac audio and .vtt; per split: segment .yaml (offset, duration) and .ar transcripts. No video (it is on YouTube) | 3.7 GB | `/datasets/muavic_ar/mtedx/` | $0.29 |
| **BEAT2** (HF `haiyangliu0/BEAT2`) | j4: gesture driven by speech | Full set, **66.95 h**. English 1,620 takes (53.5 h), Chinese 310 (9.3 h), Japanese 66 (2.3 h), Spanish 52 (1.8 h). Per take: SMPL-X body and hands plus FLAME face (`smplxflame_30/*.npz`, 30 fps), 16 kHz wav, TextGrid, emotion and semantic labels | 20.3 GB | `/datasets/beat2/beat_{english,chinese,japanese,spanish}_v2.0.0/` | $0.56 (both) |
| **BEAT** English (HF `haiyangliu0/BEAT` v0.2.1) | r3: fix the ARKit→head mapping | English only, 30 speakers, about 1,946 takes, **62.7 h**. ARKit-52 blendshape weights per take (`.json`: `names`, `frames[{weights,time,rotation}]`, 60 fps), `.wav`, `.TextGrid`, `.txt`. No BVH | 24.4 GB | `/datasets/beat/beat_english_v0.2.1/beat_english_v0.2.1/<speaker>/` | (with BEAT2) |
| **Seamless Interaction** (Meta, public S3) | j4: listening behaviour | 512 pairs (both people kept), train split, improvised and naturalistic alternated. **34.3 interaction-h / 68.5 person-h**. Per person: SMPL-H body and hands; movement v4 (head, gaze, expression, FAU, emotion, frame latent, alignment); boxes and keypoints; VAD and transcript; annotations; audio as 16 kHz mono FLAC. No video. Dropped: `hypernet_features` (inputs for Meta's own renderer). | 37.0 GB | `/datasets/seamless/<label>/train/<group>/<feature>/<file_id>.npy`, `audio/<file_id>.flac`, `pairs.json` | $1.45 |
| **GigaHands** (HF `freddie007/GigaHands`) | j4: pen grip and finger motion | Hand-motion annotations for all **236 sessions** (34 h, 56 subjects). 3D keypoints, MANO keypoints (raw and object-aligned), MANO params, cameras, plus 13,787 text annotations. No videos (1 TB). | 36.5 GB | `/datasets/gigahands/hand_poses_extracted/<session>/`, `annotations_v2.jsonl` | $0.09 |
| **CMU Panoptic** haggling | j0: benchmark full-body methods | **10 sequences × 8 HD views** (1920×1080, 29.97 fps; cameras 00,04,…,28), about 9.3 min each, 3 people talking and gesturing. Calibration, plus 3D body (coco19), face and hand keypoints and face-mesh tracks as packed tars. **No audio** (none on the server). | 155.9 GB | `/datasets/panoptic/<seq>/videos/hd_shared_crf20/hd_00_XX.mp4`, `calibration_<seq>.json`, `*.tar` | $2.45 |
| **UBC-Fashion** | j0: jacket and loose clothing on a 360° turn | 80 videos (60 train + 20 test, seeded pick) of models turning 360°. 17.4 min at 414×540 to 960×1254. | 0.09 GB | `/datasets/ubcfashion/{train,test}/*.mp4`, `selected.json` | <$0.01 |

### Not downloaded
- **Form-gated, dropped by owner decision:** NeRSemble, TalkBody4D, ArEnAV, Embody 3D, 4D-DRESS, People-Snapshot, ARCTIC.
- **Goliath-4:** gated (request by email to Meta). Skipped.
- **GaussianAvatar sample data:** the OneDrive/SharePoint share in the repo README loops on redirects (it needs a sign-in, or the link is disabled). Skipped.
- **ViSpeR and MuAViC videos:** YouTube's bot check blocks downloads from Modal and from the GitHub runner. One alternative was tried, and the attempt stopped as instructed. Cookies and proxies were not used, by decision.

### Notes
- **Volume file count.** Modal v1 volumes cap the file count at about 500k. Keep big per-frame annotation sets packed: the Panoptic keypoint tars are not unpacked, and the unpacked LRW-AR raw clips were removed (the zip stays). The source tarballs of ViSpeR metadata and mTEDx were deleted after unpacking.
- **LRW-AR `json` labels** use the word folder name as the label (Arabic script). The `lrwar_csv` field holds LRW-AR's own per-clip csv text, unchanged.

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
