# Teacher body v1 (ExAvatar): how to drive it and where the head goes

*Step j1–j2 of the avatar plan, 2–3 Dec 2026. Method chosen by the j0 bench (`BODY_METHOD_CHOICE.md` in the
scratchpad / sent to the owner): **ExAvatar** (SMPL-X Gaussians on the mesh).*

## Where the bodies are
- Modal volume **`avatar-body-work`**, folder `/bodies/<id>/`, ids `tf` (female teacher) and `tm2` (male teacher).
- Each folder holds:
  - `body_lbs.npz`: the baked body. It has plain linear blend skinning and no network, and it is what the
    browser will use.
  - `exavatar_snapshot.pth`: the full ExAvatar model, including its pose-dependent offset and colour
    networks. It is only needed for offline renders at the highest quality.
  - `smplx_optimized/`: the identity used in training (100 SMPL-X shape values, joint and face offsets).
  - `exavatar_config.py`.
- The bodies were trained from 10 Wan 2.2 clips per teacher, each 5 s at 704x1280. The clips are in
  `avatar-bodybench:/bodybench/wan/<f|m2>/`, and the fits in `avatar-bodybench:/bodybench/subjects/t<id>/`.

## `body_lbs.npz`
| key | shape | meaning |
|---|---|---|
| `mean_neutral` | (N,3) | Gaussian centres in ExAvatar's neutral "大" pose (legs slightly apart, metres, SMPL-X axes: y up, z forward). N = 167,390 (SMPL-X subdivided twice). |
| `scale` | (N,3) | Gaussian scale. ExAvatar's Gaussians are **isotropic**: the 3 values are equal and the rotation is identity, so the skinning never has to rotate a covariance. |
| `rgb` | (N,3) | colour in [0,1]. Pose- and view-independent: this is the base colour, without ExAvatar's pose-dependent colour offset. |
| `opacity` | (N,1) | all 1. |
| `skin_weights` | (N,55) | SMPL-X joint weights. They are already resolved per Gaussian: nearest SMPL-X vertex, and the exact vertex for hands and face. |
| `T_neutral_to_zero` | (55,4,4) | per-joint transform that takes the neutral pose to the SMPL-X zero pose (T-pose). |
| `joints_zero_pose` | (55,3) | SMPL-X joints in the zero pose for this teacher's shape and joint offsets. |
| `parents` | (55,) | SMPL-X kinematic tree (`parents[0]` is the root; treat it as -1). |
| `shape_param`, `joint_offset` | (100,), (55,3) | the identity. Needed only if you rebuild the joints yourself. |
| `is_face`, `is_lhand`, `is_rhand` | (N,1) | region masks: face (the FLAME region of SMPL-X), left hand and right hand. |
| `faces_upsampled` | (F,3) | triangles over the N centres (the subdivided SMPL-X mesh), for a mesh preview or for picking. |

## Driving it with SMPL-X parameters
Inputs per frame:
- `root_pose` (3);
- `body_pose` (21x3);
- `jaw_pose`, `leye_pose`, `reye_pose` (3 each);
- `lhand_pose`, `rhand_pose` (15x3 each);
- `trans` (3).

All rotations are axis-angle. Hands are **raw** rotations, the same convention as SMPL-X `flat_hand_mean=True`:
zero means a flat, open hand. Mixamo to SMPL-X retargeting must output this convention.

```
R      = rodrigues(concat(root, body[21], jaw, leye, reye, lhand[15], rhand[15]))   # (55,3,3), SMPL-X joint order
A2     = rigid_transform(R, joints_zero_pose, parents)    # standard SMPL-X forward kinematics, rest = zero pose
A      = A2 @ T_neutral_to_zero                           # (55,4,4): neutral pose -> posed
M_i    = sum_j skin_weights[i,j] * A[j]                   # per Gaussian
x_i    = M_i[:3,:3] @ mean_neutral[i] + M_i[:3,3] + trans
```
- `rigid_transform` is the usual SMPL `batch_rigid_transform`: it chains the rotations down `parents`, and
  each matrix is expressed relative to its rest joint.
