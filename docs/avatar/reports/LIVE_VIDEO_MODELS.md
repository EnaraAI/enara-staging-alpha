# Live audio-driven talking-person video models: candidates and GPU sizing for ENARA

Research date: 3 Dec 2026. Desk research only: no GPU runs, no downloads.

**How to read this file**
- **Measured (paper)** means the number comes from the authors' paper, README or model card. These are the authors' own numbers; nobody has reproduced them independently.
- **(est.)** means my own estimate, scaled with the GPU speed assumptions in section 2.
- **unverified** means I could not confirm the fact from a primary source.
- "Real-time" means sustained generation at the model's native output fps or faster, for one stream.

---

## 0. Short answer

| Question | Answer |
|---|---|
| Best waist-up model that looks like the Wan 2.2 S2V output the owner approved | **Live Avatar** (Alibaba-Quark). It is a LoRA on Wan2.2-S2V-14B: 720×400, 4 steps. It reached 20.9 fps (paper) and 45 fps (v1.1 claim) on **5× H800**. |
| Best waist-up model with gestures that may run on **one** GPU | **Avatar-Forever** (LTX-2.3 22B base): 768×512, 4 steps, **27.2 fps on 1× H100** (paper). New, with thin documentation. |
| Lowest-latency 14B model | **SoulX-FlashTalk**: 720×416, 32 fps, 0.87 s start-up, but it needs **8× H800**. |
| Cheapest photoreal model (head and shoulders only) | **SoulX-FlashHead** 1.3B. Lite runs at 96 fps on 1× RTX 4090, which is 3 streams per card. Pro is real-time on 1–2× RTX 5090-class cards. |
| Full body, live, open weights, one GPU | **Nothing today.** Live Avatar and FlashTalk can do half-body and some full-body framing on 5–8 GPUs. StreamAvatar does body and gestures but has no weights. |

---

## 1. Ranked live candidates

Rank reflects fit for ENARA: photoreal presenter, external TTS audio (fusha), runs on our server, weights released.

### 1a. Head-and-shoulders / waist-up (presenter)

