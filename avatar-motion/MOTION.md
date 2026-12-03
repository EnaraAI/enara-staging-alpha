# avatar-motion: the teacher's full-body motion (plan step j4)

`motion.compose(script)` turns one lesson utterance (speech + board events) into **SMPL-X parameters per frame at
30 fps**: body, both hands, the neck/head and the eyes. It drives the photoreal full-body Gaussian teacher, which is
trained on an SMPL-X skeleton by the body path. **The face is not made here.** Jaw and expression come from the
head path (FLAME), and the assembly step joins them. See "Combining with the head" below.

It is the prototype's motion engine (`avatar-pathb`: board actions, IK, look rules, merge rule) moved onto SMPL-X,
with three data-driven layers added:

| Layer | Source | How |
|---|---|---|
| Writing, with the pen tip on the ink | prototype IK | Two-bone arm IK (the elbow is a pure hinge, with a pole). The hand is oriented so that the pen axis goes into the board, and part of the forearm twist is moved from the wrist into the elbow. The pen-tip error is fed back into the wrist target (up to 8 passes). The body glides along the board with the ink. |
| Pointing, presenting, hand-over, stepping and turning | prototype rules | Point: step back from the board, half-turn, aim the index along shoulder→target, stop 12 cm short. Hand-over: open palm towards the zone. After either, the teacher goes back to the home spot. Stepping and walking use a procedural gait with min-jerk root paths. |
| Look rules | prototype | Look at the student while talking, at the pen tip while writing, at the target while pointing, at the zone during a hand-over, and up and to the side while thinking. Neck 40% / head 60%, clamped to yaw ±70° and pitch ±25°. The eyes finish the turn. |
| Co-speech gestures (torso, head, free arm) | **BEAT2** (SMPL-X) | Motion matching on prosody, which works the same in any language: energy, pitch movement, onsets and voicing, normalised per utterance. No words and no English model are used, so Arabic audio works. 40-frame windows every 20 frames are matched (top-40 by feature distance), then a Viterbi pass picks smooth joins without repeats, and the overlaps are cross-faded with slerp. The database is mirrored, so either arm can lead. When the right arm is busy at the board, windows where the left arm leads are preferred. |
| Listening | **Seamless Interaction** | Listening windows (this person silent, the partner talking) give the spine3/neck/head motion as deltas, plus the gaze encoding. The best windows (clear nods, smooth) are chained with cross-fades. If the student's voice activity is given, a single nod is added after each student pause, at the median delay measured on Seamless. |
| Hand poses | **GigaHands** (MANO) | The pen grip is the medoid over the 121 annotated pen-writing segments. Relaxed and fist poses come from slow frames. Point is the fist with the index straight. Open is the relaxed hand at 45%. |
| Idle | procedural | Breathing (spine and collars, 4.2 s period) and a slow weight shift (pelvis sideways, the feet stay planted). |

