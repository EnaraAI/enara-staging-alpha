# Plan: "Path B" avatar teacher prototype (three.js, in the browser)

*2 Dec 2026, updated after reading the technical document "ENARA — المدرّس الأفاتار والسبورة: وثيقة تقنية (الطريق ب)". Plan only: no code until Mohamed says "go".*

## How this prototype fits the document
- **Covered:** the student-device side of the architecture. That is Phase 1 (the board, the Lesson Stream protocol, and a Director stand-in) and most of Phase 2 (the teacher writes: IK on the ink path, quality tiers A/B/C, look and gesture rules), all in the browser.
- **Stand-in for Phase 0:** instead of the LHM/LAM Gaussian avatar (SMPL-X/FLAME), the teacher is a **Mixamo mesh**. This avoids the SMPL-X/FLAME licence question for now (document, licences section) and lets us test the board and motion before the Phase 0 quality gate.
- **Decision 7, every model behind a fixed interface:**
  - The renderer sits behind an `AvatarRenderer` interface (load, update, bone positions, morphs). The Gaussian-splatting renderer can replace the Mixamo one later without touching the board, motion or protocol code.
  - The same applies to `MotionEngine`, `BoardEngine` and `StreamPlayer`.
- **The board is the single source of truth for writing:** it computes each stroke's path, and every frame the hand follows the pen tip. The ink never waits for the hand.
- **Motion priority (the document's merge rule):**
  - the board action owns the writing arm;
  - gestures use the other arm and the torso;
  - the face is separate.
  - Look rule: the student while talking, the board while writing, and where the student draws during a hand-over.

## Where it lives
- Repo `EnaraAI/enara-staging-alpha`, new branch **`claude/avatar-pathb`**, new folder **`avatar-pathb/`**. It is standalone and touches nothing else. No deploy, no live site.
- **Mixamo files are not committed.** Adobe's licence allows use in products, not redistribution of the raw files. `assets/` and `public/avatars/` are git-ignored; the app runs on placeholders until you drop the files in.
- Small commits, in the order of the steps below.

## Stack (all free, licence-clean, pinned versions)
| Part | Choice | Licence |
|---|---|---|
| Build | Vite + TypeScript | MIT |
| 3D | three.js (`GLTFLoader`, `AnimationMixer`, `CanvasTexture`) | MIT |
| FBX → GLB | **FBX2glTF** (npm `fbx2gltf`, ships the binary) for characters and clips; merging clips with **glTF-Transform** (`@gltf-transform/core`). Fallback if a file fails: three's `FBXLoader` + `GLTFExporter` in Node | BSD-3 / MIT |
| Arabic text | Self-hosted **Noto Naskh Arabic** + **Noto Sans** (via `@fontsource`), drawn with canvas `fillText` (the browser does the Arabic shaping and bidi) | OFL |
| Math | KaTeX, as you asked. Its output is HTML, not SVG, so I draw it into the board through an SVG `foreignObject` with KaTeX's fonts inlined. **If that is unreliable on Android Chrome, I switch to MathJax's real SVG output** (Apache-2.0) and tell you. | MIT |

## Steps
1. **Scaffold + placeholder teacher.** Vite app, the scene (floor, wall, soft lights, small optional HDRI) and a 16:9 board. A **placeholder rigged mannequin** with Mixamo bone names (`mixamorig:RightArm`, …), so IK, pointing and the demo all work before any real file exists.
2. **Whiteboard.** A 2048×1152 canvas → `CanvasTexture`, with board coordinates 0..1.
   - `board.write(id, text, at, kind)`: the text is drawn off-screen once, then revealed stroke by stroke in reading order (right-to-left for Arabic, left-to-right for English) with a reveal mask. Every frame exposes the **pen-tip position**, so the arm can follow it.
   - Also `board.zone()` (the dashed rectangle) and `board.clear(id)`.
   - Test string: "المعادلة x²+3x=10", with mixed Arabic and Latin shaping checked by eye and by screenshot.
3. **Avatar controller.**
   - **State machine** idle → listening → thinking → talking → writing/pointing, with `crossFadeTo` between Mixamo clips.
   - **Writing:** a two-bone IK I write for shoulder→elbow→wrist, with an elbow pole down and back, applied after the animation each frame. The hand target is the pen tip mapped from board (x,y) to the world position on the board plane, so the hand touches where the ink appears.
   - **Reach:** if the target is beyond about 95% of the arm length, play `turn_*` / `walk_short` (in place, plus moving the root) first.
   - **`point(at)`:** the pointing clip, plus an aim of the hand and index finger at the board point; the head looks there, then back to the student.
   - **`look('student'|'board')`:** neck/head aim with smoothing and turn limits; eyes too if the rig has eye bones.
   - **`mood()` and lip placeholder:** use face morph targets if the model has them (most Mixamo characters don't), and skip quietly if not. The lip placeholder is a sine wave on a jaw/mouth morph while talking, else nothing.
4. **Lesson Stream, exactly as the document defines it.**
   - **Director stand-in (client-side only, for the demo):** it parses the LLM's markup inside the spoken text, `[[write id=eq1 at=0.30,0.20 math="x^2+3x=10"]]`, `[[highlight eq1 part="x^2"]]` and `[[board.handover zone=right]]`, and turns each marker into an event tied to the word just before it.
   - **Event shape (v1):** `{"v":1,"seq":42,"utt":"u7","type":"board.write","anchor":{"word":3},"id":"eq1","kind":"math","content":"x^2+3x=10","at":[0.30,0.20],"size":"m","color":"ink","est_ms":2400,"blocking":false}`.
   - **Event types, server → student:**
     - `utt.start` / `utt.words` / `utt.end`;
     - `board.write` / `draw` / `highlight` / `erase` / `clear`;
     - `avatar.point` / `goto` / `look` / `mood`;
     - `board.handover`;
     - `utt.cancel`;
     - `body.gesture` and `face.frames` are accepted and logged (no model yet).
   - **Event types, student → server (logged only):** `student.stroke` / `student.submit` / `student.interrupt`.
   - **Timing:** there is no TTS yet, so a fake word clock (about 2.5 words a second) drives `anchor.word`. Each event fires when its word is "spoken", not at a fixed time. Captions show the words.
   - **Rules from the document:**
     - `seq` order: if an event arrives late, the board jumps to its final state and the motion is skipped;
     - `blocking:true` makes the speech wait for the writing; `false` means talk while writing;
     - `v` is checked.
   - **Interrupt button:** sends `student.interrupt`; the teacher stops talking at once and switches to listening.
   - **Thinking:** the moment the student stops talking, the browser plays "thinking" straight away, without waiting for the server (the document's latency rule).
   - "Play demo" runs your exact script: greet → write "المعادلة" then "x^2+3x=10" at [0.3,0.2] → point at x² → look at the student → think → dashed hand-over zone on the right → listening.
   - A log panel shows each event as it runs.
5. **Board extras from the document.**
   - **Space manager:** `at:"auto"` picks a free spot; a full board turns to a new page.
   - **Hand-drawn shapes:** arrows, circles and highlights via rough.js (MIT).
   - **Numerals setting:** Arabic-Indic (٠١٢) or Western (012).
   - **Student writing:** inside the hand-over zone with finger, pen or mouse, sending `student.stroke` and then `student.submit` with the zone's image (logged).
   - **Board model:** a list of elements, each with `id`, `kind`, place and state (writing, done, selected, erased).
6. **Picker + camera.** "المدرّس" / "المدرّسة". Switching characters keeps the board, which is a separate object. Camera shows full body + board, with a "zoom to face" toggle.
7. **Quality tiers (the document's table).** On load: the GPU name (`WEBGL_debug_renderer_info`) plus a 2-second fps probe.
   - **A** (modern laptop, phone or tablet): full model + shadows, 30 fps target.
   - **B** (mid phone, old laptop): no shadows, a lighter model, pixel ratio ≤ 1.25, waist-up camera, 24 fps target.
   - **C** (weak devices): a static PNG of the teacher beside a fully working board and speech.
   - The tier also **drops by itself during the lesson** if fps falls, as the document asks.
   - A manual override sits in the UI. `scripts/snapshot.mjs` makes the tier-C PNG from each GLB with headless Chromium.
8. **`scripts/convert.mjs`**
   - Converts each character FBX and each animation FBX to GLB.
   - Copies every clip onto each character by bone name (Mixamo rigs share names), drops root motion except in `walk_short`, and writes `public/avatars/teacher_m.glb` and `teacher_f.glb`.
   - A failed file is logged and skipped; it never stops the run.
9. **Docs.**
   - **README.md:** Mixamo steps and export settings (FBX Binary, 30 fps, characters "with skin" in T-pose, animations "without skin", "in place" for walk, the same skeleton for all), 3 male and 3 female character suggestions to check, how to add an animation, limits.
   - **NOTES.md:** what is fake, and how to connect the ENARA Lesson Stream next.

## How I'll check it
- **Playwright:** load, run the demo on placeholders, screenshots per step (Arabic text on the board, hand at the pen tip, pointing), both characters, all three tiers. Plus a unit test for the board-to-world mapping and the IK reach.
- **Speed:** I can measure on laptop-class headless Chromium here. **I can't test a real mid-range Android phone.** The tiers are built for it, and you'll need to open it on one; I'll give you the steps.
- **Real Mixamo files:** I can only test conversion once you've added them. Until then everything runs on the placeholder.

## Things I need from you
1. **The document:** received; this plan now follows it, including the protocol, the board engine, the tiers, the motion rules and the interfaces.
2. **Which characters:** I'll suggest 3 + 3 in the README, but I can't log in to Mixamo, so you pick and download them.
3. **Math renderer:** OK to switch to MathJax SVG if KaTeX through `foreignObject` misbehaves on Android?

## Known limits (from the start)
- Mixamo characters usually have no face morphs and no fingers that can make a precise "pen grip". So mood and lips are placeholders, and the pen is a small object attached to the hand.
- IK runs on top of the animation. On very different body sizes the elbow may need a per-character tweak; there's one setting per character.
- No real speech yet. "Talking" is the animation plus the placeholder mouth.

**Open questions from the document that affect this prototype (my default in brackets):**
- **Teacher identity:** (Mixamo stock characters for now; no real person's face).
- **Kids:** (the same engine, adult teachers only in this prototype).
- **Camera:** (full body; face close-up while talking and no writing, as a toggle plus an auto mode).
- **Tier C display:** (a static PNG with a gentle idle "breathing" scale, board fully live).

**Estimate:** about 3 working days for steps 1–9, in about 12 small commits.
