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

## Result
(filled in after the pilot run)