**Merge rule (the prototype's).** The board action owns the right (writing) arm. Gestures use the other arm and the
torso, at 55% torso amplitude while writing or pointing, and both arms when the board is idle. Listening and
thinking switch the gestures off. The face is separate.

## Call it

```python
from motion.compose import Assets, compose
assets = Assets(hmf="/lhm/lhm/pretrained_models/human_model_files",  # SMPL-X model (avatar-lhm-cache volume)
                work_dir="/work/motion")                            # gesture_db.npz, listen_db.npz, hand_poses.npz
res = compose(script, assets)
```

`script` (a JSON-able dict). Time 0 is the start of the audio:

```json
{
  "teacher": "f",                      // or "m2", or {"name":..., "betas":[10 floats], "home":[x,z], ...}
  "audio": "utt.wav",                  // or {"samples": [...], "sr": 16000}
  "words": [{"w": "هذه", "t0": 0.42, "t1": 0.71}, ...],
  "duration": 30.0,                    // optional
  "start": {"at": "home"},             // or [x, z]
  "events": [
    {"type": "write", "word": 3, "id": "eq1", "strokes": [[[0.30,0.21],[0.31,0.24],...], ...], "duration": 3.0},
    {"type": "point", "t": 12.4, "at": [0.318, 0.235], "hold": 2.2},
    {"type": "look", "t": 15.0, "target": "student"},     // "student" | "board" | [u, v]
    {"type": "think", "t": 18.0, "dur": 2.5},
    {"type": "handover", "t": 22.6, "zone": [0.72, 0.45, 0.97, 0.92], "dur": 1.8},
    {"type": "listen", "t": 25.4, "dur": 5.0, "student_voice": [[26.0, 27.2]]},
    {"type": "goto", "t": 9.0, "at": "home"}               // "home" | "aside" | [x, z]
  ]
}
```

- An event has either `t` (seconds) or `word` (the index of the word it is anchored to, as in the Lesson Stream).
- Body actions (`write`, `point`, `handover`, `goto`) run one after another. If one is due while the body is busy,
  it starts when the body is free, like the prototype's Director waiting for the hand. `res["events_out"]` gives the
  real start and end times, so the board can stay in sync.
- `strokes` are pen paths in board coordinates. `motion.strokes.text_strokes(text, at, height, math=)` makes them
  from Arabic text (shaped, written right to left) or from maths (mathtext), if the caller has no stroke data.
- `write.duration` fits the pen speed (0.2 to 1.4 m/s) to the prototype's `est_ms`. Without it, the speed is
  0.5 m/s.

`res` (one value per frame unless noted):

| key | shape | meaning |
|---|---|---|
| `global_orient`, `body_pose`, `left_hand_pose`, `right_hand_pose`, `jaw_pose`, `leye_pose`, `reye_pose` | (T,3), (T,63), (T,45), (T,45), (T,3)… | SMPL-X axis-angle. `jaw_pose` is zero here and comes from the head path. |
| `transl`, `betas` | (T,3), (1,10) | smplx-layer convention: the world pelvis is J_pelvis(betas) + transl |
| `pen_tip`, `pen_axis`, `pen_visible`, `pen_down` | (T,3), (T,3), (T,), (T,) | The marker in the hand. Draw it from the tip back along −axis, 13 cm. |
| `ink` | list | Per board element: its strokes, with the time each point is drawn. The board can reveal its ink exactly under the pen. |
| `look_target`, `state`, `joints` | (T,3), (T,), (T,55,3) | The look point; the state label (talking, writing, pointing, thinking, handover, listening, stepping, idle); the world joint positions. |
| `events_out`, `meta` | | Real event times; the conventions, board and student position. |

**Convention:** SMPL-X neutral, `use_pca=False`, `flat_hand_mean=True` (absolute finger rotations), 10 betas. This
is the same layer setup as the body path's `smplx_layer`. The world is y-up, in metres, and the rest body faces +z.

**Board config** (`motion/config.py`, the same as the prototype's `boardMapping.ts`):

- 16:9, 2.4 m × 1.35 m, centre (−0.5, 1.42, 0.03), so the bottom edge is at about 0.75 m and the top edge at about 2.1 m.
- The board plane is z = 0.03, facing +z.
- Board (u,v) has its origin at the top-left, with v going down.
- The student's eyes (the camera) are at (0, 1.2, 5).

**Teacher config:**

- Home spot (1.05, 0.55), right of the board.
- Stand offset from the pen tip (0.40, 0.34), or (0.28, 0.22) for f, so that the f teacher can reach the top line (v = 0.2, 1.83 m).
- Write yaw −1.3 rad.
- Elbow pole (1, 0.7, 0.3).
- `betas`: pass the body path's fitted betas. Without them, β₀ is fitted to the height (f 1.66 m, m2 1.78 m), and IK
  and reach always use the actual skeleton.

## Combining with the head (assembly step)

The head path gives FLAME `jaw_pose` and `expression` per frame at 30 fps, from the same wav. This engine gives
everything else. Frame *i* of both is time *i*/30 s on the same audio clock.

1. **Body avatar (SMPL-X skeleton):** use this engine's `global_orient, body_pose, hands, transl, betas` as they
   are. If the body avatar also deforms the face region, set `jaw_pose` from the head path's FLAME jaw (the same
   axis-angle; the SMPL-X jaw joint is FLAME's jaw), and set `expression` from the head path. SMPL-X's expression
   space is FLAME's: take the first 10 coefficients, or 100 with SMPL-X 2020.
2. **Head avatar (FLAME Gaussians):** drive the FLAME global pose from this engine's **head joint (15)**:
   - rotation: `R_flame = G_head(i)` (the world rotation from FK; `joints[i,15]` is its position);
   - translation: put FLAME's head/neck pivot on `joints[i,15]` (FLAME's own root is the neck, so subtract its
     rest offset once).
   Neck and head motion, the look rules, gesture head motion, listening nods and the thinking tilt are all in that
   rotation already, so the head path must **not** add its own head rotation on top. Use only its jaw and
   expression; at most, add its small speech-rhythm head motion scaled down.
3. **Eyes:** `leye_pose` / `reye_pose` hold the gaze that the head did not cover (look rules, clamped to ±30°/±20°,
   plus the listening gaze). Use them as FLAME eye poses unless the head path has better tracked eyes.
4. **Seam:** the body and head avatars meet at the neck, so blend the seam in the neck region. The skin tone and
   lighting match is step j3.
5. **SMPL instead of SMPL-X** (if the body avatar was trained on SMPL): body joints 1–21 are the same in SMPL
   and SMPL-X. Use `body_pose` (63) and append the SMPL hand joints 22/23 as zero (69). Fingers are lost.

## Data and assets (Modal)

| Asset | Built by | From | Size |
|---|---|---|---|
| `/work/motion/gesture_db.npz` | `gesturedb` | BEAT2: English (14 clips/speaker), Chinese, Japanese, Spanish | 293 MB (522 clips, 9.9 h, 1.07 M frames) |
| `/work/motion/listen_db.npz` | `listendb` | Seamless Interaction: all 512 pairs on the data volume, both people | small (400 six-second windows + 548 single nods) |
| `/work/motion/hand_poses.npz` | `hands` | GigaHands MANO params: 121 pen-writing segments plus sampled frames | tiny |

Volumes:

- `avatar-data-cache` (datasets) and `avatar-lhm-cache` (SMPL-X) are read-only.
- `avatar-motion-work` holds our packed outputs only (no per-frame files).

The **conventions were checked on the data**:

- BEAT2 hand poses are already absolute: their mean correlates 0.92 with SMPL-X `hands_mean`, so nothing is added.
- GigaHands MANO params are relative to the mean hand (correlation 0.16), so `hands_mean` is added. This was checked on a close-up sheet (`render:hands`): with the mean added, the hands look natural; without it, they are twisted.

## Run it

- Workflow `.github/workflows/avatar-motion.yml`. `avatar-motion/run.json` lists the jobs, each `"stage"` or
  `"stage:arg"`.
- Every job runs on Modal CPU in an ephemeral app, and the app is stopped afterwards.
- Stages (`modal_motion.py`):

  | Stage | What it does |
  |---|---|
  | `probe` | Prints the data layout. |
  | `gesturedb[:N]` | Builds the gesture database (`N`: a tiny test with N clips). |
  | `listendb[:N]` | Builds the listening library. |
  | `hands` | Builds the hand-pose library. |
  | `demo[:tiny]` | Piper TTS, word timings and strokes, then compose, for teachers f and m2. |
  | `render[:f,m2]` | Preview mp4s and contact sheets. |
  | `render:hands` | The hand-convention sheet. |
  | `billing` | Modal's billing report. |

- Local CPU check without the body-model files: `python tests/dry_compose.py <out dir>`. It uses a fake skeleton
  and needs `arabic-reshaper` and `python-bidi`.

## The 30 s demo

`motion/demo.py` runs the prototype script in fusha:

greet → write «المعادلة», then `x^2+3x=10` at [0.3, 0.2] → point at x² → look at the student (هل الأمر واضح؟) →
think → hand-over zone → listening.

- Voice: Piper `ar_JO-kareem-medium`, as in the head path. The female teacher is pitched up 3.5 semitones.
- Word times come from Piper's phoneme alignments.
- Outputs, per teacher (`f`, `m2`), are in `/work/motion/demo/`:
  - `motion_<t>.npz` (the SMPL-X sequence and extras);
  - `motion_<t>.json` (ink, events, words);
  - `demo_<t>.wav`;
  - `script_<t>.json`.

**Results (2 Dec 2026):**

| | f | m2 |
|---|---|---|
| Length | 30.7 s | 30.4 s |
| Height | 1.66 m | 1.78 m |
| Pen tip on the ink, pen-down frames | mean 0.0 mm, max 3.1 mm | 0.0 mm |

Over the timeline, the teacher:

| Action | Time |
|---|---|
| Writes | 5.1 s |
| Points | 2.2 s |
| Thinks | 3.4 s |
| Hands over | 1.8 s |
| Listens | 3.6 s |
| Steps or walks | about 9.5 s |
| Gestures while talking | the rest |

Previews are made by `render`: a grey mesh, the board with its ink, the pen, and a head close-up inset. The
contact sheet shows the same moments as the description above.

**Word timing note:** the `ar_JO-kareem-medium` voice gives no phoneme alignments, so word times come from the
speech energy and letter counts of each line, with the detected pauses put at the punctuation. The assembly step
must use `demo_<t>.wav` as the clock for the head path too (lips from the same audio), otherwise the two drift.

**Known limits:**

- The gait is procedural and the feet can slide a little.
- When the arm is high, the pen orientation comes before a natural wrist.
- The thinking pose is one IK target, not a learned motion.
- The gestures come from BEAT2 speakers, who mostly stand without a board, so they are matched on prosody only,
  with no meaning.

---

# Motion v2 (3 Dec 2026): the teacher never writes; all body and hand motion comes from real data

The owner's ruling: board content (text, equations, graphs, highlights, the hand-over zone) appears by itself,
and the assembly renders it. The teacher presents: talks with gestures, points at items without touching them,
turns towards the board, looks at the student, thinks and listens. There is no IK pen, no procedural walk and no
A-pose.

## How it works (`motion/engine2.py`, `compose2`)

| Layer | Data | How |
|---|---|---|
| Base body, talking and pauses | **BEAT2, all of it**: 2,048 clips, 4 languages, 66.2 h, full body with real legs, weight shifts, arms and **real hands** | Motion matching on prosody (energy, pitch movement, onsets, voicing). These features do not depend on the language, so Arabic works. 40-frame windows every 20 frames give the top-40 candidates; a Viterbi pass scores the joins on 13 body joints, legs included; the overlaps are cross-faded. BEAT2's own deictic gestures, which point at the audience, are left out of the base. |
| Pointing, turning, thinking, listening | **Wan 2.2 reference clips → GVHMR** (world-grounded SMPL-X): 18 new clips (9 per teacher) and the body path's 14 Wan clips | Each clip is placed at its event, faded in and out over 0.5 s, and its root motion is kept. For pointing, the clip's own apex is aligned to the event and held by slowing the clip near the apex. Only clean clips are used: the apex must be inside the clip and the turn under 63°. The arm then gets a light IK correction (85%) so the index aims at the item, stopping 30 cm short. Wan swaps left and right, so every point, step or turn clip is mirrored, when needed, to act towards the board side. The first 0.6 s of every Wan clip is the portrait's A-pose and is dropped. |
| Listening | the Wan listen clip + **Seamless** nods (v1 library) | The body comes from the clip; nods are added on the neck and head. |
| Hands | BEAT2 (base), **GigaHands** relaxed / point poses (action clips have no hand capture) | — |
| Root | the sources' own root velocities, scaled by pelvis height | A slow correction keeps the stand spot and the facing between intentional moves. |
| Feet | — | Planted frames (slow and low) are found on the result. Each planted foot is locked at its mean position with leg IK, keeping the foot's world orientation; the lowest planted foot sits on the floor. Demo: residual planted-foot speed p95 is 4–15 mm/s, from 40–60 mm of raw slide before the lock. |
| Head and eyes | — | Light look corrections (student, item). The clips' own head motion stays. The eyes finish the gaze. |

**Model choice:** motion matching over real clips, not a trained network. Every frame is real captured or
extracted motion, blended at the joins. This was the safest way to get natural legs, weight shifts and hands in the
time available.

## The real teacher bodies

The skeleton comes from `avatar-body-work /bodies/{tf,tm2}/body_lbs.npz` (`motion.body.body_from_lbs`):

- `joints_zero_pose` drives FK and IK;
- the floor and height come from the body's zero-pose Gaussians;
- `shape_param` (100) is written into `betas`.

Convention: `transl` as in the smplx layer with the body's own joints, so world pelvis = `joints_zero_pose[0] + transl`.
Hands use `flat_hand_mean=True`. The previews skin the body's own surface (Gaussian centres + `faces_upsampled`,
following BODY_V1.md), so the proportions are the real ones.

