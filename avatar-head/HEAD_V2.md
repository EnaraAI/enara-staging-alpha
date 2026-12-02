# Head v2: driving a teacher head from Arabic audio

*ENARA plan steps 2–4, 2 Dec 2026. Code: `avatar-head/v2/`. Numbers: see the end of this file.*

## What a head is
One folder per teacher (Modal volume `avatar-head-work`, `/final/<teacher>/`):

| file | what |
|---|---|
| `rgbavatar/model.ply`, `model_cfg.json` | RGBAvatar Gaussians bound to FLAME 2023 + teeth (load with `rgba_tool.load_model`) |
| `tracked.npz` | the teacher's tracked FLAME parameters (training frames): the space the head was trained on |
| `ref.npz` | the rest frame used as the base pose (shape, static offset, neck, eyes, translation) |
| `camera.json` | the training camera (`transforms.json` header) |
| `mouth_model_<t>.npz` | the teacher's own phoneme → mouth model (LRW-AR model fine-tuned on the teacher's tracked Arabic clips) |
| `mouth_model.npz` | the generic LRW-AR (MSA) phoneme → mouth model |

## Driving: (audio, diacritised text) → FLAME → frames
1. **Phonemes with times.** `visemes.transcribe(text)` (our g2p for diacritised Fusha) and `visemes.align(phonemes,
   tts_alignment, sample_rate)` with the TTS's phoneme durations (Piper gives them). Any TTS with phoneme or character
   timings works; without timings, `visemes.nominal` spreads typical durations over the audio. Output: `[[sym, t0, t1], ...]`.
2. **Mouth trajectory.** `mouth_model.drive_z(MouthModel(npz), timed, n_frames)` → `z [T, 16]` at 25 fps: an MLP reads
   the phoneme classes in a ±7-frame window (±280 ms: coarticulation), pauses ≥120 ms go to the rest mouth, light
   temporal smoothing. `MouthModel.geometry(z) - geometry(z_rest)` = mouth-region vertex displacement (metres) on the
   FLAME template (identity-free).
3. **Into the teacher's own space.** `render_v2.teacher_solver(...)` → one closed-form linear solve per frame for the
   FLAME expression (100) + jaw pitch: match the mouth displacement, keep the rest of the face still, add blinks, and a
   Mahalanobis prior from the teacher's tracked frames so the result stays where the head was trained (this is what
   fixes v1's torn mouth). It is a fixed 101×(mouth+eye vertices) matrix per teacher, so it is cheap in a browser.
4. **Head motion.** small yaw/pitch sinusoids plus nods with the speech envelope (`head_driver.head_motion`).
5. **Render.** `rgba_tool.flame_verts` → `train_v2.gated_render` (teeth only where their triangles are visible) →
   composite over the torso plate. The whole loop is `render_v2.py`.

```bash
python avatar-head/v2/render_v2.py --data EXPORT --seq SEQ --model rgbavatar/ --mouth mouth_model_f.npz \
  --phonemes teacher_f_arv_phonemes.json --wav teacher_f_arv.wav --out out/f --ref REF \
  --variants '[{"name":"main","gain":1.0,"lam":0.05}]' --flame_plain flame_plain.npz --arkit_bs flame_arkit_bs.npy --gate 1
```

For the body assembly: the head needs per frame only `expr[100]`, `jaw_pose[3]`, `neck_pose[3]` (+ the fixed
shape / static offset / eyes from `ref.npz`); the body owns the global rotation and translation of the neck joint.

## How the mouth model was learned (step 2)
- **LRW-AR** (100 MSA words, news anchors): 30 shards (5 test + 25 train). Per frame: MediaPipe FaceMesh → the 105
  landmarks with a FLAME embedding → batched FLAME 2023 landmark fit (our `flame_lite`, identical to RGBAvatar's FLAME
  to 0.0 mm) with per-clip shape, per-frame expression/jaw/pose, temporal smoothing.
- **Phoneme timing**: each word diacritised by hand (`v2/words.json`), our g2p (as said inside a sentence, final case
  vowel left to the wildcard), MMS_FA forced alignment inside LRW-AR's own word window.
- **Model**: PCA (16) of mouth-region geometry; MLP on ±7-frame phoneme windows with a per-clip bias (speaker rest
  mouth). Driving happens directly in FLAME space; there is no ARKit step for the mouth (ARKit is used only for blinks).

## Results
(filled in below as the runs finish)
