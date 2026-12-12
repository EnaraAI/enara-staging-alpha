# Generated footage of the live teacher: pilot (7 Dec 2026)

Owner's goal: Anam/Tavus realism at our price. Step 1 fine-tunes MuseTalk on more footage of this teacher. Step 2
replaces the looped listen clip with real listening clips. We generate the footage instead of filming it.

## Plan
- **Talking**: LongCat-Video-Avatar 1.6 (MIT license). It is driven by audio and already sits in the factory branch
  (`modal_hybrid.lc_run`). On 3 Dec it scored identity 0.88 and sync 0.27–0.29 on this teacher's photo. It is
  conditioned on a crop of `/work/avbody2/start.png` at the crop's own pixels, and driven by the teacher-voice clips
  in `avatar-hybrid/inputs/mtcmp` (fusha, Egyptian, English).
  - Why not the factory's body-clip model (Wan2.2 I2V-A14B + Lightning): it has no audio input. A MuseTalk
    fine-tune needs lips in sync with real speech.
  - The pilot runs two framings with the same face pixels (~240 px): 720p 832x1088 and 480p 544x704 (head and
    shoulders). If the 480p one passes, it is the cheaper route.
- **Listening**: the factory's own waist-up clip generator (Wan2.2 I2V-A14B + Lightning 4 steps, 1280x1088). Each
  clip starts and ends on start.png, so the clips chain like the gesture clips. Five clips: nod, slow blink,
  glance and return, small smile, attentive still.
- **QC per clip** (CPU):
  - identity: facenet-pytorch VGGFace2 embedding and DINOv2-small face-crop embedding, cosine against start.png
  - teeth and mouth opening: a mouth-box pixel heuristic on MTCNN landmarks, over speech frames only
  - wall flicker and lighting drift: a static wall patch
  - face size in pixels, and face jumps
  - The QC also builds a contact sheet and a ~30 s montage.
- **Budget**: pilot estimate ~$4.3, hard stop at $4.8. Whole-task cap $60, checked against Modal's bill before each
  run.
- **Where things live**:
  - Clips stay on volume `avatar-hybrid-work` under `/work/genfoot/pilot`.
  - Runner: `.github/workflows/avatar-genfoot.yml`, which runs `avatar-hybrid/genfoot.py` as an ephemeral Modal app,
    never a deploy.

## Pilot result (7 Dec 2026, Cairo time)

### Runs
- **Run 1** (47872083548, 6:53 PM, cancelled at 8:45 PM): my bug. The config file was read inside the containers, where
  it doesn't exist, so the first CPU check crashed and restarted for 1 h 50 min. No GPU ran. Cost $0.004.
- **Run 2** (47894680293, cut down):
  - **Talking**, LongCat 1.6 with our teacher voice:
    - `t720_waist`: 10.1 s at 832x1088, 65.7 GPU-s per video-s, $1.02.
    - `t480_head`: 16.5 s at 544x704, 21.4 GPU-s per video-s, $0.55, which is **$0.033 per video-second**.
  - **Listening**, A14B at 1280x1088: `l_nod`, `l_blink` and `l_glance`, about 41 GPU-s per video-s, $0.28 per 5 s clip
    plus $0.17 to load the model.
  - `l_smile` was skipped because the budget guard counted the model load. Fixed.
  - The QC step crashed (MTCNN boxes are object arrays). Fixed.
- **QC re-run** (47898622578): $0.02.
- **SyncNet** (47898790414): on the GitHub runner CPU, no Modal cost.
- **Modal bill** for avatar-genfoot-pilot: **$3.14**.

### Numbers per clip

| Clip | Identity facenet (p05) | DINO | Face px | Teeth* | Mouth open | Flicker | Light drift | SyncNet LSE-C / offset |
|---|---|---|---|---|---|---|---|---|
| t480_head | 0.913 (0.824) | 0.916 | 199 | 9% | 91% | 0.11 | 2.7 | 7.86 / −2 |
| t720_waist | 0.921 (0.837) | 0.921 | 199 | 19% | 86% | 0.09 | 2.5 | 7.45 / −2 |
| old LongCat 3 Dec (reference) | 0.933 (0.852) | 0.936 | 288 | 18% | 90% | 0.15 | 1.9 | 8.00 / −2 |
| l_nod | 0.980 (0.954) | 0.983 | 200 | – | 0% | 0.22 | 2.1 | – |
| l_blink | 0.966 (0.936) | 0.983 | 205 | – | 0% | 0.23 | 1.7 | – |
| l_glance | 0.958 (0.921) | 0.962 | 199 | – | 20%** | 0.25 | 2.5 | – |

Live HD avatar for comparison: SyncNet LSE-C 5.13 / 5.18 at offset 0 / +1.

\* The teeth heuristic under-counts. The contact sheet's mouth close-ups show clear upper and lower teeth and wide opening
in every talking clip, so teeth is reported, not gated.