## Board (full whiteboard of the v3 plate)

There is no handwriting, so the whole whiteboard is used. It comes from the assembly's v3 plate fit (inner board
px [501.5, 218.8]–[1506.9, 637.8] at 357.24 px/m, the same linear map as the 16:9 area):

| | Value |
|---|---|
| Centre | (−0.671, 1.456, 0.03) |
| Size | **2.814 × 1.173 m** |
| x range | −2.078 to 0.736 m |
| y range | 0.870 to 2.043 m |

**Every box in the json is (x, y, w, h) in 0..1 of this FULL board, with the origin top-left and y down.**
The teacher's home is (0.95, 0.5), right of the board. The student (camera) is at (−0.7945, 1.1435, 5.7928).

## Outputs (`motion/demo2.py`, `save2`)

Files (Modal `avatar-motion-work:/motion/v2/demo/`, and in `scratchpad/motion-shots/v2/`):
- `motion_<t>_v2.npz`:
  - SMPL-X axis-angle: `global_orient`, `body_pose`, `left/right_hand_pose`, `jaw_pose` (0: from the head path), `leye/reye_pose`;
  - `transl`, `betas`;
  - `joints` (world), `look_target`, `state`.
- `motion_<t>_v2.json`:
  - `items`: each has `id`, `kind` (text | math | graph | highlight | zone | part), `content` (title text, equation, graph spec `{fn, fn_py, x, y, axes, marks}`, highlight target), `box`, `t_start`, `t_end`, `reveal` (type | draw | fade), and `center`. `eq1.x2` (kind `part`) is the x² box inside the equation, from its glyphs, with `point_at`.
  - `actions`: point (with `target` and `target_uv`, the centre of the item or sub-part), look, turn, think, listen. Each has a time in seconds.
  - `ink`: optional stroke timings, in v1 format, for a renderer that wants strokes.
  - `words`; `meta` (board convention, skeleton, feet stats).
