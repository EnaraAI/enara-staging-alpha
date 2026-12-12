# Session memory: branch `claude/gifted-mendel-ctbgfc` (3 Dec 2026)

*Written for the next Claude session. Read `docs/OWNER_MEMORY.md` and `docs/avatar/HANDOFF_FOR_CLAUDE.md`
(branch `claude/lms-claude-md`) first; this file adds what this session did and learned. Newer owner messages win.
No secrets here.*

## Owner rule on spending (3 Dec, 6:30 PM): "please watch out for these things, they cost me real money"
- **Every new model / image: first a smoke test on ONE GPU with the smallest input** (one segment / a few seconds), and only after it passes, the full multi-GPU run.
- Check library versions against the model's own requirements before a GPU run (the FA3 community wheel and Python 3.10 failures came from skipping this).
- Prefer reusing weights already on volumes; no parallel GPUs for an untested pipeline.

## Standing owner direction (3 Dec, ~5:20 PM Cairo)
- **Top priority: the final result must look as natural / realistic as possible.**
  - Lip motion with FlashHead is "almost natural, acceptable".
  - **Everything else is not**: the head moves left and right in a strange, suspicious way. That breaks realism.
- **Cost reduction is now LAST.** Don't work on it until realism is solved.
- **Every change to the repo must be recorded here**, so it can be recalled the next day.

