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
