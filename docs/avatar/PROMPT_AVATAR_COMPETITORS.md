# Prompt: How do Anam and the other real-time avatar companies actually work?

Copy everything below the line into Claude (deep research / web research mode works best).

---

You are a senior ML and real-time-systems researcher. I am building my own **live, photoreal AI teacher avatar**. It speaks Modern Standard Arabic, has a full or half body, stands next to a whiteboard, and runs on our own GPUs. I want to understand, **as precisely as public evidence allows**, how the leading real-time avatar companies build their products, so I can decide what to copy, what to buy, and what to build.

## Companies to cover
- **Anam (anam.ai): the main focus.**
- HeyGen (Interactive Avatar / Streaming Avatar)
- Tavus (Conversational Video Interface, Phoenix models)
- Synthesia
- D-ID (real-time agents)
- Soul Machines
- Hedra
- Simli
- Character.ai's avatar/video features, if any
- Any other company you find that streams a photoreal talking avatar live (latency under about 1.5 s)

## For each company, find out (and say how you know)
1. **Rendering approach:**
   - 2D neural video: a talking-head GAN or diffusion model, warping a single image, or re-rendering a pre-recorded base video;
   - 3D / Gaussian avatar;
   - a game engine (e.g. Unreal MetaHuman);
   - a hybrid.
   - Is the face generated every frame, or is only the mouth or face region redrawn over recorded footage?
2. **Model names and papers:** their own models (e.g. Tavus Phoenix-1/2/3, Anam's "CARA" or similar, HeyGen's), any published papers, tech reports, or blog posts. Also any open-source models they are built on or derived from (e.g. Wav2Lip, MuseTalk, LivePortrait, SadTalker, EMO, Hallo, Ditto, InfiniteTalk, Wan, LatentSync).
3. **How a new avatar is created:**
   - from one photo, from a short video (how many minutes), or from a studio capture;
   - how long training takes;
   - whether there is per-person fine-tuning.
4. **Body:**
   - head-only, head and shoulders, half body, or full body;
   - whether hands and gestures are generated or come from the base video;
   - how they avoid repetitive idle loops.
5. **Real-time pipeline and latency:**
   - the speech recognition, LLM and text-to-speech stack, and which vendors;
   - the video model;
   - WebRTC or other streaming;
   - the end-to-end latency they claim and what independent tests measured;
   - how they handle interruptions and turn-taking;
   - listening behaviour (nods, eye contact).
6. **Lip sync quality, and support for Arabic** (Modern Standard Arabic and dialects). Any demos or reviews in Arabic.
7. **GPU and cost:**
   - which GPUs per concurrent stream, if anything leaks (job posts, talks, investor material, infra blog posts, cloud case studies);
   - their public price per minute;
   - your estimate of their gross margin.
8. **Resolution, fps and artifacts** commonly reported by users: teeth, profile views, hands, flicker.
9. **What makes it feel human:** micro-expressions, blinking, gaze, emotion control, response timing, and any "personality" or "emotion" features.

## Sources to use (prioritise in this order)
1. Engineering blogs, research pages, arXiv papers, conference talks (CVPR, SIGGRAPH, NeurIPS) by their staff.
2. API and developer documentation (it often reveals the architecture: e.g. "upload a 2-minute training video" implies per-person training on a base video).
3. Patents and patent applications filed by the companies or their founders.
4. Job postings (they reveal the stack: "WebRTC", "TensorRT", "Gaussian splatting", "diffusion distillation").
5. Founder interviews, podcasts, investor announcements.
6. Independent reviews, benchmarks and teardown videos.
7. Forum discussions (Reddit, Hacker News, Discord) only to corroborate, clearly marked as weaker evidence.

## Output (in Egyptian Arabic, with technical terms in English)
1. **A comparison table:** company × (rendering approach, body coverage, avatar creation input, latency, Arabic support, price per minute, confidence level).
2. **One section per company:** what they almost certainly do, what they probably do, and what is unknown. Each claim gets a source link and a confidence tag: **confirmed / likely / speculative**.
3. **The common patterns:** what most of them do the same way, e.g. "re-render the mouth region over a looped base video" versus "generate every frame".
4. **The open-source building blocks** that reproduce each company's approach today, with a realistic quality gap.
5. **Recommendations for us:** which approach gives the most human-feeling live full or half-body teacher at the lowest GPU cost per student, and what we should copy first. Our current approach for comparison:
   - a per-teacher library of video clips generated with Wan 2.2, chained live by lesson events;
   - MuseTalk redrawing the mouth live on one cheap GPU;
   - the whiteboard rendered separately in the browser.
6. **Open questions** that only an experiment can answer.

## Rules
- Do not invent architecture details. If something is not public, say "not public" and give your best inference, labelled as speculation, with the reasoning.
- Put the date next to every source (this field moves monthly).
- Prefer 2025–2026 information; flag anything older than 12 months.
