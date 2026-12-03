# ENARA avatar work: handoff for the next Claude session

*Snapshot: 3 Dec 2026, about 16:00 Cairo time. Written so that a new Claude session can continue without the previous chat. If anything here conflicts with a newer message from the owner, the owner wins.*

---

## 0. How to work with the owner (Mohamed)

- **Reply in Egyptian Arabic, in short points.** Keep technical terms in English.
- **Give times in Cairo time, 12-hour format.**
- **Plan first:** write a short plan as an `.md`, wait for his explicit "go", then build. Every stage with real spend needs a go.
- **Never ask for or print secrets.** Keys live in GitHub Actions secrets. If he must add one, he adds it himself; never ask him to paste it in chat.
- **No legal or licence commentary.** He asked not to hear about it. Do not raise it.
- **Arabic product content is fusha (MSA) only.**
- **test.enara.app is frozen:** no deploys, migrations, flags, data copies or reads. lms-test is the test environment.
- **No Anthropic API spending.**
- **He wants every result the moment it exists:** images first, then video. Send per-step "done" lines with the time and the real cost. Don't batch.
- **Honesty about quality and cost:**
  - Label every number **measured** or **estimate**.
  - He rejected anything that looks 3D/CG.
  - His goal: a **realistic, LIVE avatar factory of our own**, full body if possible, cheap per student, that **beats Anam's realism**.
- "Done" for product code means **the E2E suite passes on the PR**.

---

## 1. The goal and the current decision

- **Goal:** our own "avatar factory". From a teacher identity it produces a photoreal teacher who speaks **fusha**, stands next to a **whiteboard** whose content (text, equations, graphs, pictures) **draws itself**, and runs **live**.
  - The teacher never writes by hand.
  - Motion must be natural and learned from real data.
- **Current architecture: the "hybrid".** Full body on one cheap GPU.
  1. **Offline, once per teacher:** a library of realistic full-body clips generated with **Wan 2.2 I2V-A14B (4-step Lightning LoRA)** from one start frame, all starting and ending on the same neutral pose.
  2. **Live:**
     - a **clip graph** picks and chains clips by lesson state (talk / point / turn / think / listen / hand-over);
     - a **live head/mouth model** makes the face follow the speech;
     - the **board** is drawn with the live tutor's own visual code.
- **Why not the alternatives:**
  - **3D on-device** (ExAvatar body + RGBAvatar head): looks CG; owner rejected; paused.
  - **Fully generative live full body** (Alibaba LiveAvatar): needs 5× H100, about $24/h per student.
  - Details are in `ENARA_AVATAR_TECH_DOC.md` and `reports/LIVE_VIDEO_MODELS.md`.
- **Market report** (the owner pasted it on 3 Dec): the field splits into:
  - (1) audio→motion + a light renderer on the head (Anam, D-ID, Hedra; open: **Ditto**, **SoulX-FlashHead**);
  - (2) big distilled video DiTs for full body (LemonSlice, LiveAvatar), which are expensive.
  - **Its conclusion: our body approach is right, our face approach (MuseTalk mouth-only) is wrong.** Nobody serious does mouth-only inpainting any more.

---

## 2. Status right now

| Item | State |
|---|---|
| Hybrid test 1 (m2, WIDE shot) | **Done.** Final video, A14B clips, joins fixed. Report: `reports/HYBRID_V1.md` |
| Live mouth speed (MuseTalk 1.5 + TAESD decoder + numpy paste + CUDA graphs) | **Measured:** T4 1 stream, **L4 3**, A10 4, L40S 8 streams. About **$0.0047/student-minute** on L4 |
| Arabic lip sync (our scorer, `conf_at0_seg`) | MuseTalk hybrid **0.078**; 3D v4 0.153; LAM about 0.16; real anchors 0.25. **Weak** |
| Mouth lag | About 0.35–0.46 s behind speech. **Delay the TTS audio by the same amount when live** |
| **Plan B (ACTIVE, owner said GO)** | See `PLAN_B_MEDIUM_HUMAN.md`, section 4.5. Agent was working on stage 1 (MEDIUM start frame) and stage 2 (head-model bake-off) |
| P0 plan (R1 lip diagnosis, R10 scorecard, R9 isolateEquations fix) | **Waiting for go.** `PLAN_P0_R1_R10_R9.md` |
| Live-tutor bug in lms-test | `isolateEquations` runs on the whole visual page including `<style>`, which breaks CSS in Arabic visuals. The fix (content only) **needs the owner's go**, as a draft PR on `lms-test-live` |

### Plan B: progress log (updated 3 Dec, ~16:20 Cairo)
- **Step 1 DONE: the MEDIUM start frame** (`hybrid/start_frame_m2_MEDIUM_1080.png`).
  - It is a 2.7× virtual zoom of the WIDE frame: same plate, light and spot, so MEDIUM/WIDE cuts line up.
  - Face brow-to-chin is 210 px.
  - Qwen-Image-Edit sharpened the body; the original photo head was pasted by landmark alignment.
  - The jacket is still a little soft.