- Covariance: `diag(scale^2)`. It is unchanged, because the Gaussians are isotropic.
- Colour: `rgb`. Opacity: 1.
- The output is in the camera frame the body was trained in (OpenCV axes: x right, y down, z forward). The
  root rotation of the training fits already contains the 180° flip from SMPL-X's y-up. To place the teacher
  in a scene, multiply by the scene's own view matrix.
- In the browser, the 55 joint matrices are computed once per frame on the CPU (cheap). The per-Gaussian sum
  is a vertex-shader job (keep the top-4 weights per Gaussian and renormalise, as usual for LBS on the GPU).
  Sorting is as for any splat scene.

## Verified
- `avatar-body/lib/bake_check.py` implements exactly the math above in about 20 lines of torch:
  - it loads `body_lbs.npz` and nothing else from training;
  - it renders through ExAvatar's own rasterizer settings.
- It reproduces ExAvatar's own skinning-only output exactly: identical held-out metrics (column "ExAvatar
  baked (browser file)" in the teacher sheets). It is cleaner than the full model on raised arms, because the
  full model's pose-dependent offsets add blotches there.
- Held-out quality on the teachers (PSNR / LPIPS, frames from the clips, every 8th held out):

  | Teacher | Baked (browser) | ExAvatar full | 3DGS-Avatar (reference only) |
  |---|---|---|---|
  | tf | 20.0 / 0.129 | 20.7 / 0.124 | 23.1 / 0.095 |
  | tm2 | 19.5 / 0.134 | 20.3 / 0.129 | 22.8 / 0.102 |

  So the bake costs about 0.8 dB against the full model.
- Speed: 140 fps on an A10G at 704x1280 (skinning + rasterising 167 k Gaussians in PyTorch).
- File: 9.7 MB as float32 npz; about 3–4 MB once quantised (fp16 positions, top-4 weights as uint8, rgb as uint8).

## Head and neck: where a separately trained head plugs in
- **Head region:** Gaussians whose weight on head (joint 15) + jaw (22) + eyes (23, 24) is above 0.5. The
  `is_face` mask is the front of that region (the FLAME face area of SMPL-X).
- **Neck seam:** the neck joint (12) has blended weights. Use `joints_zero_pose[12]` (neck) and `[15]` (head)
  to define the cut:
  - drop body Gaussians above the plane through the point 40 % of the way from neck to head, normal to the
    neck→head bone;
  - hide the body's head region entirely.
- **Attaching the head avatar** (a FLAME-based head, as in the head track):
  - its root follows the SMPL-X head joint transform `A[15]` (neck rotation `A[12]` for the lower ring);
  - FLAME's neck vertex ring is the counterpart of SMPL-X's neck: the vertex correspondence is SMPL-X
    `SMPL-X__FLAME_vertex_ids.npy`, which is in LHM's bundle next to the SMPL-X files;
  - the head's FLAME shape and the body's SMPL-X head are not the same size. Scale the head so its neck ring
    matches the body's ring at the seam, then blend the skin colour across about 2 cm (step j3).
- `jaw_pose` and `leye/reye` drive the body's own face only. Leave them at zero when the separate head is
  used.

## Known limits of v1
- The training clips are 5 s Wan 2.2 TI2V-5B clips:
  - 704x1280 with the whole body in frame, so the face and hands are only a few dozen pixels wide;
  - the turns reach the back but not always a full 360°.
  So the back and sides are softer than the front, and fingers are soft.
- There is no cloth dynamics: the jacket hem follows the legs rigidly. Fine for a blazer; a long loose skirt
  would not swing.
- The colour is baked: there is no lighting change, and the pose-dependent shading of the full model is lost
  in `body_lbs.npz` (0.1–0.3 dB of held-out PSNR on the bench, about 0.8 dB on the teachers).
- **The body's own face is not usable:**
  - it smears in turned and novel poses (a mouth-coloured blob);
  - its expressions are not driven (ExAvatar's FLAME expression offsets are not in the bake).
  - Always replace the head (see above).
- **The open jacket front:** with the arms overhead, the shirt under the jacket was rarely seen in the clips,
  so that area is softer.
- **Reference:** 3DGS-Avatar trained on the same clips is sharper: about 3 dB higher on held-out frames, with
  a better face. It still tears the clothes in some novel poses (jacket on m2, trousers on f), and it needs
  per-Gaussian networks every frame, so it is not the browser body.