## Repo changes by this session (all on branch `claude/gifted-mendel-ctbgfc`, branched from `claude/avatar-hybrid` at b902ccc)
| Commit | What |
|---|---|
| `avatar-hybrid: FlashHead Lite cost bench ...` | `avatar-hybrid/hyb/fhcost.py` (new): N students on one GPU as separate processes, synchronised starts, chunk ms p50/p95, fps, live = every student ≥ 25 fps. `avatar-hybrid/modal_hybrid.py`: FlashHead image split into base / + sageattention 1.0.6 / + vllm 0.10.1.1 (FP8); functions `fhc_l4_bf16`, `fhc_l4_sage`, `fhc_l4_fp8`, `fhc_t4_bf16` (4 CPU / 24 GiB); stages `fhcost` and `fhcost8`; `bake_run(..., fh_only=True)` scores only FlashHead outputs. `avatar-hybrid/run.json`: jobs `fhcost`, `fhcost8`, `billing` + a `fhcost` config block. |
| this file | session memory |
| `avatar-hybrid: B test, Live Avatar ...` | `modal_hybrid.py`: Live Avatar image (`Alibaba-Quark/LiveAvatar` @ c3c47d0, Python 3.11 (Modal ≥ 1.7 refuses 3.10; first run 47138989865 failed on that before any GPU), torch 2.8 cu128, FA3 wheel), `la_fetch` (LoRA `Quark-Vision/Live-Avatar` → `/work/liveavatar`), `la_run` (offline 1× H100, single-GPU script settings, compile off, base weights from `avatar-head-work:/wan/Wan2.2-S2V-14B`, retries with `--fp8` on OOM), `whole_score` (sync, identity, head-turn range/jitter, strips); stage `whole`. `run.json`: jobs `whole`, `billing` (MEDIUM + WIDE start frames, 20 s of the demo fusha audio). Avatar-Forever not wired: no `HF_TOKEN` in the repo (gated Gemma). |
| `avatar-hybrid: Live Avatar save fix ...` | `la_run` returns the video inside `files` (Meter.done turns other bytes into text, which crashed run 47139573796 after `la_medium` was generated, $0.53) and reuses `/work/whole/la_{tag}.mp4` if it already exists. |
| `avatar-hybrid: LongCat-Video-Avatar 1.6 test ...` | `modal_hybrid.py`: image `_lc` (`meituan-longcat/LongCat-Video` @ 58eb336, Python 3.11, torch 2.8 cu128, FA3 wheel, the avatar requirements without torch / flash-attn / streamlit), group `lc`; `lc_fetch` (Avatar-1.6 weights without INT8 + LongCat-Video tokenizer / umT5 / VAE / scheduler → `/work/longcat`, FA3 switched on in the configs); `lc_run(tag, image, t0, secs, resolution, extra)` (1× H100, README 1.6 settings: ai2v, 8-step distill, `loraB`, mix_steps 4 / alpha 1.0; 93 frames + 80 per continuation at 25 fps; output copied to `/work/whole/lc_{tag}.mp4`, reused if present); stage `longcat` (then `whole_score`). `run.json`: jobs `longcat`, `billing`; runs medium 480p, wide 480p, medium 720p. |
| `avatar-hybrid: Modal volume report + scoped cleanup ...` | `modal_hybrid.py`: `vol_usage` (read-only sizes of the 5 avatar volumes, per directory down to depth 3, with the newest file time) + stage `vols` (also prints `modal volume list`); `work_clean(paths)` + stage `clean` (deletes `run.json` `clean.paths`, **only on `avatar-hybrid-work`**; the other volumes are mounted read-only). Owner, 3 Dec ~6:10 PM: "if there are files on Modal we don't need, delete them". |
| `avatar-hybrid: calm-head test ...` | `avatar-hybrid/hyb/lp_damp.py` (new): patches the installed LivePortrait (idempotent) so that in video-to-video mode, with env `LP_DAMP` / `LP_SMOOTH_S`, the source head rotation is replaced by `mean + LP_DAMP * (gaussian_smooth(angle, LP_SMOOTH_S s) - mean)` per pitch / yaw / roll (translation, scale and body stay the clip's). `realism_run(names, starts, lp_variants, skip_m1)`: any number of LivePortrait lip-only variants with their own env. `run.json` realism: `skip_m1: true`, variants `m3a_calm` (0.5, 0.25 s) and `m3b_calmer` (0.3, 0.5 s); jobs `realism`, `billing`. |
| `avatar-hybrid: realism test ...` | `avatar-hybrid/hyb/realism.py` (new): head pose per frame (solvePnP on stable landmarks vs MediaPipe's canonical face), `pose_report` (deviation from the clip's own head, jitter), `mouth_paste` (m1: lower face only from FlashHead, piecewise-affine warp onto the clip's own face). `modal_hybrid.py`: LivePortrait image (`KlingTeam/LivePortrait` @ 9b294b3, weights to `/work/liveportrait`), `realism_run` (base / current_a / m1 / m2 = LivePortrait lip-only, `--no_flag_relative_motion`), stage `realism`. `run.json`: jobs `realism`, `billing`. |

- **How it runs:** the workflow `avatar-hybrid.yml` only auto-runs on pushes to `claude/avatar-hybrid`. This branch is run by a manual dispatch:
  `gh api -X POST repos/EnaraAI/enara-staging-alpha/actions/workflows/avatar-hybrid.yml/dispatches -f ref=claude/gifted-mendel-ctbgfc`
- **Not merged into `claude/avatar-hybrid`**: the other session owns that branch.

## Results this session (measured unless marked)
### Head bake-off (other session's run 47119984918, read by me)
- Arabic sync `conf_at0_seg`, real anchors about 0.25:
  - FlashHead Lite 0.28–0.32, Pro 0.26–0.34;
  - Ditto (a) about 0.17, Ditto (b) 0.07–0.13;
  - MuseTalk 0.14–0.23.
- Identity: Ditto (a) best (0.89–0.92), FlashHead about 0.84–0.89, MuseTalk 0.45 on the moving clip.

### Live speed (run 47126113168)
- FlashHead Lite: L4 35.4 fps, A10G 43.5 fps (one student).
- Ditto online: < 25 fps on L4, A10G and L40S, so not live.

### Cost bench (my run 47130440208, $1.25 by list prices)
- L4, one student: 32.9 fps (bf16), 32.8 (Sage), 32.3 (FP8). Two students: about 15.8 each; three: about 10.5. **The GPU is saturated by one student.**
- Sage and FP8 give **no speed-up** and cost about 0.02–0.03 of sync.
- T4: 2.4 fps, unusable.
- Host RAM about 14–15 GB per student process, so the container cannot go to 8 GB.
- **Cost per student-hour on Modal (estimate, 50 EGP/USD, +15%):** about 46 EGP (GPU only) to 59–68 EGP (with the container). The owner's target of ≤ half (23–40 EGP) was **not reached**.
- Untested levers, now deferred by the owner:
  - profile the 740 ms chunk (wav2vec re-encodes the last 8 s of audio every chunk; VAE);
  - run the face model only while the teacher talks;
  - a cheaper GPU host.

### Why the head looks wrong (my reading of the strips and of the code, 3 Dec)
1. **Two motions fight.** In the bake-off's FlashHead mode (a), FlashHead makes a whole new head from ONE still crop and invents its own head motion (tilts and turns). That head is then pasted by landmarks onto the Wan body clip, which has its own head motion. The result swims and sways against the neck and body.
2. **Paste artefacts:** grey halo around the hair, and head size changing between frames.
3. **The Wan Lightning clips themselves overact:** big brows, wide mouth, head rolls of about 15–20° (see the handoff).
4. A quick box-tracker check (OpenCV Haar) did NOT capture this: it measures position only, not rotation. A proper head-pose metric (yaw/pitch/roll per frame vs the source) is needed for the realism scorecard.

### Realism test A (run 47138509095, measured, 10 s clips)
`extra_sway` = std of (output head pose − the clip's own head pose), in degrees; lower = the head follows the body.
| clip | method | sync | identity | extra_sway | dev_p95 yaw/pitch/roll |
|---|---|---|---|---|---|
| m_still | current_a (FlashHead own head pasted) | 0.321 | 0.885 | **13.3°** | 24.2 / 9.1 / 2.7 |
| m_still | m1 mouth paste | 0.209 | 0.735 | 3.0° | 6.3 / 2.4 / 1.2 |
| m_still | m2 LivePortrait lip-only | 0.295 | 0.796 | 3.6° | 8.7 / 4.1 / 1.4 |
| m_move | current_a | 0.301 | 0.870 | **16.6°** | 26.1 / 11.3 / 4.4 |
| m_move | m1 | 0.190 | 0.507 | 3.5° | 6.8 / 4.5 / 1.5 |
| m_move | m2 | 0.264 | 0.514 | 4.3° | 7.0 / 3.7 / 2.3 |
- Base clips' own identity vs the reference photo: m_still 0.794, m_move 0.540 (Wan drifts the face; m1/m2 keep the clip's face, so they inherit it).
- **Reading:** the strange left-right head motion is FlashHead's own head (13–17° extra sway). m2 (LivePortrait lip-only) removes about 75% of it and keeps sync about 0.26–0.30 (real anchors about 0.25). m1 loses too much sync.
- **Seen in the pose plots (important):** the Wan clips' OWN head already swings left-right about ±20–30° roughly once a second, even the "still" clip. A natural talking head turns far less and slower. So m2 removes FlashHead's extra sway, but it inherits the clip's own swinging. **Next lever: calm the clip's head** (smaller, slower head turns), e.g. LivePortrait driving with a damped / smoothed head pose, or calmer clips (prompt / motion strength).
- m1 shows mouth smears in the strips; m2 looks clean.
- Images and videos were sent to the owner on 3 Dec (~5:55 PM Cairo).
- Owner (3 Dec, ~5:50 PM): "I agree to anything; don't ask my approval for what you need to do."

### B: Live Avatar offline (run 47142849901 + 47139573796, measured)
- 20 s of fusha audio, 720*400 requested, the output is 448x640 portrait at 25 fps. One H100, no FP8 needed: about 345 s of generation per 20 s of video (about 17x slower than real time) and **about $0.53 per 20 s**. This is not live on one GPU; the authors' real-time claim is on 5 GPUs.
- MEDIUM start frame: sync `conf_at0_seg` 0.03, but `conf_seg` 0.21 at offset 3 frames, i.e. the lips run about 120 ms off the audio (fixable by a shift), identity 0.755, head yaw range 30.5 deg over 20 s, jitter 1.39 (calmer than the Wan clips: 1.58 / 2.59). Body: calm, natural hands at the end.
- WIDE (full body) start frame: the face is too small for the sync scorer (no_face), identity 0.52.
- Files were sent to the owner on 3 Dec (~6 PM Cairo).
- **Owner verdict (3 Dec, 6 PM): "also bad"** (Live Avatar rejected). He also said **stop the calm-head test**: run 47144162237 (m3a / m3b) was cancelled at 6:00 PM before results; its Modal app was stopped. The code (`hyb/lp_damp.py`, `lp_variants`) stays in the branch, unused.
- Bug fixed on the way: Meter.done stringifies bytes, so videos must travel in `files`.

### Owner, 3 Dec ~6:05 PM: Live Avatar is "bad": head motion, the face does not look like him, extra hands, not realistic enough. Asked me to find a very strong video model.
- Research (web, Dec 2026): best closed = **OmniHuman 2.0** (ByteDance, Oct 2026, API via fal / BytePlus, about $0.07–0.105 per second, needs a `FAL_KEY` the owner adds to GitHub secrets himself); best open = **LongCat-Video-Avatar 1.6** (Meituan, 13 Nov 2026, MIT, 13.6B, 2nd behind OmniHuman 2.0 in Meituan's 33k-vote arena). Kyutai AURA (Nov 2026) is live but head-only.
- Owner: "start LongCat; **we have data for training**" (fine-tuning on our own data is possible later; which data was not said yet).

### Modal storage, 3 Dec ~6:15 PM (report run 47147089693)
- Avatar volumes before cleanup: avatar-hybrid-work 467 GB, avatar-assembly-work 116 GB (Qwen-Image cache), avatar-wan-cache 68 GB (Wan TI2V-5B), avatar-head-work 55 GB (Wan2.2-S2V-14B 49 GB), avatar-sync-work 11 GB (LRW prep). Not mounted / not measured: avatar-body-work, avatar-data-cache, avatar-head-cache, avatar-lhm-cache, avatar-motion-work. Non-avatar volumes (enara-*, mishkat-*) are never touched.
- **Deleted on avatar-hybrid-work** (all re-downloadable): the raw Wan2.2-I2V-A14B HF cache (252 GB; the clips use the prepped copy `/work/a14b_light_bf16`, 69 GB; re-prep would download it again), Qwen-Image-Edit-2511 cache (115 GB; only used to make the start frames, which exist), MuseTalk (4 GB) and Ditto (2.3 GB) (lost the bake-off), Live Avatar LoRA (1.4 GB, rejected), FlashHead Model_Pro (6 GB; Lite was chosen), `whole/la_*.mp4`.
- Kept: a14b_light_bf16, FlashHead Lite, LivePortrait, AuraFace, BiRefNet, Lightning LoRAs, all small outputs, `/work/longcat` (in use).
- Other avatar volumes belong to other sessions' pipelines and are mounted read-only here; not deleted. Candidates if the owner wants: assembly-work Qwen-Image (116 GB), wan-cache TI2V-5B (68 GB), head-work Wan2.2-S2V-14B (49 GB, only Live Avatar used it here).

### LongCat run 1 (47146920915, 3 Dec 6:27 PM): failed at segment 1, about $0.66 spent (fetch $0.12 + 3x H100 ~$0.53)
- The community FA3 wheel registers a torch op whose signature does not match LongCat's `flash_attn_interface` call ("expected at most 3 arguments but received 32", "schema_ INTERNAL ASSERT"). Fix: official FA2 2.8.3 wheel for torch 2.8 / cp311 and `enable_flashattn2: true` in the configs. Weights (about 45 GB) are already on `/work/longcat`.
- onnxruntime has no cuDNN 9 for the vocal separator, so that step runs on CPU (harmless).

### LongCat smoke test (run 47151303959, 3 Dec 6:35 PM, measured, $0.25 incl. scoring)
- FA2 fix works. 1 segment = 93 frames (3.7 s) at 480p (output 544x704) in 138 s on one H100 (about $0.21 per segment).
- **Best numbers so far:** sync `conf_at0_seg` 0.278 (real anchors about 0.25; Live Avatar 0.03), identity 0.871 (Live Avatar 0.755, Wan clips 0.79), jitter 1.20 (lowest so far). Head yaw range 24 deg within 3.7 s (watch on the full run). Two natural hands with open gestures, no extra hands in the strip.
- Next: full 20 s medium 480p only (7 segments, about $1.5 estimate).

### LongCat full run, medium 480p (run 47152490210, 3 Dec 6:46 PM, measured, $0.72)
- 7 segments, 573 frames (22.9 s), 544x704, 456 s on one H100 (about 20x slower than real time; about $0.70 per 23 s).
- sync 0.291 (offset 1, 95% of segments in sync), identity 0.853, jitter 1.28. Head range over 23 s: yaw 41 deg, pitch 12, roll 10 (wider than Live Avatar's 30.5 deg over 20 s). Hands: two, natural open gestures in the strip.
- Sent to the owner ~6:50 PM. Waiting for his eye judgement before wide / 720p (runs_full) or a fine-tune.
- Allowed hosts now also include `productionresultssa18`.

### Owner on LongCat medium (3 Dec ~7 PM): "it is beautiful, but the neck has a problem"
- He confirmed all three neck problems I found: (1) long, thin, plastic-smooth neck with no anatomy; (2) the neck does not turn with the head (head yaw up to 41 deg), so it looks stretched / twisted; (3) a small dark spot appears on the right side of the neck mid-video.
- **Owner: "his neck is supposed to move, so freezing it is not a fix."** The first neck test (calm-head prompt) was cancelled at ~6:56 PM and replaced.
- Test (2 short runs, 6.9 s each): prompt `longcat.prompts.neck` (natural head motion, the neck turns and bends WITH the head, visible neck anatomy) + `--mix_steps=6 --mix_alpha=0.7` (more DMD LoRA early, for structure), 480p and 720p. `lc_run` gained a `prompt` argument; run.json runs can name a prompt and per-run `secs`.

### Neck tests (run 47156217889, 3 Dec 7:06 PM, measured; 6.9 s each, prompt `neck`, mix_steps 6 / alpha 0.7)
- 480p ($0.33): sync 0.309, identity 0.851, jitter 1.54, yaw range 47.7 deg. Neck still smooth / plastic.
- **720p ($0.75, 832x1088): sync 0.334 (best so far), identity 0.865, jitter 1.46, yaw 35 deg.** Neck has more skin texture and moves with the head; the small dark spot is there from the first frame at 720p (likely a mole in the start image, lost at 480p, so it "appeared" mid-video there).
- Cost at 720p: about $0.11 per second of video (a full 23 s about $2.5).
- Allowed hosts: all `productionresultssa0`–`sa20` added (no more one-by-one blocks).

### Owner, 3 Dec ~7:10 PM: "do you see it as natural?" Me: no, better but still AI-looking (long, smooth neck; no shadow under the jaw; the neck base barely turns). Likely cause: the start frame itself (Qwen-made). Owner GO: new start frame first.
- `neckfix_fn` (Qwen-Image-Edit-2511 on H100, edits only the neck of `/work/mframe/start.png`, 3 seeds; outputs `/work/neckfix/*.png` + a sheet with neck close-ups) + stage `neckfix` (CPU `fetch_fn("qwen")` first, since its cache was deleted in the cleanup). Shown to the owner before any new video.

### neckfix result (run 47158987834, 3 Dec 7:17 PM, $0.24): all 3 edits changed his FACE (different person; s1 a lump on the neck, s2 spotty skin). Not usable as is.
- Next (CPU only, almost free): `neckhead_fn` pastes the true portrait head back onto each edit with `hyb.frame.paste_head` (the same way the original start frame was made), so only the neck / collar come from the edit. Stage `neckhead`.

### neckhead result (run 47161035186, 3 Dec 7:20 PM, $0.001): with the true head pasted back the face is his again.
- `neck_s3_head` is the best: normal-length neck, a soft shadow under the jaw, real skin texture, no seam seen. s1 has a lump on the neck, s2 a spotty neck. Files: `/work/neckfix/neck_s{1,2,3}_head.png`. Sent to the owner ~7:22 PM; waiting for his pick before a 7 s 720p LongCat test (~$0.75).
- Bug fixed on the way: `original.png` is not on the volume; neckhead reads `/work/mframe/start.png`.

### Training data on Modal (owner, 3 Dec ~6:20 PM: "there is training data on Modal")
- It is `avatar-data-cache:/datasets/` (branch `claude/avatar-data`, README `avatar-data/README.md`), about 294 GB: LRW-AR (19,962 MSA word clips, 6.8 h, 256x256 face crops + 16 kHz audio, WebDataset shards), ViSpeR (metadata only), MuAViC (audio + text only), BEAT / BEAT2 (motion + audio), Seamless Interaction (motion + audio, no video), GigaHands (hand poses), CMU Panoptic (multi-view video, no audio), UBC-Fashion (80 clips).
- For a LongCat fine-tune (needs video + audio of people talking): only LRW-AR fits directly (Arabic mouth shapes; low-res face crops, single words). Nothing there is video of OUR teacher, so it cannot fix "the face does not look like him"; that needs clips of the teacher himself (e.g. a curated set of our best generated clips) for an identity LoRA.

## Environment changes made for this session (outside git)
- **New personal cloud environment `enara-staging-alpha`**, for this repo.
  - Variable `CLOUDFLARE_ACCOUNT_ID`.
  - Network secret for `api.cloudflare.com`: the Cloudflare token, injected by the proxy, never in a file or in git. R2 bucket `enara-avatar-assets` is reachable.
  - Allowed hosts: `api.cloudflare.com` and the GitHub artifact stores `productionresultssa19`, `sa9`, `sa10`, `sa14` and `sa1` `.blob.core.windows.net`. New `saNN` hosts may appear and need adding.
- **Security:** the Cloudflare token was pasted in chat on 3 Dec. **The owner should rotate it** and update the network secret.

## Owner decisions, 3 Dec evening
- **GO on A + B, budget raised to about $20 for plan B** (spent before this: about $7.4).
  - A = keep the clip's own head (m1 / m2 above), scored with the new head-pose metric.
  - B = offline quality test of one-model whole-person generators: Live Avatar (LoRA on Wan2.2-S2V-14B; we have the base weights) and Avatar-Forever (LTX-2.3 22B; its Gemma text encoder is gated on HF and its `inference.py` needs `loras=()`).

## 4 Dec — root cause found: the start frame itself (owner: "all garbage, something is wrong you don't see")
- `/work/mframe/start.png` (used by EVERY LongCat / Live Avatar / realism video, and by the neckfix edits) is a **composite**: the true portrait head pasted onto a generated, heavily smoothed body and background. Measured (Laplacian variance): face 170, jacket **7**, while the real photo `inputs/teacher_m2_portrait.jpg` has jacket **263**. So the body is ~37x blurrier than the face, the jacket has halos, the head looks pasted on and the neck looks wrong. The neck problem was a symptom of this, not its own problem. Comparison sent to the owner (`scratchpad/diag/compare.jpg`).
- Fix under test: start from the REAL photo. `avatar-hybrid/inputs/teacher_m2_portrait_lc.png` (new) = the portrait cropped from the top (y0=20) to the 720p aspect and resized to 832x1088.
- `run.json`: jobs `longcat`, `billing`; `longcat.prompts.real` (plain light gray studio wall, beige t-shirt, calm natural talking); `longcat.runs` = `real720` (portrait_lc, 720p, 6.9 s, default distill settings). One H100, about $0.75.
- **Result real720** (run 47161776887, $0.745 measured): sync 0.291, identity 0.887 (best so far), head range yaw 13.7 / pitch 11.6 / roll 3.3 deg, jitter 1.14 (calmest so far). Seen: natural neck and jaw shadow, sharp jacket texture, real-photo look. Issue: a few frames show a one-eye half blink (looks like a wink). Confirms the root cause was the composite start frame. Sent grid + frame + video to the owner.
- Research (3 Dec evening): newer strong models: Kandinsky S2V 1.0 Pro (21B, open, MIT, ~46 GB, HD 1280x768, claims >= best open + 2 commercial), OmniHuman 2.0 (closed, ~$0.105/s, ranked #1 in LongCat's arena), Kling Avatar 2 (~$0.035-0.095/s), HeyGen Avatar 6 (Nov 17), AURA (Kyutai, live 20.7 fps, lower quality, non-commercial). Suggested next: Kandinsky S2V Pro on the same real photo / audio / 7 s, one GPU.

## 3 Dec night — Kandinsky S2V 1.0 (owner: "try Kandinsky")
- Repo `kandinskylab/kandinsky-s2v` @ `6d319f0ca20d69bfaf750d98d8d600ee4d39e8ca` (MIT). Needs Python 3.13, torch 2.13 cu130, flash-attn-3 3.0.0 (PyTorch cu130 index), driver >= 580. Pro distilled = 21B, pi-Flow 16 steps, 5 s chunks (125 frames), SD buckets (512x768 portrait); authors: 41.5 s per 1 s of video on one H100 (FA3), 46 GiB; weights ~65 GB (DiT + HunyuanVideo VAE + Qwen2.5-Omni-7B + CLIP-L).
- `modal_hybrid.py`: GROUPS `"ks": {"kandinsky"}` and `kandinsky` added to `"lp"` (scoring); image `_ks` (Python 3.13, `uv sync --frozen --no-dev` from the authors' uv.lock, + hf_transfer); `ks_fetch(config)` (CPU, the repo's own `weights.resolve` downloads every path to `/work/hf`); `ks_run(tag, image, t0, secs, config, prompt, chunks)` (H100, checks driver + `torch.cuda.is_available()` first and stops if False, output `/work/kandinsky/{tag}.mp4` -> `/work/whole/ks_{tag}.mp4`); stage `kandinsky` (runs one after another, stops at the first error, then `whole_score`).
- `run.json`: jobs `kandinsky`, `billing`; `kandinsky` block: smoke `pro5` = Pro distilled, ONE 5 s chunk, real portrait `teacher_m2_portrait.jpg`, authors' canned prompt. `longcat.start` now the real portrait (identity is scored against it).
- Owner: "load it on a faster GPU". First dispatch (run 47164328109) cancelled after 1 min (still building). `ks_run` gains `offload` (rewrites the config's `strategy: module` to e.g. `none` in /tmp) and the stage picks the GPU per run with `ks_run.with_options(gpu=...)`; `GPU_S` gains H200 ($0.001261/s) and B200 ($0.001736/s); Meter reads the real GPU name. `run.json` kandinsky: `gpu: H200`, `offload: none` (141 GB keeps every component on the GPU; FA3 still works on Hopper; B200 would lose FA3).
- **Result ks pro5** (run 47164655752, H200, offload none): driver 620.70.06, torch 2.13.0+cu130 OK, FA3. 125 frames 512x768, gen 236.7 s for 5 s (~47 s per 1 s incl. load), **$0.40** measured. Video sent with a side-by-side vs LongCat real720 (`scratchpad/ksr/side.jpg`). Seen: real-photo look, natural neck; but the framing drifts (body / camera shifts sideways, head partly cut at the left edge in a few frames), lower resolution than LongCat 720p, face shape varies a bit. Scoring crashed in `whole_score._closeup` (cv2.resize on an empty crop when the face nears the frame edge), so no sync / identity numbers yet; the run is marked failed only for that.
- Owner: "run the full LongCat version". `run.json`: jobs `longcat`, `billing`; `longcat.runs` = `real720full` (real portrait_lc, 720p, 22.9 s = 7 segments, prompt `real`, default distill settings). One H100, est. ~30 min, ~$2.
- **Result real720full** (run 47167486888, 1 H100): 22.9 s, 7 segments, 832x1088, gen 1429 s (~62 s per 1 s of video), **$2.15** measured (+ $0.03 scoring). Sync 0.269, identity 0.882, head range yaw 14.5 / pitch 11.1 / roll 3.8 deg, jitter 1.21. Seen (frame every 2 s): stable face and framing across all 23 s, no drift, natural neck, sharp jacket. Sent grid + full video + face close-up to the owner. Plan-B spend since the GO ~ $10.3 of ~$20.
- Fine-tuning question (owner): neither LongCat nor Kandinsky ships training code; LongCat loads extra LoRAs (rank 128 / alpha 64), so a self-written LoRA is possible (~1-2 days work, ~$15-40 per training run, est.). Blocker: no talking video of the teacher (only photos); LRW-AR is other people at 256x256. Advised: fix the remaining small issues (one-eye blink) with seed / prompt / LoRA-mix settings first; train only with 5-10 min of real talking video. Asked the owner whether the teacher is a real person.

## 3 Dec night — expressions file (owner: "best version I've seen"; "the face / expression feels a bit stiff, can we make a face-expressions file and inject it?")
- `lc_run(..., seg_prompts=None)`: with a list, segment 1 gets `seg_prompts[0]` and each continuation segment i gets `prompts[str(i)]` from the input JSON, via a patched copy of the demo script (`run_demo_avatar_expr.py`, one anchor `video_latent=latent, prompt=prompt` in the continuation loop, asserted). Stage `longcat`: a run with `"expr": "<name>"` builds `seg_prompts = [expr_base + " " + e for e in longcat.expressions[name]]`.
- `run.json`: `longcat.expr_base` (identity / scene + "his face is expressive and alive ..."), `longcat.expressions.lesson1` (7 segment expressions written from the lesson words: greeting smile, explaining, curious, inviting, focused emphasis, question with raised brows + head tilt, thinking glance then smile), run `expr10` (720p, 10.1 s = 3 segments). Seed is fixed at 42 in the demo script, so it is a clean A/B against the first 10 s of `real720full`. Est. ~$1.
- Note: distill mode forces text guidance to 1.0, so the prompt has a weaker pull; if too subtle, next levers are the non-distill path (text guidance > 1, slower) or a LivePortrait expression pass (brows / eyes only).
- **Result expr10** (run 47176085293, $1.02 measured): sync 0.293, identity 0.892, yaw range 15.4, jitter 1.09. But the frames are **almost identical** to the first 10 s of real720full (same seed): the per-segment expression prompts barely change anything, because distill mode forces text guidance to 1.0. The one-eye blink at ~5 s is in both. A/B grid sent (`scratchpad/expr/ab.jpg`).
- Next smoke: `lc_run(text_cfg=...)` patches a copy of the script so the distill block sets `text_guidance_scale = text_cfg` (audio stays 1.0 -> update = cond + (cfg-1)(cond - uncond_text); the uncond-text pass uses the script's fixed negative prompt, which includes "static, still picture"). ~3 DiT passes per step. Run `expr_cfg2_s1`: 1 segment (3.72 s), lesson1 greeting expression, text_cfg 2.0. Est ~$1.
- expr_cfg2_s1 on H100: **CUDA out of memory** (CFG doubles the batch at 720p; 76.5 of 79 GB used), $0.15. Fix: the stage now calls `lc_run.with_options(gpu=run.get("gpu","H100"))`, Meter reads the real GPU; `expr_cfg2_s1.gpu = "H200"`. Artifact host productionresultssa30 is not on the environment allowlist (only sa0-sa20).
- **Result expr_cfg2_s1** (run 47179504884, H200, $1.10 measured, 647 s for one 3.72 s segment = ~3.3x the distill cost): sync 0.267, identity 0.889, jitter 1.50. Seen: almost the same as the baseline; only the last frames show a bigger smile with crinkled eyes. Weak effect for 3x cost. A/B sent (`scratchpad/cfg2/ab.jpg`).
- Next: `expr_cfg4_s1` = same, text_cfg 4.0 (same cost as 2.0: still 3 passes). If still weak, drop the prompt route; next lever is a LivePortrait brows / eyes expression pass.
- **Result expr_cfg4_s1** (run 47182108720, H200, $1.09 measured): sync 0.272, identity **0.86** (down from ~0.89), jitter 1.41. Seen: a clear change, more alive face: smiles with teeth while talking, raised brows, a big smile with crinkled eyes at the end. 3-row A/B (base / cfg2 / cfg4) sent (`scratchpad/cfg4/ab3.jpg`). Cost ~$0.29 per 1 s of 720p video on H200 (vs ~$0.09 distill on H100), so the full 23 s with cfg4 would be ~$6.7 (est.). Plan-B spend ~ $13.8 of ~$20.
- Owner picked option 2: `expr_cfg3_s1` = same one segment with text_cfg 3.0 on H200 (est. ~$1.1), to see if expressions stay while identity stays higher than 0.86.
- **Result expr_cfg3_s1** (run 47187834012, H200, $1.08 measured): sync 0.260, identity **0.874** (between cfg2 0.889 and cfg4 0.860), jitter 1.59. Seen: between cfg2 and cfg4: clear smile with crinkled eyes at the end, a bit more animated mid-sentence, less than cfg4. 4-row A/B sent (`scratchpad/cfg3/ab4.jpg`). Plan-B spend ~ $14.9 of ~$20; full 23 s at cfg3 or cfg4 ~ $6.7 (est.), over today's budget.
- Owner: "make the full version with weight 3" (budget overrun accepted). Run `expr_cfg3_full`: 22.9 s (7 segments), lesson1 expression timeline, text_cfg 3.0, H200, Modal timeout 9000 s (stage now passes `timeout` per run through `with_options`). Est. ~75-80 min, ~$6.7.
- Owner stopped `expr_cfg3_full` (run 47190996059 cancelled ~13 min in, at 20:12 UTC; est. ~$1 spent). New direction: "we need THIS quality LIVE, like Tavus and Anam; change the technology".

## 3 Dec night — live at LongCat quality: how (research + plan)
- How the live leaders do it (web, vendor claims): **Tavus Phoenix-4** = a motion model (audio -> denoised motion coefficients: emotion, listening, continuous facial motion) driving a **per-person 3D Gaussian Splatting renderer** -> real time (~134 ms render claim). **Anam CARA-4** = a distilled diffusion model, 25 fps from one photo, 1152x768 / 768x1152 (~150-180 ms claim). Both over WebRTC (LiveKit plugins).
- Why LongCat itself cannot be live: measured ~62 s of compute per 1 s of 720p video on one H100 (x3 with text guidance).
- Paths proposed: **A (Tavus-style, recommended)** LongCat as an offline "data factory" (several minutes of varied talking footage of the teacher, ~$0.09/s distill) -> train a per-identity real-time renderer (3DGS talking avatar) + an audio->motion model; live on a small GPU. **B (Anam-style)** distill a big model into a causal few-step streaming student (Self-Forcing / DMD family: Live Avatar, AvatarForcing, DynaForcing, TurboTalk, SoulX-FlashTalk): heavy training, research risk; cheaper variant = fine-tune an existing real-time model on LongCat footage of the teacher. **C** buy (Tavus / Anam API).

## 3 Dec night — deeper research: "this quality, LIVE" (owner: "do a proper research and think again")
Facts found (web; vendor / paper claims unless marked):
- **Three families are live today.**
  1. *Motion model + per-person renderer* — **Tavus Phoenix-4**: diffusion head -> motion coefficients -> 3D Gaussian Splatting renderer; base trained on thousands of hours; a replica needs ~2 min of video, OR one photo: Tavus itself **synthesizes the training footage from the still with a video diffusion model** and feeds the same pipeline (= our "LongCat as data factory" idea is what Tavus ships). **AVTR-1** (Avaturn, open weights, 153M motion generator, 25 fps on ONE A100 at RTF 2.2x, speech + active listening, face/head, licence free under $10M ARR).
  2. *Big video model distilled into a causal few-step streaming student* — **LemonSlice-2**: 20B, few-step causal, 20 fps on ONE GPU, from one image, whole frame. **Anam CARA-4**: 25 fps, 768x1152, ~150 ms. Open: **AURA** (Kyutai, 1.3B 576p 20.7 fps on one H100; 5B 720p ~8-9.7 fps on one H100, non-commercial licence), **AvatarForcing** (Kling, 1.3B one-step, 34 ms/frame, 512x512, CC BY-NC), **Live Avatar** (14B, real time needs 5 H800), **SoulX-FlashTalk** (14B, 32 fps on 8x H800, 4-GPU version "coming", Apache-2.0, no training code), **EchoMimicV3-Flash** (1.3B, 8 steps), FlashHead Lite (ours: 33 fps on L4).
  3. Buy: Anam ~$0.11-0.20/min, HeyGen LiveAvatar ~$0.08-0.19/min, LemonSlice ~$0.16-0.22/min, Tavus ~$0.24-0.37/min (third-party price lists).
- **Distillation cost** (papers): Self-Forcing-style DMD at 14B ~17-24 h on 8 GPUs (~190 GPU-hours, ~$900 on H200) per run when a causal init exists; a from-scratch AR conversion like FastFrames = 32 B200 for a week. No lab has released the training code for an avatar student at 14B; SoulX says its recipe converges in 1.2k steps.
- Independent benchmark (tight-studio, Aug 2026, one H200 / L40S): no open model was real time on one GPU when cold; LongCat 1.5 had the most expressive body; LiveAvatar the sharpest identity; FlashHead Lite soft identity + weak mouth.
- **Own correction:** every live-capable model we rejected (FlashHead, Live Avatar) was judged on the bad composite start frame and/or pasted onto Wan clips. They were never tested on the real photo directly.
Plan proposed to the owner:
- Step 0 (cheap, ~$3-5): re-test the live-capable open models on the REAL photo, same audio: AURA 1.3B / 5B, Live Avatar, FlashHead Pro, EchoMimicV3-Flash, AVTR-1 -> measure the true quality gap to LongCat.
- Step 1: pick the closest, then close the gap with **LongCat footage of the teacher as training data** (identity fine-tune / LoRA of the live student, or a 3DGS replica like Tavus).
- Step 2 (only if needed): own causal distillation of LongCat (weeks, $ thousands).
- Benchmark target in parallel: Anam / LemonSlice API on the same photo + audio (needs keys the owner adds himself).

## 3 Dec night — AURA live test (owner: "let's start experiments on AURA")
- Repo `kyutai-labs/aura` @ `10c885c8e4c51629d119a8b0345657b0eff4e866`; torch >=2.6,<2.9 from its uv.lock; Python 3.11. 4-step causal students, chunks of 16 frames (first 13), rolling KV cache. 1.3B: buckets 512x768 landscape / 576x576 only, 16 fps, Mimi audio. 5B: 720p buckets incl. 832x1088 portrait, 25 fps, wav2vec2-xlsr-english audio. Authors' reference code with `--compile`: ~16 fps (1.3B) and ~8 fps (5B) on one H100.
- `modal_hybrid.py`: GROUPS `"au": {"aura"}` (+ `aura` in `"lp"`); image `_au` (uv sync --frozen); `AU_RUNNER` (times every chunk with cuda sync, saves with the repo's `save_video`); `au_fetch(models)` (CPU); `au_run(tag, model, image, t0, secs, prompt, comp)` -> `/work/whole/au_{tag}.mp4`, returns chunk ms, warm generation fps, realtime factor, first-chunk ms, GPU GB; stage `aura` (sequential, GPU per run, then `whole_score`, guarded). `_closeup` no longer crashes on an empty crop (the Kandinsky scoring bug).
- New input `inputs/teacher_m2_portrait_sq.png` (848x848, top crop y0=40 of the real portrait) for the 1.3B square bucket.
- `run.json`: jobs `aura`, `billing`; runs `a13` (1.3B, square) and `a5` (5B, portrait_lc), 22.9 s each, one H100. Est. < $1.
- AURA run 47195930059: weights fetched OK (649 s, $0.11), but both GPU runs failed at once with `No module named 'numpy'` (my bug: `au_run` imported numpy in the image's system Python; only the uv venv has it). No GPU time lost. Fixed (plain Python stats) and re-dispatched.
- **Result AURA 1.3B `a13`** (run 47198488029, one H100, compile on, $0.12 measured): **live on one GPU**: 836 ms per 16-frame chunk (1 s of video) = 19.1 fps generated vs 16 fps playback (1.2x real time), flat over 23 chunks; first chunk 29 s + second 12 s (torch.compile warm-up, once per server start); load 14 s; 34.7 GB GPU. 576x576. Sync 0.208 (LongCat 0.27; real anchors ~0.25), identity 0.835 (LongCat 0.88), yaw range 9.2 deg, jitter 3.46 (not comparable: 16 fps). Seen: real-photo look, sharp, stable identity, calm natural head; mouth opens less than LongCat. Video + grid sent.
- AURA 5B `a5` on H100: **CUDA out of memory** in the VAE decode at 832x1088 ($0.14). Retry on H200 (`run.json` aura.runs = a5 only, gpu H200).
- **Result AURA 5B `a5`** (run 47199626329, one H200, compile on, $0.26 measured): 832x1088 at 25 fps, **8.6 fps generated = 0.34x real time** (1869 ms per 16-frame chunk, flat over 36 chunks); first chunk 34 s + 15 s warm-up; load 38 s; 75.8 GB GPU. Sync 0.243 (real anchors ~0.25; LongCat 0.27), identity **0.884** (= LongCat 0.882), yaw range 8.7 deg, jitter 0.91 (calmer than LongCat 1.21). Seen: same sharpness / real-photo look as LongCat, stable identity; calmer, smaller mouth opening and less expression than LongCat. Side-by-side + video sent (`scratchpad/aura5/side.jpg`).
- Reading: AURA 5B is close to LongCat quality and needs ~3x speed-up to be live on one GPU (levers: TensorRT / FP8, VAE decode, 2 steps, lower resolution e.g. 640x832 or 576x768, or 3 GPUs). AURA 1.3B is already live on one H100 at 576p 16 fps. Plan-B spend ~ $17.5 of ~$20 (est.).
- Owner: "the smaller AURA feels closer to real, I don't know why". Re-compared (face crops at 4 fps, same moments, `scratchpad/cmp/t1.jpg`, `t16.5.jpg`) and measured face motion (mean abs frame difference at 8 fps, same face crop size): whole face 1.3B 5.37 / 5B 3.43 / LongCat 5.72; mouth 8.03 / 5.58 / 9.76; eyes 4.14 / 1.86 / 6.35. **The owner is right:** AURA 5B is sharper but almost frozen (fixed stare, few blinks, small mouth), which is why its identity score is high (the metric rewards a still face); AURA 1.3B is alive like LongCat (blinks, smiles, head tilts), just softer / smaller (576p, 16 fps). I corrected my earlier recommendation: liveliness matters more than sharpness for "real".

### 3 Dec (night) — live post-processing test started (owner: "ماشي ابدأ")
- Goal: close two AURA 1.3B gaps without retraining: 576 px size and 16 fps.
- New stage `post` in `avatar-hybrid/modal_hybrid.py` (`post_run`, image `_post`, group `post`): reads a finished video,
  RIFE IFNet v4.26 heavy (ccvfi 0.0.3) doubles the frames (16 -> 32 fps), Real-ESRGAN `realesr-general-x4v3`
  (spandrel 0.4.2, fp16) upscales x4 then area-scales to 1152. Times each step on the GPU alone.
- Outputs on the volume: `/work/whole/post_a13_up16.mp4` (upscale only) and `post_a13_up32.mp4` (interpolated + upscaled).
- `run.json`: jobs = `post`, `billing`; block `post` (one L4, source `/work/whole/au_a13.mp4`).
- Result (run 47202656941, measured, one L4, 86 s, $0.034):
  - RIFE at 576: 12.5 ms per new frame (p50). Real-ESRGAN x4 + area-scale to 1152: 65.2 ms per frame (p50). VRAM 0.26 GB.
  - GPU load for 32 fps output on an L4 = 2.29x (NOT live on an L4; the upscaler is the cost, RIFE is cheap).
  - Look: hair, brows, eyes and face edges are clearly sharper; skin gets smoother (slightly plastic), no new real detail.
  - Next ideas: an x2 upscaler instead of x4-then-shrink, upscale the 16 real frames then interpolate, run on the
    same H100 as AURA (which has ~17% spare time), TensorRT.
  - Local comparison files: scratchpad `post/sbs_post.mp4`, `post/crops.jpg`.

### 3 Dec (night) — skin realism test (owner: "الجلد مش واقعي قوي")
- Owner on the first post test: skin acceptable but not very real; motion still needs work.
- `post_run` got options: `sr` (`general`, `dni` = half general + half weak-denoise weights, `span2` = 2xNomosUni SPAN
  photo model, direct x2), `grain` (fine luminance noise per frame), `interp` (off = 16 fps only).
- `run.json` post runs: `a13_dni`, `a13_span2`, `a13_span2g` (grain 0.02), one L4, one after another.
- Result (run 47204334715, measured, L4, ~$0.044 total): `dni` 65.2 ms per frame, `span2` 53.0 ms, `span2g` 53.8 ms
  (span2 is NOT much faster than x4 compact). Look: general and dni are sharp but painted; dni barely differs from
  general; span2 is softer and more natural but less sharp; grain 0.02 gives a camera-like skin feel but is a bit
  strong on the plain wall. No upscaler adds real pores. Comparison image: scratchpad `post2/skin4.jpg`.

### 3 Dec (night) — AURA live expression timeline (owner: expressions do not follow the speech, face is stiff)
- Owner feedback: the head/face motion itself is not natural: expressions are not tied to what is said and are stiff.
- AURA has no motion knobs (prompt and seed only, 4 steps, no guidance). The model pads the text context to 512, so the
  prompt can be swapped per 1 s chunk with no recompile.
- `AU_RUNNER` + `au_run(chunk_prompts=...)`: a per-chunk prompt list; stage `aura` builds it from `aura.expressions`
  (`"expr": "lesson1"`, same timing as the LongCat expression file).
- Run `a13e` (1.3B, H100, same seed/audio/image as `a13`) = clean A/B against `au_a13.mp4`.
- Result `a13e` (run 47204851863, measured, $0.115): speed unchanged (834 ms per chunk, 1.2x live), sync 0.216,
  identity 0.837. Frames are almost identical to `a13` (face motion 3.21 vs 3.22): the prompt alone has NO visible
  effect on expressions, same as LongCat distill.
- Next run `a13e3`: manual text guidance 3.0 in the runner (neutral default prompt pass, then expression prompt pass,
  v = vu + s*(vc - vu); 2x cost so not live as is). Purpose: does the model have any expression control at all?
- Result `a13e3` (run 47205719625, measured, $0.127): 1312 ms per 1 s chunk = 0.76x live (NOT live), sync 0.209,
  identity 0.815 (down from 0.837), face motion 3.48 (vs 3.21). Visible effect is small: brows a bit higher on the
  "explaining" part, a slightly bigger smile, and the wall colour shifts a little. Text control in AURA 1.3B is weak
  even with guidance 3. Conclusion: expressions must come from a fine-tune on expressive teacher footage.
  Files: scratchpad `aura_e3/expr3_grid.jpg`, `aura_e3/sbs_expr3.mp4`.

### 3 Dec (night) — owner decision: upscaler = span2 + grain
- Owner: "span2 + grain is the best for pores and skin". This is the chosen post-processing look.
- To do when it is wired into the live pipeline: lower the grain on the background only (keep it on the face);
  speed it up (53 ms per frame on an L4 today) by running it on the same card as AURA.

### 3 Dec (night) — fine-tune route check (owner: "اتأكد من كود التدريب وابدأ")
- AURA repo (kyutai-labs/aura @ 10c885c): inference only, NO training code. README: students are LoRA-trained from
  the T2V base and shipped merged; the 1.3B teacher weights are public (kyutai/AURA-1.3B-Teacher-TalkVerse).
- TalkVerse repo (snap-research/TalkVerse @ 3607ff2): full training code `train_s2v_5b.py` (flow matching, LoRA
  option) but for the 5B bidirectional model only.
- New CPU stage `auinspect` (`au_inspect`): lists the student and teacher repos, model cards and checkpoint key
  layouts, saved as `whole/au_inspect.json`. Purpose: choose the route (LoRA on the teacher then add to the student,
  or train the student directly).
- Correction to an earlier estimate: LongCat training footage costs ~$0.09/s plain or ~$0.29/s with text guidance 3,
  so 5 min is ~$27 plain or ~$87 with guidance (not $10-20). Plan for a small set (60-90 s) first.

### 3 Dec (night) — fine-tune route chosen: LoRA on the teacher, then add it to the student
- `auinspect` result (run 47206930692, CPU, ~$0.02): teacher `step-60000_merged` and student
  `stage2_dmd/step-6500_ema_merged` have IDENTICAL keys and shapes (970 tensors, 1.58B params). Both are
  Wan2.1-T2V-1.3B + LoRA rank 128 merged. Teacher recipe (model card): flow matching, 20 latent frames (80 video
  frames), 10% dropout of text / audio / image, sampling 50 steps with guidance 4.5. The public code has no teacher
  inference and no training scripts (their names: `train_s2v_1_3b_*`, not released).
- Route: (1) run the teacher through AURA's own `AuraDiT` with a single 20-frame block (full attention) to prove
  our forward; (2) LoRA flow-matching fine-tune of the teacher on teacher footage; (3) add the LoRA delta to the
  student weights and run AURA live as before.
- New stage `auteacher` (`au_teacher`, `AU_TEACHER` runner): 5 s, 50 Euler steps (shift 5), guidance 4.5 against
  (negative prompt, silent audio). Two clips, same seed: default prompt vs a strong smile prompt.
  Outputs `/work/whole/aut_default.mp4`, `aut_smile.mp4`.
- Result (run 47207909398, measured, H100, $0.306): worked first time, all keys matched, clean 77-frame 576x576
  clips, 86 s per 5 s clip (about 17x slower than live, ~$0.03 per video second), 37 GB VRAM.
  The teacher is far more expressive than the live student (raised brows, forehead lines, bigger mouth shapes,
  more head motion) and it DOES follow the prompt: the smile prompt gives clear smiles and lifted brows.
  Head motion is large (sometimes too much) and identity drifts a little on strong expressions.
  So our forward is proven, and the text control that the student lost exists in the teacher.
  Files: scratchpad `aut/teacher_grid.jpg`, `aut/sbs_teacher.mp4`.

### 3 Dec (night) — fine-tune pipeline smoke (owner: "ابدء")
- New: `AU_TRAIN` runner + `au_train` + stage `autrain`. Teacher LoRA (rank 32 on self/cross attention q,k,v,o and
  both FFN linears of all 30 blocks), flow matching (v = noise - x0, shift 5, 10% text and audio dropout),
  gradient checkpointing per block, one 20-latent-frame block per clip (77 frames at 16 fps, 576x576).
  Saves `/work/aura_ft/<tag>/lora.safetensors` (A, B, scale per layer).
- `AU_RUNNER` / `au_run` got `lora` + `lora_scale`: the LoRA delta is added in place to the student's weights
  (same layout as the teacher), so AURA stays live with no extra cost.
- Smoke `smoke1`: 10 clips cut from `lc_real720full.mp4` (crop 832:832:0:28 to match the square portrait),
  300 steps, lr 1e-4, one H100; then AURA 1.3B on the same 23 s audio with the LoRA at 1.0 (`a13ft10`) and 0.6
  (`a13ft06`). Purpose: prove training + adding to the student, not final quality (data is tiny and the same audio).
- First try (run 47214700369) failed in seconds: no PIL in the outer Python; fixed with ffprobe.
- Result (run 47214962573, measured, H100): training 300 steps in 22.9 min, 4.29 s per step, 34.4 GB VRAM, $1.84.
  Validation loss 0.0492 -> 0.0354 (it learns). LoRA file 175 MB.
  Student with the LoRA: still live, 831-834 ms per 1 s chunk (1.2x), no artifacts, $0.16 + $0.08.
  Face motion energy (face / eyes / mouth): before 3.21 / 4.10 / 5.95; LoRA 0.6 3.44 / 4.31 / 6.67;
  LoRA 1.0 3.66 / 4.76 / 7.11; LongCat itself 3.65 / 4.76 / 7.47. So at strength 1.0 the live student moves like
  the LongCat footage it was trained on. Visually the change is small but in the right direction (mouth shapes,
  teeth). The whole chain works: train on the teacher -> add to the student -> still live.
  Scoring step failed (stage missing from the `lp` image group; fixed for the next run).
  Files: scratchpad `ft1/ft_grid.jpg`, `ft1/sbs_ft.mp4`.

### 3 Dec (night) — expressive training set from the teacher
- Only 30.4 s of teacher-voice audio exists (`demo_m2_v2.wav`), so the set varies prompts, seeds and 5 s windows.
- `au_teacher` jobs can carry their own audio window (`t0`) and seed; stage `auteacher` builds a grid
  (`auteacher.grid`): 30 clips `aut_ex00..29.mp4`, 10 expression prompts ("head steady, face very expressive"),
  guidance 4.5, one H100, est. ~45 min / ~$3.6.
- Plan after it: train a LoRA on these 30 clips + the 10 LongCat clips, all captioned with the DEFAULT prompt (so
  expressiveness becomes the student's default), then run the live student.
- Data result (run 47220076412, measured, H100): 30 clips in 42 min, $3.41. Clips are clearly expressive (smiles
  with teeth, raised brows, blinks, serious looks); head mostly steady; one clip zooms out a little.
- Training run `expr1` (run 47227258758, measured, H100): 40 clips, 600 steps, 4.28 s per step, $3.69.
  Validation loss (on 2 LongCat clips) 0.0492 -> 0.0455. LoRA at `/work/aura_ft/expr1/lora.safetensors`.
- Live student with the LoRA (same 23 s audio, same seed as `a13`), still 830 ms per 1 s chunk (1.2x live):

  | run | sync | identity | face / eyes / mouth motion |
  |---|---|---|---|
  | a13 (before) | 0.208 | 0.837 | 3.21 / 4.10 / 5.95 |
  | a13x10 (strength 1.0) | 0.222 | 0.785 | 3.80 / 4.80 / 7.75 |
  | a13x15 (strength 1.5) | 0.223 | 0.746 | 4.18 / 5.12 / 8.90 |

  Look: clear live expressions for the first time (real smiles with teeth, raised brows, cheeks moving). 1.5 is
  overdone (exaggerated grin, yellowish teeth). Identity score drops (partly because the face is no longer neutral,
  partly real drift from the teacher clips). Head pitch range up from ~9 to 11.6-12.8 degrees.
  Files: scratchpad `ft2/ft2_grid.jpg`, `ft2/sbs_ft2.mp4`; volume `/work/whole/au_a13x10.mp4`, `au_a13x15.mp4`.
- Open issues: expressions are stronger but still not tied to the meaning of the speech; identity drift; the test
  audio is the training audio.
- Owner (3 Dec night): "leave the audio for now, focus on the video". Keep using the 30 s demo audio; do not ask
  for more audio until the video side is settled.

### 4 Dec — owner picked LoRA strength 1.0; next = identity
- Owner: "خلينا في ١" (stay with strength 1.0).
- New stage `auscore`: runs `whole_score` on videos already on the volume. First use: identity of each of the 30
  teacher training clips, to drop the drifting ones and weight the LongCat clips more in the next training.
  Result: pending.

### 4 Dec — SCORER BUG: sync numbers of all 16 fps videos were wrong
- Clip identity scores (run 47237150824, $0.08): the 30 teacher clips range 0.574-0.829; 9 are below 0.73; several
  have head turns over 30 degrees. These will be dropped from the next training.
- The same run showed sync ~0.0-0.07 with offset 5-6 for the teacher clips. Control run 47237989238 ($0.03) on 5 s
  cuts of known videos gave 0.13-0.29, so the low numbers were not just "short clips".
- Root cause found in `whole_score`: the close-up for the sync scorer was always written at 25 fps, even for 16 fps
  videos, so AURA 1.3B and teacher videos were played 1.56x fast against the audio. EVERY sync number reported for
  a 16 fps video before this point (a13 0.208, a13e 0.216, a13e3 0.209, a13x10 0.222, a13x15 0.223) is INVALID.
  25 fps results (LongCat 0.269, AURA 5B 0.243) are unaffected. Identity and motion numbers are unaffected.
- Fix: write the close-up at the video's own fps, then resample to 25 fps. Re-scoring all 16 fps results now.

### 4 Dec — CORRECTION: the "scorer bug" did not change the numbers
- Re-score with the fps fix (run 47238490875, $0.08): a13 0.2096 (was 0.208), a13e 0.2166, a13e3 0.2108,
  a13ft10 0.241 (identity 0.855), a13x10 0.2228, a13x15 0.2231, all offset 0. So the earlier 16 fps sync numbers
  were VALID after all (the scorer does not depend on the container frame rate the way I assumed). My statement
  that they were all invalid was wrong. The fps fix stays (harmless, more correct).
- What is real: the teacher clips made by `au_teacher` score ~0.01-0.07 with offset 5-6 (about 0.2 s). Cause
  (reasoned, consistent with the number): the teacher's 20 latents mean 80 frames (4 per latent, continuation
  style), but we decode them as a stream start (first latent = 1 frame, 77 frames), so every frame shows the mouth
  ~3 frames (0.1875 s) early. The student's own convention is in sync (offset 0).
- Note: the LongCat-only LoRA (`smoke1`, a13ft10) has the best sync (0.241) and identity (0.855) of all student runs.
- Training run `expr2` dispatched: 16 teacher clips (identity >= 0.75, no large head turns) with audio shifted
  +0.1875 s, LongCat clips listed twice, 600 steps; eval `a13y10` at strength 1.0.
- Result `expr2` (run 47239335809, measured, H100; the job waited ~15 min in the GitHub queue): training $3.65,
  val loss 0.0492 -> 0.0402; LoRA at `/work/aura_ft/expr2/lora.safetensors`. Live run `a13y10`: 859 ms per chunk
  (1.16x live), $0.16.

  | run | sync | identity | face / eyes / mouth motion | head yaw range |
  |---|---|---|---|---|
  | a13 (before) | 0.210 | 0.835 | 3.21 / 4.10 / 5.95 | 9.4 |
  | a13ft10 (LongCat only) | 0.241 | 0.855 | 3.66 / 4.76 / 7.11 | n/a |
  | a13x10 (expr1) | 0.223 | 0.785 | 3.80 / 4.80 / 7.75 | 9.4 |
  | a13y10 (expr2) | 0.203 | 0.824 | 4.11 / 5.83 / 8.00 | 13.0 |

  expr2: identity almost back to the original (0.824 vs 0.835), smiles are milder and more natural than expr1,
  eyes move more. Sync is the lowest of the set (0.203), so the +0.1875 s audio shift for the teacher clips did
  not help and may have hurt; head turns a bit more. Files: scratchpad `ft3/ft3_grid.jpg`, `ft3/sbs_ft3.mp4`.

### 4 Dec — owner decision: expr2 is the base
- Owner: "Expr2 عاجبني". Current live recipe = AURA 1.3B + LoRA `/work/aura_ft/expr2/lora.safetensors` at strength
  1.0, then span2 + grain upscale (owner's earlier choice) and RIFE to 32 fps.
- Post run `y10` (run 47246669420, measured, L4, $0.035): `/work/whole/post_y10_up32.mp4`, 1152x1152, 32 fps,
  730 frames. RIFE 12.2 ms per new frame, span2 53.5 ms per frame (still not live on an L4).
  This is the first full "current best" video: expr2 + span2 + grain 0.014 + 32 fps.

### 4 Dec — owner: "work on all four" (lip sync, live upscaler, framing, expression tied to meaning)
1. Lip sync: training `expr3` = expr2 without the audio shift for teacher clips; eval `a13z10`. Dispatched.
2. Live upscaler: measure span2 + RIFE on H100 and L40S (same `post_run`), then decide same card or a second card.
3. Framing: AURA 1.3B landscape bucket 768x512 with a wider crop of the real portrait (sides padded with the wall).
4. Expression tied to meaning: the student ignores text, so control goes through LoRA weights changed per 1 s
   chunk (mix of the LoRAs we have: smoke1 = calm, expr1 = strong smiles, expr2 = natural), driven by a timeline.
- Task 3 input: `avatar-hybrid/inputs/teacher_m2_portrait_wide.png` (1050x700 = rows 70-770 of the real portrait,
  101 px of smoothed wall added on each side; the shoulders touch the photo's edges below row ~780, so the frame
  cannot go lower without inventing body).
- Task 4 code: `AU_RUNNER` takes a LoRA schedule (several LoRAs, weights per chunk, applied in place with `addmm_`,
  timed as `mix_ms`); `_lora_sched` builds it from `aura.loras` + `aura.lora_timelines` (2-chunk smoothing).
- Task 2 result (run 47294634811, measured): span2 + RIFE on the expr2 video.
  H100: RIFE 6.1 ms, span2 8.1 ms per frame, load 0.36 of a card for 32 fps output, $0.05.
  L40S: RIFE 8.7 ms, span2 15.0 ms, load 0.62, $0.03. (L4 was 2.29.) VRAM 0.68 GB.
  So post-processing is live on its own L40S (+$0.000542/s = ~$0.033/min), but does NOT fit in the ~0.14-0.17 of
  spare time on AURA's own H100 as written. Options: TensorRT / lighter upscaler, or one L40S shared by ~1.5 streams.
- Task 3 result `wide1` (run 47294795117, measured, H100, $0.08): 768x512 works with the expr2 LoRA, jacket and
  shoulders in frame, identity 0.831, sync 0.2165, but 1042 ms per 1 s chunk = 0.96x (just UNDER live).
- Task 4 result `mix1` (same run, $0.14): changing LoRA weights per chunk works; a change costs 14-38 ms; 864 ms
  per chunk (1.17x live); identity 0.831, sync 0.209. Visible effect is real but modest (bigger open-mouth smile in
  the greeting/inviting parts, calmer in the focused part); the three LoRAs are not different enough for strong
  per-meaning control. Files: scratchpad `aura_m/sbs_mix.mp4`, `aura_m/mix_grid.jpg`, `aura_m/x/whole/au_wide1.mp4`.
- Task 1 result `expr3` (run 47294567088, measured, H100): training $3.63, val loss 0.0492 -> 0.0403; LoRA at
  `/work/aura_ft/expr3/lora.safetensors`. Live run `a13z10`: 829 ms per chunk (1.21x live), $0.13.
  Sync 0.225 (expr2 0.203), identity 0.824 (same as expr2), motion face / eyes / mouth 4.21 / 5.85 / 8.40
  (expr2 4.11 / 5.83 / 8.00), head yaw range 14.3. So removing the audio shift recovered the lip sync with no loss
  elsewhere: expr3 replaces expr2 as the best LoRA (pending the owner's eye). Lesson: do NOT shift the teacher
  clips' audio. Files: scratchpad `ft4/sbs_ft4.mp4`, volume `/work/whole/au_a13z10.mp4`.

### 4 Dec (later): owner "start on both" = wide framing live + expression tied to meaning
- Code: `AU_RUNNER` argv[12] = opts json (`{"bucket":[h,w],"steps":[...]}`), applied with
  `dataclasses.replace(aura.cfg, buckets=..., denoising_steps=...)`; `au_run(..., opts)`; stage `aura` passes `r["opts"]`.
- Runs dispatched together (jobs `aura`, `auteacher`, `billing`):
  - `wide2`: 480x720 bucket (same pixel count as the square), expr3 LoRA. `wide3`: 512x768 with 3 denoising steps
    (1000, 745, 498), expr3 LoRA. Target: under 1000 ms per 1 s chunk (wide1 was 1042).
  - `auteacher.grid` tag `fx`, 34 teacher clips of 5 s: `aut_fx00..13` serious, `14..25` raised brows / question,
    `26..33` big smile. Estimate ~50 min, ~$3.9. Next: score identity, train three specialised LoRAs
    (each family + the LongCat clips, original audio timing, ~400 steps), then a LoRA-mix run on the lesson timeline.
- Wide result (run 47311996661, measured, H100, $0.22 with scoring): BOTH are live.
  `wide2` 480x720, 4 steps: 863 ms per chunk (1.16x), sync 0.211, identity 0.802, 35.4 GB.
  `wide3` 512x768, 3 steps: 876 ms per chunk (1.14x), sync 0.237, identity 0.809, 37.7 GB.
  wide3 is the better one on every number (more pixels, higher sync and identity), so 512x768 with 3 steps is the
  live wide setting. Files: scratchpad `wide23/sbs_wide.mp4`, volume `/work/whole/au_wide2.mp4`, `au_wide3.mp4`.
- fx clips done (same run, measured): 34 clips, 2896 s, $3.89. Identity scored (run 47319749330, $0.11):
  serious 0.74-0.87 (12 usable of 14), brows 0.69-0.83 (7 usable of 12), smile 0.66-0.78 (only 3 usable of 8:
  fx29, fx32, fx33; big smiles lower the identity score). Dropped for head pose: fx04, fx08, fx16, fx30.
- Code: stage `autrain` takes `trains` (list of `{tag, sources, steps}`), trained side by side with `.spawn`;
  `eval` entries take `lora` (path), `lora_mix` (timeline over `aura.loras`), `image`, `opts`.
- Dispatched: LoRAs `fxs` (serious), `fxb` (brows / question), `fxm` (smile), 400 steps each, then evals
  `fxs10`, `fxb10`, `fxm10` and `mix2` (timeline `lesson2`: smile, natural, serious, brows, serious, natural, smile;
  natural = expr3). Estimate ~40 min, ~$7.
- Specialised LoRA result (run 47320732439, measured, total $7.79): training $2.44-2.46 each (val 0.0492 -> 0.043 /
  0.041 / 0.043). Live evals, all ~860 ms per chunk (1.16x): `fxs10` sync 0.236 id 0.762; `fxb10` 0.213 / 0.768;
  `fxm10` 0.215 / 0.766; `mix2` 898 ms (1.12x), weight change 28-46 ms, sync 0.217, id 0.793.
  By eye the three LoRAs are NOT clearly different: the audio drives the expression (the "serious" one still gives a
  big open smile on the excited sentence), and identity is lower than expr3 (0.824). So plain specialised LoRAs do
  not give strong per-meaning control. File: scratchpad `fxtr/sbs_fx.mp4`.
- Next (dispatched): extrapolated mix `natural + k*(special - natural)` with k = 2 (`mix3k2`) and k = 3 (`mix3k3`),
  timelines `lesson2x2` / `lesson2x3`. Cost ~$0.3.
- Extrapolated mix result (run 47327154513, measured, $0.23): it breaks the face. `mix3k2`: sync 0.179, identity
  0.689, distorted mouth and eyes; `mix3k3`: sync 0.149, identity 0.568, face destroyed. 852 ms per chunk both.
  So extrapolating LoRA differences is NOT a path. File: scratchpad `mix3/sbs_mix3.mp4`.
- State of "expression tied to meaning": per-chunk LoRA mixing works mechanically and is live, but LoRAs trained on
  ~10 clips per expression (mixed with the same LongCat clips) come out too alike, and the audio still drives the
  face. Open options: (1) much more data per expression and no shared LongCat clips; (2) drive expression through
  the audio emotion (the model already follows it); (3) keep expr3 as one natural LoRA and stop here.
- Settled today: wide framing live = 512x768 with 3 steps (`wide3`). Spend today on this step ~$12.4 (measured sums).

### 4 Dec (afternoon): owner chose "expression through the voice" (keep expr3 as the one LoRA)
- Code: new `_tts` image (chatterbox-tts 0.1.7, soundfile 0.13.1, own torch 2.6.0) in group `tts` (built for stage
  `aura`); `tts_run(ref, ref_t, jobs, sets)` on L4: Chatterbox multilingual, voice cloned from `ref`, one segment per
  job (`text, lang, exag, cfg`), joined per set with 0.4 s gaps to `/work/tts/<set>.wav` (16 kHz) + a timeline.
  `au_run(..., audio)` takes any audio file; stage `aura` runs `aura.tts` first and runs with `"tts": "<set>"` use it.
- Dispatched: sets `ar3` and `en3` (happy / serious / question, fusha and English), then AURA 1.3B + expr3 on each
  (`voice_ar`, `voice_en`). Question: does the face follow the delivery of the voice? Estimate ~$0.4.
- First dispatch (run 47334648650) failed before any GPU ($0.002): the speech image lacked `/root/inputs`. Fixed.
- Voice test result (run 47335377214, measured, $0.27): Chatterbox on L4: load 32 s, ~1 s of compute per 1 s of
  speech (NOT live on L4 as run here), 3.6 GB, $0.03. AURA + expr3 on the new speech: `voice_ar` 835 ms per chunk
  (1.20x), sync 0.171, identity 0.804; `voice_en` 837 ms, sync 0.208, identity 0.794. This is the first test on
  audio the LoRA never saw: English holds (0.208 vs 0.225 on the training audio), Arabic is lower (0.171).
  By eye the face does NOT clearly change between happy / serious / question. But the speech itself is nearly flat:
  median pitch 116 / 107 / 107 Hz (ar) and 113 / 110 / 103 Hz (en), loudness within ~25%. So the test is
  inconclusive: the `exaggeration` knob did not produce different deliveries. Next: speech with real emotion in it.
  Files: scratchpad `voice2/voice_ar_l.mp4`, `voice2/voice_en_l.mp4`; volume `/work/tts/ar3.wav`, `en3.wav`.
- Owner on the voice test: "no difference, and his teeth look odd".
- Code: `emo_audio(name, url, picks)` (CPU, au image): acted emotional speech from a public archive joined to
  `/work/tts/<name>.wav`; stage `aura` runs `aura.emo` first; runs accept `audio` / `t0` / `secs` directly.
- Dispatched: teeth check on the Arabic speech (`teeth_none` no LoRA, `teeth_lc` smoke1, `teeth_e306` expr3 at 0.6)
  and `emo_rav` (expr3 on RAVDESS actor 01: happy, neutral, angry, sad, surprised). Estimate ~$0.6.
- Teeth check result (run 47340404790, measured, $0.33; all ~833 ms per chunk): on the Arabic speech, sync /
  identity: no LoRA 0.181 / 0.827, LongCat LoRA (smoke1) 0.180 / 0.839, expr3 x0.6 0.171 / 0.810, expr3 x1.0
  0.171 / 0.804. By eye (mouth crops `teeth1/mouth4.mp4`): all four show soft, blocky teeth at times (a base-model
  limit at 576 px), but expr3 makes it worse: bigger, yellower teeth and wider grins; no LoRA is the mildest, the
  LongCat LoRA keeps teeth whiter. Note: on this unseen Arabic speech the LoRAs do NOT improve sync over no LoRA.
- The emotional-speech fetch failed: the public archive (Zenodo) answered 403 to the Modal container. Not retried
  with other user agents (that would be working around the site's refusal). `emo_rav` did not run. The question
  "does the face follow real emotion in a voice" is still open; needs emotional audio from the owner or another source.

### 4 Dec (15:40 Cairo): owner: "keep expr3 at 1, look for datasets for tones and expressions"
- Decision: expr3 at strength 1.0 stays the base LoRA (teeth issue accepted for now).
- Dataset search (web, not downloaded, nothing verified by download yet):
  - Video + audio with emotion labels: MEAD (60 actors, 8 emotions x 3 intensities, studio, English; Google Drive /
    Baidu via wywu.github.io/projects/MEAD, github.com/uniBruce/Mead); RAVDESS (24 actors, 8 emotions, video + audio,
    24.8 GB, Zenodo record 1188976; Zenodo refused our Modal download with 403); CREMA-D (91 actors, 7,442 clips,
    6 emotions, video + audio).
  - Talking video at scale: TalkVerse (2.3M clips, 6.3k h, captions + audio-style captions; the AURA teacher was
    trained on it; no explicit emotion labels found).
  - Audio only, English: ESD (10 English + 10 Chinese speakers, 5 emotions, same sentences per emotion), EmoV-DB
    (4 English speakers, 5 emotions, 9.5 h), Expresso (not confirmed in this search).
  - Arabic audio: EAED (Egyptian, 3,614 files, IEEE DataPort, DOI 10.21227/3w6s-ft91); EYASE (Egyptian, TV-series
    speech, 4 emotions, 461-579 utterances, no download page found); KSUEmotions (MSA, ~5 h, 23 speakers, 5 emotions,
    LDC2017S12); BAVED (7 single words, 61 speakers, 3 intensity levels).
  - Access: most need a manual download (Google Drive, IEEE DataPort account, LDC); this session cannot reach
    huggingface.co or zenodo.org directly, and Modal got 403 from Zenodo.
- Owner: datasets go on Modal, and "download them yourself like before". EAED (IEEE DataPort login), KSUEmotions
  (LDC) and MEAD (Google Drive, links only on a page this session cannot reach) cannot be fetched without the owner.
  What can be: public dataset repos on the Hub, from Modal.
- Code: `DS_SCRIPT` / `ds_fetch(jobs)` (CPU, au image) + stage `dsfetch`: lists a dataset repo (files, sizes, card)
  and downloads files matching `get` globs to `dest` on the volume. First run = list only, 8 candidate repos.
- Listing result (run 47343885509, CPU): usable public repos: `birgermoell/ravdess` (1,440 wav, 0.55 GB, real
  actors, 8 emotions), `masterofaudio2077/egyptian-emotion-tts` (39 parquet, 4.5 GB, synthetic Egyptian, one cloned
  voice, 20 emotions), `amu-cai/CAMEO` (13 parquet incl. CREMA-D audio, 2.1 GB),
  `datahiveai/arabic-multidialect-emotional-speech-demo` (1 h, Gulf / Jordanian / Moroccan). `luel/emofi-mead` is
  gated (21 GB zips, no raw video); `narad/ravdess` is only a loader script; `Kratos-AI/arabic-audio-dataset` 401.
- Dispatched: download RAVDESS actors 01 / 03 / 05 / 07 to `/work/datasets/ravdess` and the first Egyptian parquet
  to `/work/datasets/egy_emotion`; `emo_audio` now reads from the volume; run `emo_rav` (expr3 on actor 01:
  happy, neutral, angry, sad, surprised).
- Downloads done (run 47344110309): `/work/datasets/ravdess/Actor_01,03,05,07` (240 wav) and
  `/work/datasets/egy_emotion/data/train-000000-000499.parquet` (500 Egyptian clips, columns `audio`, `text`,
  `emotion` (20 labels), `duration`; synthetic, labels not checked by ear).
- Real-emotion voice test `emo_rav` (same run, measured, $0.14): expr3 on RAVDESS actor 01 (happy, neutral, angry,
  sad, surprised; 19.6 s). 828 ms per chunk (1.21x), sync 0.235, identity 0.800. By eye the face does NOT change
  with the emotion: the same mild talking face in all five (segments are short, 1.1-2 s each, 3-4 s per emotion).
  So AURA 1.3B does not read emotion from the voice; "expression through the voice" does not work with this model.
  Useful side result: sync on unseen English speech is 0.235, as good as on the training audio.
  File: scratchpad `emo1/emo_rav_l.mp4`.

### 4 Dec (evening): owner: expression tied to meaning is a MUST (student psychology + competitive edge)
- Tried and failed so far: text prompt on the student, specialised LoRAs, extrapolated LoRA mix, voice emotion.
- New route (dispatched): ONE prompt-conditioned LoRA `cond1`. Each teacher clip is trained with the expression
  prompt that made it (serious x12, brows x7 twice, big smile x3 four times; the 10 LongCat clips keep the default
  prompt), 600 steps. Idea: the teacher only obeys text with guidance 4.5; training on its guided outputs with the
  prompt attached should bake that obedience into the weights, so the live student (no guidance) switches expression
  when the prompt is switched per chunk (mechanism already built, costs nothing live).
  Evals: `c1_def`, `c1_serious`, `c1_brows`, `c1_smile` (one prompt for the whole clip) and `c1_time` (timeline).
- Code: `_expr_prompts(au, r)`; `autrain` evals take `prompt` and `expr` (timelines in `autrain.expressions`).
- In parallel: 18 more teacher clips `aut_fy00..17` (12 soft closed-lip smiles, 6 raised brows). Estimate: training
  + evals ~$4.5, clips ~$2.
- COST TARGET from the owner (4 Dec): at most 50 EGP of cost per student-hour (about $1 at ~50 EGP per USD; the
  rate is an assumption, not checked). Current estimate at Modal list prices: AURA on a full H100 $3.95/h, upscaler
  on L40S $1.95/h, speech on L4 $0.80/h = ~$6.7/h (LLM, CPU / memory, cold start not counted). So 4x over for video
  alone and ~7x over in total. Levers not yet tested: pre-rendered idle loop while the teacher listens, cheaper card
  or fewer steps / smaller size, more than one student per card, shared or dropped upscaler, cheaper GPU provider.
- Owner asked about T4 (16 GB, too slow and too small for AURA) and about splitting work between GPU and CPU.
  Code: `opts.profile` (times each DiT call, VAE decode, audio encode; sizes of DiT / VAE / T5 / audio) and
  `opts.t5_cpu` (prompts encoded once, text encoder moved off the card before generation) in `AU_RUNNER`.
  Dispatched: `p_h100` (H100, 4 steps), `p_l40_4`, `p_l40_3`, `p_l40_2` (L40S with 4 / 3 / 2 steps), all 576x576
  with expr3, profile + text encoder off the card. Estimate ~$0.5.
- `cond1` result (run 47345718419, measured, $4.14 total; training $3.69, val 0.0492 -> 0.0426; evals 826 ms per
  chunk = 1.21x): sync / identity: default prompt 0.230 / 0.851, serious 0.230 / 0.847, brows 0.236 / 0.824,
  smile 0.215 / 0.806, timeline 0.232 / 0.837.
  FIRST POSITIVE SIGNAL: with the same audio and seed, the smile prompt gives a visibly wider smile at every
  checked moment, the serious prompt a slightly flatter mouth, the brows prompt slightly lifted brows. The effect is
  consistent but still modest. Identity with the default prompt (0.851) is better than expr3 (0.824).
  So the prompt-conditioned route works in principle; it needs to be made stronger (more prompt-labelled data,
  longer training, maybe amplifying the prompt embedding). Files: scratchpad `cond1/sbs_c1.mp4`, `cond1/faces.jpg`.
- `aut_fy00..17` done (18 clips: i % 3 in (0, 1) = soft smile, 2 = brows); not scored yet.
- PROFILE result (run 47354110186, measured, $0.40; 576x576, expr3, text encoder off the card):
  - H100, 4 steps: 833 ms per 1 s chunk = DiT 4 x 116.6 ms (466 ms, 56%) + VAE decode 344 ms (41%) + audio 1.4 ms.
  - L40S: DiT 244 ms per call, VAE decode 1,040 ms per chunk (slower than real time on its own). Chunk time with
    4 / 3 / 2 steps: 2,034 / 1,782 / 1,537 ms = 0.49x / 0.56x / 0.65x. NOT live on L40S even with 2 steps.
    Sync / identity: 0.235 / 0.817, 0.236 / 0.809, 0.229 / 0.796.
  - Memory: weights DiT 5.9 GB, text encoder (umT5) 10.6 GB, VAE 0.47 GB, audio 0.3 GB. Peak allocated with the
    text encoder off the card: 23.3 GB (30.4 GB reserved); it was 35.4 GB with it on. Prompt encode takes ~0.5 s once.
  - Conclusions: moving the text encoder off the GPU saves ~11-12 GB at no speed cost (prompts are a fixed small
    set, encode once). The CPU cannot take the DiT or the VAE. The big lever is the VAE decoder: 41% of the time on
    H100 and more than half on L40S. A tiny / faster decoder could make L40S live at 3 steps (3 x 244 = 732 ms + a
    small decode) and bring H100 to ~500 ms per chunk. Next: test a tiny Wan 2.1 decoder (TAEHV) or compiling the VAE.
- Code committed but NOT run: `opts.ctx_amp` / `ctx_base` (in use by run 47355341367) and `opts.taehv` (tiny
  streaming decoder TAEHV `taew2_1`, github.com/madebyollin/taehv, replaces `aura.decode`). The `t_h100_4` smoke
  was stopped by the permission system before dispatch: it downloads third-party code and weights at run time.
  Waiting for the owner's approval; if approved, vendor `taehv.py` into the repo instead of fetching it at run time.
  `run.json` jobs set to `billing` only so nothing GPU runs by accident.
- Owner approved the tiny decoder test ("run it"). `taehv.py` vendored at `avatar-hybrid/inputs/taehv/taehv.py`
  (madebyollin/taehv commit 9055eee0391548d1787938d040a161cbe396bf98, pure torch, loads weights with
  `weights_only=True`); `taew2_1.pth` is fetched from the same commit to `/work/taehv`. Dispatched `t_h100_4`.
- Prompt-embedding amplification with cond1 (run 47355341367, measured, $0.43): NOT a path. x2 gives a green tint
  and a distorted face on the smile prompt (serious x2 survives, only slightly more serious); x3 destroys the
  picture. Speed unchanged (833 ms). File: scratchpad `amp1/sbs_amp.mp4`.
- fy clips identity (same run): usable soft smiles fy00, 01, 03, 06, 07, 09, 13 (0.74-0.80); usable brows fy02, 05,
  14, 17 (0.77-0.81); dropped fy04, 08, 11 (pose) and fy10, 12, 15, 16 (identity 0.65-0.67).
- Dispatched `cond2`: 900 steps, serious 12, brows 11, soft smile 7 (x2), big smile 3 (x3), LongCat 10 (default
  prompt). Evals: default, serious, brows, soft, smile, timeline `lessonp2`. Estimate ~$6.
- TINY DECODER result `t_h100_4` (run 47356807386, measured, $0.12): H100, 4 steps, 576x576, expr3:
  513 ms per 1 s chunk = 1.95x (was 833 ms / 1.20x). Decode 19.9 ms per chunk (was 344 ms); DiT unchanged
  (117.7 ms per call). Peak GPU memory 10.7 GB (text encoder off the card + tiny decoder; was 35.4 GB).
  Sync 0.2255 (same), identity 0.814 (was 0.824). By eye almost the same picture, slightly softer.
  File: scratchpad `tae1/sbs_tae.mp4`. Next (dispatched): L40S with 4 / 3 steps, A10G with 3 steps.
- COST TEST result (run 47357634293, measured, $0.16): tiny decoder + text encoder off the card, 576x576, expr3.
  - L40S, 4 steps: 1,006 ms per chunk = 0.99x (just under live). Sync 0.233, identity 0.806.
  - L40S, 3 steps: 768 ms per chunk = 1.30x = LIVE. DiT 239.7 ms per call, decode 27.3 ms. Sync 0.235,
    identity 0.793 (H100 full VAE 4 steps: 0.225 / 0.824). Peak memory 10.7 GB.
  - A10G: failed at load (out of memory while the text encoder is first put on the 22 GB card, before it is moved
    off). A load-order issue, not measured further.
  - Cost: one student on an L40S = $1.95/h (~98 EGP at ~50 EGP per USD) if it runs the whole hour; ~$0.78/h
    (~39 EGP) if the GPU only works while the teacher speaks ~40% of the time (idle loop; not built yet).
  File: scratchpad `tae2/sbs_l40.mp4`.

### 4 Dec (~17:00 Cairo): owner approved the live setting and asked for the silence loop
- LIVE SETTING (approved by the owner's eye): L40S, 3 steps (1000, 745, 498), tiny decoder (TAEHV), text encoder
  off the card, 576x576. 768 ms per chunk (1.30x), 10.7 GB, $1.95/h.
- Silence loop, step 1 (dispatched): `idle_sil` (digital silence) and `idle_room` (faint pink noise), 14 s each, same
  live setting. `au_run` accepts `audio` = "silence" / "room". Then cut a seamless loop and join loop -> speech ->
  loop locally with short crossfades to judge the joins.
- Note for the design: speech always starts from the reference image and keeps no state between utterances, so one
  warm GPU can serve several students who speak at different times; the saving comes from sharing warm GPUs, not
  from switching a GPU off between sentences (cold start is ~1 min).
- Idle clips (run 47360452454, measured, $0.10; L40S live setting, 774 ms per chunk): on silence and on faint room
  noise AURA keeps the mouth closed, blinks and moves slightly; identity 0.785 (silence) / 0.794 (room), head range
  ~4 degrees. Good idle material.
- Loop built locally from `idle_room`: 11.5 s, seamless (last 0.5 s blended into the first 0.5 s), file scratchpad
  `idle1/loop.mp4` (three repeats: `idle1/loop3.mp4`). Demo `idle1/demo_idle.mp4` = loop 4 s -> live speech 10 s ->
  loop 6 s with 0.25 s crossfades. Loop -> speech join is clean (speech starts from the reference image, close to
  the idle pose). Speech -> loop join shows one or two ghosted frames (double face) because the head is elsewhere
  when the speech is cut. To fix: let the model run ~0.5 s of silence after each utterance so the mouth closes and
  the head settles, then blend; or a longer / motion-aware blend. Not built into a live server yet.

### 4 Dec (17:25 Cairo): the owner's own server joins as a self-hosted runner
- Owner bought a private server and wants the live test site (WebRTC) on it. Registered by another session as
  GitHub Actions runner `avatar-server` (label `avatar-server`, user `ghrunner`, in the docker group = root-level).
- Server facts (from that session's report): Oracle `me-riyadh-1` (Saudi Arabia), Ubuntu 24.04, 4 cores, 15 GB RAM
  (~14 free), 78 GB disk free, NO GPU. Already running: `/opt/stack` (6 containers), Caddy on 80 / 443, LiveKit on
  3478/UDP; firewall = iptables + fail2ban + Oracle security list. ENARA images built but not running.
- Rules for this server: do NOT touch `/opt/stack`; no second web server on 80 / 443 (publish through the existing
  Caddy: a file under `/data/enara/` + `caddy reload`); no new TURN on 3478 (LiveKit holds it).
- Design: server = front (web page, WebRTC, idle loop, joins); GPU stays on Modal (L40S) and only works while the
  teacher speaks. To measure: delay Riyadh <-> Modal.
- Code: workflow job `server` (runs on `[self-hosted, avatar-server]` when `run.json` has `server.action`), scripts in
  `avatar-hybrid/server/`. First action `inventory` = read-only facts (no env / compose files printed).
- This session cannot list runners through the API (403 from the proxy); the inventory run is the check.
- Inventory run 47364559366 (measured): runner `avatar-server` works. 4 cores, 15 GB RAM (14 free), 77 GB disk free.
  `/opt/stack` containers: caddy, postgres (pgvector), api, redis, mongo, livekit. Caddy sites:
  `live.` / `turn.` / `api.84-13-140-120.sslip.io` and `import /data/enara/*.caddy` (host path
  `/opt/stack/caddy_data/enara/`, that directory did not exist yet). LiveKit listens on 7880 / 7881, TURN 3478 UDP and
  5349 TCP. No ffmpeg on the host. Connect time to api.modal.com 0.43 s (TLS handshake included), github 0.03 s.
- Step 1 of the test site (dispatched): `avatar-hybrid/server/site/` (idle loop + one recorded 10 s sentence + a
  "speak" button that fades between them; no GPU, no WebRTC yet) published by `server/site_up.sh` at
  `https://avatar.84-13-140-120.sslip.io` via a Caddy snippet `/data/enara/avatar.caddy`.
- Step-1 test page published (run 47364831878, measured): `https://avatar.84-13-140-120.sslip.io/` answers 200; `live.` and
  `api.` still 200; all six `/opt/stack` containers untouched. Owner: the LiveKit key is on an offline device for now,
  so step 2 starts on a simple transport through Caddy; LiveKit later when he adds the key as a secret. Not reading the
  key from `/opt/stack` without his explicit OK.
- `au_run` opts `tail` = seconds of silence appended after the speech (model closes the mouth itself before the cut
  back to the idle loop). Test `tail1`: 8 s speech + 2 s tail on the approved live setting (L40S, 3 steps, tiny decoder).
- Owner approved (4 Dec, explicit): the runner may use the LiveKit key that already exists in `/opt/stack`.
  `server/livekit_key.sh` reads it (read-only, nothing in `/opt/stack` changes) and saves it to
  `~ghrunner/avatar-secrets/livekit.env` (0600). It prints lengths and one read-only check (ListRooms), never the value.
- LiveKit key copy done (run 47366062416, measured): found in the `--config` file, saved 0600, ListRooms check HTTP 200,
  stack containers untouched. Step 2 goes straight to LiveKit.
- Speech → idle join fixed (test `tail1`, run 47365775380, measured): 760 ms per chunk on L40S (1.32x), $0.10. With 2 s
  of generated silence after the speech, the frame 0.38 s into the tail is closest to loop frame 110 (mean pixel
  difference 1.96, against 5.9–7.6 for a jump to loop frame 0). Join = land on the closest loop frame + 0.3 s fade: no
  ghosting in the frame strip. Test page now uses `speech2.mp4` with this join (loop is moved while hidden).
- Step 2a (dispatched): `server/gw/gw.py` = gateway, standard library only, own container `avatar-gw` (python:3.12-alpine,
  256 MB cap) started by `server/gw_up.sh`. It joins the docker network of `stack-caddy-1` so the existing Caddy can
  proxy `/api/*` to it by name (no stack container changed). `/api/join` gives a room + subscribe-only token;
  `/api/speak` sends a 5-minute publish-only token to the Modal worker (URL from `~/avatar-secrets/worker.url`, not set
  yet → 503) with a cap of 40 speaks per hour. `site/live.html` joins the room with livekit-client 2.5.7 and shows the
  published video over the idle loop. The LiveKit key never leaves the server.
- Run 47367928895 (measured): `stack-caddy-1` is on the HOST network, so the first gateway start listened on
  0.0.0.0:8787 of the host and Caddy could not find `avatar-gw` by name (/api gave no JSON). Fixed in the next commit:
  the gateway binds 127.0.0.1:8787 only and Caddy proxies to 127.0.0.1:8787.
- Gateway live (run 47368190122, measured): listens on 127.0.0.1:8787 only; `/api/health` and `/api/join` answer through
  Caddy; stack containers untouched.
- `avatar-hybrid/modal_live.py` = deployed Modal app `avatar-live` (CPU only for now): web endpoint `speak` takes a
  publish-only token and spawns `speak_clip`, which joins the fixed LiveKit address and plays `speech2.mp4` as real-time
  tracks (livekit 1.3.0), then sends a `land` data message so the page fades to the matching idle-loop frame.
  Workflow job `live` (`jobs: ["livedeploy"]`) runs `modal deploy`.
- Step 2a works end to end (run 47368814104, measured from the server): Modal endpoint
  `https://enaraai--avatar-live-speak.us-east.modal.run` (in `run.json` `server.worker_url`). Speak request → teacher
  publishing video + audio in the LiveKit room: 11.4 s cold, 3.7 s warm (endpoint answer 3.9 s cold / 0.8 s warm); on air
  9.3–9.5 s for the 8.5 s clip. The delay is container start + clip decode + joining the room from US-east for every
  sentence; the real worker should stay in the room. Test page: `https://avatar.84-13-140-120.sslip.io/live.html`
  (not opened in a browser by this session; the owner checks it).
- Step 2b (owner: "start doing that"): `modal_live.py` class `Teacher` on one L40S (max 1 container, sleeps after 120 s
  idle). The model stays loaded in AURA's venv as a child process (approved setting: 3 steps, tiny decoder, text
  encoder off the card, expr3) and writes raw frames to a pipe; the parent publishes them to LiveKit as they arrive,
  with the speech audio. Test sentence = 8 s of the demo audio + 0.75 s silent tail, then the `land` message.
  Endpoint `speak` with `clip: "live"` uses it; `live.html` has a second button; `server/live_test.sh` checks cold + warm.
- **Step 2b works (run 47371441685, measured from the server):** the real model streams live over LiveKit. Cold (GPU
  asleep) 92.9 s from the speak request to the teacher publishing; warm 3.9 s. Worker log for the warm call: first
  generated frame 0.95 s after the request reached the worker, LiveKit join 1.62 s, playback start 2.27 s; 138 frames
  sent, 0 late frames; chunk times 679–877 ms (under the 1,000 ms budget, pipe copy included). Biggest remaining
  delays: joining the room per sentence and the cold start. The owner has not yet confirmed how it looks in a browser.
- **cond2 result (run 47357039860, measured; $6.00, 900 steps):** sync / identity: default 0.221 / 0.866, serious
  0.216 / 0.848, question 0.222 / 0.789, soft smile 0.207 / 0.792, big smile 0.193 / 0.779, timeline 0.214 / 0.831.
  In the frame grid the two smiles are clearly different from default (teeth showing, cheeks lifted); question shows
  slightly raised brows; serious is close to default. Teeth sometimes greenish in serious / question. Comparison video:
  scratchpad `cond2/cond2_compare.mp4`. LoRA at `/work/aura_ft/cond2/lora.safetensors`.
- Owner (after seeing both results): put cond2 on the live worker with expression buttons, then plan what else to
  improve in the avatar technology. Live worker now loads `cond2`; all five prompts are encoded once at start; the page
  sends `clip: "live:<expr>"` (default / soft / smile / brows / serious).
- cond2 expressions live (runs 47376958828 deploy, 47377153882 test, measured from the server): default cold 100.3 s,
  big smile warm 3.1 s from the speak request to the teacher publishing. Page `live.html` has five expression buttons.
  Not yet seen in a browser by this session. Next: owner wants a list of what else to improve in the avatar technology.
- Owner on the live page: "the shape of his eyes and mouth changes in the idle state". Cause (my reading): the idle
  loop was generated with expr3 while live speech now uses cond2, and the landing frame was measured on expr3 speech.
  Fix dispatched: new idle clip `idle_c2` and a reference speech `tail_c2`, both with cond2 on the live setting.
- Owner: "start training on MEAD" (real actors, 8 emotions, 3 intensity levels) to make expressions strong and alive.
  Step 1 (dispatched, CPU only): `ds_fetch` got a `search` job type; looking for a reachable copy of the MEAD videos
  on the Hub (the official release is on Google Drive; `luel/emofi-mead` has no raw video).
- MEAD copies found on the Hub (measured, listing only): `jordantencent/my_MEAD` = raw MEAD, one tar per actor
  (64 tars, 412 GB, not gated); `NoahMartinezXiang/2020_MEAD` = one 13.6 GB zip (content unknown);
  `EngineeringAI-LAB/3DTalkingDataset` has a curated 1.67 GB MEAD video tar (1,939 clips). `ds_fetch` got `untar`
  (keep only matching members, drop the archive). First fetch: one actor (`video_19.tar` 5.1 GB + `audio_19.tar`),
  front camera only, to `/work/datasets/mead`, to learn the layout before fetching more.
- Idle loop rebuilt with cond2 (run 47391731407, measured): idle identity 0.867 (old expr3 idle: 0.794), speech with
  cond2 0.865 → the idle face and the speaking face now match. New loop = frames 40–202 of `idle_c2` (10.1 s, wrap
  blended over 8 frames). Speech end (frame 131) is closest to the loop start (difference 2.85), so `LAND_S = 0.5`.
  Site `idle.mp4` and `speech2.mp4` replaced with the cond2 versions; live worker redeployed.
- MEAD layout (run 47392488725, measured): `/work/datasets/mead/video_19/video/front/<emotion>/level_<1-3>/NNN.mp4`
  (663 front clips for one actor; emotions angry, contempt, disgusted, fear, happy, sad, surprised ×3 levels + neutral),
  audio in `/work/datasets/mead/audio_19/audio/<emotion>/level_N/NNN.m4a`.
- MEAD actor 19 probed (run 47393164611, measured): 663 front clips, 45.8 min, 1920x1080 30 fps with audio; median
  3.8 s, 196 clips of 4.9 s or longer. Expressions are strong and real (contact sheet seen). Square crop `1080:1080:440:0`.
- Trainer change for **cond3**: each clip can carry its own reference image (`ref`); `au_train` expands a `mead` source
  into one clip per file (5 s or longer, centred window, the actor's neutral first frame as reference, prompt =
  "A man is talking to the camera. He is slightly / clearly / extremely <emotion>: …"). Teacher clips of cond2 are kept
  (saved under `run.json` `autrain_full.sources_teacher`). Smoke test first (20 steps, one 6 s eval), then the full run.
- cond3 smoke test passed (run 47394588773, measured, $0.87): 92 MEAD clips found (happy 26, surprised 23, sad 18,
  angry 15, neutral 10), 4.77 s per step, 35.1 GB. Full **cond3** dispatched: 92 MEAD + cond2's 43 teacher clips,
  1,500 steps on one H100 (about 2 h, about $8 estimate), 9 evals of 12 s on the teacher's face (default, neutral,
  happy 1 / 3, surprised 3, sad 2, angry 2, old smile, old serious).
- Owner: sad and angry are NOT important. cond3 (already running with them, 33 of 135 clips) is left to finish; from the
  next round on, drop sad / angry and spend those clips on happy, surprised and neutral (more actors).
- Owner confirmed the five teacher expressions: (1) encouragement, (2) amazement / praise, (3) focus / seriousness,
  (4) question / curiosity, (5) empathy (no sadness). Planned mapping from MEAD for cond4 (my proposal): encouragement
  = happy 1–2; praise = happy 3 + surprised 2–3; curiosity = surprised 1; focus = neutral + angry 1 + the teacher's own
  serious clips; empathy = sad 1. Fetching six more actors (m3, m5, m7, m9, 22, 24; front camera, those folders only).
- Owner: "stop cond3, redo it with the faster method and adopt it from now on". Run 47397104673 cancelled (the
  workflow's always-step stops the Modal app). **Adopted training method:** no gradient checkpointing (`extra.ckpt:
  false`), a LoRA saved every 500 steps (`lora_<step>.safetensors`), short preview clips spawned on a second GPU at each
  save while training continues (`extra.previews`, videos at `/work/whole/au_<tag>_s<step>_<name>.mp4`). cond3 labels
  are now the five teacher expressions (prompts in `run.json` `cond3_plan.prompts`). Smoke test of the new settings
  dispatched (20 steps, save at 10, one preview).
- Six more MEAD actors on the volume (run 47400563961, measured, $0.02): m3 280, m5 277, m7 279, m9 244, 22 279, 24 276
  front clips (happy, surprised, neutral, sad 1, angry 1) under `/work/datasets/mead/video_<id>/video/front/`.
  Probing their framing and durations before using them.
- Smoke test of "no gradient checkpointing" on H100 (run 47401151058, measured, $0.44): **out of memory** (80 GB is not
  enough without checkpointing; with it the peak is 35 GB). Next smoke test: the same on B200 (about 180 GB, $6.25/h),
  no final eval (previews at the mid-run save still run on H100).
- Faster method works on **B200** (run 47403503776, measured, $0.75): 3.09 s per step (H100 with checkpointing: 4.77 →
  1.54x faster), peak 130.9 GB, mid-run save + preview clip worked. Cost per step about the same as H100
  ($0.0054 vs $0.0052). **Adopted: train on B200, no checkpointing, save + previews every 500 steps.**
- Full cond3 dispatched (run 47404930059): 56 teacher clips + 70 MEAD clips of actor 19 labelled with the five teacher expressions,
  1,500 steps (about 80 min, about $9 estimate), previews (encouragement, praise, curiosity) at 500 and 1,000.
  The six new actors are kept for cond4 (their probe was still running).
- cond3 preview at step 500 (run 47411308087 scored them, measured): sync / identity: encouragement 0.217 / 0.765,
  praise 0.229 / 0.738, curiosity 0.251 / 0.800. Frame grid: clear natural smile for encouragement, open smile with
  raised brows for praise, curiosity mild; the expression changes during the sentence (not a fixed mask); the face
  still looks like the teacher, teeth white. Identity score is lower than cond2's default (0.866). Training continues
  to 1,500.
- **cond3 final (run 47404930059, measured; training $7.88, whole run $8.41; 2.42 s per step on B200, 131 GB, 126
  clips, val 0.0506 → 0.0437):** sync / identity on 12 s: default 0.199 / 0.779, encouragement 0.193 / 0.751, praise
  0.186 / 0.702, curiosity 0.204 / 0.780, focus 0.197 / 0.827, empathy 0.210 / 0.800, old smile 0.187 / 0.741.
  Worse than the step-500 preview on both numbers (8 s clips there: sync 0.217–0.251, identity 0.738–0.800) and the
  default identity fell from cond2's 0.866 to 0.779 → looks over-trained (identity drift). Expressions in the grid:
  encouragement and praise clear; curiosity, focus and empathy close to default. Dispatched: the 500 and 1,000
  checkpoints on the live setting (L40S, 12 s; default, encouragement, praise) to pick the best checkpoint.
- cond3 checkpoints on the live setting (run 47417973957, measured, $0.27, 12 s, about 757 ms per chunk on L40S):
  sync / identity: step 500 default 0.209 / 0.787, encouragement 0.174 / 0.758, praise 0.186 / 0.728; step 1,000
  default 0.178 / 0.809, encouragement 0.192 / 0.773, praise 0.208 / 0.651. No clear winner (differences are within
  the run-to-run noise of about 0.02–0.03); the default-identity drop against cond2 (0.866) is already there at step
  500, so it comes from the MEAD data (one actor), not from training too long. Choosing step 500 for the live page so
  the owner can judge by eye; idle loop being regenerated with the same LoRA.
- Live page switched to cond3 step 500 (run 47419411799 made the idle clip): worker loads
  `/work/aura_ft/cond3/lora_500.safetensors` with the five teacher prompts (enc / praise / curious / focus / empathy),
  new idle loop (9.0 s; wrap difference 4.53, worse than cond2's 2.18 because the head moves more), `LAND_S = 5.875`.
- cond3 live test (run 47420500404, measured from the server): praise warm 3.5 s, default cold 99.5 s.
- Six new actors probed (run 47401771210, measured): all men, framing centred like actor 19; clips of 4.9 s or longer:
  m3 21, m5 79, m7 52, m9 31, 22 98, 24 99. Contact sheet seen (crop x 400–440).
- Owner: "start 4". **cond4 dispatched**: seven MEAD actors + 56 teacher clips, 1,500 steps on B200, previews (enc,
  praise, curious, focus) at 500 and 1,000, final evals on the live setting (L40S, 12 s). Only level 1 of sad / angry
  exists on the volume for the six new actors, so empathy and focus stay on level 1.
- cond4 preview at step 500 (scored by run 47429421336, measured, 8 s clips): sync / identity: encouragement 0.195 /
  0.796, praise 0.201 / 0.779, curiosity 0.221 / 0.826, focus 0.235 / 0.844. Against cond3 at step 500 (0.765 / 0.738 /
  0.800): identity up by about 0.03–0.04, head steadier (yaw range about 6° against 18°). Grid: encouragement and
  praise smile (milder than cond3), focus has no smile, curiosity close to focus. Training continues to 1,500.
- Owner wants the expressions stronger. Test dispatched (no extra training): cond4 step-500 LoRA applied at strength
  1.4 and 1.8 (`lora_scale`) for encouragement, praise and curiosity on the live setting, 8 s each.
- My doubts told to the owner: (1) expression may be lost in the teacher → student transfer (never checked the teacher
  with the LoRA), (2) decisions rest on one sentence / one run (noise about 0.03), (3) curiosity, focus and empathy do
  not exist in MEAD by name, (4) nobody has confirmed the live page in a browser. Owner: "do the big-model test now".
  Dispatched (`auteacher`, 5 clips of 5 s, praise prompt): teacher without / with cond4 step-500 LoRA, text guidance
  4.5 / none; teacher runner got per-job `guide` and `lora`.
- LoRA strength test on cond4 step 500 (run 47430861170, measured, $0.27, 8 s, live setting): sync / identity at
  strength 1.4: encouragement 0.175 / 0.700, praise 0.165 / 0.673, curiosity 0.218 / 0.727; at 1.8: 0.169 / 0.676,
  0.144 / 0.623, 0.184 / 0.639 (strength 1.0: 0.195 / 0.796, 0.201 / 0.779, 0.221 / 0.826). Expression gets clearly
  stronger (raised brows, wider smile) but the face changes (head shape, brows, odd lower teeth at 1.8) and lip sync
  drops. Not a usable route above about 1.2.
- Owner asked to think about Seedance (ByteDance, API only). My view given: not usable live (not real time; about
  $0.15–0.30 per video second from third-party listings, unverified), but usable as the "actor" that generates
  expressive clips of OUR teacher for training. Needs an API key added by the owner as a secret; not started.
- **Big-model test (run 47431433983, measured, $0.63, 5 s clips, praise prompt, frame grid seen):**
  teacher without LoRA + text guidance 4.5 = strong praise expression AND the teacher's own face;
  teacher without LoRA, no guidance = neutral (prompt ignored);
  teacher + cond4 + guidance 4.5 = very strong expression but a visibly different face;
  teacher + cond4, no guidance = smile present, face drifted; teacher + cond4, default prompt, no guidance = neutral,
  face drifted. **Conclusion: expression strength comes from text guidance, which the live student does not have; the
  MEAD LoRA buys prompt-following without guidance at the price of identity drift. The right data is the guided
  teacher's own output on the teacher's face (what cond1 / cond2 used), at larger scale and with stronger prompts.**

## 4 Dec — owner: "let's look for another model, with specs that fit us better"
- Owner questions before this: "do 150 clips solve the problem?" (my answer: no, a bet; proposed a 20-clip one-expression smoke test first, ~$5 est.) and "why not the big model on live?" (teacher = 84 s per 5 s clip on H100, bidirectional, not streamable; options: teacher offline for prepared lesson content + student for replies; or try text guidance on the student, ~2x slower).
- Specs written for the search: live on ONE cheap GPU (target <= $1 per student-hour), expression controllable per sentence, teacher's own face from a photo, open weights self-hosted, idle + listening, Arabic lip sync.
- Web search (4 Dec) + READMEs read:
  - **AVTR-1** (avaturn-live/avtr-1, weights on HF): flow-matching autoregressive motion model + LivePortrait-type renderer (ONNX from digital-avatar/ditto-talkinghead), TensorRT, 512x512, 25 fps, 5-frame chunks. Authors' table: L40 84 ms per chunk (2.4x), A100 2.2x, L4 202 ms (0.99x). Speech + active listening + idle built in; custom avatar by reference frame. No text / emotion input seen in the README (expression follows the audio): unverified. Was on the 3 Dec "step 0" list and never tested.
  - **LiveTalk 1.3B** (GAIR-NLP): Wan 1.3B distilled, 4 steps, 16 fps, text + image + audio, 24.8 fps claimed, 20 GB; released script is not streaming. Same family as AURA 1.3B, so likely the same weak-prompt limit (not tested).
  - AURA 5B already measured here at 0.34x on H200. DyStream / AvatarForcing: weights status not verified.
- Proposed to the owner: smoke test AVTR-1 on the teacher photo + same audio on one GPU (needs his OK for the third-party code). Not started.

## 4 Dec — AVTR-1 smoke test (owner: "start the AVTR-1 test")
- Code read (avaturn-live/avtr-1 @ `eb1e5a89ed7bec3debe712b090efd676b3a420bd`): pixi project, lock file version 7 (torch 2.7.1+cu128, tensorrt 10.11.0.33, onnxruntime-gpu 1.26.0, Python 3.12). Audio (HuBERT, 16 kHz) -> motion in 5-frame chunks with 5 frames (200 ms) of look-ahead -> LivePortrait warp + decoder on a 512 face crop -> pasted back on the full source photo. RGB portrait = background kept (no matting). The portrait is resized to `out_size` without keeping the aspect, so `out_size` must equal the image size.
- **Runtime knobs per chunk (no rebuild):** `cfg_self_audio` (2.0), `cfg_other_audio` (2.0), `cfg_kp` (3.0), `noise_alpha`, `noise_trunc_z`. No text / emotion input. Second audio input = the other speaker (listening).
- `modal_hybrid.py`: group `"av": {"avtr"}` (+ `avtr` in `"lp"` for scoring); image `_av` (pixi installer unpinned: the lock needs a recent pixi and the release list is not reachable from here; `pixi install --frozen -e renderer` with `CONDA_OVERRIDE_CUDA=12.8`); `AV_RUNNER` (one pipeline load, every job chunk by chunk with cuda sync timing, portrait from our file); `av_fetch()` (CPU, storage `/work/avtr1/dl`); `av_run(image, jobs, rebuild)` (engines built once per GPU type into `/work/avtr1/<GPU>`, marker `engines_ok.txt`; videos `/work/whole/av_<name>.mp4`; returns build time, per-job first / median / max chunk ms, real-time factor = 200 ms / median); stage `avtr` (fetch -> run -> `whole_score` on the speech clips).
- `run.json`: jobs `avtr`, `billing`; `avtr` = one L40S, `teacher_m2_portrait_sq.png` (848x848), speech 8 s from 0.5 s of the demo audio + 5 s silence.
- **AVTR-1 run 47435247232 ($0.003):** image built fine (pixi + lock OK), but the download stopped: `avaturn-live/avtr-1` is a **gated** HF repo (401 GatedRepoError; the Ditto ONNX files came down, 839 MB in `/work/avtr1/dl`). No GPU started. Needs from the owner: accept the terms on the model page with his HF account + add a read token as GitHub Actions secret `HF_TOKEN`. Wired: workflow `run` job env `HF_TOKEN`, `AV_HF` secret on `av_fetch` / `av_run` only; `av_fetch` returns rc 2 with a clear message if the token is missing. `run.json` still has jobs `avtr`, `billing`: dispatch only after the secret exists.

## 4 Dec — cond4 final (run 47421554588, $10.52 est. list prices, 1,500 steps, B200 2.42 s/step, 354 clips)
- Live setting (L40S, 3 steps, tiny decoder), 12 s, sync / identity: default 0.193 / 0.805, enc 0.190 / 0.785, praise 0.178 / 0.719, curious 0.195 / 0.778, focus 0.174 / 0.837, empathy 0.197 / 0.814. Chunk 757–763 ms. Head yaw range 10–16 deg.
- Against cond3 final: identity slightly higher (default 0.805 vs 0.779), sync about the same or lower, praise still drops identity to 0.72. Same conclusion as the teacher test: MEAD LoRAs move the face away from the teacher. Recorded only; not put on the live page and not built on.
- **AVTR-1 smoke RESULT (run 47437144218, $0.39 est. list prices; owner added `HF_TOKEN`):** one L40S, 848x848, 25 fps.
  - Speed (measured): **68.0 ms per 5-frame chunk (200 ms of video) = 2.94x real time**, max 69.7 ms, flat over 40 chunks; first chunk 473 ms; pipeline load 5.9 s; TensorRT engine build 481 s (once per GPU type, kept in `/work/avtr1/L40S`). Look-ahead 5 frames (200 ms). Downloads 2.7 GB.
  - Speech 8 s: **sync 0.233** (offset 2), **identity 0.920**, yaw / pitch / roll range 8.5 / 6.7 / 2.3 deg, jitter 0.92. For reference on the live AURA setting: cond2 default 0.221 / 0.866, cond4 default 0.193 / 0.805.
  - Seen in the frames: the teacher's own face, sharp, blinks, calm small head motion, mouth opens clearly; idle 5 s = small natural motion, mouth closed, same face (same model for speech and idle). Shoulders / jacket do not move (face region pasted on the photo). Expression: neutral throughout; no smile or brow acting on this audio.
  - Files: `/work/whole/av_sp.mp4`, `av_idle.mp4`; local `scratchpad/avtr2/`.
- Second AVTR-1 run dispatched (same L40S, engines cached): `cfg_self_audio` 3.5 and 5.0 on the same speech, fusha three-tone speech `/work/tts/ar3.wav` (default and 3.5), and a listening clip.
- **AVTR-1 second run RESULT (run 47438969284, $0.064 est.):** L40S, engines cached (load 4.4 s), 67.2–67.6 ms per chunk in every job (2.96x), first chunk ~100 ms once warm.
  - Audio guidance on the same English speech, sync / identity / yaw range: 2.0 (default) 0.233 / 0.920 / 8.5 deg; **3.5** 0.157 / 0.920 / 12.2; **5.0** 0.155 / 0.914 / 22.7. So more guidance = more head motion and LOWER sync; no visible gain in expression. Keep the default 2.0.
  - Fusha three tones (`/work/tts/ar3.wav`, 14 s): default **sync 0.185, identity 0.933**, yaw 6.6 deg; with 3.5: 0.167 / 0.925 / 18.8. (AURA on Arabic earlier: 0.171.) Face stays neutral across happy / serious / question tones.
  - Listening (6 s, demo audio as the other speaker): mouth closed, identity 0.94, very still (yaw 3.1 deg), blinks.
  - Reading: AVTR-1 wins on speed, identity, sync and idle, but has no expression control: not from the voice tone, not from guidance. Next lever = edit the motion (LivePortrait expression keypoints) between the motion model and the renderer: smile / brows offsets per sentence, live and free. Not started.

## 4 Dec — AVTR-1 expression test (owner: "start the expression test")
- Found in the code: the motion model predicts the head rotation + only a subset of the 21x3 LivePortrait expression keypoints (`LIPSYNC_COORDS`); every other expression coordinate stays at the source photo's value. So an expression = an offset on those keypoints, added in `motion_stitch._build_x_d_delta` after the mouth motion is spliced in. Live, no training, costs nothing per frame.
- `AV_RUNNER`: patches `_build_x_d_delta` (adds `EX["d"]`); job option `expr` = `{"smile": x, "brow": y, "mead": {"<emotion>/level_<n>": k}}`. `slider()` = LivePortrait's hand-made smile / eyebrow offsets. `mead_dirs()` = per actor, mean canonical expression (`exp @ R^T`, 3 clips x 6 frames) of an emotion minus the same actor's neutral, averaged over the MEAD actors on the volume; cached in `/work/avtr1/expr_dirs.json`; norms returned in `dirs`.
- `run.json` avtr jobs: smile 0.8; smile 1.3 + brow 12; MEAD happy level 3 x1.0 and x1.5; surprised level 3; sad level 1; angry level 1. Same 8 s speech, one L40S.
- **Expression test RESULT (run 47440495133, $0.113 est.): it works.** No training, same speed (offset is one tensor add). MEAD direction norms (7 actors): happy3 0.028, surprised3 0.029, angry1 0.013, sad1 0.011; source expression norm 0.083.
  - Same 8 s speech, sync / identity (baseline no expression: 0.233 / 0.920): smile 0.8 **0.162 / 0.875**; smile 1.3 + brow 12 0.115 / 0.743; MEAD happy3 x1.0 0.135 / 0.830; happy3 x1.5 0.091 / 0.767; surprised3 0.154 / 0.851; sad1 0.180 / 0.884; angry1 0.210 / 0.899.
  - Seen in the frames (`scratchpad/avtr4/grid.jpg`): every expression is clearly visible and reads correctly on the teacher's own face: smile with teeth and lifted cheeks, surprised = wide eyes + raised brows, sad1 = inner brows up (reads as concern / empathy), angry1 = lowered brows (reads as focus / serious). Smile 1.3 and happy x1.5 are too much (eyes squeezed shut, grin).
  - Cost: sync drops with the smile strength, because a constant offset keeps the mouth corners / teeth in the smile shape and the lips never fully close. The identity number also drops with a smile (a smiling face scores lower against a neutral photo); by eye it stays the same person.
  - Next: (1) keep the offset off the lip-closing coordinates or scale it down on the mouth so the lips still close (recover sync), (2) ramp the offset in / out over ~0.3 s instead of a step, (3) map the five teacher expressions: enc = smile ~0.5, praise = happy + a little surprised, curious = surprised ~0.5, focus = angry1 ~0.8, empathy = sad1 ~1.0, (4) put it on the live path.

## 4 Dec — AVTR-1 expression, round 2 (owner: "go, start")
- `AV_RUNNER`: offsets are now a per-frame timeline (`tl` = [[seconds, expr], ...]; `expr` = one entry at 0), smoothed 30% per frame (~0.3 s to settle). `gate` = share of the MOUTH offset (keypoints 6, 12, 14, 17, 19, 20) kept when the model wants the mouth closed, driven by the model's own jaw-opening value (kp 19 y) against a range calibrated on a plain run (`calib: true` job; sign checked against audio loudness). `no19` = never offset kp 19. `av_run`: `tl_auto` = one expression per sentence, cut at the longest pauses (ffmpeg silencedetect). Stage: `presets` in `run.json` (`preset` / `tl_auto` names).
- Presets: enc = smile 0.5; praise = happy3 0.7 + surprised3 0.3; curious = surprised3 0.6; focus = angry1 0.9; empathy = sad1 1.0.
- Jobs: baseline + calibration; smile 0.6 raw / gate 0.3 / gate 0; happy 0.7 raw / no19 / gate 0.3 + no19; the five presets with gate 0.3 + no19; fusha three-tone clip with praise -> focus -> curious.
- **Round 2 RESULT (run 47443151802, $0.117 est.).** Calibration: jaw opening (kp 19 y) closed -0.0165, open 0.0074, source -0.0152, correlation with loudness +0.21. Speed unchanged.
  - Sync / identity, same 8 s speech: base (no expression) **0.175 / 0.927**; smile 0.6 raw 0.183 / 0.895, gate 0.3 0.169 / 0.915, gate 0 0.167 / 0.909; happy 0.7 raw 0.177 / 0.866, no19 0.203 / 0.865, gate 0.3 + no19 0.179 / 0.879. Presets (gate 0.3 + no19): enc 0.200 / 0.919, praise 0.165 / 0.849, curious 0.153 / 0.882, focus 0.164 / 0.905, empathy 0.193 / 0.896. Fusha timeline clip 0.165 / 0.871.
  - **Correction of my earlier reading:** the same plain clip scored 0.233 in the first run and 0.175 now (the model is stochastic). So on an 8 s clip the sync number moves by about +-0.03 between runs, and the "expression lowers sync" claim from round 1 is not supported: raw smile 0.6 (0.183) is not below the base (0.175). The gate shows no measurable gain. Decisions on sync need longer clips and several seeds.
  - Seen (`scratchpad/avtr5/grid.jpg`): the five presets read correctly and are milder / more natural than round 1: enc = light smile, praise = wider smile, curious = raised brows, focus = lowered brows, empathy = inner brows up. Identity by eye unchanged.
  - Bug: `tl_auto` cut the fusha clip at 8.4 s and 9.37 s (picked pauses inside the last part, not the sentence joins), so "focus" lasted 1 s. Use the TTS timeline file instead of silence detection.

## 4 Dec — AVTR-1 on the live path (owner nudged "ha"; realism verdict still not given)
- `modal_live.py`: image `av_live` (same first layers as `_av`, + livekit / fastapi), `AV_LIVE_RUNNER` (child in the pixi env: pipeline loaded once from `/work/avtr1/L40S`, expression presets as keypoint offsets with ramp in at 0 and out at the end of speech, gate 0.3 + no jaw offset, I420 frames to the parent per 5-frame chunk), `class TeacherAV` (L40S, scaledown 120 s, max 1 container; 8 s of the demo audio + 0.75 s silence; publishes 848x848 at 25 fps to the owner's LiveKit; `land` message to the idle loop start), endpoint: clip `av` / `av:<enc|praise|curious|focus|empathy>`.
- Site: `av.html` (step 3: six buttons, idle = `idle_av.mp4`), link from `live.html`. `idle_av.mp4` = AVTR-1's own 5 s silence clip cut to a 3.24 s loop (frames 0–80, last 10 blended to frame 0), 848x848, 25 fps.
- `server/av_test.sh` = `site_up.sh` then `live_test.py av` (cold) and `av:praise` (warm).
- Dispatch 1: jobs `livedeploy`. Dispatch 2: `server.action: av_test`.
- **AVTR-1 live RESULT (deploy run 47445378041, server test run 47445573265, worker log run 47445929348).** Measured from the owner's server: cold (GPU asleep) teacher on air **37.5 s** after the request (AURA: 93–100 s); warm **3.04 s**. Worker log (warm, praise): first frame 0.27 s, LiveKit join 1.67 s, playback start 2.33 s, 0 late frames, 219 frames sent, chunks 67–68 ms. Site published: `https://avatar.84-13-140-120.sslip.io/av.html`.
- Open: in the warm test the server saw the `teacher` participant stay about 30 s (expected ~9 s) although the worker finished normally; not explained yet (room list polling or a slow disconnect). Browser look not confirmed by the owner. `run.json` left at jobs `applogs`, server action empty.

## 4 Dec — DECISION: AVTR-1 adopted (owner: "OK, we adopt this now")
- AVTR-1 + keypoint-offset expressions is the live avatar from now on (AURA page stays only for comparison).
- Owner's next question: how to build the rest; "leave the board; there should be graphics that appear while he talks".
- Proposed design (not started): graphics are a web layer on the page, not pixels in the video. One lesson script = list of sentences, each with text, expression preset and an optional graphic cue; the worker sends a data message at the frame where the sentence starts (same channel as `land`), the page shows / hides the graphic. Build order proposed: (1) teacher stays in the room for the whole session with live idle (no loop, no per-sentence join), (2) live fusha TTS, (3) script format + graphics layer, (4) LLM that writes the script, (5) student microphone.

## 5 Dec — owner decisions: graphics are GENERATED ON THE FLY (not prepared per lesson). TTS choice still open.
## 5 Dec — step 1: the teacher stays in the room (session mode)
- `modal_live.py`: child runner got a chunk mode (`{"chunk":1,"expr","reset"}` + 6480 float32 samples -> 5 I420 frames; the motion state is kept, so silence and speech are one stream; the expression target is per chunk and still ramps 30% per frame). `TeacherAV.session(token, room)`: joins once, generates a chunk every 200 ms (silence unless a sentence is running), shows it 0.35 s later (audio block + 5 frames on their own clock), reads commands from `modal.Queue` `avatar-live-cmd` (partition = room), sends `{"t":"say","on":bool}` data messages, leaves after 120 s without a command or 600 s in total. Endpoint: clip `avs` = start the session, `avx[:expr]` = say the sentence, `avx:stop` = leave. The per-sentence `av:` mode is kept.
- Gateway: `avx` commands start no GPU, so they have their own limit (600 / h); the 40 / h cap stays for everything else.
- `av.html` = step 4: starts the session on load, six buttons send `avx`, shows "speech started N s after click", "new session" button when the teacher leaves. No idle loop file is used once the track is on.
- `server/av_session_test.sh` (gateway restart + site + `av_session_test.py`).
- **Session mode RESULT (deploy run 47490306487, server test run 47490385135).** From the owner's server: teacher in the room 31.7 s after the request with the GPU asleep; two sentences accepted while he stayed; left on `avx:stop`. Worker log: LiveKit join 1.99 s, first chunk 2.29 s, on air 29.4 s, **0 late chunks of 147**, slowest chunk 73 ms (budget 200), command picked up **443 ms and 216 ms** after the endpoint received it; + 0.35 s display delay = speech starts about 0.6–0.8 s after the command (estimate; browser number not confirmed). Page: `https://avatar.84-13-140-120.sslip.io/av.html`.
- Cost note: in session mode the GPU is on for the whole session (L40S $1.95/h) even when silent; one L40S has room for about 2–3 sessions (67 ms per 200 ms), not built yet.
- `run.json` left at jobs `applogs`, server action empty.

## 5 Dec — owner's definition of the graphics
- Role: let the student SEE the concept / the lesson / a part of the lesson as a picture in front of him, either on the teacher's own initiative or when the student asks. Generated on the fly (decided earlier). The board is out of scope for now.
- My reading given to the owner: two kinds of visual. (1) Drawn by code (SVG / HTML written by the LLM: diagrams, steps, labelled shapes, charts, equations): about 1–3 s, sharp, correct Arabic text, almost free. (2) Picture from an image model (a realistic heart, a volcano): about 5–15 s, Arabic text inside pictures is unreliable, so labels are drawn by the page on top. The teacher keeps talking while the visual loads. Trigger = the lesson brain (LLM) or the student's request. Blocking decisions still open: which LLM (no Anthropic API spending is a standing rule), which TTS.

## 5 Dec — owner: self-host BOTH the LLM and the TTS ("go, start"). Model search (web, 5 Dec; HF not reachable from this session, GitHub READMEs read)
- **TTS shortlist:**
  - **SILMA TTS v1** (github SILMA-AI/silma-tts, HF silma-ai/silma-tts): 150M, F5-TTS family, Arabic MSA + English, voice cloning from a reference clip (+ its text), tashkeel support (diacritizer inside), `pip install silma-tts`, `SilmaTTS().infer(ref_file, ref_text, gen_text, ...)`, README claims RTF ~0.12 on RTX 4090. Not streaming: one sentence at a time. First to test.
  - NVIDIA Magpie TTS Multilingual 357M (HF nvidia/magpie_tts_multilingual_357m, NeMo): MSA, vendor claims first audio 32–79 ms; five built-in voices, no cloning found.
  - Audar-TTS-V1 Flash (553M) / Turbo (1.64B): Arabic-first, cloning from 5–15 s, 8 expression tags; a third-party test reports 12–15 s per clip on an RTX 5090, so too slow for live as is.
  - Chatterbox multilingual 0.1.7: already run here on L4 (cloned teacher voice).
- **LLM shortlist (Arabic):** Gemma 4 31B Instruct (top open-weights model on Stanford HELM Arabic, May 2026, mean 0.738); Qwen3-8B (best 8B class there); Falcon-H1 Arabic 7B / 34B and Jais 3 (Arabic-native; scores from their makers or blogs). None of the sources test tutoring or SVG writing: needs our own test.
- Not started: asked the owner to approve running SILMA TTS (third-party code).

## Owner requirement (5 Dec): three teaching languages
- The teacher explains in **fusha (MSA), English, and Egyptian Arabic**. This replaces "fusha only" for the avatar teacher.
- Effect on the TTS choice: SILMA TTS v1 states MSA + English only; Egyptian is unknown and must be tested. The TTS smoke test must carry three sentences (fusha, English, Egyptian) in the teacher's voice. If Egyptian fails, test Chatterbox multilingual and Audar on the Egyptian sentence.
- Effect on the LLM test: the lesson test must cover the three languages (Egyptian writing quality is a judged item).
- Still awaiting the owner's approval to run SILMA TTS (third-party code).

## SILMA TTS + Gemma 4 31B first tests (5 Dec, run 47493111289, $0.47 est. in total)
Owner approved both ("ابدأ بسلمى وجيم 4"). New stages in `modal_hybrid.py`: `silma` (image `_silma`: `silma-tts==1.0.5`; `silma_run`) and `llm` (image `_llm`: nvidia/cuda 12.9 + `vllm==0.34.0`; `llm_fetch` CPU download to `/work/hf_llm`, `llm_run` serves with vLLM and plays the cases one at a time, streamed). Config blocks `silma` and `llm` in `run.json` (system prompt, JSON schema `expr` / `say` / `visual{title, svg}`, 14 cases in fusha / English / Egyptian).
- **SILMA TTS v1 on L40S (measured, $0.044):** load 45 s, 2.84 GB VRAM. Generation per sentence 0.24–0.70 s for 3.7–22.7 s of audio (RTF 0.02–0.11); nfe 8 = 0.40 s against 0.70 s at nfe 16. Voice cloned from `demo_m2_v2.wav` 0.5–8.0 s + its text. Whisper heard the right words in fusha, English, Egyptian and the mixed sentence, with small slips (the opening "أحسنت" missing in the short fusha clip; "حتت" heard as "حتى"). Speech is slow (22.7 s for a 25-word sentence), `speed` not yet tried. Egyptian accent and voice likeness are for the owner to judge by ear (files in artifact `out-silma`).
- **Gemma 4 31B FP8 (`RedHatAI/gemma-4-31B-it-FP8-dynamic`, 32 GB) on one L40S, vLLM, thinking off (measured, $0.425):** server ready in 270 s; GPU memory 40.8 of 46 GB (no room for the avatar on the same card). First token 0.11–0.18 s, **18.9–19.5 tokens/s**; the spoken sentence complete after 1.5–4.7 s; turns with a drawing 12–29 s in total. 14/14 valid JSON, 14/14 valid expression, 9/9 SVG parse.
  - Reading the answers: language right in all three (Egyptian reads natural); expression choice sensible in every case; one maths slip (half plus a third: "common denominator for five and three"); one grammar slip in fusha ("اثنين").
  - Drawings rendered locally (`sheet.png`): fraction circle 3/4 and right triangle correct; quadratic general form fine; **parabola y = x² − 4 drawn wrong** (vertex on the x axis, point (0, −4) not on the curve); photosynthesis and water cycle crude with overlapping labels.
- Open: speed (19 tokens/s is slow for talk; options: 4-bit QAT build `google/gemma-4-31B-it-qat-w4a16-ct`, speculative decoding, Gemma 4 12B, starting the voice on the first sentence), drawing accuracy (graphs should be plotted by page code from a formula, not free SVG), `speed` for SILMA.

## Existing graphics method in the repo (owner pointed to it, 5 Dec)
- It lives on branch `lms-test-live` (not on this branch, which only holds the avatar folder), from `claude/tutor-lms-visuals4` (22 Nov): `backend/src/services/visualSpec.ts`, `mathVisuals.ts`, `visualCheck.ts`, `avatarVisuals.ts` (+ tests `backend/test/visualSpec.test.ts`, `mathVisuals.test.ts`, `visualCheck.test.ts`, `avatarVisualsClean.test.ts`).
- How it works: the model does NOT write a page. It returns a small JSON description (`VISUAL_SPEC_FORMAT`): `table`, `list`, `steps`, `dialogue`, `timeline`, `svg` (picture only, at most 8 short labels), or maths shapes drawn by code (`numberline`, `fractions`, `shape` in `MATH_SPEC_FORMAT`: the model gives only the numbers, code draws to scale and computes the result). `renderVisualSpec` builds the HTML from fixed templates; `fixSvgLayout` / `svgProblems` / `contentProblems` check every drawing, one redo with the reasons, else a clean text card. Arabic handled (rtl, Arabic digits, equations isolated left-to-right). `isVisualRequest` regex detects a student asking to see something (English + Egyptian).
- **Decision: the avatar graphics layer reuses this method** instead of free SVG. My first Gemma 4 test (free SVG in the answer) did not use it: I had not looked at other branches. Its two findings (slow drawings 12-29 s, wrong parabola) are the problems this method was built for.
- Gap to check: no `graph` (function plot) shape in `MATH_SPEC_FORMAT`; a parabola still goes through free `svg`.
- Next: rerun the Gemma 4 cases with `VISUAL_SPEC_FORMAT`, render with the same TS code (read-only use of that branch), compare speed and correctness.

## Gemma 4 31B with the repo's visual method (5 Dec, run 47496104145, $0.34 est.)
- `llm_run` got a `visual` option: the turn call returns only `expr` + `say`; a second call uses the repo's prompt + `VISUAL_SPEC_FORMAT` + `VISUAL_RULES_EXTRA` (texts copied from `lms-test-live` into `run.json` `llm.visual`). Results rendered locally with the repo's own TS code (bundle in the scratchpad: `parseVisualSpec`, `fixSvgLayout`, `svgProblems`, `contentProblems`, `renderVisualSpec`); the redo step was not run.
- Measured, same 14 cases, one L40S, 19 tokens/s:
  - Spoken turn (expr + say only): 1.4–4.2 s, 26–78 tokens. 14/14 valid; the earlier maths slip did not recur. One bad line: on "draw me the curve" the teacher said "I cannot draw directly" (prompt wording to fix).
  - Visual decision: "none" in 6 cases at 0.53 s each (praise, sad, small answers) — sensible.
  - Code-built kinds are fast and right: table 2.8 s (49 tokens), fractions 3.0 s (53 tokens, drawn to scale by code).
  - Free `svg` kind is still slow and weak: 18.7–37.0 s (347–690 tokens); the parabola y = x² − 4 is again wrong (vertex on the x axis); the check flagged 2 of 6 drawings (label on a line / on a shape), which in production means a redo (another 20–30 s) or the text card.
- Conclusions: (1) the method fixes speed and correctness exactly where code draws; (2) what is missing is more code-drawn kinds: function graph (from a formula), labelled process / cycle (nodes + arrows), labelled parts; (3) LLM speed (19 tokens/s) is still the limit for the spoken turn.

## Code-drawn graph + flow, and LLM speed test (5 Dec, run 47497029555, $0.53 est.)
- New file `avatar-hybrid/visuals/moreVisuals.ts` (same style as `mathVisuals.ts` on lms-test-live, which is untouched): kind `graph` (one or two formulas in x, parsed by a small own parser with no eval, plotted to scale, axis crossings found numerically) and kind `flow` (3–6 numbered steps as a ring or a row, words in an HTML list under it). `MORE_SPEC_FORMAT` is appended to the repo's format text in `run.json` `llm.visual.format`. Stage `llm` now takes `runs` (several models, one L40S each, side by side).
- Measured, same 14 cases, one L40S per model (the 41 GB "used" is vLLM's 0.92 pre-allocation, not the need):
  - **Gemma 4 31B 4-bit QAT (`google/gemma-4-31B-it-qat-w4a16-ct`, 22 GB):** 34.9 tokens/s (FP8 was 19), first token 0.07 s, spoken turn 1.2–3.0 s. Code-drawn visuals 1.6–2.6 s (graph 1.6 s and correct, water cycle as flow 2.6 s, fractions 1.9–2.4 s); free svg still 7–17 s (3 cases). Content right in 14/14; two format glitches (a stray "}" at the end of one sentence; one answer leaked junk text after the sentence inside `say`).
  - **Gemma 4 12B FP8 (`RedHatAI/gemma-4-12B-it-FP8-Dynamic`, 15 GB):** 45 tokens/s, spoken turn 0.9–2.0 s, but 2 serious faults in 14: told a student with the RIGHT answer (5/6) "close, unify the denominators first", and one answer ran away into 1,500 tokens of newlines (34 s). Also addressed the student as a girl without reason. Not good enough as the teacher.
- Picture faults still open: the fractions picture for a wrong answer shows the result (5/6) while the teacher is only hinting; Pythagoras was drawn with the repo's `shape: triangle`, which is isosceles, not right-angled; some turns still go to free svg.
- Tests today: $0.47 + $0.34 + $0.53 = $1.34 (estimate, list prices).

## Cost per student-hour (5 Dec, list prices, L40S $1.95/h)
- Avatar AVTR-1: 68 ms of compute per 200 ms chunk (measured) = 34% of one L40S. One student per card as built today = $1.95/h. Sharing a card between 2–3 sessions is NOT built: $0.98 (2) or $0.65 (3), estimate.
- SILMA TTS: 2.84 GB and 0.24–0.70 s per sentence (measured): fits on the avatar card, about 2–3% of its time; no extra card.
- LLM Gemma 4 31B 4-bit: needs about 22 GB, so its own L40S. One student uses roughly 15–25k output tokens per hour (estimate: 120–180 turns) = about 10 minutes of generation per hour. Dedicated = $1.95/h per student; shared between about 10–20 students with vLLM batching (NOT measured) = $0.10–0.20.
- LiveKit + gateway: on the owner's server, no extra cost. Modal CPU/RAM beside the GPU: cents per hour.
- As built today: about $3.90/h per student. With sharing built and proven: about $0.75–1.20/h (estimate).

## Existing teaching instructions and code in the repo (owner pointed to them, 5 Dec; survey of `lms-test-live`, read-only)
Decision: the avatar brain reuses these instead of my own short prompt. Where things are (paths under `backend/src/services/` unless stated):
- **Prompt assembly** `directTutorModel.ts` `buildTutorRequest`: base ("You are Enara's AI tutor for school students…") + **voice style** (spoken by a video avatar, short spoken sentences, under about 80 words, "never say you cannot show or draw things", `[SHOW]` marker when a visual should open) + `METHOD_GUIDANCE` (avatar passes `socratic`) or the teaching plan + `PROACTIVE_TEACHING` (end with one check question; say clearly right / wrong; name the specific mistake and give a smaller step; after two wrong answers slow down) + `IDENTITY_RULE` (`utils/vendorNeutral.ts`: says it is Enara's AI, names no model or company) + curriculum block + learner block.
- **Per-turn lines for the avatar** `controllers/avatar.controller.ts`: language line ("Reply only in Egyptian Arabic / English / formal Arabic (fusha)…"), visual-on-screen lines, session **opening** (greet in one sentence, under 40 words), **silence nudge** after 22 s.
- **Hidden grading line** `subjectPractice.ts` `SUBJECT_GRADE_LINE`: `[[assess verdict=… relevance=… next=…]]` at the start of every reply.
- **Expression is chosen by code from that verdict, not by the model** `liveExpressive.ts` `cuesForTurn`: opening → warm; nudge → supportive; stuck → concerned then supportive; correct → happy then curious if a new item; wrong / partly → supportive; new item / drawing / ends in "?" → curious; else warm. Stuck detection by regex (English + Arabic + Egyptian). Cue names are Anam's (happy / warm / supportive / curious / concerned). Mapping to our five presets is ours to write: happy → praise, supportive → enc, curious → curious, concerned → empathy, warm → neutral; nothing maps to focus.
- **Teaching plan by code** `pedagogyPolicy.ts` (`selectTeachingPlan`, rule table M1–M10) + `strategyRegistry.ts` (per-method instructions: direct_instruction, socratic_questioning, scaffolding, retrieval_practice, worked_example, formative_feedback, …) + `learningContext.ts` (plan lines, readiness, knowledge-tracing lines). Needs learner records from the LMS database.
- **Stand-in model layer** `deepseekTutor.ts` (built so a non-Claude model behaves): grade first in strict JSON, then a reply call told the verdict and "do not say the answer"; code checks numbers by value (Arabic digits too); `replyProblems` → one regeneration (answer given away, no task at the end, too long for a child, wrong language); cuts the stream if a sentence leaks the answer. Directly relevant to Gemma.
- **Speech** `speechText.ts` (Markdown / LaTeX / maths symbols to spoken words, EN + AR), `sentenceSplitter.ts`, `guardedStream.ts`, `spokenInput.ts` (`SPOKEN_INPUT_RULE`: never mark an error that could be a speech-to-text mishearing), `avatarLanguage.ts` (`detectLanguage`, incl. Franco-Arabic).
- **English lessons only** `languageTeachingContext.ts` + `languageLearningState.ts` (six-step hint ladder) + `teachingQuality.ts` (register by age: child sentences about 8 words, "Not yet / Almost", praise effort not ability).
- Pure (copy-able without the database): avatarLanguage, speechText, sentenceSplitter, guardedStream, spokenInput, subjectPractice, deepseekTutor, pedagogyPolicy + strategyRegistry, the pure functions of liveExpressive, the prompt constants. Tied to the LMS: avatar.controller, learningContext (learner records), tutorHandoff, tutorMessages, learnerSnapshot.
- **Not in the repo:** rules for Egyptian vs fusha teaching beyond the one language line; digits-to-words for TTS; a "focus" expression; a distress / child-safety instruction in the tutor prompt.
- Gap against my tests so far: I let the model pick the expression and wrote my own teaching rules. The repo's way (grade → code picks the cue; `PROACTIVE_TEACHING`; grade-first for weaker models) is what to test Gemma 4 with next.

## The repo's teaching methods (owner pointed to them, 5 Dec; read on `lms-test-live`)
- `backend/src/services/strategyRegistry.ts` (registry `reg-v2`, 638 lines): the **23 methods** of the Enara Teaching Methods Reference Guide (direct_instruction, socratic_questioning, scaffolding, mastery_learning, inquiry_based, problem_based, case_based, project_based, retrieval_practice, spaced_repetition, interleaving, worked_example, elaborative_interrogation, analogy, metacognitive, think_aloud, concept_mapping, differentiated_instruction, adaptive_pathways, formative_feedback, gamification, narrative_contextual, blooms_guided) **+ 5 ENARA techniques** (visual_explanation, error_analysis, guided_practice, independent_practice, prerequisite_remediation). Each entry: `promptInstructions` (the text given to the model), roles (primary / supporting / reinforcement / modifier), `switchWhen`, `conflictsWith`, `minGrade`, `withholdsAnswer`, `givesAnswerLastResort`, `noviceSafe`. `validateComposition` checks a plan (one primary, at most two supporting, no conflicts).
- Selection is by code, per turn, from the learner's records (`pedagogyPolicy.ts` `selectTeachingPlan`, `ped-v2`): teacher-assigned → weak prerequisite → lapsed retention → switch on evidence → misconception type → by mastery (not assessed → formative_feedback; emerging → direct_instruction + worked_example; developing → scaffolding; proficient → mastery_learning or socratic; mastered → retrieval / case / problem). Answer-withholding methods (Socratic, inquiry, problem, case, project) are not used for novices.
- `docs/ENARA_METHODS_AND_CLARITY.md` (14 Nov): method-by-method table of which methods state the rule first (direct instruction, worked example, analogy, visual explanation, prerequisite remediation) and which never do; warns that "ask, don't tell" hurts clarity for beginners.
- For the avatar: the brain gets the selected method's `promptInstructions` in the system prompt (as `planLines` does) + `ONE_TASK_METHOD_LINE`. Until the avatar is linked to the LMS learner records, the method is chosen from the little the session knows (default: not assessed → formative_feedback). The Gemma test must cover several methods, not one generic prompt.

## Second inventory of teaching material on `lms-test-live` (5 Dec; owner asked "are you sure you have everything?")
Answer given: no; the first survey missed a lot. Second survey (read-only; many files known from their top comments only):
- **Lesson content is the big gap.** `data/curricula/eg-national`: 21 files (G4–G6 arabic / math / science / social; G12 nine subjects), all with `objectives: []`, status "unverified" (to be filled only from the official Ministry document). Real content: `data/kids/prea1` (29 English listen-and-do lessons for ages 6–8, 495 words, writer + review briefs with culture / safety rules); `data/outcomes/outcomes.json` (95 English outcomes A1–A2) + `data/assessments/outcomes` (33 English item files); `subjectRuleBank.ts` (16 checked rules: 6 maths, 4 science, 3 Arabic, 3 social, each with a right / wrong pair, English + fusha); `ruleBank.ts` (33 English rules); role-play scene banks (`roleplayScenes.ts`, `roleplaySceneData.ts`, `roleplaySubjectScenes.ts`: 19 English + 15 subject scenes); simulation items `backend/sim/kt/subjects/*.json` (4 subjects x 12 skills x 6 items: Arabic grammar, maths G6–8, physics G8, English). Real school lesson text comes only from teachers' uploads (`curriculumExtraction.ts` → `curriculumRetrieval.ts`), and the live avatar does not use that search (text chat only; from an import check).
- **High relevance, not seen before:** `languageTurnPipeline.ts` (the shared turn pipeline, spoken-style line, `trimChildReply`, bare-praise removal); `lessonPlanner.ts` (lesson shape PPP / TTT / task / listen-and-do and the stage of each turn; "never ask the learner their age"); `rolePlay.ts` / `rolePlayTurn.ts` / `rolePlaySubject.ts` (role-play for every subject; switch off); `kidsPack.ts` (listen-and-do stages; switch off); `errorsToWorkOn.ts` (session opens by re-teaching errors from released assessments); `learnerMemory.ts` ("last time" line, interests, back-after-N-days review); `tutorHandoff.ts` (hints-only assignment rule).
- **Medium:** `kt/*` (Bayesian knowledge tracing, on for one school only), `learnerSignals.ts`, `learnerLanguageProfile.ts`, `groundedRefusal.ts`, `injectionCheck.ts`, `engineV2.ts` (named switches; on lms-test ON: planner2, workOn, sessionMemory, learnerProfile, liveExpressive, avatarSpeaking, kidsSpeaking…; OFF: kidsPack, liveRolePlay, ruleBank, ruleFirst), Arabic grading helpers (`assessment/text/ar.ts`, `grading-engine/rules/spelling.ts` with the Egyptian-colloquial detector).
- **Arabic:** the repo is inconsistent: normal avatar calls say "Reply only in Egyptian Arabic", subject role-play and all banks are fusha, the school chat and grading are fusha only (colloquial counts as an error in graded answers). A known note says the tutor mixed Egyptian, Levantine and MSA forms and needs review by an Egyptian speaker.
- **Safety:** personal-details regex in role-play, kids culture rules, never ask age / goal / interests, kids audio never stored and parent consent pending, injection note (chat only). **No code-level instruction for distress or self-harm**; `SafetyAlert` model exists but "no detector writes these yet".
- **Not in the repo:** the "Enara AI Tutor Teaching Methods Reference Guide" itself (101-page PDF, only cited); several plan docs cited in code.
- **Not checked:** `research/` (3,960 files, listed only: mostly simulation transcripts, rater instructions, experiment reports), `docs/benchmarks` (1,199 files), most doc bodies, and the other 365 branches (only `lms-test-live` was read).

## Other branches checked (5 Dec; all 366 remote branches fetched shallow and compared by path with `lms-test-live`)
129 branches hold files that are not on `lms-test-live`; most are run results, avatar work and design. Teaching-related finds (read-only; via a reading pass, some files only partly read):
- **Mishkat is a grader, not a tutor.** Gen 1 (`claude/tutor-esl6` docs): small scorer for grammar / mechanics / vocabulary (DeBERTa for English, CAMeLBERT for Arabic + hand features), CPU on Modal. Gen 2 "Mishkat 7B" (`claude/tutor-mishkat-7b`): ALLaM-7B-Instruct + LoRA, vLLM on one L40S, 4,096-token context, outputs rubric JSON only; fusha only by design (colloquial = grammar error). Reusable for us: its Modal + vLLM serving pattern (`deploy/modal/mishkat-allam/app.py`), grading of written answers. Not a candidate for the live brain as it is. The name "allam" must never be shown to users (owner, 3 Dec).
- **The tutor brain so far:** Claude Opus, then **DeepSeek-V4.1-Flash on ENARA's own Modal endpoint** (`ep-deepseek-v4-1-flash-1017`). Gemma is not mentioned anywhere. `docs/tutor/DEEPSEEK_MATCH_REPORT.md` / `DEEPSEEK_SPEED_PLAN.md` / `SPEED_AND_DISPLAY_REPORT.md` (`claude/tutor-esl6`): baseline DeepSeek 88% teaching vs Claude 100%, grading line right 14/20; fixes that closed the gap: reasoning off, grade-first (strict JSON) then reply, code checks the answer, few-shot examples from saved Claude replies per turn kind and age, per-reply checks with one regeneration, temperature 0.3 → rules 99.6%, teaching 96%, grading line 98/100. Speed: shared prompt prefix, no grading call for greetings / questions, grading call capped at ~160 tokens, sentence-by-sentence streaming → first words median 1.27 s.
- **Avatar (Anam) test** `docs/tutor/AVATAR_TEST_REPORT.md`: avatar starts speaking median 2.3–2.5 s (tutor's own server time 1.13 s); sentence-by-sentence speaking gave no gain on 2–3 sentence replies; Anam $0.11–0.24 per minute is almost all the cost. Spoken answers graded on the transcript; pronunciation never judged.
- **Pictures:** house style for drawn SVG pictures (`claude/tutor-picture-trial`); 292 of 495 kids' words have approved own pictures. `docs/avatar/ENARA_AVATAR_TECH_DOC.md` (`claude/lms-claude-md`) already says the avatar board reuses `renderVisualSpec` + `mathVisuals` + the checks; known bug: `isolateEquations` runs over `<style>` and breaks CSS in Arabic visuals.
- **Curriculum:** `docs/tutor/CURRICULUM_BOOKS_NEEDED.md` asks the owner for the Egyptian Ministry books (G4–G6 four subjects, G12) — no sign it was fulfilled. Saudi books exist only as OCR for Mishkat grading.
- **Method experiments (simulated learners only):** ESL6: ENARA engine 0.773 vs a plain strong prompt 0.786 on the delayed test (not confirmed better; the plain prompt stated rules far more often). ESL7 / 7b: `reviewFirst` was the best arm (74.1%), not significant; under-9s weakest because long replies clash with the child length rule. What worked: spaced review opening a session, restating the rule after a wrong answer, fewer answer leaks, grade-first with code checks.
- **Owner decisions on file** (`docs/OWNER_MEMORY.md` on `claude/lms-claude-md`): "Arabic product content is fusha (MSA) only"; the tutor teaches all subjects; minors included with a parent-consent record; each item behind its own switch, off by default; plan first and wait for "go"; no Anthropic API spending; voice deferred (Piper temporary). **Conflict to settle with the owner:** today (5 Dec) he said the avatar teacher explains in fusha, English AND Egyptian; the file says fusha only and graded answers treat colloquial as an error.
- `origin/main` and `claude/add-enara-skills`: only `.claude/settings.json` (plugin marketplaces incl. an education-agent-skills one), `ARCHITECTURE.md`, README. Not acted on.
- Still not read: images, `ARCHITECTURE.md` body (has "speaking avatar" and "Voice Architecture" sections), parts of the long reports, `docs/saudi/data`.

## `research/` folder surveyed (5 Dec; `lms-test-live`, 3,960 files; reports read, raw session files only sampled)
- Everything there is from **simulated learners** (AI agents), English lessons for Arabic-speaking (Egyptian) learners. Nothing on teaching fusha / Egyptian Arabic, on children, on visuals, or on tutor models other than Claude.
- Findings that matter for the avatar brain:
  - The project's full engine did **not** clearly beat a plain strong tutor prompt in most studies (paid experiments 2–5: differences inside the noise; ESL4: −0.003). It was confirmed better in ESL3 (+0.151) and ESL5 (+0.152, with five switches: aim at the learner's own error, release the answer after two real misses, open with review, fade known points, ask for one own sentence).
  - The **23-method plan added nothing measurable** (clarity −0.25); Socratic withholding caused the largest clarity loss (−1.83); removing "no rule before the first try" raised clarity (+0.81, suggestive). Endless hint ladders left learners stuck (84 stuck runs, answer never released) until `releaseAfterTwo` (84 → 2).
  - The engine wins on answer protection and on making the learner reason; the plain prompt wins on clarity and recap.
  - Voice replies are shorter (60 words against 86 in chat); no real audio was ever tested there.
- Reusable as they are: the **6-dimension rater rubric** (`config/agent_sim_clarity/RATER_INSTRUCTIONS.md`: overall, clarity, reasoning, answer_protection, hint_progression, recap; 1–5); the **P+ plain tutor prompt** (`config/agent_sim_esl4/PPLUS_PROMPT.txt`); Arabic-L1 learner personas (`src/students/population.ts`); the rule-based learner simulator and the no-API harness (`src/offline/agentSession.ts`, `esl*Study.ts`), where any model can fill the tutor slot. The paid harness is hard-wired to the Anthropic API.
- Consequence for the Gemma test: do not assume "more engine = better". Compare (a) the short voice prompt + `PROACTIVE_TEACHING` + grade-first, against (b) the same + a method plan, and score both with the repo's rubric. Keep: one task per turn, try first, release the answer after two real misses, state the rule for beginners.

- Owner confirmed (5 Dec): **Mishkat is for grading only.** It is not a candidate for the avatar's brain. Open questions still with the owner: fusha vs Egyptian for the avatar (his file says fusha only, today he said fusha + English + Egyptian); Gemma 4 self-hosted vs the existing DeepSeek endpoint as the brain.

## Owner decision (5 Dec): language of the avatar teacher
- The avatar follows the student: it detects what the student speaks (fusha, Egyptian Arabic or English) and answers the same way. **Exception: when the lesson teaches the English language, it speaks English.**
- This replaces "fusha only" for the avatar teacher. (The repo's `avatarLanguage.ts` `detectLanguage` detects Arabic vs English and Franco-Arabic; telling fusha from Egyptian is not in the repo and must be added, e.g. from the colloquial word list in `grading-engine/rules/spelling.ts`.)

## Gemma 4 with the repo's teaching method (5 Dec, run 47501455679, $0.24 list price; DeepSeek side NOT run)
- New stage `cmp` in `avatar-hybrid/modal_hybrid.py` (config block `cmp` in `run.json`): 7 scripted lessons x 3 student lines (fusha, Egyptian, English, one English-language lesson). Python port of `lms-test-live` pieces: grade first as JSON (`GRADE_INSTRUCTION_SHORT`), numbers checked by code, decision note, reply checks + one redo, expression chosen by code from the verdict (`cuesForTurn` mapped to our presets; "empathy" also on discouraged words, which the repo does not have), answer released after two misses (research finding). New here: `detect_lang` (fusha / Egyptian / English by an Egyptian word list; short answers keep the last language) and reply checks for dialect and Markdown.
- Workflow `avatar-hybrid.yml` now passes `TUTOR_LLM_API_KEY` to the `run` job. **The secret is empty on this repo's Actions**, so the DeepSeek endpoint was not called. The owner must add it (never in chat) before the comparison can run. An earlier dispatch (47501349406) failed on a local import bug before any GPU started.
- Gemma 4 31B 4-bit on one L40S, measured: 21/21 turns; grading call median 1.9 s (max 3.7 s); first word of the reply median 2.0 s after the student ends (0.13 s when nothing to grade), max 3.85 s; whole reply median 2.0 s, max 4.0 s; 34 tokens/s; replies 22-80 words (median 45); no draft broke a code check (language, dialect, length, answer kept back, task at the end). Load 249 s.
- Grading: right on all 12 graded turns by reading; the script marks 3 as wrong only because the tutor had moved to a new task after releasing the answer and the fixed student line answered the old one (the tutor noticed and said so). Fixed student lines are a limit of this test.
- Language followed the student in all 21 turns (Egyptian replies in Egyptian, fusha in fusha, English lesson in English even when the student asked in Egyptian).
- Faults seen: wording copied from the code note ("The value is wrong, as 20 is not ..."); in the English lesson the hint "missing the es" and the task "How do you say: He eats an apple?" give the answer away; the grading call adds about 1.9 s before the first word (the repo skips or streams around it; not done here).
- Not done: blind scoring with the 6-dimension rubric (waits for the DeepSeek side), visuals in this flow, a simulated student that reacts.
- DeepSeek endpoint key (owner, 5 Dec): the key is `<MODAL_PROXY_TOKEN_ID>.<MODAL_PROXY_TOKEN_SECRET>` sent as Bearer. Stage `cmp` reads `TUTOR_LLM_API_KEY`, else these two secrets (workflow passes all three); `cmp.skip_own: true` runs the endpoint side only. Run 47503270787: none of the three is set on this repo's Actions, so the endpoint was still not called. Modal workspace has no app or secret named after DeepSeek (names listed only). Waiting for the owner to add the two secrets.

## Gemma 4 against the project's DeepSeek endpoint (5 Dec, run 47503653402 for DeepSeek; Gemma from run 47501455679)
- Same 7 scripted lessons x 3 student lines, same prompt, same grade-first code. The owner gave a one-off endpoint key in chat (he will rotate it); it was passed as a masked `workflow_dispatch` input `tutor_key` (read from the event file, never committed or printed). This session's network cannot reach the endpoint and cannot set Actions secrets.
- Measured, DeepSeek-V4.1-Flash (hardware and cost of that endpoint unknown) against Gemma 4 31B 4-bit on one L40S:
  - turns done 21/21 both; grading call median 0.93 s against 1.9 s; first word median 1.5 s (max 2.4) against 2.0 s (max 3.85); whole reply median 1.2 s against 2.0 s; 156 against 34 tokens/s; words median 40 (max 86) against 45 (max 80); no draft failed a code check on either.
  - Grading slips caught by code: DeepSeek called "س = 7" CORRECT (code overrode it); Gemma called a wrong answer PARTIALLY_CORRECT (code overrode it).
- Blind scoring (one fresh rater agent, tutors labelled A / B in random order, repo rubric + language + warmth; 7 cases, means 1-5): DeepSeek overall 3.86, clarity 3.86, reasoning 3.57, answer protection 3.71, hints 3.57, recap 2.86, language 4.29, warmth 3.86. Gemma overall 3.0, clarity 3.57, reasoning 2.71, answer protection 2.29, hints 3.0, recap 1.57, language 3.57, warmth 2.86. Cases won: DeepSeek 4 (eg_math, en_math, en_sci, enlesson), Gemma 2 (fu_sci, eg_sci), 1 tie (fu_math).
- Notes on reading it: small sample, one rater, fixed student lines. Part of Gemma's loss comes from this branch's code, not the model: the code note "the value is wrong: X is not Y" hands the expected answer to the model, which then said it ("24 square centimetres is not 70 square centimetres"), and the answer release fired after one real attempt in eg_math. Gemma's own faults: gave the answer in the English lesson hint, mechanical wording, weak recap, "لا تقول كده" (not Cairene). DeepSeek's own faults: a science error (new moon described as a thin crescent), "قريب جدًا" for a far answer, fusha grammar slips, one reply of 86 words.
- Not settled: cost per student-hour of the DeepSeek endpoint (its GPU is unknown), a rerun after fixing the two code faults, more cases and a second rater.

## Owner decision (5 Dec): Gemma 4 is the main teacher brain; DeepSeek is the fallback
## Rerun of both with the fixed code (5 Dec, run 47504097908, $0.23 list price for the Gemma card)
- Code fixes before the rerun: the code note no longer carries the expected answer; the leak check also catches the bare number and ignores sentence dots; a question about the task is not counted as a second miss; after a right answer the note asks for one sentence on the rule; a new task must not contain its own answer.
- Measured (Gemma 4 31B 4-bit on one L40S against the DeepSeek endpoint): 21/21 turns both; first word median 2.02 s (max 3.72) against 1.29 s (max 2.58); grading call 1.94 s against 0.81 s; whole reply 1.79 s against 0.94 s; 34 against 147 tokens/s; words median 39 (max 85) against 40 (max 90); one Gemma draft redone by the dialect check, none left failing.
- Blind scoring (one fresh rater agent, new random order; means 1-5): Gemma overall 3.14, clarity 3.29, reasoning 2.71, answer protection 3.29 (was 2.29), hints 3.0, recap 1.29, language 3.71, warmth 3.14. DeepSeek overall 3.43, clarity 3.43, reasoning 3.43, answer protection 3.14, hints 3.57, recap 2.14, language 3.86, warmth 3.57. "Better" picks: DeepSeek 6, Gemma 1 (three of them with equal overall scores).
- Reading it: the gap on overall shrank from 0.86 to 0.29, inside the noise of 7 cases and one rater (the two rating rounds also differ for the same model). Gemma's remaining weak points: no recap at the end (1.29), asks the student to reason less, repeats the same question instead of a smaller step (eg_math), wording copied from the note ("It looks like the value you gave is wrong"), still said "missing the es ending" in the English lesson. Both models guess the cause of a wrong number without evidence.
- Next for Gemma (prompt and code, no training yet): end-of-exchange recap line, a smaller step on the second miss, forbid naming the missing letters, do not guess the cause of a wrong number (ask the student to show the step), skip or stream around the grading call to cut the 1.9 s wait.

## Gemma tuning round 1 (5 Dec, run 47504945350, Gemma only, about $0.23 list price)
- Changes in `_tutor_cmp` (stage `cmp`): grading JSON trimmed to six fields (max 120 tokens); no grading call for a greeting or a clear question (`_nothing_to_grade`, port of the repo's `nothingToGrade`); on a repeat of the same task, "split it and ask only the first small step"; explanations must close with a one-sentence summary and a check question not already answered; code note says "do not guess how they got it"; notes must not be repeated word for word; new reply check for naming the missing letters.
- Measured: 21/21 turns; first word median 1.42 s (was 2.02), max 2.75 s (was 3.72); grading call median 1.3 s (was 1.94), skipped on 6 of 21 turns; whole reply median 2.1 s; replies longer: median 52 words, max 94 (was 39 / 85); no draft failed a code check.
- Blind scoring against the same DeepSeek transcripts as the last round (one fresh rater, new random order; means 1-5): Gemma overall 3.43 (was 3.14), clarity 3.71, reasoning 2.86, answer protection 3.29, hints 3.43, recap 2.14 (was 1.29), language 3.57, warmth 3.14. DeepSeek this round: overall 3.43, reasoning 3.57, answer protection 3.57, warmth 3.71. "Better" picks: Gemma 5, DeepSeek 2. Same caveats: 7 cases, one rater, rounds differ for the same transcripts.
- Still wrong with Gemma: English lesson (overall 2): said "the third person s" (wrong and a giveaway; the letters check only catches the literal suffix), then wrote the answer and said "Wait, I gave you the answer" aloud; in en_sci the check questions contain their answers and one physics statement is wrong ("ice is lighter than the water it displaces"); robotic doubling ("That is not quite right. The value you gave is wrong."); replies got longer.
- Next: English-lesson rules (gap-fill tasks only, never a full correct sentence as the task, no grammar jargon), a check that the new task does not contain its answer, tighter length (about 60 words), then SILMA voice + visuals on the live page.

## Gemma tuning round 2 (5 Dec, run 47505749141, Gemma only, about $0.23 list price): WORSE on the blind score
- Changes: English-lesson rules (gap or fix-the-sentence tasks, no grammar terms, never name the ending) with code checks; a check for correcting itself aloud; "at most 60 words", redo above 80; "say right or wrong once only"; the check question must make them apply or say why.
- Measured: 21/21; first word median 1.43 s (max 2.79); replies median 37 words, max 60 (was 52 / 94); one draft redone and still failing (the English lesson again said "the third person s").
- Blind scoring against the same DeepSeek transcripts (fresh rater, new order): Gemma overall 2.71 (round 1: 3.43), clarity 3.14, reasoning 3.29 (up from 2.86), answer protection 4.29 (up from 3.29), hints 3.0, recap 2.29, language 3.57, warmth 2.57 (down from 3.14). DeepSeek got 3.86 overall this time; picked better in 7 of 7. Rounds are noisy (the same DeepSeek text scored 3.43 and 3.86), but the drop in warmth is real in the text.
- Causes seen in the text: (1) "say right or wrong once only" made it blunt ("إجابتك خاطئة", "That is wrong"); (2) a student QUESTION about the task is graded INCORRECT by the model and the note then says "WRONG", so the tutor tells a confused student that the question is wrong; (3) "split the task" made it grade an answer to the whole task as partly right for skipping the sub-step; (4) a slip "خمسة على خمسة" and a garbled new task in eg_math.
- Decision for round 3: drop the "once only" line; a message that is a question or "I don't understand" is never passed to the reply as WRONG (answer the question, then return to the task); keep the 60-word cap, English-lesson rules and the stronger answer protection; add a warm first sentence after any miss.

## Owner instructions (5 Dec, after the Gemma tuning is finished)
1. **Read the whole repo in detail, file by file** (however long it takes), before more claims about what exists. Example of what was missed: the student's age is set by the school administrator.
2. **Install the project's teaching systems on the avatar in full** (lesson plan, the English-lesson engine, kids pack, rule banks, learner memory and past errors, the 23 methods and their selection), not as a test. "Not enough data for a test" is not a reason to leave them out.
- Status when this was said: none of these is installed on the avatar yet; only a small Python port (grade-first, checks, expression from the verdict) exists in stage `cmp`.

## Gemma tuning round 3 (5 Dec, run 47506509152, Gemma only, about $0.23 list price): best so far
- Changes: a question or "I don't understand" is never passed on as WRONG (`asked`: answer it, then back to the task); warm opening after a miss; "once only" line removed; "split the task" softened to "a new, smaller hint; an answer to the whole task still counts".
- Measured: 21/21; first word median 1.4 s (max 2.78); whole reply median 1.87 s; words median 40, max 72; no draft failed a code check.
- Blind scoring against the same DeepSeek transcripts (fresh rater, new order): Gemma overall 3.57 (rounds 1 / 2: 3.43 / 2.71), clarity 3.43, reasoning 3.43, answer protection 4.29, hints 3.71, recap 2.29, language 3.71, warmth 3.29. DeepSeek this time 3.29 overall, warmth 3.71. Picked better: Gemma 4, DeepSeek 3. Noise between rating rounds is about +-0.3 (the same DeepSeek text scored 3.43, 3.86, 3.29), so read this as "level with DeepSeek", not ahead.
- Left: recap (2.29), warmth below DeepSeek, Egyptian with fusha words ("مظلمة", "بيضيء"), loose science wording in two places, English lesson reused the same verb in the new task and said "blank" aloud.
- This prompt + code state is the current Gemma baseline. Next by the owner's order: read the whole repo in detail, then install the teaching systems in full.
- Owner (5 Dec, later): the teaching systems go on BOTH the avatar and the text chat, connected to the databases (learner memory and the rest). First read the whole repo, then come back with a report before building.

## Full repo read in progress (5 Dec)
- Target: branch `lms-test-live` (7,726 files). 2,974 text files kept (49 MB) and cut into 126 slices of about 400 KB (`docs/avatar/repo-read/slices/sNN.txt`); reader brief in `docs/avatar/repo-read/READER_BRIEF.md`; per-file notes in `docs/avatar/repo-read/sNN.md`. Slices s57-s123 are raw simulation judge / rating packages in `research/` and are NOT being read line by line; images, lock files, `docs/benchmarks` data and raw session files are excluded too.
- Done in full (8 slices): s03, s04, s15, s16, s17, s18, s19, s20 (auth / config / controllers incl. the avatar and tutor controllers, and all of `backend/src/services`). Started and cut off by the account usage limit at about 12:10 Cairo time (partial notes saved): s02, s07-s14, s21, s37-s46. Not started: s00, s01, s05, s06, s22-s36, s47-s56, s124, s125.
- Main findings so far: the repo's own (Anam) avatar route `controllers/avatar.controller.ts` `streamAvatarAnswer` ALREADY runs the shared teaching engine (`prepareLanguageContext(...,'voice')`, `buildTeachingContext({channel:'voice', compact:true})`, learner snapshot, assignment policy, role-play, visuals, transcripts); text chat is `controllers/tutor.controller.ts` `prepareTutorTurn` / `finishTutorTurn`. Both call `services/directTutorModel.ts`. Model swap = env `TUTOR_LLM_PROVIDER=deepseek` + `TUTOR_LLM_ENDPOINT` + `TUTOR_LLM_MODEL` + `TUTOR_LLM_API_KEY` (`services/llmProvider.ts`, OpenAI-compatible), with the `ds*` helper layer in `deepseekTutor.ts`. Nearly every teaching feature is behind `ENARA_ENGINE_V2` names (default off) and school flags on `Institution.features`. Learner data is in MongoDB across about a dozen collections. Age: `resolveTrustedAgeBand` (school setting, `Student.learnerAgeBand`, birth date, `Batch.learnerAgeBand`, `Student.uiMode`), never asked from the learner.

## Repo read finished (light mode) — report written
- Owner asked to spend less: readers used summaries / docs, read fully only teaching files. Notes in docs/avatar/repo-read/.
- Report: docs/avatar/REPO_READ_REPORT.md. Main finding: teaching systems live in `buildTeachingContext` +
  `languageTurnPipeline`, already called by chat and the repo's Anam avatar; our AVTR-1 avatar is outside the backend.
- Waiting for the owner's go on the plan in the report. Nothing built yet.

## Build started after the owner's go (5 Dec)
- Owner: "Go, work on the same branch" (which branch is being confirmed; nothing pushed to lms-test-live).
- Built on a LOCAL branch cut from lms-test-live (cab12c0dd); saved as docs/avatar/patches/0001-avatar-teach-own-model.patch
  (apply with `git am` on lms-test-live):
  1. Switch `avatarTeach` (ENARA_ENGINE_V2, named-only, off by default): the live avatar gets the chat's teaching inputs
     (planner history + verdict, full method text, quick check / listen-and-do / task step / reviews due, textbook line,
     meta.teaching stored on the voice reply). File: backend/src/controllers/avatar.controller.ts, services/engineV2.ts.
  2. llmProvider: TUTOR_LLM_PROVIDER=own (same adapter), fallback endpoint TUTOR_LLM_FALLBACK_ENDPOINT/_MODEL/_API_KEY,
     TUTOR_LLM_PRIMARY_WAIT_MS (8000), TUTOR_LLM_PRIMARY_RETRY_S (60). deploy/lms-test/lib.mjs accepts the new names.
- Checked: tsc clean; llmProvider + new fallback tests 14/14 pass; DB tests could not run here (Mongo download blocked).
- Not done yet: Gemma served as a standing Modal endpoint; our AVTR-1 page calling /api/avatar/query-stream;
  fusha / Egyptian in the engine; load-caps check on voice; turning switches on for the test school.
- Pushed 80413c03b to lms-test-live with the owner's explicit permission (5 Dec). Switches stay off, so no behaviour change until enabled.
- Pushed to lms-test-live: switch `arabicRegister` (fusha / Egyptian reply by code; services/arabicRegister.ts; avatar + chat; off by default). Unit tests pass; DB tests not runnable here.
- Found: lms-test deploys ONLY through a PR with base lms-test-live (LMS E2E -> merge -> lms-deploy.yml). My two direct
  pushes (80413c03b, 8b9bcfc4c) are on the branch but NOT deployed and did not go through E2E. Told the owner.
- On lms-test today these are OFF: teach2 (ruleBank, exampleGuard, feedbackLadder, methodSelect, kidsBand), kidsPack,
  loadCaps, avatarSentences. Prepared (local commit, NOT pushed): docs/avatar/patches/0003-lms-test-switches-on.patch
  turns them on plus avatarTeach and arabicRegister in deploy/lms-test.flags.json and e2e/docker-compose.yml.
  Waiting for the owner: open a PR (needed for deploy) or not.
- PR https://github.com/EnaraAI/enara-staging-alpha/pull/236 (base lms-test-live, head claude/teaching-switches-on): turns the
  teaching switches on for lms-test; owner asked for it. Subscribed to its activity.
- Owner: Gemma runs only while called (chat, avatar, any other call). Added avatar-hybrid/modal_llm.py (Modal app
  "tutor-gemma": vLLM, L40S, min_containers=0, stops 300 s after the last call, proxy-token auth) and workflow job
  `llmdeploy` (deploy + one smoke call). run.json jobs = ["llmdeploy"].
- PR #236 closed (E2E skipped: the suite runs only for head branches claude/lms*, claude/parents*, claude/tutor-lms*,
  claude/tutor-kt-*). Reopened as https://github.com/EnaraAI/enara-staging-alpha/pull/237 from claude/tutor-lms-teaching-on.
  Leftover branch claude/teaching-switches-on could not be deleted from here (API refused): the owner can delete it.
- Run 47517188866: job `llm` deploys tutor-gemma and makes one smoke call (key passed as a masked input).
- Found: our live worker (modal_live.py TeacherAV.session) speaks ONE fixed demo wav; it has no text-to-speech, no
  listening and no brain. Linking it to the backend needs: live TTS in the worker, an "own" avatar provider in the
  backend session start (today it always asks Anam for a token), and the call page speaking LiveKit instead of Anam.
- Owner (5 Dec): STOP all work on our avatar for now; he is updating it to a full body. Do not touch modal_live.py, av.html, the worker, or the backend 'own avatar' link until he says so. Chat + Gemma work continues.
- tutor-gemma deployed (measured, 5 Dec): URL https://enaraai--tutor-gemma-serve.us-east.modal.run (+ /v1), model id
  `gemma-4-31b`, proxy-token auth (401 without it). Cold start about 4 min (151 s + 96 s). Warm: short reply 1 s;
  25-token Egyptian reply 1.25 s whole. Stops 300 s after the last call. Modal answers 303 for requests over 150 s
  (callers must follow redirects; the backend's fetch does).
- PR #237 also carries: lib.mjs accepts modal.run tutor endpoints (f95c3c7ab).
- Backend settings to use it (owner sets the Sensitive keys by hand on Vercel): TUTOR_LLM_PROVIDER=own,
  TUTOR_LLM_ENDPOINT=<URL>/v1, TUTOR_LLM_MODEL=gemma-4-31b, TUTOR_LLM_API_KEY=<proxy id.secret>;
  TUTOR_LLM_FALLBACK_ENDPOINT=<DeepSeek URL>, TUTOR_LLM_FALLBACK_MODEL=deepseek-ai/DeepSeek-V4.1-Flash-1017,
  TUTOR_LLM_FALLBACK_API_KEY=<same proxy token>. Not switched yet (flags manifest still says deepseek).
- PR #237: E2E passed, merged into lms-test-live (7b7e8bae590f). Deploy FAILED and rolled back: Vercel said
  "Your Team exceeded our fair use limits and has been blocked" (not a code fault). Flags are set in the Vercel project,
  but the running build is the previous one, so the new switches are NOT live yet. Needs the owner (Vercel account).
- Owner: lms-test now runs on ENARA's own KSA server, not Vercel. The server pulls lms-test-live every 2 minutes, builds,
  applies deploy/lms-test.flags.json to its own env file, health-checks, switches, and publishes
  https://lms-test.enara.app/__enara/deploy.json. The Vercel "deploy failed" on PR #237 does not matter.
  (The workflow change that removes Vercel is PR #238 by another session, still open.)
- MEASURED 5 Dec 12:39 UTC (workflow job `sitecheck`): lms-test serves commit 7b7e8bae590f (= PR #237 merge),
  result "deployed" at 12:33 UTC, /ready 200. So the teaching switches are LIVE on lms-test.
- This session cannot reach lms-test.enara.app directly (proxy 403); use the `sitecheck` job. run.json jobs = ["sitecheck"].
- Sensitive keys (TUTOR_LLM_API_KEY, TUTOR_LLM_FALLBACK_API_KEY) now live in the server's env file, not Vercel.
- Owner: "switch to Gemma, then add the fallback". PR https://github.com/EnaraAI/enara-staging-alpha/pull/239 (head
  claude/tutor-lms-gemma-main): manifest sets TUTOR_LLM_PROVIDER=own, tutor-gemma endpoint, model gemma-4-31b, and
  DeepSeek as TUTOR_LLM_FALLBACK_*; the fallback key defaults to TUTOR_LLM_API_KEY (no new secret). Assumes the
  server's TUTOR_LLM_API_KEY is the workspace proxy token (it is what DeepSeek uses today). After deploy: check a real
  tutor turn and the logs for `tutor_llm_fallback`.
- PR #239 merged (E2E passed). MEASURED (sitecheck): lms-test serves cfc216b8d09f, "deployed" 13:07:42 UTC, /ready 200.
  So lms-test now has Gemma as the main tutor model with DeepSeek as the fallback. NOT yet checked: a real tutor turn
  (needs a student login; SEED_USER_PASSWORD is not available to this session). Asked the owner to send one message.
  If turns fail: check the server's TUTOR_LLM_API_KEY is the Modal workspace proxy token; switch back by setting
  TUTOR_LLM_PROVIDER=deepseek + DeepSeek endpoint/model in deploy/lms-test.flags.json.
- Read (5 Dec) the owner's latest avatar update on branch claude/avatar-avtr-body (another session, read only):
  waist-up teacher (avbody / avbody2: real portrait kept, body generated, AVTR-1 face on top; offline demo, not live),
  then "gest": a library of 8 named gestures (listen, explain, emphasis, count, point, ask, praise, encourage) and a
  planner hyb/gestures.py: one gesture per sentence of the tutor reply = LLM label (from the tutor model, Gemma) +
  code rules (question -> ask, enumeration -> count, board reference -> point, praise words -> praise; point only
  if a board / picture is referred to; no repeat; short sentence -> explain) + TTS segment timing.
  GESTURE_INSTRUCTION is worded so the tutor's own system prompt can carry it. Open there: hand break-ups in fast
  gestures, head yaw on point. Avatar work on my side stays paused.

## Avatar research pass 2 (5 Dec, about 6:10 PM Cairo) — read only, no avatar code changed

Read from other sessions' branches and PRs. Nothing here was run by me.

1. **Character factory is on lms-test (PR 240, merged 15:38 UTC).** Admin page "Avatar characters / شخصيات الأفاتار",
   API `/api/admin/avatar-characters` (`routes/adminAvatarCharacters.routes.ts`, `services/avatarFactory.ts`,
   `pages/AvatarCharacters.tsx`). Admin uploads one photo + name + language + voice; Modal app `avatar-factory`
   (`avatar-hybrid/modal_factory.py`, GPU part `avatar-factory-gpu`) builds it in six steps:
   photo_check, start_frame (waist up), face_live, gestures (library of 8), logo, preview (10 s).
   One build at a time, cap $4 per character (list price x 1.2), publish only when every step passed, retry keeps
   the gesture clips that passed. Storage: volume `avatar-hybrid-work`, `/work/chars/{id}/`.
   Config: `AVATAR_FACTORY_URL` (flags manifest), `AVATAR_FACTORY_TOKEN` (server env, by hand). E2E scenario 64.
2. **Live half-body mode exists in the worker, off by default** (`claude/avatar-live-factory`, `modal_live.py`,
   `AV_BODY=1`): the 8 gesture clips are precomputed at 1280x720 with per-frame face features; live, AVTR-1 puts
   the lips/face on each clip frame (head turn clamped to 12 degrees), light face restore, logo. `listen` loops
   between sentences. Class `TeacherAV` (L40S), `BodySched`, tests `body_test`, `av_record`, `av_watch`.
   Session accepts `character_id` of a published factory character.
3. **Say command now carries a gesture**: gateway/worker `clip="avx[:expr]"` + `gesture` (one of the 8; anything
   else = explain) + `secs`.
4. **Gesture tags from the tutor: PR 241 open, not merged** (`claude/lms-avatar-gesture-tags`), switch
   `avatarGestures` (off). The tutor model starts each spoken sentence with `[g:…]`; `services/liveGestures.ts`
   strips the tag and applies the code rules; each `say` line carries `gesture`; `meta.gestures` stored. E2E 65.
   This is the "gesture per sentence from the backend" step from my plan; I do not need to build it.
5. **Logo final**: top-right, 75 px at 1080p, opacity 0.55.
6. **Factory start frame fix**: keeps only head + neck from the photo, with a seam/halo check that fails the step.
   First character followed: `c_e0d432dde385`.

**Still missing for a real lesson (as of this read):** the live session still speaks a recorded demo wav
(`demo_m2_v2.wav` or the character's `demo_wav`). No live TTS, no listening (speech to text), and no link from the
worker to the tutor brain (`/api/avatar/query-stream` → our worker). The backend avatar path still targets the
Anam provider. Known open quality points from the body work: hand break-ups, 12-degree head clamp.
No written results/measurements file for the live body mode was found on the branch (fps, delay, cost per hour: unknown).

## Live call fixes after the owner's phone test (12 Dec) — P1, P2, P3

Source: `docs/avatar/LIVE_CALL_HANDOFF.md` (branch `claude/lms-avatar-handoff-doc`). Owner said start at once; no test lessons, nothing on Modal.
Plan: `docs/avatar/PLAN_LIVE_CALL_FIXES.md` (in PR 348). P4 (Egyptian explanations in English lessons) NOT done: waits for the owner.

- **PR 348** `claude/lms-board-safety` (P1, board safety): new `backend/src/services/boardSafety.ts` (`studentTurnClear`, `boardSource`,
  `boardGuard`, `mayStartBoard`); `generateBoard({tutor, lesson, background})` has no student-text parameter; every streamed version
  is checked; `avatar.controller.ts` draws the board after the reply's text (`drawBoard`), early board removed, old board replaced
  only when the first checked version arrives. Tests: `boardSafety.test.ts`, new cases in `smartBoard.test.ts`.
- **PR 349** `claude/lms-live-call-overlays` (P2 + P3): `frontend/services/liveCallUi.ts` (notice only before the tutor's first sound;
  live-call marker on body), `DemoBar.tsx` + `DemoBarView.tsx` (side tab during a call), E2E 67 phone check.
- Cause of P2 found: `liveSpeech.ts` sends `{wait:'voice'}` for any sentence whose audio is late by 1.5 s, also mid-reply.
- Not measured: when the board now appears relative to the voice (expected about with the tutor's first words).

## Progress map backend (12 Dec, owner: "اعمل دول", with data separation)

- **PR 350** `claude/lms-progress-map`, switch `PARENT_PROGRESS_MAP_ENABLED` (off by default, on in the lms-test flags + E2E compose).
- Found already there: learner knowledge map (`/api/learning/students/:id/knowledge-map`), class summary (`/api/learning/classes/:classId/insights`), parent link guard `requireLearner`.
- Added: `backend/src/services/progressMap.ts` (pure rules), `buildKnowledgeMap` in `learningMastery.controller.ts`, parent route
  `GET /api/parents/learners/:studentId/progress-map`, `reviewDue` on the map, teacher narrowed to own subjects. E2E scenario 72.
- Open for the owner: parent skill states use work not yet released by the teacher (no score shown); no screens built.
- Correction to an earlier claim: the E2E workflow does NOT run backend unit tests. DB-backed backend tests are not run by CI; only the
  pure tests I ran locally and the E2E scenarios cover these changes.

## 12 Dec 2026, afternoon: deploys and second round

- PR 348 (board safety, P1): deployed to lms-test 1:23 PM Cairo (commit 453b52bff, sitecheck: deployed, /ready 200).
- PR 349 (notice + demo bar, P2/P3): deployed 1:27 PM Cairo (commit ac0ce3e7d, same check).
- PR 350 (progress-map routes, switch PARENT_PROGRESS_MAP_ENABLED): open, E2E running when this was written.
- PR 352 (progress-map pages, branch claude/lms-progress-map-pages, stacked on 350): parent "Skills map" card in the parents app
  (Learning > This term; frontend/parents/screens/SkillsMapView.tsx + SkillsMap.tsx), "Time to review" section on the student's
  existing progress page (StudentProgressSimple.tsx). Unit tests 9 passed; E2E phone test added to 72-progress-map.spec.ts.
  Owner saw the two parent screenshots (local render). Student section: no screenshot.
- Owner's second phone test: (a) "getting ready" still seen while the tutor thinks; (b) "Hi my name is Mohamed" heard cut,
  the tutor confused. PR 351 (branch claude/lms-live-call-hearing):
  - cause of (b) found in code: enara-listen ends a sentence at end_silence 0.32 s (listen.py), each final was its own turn
    (avatarVoice.ts heard()), and a 1-2 word final while reply text was queued was dropped as a stray word.
  - fix: switch liveJoinSpeech (ENARA_ENGINE_V2; on in lms-test flags; features.joinSpeech): voiceText.ts joinContinued joins a
    final to the turn before it when the tutor has not started speaking since and it is within 8 s.
  - (a) not reproduced; the deployed rule reads correct. Backstops added (preparingAfterSpeech, preparingAfterTurn(replied)).
    Possible cause still open: an old page open in his browser.
  - not done: recognition errors inside the service (a misheard word). Would need a Modal change and measurement; needs his OK.

## 12 Dec 2026, 2:10–2:55 PM Cairo: owner asked me to try the avatar in Egyptian myself

- PR 351 (join speech + notice backstops): deployed 2:04 PM Cairo (commit d1d8ce840). PR 352 (map pages): deployed 2:27 PM
  (commit 5adf7ad78); its first E2E failed on my test's own bug (second "Show skills" button renamed after the first click), fixed.
- Harness: branch claude/lms-avatar-egy-call-run, workflow .github/workflows/lms-test-egy-call.yml, deploy/lms-test/egycall/
  (call.mjs copied from musetalk/lesson.mjs; real Egyptian/mixed student clips from Modal volume stt-race-work through a fake
  microphone, one English sentence with a 0.5 s pause; writes what the tutor was sent as heard, replies, board, notice, the
  page's failed connections). A push of plan.json with run: true runs one call; run: false only checks the listening addresses.
- 4 call attempts, none produced a heard turn:
  1. Start call click timed out (harness). 2. call started, no teacher video in 150 s (harness stopped).
  3. went on without video: status stayed "Getting ready to listen" and "Video connecting" for 4+ minutes, opening reply empty.
  4. same, with the cause recorded: the listening websocket (English pool) answered 404 on every try.
- ROOT CAUSE (measured, 2:53 PM Cairo): both listening addresses answer
  `404 modal-http: workspace ac-tIUD7aXeozEIJKiqmhziof is disabled`. The Modal workspace (mohamedsaberelkholy) is disabled, so
  listening, the voice and the avatar are all down for every live call on lms-test until the owner re-enables it (likely the
  credit ran out; not confirmed, I cannot see the billing page). Not caused by PR 351/352.
- So liveJoinSpeech and the notice fix are still untested in a real call.
- Cost of my attempts: not measured (billing job uses the old account's token); attempts 1–3 woke the avatar card.

## 12 Dec 2026, 4:00–4:45 PM Cairo

- Owner's phone screenshot (4:00 PM) shows the OLD floating "getting ready" pill (pre PR 349 markup), so his phone was running an
  old page: told him to close the tab / clear site data. Not yet confirmed by him.
- PR 353 (branch claude/lms-board-header): smart board name as large as the logo (21 px phone, 26 px wider), no "Board" line and
  no step count under it (owner asked for both); E2E 67 reads data-step instead. Merged; deploy result below.
- Ecosystem map for the owner (read-only pass over lms-test-live by three Explore agents): published as a private artifact,
  https://claude.ai/artifact/3wtTi83AKZqEtphFqXykkk (source: scratchpad enara-ecosystem.html, not in the repo). Second version
  is one colour-coded board with the student journey, after he said the first was not expressive enough.
- Finding from that pass: the flags file prices the avatar at 2.70 USD per card-hour split three ways = 0.90 USD per lesson-hour
  (3 lessons per L40S). That is probably the owner's "47 EGP"; my earlier 46 EGP estimate was one student on an L4.
