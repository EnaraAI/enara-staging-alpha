# ENARA Path B: avatar teacher prototype

A standalone browser prototype of the ENARA "Path B" avatar teacher. A full-body 3D teacher
(المدرّس or المدرّسة) stands beside an interactive whiteboard. Everything renders in the browser
with three.js: no video, no server-side rendering, no backend, no paid services, no API keys.

It covers the student-device side of the technical document: the board engine, the Lesson Stream
protocol with a client-side Director stand-in, the motion engine (IK on the ink path, point,
look, gestures) and the quality tiers A/B/C. The teacher is a Mixamo mesh behind an
`AvatarRenderer` interface, so the planned Gaussian (LHM/LAM) renderer can replace it later.

## Run it

```bash
cd avatar-pathb
npm install
npm run dev          # http://localhost:5173  → "Play demo"
```

The app works **before** you add any Mixamo file: it uses procedural placeholder teachers with
Mixamo bone names, so the IK, pointing and the demo all run.

| Command | What it does |
|---|---|
| `npm run dev` | Dev server (Vite). |
| `npm run build` | Type check + production build into `dist/` (static files, any host). |
| `npm test` | Unit tests (Vitest): board↔world mapping, IK reach, Director markers, bidi, tiers, clip merge. |
| `npm run e2e` | Playwright + headless Chromium: demo, screenshots per step, both teachers, tiers A/B/C, event-log check, fps. Output in `e2e/out/`. `-- --quick` skips the fps runs. |
| `npm run convert` | Mixamo FBX → `public/avatars/teacher_m.glb`, `teacher_f.glb` and `anims.glb` (see below). |
| `npm run snapshot` | Renders the tier-C PNGs `public/avatars/teacher_m.png`, `teacher_f.png` with headless Chromium. |
| `npm run record -- m` (or `f`) | Records the demo as a smooth 30 fps video (`e2e/out/demo-m.mp4`, 1280×720, H.264) in capture mode, whatever the machine's real fps. Needs `ffmpeg`. |

URL options: `?teacher=m|f`, `?tier=A|B|C` (skip the auto probe), `?camera=full|face|auto`,
`?math=katex|mathjax`, `?autoplay=1`, `?capture=1`. Capture mode is deterministic: the real-time loop
stops, and `window.__advance(ms)` steps every system by exactly `ms` and renders one frame. The
word clock, board writing, mixer, IK, camera and the fake server's pauses all run on one clock
(`src/clock.ts`).

Node 20.19+ (or 22.12+). Playwright is used from a global install if it is not in the project
(`npm i -g playwright && npx playwright install chromium`).

## What you see

- **Teacher picker** المدرّس / المدرّسة. Switching keeps the board (it is a separate object).
- **Play demo**: greet (talking) → writes "المعادلة" then `x^2+3x=10` at [0.3, 0.2], with the arm
  following the pen tip (IK) → highlights and points at the x² term → looks at the student →
  thinking pose → dashed hand-over zone on the right → listening.
- **Student side**: draw in the zone (mouse, finger or pen) → `student.stroke`; **Submit answer**
  → `student.submit` with the zone's PNG; **Interrupt** → `student.interrupt` → `utt.cancel` →
  listening; **Student done** → "thinking" at once on the device, then the fake server replies.
- **Log panel**: every event in the document's exact JSON shape (↓ server → student, ↑ student →
  server, grey = local notes).
- **Camera**: full body + board, zoom to face, or auto (face while talking without writing).
- **Tier**: Auto (GPU name + 2 s fps probe, auto-downgrade during the lesson) or A/B/C manual.
- **Numerals**: Western 012 or Arabic-Indic ٠١٢ for board text.
- **Tests ▾**: a mixed Arabic + equation line, `at:"auto"` placement and pages, rough.js shapes,
  a late event (board jumps to the final state), clear.

## Mixamo files (you download them; they are not committed)

