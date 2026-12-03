# Hybrid live full-body avatar, test 1 (m2)

*3 Dec 2026. Code on branch `claude/avatar-hybrid`, folder `avatar-hybrid/`, Actions to Modal. Files on Modal volume `avatar-hybrid-work`. Outputs are in this folder.*

## Results at a glance
| What | Result |
|---|---|
| Final video | `teacher_m2_hybrid_v1.mp4`: 1920x1080, 25 fps, 30.4 s, with the demo audio |
| Side-by-side with v4 | `side_by_side_v4_hybrid_v1.mp4` |
| Clips used in the demo | Wan 2.2 **I2V-A14B** + Lightning 4-step LoRAs (owner's choice after the 5B face review) |
| Joins | 6 joins. Each join's biggest frame step is 0.6–3.7x the median step and stays at or under the 95th percentile of normal in-clip motion. Face strip: `face_joins_A14B_after_fix.jpg` |
| Points land on the board events | eq1 −0.02 s, x² +0.63 s, zone +0.04 s. Turn +0.34 s, think +0.21 s, listen +1.2 s |
| Arabic lip sync (`conf_at0_seg`) | MuseTalk live 0.078, no MuseTalk −0.002, v4 0.153, real anchors 0.25 |
| Live MuseTalk streams per GPU | T4 1, L4 3, A10 4, L40S 8 (TAESD decoder; see below) |
| Cost per student-minute | **about $0.0047** on L4, A10 or L40S; $0.0104 on T4 |
| Modal billing for the whole test | **$13.03** (real, Modal billing report, 13:02 UTC; recent minutes may still be added) |

## 1. Start frame
- **Files:** `start_frame_m2_1080.png` (frame) and `start_frame_m2_window.png` (the 832x1088 window the clips start from).
- **Steps:**
  1. BiRefNet cut-out of `teacher_m2_front.jpg`.
  2. Placed at v4's spot and size on the v4 plate: centre x 1650 px, head 240 px, feet 992 px.
  3. Qwen-Image-Edit-2511 relaxes the arms and harmonises the light.
  4. The original photo head is put back.
  5. The person and floor shadow are composited onto the exact plate.
- **Why the head and plate steps:** the edit re-rendered the ~100 px face, so identity drifted (`_faces.jpg`). It also re-lit the room with sunbeams.
- **Generation window:** clips are made in a fixed 692x904 px window around the teacher, at 1.2x (832x1088). The rest of the frame is the static plate. The face is about 105 px in the window and about 88 px in the final frame.

## 2. Clip library
- **First library: Wan 2.2 TI2V-5B**
  - 18 clips generated, 16 kept. Contact sheet: `clip_library_contact_sheet.jpg`.
  - 121 frames at 24 fps, 50 steps, 189 s per clip on H100.
  - Return to neutral: plain I2V with "back to the same relaxed pose" in the prompt works. A last-frame-anchor hack on TI2V greyed the end frames, so it was dropped.
- **Owner feedback:** "the face is not right when it moves." Diagnosis in `face_diagnosis_5B_chain.jpg`:
  - mainly the joins: the blend overlapped the incoming clip's first frames, where the head already snaps to profile, which ghosted the face;
  - also 5B's very fast head turns.
- **Demo library regenerated with Wan 2.2 I2V-A14B + Lightning 4-step**
  - 8 clips; face comparison in `a14b/face_5B_vs_A14B_point_left.jpg`.
  - 81 frames at 16 fps, retimed to 25 fps with RAFT bidirectional flow (126 frames).
  - Timing: 110–153 s generation per clip on H100, plus 8 s retime and a 90–150 s model load per container. Weights are prepared once on a CPU function: 126 GB fp32 to 69 GB bf16.
  - Versus 5B: A14B turns the head gradually through three-quarter views, holds identity better, and ends closer to the start pose (end-frame MAD to the start frame 3.3–5.7, vs 3.6–13.8 for 5B).
- **Identity and outfit:** no face or clothing changes in any kept clip.
- **Weaknesses:**
  - Wan does not separate "left / middle / right of the board" well. All pointing clips point roughly the same way, and the hand does not reach the far-left items.
  - A14B idle_a ends furthest from neutral (end-frame MAD 8.3).

## 3. Clip graph and joins (`hyb/chain.py`)
- **Events to clips** (from the demo motion json `actions`):
  - point → a pointing clip, with its apex (arm reaches 85% of its extension) placed on the event time; the hand-over zone uses the handover clip;
  - turn and think → centred on the event;
  - listen → from its time to the end;
  - gaps → talk clips in speech, idle clips in silence, retimed 0.85–1.18x.
- **Leaving a clip early ("exit"):** only on frames close to the start pose (matte IoU) **with the arm down**.
- **Soft events** (turn, think, listen) wait up to 0.9 s for a gesture to finish.
- **Join:** 8 frames (0.32 s).
  - The incoming clip **holds its frame 0**, which is the exact start frame, while the outgoing clip fades into it with a RAFT optical-flow morph. Then the incoming clip plays.
  - So a blend is always between two near-frontal, near-neutral poses, and the face stays rigid.
- **Measured jumps** (largest frame-to-frame change on the person, as a multiple of the median in-clip step):

| join (s) | 4.5 | 9.0 | 13.1 | 18.1 | 23.2 | 27.3 |
|---|---|---|---|---|---|---|
| blended (final) | 0.6 | 3.0 | 0.9 | 1.8 | 1.2 | 3.7 |
| hard cut would be | 3.5 | 4.8 | 4.8 | 4.6 | 3.2 | 5.3 |

  The 95th percentile of normal in-clip motion is 3.7x the median. Every join is at or under that, so there are no visible jumps. The largest, at 27.3 s, blends a smile into neutral (handover to listen).

## 4. Live mouth (MuseTalk 1.5)
- **Pipeline:**
  - MuseTalk 1.5 with the MediaPipe face track instead of mmpose/DWPose, using the same box rule;
  - box smoothed over 5 frames;
  - the mouth fades out on strong profiles and lost-track frames, so it is redrawn on 64% of frames in the demo;
  - live whisper features in 200 ms chunks;
  - TAESD decoder;
  - numpy paste-back (identical to MuseTalk's own paste).
- **Arabic lip sync** with our scorer (`conf_at0_seg`, 30 s, 25 segments; offset 0 in every MuseTalk case):

| | A14B chain (final) | 5B chain (draft) |
|---|---|---|
| no MuseTalk (Wan's own mouth) | −0.002 | −0.005 |
| MuseTalk offline features, SD-VAE | 0.073 | 0.088 |
| MuseTalk **live** features, SD-VAE | 0.074 | 0.087 |
| MuseTalk **live** features, **TAESD** (used) | **0.078** | 0.088 |
| v4 (3D head) / LAM / real anchors | 0.153 / 0.16 / 0.25 | |

- **Honest read:**
  - MuseTalk gives real, audio-driven mouth motion. The sync is clearly there (offset 0, up from ~0) but weak on Arabic, at about half of v4's score.
  - Contributing factors: small faces (~105 px upsampled to 256), head turns, and MuseTalk's whisper-tiny features.
  - Live features and TAESD cost nothing against offline SD-VAE.
- **Alternative:** a second lip-sync model was **not run** in this test.

## 5. Composite
- **Layers:**
  - the plate;
  - the lip-synced window, pasted with 28 px soft edges;
  - the v4 board: the tutor's own visual code, pre-rendered parts from `avatar-assembly`, the same items, positions and reveal times as v4, on the full-plate whiteboard convention;
  - ink drawn as a multiply, so it takes the board's light, and **hidden behind the person matte**, so a pointing arm passes in front of the ink;
  - light grain and the demo audio.
- **Not done:** no extra shadow or camera post. The Wan frames already carry their own floor shadow.
- **Visible issues:**
  - a faint rim where the window's left edge meets the plate when Wan's wall tone drifts slightly;
  - occasional soft or ghosted hands in fast arm motion (16→25 fps retime);
  - the pointing hand does not reach the far-left items.

## 6. Live speed
- **How it was measured:** MuseTalk 1.5 in a real streaming loop.
  - Audio arrives in 200 ms chunks (5 frames at 25 fps), with 120 ms look-ahead.
  - Per chunk: GPU log-mel of the last 30 s or less, whisper-tiny encoder, UNet plus decoder for the mouth crops, CPU paste-back (8 threads).
  - Per-frame materials (face box, masked and reference latents, blend mask) are precomputed once per library frame, offline. They take 65–100 ms per frame, so they cannot be computed live.
  - Real time means p95 chunk time below 180 ms. Several streams are batched into one UNet/decoder call.

**MuseTalk's own SD-VAE decoder is too slow for live:**

| GPU | 1 stream, batch 1 | 1 stream, 5-frame chunk | real-time streams |
|---|---|---|---|
| T4 | 10.8 fps, 462 ms/chunk | 12.7 fps | 0 |
| L4 | 20.1 fps, 248 ms | 27.7 fps, 180 ms | 0 |
| A10G | 20.9 fps, 240 ms | 35.3 fps, 142 ms | 1 |
| L40S | 24.0 fps, 208 ms | 61.7 fps, 81 ms | 2 |

**Live configuration: TAESD decoder + CUDA-graph UNet** (torch.compile, reduce-overhead mode):

| GPU | 1 stream, batch 1 | 1 stream, 5-frame chunk | **streams/GPU** (p95 ms) | next count up | $/h | **$/student-min** (+15% warm) |
|---|---|---|---|---|---|---|
| T4 | 27.5 fps, 182 ms | 45.3 fps, 110 ms | **1** | 2: 190 ms | 0.54 | **$0.0104** |
| L4 | 47.3 fps, 106 ms | 89.0 fps, 56 ms | **3** (140) | 4: 181 ms | 0.74 | **$0.0047** |
| A10G | 57.8 fps, 86 ms | 106.5 fps, 47 ms | **4** (140) | 6: 202 ms | 0.99 | **$0.0047** |
| L40S | 100 fps, 50 ms | 203 fps, 25 ms | **8** (129) | 12: 195 ms (10 not tested) | 1.99 | **$0.0048** |

- **Mouth latency** is the chunk (200 ms) + look-ahead (120 ms) + compute (25–140 ms), about 0.35–0.46 s. The TTS audio is delayed by the same amount.
- **Compile warm-up** takes about 3.5 min per server start.
- **CPU and bandwidth for clip playback and compositing** (measured):
  - Paste-back: 1.3–1.8 ms per frame, about 4% of one core per stream.
  - **Server-composited stream:**
    - decode a library clip at the window size: 6.9 ms per frame;
    - encode the window stream with x264 veryfast: 5.4 ms per frame;
    - together about 0.3 core per stream;
    - the window stream is 0.47 Mbit/s at CRF 23 (832x1088);
    - a full 1080p server composite costs 160 ms per frame in single-threaded numpy, so the board is not composited on the server.
  - **Recommended: browser-side compositing.**
    - The browser holds the library (8–18 clips of 126 frames, about 0.5–1 MB each at CRF 26, 832x1088), the plate, the board renderer and the person mattes.
    - The server sends only the mouth patch: 160x160 at 25 fps is about **62 kbit/s**, plus the clip schedule and box coordinates.
    - Server CPU per stream is then just paste-free MuseTalk: about 0.05 core.
- **A10G** is Modal's A10. Prices are the owner's list.

## 7. Look assessment
- **Does it look like real video?**
  - Mostly yes, more than v4. It is a real-looking man in a real-looking room.
  - Cloth folds, posture and weight shifts come from a video model, not a rig.
  - With A14B the head turns and the pointing look natural.
  - What still gives it away:
    - the small face is soft;
    - the mouth on Arabic is plausible but under-articulated, at half of v4's sync;
    - some hand ghosting in fast motion;
    - pointing goes roughly toward the board rather than exactly at the item.
- **Repetition:** the 30 s demo uses each clip once (point_left has two seeds). In a long lesson, idle and talk clips will repeat every 5 s per clip. A library of 6–8 talk and 3–4 idle clips with random choice and no back-to-back repeats is the minimum. Repetition of identical gestures is the biggest risk to the "real" look over a 20-minute lesson.
- **Joins:** with the hold-frame join, no join reads as a cut. Each one shows as a short (0.3 s) settle into the neutral pose. If many joins happen, he returns to the same neutral pose often, which reads as a tic. Fewer, longer clips help.
- **Mouth on Arabic:** visible open and close timed to speech, but weak on consonants (lip closures for م/ب, rounding). Score 0.078 vs v4 0.153.

## 8. What the factory needs to make a new teacher automatically
1. **Inputs:** one full-body photo and one portrait (from Gemini or a real photo), and the teacher's description line for the prompts.
2. **Start frame** (CPU + 1 H100 minute):
   - BiRefNet cut-out, placed at the scene's teacher spot;
   - Qwen-Image-Edit "arms relaxed" (arms only), then restore the original head and re-plate on the exact plate;
   - automatic check: the head matches the portrait (face embedding), and the background equals the plate outside the person.
3. **Library** (Wan 2.2 I2V-A14B + Lightning, about 2.5 min per clip on one H100):
   - 14–20 clips from a fixed prompt list (idle x3–4, talk x6–8, point x3, turn, listen x2, think, handover), 2 seeds for the pointing and turn clips;
   - automatic filters: end-frame MAD to the start below 6, arm down at the end, no identity drift (face embedding against the start frame), outfit colour drift below about 15, no second person or cut;
   - then a human glance at a contact sheet.
4. **Per-clip prep** (L4): mattes, pose distance, arm extension, apex, exits, face track, MuseTalk materials (latents, boxes, masks), the TAESD-ready latent cache, and encoded browser clips plus matte videos.
5. **Scene file:** plate, board rect in pixels (from the camera fit), window rect, and teacher spot. These are per classroom, not per teacher.
6. **Cost per teacher (real billing, this test):**
   - start frame about $0.9 (with retries);
   - 8 A14B clips about $2.5 (one H100, about 25 min wall);
   - prep about $0.1.
   - About **$5–6 per teacher for 16–20 clips**, once.
7. **Live server:** the clip-graph engine (event json → clip schedule; deterministic, CPU), and MuseTalk TAESD with a CUDA-graph UNet, batching up to 3 (L4) or 8 (L40S) students per GPU.

## 9. Spend (real Modal billing, 3 Dec)
| app | $ |
|---|---|
| clips (5B library, 18 clips) | 4.49 |
| bigtest (A14B: two runs crash-looped on a missing peft, then 1 good clip) | 2.76 |
| big (8 A14B clips + prep + chain + lips + final) | 2.45+ |
| pipeline (5B chain + lips + final + bench on 4 GPUs) | 1.04 |
| frame | 0.90 |
| lipstest | 0.55 |
| wantest | 0.52 |
| prep and chain | 0.32 |
| **total** | **$13.03** |

The A14B crash loop cost about $2.2. Fix: the GPU class now catches load errors instead of restarting, with retries=0, and the weights are prepared on CPU first.

## 10. Files
- **Start frame:** `start_frame_m2_1080.png`, `start_frame_m2_window.png`, `start_frame_candidates.jpg`.
- **Library:** `clip_library_contact_sheet.jpg` (5B), `a14b/` (A14B strip, clip and face comparison).
- **Joins and face:** `face_diagnosis_5B_chain.jpg`, `face_joins_A14B_after_fix.jpg`.
- **Mouth:** `lips/` (close-ups base / offline / live / live-TAESD, sheet) and `live_test/` (first L4 test).
- **Final:** `teacher_m2_hybrid_v1.mp4`, `side_by_side_v4_hybrid_v1.mp4`, `hybrid_v1_sheet.jpg`, `hybrid_v1_frame_pointing.png`.
- **5B draft for comparison:** `v1_5B/`.
- **Code:** `avatar-hybrid/modal_hybrid.py` (stages), `hyb/` (geo, frame, matte, wan, chain, lips, comp, board), `run.json`.
