# Teacher factory: a new live teacher from one photo

The factory turns one photo into a live teacher like today's. He gets a trained mouth, the same calm motion while listening and speaking, blinks, and no hair tear. Nothing goes live until the owner approves a before/after video.

- **Code:** `avatar-hybrid/factory/`
- **Workflow:** `.github/workflows/avatar-factory.yml`
- **Plans:** AVATAR_FACTORY_PLAN and AVATAR_SHARED_MODEL_PLAN

## Add a teacher

1. Put the photo in the repo, for example `avatar-hybrid/inputs/teachers/<id>.jpg`. The photo must be:
   - front-facing, sharp, against a plain wall;
   - head and shoulders, with some wall above the hair and room at the sides.

   It must show a generated face, or a real person whose consent is on file.
2. Copy `avatar-hybrid/teachers/example.json` to `avatar-hybrid/teachers/<id>.json` and set:
   - `id`: 2–24 characters from `a-z 0-9 _`.
   - `character_id`: `c_` plus the first 12 hex characters of `sha1("teacher:<id>")`. The dry run prints it if it is wrong.
   - `photo`, `consent` (`"generated face ..."` or `"consent on file ..."`), and `voice.gender` (`m` or `f`).
   - `mode`: `finetune` or `shared`.
   - `caps_usd`: one cap per stage, plus `total`.
3. Set `"stage": "dry"` and push to `claude/lms-avatar-factory`. What happens:
   - The photo check and calibration run on the GitHub runner's CPU.
   - Every other stage is only planned, with its cost.
   - Modal is never touched. The job has no Modal secret and no Modal package.
4. Read the plan in the run summary, then look at `overlay.jpg`, `canvas.png` and `mask.jpg` in the `factory-plan` artifact.
5. Set `"stage": "all"` and push. The stages run in order on the new Modal workspace (`MODAL2`). The commit status `factory-<id>` shows the files made so far, every 5 minutes.
6. Watch `avatar_<id>_before_after.mp4` and the 4× hair crops in the `factory-run` artifact.
7. **Publish is manual.** Open a small PR that:
   - adds `publish_live_json_snippet.json` to `avatar-hybrid/live.json` under `musetalk.characters`;
   - copies `teacher_calib_snippet.json` into the teacher's json.

   The owner approves the PR. The merge deploys the live app as usual, and lessons that send this `character_id` get the new teacher. Lessons without one keep today's teacher.

To rerun a single stage, set `stage` to that stage's name. With `stage: all`, a rerun resumes after the last finished stage: each stage writes a done marker under `/work/factory/<id>/done/`.

## The stages

| | Stage | Where | What |
|---|---|---|---|
| a | photo | runner CPU | MediaPipe checks for one face, frontal pose, size, sharpness, plain wall, hair inside the photo, eyes open and mouth closed. It writes the 544×704 start crop and the 1100×550 live canvas, with the face placed exactly where today's teacher's face is. |
| b | calib | runner CPU | Measures this teacher's head warp mask, roll pivot, neck column, head window and blink eye region from landmarks and the segmentation. On today's canvas it reproduces his hand-set values within 2 px. |
| c | footage | H100 | About 3 minutes of LongCat talking footage on the 480p head crop (`genfoot.py`), in our own voice service with the teacher's gender, then the facenet identity, flicker and mouth QC. |
| e | listen | H100 + CPU | One 5 s Wan2.2 blink clip, then the calmlive still set with the blink (`mt_hd.py still`), then its MuseTalk materials. Runs before d, because d's checkpoint evals render through this set. |
| d | train | H100 | `mt_ft.py`: removes the 2-frame A/V offset, then trains for 1 h. The best checkpoint is picked on the held-out clips. Skipped in mode `shared`. |
| f | eval | L4 + runner | Renders the fixed Egyptian+English demo offline through the live child code, before (released UNet) and after (the teacher's UNet). Measures SyncNet, mouth sharpness, hair tear with 4× crops, blinks and head offset while speaking, then passes or fails against the bars in `teachers/_factory.json`. |
| g | card | L40S | The card check on the test app `avatar-live-load4f`, with this teacher as the card's teacher: 13 lessons and real LiveKit viewers. |
| h | video | runner | Before/after side by side, hair crops, and the publish snippets. |
| i | publish | manual | A separate PR; the owner approves. |

Every Modal stage checks three things first: the budget guard, its own timeout, and fail-fast on a crash-looping container.

The budget guard reads the Modal bill for this teacher's apps (`avatar-fac-<id>-*`) or the json's `spent_usd`, whichever is higher. It adds the stage's estimate, and stops if the result would pass the stage cap or the total cap.

## Cost per teacher (Modal list prices, from the dry run)

| Mode | What runs | About |
|---|---|---|
| `finetune` | a–h: footage $6.3, train $4.9, listen $0.4, eval $0.3, card $0.5 | **$12** (cap $15), about 2.5 h |
| `shared` | a, b, e–h, with no footage and no training | **$1.1**, about 30 min |

The footage cost comes from the 7 Dec pilot rate ($0.033 per video second at 480p). Training is 1 hour on an H100, plus checkpoint evals on an L4.

The shared model is trained once, by `avatar-shared-train.yml` and `teachers/_shared.json`: 4 teachers, judged on a 5th face it never saw. That run is about $11, plus the footage of the new faces. Mode `shared` stays blocked until the owner approves the result and `shared_unet` is set in `teachers/_factory.json`.

## Live notes

- **TensorRT engine.** Each teacher's UNet needs its own TensorRT engine, about 3.5 minutes to build on the first boot. The card check (stage g) builds it on the shared engine cache, so it is ready before publish. The engine is cached under the UNet's file name, which includes the teacher id and checkpoint step: `unet-<id>-s<step>.pth`.
- **One teacher per card.** A card serves one teacher at a time. A lesson for another teacher goes to another card, or restarts the card's model when it is idle, which takes about 40 seconds. With several published teachers, watch the cold starts before raising traffic.

## Safety

- Only generated faces, or real people with consent on file. The config refuses anything else.
- Every stage has a cap and stops by itself.
- The live app `avatar-live-body` is never deployed by the factory. The card check uses the test app.
- Publishing is a PR the owner approves.
- Secrets are never printed. Dry runs never load them.