Mixamo (Adobe) is free and allows commercial use in products, but its licence does not allow
redistributing the raw files, so `assets/` and `public/avatars/*.glb` are git-ignored. Log in at
<https://www.mixamo.com> yourself. This repo never fetches anything from Mixamo.

### 1. Characters → `assets/characters/`

1. **Characters** tab → pick a character → **Download**.
2. Settings: **Format: FBX Binary (.fbx)**, **Pose: T-pose**, **Skin: With Skin**.
3. Save as `assets/characters/teacher_m.fbx` (male) and `assets/characters/teacher_f.fbx` (female).

Suggestions. I could not log in, so I could not check the current outfits. These are stock
Mixamo character names I'm confident exist. **Please check that each one looks like a teacher, in
modest, school-appropriate clothing for Egypt** (long sleeves, long trousers or skirt, nothing
tight or revealing), and reject any that don't.

| Male (`teacher_m.fbx`) | Female (`teacher_f.fbx`) |
|---|---|
| **Remy**: young man, smart-casual jacket | **Claire**: casual-smart |
| **Bryce**: office clothes | **Michelle**: casual |
| **Malcolm**: older man | **Kate** / **Megan** (alternatives) |

None of Mixamo's stock female characters wears a headscarf, as far as I know. If you need one, make
a model in a free tool (Blender, or a licence-clean free character generator) and upload it to
Mixamo's **auto-rigger** (Upload Character). Mixamo then gives it the same `mixamorig` skeleton,
and everything here works unchanged.

### 2. Animations → `assets/anims/`

With **the same character selected** (so the rig matches), search each animation and download it:

- **Format: FBX Binary (.fbx)**, **Skin: Without Skin**, **Frames per Second: 30**,
  **Keyframe Reduction: none**.
- For walking, tick **In Place**.

Save them with these exact file names (the file name becomes the clip name):

| File | Suggested Mixamo search |
|---|---|
| `idle.fbx` | "Idle" / "Standing Idle" |
| `idle_listening.fbx` | "Idle" variants with a head tilt, or "Listening" |
| `thinking.fbx` | "Thinking" |
| `talking_1.fbx`, `talking_2.fbx` | "Talking" (pick two different ones) |
| `pointing.fbx` | "Pointing" / "Pointing Forward" |
| `writing.fbx` | "Writing" (a board-writing clip if listed, else any standing arm-raised clip: the IK drives the right arm anyway) |
| `turn_left.fbx`, `turn_right.fbx` | "Left Turn" / "Right Turn" |
| `walk_short.fbx` | "Walking" with **In Place** ticked |

### 3. Convert

```bash
npm run convert     # → public/avatars/teacher_m.glb, teacher_f.glb
npm run snapshot    # → refresh the tier-C PNGs from the real characters
npm run dev
```