- `demo_<t>_v2.wav`: the clock for the head path (the same Piper voice; f is pitched up 3.5 semitones).

Demo timeline (both teachers, ~30.4 s):

| Time | What happens |
|---|---|
| 0.4 s | Greet |
| 5.0 s | «المعادلة» appears |
| 5.7 s | x²+3x=10 appears; the teacher presents it (points at it) |
| 8.8 s | The parabola draws itself; the teacher turns to the board |
| 13.0 s | A circle highlights x² |
| 13.6 s | The teacher points at x² |
| 16.5 s | The teacher looks at the student |
| 18.5 s | The teacher thinks, hand to chin |
| 23.7 s | The zone appears |
| 24.2 s | The teacher presents the zone |
| 26.4 s | Listening with nods |

## Run it

Stages are in `modal_v2.py`, selected in `run.json` as `v2<stage>[:arg]`:

| Stage | What it does |
|---|---|
| `wan` | The reference clips (H100). |
| `gvhmr` | Extraction (L40S). Its image is built only for this stage. |
| `db:beat` | The BEAT2 full-body database (CPU, packed chunks on the volume). |
| `pipeline:m2,f` | Reference clips → demo → previews. |
| `render` | The previews alone. |

## Known limits

- The step clips barely step. Wan's "two steps" mostly became a weight shift, so the demo stays on its spot.
  Steps in the data are only the small ones from BEAT2 and the turn clips.
- The teacher f far-pointing clip turned to profile, and GVHMR got that arm wrong. It is rejected
  automatically, and f uses m2's clip (motion only; her own skeleton).
- The pointing hold uses the clip slowed near the apex (up to ×2). Very long holds would look slow.
- Pointing at x² happens from the home spot, about 2.7 m from the item: a natural far point, not touching.
