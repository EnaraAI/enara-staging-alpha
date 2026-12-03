# Head v2: driving a teacher head from Arabic audio

*ENARA plan steps 2–4, 2–3 Dec 2026. Code: `avatar-head/v2/` (Modal app `modal_v2.py`; workflow
`.github/workflows/avatar-head-v2.yml`; the stages to run are listed in `v2/run.json`).*

## What a head is
There is one folder per teacher on the Modal volume `avatar-head-work`, at `/final/<t>/` (also packed as `/final/<t>.tar`).

| file | what |
|---|---|
| `rgbavatar/model.ply`, `model_cfg.json` | RGBAvatar Gaussians (texture 480, 211k) bound to FLAME 2023 + teeth; load with `rgba_tool.load_model` |
| `tracked.npz` | the teacher's VHAP-tracked FLAME parameters for the training frames: the space the head was trained on |
| `ref.npz` | the rest frame used as the base (shape, static offset, neck, eyes, translation, jaw; `ref_index`) |
| `camera.json` | the training camera (the `transforms.json` header plus frame 0) |
| `plate.tar` | the rest frame's image, alpha and background (for previews only) |
| `flame_plain.npz` | FLAME 2023 as plain arrays + region vertex lists + MediaPipe embedding (used by the solver) |
| `mouth_model.npz`, `audio_model.npz` | the text-driven mouth models (see "What did not work") |
| `code/` | `rgba_tool.py`, `head_driver.py`, `v2/` (`render_v2.py`, `train_v2.py`, `mouth_model.py`, ...), `visemes/` |

## Driving: (audio, diacritised text) → FLAME → frames
1. **Mouth from audio.** Audio2Expression (LAM, `head_driver.audio2exp`) gives ARKit-52 weights at 30 fps. Only the
   jaw and mouth channels are used, and they are used as **geometry**: `G[t] = Σ_k w_k(t) · B_k[mouth vertices]`,
   where `B` is LAM's ARKit-on-FLAME shapes (`flame_arkit_bs.npy`). The result is resampled to 25 fps.
2. **Into the teacher's own space** (`render_v2.teacher_solver`: closed form, one matrix per teacher, torch float64).
   - Unknown: `x` = 100 expression coefficients + jaw pitch.
   - It minimises `|A_mouth (x − x_ref) − G|² + |A_eyes (x − x_ref) − blink|² + 0.3 |A_rest (x − x_ref)|² + λ (x − x_ref)ᵀ Σ⁻¹ (x − x_ref)`.
     - `A` is the FLAME vertex displacement per unit of `x`.
     - `Σ` is the covariance of the teacher's tracked frames.
     - Then each coordinate is clipped to the tracked p0.5–p99.5 range (`"clip": true`).
   - Driven frames therefore stay inside the space the head was trained on. Their Mahalanobis distance is about 12–14, against the teacher's own p99 of 14.
   - v1's torn mouth came from a fixed coefficient map from ARKit to FLAME, not from ARKit itself.
   - The solve is a fixed 101 × (mouth + eye vertices × 3) matrix per teacher: cheap enough for a browser.
3. **Text.** Diacritised Fusha gives the phoneme timeline:
   - `visemes.transcribe` + `visemes.align` on Piper's phoneme durations;
   - or, for any wav, `modal_v2.demo_align` (MMS_FA forced alignment of our g2p phonemes, per line).
   It sets the rest mouth in pauses and is the input of the text-only models. In the audio path above it is optional.
4. **Head motion belongs to the body/motion engine.** `--no_motion 1` gives FLAME with no head rotation. Previews add small sinusoids.
5. **Render.** `rgba_tool.flame_verts` → `rgba_tool.render` → composite over the torso plate, at 576×768.

```bash
# inside the Modal heavy image (cwd /opt/RGBAvatar); drive_fn in modal_v2.py builds exactly this
python /opt/enara/v2/render_v2.py --data EXPORT --seq SEQ --model rgbavatar/ --mouth mouth_model.npz \
  --g_npz teacher_f_demo_g.npz --phonemes teacher_f_demo_phonemes.json --wav teacher_f_demo.wav --out out/f \
  --ref REF --teacher f --variants '[{"name":"main","gain":1.0,"lam":0.05,"clip":true}]' \
  --flame_plain flame_plain.npz --arkit_bs flame_arkit_bs.npy --no_motion 1 --fps_out 30 --size 0
```
- Output per variant:
  - `<out>_<name>.mp4`;
  - `<out>_<name>_params.npz` (25 fps);
  - with `--fps_out 30`, also `<out>_<name>_flame30.npz`: `expr [T,100]` and `jaw_pose [T,3]` on the audio clock.
- **For the assembly:** the body owns global rotation, translation and the neck; the head adds only `expr` and `jaw_pose`. Shape, static offset and eyes come from `ref.npz`.
- **Motion demo:** `/final` comes with FLAME tracks for the 30 s demo, `scratchpad/head-shots/v2/demo/head_flame30_<t>.npz`. They are on `demo_<t>.wav`, the shared clock, with exact phoneme times in `demo_<t>_phonemes.json`.