- **MEDIUM test clips DONE** (run 47117895007; `hybrid/medium/`).
  - 3 clips with A14B Lightning 4-step (talk_still, talk_move, listen), plus talk_move with **full A14B 40-step, CFG 3.5**, using the same seed.
  - **Lightning:** overacts on talk_move (big brows, wide mouth, grin), and there is ghosting around the head on fast moves from the 16→25 fps retime. talk_still is good. listen ends in a broad toothy smile, which is too much.
  - **Full 40-step:** calmer and more natural expressions and skin, but **large head tilts of about 15–20°, and the eyes close on one frame.**
  - **The owner judged that the full version also has a problem.** Not yet specified. Ask him which problem he sees, and don't assume full 40-step is the answer.
  - **Cost (real):**
    - Lightning: about $0.15–0.20 per clip (104–162 s gen plus about 75–112 s load);
    - full: about **$2.2 per clip** (25 min gen), about 12× Lightning.
- **Head bake-off: DONE** (4:37 PM Cairo; branch `claude/avatar-hybrid` at `8271c97e4`; outputs in `hybrid/bakeoff/`; code in `avatar-hybrid/hyb/flash.py` and `hyb/heads.py`).
  - Setup: 10 s of `demo_m2_v2.wav` on MEDIUM talk_still, MEDIUM talk_move and WIDE talk_calm.
  - Lip sync is `conf_at0_seg` (real anchors 0.25). Identity is AuraFace cosine to the start frame.

  | method | lip sync (M still / M move / W) | identity | live? |
  |---|---|---|---|
  | Wan's own mouth | ≈0.01 | 0.54–0.80 | – |
  | MuseTalk 1.5 TAESD | 0.135 / 0.138 / 0.230 | 0.72 / 0.45 / 0.68 | yes (L4 3 streams, $0.0047/min) |
  | Ditto (b) retarget | 0.070 / 0.067 / 0.133 | 0.79 / 0.53 / 0.79 | no |
  | Ditto (a) paste | 0.173 / 0.176 / 0.169 | 0.92 / 0.91 / 0.89 | no (L40S 20 fps, PyTorch) |
  | **FlashHead Lite (a) paste** | **0.322 / 0.301 / 0.281** | 0.89 / 0.88 / 0.84 | **yes: L40S 4 streams, $0.0095/min; latency 1.15–1.6 s** |
  | FlashHead Pro (a) paste | 0.337 / 0.258 / 0.308 | 0.89 / 0.89 / 0.85 | no (L40S 13.8 fps) |

  - **Seams for paste (a):** slight at MEDIUM (face about 210 px). Visible at WIDE as a double hair edge.
  - **Proposal sent to the owner, awaiting GO:**
    - MEDIUM uses FlashHead Lite (a) on L40S.
    - WIDE keeps the clip face plus MuseTalk.
    - The MEDIUM library is calm talk and idle clips with few head turns, using Lightning and calm prompting.
  - **Also asked:** what problem he sees in the full 40-step version.
- **Plan B spend so far:** $5.98 real of $15:
  - mframe $0.48;
  - mclips $3.33;
  - bake $1.43;
  - bakebench $0.74.
- **Modal, all apps today:** $19.01.
- **Open decision for the owner:** clip generation quality. Options:
  - (a) Lightning with "subtle, calm, natural" prompting and expression filtering;
  - (b) full 40-step only for the most-repeated clips;
  - (c) a different generator or settings, depending on what problem he sees in the full version.
  - Prompting must avoid exaggerated expressions and big head rolls.

### Plan B: what's left
1. **MEDIUM start frame** (waist-up, face ≥200 px in 1080p). Send the PNG.
2. **Head-model bake-off** on MEDIUM and WIDE clips with the demo wav:
   - candidates: **SoulX-FlashHead Lite** (and Pro), **Ditto**, **MuseTalk** (baseline);
   - two composite modes:
     - (a) generated head pasted with a feathered neck mask;
     - (b) **expression and lip retargeting onto the clip's own face per frame** (LivePortrait/Ditto-style). Expected to be safer for seams, light and identity.
   - **Also:** 1–2 MEDIUM clips with **full 40-step A14B vs Lightning 4-step**, for the owner to judge quality versus about 10× cost.
   - **Measure:**
     - Arabic sync (`conf_at0_seg`, offset);
     - % of frames handled;
     - identity (face-embedding cosine);
     - seam strip;
     - **live speed on L4, A10 and L40S** (streams per GPU, chunk latency, $/student-minute; add 15% warm overhead).
   - **GATE: send the table and strip, and wait for the owner's go.**
