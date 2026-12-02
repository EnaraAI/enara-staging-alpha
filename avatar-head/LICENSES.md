# Licences: avatar-head (ENARA Plan B, steps 2-4)

Gate 1 runs under the owner's recorded R&D decision (see `avatar-lhm/LICENSES.md`: research licences in Phase 0/1,
clean or licensed stack before the first paying customer). This file lists what each part of this folder uses,
what is **R&D only**, and the planned swap for each.

## What runs

| Component | Source (pinned) | Licence | Commercial use | Planned swap |
|---|---|---|---|---|
| **Our code** in this folder: `matte.py`, `head_driver.py`, `rgba_tool.py`, `modal_head.py`, `make_drive_inputs.py`, `visemes/` | ENARA | ENARA | Yes | n/a |
| RGBAvatar (training/rendering code; `rgba_tool.py` adapts its `train_offline_nersemble.py`) | github.com/gapszju/RGBAvatar @903653b | MIT | Yes | keep |
| RGBAvatar's modified `diff-gaussian-rasterization` (+ `simple-knn`-style Inria code in it) | in the RGBAvatar repo | **Inria/MPII research-only licence** (inherited) | **No** | port the few custom kernels (mesh binding, linear blending, fast-forward) to **gsplat** (Apache-2.0) |
| **VHAP** (FLAME tracker, monocular) | github.com/ShenhanQian/VHAP @6e1e770 | **CC BY-NC-SA 4.0 + Toyota "no commercial use" notice** | **No** | our own tracker: MediaPipe Face Landmarker (Apache-2.0) init + photometric fit of FLAME 2023 Open with gsplat/PyTorch3D |
| **nvdiffrast** (VHAP fork, also used by RGBAvatar for UV binding) | github.com/ShenhanQian/nvdiffrast @2271858 | **NVIDIA Source Code Licence: non-commercial** | **No** | PyTorch3D rasteriser (BSD) or a plain-PyTorch UV rasteriser for the one-off binding |
| face-alignment (VHAP's landmark detector) | PyPI 1.4.1 | BSD-3 (code); weights from the author's site | Code yes; check weights | MediaPipe Face Landmarker |
| fused-ssim | github.com/rahul-goel/fused-ssim @a7c48d6 | MIT | Yes | keep |
| PyTorch3D | v0.7.7 | BSD | Yes | keep |
| **FLAME 2023** (`flame2023.pkl`, `FLAME_masks.pkl`; the version with jaw rotation, **not** the Open one) | LAM's assets in the `avatar-lhm-cache` volume | **FLAME model licence: non-commercial research; also forbids training models for commercial use** | **No** | **FLAME 2023 Open** (CC-BY 4.0, owner registered; `licensed/FLAME2023Open.zip` in R2). Needs re-tracking and retraining on the Open bases. |
| ARKit-52-on-FLAME shapes (`flame_arkit_bs.npy`) used for the fixed 52->100 map | LAM's assets | derived from FLAME 2023 inside LAM's bundle | **No** | rebuild the 52 shapes on FLAME 2023 Open (sculpt or fit), then recompute the map |
| LAM Audio2Expression (brows, blinks, head energy) | github.com/aigc3d/LAM_Audio2Expression @02a703c, HF `3DAIGC/LAM_audio2exp` | Apache-2.0 | Yes | keep |
| Piper TTS (test audio only) + espeak-ng inside it (phoneme timing) | `piper-tts` 1.8.0, voice `ar_JO-kareem-medium` | Piper code GPL-3 (piper1-gpl) incl. espeak-ng GPL-3; voice: "see dataset" | **Test renders only**; runs as a separate process, our code only reads its output | licensed TTS with timing (e.g. Azure viseme events / ElevenLabs timestamps) |
| Wan 2.2 TI2V-5B training clips | avatar-wan branch | Apache-2.0 (model); clips are ours | Yes | keep |

## Arabic viseme engine (`visemes/`)

Written by us from Arabic phonology. Nawar Halabi's **Arabic-Phonetiser is CC BY-NC 4.0** and its GPL port
inherits that: it was **not copied** and is not a dependency (read only as a reference for which phenomena
to cover). espeak-ng is GPL-3 and is only run as a separate process (inside Piper) to get phoneme durations.

## Data handling

- FLAME-derived data (tracked parameters, trained Gaussian heads) stays in the Modal volume `avatar-head-cache`
  and in the private R2 bucket `enara-avatar-assets` under `avatar-head/<date>/`. Never in git.
- The trained models leave Modal only **encrypted** (AES-256, key wrapped with the operator's RSA public key in
  `keys/`); the private key never leaves the operator's machine. The encrypted Actions artifact is deleted
  after the copy to R2.
- Renders (MP4/PNG) are fine to share internally. The teachers are fictional (Gemini portraits, Wan clips);
  students must be told the teacher is AI-generated.

## What blocks commercial use (summary)

1. VHAP (CC BY-NC-SA + Toyota notice) -> our own tracker.
2. FLAME 2023 non-Open + LAM's ARKit-on-FLAME shapes -> FLAME 2023 Open + rebuilt ARKit shapes.
3. Inria rasteriser in RGBAvatar -> gsplat port.
4. nvdiffrast -> PyTorch3D / plain PyTorch.
5. Piper voice -> licensed TTS.

RGBAvatar itself (MIT), our viseme engine and Audio2Expression (Apache-2.0) are clean.

## Required credit once FLAME 2023 Open is used

> FLAME: Li, T., Bolkart, T., Black, M. J., Li, H., Romero, J. "Learning a model of facial shape and expression
> from 4D scans." ACM Transactions on Graphics (Proc. SIGGRAPH Asia) 36(6), 2017. FLAME 2023 Open,
> flame.is.tue.mpg.de, licensed under CC-BY 4.0.

## Citations

- RGBAvatar: Li et al., "RGBAvatar: Reduced Gaussian Blendshapes for Online Modeling of Head Avatars", CVPR 2025.
- VHAP: Qian, "VHAP: Versatile Head Alignment with Adaptive Appearance Priors" (GaussianAvatars tracker), 2024.