## How the heads were made
- **Step 3 clips:** Wan 2.2 S2V-14B from the Gemini portrait, head-and-neck crop.
  - Per teacher: 9 clips of 14.8 s (the last 9.8 s), 576×768, 16 fps, 18 steps; one H100 per clip pair.
  - Audio: Piper ar_JO-kareem; the female voice is pitched up 3.5 semitones.
  - Text: 26 diacritised MSA sentences that cover every letter, hamza forms, tanwin, shadda, sukun and madda.
  - **Every S2V clip's mouth is 5 frames (200 ms) ahead of its audio.** It is corrected per clip using the scorer's offset.
  - After correction, `conf_at0_seg` is 0.16–0.25 (f) and 0.23–0.28 (m2), with offset 0.
  - Filter: `conf_at0_seg ≥ 0.147` (the LRW-AR aligned median 0.245 × 0.6) and |offset| ≤ 1; all 18 clips pass.
- **Step 4 tracking:** VHAP on 2,768 frames per teacher: the S2V clips + Wan idle/turn/turn_ud/expr/expr_b/vowels mapped to the same crop.
  - Whole batches only.
  - A frame filter drops each clip's last frame, pose jumps and implausible jaw (59/54 frames).
- **Step 4 training:** RGBAvatar, texture 480 (211k Gaussians), LPIPS (VGG) after 20k images; the hold-out is the last S2V clip.
  - First run: teeth gating + a mouth-weighted L1 step. The gate hid the teeth all through training: VHAP's mesh closes the inner lip, so the teeth triangles never show in the raster.
  - Second run (final): no gate, no extra step, 90k images, 28 img/s; held-out head L1 4.9 (f) / 3.9 (m2) on 0–255.

## Results (`conf_at0_seg`, Arabic lip-sync scorer; real LRW-AR anchors 0.25)
| version | f | m2 |
|---|---|---|
| LAM (one photo) | 0.159 | 0.124 |
| old v1 (fixed ARKit map) | 0.030 | 0.007 |
| old v2 (subspace) | 0.027 | 0.028 |
| step 2: LRW-AR phoneme model on the v1 heads | 0.010–0.019 | 0.000–0.002 |
| fast video: A2E geometry + teacher solve on the v1 heads | **0.127** | **0.127** |
| v2 heads (gated teeth), A2E geometry + solve, clipped | 0.129 | 0.137 |
| **v2 heads, retrained without the gate (final)** | **0.159** (offset +1) | **0.106** (offset +1) |

Videos are in `scratchpad/head-shots/v2/`: `final_sidebyside_<t>_lam_oldv2_new.mp4` and `final_student_view_<t>.mp4`.

## What did not work (honest)
- **LRW-AR phoneme→mouth (step 2).**
  - 12,000 clips were tracked (MediaPipe → FLAME, 0.6 px lip error), the 100 words were diacritised by hand, and MMS alignment was used.
  - The per-phoneme means are plausible (f/b/m most closed, w/u narrow, pharyngeals open), but the range is only 3–9 mm.
  - Within-clip R² on test is 0.12 for phonemes and 0.22 for audio. Driven mouths barely move.
- **Teacher-own mouth models from the S2V clips:** an audio MLP, kNN and unit selection, all with the same Piper voice as at run time.
  - Held-out within-clip R² ≤ 0.18, and negative for unit selection.
  - The S2V mouths follow the audio rhythm, not phoneme identity, and 2 min per teacher is too little.
  - They are kept in `/final` but not used.
- **Final heads, mouth interior:** with the gate gone there are no shards. But teeth are only partly learned: f shows blurry teeth/tongue,
  m2 a mostly dark cavity with a ragged inner lip edge. S2V teeth vary between frames, and VHAP's teeth mesh is approximate.
- **Preview background:** light grey, with smudges at the hair and ear edges (matte leftovers). Assembly replaces the background.
- **Realism target (Anam level):**
  - Lip sync reaches LAM level, not anchor level.
  - The face region is about 330–380 px wide (S2V at about 576×768 costs about 50 s of H100 per second of video), not ≥ 1024 px.
  - Skin is S2V-smooth, with no pores.
- **Training speed.** With the gate and the mouth step, training ran at 25 img/s, against 340 in v1.
- **numpy LAPACK** returned garbage inside the render process (torch + CUDA extensions loaded). The solver runs in torch and has a self-check.

## Cost
About $42 of Modal for the whole v2 path, by Modal's billing report: about $23.5 on 2 Dec and $18.5 on 3 Dec.
- S2V: about $18.5;
- VHAP: about $7.6;
- RGBAvatar: about $7.8 (gated), plus $5.2 for the retrain;
- LRW-AR tracking and models: about $1.5;
- drives and scores: about $2.
