# Body method choice (plan step j0)

*3 Dec 2026, about 01:00 Cairo time.*
- *Sheets: `sheet_pan1.png`, `sheet_pan2.png`, `sheet_ubc1.png`, `sheet_ubc2.png` in this folder.*
- *Numbers: `metrics.json`.*
- *Code: branch `claude/avatar-body`, folder `avatar-body/`.*

## The answer
**ExAvatar wins.**
- It is the only one of the three that **stays intact in poses it never saw**: pointing up, writing, open arms and a turned body, on all 4 test people.
- It is also the only one with **real fingers and a face** (SMPL-X).
- Its pose-independent part already gives full quality, so it **bakes to plain skinning** for the browser: no network runs per frame.

## What we tested
- **Methods:**
  - GART: plain skinning, plus "latent bones" for loose clothes;
  - 3DGS-Avatar: skinning, plus two small neural networks that run for every point, every frame;
  - ExAvatar: SMPL-X with hands and face; the points sit on a fine body mesh.
- **People (one camera each):**
  - 2 real people talking and gesturing in CMU Panoptic, 60 s each;
  - 2 fashion models doing a 360° turn in loose clothes (UBC-Fashion):
    - a jacket over a long skirt;
    - a flared dress.
- **Same inputs for every method:**
  - the same body fits (Multi-HMR + DWPose + our refinement; Panoptic's 3D keypoints too);
  - the same mattes (SAM);
  - the same held-out frames.

## Results
Held-out quality (higher PSNR/SSIM and lower LPIPS are better; measured on the person's box, white background):

| Person | GART PSNR / SSIM / LPIPS | 3DGS-Avatar | ExAvatar | ExAvatar, skinning only |
|---|---|---|---|---|
| pan1: talking, new gestures | 16.7 / 0.851 / 0.221 | 18.2 / 0.879 / **0.150** | **18.4 / 0.880** / 0.167 | 18.3 / 0.879 / 0.167 |
| pan2: talking, new gestures | 21.4 / **0.895** / 0.169 | **22.2** / 0.894 / **0.112** | 22.1 / 0.890 / 0.133 | 22.1 / 0.891 / 0.133 |
| ubc1: jacket + long skirt, 360° | 19.2 / 0.867 / 0.210 | **22.1 / 0.890 / 0.136** | 18.0 / 0.856 / 0.193 | 17.9 / 0.856 / 0.194 |
| ubc2: flared dress, 360° | 22.2 / 0.876 / 0.120 | **25.7 / 0.916 / 0.071** | 21.1 / 0.862 / 0.120 | 20.8 / 0.853 / 0.123 |

Novel poses (judged by eye on the sheets):
- **ExAvatar: clean on all four people.**
  - Arms, hands and the side view stay whole.
  - Loose skirts move stiffly with the legs.
- **3DGS-Avatar:**
  - **Fine where the training clip had similar arm poses** (Panoptic).
  - **Breaks where it did not** (UBC): it paints the dress colour along a raised arm, in red smears.
- **GART:** shards and holes in every new pose, both in the body and in the skirt.

Browser feasibility and cost (per person, Modal A10G):

| | Gaussians | Skinning | Network each frame | Web size (rough) | Mid-range phone (rough) | Training |
|---|---|---|---|---|---|---|
| GART | 81–116 k | LBS + 32 extra bones from a tiny pose network | tiny (once per frame, on the CPU) | 5 MB (SH cut to degree 1) to 17 MB (full SH degree 4) | ~30 fps likely | 7–11 min, $0.2–0.3 |
| 3DGS-Avatar | 103–224 k | learned skinning field + per-point networks | **yes, two networks for every point** | 55–120 MB checkpoint; the networks cannot run in WebGL | **<5 fps; needs distilling first** | 44–78 min, $1.1–2.0 |
| **ExAvatar** | **167 k, all round (isotropic), colour only** | **plain SMPL-X LBS once baked** | **none** (we drop the pose-dependent part: −0.0 to −0.3 dB) | **~3–4 MB quantised** (~10 MB float) | **~30 fps likely** (to be measured at gate j2) | 46–49 min for 6 k steps, $1.2–1.3 |

The phone fps figures are estimates from splat counts, not measurements. Gate j2 is where they get measured.

## Why ExAvatar, given the owner's "beat Anam" target
- **What a viewer notices first is pieces flying off an arm, not a 1 dB difference.** A live teacher is driven by IK, Mixamo clips and, later, speech gestures, so it will always meet poses that are not in the training clips. ExAvatar is the only method that never fell apart.
- On the real use case (Panoptic: talking and gesturing, unseen gestures), its held-out quality **ties** 3DGS-Avatar: PSNR 18.4 vs 18.2 and 22.1 vs 22.2. 3DGS-Avatar keeps a small lead in LPIPS (fine texture).
- **Hands and face:** SMPL-X gives finger joints, a jaw and eyes; the other two have mitten hands.
- **Browser:** it bakes to about 3–4 MB with no per-frame network.

## Its weak spots (honest)
1. **Loose clothes:**
   - The points are tied to the body mesh, so a long or flared skirt cannot swing. It moves stiffly with the legs and looks "solid" when turned.
   - On the two 360° fashion turns it lost to 3DGS-Avatar by 3–4 dB.
   - Fitted clothes are fine: a blazer, trousers, a fitted dress or a knee skirt.
2. **Fine texture is a bit softer than 3DGS-Avatar:**
   - sequins, knit and fabric weave;
   - LPIPS 0.133 vs 0.112 on pan2.
3. **Hands:**
   - The finger joints are there, but the colour is only as good as the training video.
   - In the UBC clips the hands always overlap the dress, so they came out dress-red.
   - Hands must be seen clearly, against the background, in the training clips.
4. **Sides and back:** they are only as sharp as the views in the clips. Unseen sides get glossy blotches.
5. **Lighting is baked:** colour is fixed, with no view- or pose-dependent shading in the browser version.

## Where it still looks unlike real video (vs Anam)
- Cloth does not wrinkle or fold with the motion; it stretches with the skin.
- There are no pose-dependent shadows (armpits, elbows): it shades the same in every pose.
- Fingers are soft at full-body framing. Training at 704x1280 with the whole body in frame gives hands only a few dozen pixels.
- Faces are soft and low-detail at full-body distance in every method. **That is why a separately trained head is needed (step j3)**: the head track's avatar is far sharper than any body method here.
- Anam is a 2D video model, so it gets cloth, shadows and sharp hands for free. It cannot move the camera or the body freely; we can, but the 3D body pays for that with the points above.

## What the teachers' training videos must contain (for step 7)
- **Framing:**
  - full body, head to feet, always inside the frame with about 5 % margin;
  - fixed camera at chest height, no zoom, no cuts;
  - plain light-grey background, soft even light, no hard shadows.
- **Resolution:**
  - at least 720x1280 portrait. More is better: 1080x1920, if the generator allows it, doubles the pixels on the hands and face.
  - 24–30 fps.
- **Clothes:**
  - the same fitted outfit in every clip, with no long loose skirt and no open flapping jacket;
  - plain fabric, no fine stripes;
  - **sleeves a different colour from the trousers or skirt**, so hands and arms separate from the clothes;
  - no props, except possibly a marker later.
- **Content:** about 10–12 clips of 5–10 s, so **1–2 minutes in total**:
  1. 2 slow turns covering front, side, back and the other side, arms a little away from the body;
  2. arms raised overhead and out to the sides (covers the armpits and the jacket stretch);
  3. pointing high and to the side, with each arm;
  4. writing on an invisible board at shoulder height, body turned about 30–45°;
  5. 2 clips of talking with open-hand gestures at chest height, palms and backs of the hands visible;
  6. a side step and back;
  7. relaxed idle.
- **Hands:** in at least half the frames they should be clear of the body and against the background.
- **Reject a clip if it shows:**
  - identity drift or an outfit change;
  - a missing or extra limb;
  - an object appearing;
  - the body leaving the frame.

**Already done:** 10 clips per teacher, made with Wan 2.2 TI2V-5B at 704x1280, 5 s each. Identity and outfit held in all of them. The weak points:
- the turns reach the back but not a full circle;
- the side step barely moves;
- one writing clip has a faint floating line.

## Steps 7–8: the two teachers (done 3 Dec, about 02:20 Cairo time)
- **Sheets:**
  - `sheet_tf.png` and `sheet_tm2.png` in this folder;
  - columns: ground truth | 3DGS-Avatar (reference) | ExAvatar | ExAvatar LBS part | ExAvatar **baked browser file**.
- **ExAvatar bodies:**
  - trained on the 10 Wan clips per teacher: 13.5 k iterations, about 2 h 20 min, $3.6–3.8 each;
  - saved on Modal volume `avatar-body-work`, `/bodies/tf` and `/bodies/tm2`.
  - How to drive them, and where the head attaches: `avatar-body/BODY_V1.md` on the branch.
- **Held-out PSNR / LPIPS:**

  | Teacher | Baked browser file | ExAvatar full | 3DGS-Avatar |
  |---|---|---|---|
  | tf | 20.0 / 0.129 | 20.7 / 0.124 | **23.1 / 0.095** |
  | tm2 | 19.5 / 0.134 | 20.3 / 0.129 | **22.8 / 0.102** |

- **Honest reading:**
  - With good training clips, 3DGS-Avatar is clearly sharper (about 3 dB) and has better faces.
  - It still tears clothes in some new poses (m2's jacket on raised arms, f's trousers when writing), and it
    cannot run in a browser without being distilled.
  - ExAvatar's baked file is clean in every test pose, about 10 MB (3–4 MB quantised), and 140 fps on an A10G.
- **Next lever for "beat Anam" realism:**
  - a separately trained head (j3);
  - 1080x1920 clips, or a second, closer framing of the upper body for hands and face.
  - Optional later: distil 3DGS-Avatar's pose-dependent detail into ExAvatar's baked colours, as a "hero" tier.

## Cost and time of the bench
- **Spend, final:** about $34 of Modal for the bench plus steps 7–8 (budget $40). The bench part was about $22. That is the sum of each job's printed cost (A10G list price + CPU/RAM), plus about $0.5 for cancelled jobs.
- **What it included:**
  - subjects and dry runs: about $1.2;
  - GART: $1.0 for 4 people;
  - 3DGS-Avatar: $6.2;
  - ExAvatar: $7.4 (including one re-run after the off-centre camera fix);
  - teacher clips: $4.9.
- **Wall time:** about 3.5 hours for the bench; about 7 hours in total including the teachers.
