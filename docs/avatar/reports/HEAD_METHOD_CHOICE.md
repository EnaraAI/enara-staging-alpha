# Head method choice (Plan B, step 0)

*2 Dec 2026. Research only: no code, no GPU. All licences were read from the repos' LICENSE files on 2 Dec 2026.*

## Recommendation

**Method: RGBAvatar** (Li et al., CVPR 2025 Highlight, arXiv 2503.12886, Mar 2025). **Tracker: VHAP** (already working for us; R&D only). **Browser: our extension of LAM_WebRender** (MIT).

- **What it is.** About 60k Gaussians are bound to the triangles of a FLAME mesh that has teeth. It adds 20 learned "Gaussian blendshapes" that are mixed linearly. A tiny 3-layer MLP turns the expression and pose numbers into those 20 weights.
- **Why it fits.** Teeth are 60 extra triangles, as in GaussianAvatars. VHAP and LAM already use the same FLAME-with-teeth mesh. The paper reports about 80 s of training for a 2-minute video on an RTX 3090 and about 400 fps rendering.
- **Browser path.** Per frame the work is a mesh deform, a 20-term linear blend and a small MLP. That is light enough for WebGL. GALA (Oct 2026) runs the same kind of model at 60 fps in a phone browser. WebAvatar (CVPR 2026) does Gaussian blendshapes in WebGPU at 120 fps on phones, and its code is MIT / Apache-2.0.
- **Driving.** The FLAME expression comes from ARKit-52 weights through one fixed 52→100 linear map. We compute that map once from the ARKit-on-FLAME shapes that `lam_driver.py` already uses. Audio2Expression and the Arabic viseme engine then drive the head without any change.
- **Realism gain over LAM (expected; gate 1 will show it).**
  - The teeth, inner mouth, lip texture, wrinkles and the sides of the head up to about ±30° are learned from the teacher's own video instead of guessed from one photo.
  - Expression-dependent detail (folds, mouth corners) comes from the blendshapes. LAM has none.
  - These parts stay weak:
    - views beyond about ±30° and the back of the head;
    - anything that Veo itself renders inconsistently, such as teeth that change shape between frames;
    - expressions that the clips never show.

**Fallback 1: Gaussian Blendshapes** (Ma et al., SIGGRAPH 2024). Its separate mouth-interior Gaussians ride on the jaw, and it is tied to FLAME's 50 expression shapes. With our small dataset, that tie may generalise better to unseen Arabic mouth shapes. It trains in about 25 min. Its code is GPL-3, which is fine for training on our own servers. **Run both at gate 1; it costs minutes.**

**Fallback 2 (lowest browser risk):** the same model with the blendshapes turned off, meaning static Gaussians bound to FLAME + teeth. This is GaussianAvatars-style, and RGBAvatar's own "w/o blendshape" ablation is this setup. It plays in LAM_WebRender with only a binding change, but it shows less wrinkle and mouth-corner detail.

**Data:** 3–4 clips of 8 s give about 750 frames. The papers train on 1–3 minutes of video (2.5k–5k frames). **Ask for 10–12 clips:**
- talking, including some Arabic, with wide-open vowels and visible teeth, plus smiles and turns to ±30°;
- a **plain solid background** (so we can chroma-key instead of using matting networks);
- one clip held back for testing.

## Comparison