\*\* A false positive from the dark lip line; the mouth is closed in the frames. Recalibrated for the full set.

### What this means
- **Lip sync is much stronger than the live avatar's**, but every LongCat clip has the same 2-frame (80 ms) offset.
  Shift the audio/video pairing by 2 frames when the MuseTalk training set is built, and check it with one SyncNet
  re-score.
- **Identity is stable**: facenet 0.91–0.98. No lighting change (drift under 3 grey levels, flicker under 0.25) and no
  face jumps.
- The 480p head crop gives the same face pixels as 720p at half the cost per second, so it is the route for the full
  set.

### Full set (owner approved, 7 Dec)
- **Framing**: head and shoulders only. Talking and listening are both generated at the 544x704 head crop of start.png
  (x 518–1062, y 0–704). That crop contains the live head window (x 535–1041, y 0–440).
- **Talking**: 30 clips × 26.1 s = 13.1 min.
- **Listening**: 60 clips × 5.06 s = 5.1 min (nod, blink, glance, smile, still, tilt, 10 of each).
- **Budget**: two chunks with a $25 cap each, projected total about $42–51 including the pilot.

## Full set, chunk 1 (7 Dec 2026, run 47906622373, 10:02–10:47 PM Cairo)
The owner stopped the full set after chunk 1. Chunk 2 (run 47915516566) was cancelled while pending, with no spend. It
can run later with `"stage": "full"` and the chunk-2 ranges if the MuseTalk fine-tune shows gaps.

### What was made
All clips are on volume `avatar-hybrid-work` under `/work/genfoot/full/`.
- **Talking**: 15 clips `talk/c00..c14.mp4`, 26.12 s each, 6.5 min in total.
  - LongCat 1.6 at 480p, 544x704 head crop, 25 fps, with the audio track.
  - Speech is in our live voice (VoxCPM2 + LoRA e1_s1400, the live male reference clips), in fusha, Egyptian and English
    in turn. Sentences come from the voice fine-tune's text sets.
  - Each clip's speech is in `audio/cNN.wav`, with the text timeline in `audio/cNN.json`.
- **Listening**: 30 clips `listen/<behaviour>_<k>.mp4` (nod, blink, glance, smile, still, tilt), 5.06 s each at 16 fps,
  544x704 head crop. Each starts and ends on start.png's crop: end difference 2.2–3.3 grey levels.

### Cost and speed
- Talking: 19–22 GPU-s per video-s, $0.75–0.87 per clip, about $0.030 per video-second.
- Listening at the head crop: about $0.10 per clip (including model loads), less than half the pilot's $0.28 at
  1280x1088.
- Speech: $0.33.
- QC: $0.18.
- **Modal bill**: avatar-genfoot-full $18.06 + avatar-genfoot-pilot $3.14 = **$21.20 for the whole task**, against the
  $60 cap.

### QC (run 47916141177)
| | Made | Pass | Identity facenet | Face px | Mouth open (speech) | Flicker | Light drift |
|---|---|---|---|---|---|---|---|
| Talking | 15 | **15** (6.53 min) | 0.909–0.926 (p05 ≥ 0.813) | 198–200 | 87–94% | 0.09–0.11 | 1.8–3.2 |
| Listening | 30 | **24** (2.02 min) | 0.938–0.983 (p05 ≥ 0.859) | 196–202 | 0–2.5% | 0.18–0.34 | 0.7–5.3 |

- **Listening rejects**: blink_00, blink_02, blink_04, smile_03, still_03 for face jumps (3–12), and tilt_00 for
  lighting drift 5.3. By eye, tilt_00 is a real reject (large head turn, mouth opens). The blink "jumps" may be the
  blinks themselves at 16 fps, but they are kept out to be safe.
- **Teeth**: the heuristic reports 3–19% of speech frames. By eye, the mouth close-ups show clear upper and lower teeth
  in every talking clip, so the heuristic under-counts.

### Lip sync (SyncNet, run 47916141137, same scorer as the live HD check)
| Clip | LSE-C / offset as made | LSE-C / offset with the audio advanced 80 ms |
|---|---|---|
| c00 (fusha) | 8.42 / −2 | 8.32 / 0 |
| c01 (Egyptian) | 8.24 / −2 | 8.26 / 0 |
| c02 (English) | 9.34 / −2 | 9.38 / 0 |
| c03 (fusha) | 9.08 / −2 | 9.11 / 0 |

Live HD avatar for comparison: LSE-C 5.13 / 5.18. LongCat's mouth is a constant 2 frames (80 ms) off the voice, so when
the MuseTalk training pairs are built, **use audio from t + 0.08 s for video frame t**. That gives offset 0 with no loss
of confidence.

### Next
MuseTalk fine-tune on the 15 talking clips, with the 80 ms pairing shift. Then swap the 24 good listening clips in for
the looped listen clip in the live head view.
