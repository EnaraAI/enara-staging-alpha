# NOTES: what is real, what is fake, what's next

Prototype of the student-device side of "ENARA — المدرّس الأفاتار والسبورة: وثيقة تقنية
(الطريق ب)". It covers Phase 1 (board, Lesson Stream, Director stand-in) and most of Phase 2
(teacher writes: IK on the ink path, tiers A/B/C, look and gesture rules), all in the browser.

## Real (works as the document describes)

- **Board modes**: `appear` (default): the board reveals text and maths by itself, and the teacher
  presents it (half-turn, arm towards it, eyes on the reveal), with no IK writing and no walking.
  `hand`: the teacher writes, tier A only. Rich `board.draw` content: rough.js chart (y = fn(x)),
  table, shapes, images (fade/scale-in), maths blocks.
- **Board engine**: the single source of truth for writing. Elements carry `id`, `kind`, place and
  state (writing / done / selected / erased). Text and maths are revealed letter by letter in
  reading order: Arabic right-to-left, and an equation inside it left-to-right. The pen tip is
  exposed every frame, and the hand follows it. Also: rough.js shapes and highlights, `at:"auto"`
  space manager with new pages, Arabic-Indic/Western numerals, and a hand-over zone with student
  strokes (pointer events) → `student.stroke` / `student.submit` (zone PNG).
- **Lesson Stream v1**: the exact event shape and every event type in the document's table. Events
  fire on their anchor word. Duplicate `seq` is dropped. A late event (its word already spoken)
  jumps the board to its final state and skips the motion. `blocking` makes the speech wait. `v`
  is checked. `utt.cancel` stops the speech at once. "Thinking" plays on the device the moment the
  student's turn ends, without waiting for the server.
- **Director stand-in**: parses `[[write …]]`, `[[highlight …]]`, `[[board.handover …]]` (plus
  draw, erase, clear, point, goto, look, mood, gesture) out of the LLM text. Each marker becomes an
  event anchored to the word before it.
- **Motion**: state machine with crossfades. Two-bone analytic IK with an elbow pole, applied after
  the mixer (after restoring the animated pose: three's mixer skips unchanged tracks, so layers
  would otherwise accumulate). The ink starts only once the marker touches the board, and the tip
  then stays on the ink (hand mode): measured ≤ 2.2 cm, ≤ 4 px on screen in the e2e run with the
  real male character. Reach check: the teacher turns, walks (walk_short, in place, root moved) and
  turns again before writing out of reach. It glides along long lines. Point aims the hand and
  index finger (and steps back from the wall). Look is smoothed and clamped on neck + head. Merge
  rule: the board action owns the right arm, and the talking clip drives the torso + left arm.
- **Tiers A/B/C**: GPU renderer string + a 2-second fps probe (after shader warm-up), manual
  override, and auto-downgrade when fps stays under 80 % of the tier target for 3 s. C = static
  PNG of the teacher (from `scripts/snapshot.mjs`) beside the fully live board, captions and events.
- **Conversion pipeline**: `scripts/convert.mjs` (FBX2glTF → glTF-Transform clip merge by bone
  name, FBXLoader fallback, failures logged and skipped).

## Fake or placeholder