3. **After the go:**
   - MEDIUM library of 14–18 clips with emotion and intent variety (greet and smile, ask, encourage, list on the fingers, think, listen ×2, idle ×3), using first-and-last-frame (FLF) conditioning if available;
   - a state graph with **no repeat inside 90 s** and 0.9–1.1 speed jitter;
   - listening: the student's audio at low gain goes into the head model;
   - LLM intent tags (`<point:board-left>`, `<emotion:encouraging>`) drive the clip choice and the expression;
   - **Deliverable:** a 2-minute mini-lesson (greet, explain, question, student answers while the teacher nods, encourage, board explanation) with MEDIUM/WIDE cuts, plus a side-by-side with hybrid v1, scores and the repetition rate.
- **Budget for plan B:** about **$15 real Modal**. Report billing per stage and stop before going over.

---

## 3. Where everything is

### Branches (repo `EnaraAI/enara-staging-alpha`)
| Branch | What |
|---|---|
| `claude/avatar-hybrid` | **Active.** Hybrid: start frame, clip library (5B + A14B), chain, MuseTalk live loop, bench, A14B CPU prep + GPU class (crash-loop guarded), final render. `avatar-hybrid/HYBRID_V1.md` |
| `claude/avatar-assembly` | Classroom plate (Qwen-Image), camera fit, **board renderer using the tutor's own code** (`boardgen/vendor/`, copied read-only from `lms-test-live` 01257c3c3), shadows, camera post, v1–v4 renders |
| `claude/avatar-sync` | **Arabic lip-sync scorer:** Wav2Lip SyncNet fine-tuned on LRW-AR (AUC 0.98). Checkpoint `avatar-sync-work:/syncscore/ckpt/syncnet_ar.pt`. Rank by `conf_at0_seg`; filter ≥0.10 and \|offset\|≤2 |
| `claude/avatar-motion` | Motion engine v1/v2 (motion matching over BEAT2 66 h + GVHMR-extracted clips + Seamless nods + foot IK). `MOTION.md` |
| `claude/avatar-head` / `claude/avatar-body` | 3D route (RGBAvatar heads; ExAvatar bodies). `HEAD_V2.md`, `BODY_V1.md`. Paused |
| `claude/avatar-wan` | Wan clip generation code |
| `claude/avatar-data` | Dataset download, storage cleanup (allowlist-only, list mode), **billing job** |
| `claude/avatar-pathb` | First three.js prototype (avatar.enara.app) |
| `claude/lms-claude-md` | **This doc and the copies of the plans and reports** (`docs/avatar/`) |

### Modal volumes (avatar)
| Volume | Contents |
|---|---|
| `avatar-hybrid-work` | Hybrid clips; A14B bf16 weights prepared at `/work/a14b_light_bf16` (about 69 GB, `done.json`) |
| `avatar-data-cache` | `/datasets/`: beat2 (20 GB), seamless (37 GB), lrwar (2.3 GB, shards plus zip), muavic_ar (audio and text only). File-count limit about 500k; **never write per-frame files** |
| `avatar-sync-work` | Lip-sync scorer |
| `avatar-head-work` | Wan2.2-S2V-14B weights (49 GB), RGBAvatar heads `/final/{f,m2}` |
| `avatar-body-work` | ExAvatar bodies `/bodies/{tf,tm2}` |
| `avatar-motion-work` | Motion DB and demos |
| `avatar-assembly-work` | Qwen-Image weights, renders |
| `avatar-wan-cache` | Wan weights |

**Never touch** non-avatar volumes (`mishkat-*`, `enara-*`); they are production.

---

## 4. How to run things (and the traps we hit)

- **Everything heavy runs via GitHub Actions → Modal**, using the repo secrets `MODAL_TOKEN_ID` and `MODAL_TOKEN_SECRET`. There is **no Modal token locally**.
- **GitHub REST API:** `gh api` only. GraphQL and `gh pr`/`gh run` porcelain are blocked.
  - **Job logs via REST only arrive after the job ends.**
  - **The GitHub web UI shows logs live**; the owner can watch there.
- **Stream Modal output; never pipe through `| tail`.** It buffered everything and hid a crash loop.
- **Modal crash loops:** an exception in `@modal.enter` makes Modal restart the GPU container every 20–30 s, silently burning money. This cost about $2.2 with A14B because `peft` was missing.
  - **Guard:** catch load errors, `retries=0`, and a GPU `timeout`.
  - Do **weight download and conversion on a CPU-only function** into a volume, and use the GPU only for inference.