**Animations before characters.** `convert.mjs` also writes `public/avatars/anims.glb`: every clip
on one bare Mixamo skeleton. It does this even when no character exists yet. While
`teacher_<id>.glb` is missing, the app bakes these real clips onto the placeholder skeleton
(`src/avatar/retarget.ts`: same bone names, rotations transferred relative to each rig's T-pose)
and keeps the procedural clip only for names the library lacks. `?clips=placeholder` turns this
off.

`scripts/convert.mjs` converts each FBX with **FBX2glTF** (the npm `fbx2gltf` package ships the
binary), then copies every clip onto each character **by bone name** with **glTF-Transform**. It
normalises `mixamorig:`/`mixamorig11:` prefixes and drops the character's own takes. It removes
root motion (Hips x/z) from every clip, and from `walk_short` too when that clip was not downloaded
"In Place" (hips travel > 5 cm; logged), because the app moves the teacher itself. If FBX2glTF fails on a file, it tries three.js
`FBXLoader` + `GLTFExporter` in Node (no textures). **A failed file is logged and skipped**; the
run continues. The app detects the GLB by its `glTF` header; if the file is missing or broken, the
app uses the placeholder.

### Adding an animation

1. Download it from Mixamo as above (same character, Without Skin, 30 fps, FBX Binary).
2. Save it as `assets/anims/<clip_name>.fbx` and run `npm run convert`. The clip is now in both GLBs
   under `<clip_name>`.
3. To use it, map a state to it in `src/motion/MotionEngine.ts` → `pickClip()` (each state has a
   fallback chain), or play it from a `body.gesture` event.

Missing clips never break anything: every state falls back (writing → idle, thinking →
idle_listening → idle, …).

## Code map

```
src/
  main.ts                 wiring: UI, render loop, tiers, student input, test API (window.__pathb)
  scene/Stage.ts          classroom, lights, board plane (CanvasTexture), camera framing
  scene/boardMapping.ts   board (u,v ∈ 0..1, top-left origin) ↔ world
  avatar/AvatarRenderer.ts   the renderer interface (Mixamo now, Gaussian later)
  avatar/MixamoAvatar.ts     GLB loader + normalisation, placeholder fallback
  avatar/placeholder.ts      procedural rigged teachers + clips + face morphs
  motion/MotionEngine.ts  state machine, crossfades, IK writing, point, look, mood, lips, walk/turn
  motion/ik.ts            analytic two-bone IK with elbow pole (world space)
  board/BoardEngine.ts    elements, letter-by-letter reveal, pen tip, rough.js, zone, space manager
  board/bidi.ts           RTL/LTR runs and letter positions; numerals setting
  board/math.ts           KaTeX (foreignObject) with MathJax SVG fallback
  stream/types.ts         Lesson Stream v1 event shape and validation
  stream/Director.ts      [[marker]] parser → events anchored to words
  stream/StreamPlayer.ts  word clock, seq/late handling, blocking, dispatch to board + motion
  stream/FakeServer.ts    demo script + fake server replies
  tiers/tiers.ts          A/B/C settings, GPU class, fps probe, auto-downgrade
scripts/convert.mjs, scripts/lib/merge.mjs, scripts/snapshot.mjs
tests/*.test.ts|mjs       unit tests        e2e/run.mjs   Playwright end-to-end
```

To embed it later in the ENARA Next.js app, mount `Stage` + `BoardEngine` + `MixamoMotion` +
`StreamPlayer` in a client component (no framework code inside), and feed `player.receive()` from
the real transport instead of `FakeServer`.

## Known limits

- **Placeholder teachers** are mannequins until you add the Mixamo files. Their clips are procedural.
- **No real speech**: a fake word clock (2.5 words/s) drives the anchors. The optional *Voice*
  checkbox uses the browser's own speech synthesis (free, voice depends on the device) and is
  **not** synced to the word clock.
- **Lip sync and mood are placeholders**: a sine wave on a jaw/mouth morph and simple morph mixes.
  They only work if the model has morph targets. Most Mixamo characters have none, so they are
  skipped (logged), and the placeholder has a few morphs to show the code path.
- **Pen grip**: Mixamo hands cannot do a real grip. A marker is drawn along the index finger, and
  the fingertip/marker tip sits on the ink.
- **Stepping while writing** is a glide of the root (no foot-planting). Long lines make the teacher
  slide along the board.
- **Body occlusion**: when writing Arabic (right-to-left) with the right hand, the teacher's body is
  on the side of the fresh ink, like a real right-handed teacher. Pointing steps back to clear it.
- **Maths numerals**: the numerals setting applies to board text; KaTeX/MathJax maths stays in
  Western digits and Latin variables.
- **Tier B "lighter model"**: Mixamo has no LOD, so B means no shadows, pixel ratio ≤ 1.25 and a
  waist-up camera, with the same mesh.
- Measured only in headless Chromium (CPU WebGL). **Not tested on a real Android phone.**