| # | Model (date) | Generates | Input | Resolution | Measured speed (paper) | Steps | Streaming / length | Identity over long sessions | Per-person LoRA | Audio encoder (Arabic) | Weights runnable? | VRAM | Demo |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | **Live Avatar** (Alibaba-Quark, Dec 2025; v1.1 Jan 2026; ECCV 26) | Talking person from head to full-body framing. The benchmark covers half-body and full-body shots. The paper's user study notes some gesture distortion. | 1 image + audio (+ optional text) | 720×400 | **20.88 fps, TTFF 2.89 s on 5× H800** (paper). Project page/README: **45 fps on 5× H800** after v1.1 (FP8, compile, cuDNN attention). A secondary source reports TTFF 1.21 s (unverified). Single GPU: 5 fps; 4-GPU sequence parallelism: 6 fps. | 4 (DMD) | Block-wise autoregressive. Stress-tested to **10,000 s**. | Strongest published evidence: 10,000 s test plus 5-minute benchmark. | Weights are a LoRA on Wan2.2-S2V-14B. **Training code is still TODO**, so per-person tuning is not officially supported. | Not stated. Arabic untested. | **Yes** (HF Quark-Vision/Live-Avatar, plus real-time and single-GPU code) | 80 GB per GPU; FP8 runs on 48 GB | https://liveavatar.github.io/ |
| 2 | **Avatar-Forever** (arXiv 2608.12107, Aug 2026) | Talking person; figures show upper-body motion and hand gestures. The paper does not define framing. | Reference identity / first frame + audio + text | 768×512 | **27.2 fps end-to-end on 1× H100** (paper). Clip latency: 4.24 s for a 5 s clip with cache. TTFF not reported. | 4 (distilled) | "Effectively unbounded" autoregressive chunks; 11-minute demo | 30 s quantitative test; 11-minute qualitative demo | Training code not clearly released | Not stated. Arabic untested. | **Yes**: a 46.2 GB checkpoint (`avatarforever-ltx-2.3-22b.safetensors`). No model card. | ~75–80 GB (est.: 22B bf16 plus Gemma-3-12B text encoder) | https://leeruibin.github.io/avatarforever-project-page/ |
| 3 | **SoulX-FlashTalk** (first named SoulX-LiveTalk; Soul AI, Dec 2025) | Talking person. The paper claims audio-driven full-body motion including hands and limbs; demos are mostly portrait/half-body. | 1 image + audio | 720×416 | **32 fps, 0.87 s start-up on 8× H800** (paper). Single GPU needs >64 GB (about 40 GB with CPU offload) and is not real-time. A 4-GPU version is "coming soon". | 4 | Infinite streaming; tested to 1,000 s, plus a 5-minute benchmark | Good per paper (sharp at 1,000 s) | Unverified | **Chinese** wav2vec2. Arabic untested; higher risk. | **Yes** (HF Soul-AILab/SoulX-FlashTalk-14B, Jan 2026) | 8× 80 GB for real time | https://soul-ailab.github.io/soulx-flashtalk/ |
| 4 | **AvatarForcing** (Kling AI Research, Mar 2026) | Talking avatar. Trained on AVSpeech and EMO data, so mostly head and shoulders. | 1 image + audio + text | 832×480 | **34 ms/frame (~29 fps)** on one GPU of unnamed type. End-to-end delay 0.51 s, including 0.48 s audio look-ahead. | **1** | Sliding-window streaming | 1-minute drift metrics; much better than Self-Forcing | Unverified | wav2vec2-base-960h (English-trained). Arabic untested. | **Yes** (HF lycui/AvatarForcing) | Not stated (1.3B model; est. <24 GB) | https://cuiliyuan121.github.io/AvatarForcing/ |
| 5 | **SoulX-FlashHead** Pro / Lite (Feb 2026) | **Head-centred** portrait. The paper says it struggles with large body motion and hands. | 1 image + audio | 512×512 face-crop data. Output resolution not stated. | **Lite: 96 fps on 1× RTX 4090 = 3 real-time streams.** Pro: 10.8 fps on 4090 per the model card (the paper's table says 10.81 fps on an H20), real-time on 2× RTX 5090. A news item dated 30 Nov 2026 says Pro runs real-time on 1× RTX 5090 with slight quality loss. | Distilled; count not stated | Infinite streaming | 60 s qualitative only | No (inference only) | Data covers **15 languages** (Arabic not confirmed). wav2vec2 encoder. | **Yes** (HF Soul-AILab/SoulX-FlashHead-1_3B) | Consumer-GPU class | https://soul-ailab.github.io/soulx-flashhead/ and live Space https://huggingface.co/spaces/Soul-AILab/SoulX-FlashHead |
| 6 | **LiveTalk** (GAIR-NLP, Dec 2025) | Talking avatar (HDTF, AVSpeech, CelebV-HQ data), head and shoulders | 1 image + audio + text | 512×512 | **24.82 fps throughput, 0.33 s first frame** on one GPU of unnamed type. Tested on 4090, A800 and H800. Output is written at 16 fps. | 4 | Block autoregressive, multi-turn | Multi-turn coherence benchmark | Unverified | Not stated | **Yes** (HF GAIR/LiveTalk-1.3B-V0.1) | ~20 GB used; 24 GB minimum | Videos in the README: https://github.com/GAIR-NLP/LiveTalk |
| 7 | **AURA** 1.3B / 5B (Kyutai, Nov 2026, BMVC 26) | Talking head, square portrait | 1 image + streaming audio | 1.3B: 576×576 at **16 fps native**. 5B: 720p at 25 fps. | 1.3B: **20.7 fps on 1× H100** (paper); public code reaches about 16 fps with compile. 5B: 9.7 fps on H100, so **not real-time**. | 4 | Causal chunks, rolling KV cache, no audio look-ahead | Constant-memory streaming | Dataset and teacher trajectories released; training code unverified | 1.3B: Mimi codec. 5B: English wav2vec2-xlsr. Arabic untested. | **Yes** (HF kyutai/AURA-1.3B, kyutai/AURA-5B) | Not stated | **Live demo: https://aura.kyutai.org/** |
| 8 | **LeapTalk** (Aug 2026) | Head, built on FlashHead | 1 image + audio | Not stated | "Up to 200 fps", 1 step (Lite), GPU not named | 1 | Streaming | Unverified | LoRA on the FlashHead base | wav2vec2 | **Yes** (HF z-rx/leaptalk) | Not stated | https://zhangrongxiang.github.io/leaptalk-page/ |
| 9 | **Ditto** (Ant Group, ACM MM 25) | Head (motion-space diffusion plus LivePortrait-style warping renderer). Head motion only; body is static. | 1 image + audio | Follows the source image | 21.8 fps (Live Avatar paper table) and 41–45 fps (FlashHead table, H20); GPU not stated for the first. TensorRT, A100-tested. | Few | Online streaming pipeline | No drift: it warps a single image | **Training code released** (Nov 2025) | HuBERT. Arabic untested. | **Yes** | Small (0.2B) | https://digital-avatar.github.io/ai/Ditto/ |
| 10 | **AVTR-1** (Avaturn, Sep 2026) | Head; speaking plus listening motion; LivePortrait renderer with matting | 1 image + 2 audio streams | Not stated | 25 fps. Per 5-frame (200 ms) chunk: **L40 84 ms, A100 91 ms, L4 202 ms**, RTX 4060 232 ms. | Flow-matching autoregressive | Streaming, with interruption handling | Single-image warp | No | HuBERT. The card warns that some phoneme inventories are under-represented. | **Yes** | Small (153M motion model) | https://avtr-1.avaturn.live/ |
| 11 | **TalkLikeYou** (Oct 2026) | Head (lip-motion space plus a person's "speaking habit") | Image or video + audio | Not stated | **30+ fps on RTX 3090, <4 GB** (streaming demo) | 1 | Streaming demo repo | Single-source warp | Habit copied from a ≥100-frame reference video, with no training needed | Not stated | **Yes** (HF doubi-killer/TalkLikeYou) | <4 GB | https://bq-wang0511.github.io/TalkLikeYou/ |
| 12 | **MuseTalk 1.5** (Tencent, Mar 2025) | **Lips only**; needs a base video for natural head/body motion | Video (or image) + audio | 256×256 face region | "30 fps+ on V100" (README) | 1 (single-step inpainting) | Yes (frame-wise) | Inherits from the base video | Training code released | Whisper-tiny (multilingual, includes Arabic in Whisper's data) | **Yes** | Low (4 GB laptop ran it) | https://github.com/TMElyralab/MuseTalk |

**Live but not usable for us (listed so the owner knows they exist)**

| Model | Why excluded |
|---|---|
| Hallo-Live (Fudan, 2026): 20.38 fps, 0.94 s, 2× H200, 512×992 | Generates its **own speech** jointly with the video from text. Driving it with external TTS is not documented. |
| TaoMate / TaoMate-H3 (LTX-2.3 22B, 2026) | Joint audio-video generation; the interactive demo uses 4 GPUs. FPS not stated. |
| Omni-LiveAvatar (2026): ~22 fps on 1× H200 | Joint audio-video, and code/weights are **not released**. |
| Wan-Streamer v0.1–v0.3 (Alibaba Tongyi, 2026): 25 fps, ~200 ms model latency, 640×368 | End-to-end speech-in/speech-out model. **No weights** (paper and product only). |
| StreamAvatar (CVPR 26): body + gestures, 928×704, 25 fps, ~1.2 s, 2× H800 | **No code or weights.** |
| TalkingMachines (Character.AI), JoyStreamer/JoyAvatar-Flash (16 fps, 1.3B), Teller, READ, LLIA, FlashLips (100 fps lip sync), SekoTalk (25 fps on 8 GPUs; demo at sekotalk.com), DynaForcing, InteractiveAvatar, Super Star | Weights not released, or no release confirmed (**unverified**) |
| Lip Forcing (KAIST, 2026) | Video-to-video lip sync only. The 1.3B student (31 fps on H200) is unreleased. The 14B is released but has no published fps. |
| IASA (co-speech gestures, Wan 14B) | IASA weights not released; speed not stated |
| AptAvatar (2 NFE, InfiniteTalk-based) | Not claimed real-time; checkpoint not released |
| JoyVASA (LivePortrait plus audio-to-motion) | The README says real-time is future work |

### 1b. Full body

| # | Model | What "full body" means here | Speed (paper) | GPUs | Weights | Notes |
|---|---|---|---|---|---|---|
| 1 | **Live Avatar** | GenBench includes half-body and full-body shots. Hand/gesture distortion is noted in the user study. | 20.9 fps (45 fps v1.1 claim), 720×400 | 5× H800 | Yes | Best open option today. Aspect ratio follows the input image, so a portrait full-body image gives a full-body frame. |
| 2 | **SoulX-FlashTalk** | Paper claims "audio-driven full-body motion" with hand and limb movement | 32 fps, 720×416, 0.87 s | 8× H800 | Yes | Chinese audio encoder |
| 3 | **Avatar-Forever** | Upper body plus gestures in figures; full body unverified | 27.2 fps, 768×512 | 1× H100 | Yes | The only single-GPU candidate with gestures |
| – | StreamAvatar | Body + gestures + listening | 25 fps, 928×704 | 2× H800 | **No** | Reference only |
| – | IASA | Lip + face + hand + body co-speech | Not stated | – | **No** | Reference only |

**Bottom line for full body:** no open model renders a standing full body (legs, walking, clean hands) live. Treat "full body" today as a wide half-body shot from Live Avatar or FlashTalk on a multi-GPU node.

---

## 2. GPU mapping

### 2.1 Assumptions (all estimates)

- **The reported H800 numbers count as H100 numbers.** Both chips have the same compute; only NVLink is slower on H800. I assume Modal's H100 is the SXM version.
- **Relative speed index for large DiT/diffusion-transformer inference** (bf16, compute-bound, H100 = 1.00). Based on dense bf16 TFLOPS (T4 65, L4 121, A10 125, L40S 362, A100 312, H100 989, B200 ~2,250) and published practical ratios. These are estimates:

  | GPU | T4 | L4 | A10 | RTX 4090 | L40S | A100-80GB | H20 | **H100** | H200 | B200 |
  |---|---|---|---|---|---|---|---|---|---|---|
  | DiT index | 0.05 | 0.12 | 0.16 | 0.38 | 0.40 | 0.45 | 0.22 | **1.00** | 1.10 | 2.0 |
  | Small-net / TensorRT index (LivePortrait-type), A100 = 1, anchored on AVTR-1's measurements | 0.25 | 0.45 | 0.55 | ~1.1 | ~1.15 | 1.00 | – | ~1.8 | ~1.9 | ~2.8 |

- **The "H100 ≈ 2.5–3× A10" rule of thumb is too optimistic for big DiTs.** On paper, H100 has about 8× the bf16 compute and 5.5× the memory bandwidth of an A10, so I use about 6×. The 2.5–3× figure is reasonable only for small, latency-bound networks (Ditto, AVTR-1, MuseTalk).
- **Streams per GPU = floor(est. fps ÷ native fps).** This assumes several students can be batched or time-sliced on one card, which no 14B paper demonstrates. Multi-GPU 14B pipelines are counted as **1 stream per node**.
- **Cost per student-minute = $/h × 1.15 ÷ 60 ÷ streams.** The ×1.15 covers warm overhead. One warm GPU-minute with that overhead costs:

  | GPU | T4 | L4 | A10 | L40S | A100-80GB | H100 | H200 | B200 |
  |---|---|---|---|---|---|---|---|---|
  | $/min ×1.15 | 0.0104 | 0.0142 | 0.0190 | 0.0381 | 0.0516 | 0.0822 | 0.0956 | 0.1436 |

- Where a paper does not name its GPU (AvatarForcing, LiveTalk, LeapTalk), I **assume it was measured on an H100/H800-class card**. That is the pessimistic case; if they used a 4090 or A100, real costs are 2–3× lower.

### 2.2 Model × GPU

Key: ✅ sustains native fps · ⚠️ borderline (±10%) · ❌ below real time · — does not fit in VRAM or does not apply. **All cells are estimates** except those marked **M** (measured by the authors).

| Model (native fps, res) | GPU | Est. fps | Streams / GPU or node | $/student-min (est.) |
|---|---|---|---|---|
| **Live Avatar** 14B (25 fps playback, 720×400) | **5× H100** | **M 20.9** (paper) → **M 45** (v1.1 claim) | 1 per node | **$0.41** |
| | 5× H200 | ~23 / ~50 | 1 | $0.48 |
| | 1× H100 (FP8) | M 5 (paper bf16) → ~10–12 with v1.1 | ❌ offline only | – |
| | 1× B200 | ~10–20 | ❌ (⚠️ only if v1.1 gains stack fully) | – |
| | 4× H100 (3-step version, planned) | unknown | – | ~$0.33 if it reaches 25 fps |
| **SoulX-FlashTalk** 14B (25 fps, 720×416) | **8× H100** | **M 32** | 1 per node | **$0.66** |
| | 4× B200 | ~25–32 (parallel scaling uncertain) | 1 ⚠️ | $0.57 |
| | 1× H100/H200 | not real-time (>64 GB; speed unpublished) | ❌ | – |
| **Avatar-Forever** 22B (25 fps, 768×512) | **1× H100** | **M 27.2** | 1 ⚠️ (only 9% headroom; ~75–80 GB VRAM est.) | **$0.082** |
| | **1× H200** | ~30 | 1 ✅ (VRAM headroom) | **$0.096** |
| | 1× B200 | ~54 | 2 (192 GB fits two copies, est.) | $0.072 |
| | 1× A100-80GB | ~12 | ❌ | – |
| | L40S 48 GB | does not fit in bf16 | — | – |
| **AvatarForcing** 1.3B (25 fps, 832×480) | 1× H100 | M ~29 (GPU unnamed) | 1 | $0.082 |
| | 1× B200 | ~58 | 2 | $0.072 |
| | L40S / A100 | ~12–13 | ❌ (✅ if the paper actually used a 4090/A100; unverified) | – |
| **LiveTalk** 1.3B (16 fps output, 512×512) | 1× H100 | M 24.8 (GPU unnamed) | 1 (at 16 fps output) | $0.082 |
| | 1× B200 | ~50 | 3 at 16 fps (2 at 25 fps) | $0.048–0.072 |
| | L40S | ~10 | ❌ at 16 fps (unless measured on a 4090) | – |
| **AURA-1.3B** (16 fps native, 576×576) | 1× H100 | **M 20.7** (paper) / **M ~16** (public code) | 1 | $0.082 |
| | 1× B200 | ~32–41 | 2 | $0.072 |
| | A100 / L40S | ~7–9 | ❌ | – |
| **SoulX-FlashHead Pro** 1.3B (25 fps, ~512) | 1× L40S | ~11 | ❌ | – |
| | 1× A100-80GB | ~13–22 (depends on whether the 10.8 fps reference was a 4090 or an H20) | ❌/⚠️ | – |
| | **1× H100** | ~28–49 | 1 (maybe 2) | **$0.041–0.082** |
| | 1× B200 | ~57–98 | 2–3 | $0.048–0.072 |
| **SoulX-FlashHead Lite** 1.3B (25 fps) | 1× L4 | ~30 | 1 ⚠️ | $0.014 |
| | 1× A10 | ~40 | 1 | $0.019 |
| | **1× L40S** | ~100 (M 96 on 4090) | **3** (M: 3 on 4090) | **$0.0127** |
| | 1× A100-80GB | ~114 | 4 | $0.0129 |
| | 1× H100 | ~250 | ~8–10 | $0.008–0.010 |
| **Ditto** 0.2B + TRT (25 fps) | 1× A10 | ~25–30 | 1 ⚠️ | $0.019 |
| | 1× L40S | ~55–65 | 2 | $0.019 |
| | 1× A100 | ~45–55 | 2 | $0.026 |
| **AVTR-1** (25 fps) | 1× L4 | **M 24.8** (202 ms per 200 ms chunk) | 1 ⚠️ | $0.014 |
| | 1× A10 | ~27–30 | 1 | $0.019 |
| | 1× L40S | ~60 (M: L40 84 ms per chunk ≈ 59 fps) | 2 | $0.019 |
| | 1× A100 | **M ~55** | 2 | $0.026 |
| **MuseTalk 1.5** (25 fps, lips only, needs base video) | 1× A10 | ~30 (M "30+ on V100"; A10 ≈ V100) | 1 | $0.019 |
| | 1× L40S | ~70–90 | 2–3 | $0.013–0.019 |
| **TalkLikeYou** (25 fps) | 1× A10 | ~23–27 (M 30+ on 3090) | 1 ⚠️ | $0.019 |
| | 1× L40S | ~60–80 | 2–3 | $0.013–0.019 |

T4 runs nothing on this list in real time except possibly MuseTalk or TalkLikeYou at reduced resolution (unverified).

**Per-student cost in practice:** a 30-minute lesson costs about $12.3 on Live Avatar, $19.7 on FlashTalk, $2.5–2.9 on Avatar-Forever and $0.40 on FlashHead Lite (all est.).

---

## 3. Recommendation: top 3 to test on our teacher

| Test | Model + GPU | Why | What to measure first |
|---|---|---|---|
| **1** | **Live Avatar v1.1 on Modal `H100:5`** (single-H100 FP8 offline mode for quick looks) | It is a LoRA on **Wan2.2-S2V-14B, the exact look the owner approved**. It has the strongest long-session evidence (10,000 s), the half-body and full-body framing we want, and real-time code shipped. Cost ~$0.41/student-min (est.). | Sustained fps and TTFF on 5× H100 with FP8 + compile; lip sync on fusha clips; hand quality at waist-up framing; 30-minute identity drift. |
| **2** | **Avatar-Forever on 1× H200** (or 1× H100 if VRAM fits) | The **only waist-up model with gestures that claims ≥25 fps on a single GPU** (27.2 fps on 1× H100, 768×512). It is 5× cheaper than Live Avatar (~$0.08–0.10/min, est.). The LTX-2.3 base gives a photoreal, non-CG look. | Whether real-time streaming really works end to end (TTFF is unpublished, and the repo has no model card); identity from our teacher photo; VRAM peak; Arabic lip sync. |
| **3** | **SoulX-FlashHead: Pro on 1× H100, Lite on 1× L40S** | Our **cost floor and fallback**. It is photoreal head-and-shoulders, has a live public Space to try today, was trained on 15-language data, and costs ~$0.01–0.08/min (est.). It suits a tight presenter crop beside the whiteboard. | Whether head-and-shoulders framing is acceptable to the owner; Pro vs Lite quality; streams per L40S. |

**Reserve option:** if tests 1 and 2 fail on latency, try **SoulX-FlashTalk on `H100:8`**. It has the best published start-up time (0.87 s at 32 fps), but costs ~$0.66/min and uses a Chinese audio encoder, so Arabic is a bigger risk.

**Before spending GPU time:** have the owner watch the demo pages: liveavatar.github.io, the Avatar-Forever project page, soul-ailab FlashHead and FlashTalk pages, and aura.kyutai.org. The Live Avatar demos are the closest to the Wan look already approved.

---

## 4. Quality ceiling (offline, not live)

Speeds below are from comparison tables in the Live Avatar, AvatarForcing and FlashTalk papers. GPUs were often unstated.

| Model | Framing | Speed (paper tables) | Notes |
|---|---|---|---|
| InfiniteTalk (MeiGen, Wan2.1-14B) | Head to full body, dubbing | 5.1 fps with LightX2V LoRA; 4 steps | FlashTalk and AptAvatar are built on it. Its authors list real-time as future work. |
| MultiTalk (MeiGen) | Multi-person | ~0.27 fps | |
| Wan2.2-S2V-14B | Head to full body | 0.06–0.25 fps | The look the owner approved; the base of Live Avatar |
| OmniAvatar (14B) | Full body | 0.16 fps | |
| StableAvatar (1.3B) | Half/full body | 0.14–0.64 fps | |
| EchoMimic V2 / V3 | Half body + hands | ~0.5 fps | No real-time member of the family found |
| Hallo3 (5B) | Head / upper body | 0.10–0.26 fps | The real-time Hallo is Hallo-Live (joint audio; not fit) |
| HunyuanVideo-Avatar | Head to full body | ~0.07 fps | |
| FantasyTalking | Upper body | ~0.24 fps | |
| LatentSync 1.6 | Lips only (video-to-video) | Not real-time (unverified fps) | |
| Closed references: OmniHuman-1.5, Kling Avatar | Full body | – | No weights; for visual comparison only |

---

## 5. Honest limits: what is not possible live today

1. **No open model delivers Wan-quality waist-up video with clean hands at ≥25 fps on one cheap GPU.** The Wan-look 14B models need **5–8 H100-class GPUs per student**, about $0.4–0.7 per minute.
2. **Single-GPU real time means compromise.** You get either 1.3B head-centred models at 480–576p (FlashHead, AvatarForcing, LiveTalk, AURA) or one very new 22B model (Avatar-Forever) with only 9% fps headroom on an H100 and no published first-frame latency.
3. **Standing full body (legs, walking, reliable hands) live:** not available with open weights. StreamAvatar comes closest but has no weights. Hands remain a known weak spot (Live Avatar's user study; the FlashHead paper).
4. **Resolution:** live output tops out around 720×400 to 832×480 for body framing and about 512–576 square for heads. **Live 1080p is not possible**; plan on upscaling or a small video window next to our board renderer.
5. **Latency:** time to first frame ranges from 0.33 s (LiveTalk) and 0.87 s (FlashTalk) to 2.9 s (Live Avatar, paper). The LLM and TTS add to this. Some models also need audio look-ahead (0.48 s for AvatarForcing, about 1.3 s chunks for FlashHead).
6. **Arabic:** no model reports Arabic or fusha results. Encoders are English wav2vec2, Chinese wav2vec2, HuBERT, Mimi or Whisper. Lip sync usually transfers across languages, but pharyngeal and emphatic sounds and fast fusha delivery **must be tested**.
7. **Per-person fine-tuning:** among the 14B live models, none ships training code; Live Avatar lists it as TODO. Fine-tuning a distilled causal student without re-distilling is risky. For now, identity comes from the **reference image**. Ditto and MuseTalk do ship training code.
8. **Concurrency:** no 14B paper shows batching several students on one node, so assume 1 student per 5–8 GPUs. Multi-stream figures for small models are estimates, except FlashHead Lite's measured 3 streams per 4090.
9. **Cold starts:** 14B and 22B checkpoints (28–46 GB) take tens of seconds to load, so live sessions need warm pools. The 15% overhead assumes high utilisation; idle warm multi-GPU nodes can cost much more.
10. **Speeds are self-reported**, and several papers do not name the GPU (AvatarForcing, LiveTalk, LeapTalk). Live Avatar's own pages disagree (20 vs 45 fps). Every cost above must be checked with a short benchmark.

---

## 6. Sources (all accessed 3 Dec 2026)

**Live candidates**
- Live Avatar: https://github.com/Alibaba-Quark/LiveAvatar ; https://arxiv.org/abs/2512.04677 (v3 HTML: https://arxiv.org/html/2512.04677v3) ; https://liveavatar.github.io/ ; https://huggingface.co/Quark-Vision/Live-Avatar. The "TTFF 1.21 s" figure comes from a secondary search summary (**unverified**).
- SoulX-FlashTalk: https://arxiv.org/html/2512.23379v3 ; https://github.com/Soul-AILab/SoulX-FlashTalk ; https://huggingface.co/Soul-AILab/SoulX-FlashTalk-14B ; https://soul-ailab.github.io/soulx-flashtalk/
- Avatar-Forever: https://arxiv.org/abs/2608.12107 (HTML: https://arxiv.org/html/2608.12107) ; https://github.com/leeruibin/avatarforever ; https://huggingface.co/LetsThink/AvatarForever ; https://leeruibin.github.io/avatarforever-project-page/
- AvatarForcing: https://arxiv.org/abs/2603.14331 (HTML: https://arxiv.org/html/2603.14331) ; https://github.com/KlingAIResearch/AvatarForcing ; https://cuiliyuan121.github.io/AvatarForcing/
- SoulX-FlashHead: https://arxiv.org/abs/2602.07449 (HTML: https://arxiv.org/html/2602.07449) ; https://github.com/Soul-AILab/SoulX-FlashHead ; https://huggingface.co/Soul-AILab/SoulX-FlashHead-1_3B ; https://huggingface.co/spaces/Soul-AILab/SoulX-FlashHead
- LiveTalk: https://github.com/GAIR-NLP/LiveTalk ; https://arxiv.org/abs/2512.23576 (HTML: https://arxiv.org/html/2512.23576)
- AURA (Kyutai): https://arxiv.org/abs/2611.26540 ; https://github.com/kyutai-labs/aura ; https://huggingface.co/kyutai/AURA-1.3B ; https://aura.kyutai.org/ ; https://www.digitalapplied.com/blog/kyutai-aura-live-speech-avatar-single-gpu (secondary)
- LeapTalk: https://arxiv.org/abs/2608.00079 ; https://github.com/zhangrongxiang/LeapTalk
- Ditto: https://github.com/antgroup/ditto-talkinghead ; https://arxiv.org/abs/2411.19509 ; https://digital-avatar.github.io/ai/Ditto/
- AVTR-1: https://huggingface.co/avaturn-live/avtr-1 ; https://arxiv.org/abs/2609.22913 ; https://avtr-1.avaturn.live/
- TalkLikeYou: https://github.com/BQ-Wang0511/TalkLikeYou
- MuseTalk: https://github.com/TMElyralab/MuseTalk

**Excluded / reference**
- Hallo-Live: https://github.com/fudan-generative-vision/Hallo-Live
- TaoMate: https://github.com/TaoLiveAIGC/TaoMate
- AptAvatar: https://github.com/TaoLiveAIGC/AptAvatar
- Omni-LiveAvatar: https://github.com/Aoko955/Omni-LiveAvatar
- StreamAvatar: https://streamavatar.github.io ; https://arxiv.org/abs/2512.22065
- Lip Forcing: https://github.com/cvlab-kaist/LipForcing
- IASA: https://github.com/Beijia11/IASA
- TalkingMachines: https://github.com/aaxwaz/TalkingMachines
- JoyStreamer-Flash: https://arxiv.org/abs/2512.11423
- FlashLips: https://arxiv.org/abs/2512.20033
- JoyVASA: https://github.com/jdh-algo/JoyVASA
- SekoTalk: https://www.sensetime.com/en/news/51170275/ ; https://github.com/OpenSenseNova/SekoTalk
- Wan-Streamer: https://huggingface.co/papers/2606.25041 ; https://arxiv.org/abs/2607.04443
- OmniMate: https://arxiv.org/abs/2607.23023
- InteractiveAvatar: https://arxiv.org/abs/2606.22905
- Super Star: https://arxiv.org/abs/2608.24909
- InfiniteTalk: https://github.com/MeiGen-AI/InfiniteTalk
- Survey list: https://github.com/Kedreamix/Awesome-Talking-Head-Synthesis

**GPU ratios:** based on NVIDIA's published dense bf16 TFLOPS and memory bandwidth for each card. These are my assumptions, not measurements (**estimate**).
