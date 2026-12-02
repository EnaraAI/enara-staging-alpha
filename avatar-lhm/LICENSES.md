# Licences: avatar-lhm (ENARA Path B, Phase 0)

| Component | Where it comes from | Licence | Commercial use |
|---|---|---|---|
| LHM code + weights (LHM-1B-HF / 500M-HF) | github.com/aigc3d/LHM, HF `3DAIGC/LHM-*` | Apache-2.0 | Yes |
| LAM (head, step 7, later) | github.com/aigc3d/LAM | Apache-2.0 | Yes |
| **SMPL-X** body model (owner's copy: SMPL-X v1.1 NPZ, `SMPLX_{NEUTRAL,MALE,FEMALE}.npz`) | smpl-x.is.tue.mpg.de, registered by the owner | SMPL-X Model Licence: **non-commercial research only** | **No**, not without a commercial licence (Meshcapade) |
| **FLAME 2023 Open** (`FLAME2023Open.zip`) | flame.is.tue.mpg.de, registered by the owner | **CC-BY 4.0** | Yes, **with credit** (below) |
| FLAME 2019/2020 (`generic_model.pkl`, if present in LHM's bundle) | inside `LHM_prior_model.tar` | FLAME Model Licence: non-commercial research only | No |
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
