# Licences: avatar-lhm (ENARA Path B, Phase 0)

| Component | Where it comes from | Licence | Commercial use |
|---|---|---|---|
| LHM code + weights (LHM-1B-HF / 500M-HF) | github.com/aigc3d/LHM, HF `3DAIGC/LHM-*` | Apache-2.0 | Yes |
| LAM **code** (head) | github.com/aigc3d/LAM @3395736 | Apache-2.0 | Yes |
| **LAM weights** (LAM-20K) | HF `3DAIGC/LAM-20K`, `3DAIGC/LAM-assets` | **Conflict:** the HF model cards say Apache-2.0, but the GitHub repo added `LICENSE_WEIGHT` = **CC BY-NC 4.0** on 2026-06-10 | **Treat as No** until Alibaba confirms in writing |
| LAM Audio2Expression (code + streaming weights) | github.com/aigc3d/LAM_Audio2Expression, HF `3DAIGC/LAM_audio2exp` | Apache-2.0 (repo and HF card) | Yes |
| OpenAvatarChat (reference stack) | github.com/HumanAIGC-Engineering/OpenAvatarChat | Apache-2.0 | Yes |
| LAM WebGL renderer | github.com/aigc3d/LAM_WebRender (fork of Mark Kellogg's GaussianSplats3D) | MIT | Yes |
| FLAME 2023 (`flame2023.pkl`, inside LAM's and LHM's bundles; not the Open variant) | HF `3DAIGC/LAM-assets`, LHM prior bundle | FLAME licence: non-commercial research | No |
| Piper TTS (test audio only) | github.com/rhasspy/piper, HF `rhasspy/piper-voices` | code MIT; voices vary: `en_US-ryan` CC BY-NC-SA 4.0, `ar_JO-kareem` and `en_US-amy` "see dataset URL" | Test renders only; pick a licensed voice/TTS for the product |
| **SMPL-X** body model (owner's copy: SMPL-X v1.1 NPZ, `SMPLX_{NEUTRAL,MALE,FEMALE}.npz`) | smpl-x.is.tue.mpg.de, registered by the owner | SMPL-X Model Licence: **non-commercial research only** | **No**, not without a commercial licence (Meshcapade) |
| **FLAME 2023 Open** (`FLAME2023Open.zip`) | flame.is.tue.mpg.de, registered by the owner | **CC-BY 4.0** | Yes, **with credit** (below) |
| FLAME 2019 (`flame/2019/generic_model.pkl` etc., present in LHM's bundle) | inside `LHM_prior_model.tar` | FLAME Model Licence: non-commercial research only | No |
| LHM prior bundle (`LHM_prior_model.tar`: SMPL-X files, FLAME files, multi-HMR, SAM2, Sapiens, VGGHead, ...) | HF `3DAIGC/LHM` | mixed; each part keeps its own licence | see notes |

## Decisions and rules

- **R&D use now is the owner's documented decision** (Path B document, licences section: work under the
  research licence in Phase 0 and 1, buy the commercial licence before the first paying customer).
- **Commercial use of anything driven by SMPL-X needs the Meshcapade commercial licence before the first
  paying customer.** This covers the LHM avatars themselves: their skinning weights, skeleton and canonical
  shape are derived from SMPL-X.
- **LHM's own prior bundle includes SMPL-X (and FLAME) model files.** The same licences apply to those copies
  as to the owner's: SMPL-X = research only; FLAME 2019/2020 = research only. The owner's registration covers
  our research use. The fetch step logs, by SHA-256 only, whether the bundle's SMPL-X files equal the owner's.
  Before any commercial use, either the bundle's FLAME 2019/2020 files are replaced by FLAME 2023 Open or
  a FLAME commercial licence is obtained.
- **LAM weights:** the GitHub `LICENSE_WEIGHT` (CC BY-NC 4.0, added 2026-06-10) contradicts the Apache-2.0 HF model
  cards. Until Alibaba confirms, the LAM head is R&D only, like SMPL-X. Fallbacks for a commercial head: the LHM
  head itself (SMPL-X face, needs Meshcapade anyway), or a licence/permission from Alibaba Tongyi.
- **FLAME:** LAM was trained with `flame2023.pkl` (FLAME 2023, non-commercial). The owner's FLAME 2023 Open is a
  different file (different bases); swapping it in would need validation and maybe retraining. Gate 1 uses the
  bundled FLAME 2023 for research only.
- The face is driven by LAM's own ARKit-52-on-FLAME blendshapes (`flame_arkit_bs.npy`, from LAM's assets), the same
  52 shapes that Audio2Expression outputs and that the LAM WebGL renderer uses.
- Licensed files are **never committed, printed, put in Actions artifacts or results branches**. They live in
  the private R2 bucket `enara-avatar-assets/licensed/` and in the Modal volume `avatar-lhm-cache` (`licensed/`),
  where `modal_recv.py` stores them after an exact SHA-256 check.
- Generated avatars (Gaussians + SMPL-X skinning data) are SMPL-X derivatives: kept in the Modal volume only,
  never committed. Renders (MP4/PNG) are fine to share internally.
- The two teachers are fictional people generated with Gemini (no real person's likeness, no consent needed).
  Any avatar of a real person needs that person's written consent (Path B document).

## Required credit (FLAME 2023 Open, CC-BY 4.0)

> FLAME: Li, T., Bolkart, T., Black, M. J., Li, H., Romero, J. "Learning a model of facial shape and expression
> from 4D scans." ACM Transactions on Graphics (Proc. SIGGRAPH Asia) 36(6), 2017. FLAME 2023 Open,
> flame.is.tue.mpg.de, licensed under CC-BY 4.0.

Put this credit in the product's credits/about page once FLAME 2023 Open is used in anything shipped.

## Citations (Apache-2.0 projects)

- LHM: Qiu, Gu, Li, Zuo, et al. "LHM: Large Animatable Human Reconstruction Model from a Single Image in Seconds", ICCV 2025.
- LAM: He et al. "LAM: Large Avatar Model for One-shot Animatable Gaussian Head", SIGGRAPH 2025.