| Method (venue, date) | Teeth / mouth | Driving | Browser feasibility | Train time (paper) | Code licence | Commercial? |
|---|---|---|---|---|---|---|
| **RGBAvatar** (CVPR 2025, Mar 2025) | 60 teeth triangles + learned blendshapes; photoreal mouth and wrinkles in the paper's comparisons | FLAME expression + pose → MLP → 20 bases | Good: linear blend + tiny MLP; needs a LAM_WebRender extension | ~80 s (RTX 3090, 2-min video) | MIT | Code yes. Dependencies no (see below) until swapped → **yes after swaps** |
| Gaussian Blendshapes (SIGGRAPH 2024, Apr 2024) | Separate mouth-interior Gaussians (teeth billboards) on the FLAME jaw | FLAME 50 expressions, linear, + LBS | Possible but heavy: 70k Gaussians × 50 bases is about 100 MB before pruning | 25 min (A800) | GPL-3 | Unclear: GPL is fine for internal training; same dependency swaps needed |
| FlashAvatar (CVPR 2024) | Faces added to close the mouth cavity; paper: without them the teeth blur | FLAME → per-Gaussian MLP offsets | Hard: an MLP per Gaussian per frame (could be distilled, as GALA does) | "minutes" (RTX 3090); 10k Gaussians | MIT | Yes after dependency swaps |
| SplattingAvatar (CVPR 2024) | No mouth interior (bare FLAME) | Mesh (FLAME) | Proven: Unity, 30 fps on iPhone 13 | 30k iterations | CC BY-NC-SA 4.0 | **No** |
| GaussianAvatars + VHAP (CVPR 2024) | Teeth triangles on FLAME (same as LAM) | FLAME | Easiest: the same data model as LAM | 600k iterations multi-view; RGBAvatar reports it is about 10× slower than RGBAvatar when monocular | CC BY-NC-SA 4.0 + Toyota "no commercial use" notice (both repos) | **No** |
| MonoGaussianAvatar (2024) | Learned deformation; good teeth in the paper | FLAME → deformation MLP | Poor (MLP per point) | **9 h** | MIT | Fails the 2 h limit |
| Gaussian-Head-Avatar (Xu, CVPR 2024) | Good | MLP | Poor | n/a | Tsinghua non-commercial | **No**; also needs multi-view capture |
| HeadGaS (ECCV 2024) | Separate teeth Gaussians emerge | 3DMM-weighted features + MLP | Medium | n/a | No public code found | n/a |
| Gaussian Head & Shoulders (ICLR 2025) | Head Gaussians + neural-texture torso | FLAME + LBS | Medium (130 fps in its MLP-free mode) | ~2 h (RTX 4080) | No public code found | n/a |
| HRAvatar (CVPR 2025) | Good; relightable | Its own expression encoder (built on SMIRK) | Heavy (PBR shading) | n/a | Apache-2.0 | Code yes; dependencies are non-commercial (nvdiffrast, Inria rasteriser, FLAME) |
| FATE (CVPR 2025) | Good; fills in the back and sides of the head with a SphereHead prior | FLAME | Medium | n/a | MIT | Unclear (SphereHead weights) |
| FlexAvatar (SIGGRAPH Asia 2025) | One-shot / few-shot | FLAME | Has a viewer | n/a | CC BY-NC 4.0 | **No** |
| GALA (arXiv, 1 Oct 2026) | Distils avatars into blendshapes | FLAME | **60 fps in a phone browser** | n/a | No licence file | **No** (reference only) |
| LAM (today) | Teeth mesh, but teeth guessed from one photo | ARKit-52 | Working (LAM_WebRender) | One-shot | Code Apache-2.0; weights **CC BY-NC** (`LICENSE_WEIGHT`) | No (weights) |

**Mesh plus neural texture** (FLARE / BakedAvatar style) was not pursued. It is weaker on hair and mouth interior than Gaussians, and it is no easier in the browser than LAM_WebRender.

## Dependency licences (the real blocker)

None of the per-teacher methods ship pretrained weights. Each teacher's model is trained by us, so the licence question sits in the dependencies:

| Dependency | Licence | Commercial | Clean replacement |
|---|---|---|---|
| Inria `diff-gaussian-rasterization` / `simple-knn` (used by every candidate; RGBAvatar uses a modified fork) | Inria/MPII: research only | No | **gsplat** (Apache-2.0); supports batched rendering |
| nvdiffrast | NVIDIA Source Code Licence: "non-commercially … research or evaluation only" | No | PyTorch3D (BSD) or plain PyTorch |
| FLAME 2020 / 2023 | MPI: non-commercial; also forbids training models for commercial use | No | **FLAME 2023 Open**, CC-BY 4.0 (released Nov 2025, with code to convert expressions from FLAME 2023; credit required) |
| VHAP (our tracker) | CC BY-NC-SA 4.0 + Toyota notice | No | Our own tracker: MediaPipe Face Landmarker (Apache-2.0: landmarks + ARKit-52) as the start, then a photometric fit of FLAME Open with gsplat/PyTorch3D |
| metrical-tracker, MICA, INSTA preprocessing, DECA | MPI: non-commercial | No | Same as above |
| pixel3dmm | CC BY-NC 4.0 | No | Same as above |
| SMIRK | Code MIT, but trained on FLAME 2020 | Unclear | Same as above |
| Matting and face parsing (RVM, BiSeNet trained on CelebAMask-HQ) | GPL-3 / dataset non-commercial | Unclear / No | Veo with a solid background + chroma key; MediaPipe for the mouth region |
| ARKit-on-FLAME shapes (`flame_arkit_bs.npy`, from LAM's assets) | Derived from FLAME 2023, inside LAM's bundle | No | Rebuild the 52 shapes on FLAME 2023 Open |
| LAM_WebRender, GaussianSplats3D, antimatter15/splat, Spark, WebAvatar | MIT (WebAvatar's Rust port: Apache-2.0) | Yes | n/a |

**Bottom line:** gate 1 can run now under the R&D decision already recorded in `avatar-lhm/LICENSES.md`. Before the first paying customer, the stack becomes commercially clean with:
- RGBAvatar (MIT), with its rasteriser swapped for gsplat;
- FLAME 2023 Open;
- our own tracker (MediaPipe + a photometric fit);
- chroma-key backgrounds;
- the MIT browser renderer.

No licence from a third party is needed. That is about 1–2 weeks of engineering, mainly the tracker.

## Veo terms

*I am not a lawyer. These are the plain readings of the terms.*

- **Gemini app (consumer).** The Google Terms of Service (effective 30 Jul 2026) say "Google won't claim ownership" of generated content, so using the clips themselves is fine. However, the abuse list forbids **"using AI-generated content from our services to develop machine learning models or related AI technology."** Training a per-teacher neural head on those clips is arguably exactly that. **Don't make training clips in the Gemini app.**
- **Gemini API, paid tier** (Additional Terms effective 23 Mar 2026). Google likewise claims no ownership. The only restriction on training is "models that compete with the Services", and a head avatar does not compete. Free-tier content may be used by Google, and the EEA, UK and Switzerland require the paid tier.
- **Vertex AI** (Google Cloud Service Specific Terms §17, §20). Generated output counts as Customer Data, and Google asserts no ownership. The restrictions only cover competing products or "models similar to a Google Model". This route also comes with Google's generative-AI indemnity.
- **→ Generate the clips with Veo through the paid Gemini API or Vertex AI.**
- **Other conditions in every route:**
  - Veo always embeds an invisible SynthID watermark.
  - The Prohibited Use Policy forbids impersonating real people and passing AI content off as human-made. The teachers are fictional, so tell students the teacher is AI-generated.

## Arabic text → visemes

- **Ready-made Arabic map:** no open, standard Arabic phoneme-to-viseme map exists. The best public reference is **Amazon Polly's Arabic (arb) IPA→viseme table**. It is coarse: ع/ح/خ/ق all map to "k", emphatics map like plain consonants, and there is no lip-rounding change for emphatics. Our rules engine should be finer.
- **Grapheme-to-phoneme for diacritised fusha:**
  - Nawar Halabi's **Arabic-Phonetiser** is the right rule set, but it is CC BY-NC 4.0, so we read it and don't copy it. Its GPL-3 port, ara-pronunciation-tool, inherits that problem.
  - **espeak-ng** (GPL-3; Piper already uses it) can phonemise diacritised Arabic when run as a separate process.
  - **CAMeL Tools** (MIT) can normalise text.
  - **libtashkeel** (MIT) can add missing harakat.
- **For testing:** LRW-AR (2024, 20k word-level lip-reading clips) can serve as a check set.
- **Conclusion:** writing our own rules engine is justified. It is a small table plus context rules: shadda, tanwin, sun letters, emphatic spread, and pharyngeal jaw opening.

## TTS with timing events

| TTS | Arabic timing output | Notes |
|---|---|---|
| **Azure Speech** | **Viseme ID events (22 IDs, timed) for all Arabic locales**, including ar-EG and ar-SA | **No 3D blend shapes for Arabic**: the locale table lists blend shapes only for en-\*, de-\* and a few others. Cheap, with a free monthly tier. |
| Amazon Polly | Viseme speech marks with timing | Zeina (MSA, standard engine); Hala / Zayd (Gulf, neural). Uses the coarse viseme table above. |
| ElevenLabs | Character-level timestamps (`/with-timestamps`, also streaming) | No visemes, but character timing on the diacritised text is **the best input for our rules engine**. Arabic alignment is not yet tested. |

**Plan:** time our engine from character or word timing; Azure viseme IDs can serve as a cross-check. Keep Audio2Expression for brows, blinks and the head. Our current Piper voices are test-only because of their licences.

## Sources (accessed 2 Dec 2026)

**Head methods**
- RGBAvatar: arxiv.org/abs/2503.12886 (17 Mar 2025); github.com/gapszju/RGBAvatar (MIT, 2025)
- Gaussian Blendshapes: arxiv.org/abs/2404.19398 (May 2024; Table 3 gives timings); github.com/zjumsj/GaussianBlendshapes (GPL-3)
- FlashAvatar: arxiv.org/abs/2312.02214; github.com/USTC3DV/FlashAvatar-code (MIT, 2024)
- SplattingAvatar: arxiv.org/abs/2403.05087; github.com/initialneil/SplattingAvatar (README: CC BY-NC-SA)
- GaussianAvatars: github.com/ShenhanQian/GaussianAvatars (LICENSE.md, Toyota notice; 600k iterations in `arguments/__init__.py`)
- VHAP: github.com/ShenhanQian/VHAP (`add_teeth` in `vhap/model/flame.py`)
- MonoGaussianAvatar: arxiv.org/abs/2312.04558 (Table 2: 9 h); MIT
- Gaussian-Head-Avatar: github.com/YuelangX/Gaussian-Head-Avatar (Tsinghua licence)
- HeadGaS: arxiv.org/abs/2312.02902 (ECCV 2024)
- Gaussian Head & Shoulders: arxiv.org/abs/2405.12069 (ICLR 2025; about 2 h on an RTX 4080)
- HRAvatar: github.com/Pixel-Talk/HRAvatar (Apache-2.0)
- FATE: github.com/zjwfufu/FateAvatar (MIT)
- FlexAvatar: tobias-kirschstein.github.io/flexavatar, arxiv.org/abs/2512.15599 (CC BY-NC)
- GALA: ramazan793.github.io/gala, arxiv.org/abs/2610.02207 (1 Oct 2026)
- WebAvatar: gapszju.github.io/webavatar, arxiv.org/abs/2605.01854 (CVPR 2026; github.com/1231234zhan/webavatar MIT)
- LAM: github.com/aigc3d/LAM (`LICENSE_WEIGHT`, CC BY-NC 4.0)

**Rasterisers and FLAME**
- graphdeco-inria/diff-gaussian-rasterization (LICENSE.md)
- NVlabs/nvdiffrast (LICENSE.txt)
- nerfstudio-project/gsplat (Apache-2.0)
- flame.is.tue.mpg.de (news item of 11/25 and model licence page)

**Browser renderers**
- github.com/aigc3d/LAM_WebRender (MIT)
- npm `gaussian-splat-renderer-for-lam` 0.0.9-alpha.2 (MIT)

**Google terms**
- policies.google.com/terms (effective 30 Jul 2026)
- ai.google.dev/gemini-api/terms (effective 23 Mar 2026)
- cloud.google.com/terms/service-terms (§17, §20)
- policies.google.com/terms/generative-ai/use-policy

**Arabic and TTS**
- docs.aws.amazon.com/polly/latest/dg/ph-table-arabic.html
- learn.microsoft.com/azure/ai-services/speech-service/language-support?tabs=tts#visemes
- elevenlabs.io/docs/api-reference/text-to-speech/convert-with-timestamps
- github.com/nawarhalabi/Arabic-Phonetiser (CC BY-NC 4.0)
- espeak-ng (GPL-3)
- CAMeL-Lab/camel_tools (MIT)
- mush42/libtashkeel (MIT)
- arxiv.org/abs/2402.11520 (LRW-AR)