| What | Status |
|---|---|
| Teacher model | **Real Mixamo characters** once converted: Ch12 (male) and Ch27 (female), the owner's files, kept local and git-ignored. Without the GLBs, **procedural placeholder mannequins** with Mixamo bone names are used. |
| Animations | **Real Mixamo clips** for all 10 states (the owner's files in `assets/anims/` → `anims.glb`), retargeted onto the placeholder skeleton at load. The procedural clips remain only as a fallback (`?clips=placeholder`). `writing` is Mixamo "Pick Fruit" (an arm reach); the IK drives the writing arm anyway. |
| Tier-C PNGs | The **committed** PNGs are renders of the placeholders. After `npm run convert`, run `npm run snapshot` to render the real characters (done locally here, not committed). |
| Speech / TTS | **None.** A fake word clock (2.5 words/s) "speaks" the captions. The optional *Voice* box uses browser speech synthesis, not synced. |
| Lip sync | **Fake**: a sine wave on a jaw/mouth-open morph while talking. Skipped if the model has no such morph (most Mixamo models). |
| Mood | **Fake**: fixed morph mixes (smile / brows) if morphs exist; otherwise skipped and logged. |
| Gestures | **Canned clips** (talking_1/2 alternate). `body.gesture` and `face.frames` are accepted and logged; only `body.gesture name=thinking` maps to a clip, as a stand-in. |
| Server, Director, LLM | **FakeServer** in the browser with a fixed script (formal Arabic). Replies after a fixed 1.2 s "think time". |
| Transport | None: events are handed to `StreamPlayer.receive()` directly (no WebRTC / WebSocket). |
| Student understanding | `student.submit` is only logged. Nothing reads the image. |
| Pen grip | A marker mesh along the index finger; no finger IK. |
| Stepping while writing | Root glide, no foot planting. |
| Tier B "lighter model" | Same mesh (Mixamo has no LOD); B = no shadows, pixel ratio ≤ 1.25, waist-up camera. |
| HDRI | three's procedural `RoomEnvironment` (tier A only), no file. |

## Maths: KaTeX or MathJax?

**KaTeX is used.** KaTeX's HTML is put in an SVG `foreignObject` with its CSS and woff2 fonts
inlined as data URLs, then drawn into the board canvas. A start-up self-test renders `x^2+3x=10`
and checks three things: the canvas is **not tainted** (it must upload to WebGL and export for
`student.submit`), the ink coverage is plausible, and the size is plausible. It passed in headless
Chromium (desktop) and under Playwright's **Pixel 7 (Android Chrome) emulation**. Screenshots were
checked by eye: KaTeX_Math italic x, superscript, fractions and roots.

**MathJax SVG** (owner-approved fallback, `mathjax-full` 3.2.2) is built in and lazy-loaded. It is
used automatically if the self-test fails on a device (e.g. an older WebView that taints
foreignObject canvases), or forced with `?math=mathjax`. It was also checked by screenshot.
Emulation is not a real phone: **check on a real Android device**. If KaTeX looks wrong there,
MathJax takes over automatically when the self-test fails, or you can force it.

## Measured speed (headless Chromium, NOT a phone)

Headless Chromium here renders WebGL on the CPU (SwiftShader), so these numbers are far below what
a real GPU does. They show relative cost only. 1280×720 viewport, during the demo, placeholder
teacher:

| Tier | Placeholder mannequin | Real Mixamo characters (5.9 MB GLB, ~36k vertices) |
|---|---|---|
| A (shadows, env light, pixel ratio ≤ 2) | ≈ 9.8 fps | ≈ 3.6–6 fps |
| B (no shadows, pixel ratio ≤ 1.25, waist-up) | ≈ 18–21 fps | ≈ 6–11 fps |
| C (static PNG, no 3D) | 60 fps (the loop only drives the board) | 60 fps |

These numbers vary ±30 % between runs on this shared machine.

Auto-detection in this environment: SwiftShader is reported as a software renderer and the 2 s
probe measured about 8 fps, so **Auto picks C here**. That is the right call for a device this slow,
and the tier-C view says so on screen. Targets on real devices: A 30 fps, B 24 fps, C never stops.
Auto-downgrade waits 6 s after the demo starts and after each step, and never overrides a manual
tier.

### Smooth video despite the slow renderer

`?capture=1` stops the real-time loop. `window.__advance(ms)` steps one shared clock
(`src/clock.ts`: word clock, board writing, mixer, IK, camera, the fake server's pauses) by exactly
`ms` and renders one frame. `scripts/record-demo.mjs` steps at 1000/30 ms, screenshots each frame at
1280×720 (board, teacher, captions, event log) and encodes H.264 with ffmpeg. **The demo lasts about
30.7 s of lesson time** (video 32.2 s) (7 short sentences at 2.5 words/s, plus the board reveals, one hand-mode
walk + write and the 1.8 s thinking pause).

## Not tested here

- **A real mid-range Android phone** (the 24+ fps target) and a real laptop GPU (30+ fps). How to
  test: `npm run dev -- --host`, open `http://<your-PC-IP>:5173` on the phone (same Wi-Fi), and
  read fps and tier in the top-left HUD. Try `?tier=A`, `?tier=B` and Auto.
- **Real Mixamo files** were tested here: 10 animations and 2 characters (Ch12, Ch27), all converted
  with FBX2glTF (12/12 ok). FBX2glTF already outputs metres (height ≈ 1.76 m), Y-up, facing +Z.
  The app normalises to 1.78 / 1.66 m. Fixes needed: the nonPBR materials came out metallic = 1
  (black), the body was BLEND and the hair had alpha 0. The textures were 4096 px PNGs. After
  convert.mjs: non-metallic, opaque body, alpha-tested hair, ≤ 1024 px JPEG/PNG, **5.9 MB per GLB**
  with all 10 clips (document target: < 10 MB). `walk_short` was not "In Place" (hips travel 7 cm)
  and was stripped. IK, point and look run on the real arm chain (e2e numbers above).
  Per-character tuning (`STAND_OFFSET`, `WRITE_YAW`, the elbow pole in `MotionEngine.applyArm`)
  was not needed for these two, but may be for others.
- Safari/iOS, low-memory devices, and real touch-pen input (pointer events are used, so they should
  work).

## Next step: connect to the ENARA Lesson Stream

1. **Transport**: replace `FakeServer` with a client that opens the session's data channel
   (Cloudflare Realtime SFU / WebRTC data channel, or a WebSocket on a Durable Object) and calls
   `player.receive(JSON.parse(msg))` for every message. Nothing else changes: the event shape is
   already v1.
2. **Speech clock**: replace the fake word clock in `StreamPlayer.update()` with the TTS
   timestamps from `utt.words` (`t_ms` per word, relative to the audio track's start), using the
   WebRTC audio playback time. Anchors then fire on the real spoken word.
3. **Director on the server**: move `Director.direct()` (markers → events) next to the LLM stream,
   so it parses markers as tokens arrive. Use the board snapshot (`board.snapshot()`, sent up with
   each student turn) to pick `at:"auto"` places and to validate ids before sending.
4. **Student events up**: send `student.stroke` / `student.submit` / `student.interrupt` (already
   built with the envelope in `main.ts → sendStudent`) on the same channel. Interrupt on VAD
   (student starts talking), not only the button.
5. **Face and gestures**: feed `face.frames` (ARKit-style blendshapes from Audio2Expression or Azure
   visemes) into `MixamoMotion.applyFace`, replacing the sine-wave lip placeholder. Feed
   `body.gesture` batches into a gesture layer that only drives the torso and the free arm (merge
   rule). Both need a model with morph targets (not stock Mixamo).
6. **Renderer swap (Phase 0 gate)**: implement `AvatarRenderer` with the LHM/LAM Gaussian renderer.
   Bones must expose the same names (or a name map), so IK, point and look work unchanged.
7. Embed in the ENARA Next.js app as a client-only component, and persist the board model with the
   session (the document's "student memory").