- **Container restarts** of this sandbox happened twice; files and worktrees survived. Background agents must be resumed.
- **Local disk** is nearly full (about 1.8 GB free). Keep heavy files on Modal; don't download models locally.
- **Data-access facts:**
  - YouTube blocks Modal and Actions IPs, so ViSpeR and MuAViC **videos are unavailable** (audio and text only).
  - Hugging Face anonymous downloads hit 429: use a throttled, resumable downloader.
  - GitHub Actions has **no R2 secrets**. R2 bucket `enara-avatar-assets` is only reachable from this sandbox's local Cloudflare token (not in the repo).
- **Billing:** the `billing` stage in `claude/avatar-data` (`avatar-data/run.json`) prints Modal's own numbers: today, this month and last month, by app and day.

---

## 5. Costs (Modal, real billing)

- **December 1–3:** **$166.06** total.
  - avatar **$125.61**;
  - mishkat $32.07;
  - other $8.37.
- **November:** $38.98, mostly the `ep-deepseek-v4-1-flash` endpoint ($25.33). Ask the owner whether it is still needed.
- **Hybrid test 1:** $13.03, including about $2.2 lost to the A14B crash loop.
- **A14B Lightning clip:** about $0.13–0.18 each (about 2–2.5 min of H100) plus about $0.10 per container load.
- **Modal GPU prices** ($/h): T4 0.54, L4 0.74, A10 0.99, L40S 1.99, A100-80 2.69, H100 4.29, H200 4.99, B200 7.49. Billed per second. Volume storage is not billed.
- **Owner-facing comparison** (video only, per student per hour, at about 50 EGP/USD):
  - hybrid on L4 about **15 EGP**;
  - live half-body on 1×H100 about 250–300 EGP;
  - live full body on 5×H100 about 1,200 EGP.

---

## 6. Recommendations already reviewed with the owner (R1–R10, summary)

**P0:**
- **R1:** diagnose lip sync (model vs face size). Run MuseTalk on LRW-AR test clips at face heights of 64/96/128/192/256 px, plus our S2V clips; measure the library's face size; measure the % of speech frames without a mouth redraw.
- **R10:** a unified scorecard (`scorecard.json` + HTML per teacher and version; compare with the previous version).
- **R9:** the `isolateEquations` fix (owner's go, draft PR).

**P1:**
- **R2:** multi-shot WIDE/MEDIUM/BOARD with hard cuts. MEDIUM is being done now in plan B.
- **R3:** fine-tune the mouth model on Arabic. Real Arabic **video** data is limited to LRW-AR (word-level) plus our generated S2V clips.
- **R4:** multiple neutral hubs; joins (direct, RIFE, or reject) by MAD at the boundary; anti-repeat.
- **R5:** pointing reaches the item, with per-clip reachable board regions; the board homography in the browser; layering under the teacher matte.
- **R7:** the owner said no legal talk; ask before doing it.
- **R8:** a natural fusha voice test. No Azure or ElevenLabs keys exist; an open TTS or an owner-supplied key.

**P2:**
- **R6:** delivery. Phase 1: full WebRTC. Phase 2: the clip library on a CDN plus only a live 160×160 mouth/face patch (about 62 kbit/s) composited in the browser.

**Corrections I gave the owner:**
- MuAViC Arabic has no video for us.
- LRW-AR splits by clip, not by speaker, and the scorer trained on its train split.
- The "89% face found" figure was over all frames, not speech frames.

---

## 7. Docs in this folder

| File | What |
|---|---|
| `ENARA_AVATAR_TECH_DOC.md` | Full technical documentation, in Arabic |
| `PLAN_B_MEDIUM_HUMAN.md` | **Active plan** (MEDIUM shot, "more human" behaviours, head-model bake-off) |
| `PLAN_P0_R1_R10_R9.md` | My reply to the recommendations, and the P0 plans. Waiting for go |
| `PLAN_HYBRID_LIVE.md` | The plan for the hybrid test 1 |
| `PLAN_AVATAR_FACTORY.md` | The factory phases (video-first) |
| `PROMPT_AVATAR_COMPETITORS.md` | The research prompt the owner ran (the result is summarised in section 1) |
| `reports/HYBRID_V1.md` | Hybrid test 1 results |
| `reports/LIVE_VIDEO_MODELS.md` | Survey of live video models and GPUs |
| `reports/DATASETS.md` | Dataset research |
| `reports/HEAD_METHOD_CHOICE.md` | Head method research |
| `reports/BODY_METHOD_CHOICE.md` | Body method research |

---

## 8. If you are picking this up cold

1. Read sections 0 and 2.
2. Check the latest runs on `claude/avatar-hybrid`:

   ```bash
   gh api "repos/EnaraAI/enara-staging-alpha/actions/runs?branch=claude/avatar-hybrid&per_page=5"
   ```

   Also check the newest files in its `avatar-hybrid/` folder.
3. Tell the owner, in Egyptian Arabic, where plan B stands and what the next gate is.
4. Don't start anything new with real spend without his go.
