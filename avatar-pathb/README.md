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
- **Play demo** (about 30 s), in this order:
  1. Greeting (talking).
  2. "المعادلة" and `x^2+3x=10` at [0.3, 0.2] appear by themselves (**appear** mode) while the
     teacher presents them.
  3. A hand-drawn chart of y = x²+3x−10 and a small x/y table.
  4. Highlight and point at the x² term, then look at the student.
  5. One step in **hand** mode: the teacher walks to the board and writes `x = 2`, and the arm
     follows the pen tip (IK).
  6. Thinking pose.
  7. Dashed hand-over zone on the right → listening.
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

## Board modes and content

**Modes.** `board.write` and `board.draw` take an optional `mode` (the only addition to the
document's event shape; the default is omitted, so a plain `board.write` keeps the exact shape):

- **`"appear"`** (the default): the board writes by itself, letter by letter in reading direction
  (RTL Arabic, LTR English and maths) with a soft pen edge. No hand, no IK, no walking. The teacher
  half-turns, extends an arm towards the element and looks at it while it reveals, then turns back
  to the student. They keep their talking gestures while speaking and idle when silent.
- **`"hand"`**: the teacher steps or turns into reach and writes it, with the hand on the ink.
  Use it for key steps (e.g. solving an equation step by step). It is honoured on **tier A only**;
  B and C fall back to appear.
- A `board.highlight` makes the teacher point at the named part, from where they stand.

Director markup examples:

```
[[write id=s1 at=0.33,0.30 math="x=2" mode=hand]]
[[draw chart id=g1 at=0.04,0.40 size=0.30,0.52 fn="x^2+3x-10" x=-6,3]]
[[draw table id=tb1 at=auto rows="x,-5,0,2;y,0,-10,0"]]
[[draw image at=auto src=samples/triangle.svg]]   (or a CORS-enabled URL)
[[draw math at=0.5,0.6 math="\frac{-b\pm\sqrt{b^2-4ac}}{2a}"]]
[[draw arrow from=0.30,0.40 to=0.55,0.55]]   circle / rect / underline / ellipse
```

Shapes, charts and tables are hand-drawn with rough.js and revealed along their stroke. Images
fade and scale in. Everything uses board coordinates 0..1 (or `at=auto`) and is logged in the
event panel. Chart `fn` accepts only digits, `x`, `+ - * / ^ ( ) .` (no code). An image that would
taint the board canvas (no CORS) is refused and logged. Bundled samples:
`public/samples/parabola.svg`, `triangle.svg`.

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

Tested here with the owner's first picks: **Ch12** (male, short-sleeved shirt) and **Ch27** (female,
blazer and trousers, high heels). Both convert and work. Whether their outfits suit Egyptian
schools is the owner's call. For example, a long-sleeved option for the male teacher may be
preferable.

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

## Replacing the characters with realistic ones

The teacher is a drop-in part. Nothing outside `config/` needs to change.

1. Put the new model in `assets/characters/teacher_m.fbx` / `teacher_f.fbx` (or `.glb`) and run
   `npm run convert && npm run snapshot`.
2. **Skeleton**: any humanoid rig works if its bones can be named. `config/bonemap.json` maps the
   canonical Mixamo names to the defaults of other tools:
   - Mixamo, with any `mixamorig<N>:` prefix;
   - Ready Player Me / Avaturn style (Mixamo names without a prefix);
   - Reallusion CC3/CC4 (`CC_Base_*`);
   - the Unreal Mannequin (`pelvis`, `spine_01`, `upperarm_r` …);
   - VRM/VRoid (`J_Bip_*`);
   - 3ds Max Biped / Microsoft Rocketbox (`Bip01 …`).

   Check the non-Mixamo names against your own export, and add aliases in the JSON if needed.
   Mixamo-skeleton models get the clips merged in the GLB. For any other skeleton, set
   `"retarget": true` in `config/characters.json`: the app then bakes the Mixamo clips from
   `anims.glb` onto the model's skeleton through world space. That needs the model's rest pose to be
   a **T-pose** (an A-pose rest shows as an arm offset).
3. **Per-character settings** live in `config/characters.json`: height, home spot, stand point
   relative to the pen tip, body turn while writing, elbow pole, pen reach (fingertip → ink),
   face-zoom framing, retarget flag.
4. **Faces**: if the model has ARKit-style blendshapes, they are found by name and used
   automatically:
   - mood: `mouthSmileLeft/Right` or `mouthSmile_L/R`, `browInnerUp`, `browDownLeft/Right`;
   - lip placeholder: `jawOpen`, or RPM's `viseme_aa`;
   - blinks: `eyeBlinkLeft/Right` or `eyeBlink_L/R`, every 2–5 s.

   Without them, mood, lips and blinks are skipped (logged), as now.

**Requirements for a realistic teacher**:
- a humanoid rig;
- ideally the 52 ARKit blendshapes (for the future `face.frames`);
- **under about 10 MB after conversion** (the document's download target);
- 1024–2048 px textures (`PATHB_MAX_TEX=2048 npm run convert` for 2048);
- **licence terms that allow commercial use in a web app** (not only in one engine), and no real
  person's likeness without written consent (document, privacy section).

**Options (all marked: to verify, terms and prices change):**

| Option | Notes (to verify) |
|---|---|
| Reallusion Character Creator 4 (+ Headshot for photo-based faces) | Realistic, CC_Base skeleton, ARKit-compatible expressions. Paid software; exporting characters for use in a real-time app has needed an extra export/content licence. Check the current terms. |
| Avaturn | Photo-to-avatar, GLB with a Mixamo-style skeleton and ARKit blendshapes. Has had a free tier; check the commercial-use terms. |
| Ready Player Me | Stylised-realistic GLB avatars with ARKit blendshapes. Check that the service and its licence are still available before relying on it. |
| Microsoft Rocketbox | 100+ rigged realistic humans (Biped skeleton), released under the MIT licence. Older look, no ARKit blendshapes in the base set. |
| Epic MetaHuman | Most realistic, but heavy (needs strong decimation to reach 10 MB) and historically licensed for Unreal Engine. Check whether the current licence allows a three.js/web renderer. |

**Gaussian-splatting path.** The document's target avatar (LHM full body + LAM head, Gaussian
splatting) plugs into the same `AvatarRenderer` interface (`src/avatar/AvatarRenderer.ts`: `root`,
`mixer`/clips, `bone(name)`, `setMorph`, `update`). As long as it exposes the canonical bone names
(or a bonemap entry), the board, IK, point, look, Lesson Stream and tiers work unchanged.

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

- **Placeholder teachers** are mannequins until you add the Mixamo files. With only `anims.glb`, the
  real clips play on them (retargeted). Without anything, their clips are procedural.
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
