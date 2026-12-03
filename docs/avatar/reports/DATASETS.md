# Ready datasets for the ENARA teacher (head + body + hands + Arabic speech)

*Research only, 2 Dec 2026. No downloads, no GPU, no spending. Plan reference: `PLAN_HEAD_BODY.md` (steps r0–r3, j0–j5).*

## How this was checked, and how much to trust it

- This session could **not open pages directly**: huggingface.co, arxiv.org and osf.io were blocked by the network policy. Every fact below comes from **search-engine extracts of primary pages** (official project pages, GitHub READMEs and LICENSE files, Hugging Face dataset cards, papers). Facts are marked:
  - **V**: seen in an extract of a primary source (official page, repo, dataset card, paper).
  - **S**: secondary source only (mirror, survey, aggregator) or conflicting sources.
  - **U**: unverified, from prior knowledge. Check before relying on it.
- Before anyone signs or downloads anything, **open each LICENSE / terms page and read it yourself**. Several licences below had conflicting reports.

## The short answer to "find ready datasets that contain all of this with high realism"

1. **No dataset contains it all.** None has Arabic speech, studio-quality multi-view head and body, hands and teaching gestures together. The closest all-in-one captures are TalkBody4D, BEAT2, Embody 3D and Goliath-4. All are English or silent, and all are research-only.
2. **Almost every high-realism human dataset is non-commercial (NC).** For a company building a paid product, "non-commercial research only" normally rules out training production models on it, and arguably even internal R&D for that product. NC datasets are safe only for **reading papers, looking at samples and private benchmarking that ships nothing**. Even that is a grey zone, so ask a lawyer.
3. **No dataset lets us use a captured person as our teacher's face or body.** Using a subject's likeness as a product avatar is forbidden or unlicensed in every dataset reviewed. Option (b) in the brief is "no" across the board.
4. **Arabic:** large Arabic talking-face video does exist (**ViSpeR: about 1,200 h of Arabic**; ArEnAV; TalkVid has some Arabic; LRW-AR has 100 MSA words). All of it is YouTube-sourced and NC or "other". There is **no studio, multi-view, Arabic, phoneme-aligned** dataset.
5. **So the realistic and commercially clean path is to record our own consented teachers and actors** (see the "Recording our own" section). Public datasets play a supporting role: benchmarks, method choice, and possibly an Arabic lip-sync scorer if we obtain a licence.

---

## 1. Talking heads with audio (monocular, in-the-wild)

| Dataset | Contents | Scale / resolution | Languages (Arabic?) | Annotations | Licence (commercial? likeness?) | Access | Plan step: (a) general model / (b) identity |
|---|---|---|---|---|---|---|---|
| **ViSpeR** (TII, UAE, 2024) | Audio-visual speech clips, TEDx plus "wild" YouTube | **Arabic about 1,200 h** (largest language; 1.06M Arabic clips) **V** | **Arabic (dialects plus MSA mix; MSA share not stated)**, French, Spanish, Chinese | Transcripts (sentence level) **V** | **CC BY-NC 2.0** (HF card) **V**. No commercial use, no likeness use | HF `tiiuae/visper` (YouTube IDs and processing) | **(a)** Best source to train an **Arabic lip-sync scorer** (SyncNet-style, for the gate-r number) and a **general Arabic letter→mouth prior** (r3). It is also an evaluation set for the generated clips in r1. Only usable with a licence from TII for commercial work. **(b)** No |
| **ArEnAV** (MBZUAI, ICLR 2026) | Real plus deepfake Arabic and Arabic-English videos | 387k videos, 765 h (real and fake mixed); real clips drawn from ViSpeR Arabic **V** | **MSA plus Egyptian, Levantine and Gulf**, code-switching **V** | Real/fake labels, transcripts **S** | Gated, end-user agreement (EULA). Exact licence not found **U**. Likeness: no | HF `kartik060702/ArEnAV-Full`, gated **S** | **(a)** The **fake** half is useful as a **test that our lip-sync score separates good from bad Arabic lip sync** (gate r). **(b)** No |
| **LRW-AR** (2024/2025) | Word-level lip-reading clips from Arabic TV news on YouTube | 20,000 clips, **100 MSA words, 36 speakers** **V** | **MSA (news anchors)** **V** | Word labels only | OSF lists the licence as "Other" **V**; terms unverified. Likeness: no | OSF `osf.io/rz49x`, project page `crns-smartvision.github.io/lrwar` | **(a)** Small, clean **MSA viseme check**. Do our r3 letter shapes look like real anchors saying the same words? Good for a tiny human-judged test. **(b)** No |
| **MuAViC** (Meta, 2023) | TED/TEDx audio-visual speech, 9 languages | 1,200 h total; **Arabic 16 h, 95 training speakers** **V** | **Arabic (MSA-leaning TED talks, U)** | Transcripts, translations | Licence not found in extracts; CC BY-NC 4.0 believed **U** | GitHub `facebookresearch/muavic` | **(a)** Small Arabic eval set for lip-sync scoring. **(b)** No |
| **TalkVid** (2025) | Curated talking-head clips, HD/4K | **1,244 h, 7,729 speakers**, 15 languages **V** | **Arabic listed** on the HF card **S**; share not given | Quality filters, captions | **CC BY-NC 4.0** (HF card, via search) **S**; code Apache-2.0. Likeness: no | HF `FreedomIntelligence/TalkVid` | **(a)** High-res reference for teeth and mouth realism (r2) and for an S2V model fine-tune. Research only. **(b)** No |
| **HDTF** (2021) | High-res YouTube talking faces | about 362 videos, **15.8 h**, 720p/1080p, about 300 subjects **S** | Mostly English (U); no Arabic known | none | **Conflicting:** CC BY 4.0 (survey) versus GPL-3.0 (repo index) **S**. Likeness: no | GitHub `MRzzm/HDTF` (YouTube links) | **(a)** Standard benchmark for lip sync and sharpness. **(b)** No |
| **MEAD** (2020) | Studio, **7 views**, 60 actors, 8 emotions × 3 intensities | about 40 h **S**, 1080p (U) | **English only** | Emotion labels | Licence text not retrieved **U** (believed research-only). Likeness: no | Project page `wywu.github.io/projects/MEAD` | **(a)** Emotion-to-mouth reference; multi-view check of mouth interior. **(b)** No |
| **CelebV-HQ** (2022) | Celebrity face clips | 35,666 clips, 15,653 ids, ≥512², about 65–68 h **V** | Mixed, unlabelled | 83 facial attributes | **Non-commercial research only; no commercial exploitation of videos or derived data** **V**. Likeness: no (celebrities) | GitHub `celebv-hq/CelebV-HQ` | **(a)** Research only. Low value to us. **(b)** No |
| **TalkingHead-1KH** (NVIDIA, 2021) | YouTube talking heads | 500k clips, about 80k >512² **V**; about 1,000 h by name **U** | Mixed, unlabelled | none | **Videos CC BY 3.0, scripts MIT** **V**. Commercial use of the copyright is allowed, but **subjects' likeness and publicity rights are not cleared** | GitHub `tcwang0509/TalkingHead-1KH` | **(a)** One of the few **commercially permissive** sources for a general talking-face model or scorer, after legal review. **(b)** No |
| **VoxCeleb2** (2018) | Celebrity interview clips | 6,112 ids, 1M+ utterances (U), about 2,400 h (U), low-res | 145 nationalities, some Arabic (share U) | Speaker IDs | **CC BY 4.0, copyright stays with the video owners** **V** (one mirror says BY-SA **S**). Likeness not cleared | KAIST/Oxford VGG pages | **(a)** Used to pre-train SyncNet. A permissive base for our lip-sync scorer before Arabic fine-tuning. **(b)** No |
| **AVSpeech** (Google, 2018) | Clean single-speaker YouTube clips | **4,700 h**, about 290k videos **V** | Many; **no language labels**; one paper estimates EN about 1,333 h, PT 337, ES 204… **Arabic share not found** **S** | Face box, time stamps | **CC BY 4.0** (annotations) **S**; video copyright and likeness not cleared | `looking-to-listen.github.io/avspeech` | **(a)** Permissive pool; would need language ID to find Arabic. **(b)** No |
| **Nexdata Arabic numerals lip video** (commercial vendor) | Phone front-camera recordings of Arabic numbers | 1,998 people, about 87 h, **640×480** **V** | **Arabic (digits only)** | Transcripts | Card says "Commercial License" (paid), but an HF commit says CC BY-NC-ND **S**. Conflicting | Buy from Nexdata (quote) | **(a)** Consented-looking but low-res and digits only. Weak fit. **(b)** No |
| **Shofo talking-head EN** (vendor, 2025) | Social-media talking heads | about 10,000 videos, about 186 h, time-aligned transcripts **V** | English | Transcripts | Gated; terms not visible. Consent unclear **U** | HF gated; founders@shofo.ai | Probably not useful (English, consent unclear) |

**Verdict for need 1:** ViSpeR is the only *large* Arabic resource. LRW-AR is the cleanest *MSA* one. Neither is studio quality, and neither is licensed for commercial training. For **teeth and mouth realism (r2)**, monocular YouTube data is the wrong tool; see section 2.

---

## 2. Multi-view / studio head captures

| Dataset | Contents | Scale / resolution | Languages | Annotations | Licence | Access | Plan step |
|---|---|---|---|---|---|---|---|
| **NeRSemble** (TUM, SIGGRAPH 2023) plus **NeRSemble 3D Head Avatar Benchmark** | 16 synced cameras, 7.1 MP, 73 fps; expressions, emotions, **spoken sentences** | **222 subjects, 4,700+ sequences, 31.7M frames** **V** | Mostly English (U) | Calibration; FLAME tracking available in the benchmark/VHAP pipeline (U) | Terms of Use you must accept; research-only believed **U** | Request form, about 1-day approval **V** | **(a)** The **best benchmark for r2** (teeth, mouth interior, skin pores at 7 MP). Test our improved RGBAvatar training on the official benchmark before spending on our teachers. **(b)** No |
| **Ava-256** (Meta Codec Avatars, NeurIPS 2024) | Dome capture plus headset IR captures | **256 subjects, 80 views**, about 5,000 frames/person, 4 TB **V** | English | Tracked mesh, keypoints, segmentations **V** | **CC BY-NC 4.0** **V** | GitHub `facebookresearch/ava-256` | **(a)** Mouth-interior and expression benchmark; universal-prior research. **(b)** No |
| **Multiface** (Meta, 2022) | Mugsy rig, 40–150 views, about 11 MP | **13 subjects**, includes **audio** **V** | English | Tracked meshes, UV textures **V** | **CC BY-NC 4.0** **V** | GitHub `facebookresearch/multiface` | **(a)** Small but very sharp speech plus multi-view data for teeth and tongue checks. **(b)** No |
| **RenderMe-360** (NeurIPS 2023) | 60 cameras, 2448×2048, 30 fps; expressions, hair, **speech** | **500 ids, 243M frames**, raw data released Jun 2024 **V** | English and Chinese (U) | FLAME fits, landmarks, matting (U) | Licence not retrieved **U** (application, research-only believed) | `renderme-360.github.io` | **(a)** Largest multi-view speech head set. Mouth benchmark. **(b)** No |
| **Goliath-4** (Meta, 2024) | Relightable heads **and hands**, full-body scans (casual and minimal clothing), **phone captures of the same people** **V** | 4 subjects **V** | English (U) | Gaussian head avatar, mesh body decoders **V** | **CC BY-NC 4.0** **V** | `meta.com/emerging-tech/codec-avatars/goliath4` | **(a)** Useful because it pairs **studio and phone captures of the same person**. Tells us how much phone capture loses (see own capture). **(b)** No |
| **NVFAIR** (NVIDIA, ECCV 2024) | Consented (IRB) talking monologues over video calls | 46 real subjects **V** | English | none | Request form; licence not stated **U** | NVIDIA research page | Low value (webcam quality). Notable only as an example of a **consented** set |
| 2024 audio-visual 16-camera set (arXiv 2411.18675) | 16 cams, 30 fps, high-quality audio | 6 native English speakers **S** | English | – | Release status unknown **U** | – | Reference design for our own capture |

**2025–2026:** the searches found **no new public multi-view speech head dataset** that beats NeRSemble or RenderMe-360. Newer head papers (2025–26) still benchmark on NeRSemble and Ava-256. Treat this as "not found", not as "does not exist".

---

## 3. Full-body humans, high realism (clothing, jackets, hands)

| Dataset | Contents | Scale / resolution | Clothing / hands | Annotations | Licence | Access | Plan step |
|---|---|---|---|---|---|---|---|
| **TalkBody4D** (Alibaba PixelAI, with TaoAvatar, CVPR 2025) | **Full-body talking with synced audio**, rich mouth plus gestures | 4 ids × 2 outfits; **60 views (48 body + 12 face), 4K**, about 6k frames/seq **V** (page counts 4–8 sequences) | Everyday clothes; gestures **V** | **SMPL-X fits**, calibration, mattes **V** | Gated. Academic redistribution only; no porn **V**; commercial use not granted (U) | HF `PixelAI-Team/TalkBody4D`, request form | **(a)** **Closest to our exact product** (Gaussian full-body talking avatar for mobile/AR). Use it to benchmark j0 candidates and the j3 head-on-body join. **(b)** No |
| **ActorsHQ** (Synthesia/TUM, HumanRF 2023) | 160 cameras, **12 MP**, 25 fps | 8 actors, 39,765 frames **V** | Casual (skirts, shorts) **V** | Calibration, meshes (U) | Licence not retrieved **U** (request form, research-only believed) | `synthesiaresearch.github.io/humanrf` | **(a)** Gold-standard realism benchmark for j0/j2. **(b)** No |
| **DNA-Rendering** (ICCV 2023) | 60 RGB cams (48 at 2448×2048 + 12 at 4096×3000), 8 depth, 15 fps | **500 actors**, many outfits and actions **V** | Wide clothing variety incl. outerwear (U); hand interactions (U) | SMPL-X, keypoints, mattes (U) | **Signed licence agreement, emailed from an institutional address** **V**; terms U (research-only believed) | `dna-rendering.github.io` | **(a)** Clothing benchmark (jackets) for j0/j2. **(b)** No. Institutional email is a barrier for a company |
| **MVHumanNet / MVHumanNet++** (CUHK-SZ, 2023/2025) | Multi-view daily-dress captures | **4,500 ids, 9,000 outfits** (about 7,000 after filtering) **V** | Daily clothes incl. jackets (U) | SMPL(-X), masks, keypoints, normals/depth in ++ **V** | **Non-commercial research and education only** **V** | GitHub `GAP-LAB-CUHK-SZ/MVHumanNet_plusplus`, ToU | **(a)** Body *prior* research (what LHM-type models train on). Not commercially usable. **(b)** No |
| **THuman2.1** (Tsinghua) | Static high-quality textured scans | **2,500 scans** **V** | Varied clothes | SMPL-X fits (U) | Agreement PDF, request by email **V**; NC believed **U** | `liuyebin.com/dataset.html` | **(a)** Static shape/clothing prior research. **(b)** No |
| **4D-DRESS** (ETH/MPI, CVPR 2024) | **4D textured scans** with garment labels | 64 outfits, 520+ sequences **V** | **Garments incl. outer layers** (U), loose clothes; useful for the jacket-stretch risk | Vertex-level garment semantics, SMPL(-X) **V** | Licence not retrieved **U** (ETH research licence believed) | `eth-ait.github.io/4d-dress` | **(a)** **Test the "jacket stretches when the arm lifts" risk** from the plan on real 4D data before j1. **(b)** No |
| **X-Humans / X-Avatar** (ETH, CVPR 2023) | Textured scans with body, **hands and face** | 20 subjects, 233 sequences **V** | Hands and face expression **V** | **SMPL-X** registrations **V** | Licence not retrieved **U** | X-Avatar project page | **(a)** Hands-plus-body expressiveness test for j0. **(b)** No |
| **People-Snapshot** (MPI, 2018) | **Monocular** video, person turning in A-pose | about 24 subjects (U) | Casual | SMPL (U) | MPI non-commercial (U) | MPI page | **(a)** The **capture protocol** most monocular methods (GaussianAvatar, 3DGS-Avatar, GART) expect. Copy it for j1. **(b)** No |
| **HuMMan** (S-Lab/SenseTime, ECCV 2022) | Multi-view RGB-D | about 1,000 subjects (U) | – | SMPL, keypoints (U) | **S-Lab License v1.0** **V** (NC believed **U**) | HF `caizhongang/HuMMan` | Low priority |
| **Goliath-4** | see section 2 | 4 subjects | **Full-body plus relightable hands** | | **CC BY-NC 4.0** **V** | | **(a)** Head + hands + body of the same person. Benchmark for j3. **(b)** No |
| **HUMBI** (U. Minnesota) | Multi-view body, face, hands, gaze, garments | 14 TB+ **V** | Hands, garments | – | **Listed for licensing by UMN tech transfer** **V**: possibly **commercially licensable** (price on request) | `license.umn.edu` | **(a)** One of the few public academic sets with a **paid commercial route**. Ask for a quote. **(b)** No, unless the licence covers likeness (unlikely) |

---

## 4. Speech plus co-speech gesture (incl. teaching)

| Dataset | Contents | Scale | Languages | Annotations | Licence | Access | Plan step |
|---|---|---|---|---|---|---|---|
| **BEAT2** (EMAGE, CVPR 2024) | Mocap speech plus holistic motion | **60 h, 25 speakers** **V** | **English only** (U, from BEAT's English portion). **No Arabic** | **SMPL-X body + hands, FLAME face**, audio, text, emotion **V** | **Conflicting:** HF card says **Apache-2.0** **S/V**; aggregators say CC BY-NC-SA. **Motion is in SMPL-X/FLAME format, so the SMPL-X and FLAME licences also apply** (SMPL-X bans commercial training without a Meshcapade licence) **V** | HF `H-Liu1997/BEAT2`; MPI project page | **(a)** **Best fit for j4**: speech-driven gesture *and* face in one capture. If Apache-2.0 is confirmed and we hold a SMPL-X commercial licence (or retarget to our own skeleton), it is the **most commercially usable gesture set**. **(b)** No |
| **BEAT** (ECCV 2022) | 16-camera mocap, iPhone **ARKit 52 blendshapes** at 60 fps, audio, text | **76 h, 30 speakers** **V** | **EN 60 h, ZH 12, ES 2, JA 2. No Arabic** **V** | 75 joints incl. fingers, ARKit face, emotion, semantics **V** | **CC BY-NC 4.0** (PantoMatrix page) **S** | PantoMatrix GitHub / HF | **(a)** Its ARKit face channel is relevant to our current ARKit→head problem, but English and Chinese only. **(b)** No |
| **TalkSHOW / SHOW** (MPI, CVPR 2023) | SMPL-X reconstructed from talk-show video | 4 speakers (about 27 h, U) **V** | English | SMPL-X incl. hands and face **V** | **Non-commercial only; separate commercial contact** **V** | `talkshow.is.tue.mpg.de` (login) | **(a)** Talk-style gestures, research only. **(b)** No |
| **PATS** (CMU) | 2D upper-body keypoints plus audio and text from TV/YouTube | **25 speakers, 251 h** **V** | English | 2D pose | Licence not found **U** | CMU page | Low (2D only) |
| **TED Gesture / TED-Expressive** (Yoon et al.) | 3D/2D pose from TED talks | about 1,700 videos, about 100 h (U) | English | Estimated pose | Licence not found **U** | GitHub (U) | **(a)** Lecture-like *presentation* gestures, but estimated (noisy). **(b)** No |
| **Talking With Hands 16.2M** (Meta/CMU, ICCV 2019) | Dyadic conversation mocap, **body + fingers**, audio | **50 h** **V** | English | Mocap | GENEA 2022 derivative is **CC BY-NC 4.0** **V**; upstream licence U | GENEA Zenodo / GitHub | **(a)** Finger motion while talking. **(b)** No |
| **Embody 3D** (Meta, Oct 2025) | 80 cams × 24 MP stage; solo and multi-person; **hands-focused segments**; audio plus text | **500 person-hours, 439 participants, 54M frames; 111 h hand-focused; 125 h conversations** **V** | English (U) | Tracked 3D body and hands **V** | **Licence not found** (likely CC BY-NC like other Codec Avatars data) **U** | `meta.com/emerging-tech/codec-avatars/embody-3d` | **(a)** Newest, largest **speech + body + hands** capture. Motion prior for j4, research only. **(b)** No |
| **Seamless Interaction** (Meta FAIR, Jun 2025) | Dyadic face-to-face video, **face and body together** | **4,000+ h, 4,000+ participants**, about 70k interactions **V** | Not stated in extracts (English believed **U**) | Face/body motion features, 5,000+ annotations **V** | **CC BY-NC 4.0** (README mirror) **S** | GitHub / HF `facebook/seamless-interaction` | **(a)** Listening and nodding behaviour, gaze ("looks at the student"). **(b)** No |
| **Lecture / teacher gesture** | M3D corpora (about 60 min lecture-style, annotated) **S**; NIE classroom recordings (45 lessons, about 69 h, release unclear) **S**; 2010 CS-lecture study (866 gestures, 2 instructors) **S**; Tutor-Gesture 2013 **S** | small | English | Gesture labels | mostly unclear | papers | **No usable whiteboard-teaching mocap set exists.** Our Mixamo plus IK (j4) is already the practical answer |

**Arabic gesture data: none found.** Note that co-speech *gesture* is far less language-specific than mouth shape, so English gesture data is acceptable for j4. Mouth data is where Arabic matters.

---

## 5. Hands

| Dataset | Contents | Scale | Annotations | Licence | Plan step |
|---|---|---|---|---|---|
| **InterHand2.6M** (Meta/SNU, ECCV 2020) | Multi-view interacting hands | 2.6M frames (U on views/subjects) | MANO 3D poses | **CC BY-NC 4.0** (LICENSE quoted by a mirror) **S** | **(a)** Hand-pose estimators (e.g. HaMeR) are trained on it. We would use such an estimator in j2 hand tracking, so its licence chain matters. **(b)** No |
| **ARCTIC** (MPI/ETH, CVPR 2023) | Bimanual hand-object manipulation, multi-view plus egocentric | (U) | MANO, SMPL-X, objects | MPI registration; commercial via ps-licensing@tue.mpg.de **V**; NC believed **U** | **(a)** Hand-holding-object (marker/pen) poses for j4. **(b)** No |
| **GigaHands** (Brown, CVPR 2025) | Multi-view bimanual activities with text | **34 h, 56 subjects, 417 objects** **V** | 3D hands, objects, text | **CC BY-NC 4.0** (README extract, truncated) **S** | **(a)** Hand-object prior, research only |
| **HOT3D** (Meta, 2024) | Egocentric (Aria/Quest) hand-object tracking | (U) | Hands, objects | **Split licence:** sequences CC BY-SA; **hand annotations CC BY-NC-SA**; object models no-sale **V** | Low (egocentric view) |
| Goliath-4 / Embody 3D hand segments | Relightable hands; 111 h hand-focused motion | see above | | CC BY-NC 4.0 / U | **(a)** Hand appearance and motion references |

---

## 6. Combined captures (speech + face + body + hands)

| Dataset | Speech | Face | Body | Hands | Multi-view | Arabic | Licence |
|---|---|---|---|---|---|---|---|
| **TalkBody4D** | yes | 12 face views, 4K | 48 body views | yes | **60 views** | no | academic, gated |
| **BEAT2** | 60 h | FLAME | SMPL-X | yes (SMPL-X hands) | mocap (no images for avatars) | no | Apache-2.0? (conflict) + SMPL-X/FLAME terms |
| **BEAT** | 76 h | ARKit 52 | 75 joints | yes | mocap | no (EN/ZH/ES/JA) | CC BY-NC 4.0 (S) |
| **Embody 3D** | yes | (U) | yes | 111 h focus | 80 × 24 MP | no | U |
| **Goliath-4** | (U) | relightable | full-body scans | relightable | dome + phone | no | CC BY-NC 4.0 |
| **Seamless Interaction** | 4,000 h | yes | yes | (U) | (U) | U | CC BY-NC 4.0 (S) |
| **TalkSHOW/SHOW** | yes | SMPL-X face | SMPL-X | yes | monocular | no | NC |

---

## Best picks (top 3 for our plan)

1. **ViSpeR (Arabic portion, about 1,200 h)**, with LRW-AR as a small MSA check.
   - **Why:** it is the only large Arabic talking-face video. It directly attacks our biggest gap: "we have no paired Arabic speech-to-mouth data".
   - **Use 1, the Arabic lip-sync score at gate r.** Fine-tune a SyncNet-style scorer on ViSpeR Arabic, then validate it on ArEnAV real versus fake.
   - **Use 2, a check on the r1 generated clips.** Does Wan S2V get Arabic lips right compared with real speakers?
   - **Use 3, a general Arabic letter→mouth prior** to cross-check r3: run a forced aligner on ViSpeR audio and fit FLAME on the video.
   - **Catch:** CC BY-NC. Use it only for non-shipping research checks unless TII grants a commercial licence. **Ask TII for one** (they are a UAE government-backed institute and may be open to it).
2. **BEAT2**, plus BEAT for the ARKit face channel.
   - **Why:** speech-synchronised **body + hands + face** in one capture, in SMPL-X/FLAME, which our body pipeline already uses. It is the right data to replace or augment the 10 Mixamo clips in **j4** with speech-driven gestures.
   - **Catch:** confirm the Apache-2.0 claim on the HF card, and remember SMPL-X commercial training needs a Meshcapade licence (EUR 2,000/yr micro, EUR 10,000/yr SME, per search). Alternatively, retarget to our own skeleton (and confirm that is legally OK).
3. **TalkBody4D** (with NeRSemble as runner-up for the head).
   - **Why:** it is the dataset closest to *exactly what ENARA is building*: a 60-view 4K **talking full-body** capture with 12 face cameras and SMPL-X fits, made for a real-time Gaussian full-body talking avatar (TaoAvatar) on mobile/AR. Use it in **j0** to compare GaussianAvatar, ExAvatar, 3DGS-Avatar and GART on the same talking-body data, and in **j3** to test the head-on-body join.
   - **NeRSemble** is the place to test the **r2 teeth/skin fix** cheaply before touching our teachers.
   - **Catch:** academic-only. It is a benchmark, never a teacher identity.

---

## Licence summary (plain)

| Licence family | Datasets | Train a commercial model? | Use a subject as our teacher? |
|---|---|---|---|
| **CC BY 4.0 / CC BY 3.0** (dataset copyright permissive) | VoxCeleb2, AVSpeech annotations, TalkingHead-1KH videos | **Copyright-wise yes, with attribution.** But the **people** never consented to avatar or biometric use, and YouTube ToS and privacy law (GDPR Art. 9 biometrics; Egypt PDPL 151/2020) still apply, so legal review is needed | **No** (publicity and likeness rights) |
| **Apache-2.0 (claimed)** | BEAT2 (HF card; conflicting reports) | Possibly, **but** SMPL-X/FLAME model terms bind the format | **No** |
| **CC BY-NC / CC BY-NC-SA / "non-commercial research only"** | ViSpeR, TalkVid, CelebV-HQ, Ava-256, Multiface, Goliath-4, MVHumanNet(++), BEAT, TalkSHOW, InterHand2.6M, GigaHands, Seamless Interaction, Talking With Hands (GENEA), HOT3D hand annotations | **No** for anything that ships. Internal R&D at a for-profit company is a grey zone; ask a lawyer | **No** |
| **Custom research agreement (signed, often institutional email)** | NeRSemble, DNA-Rendering, THuman2.1, RenderMe-360, ActorsHQ, ARCTIC, TalkBody4D, ArEnAV, HuMMan (S-Lab) | **No** unless separately licensed. Several name a commercial-licensing contact (MPI ps-licensing, NVIDIA research licensing, TalkSHOW) | **No** |
| **Commercial / paid** | HUMBI (UMN licensing), Nexdata, Shofo, Oxylabs, maadaa MultiScene360, Renderpeople scans (AI training needs a *separate* written agreement) | **Yes, per contract**. Read the consent scope | Only if the contract explicitly grants likeness/replica rights (rare) |
| **Body/face models** | SMPL-X: research only; **commercial via Meshcapade** (EUR 2k/yr micro, EUR 10k/yr SME; an "R&D licence" does not allow commercialisation) **V**. FLAME 2017–2023: NC; **FLAME 2023 Open: CC BY** (commercial OK) **V** | – | – |

> Unverified report: a dev.to post says Epic Games acquired Meshcapade in 2026. If true, SMPL-X commercial terms may change. Check before buying.

---

## Recording our own (consented) actors or teachers: the recommended path

**Why:** it is the **only route that is both the most realistic and commercially clean.** It gives real teeth, tongue, skin texture, real jacket physics, real hands, and **real MSA speech with known text**. That directly solves r1 (no AI-generated lips to trust) and r3 (letter→mouth learned from real mouths). It also fixes the plan's Gemini-terms problem, because the identity becomes a consenting human, not a generated image.

### What it would take (estimates, U, local Cairo prices will differ)

**Head session (replaces or validates r1–r3), about 2 h per teacher:**
- **Cameras:** 1 frontal 4K/60 camera (recent iPhone Pro in ProRes/HEVC 4K60, or a mirrorless camera) at mouth height, plus 2 phones at ±35°. Optionally **a second iPhone running Live Link Face** for ARKit blendshape ground truth, which directly helps debug the current ARKit→head mapping.
- **Light and sound:** soft, even light (2–3 LED panels with diffusion; avoid hard shadows in the mouth); lavalier mic plus a 48 kHz recorder; a slate or clap for sync.
- **Script:** about **300–500 phonetically balanced MSA sentences** covering all 28 letters with harakat, shadda, tanween, emphatics (ص ض ط ظ), pharyngeals (ع ح) and sun/moon lām. That is about **20–30 min of speech**, plus 5 min of English, plus 5 min of expressions (smile showing teeth, open mouth, tongue, blink, look-around).
- **Result:** real phoneme-aligned Arabic mouth data for that teacher. This is exactly the "library of the teacher's own shapes" that r0/r3 need, with no generated video in the loop.

**Body session (replaces j1), about 2 h per teacher, same day, same outfit:**
- **Monocular methods** (GaussianAvatar, 3DGS-Avatar, GART) need 1 fixed 4K camera, a plain backdrop, a slow 360° A-pose turn (People-Snapshot protocol) and 2–3 min of motion.
- **Better clothing and hands** need **4–8 synced phones** in a half-ring (front, ±45°, ±90°, back, one high).
- **Motions:** 360° turn, A/T-pose, real whiteboard writing, pointing, side step, talking with hands in Arabic (2–3 min), and **a 2-min hands close-up** (separate camera at 50–80 cm).
- **Jacket:** do a raised-arm sequence specifically, to test the plan's stretch risk.

**Rough cost per teacher (one-off):**
- Talent fee: about **$100–500/day** (local teacher or actor, U).
- Small studio rental: **$100–400/day**, or a cleared room with a backdrop (U).
- Gear: buy once for **$1,500–4,000** (3–6 used phones or cameras, lights, mics, tripods), or borrow or rent.
- Contract review once: **$500–2,000** (U).
- **Total:** about **$300–1,000 per teacher after a ~$2–5k one-off setup.**
- **Versus generated clips:** about $25–50 GPU per teacher (plan). Recording costs roughly 10–40× more per teacher, but brings real Arabic mouths, real teeth, real clothes and a clean commercial chain of rights.
- **Bonus Arabic dataset:** record **10–20 extra consenting MSA speakers** (staff or students, about 20 min each, front camera plus ARKit, about $30–100 each). This gives an **in-house, commercially clean Arabic speech→mouth dataset of about 5 h** for the general letter→mouth map and the lip-sync scorer. That replaces the need for ViSpeR in production.

**Consent contract must-haves (for a lawyer to draft):**
1. Explicit consent to capture face, body, hands and voice, and to create a **digital replica** (3D avatar plus voice) used in **ENARA's commercial product**.
2. Scope: subjects, languages and content the avatar may say. Content restrictions (no political or religious misrepresentation). Teacher approval rights over sample output.
3. Term, territory, exclusivity, and payment (flat fee and/or royalty).
4. **Revocation and deletion:** what happens to raw data, trained avatars and models if consent is withdrawn; retention periods.
5. A **separate, optional clause** for using the recordings to train *general* models (letter→mouth map, scorer, gesture prior).
6. Biometric/personal-data processing: lawful basis, security, cross-border transfer (EU GDPR Art. 9 if EU users; Egypt PDPL 151/2020; Gulf laws as applicable); no sale to third parties.
7. AI disclosure to students; no deceptive impersonation; moral rights; death or incapacity clause; minors excluded.
8. Use SAG-AFTRA and Equity digital-replica terms as a benchmark of what talent expects.

### Commercial vendors (licensed, consented data)
- **Prices are almost never public. Everything found was quote-based.** Examples:
  - **Oxylabs** consented video datasets: from about **$5,000/month** (general creator video, not multi-view) **V**.
  - **Nexdata:** Arabic numerals lip video; Mandarin 13-angle lip video; 155 h Mandarin lip-sync. "Commercial License", price on request **V**.
  - **HUMBI** via UMN licensing, price on request **V**.
  - **maadaa.ai MultiScene360**, plus custom multi-camera collection, price on request **S**.
  - **vAIsual** consented biometric video **S**.
  - **Shutterstock / IMAGO** data licensing (custom pricing) **S**.
  - **Renderpeople** photoscanned people: AI training needs a separate written agreement **V**.
- **None found offers Arabic MSA multi-view studio talking-head data off the shelf.** A vendor *custom collection* (Nexdata, Appen, Defined.ai, maadaa (U)) is possible, but likely costs more than recording ourselves for 3–10 teachers.

---

## Recommendation

1. **Do not wait for a "ready dataset". It does not exist for Arabic studio talking avatars**, and the realistic ones are all non-commercial.
2. **Record our own consented teachers** (head plus body session, about half a day each) and **10–20 extra MSA speakers** for a small in-house Arabic mouth set. This is the most realistic *and* the only fully clean path. It also resolves the Gemini image-terms decision, because real consenting people replace generated faces.
3. Use public data **only as benchmarks and for method choice** (non-shipping), after a lawyer confirms internal research use is acceptable:
   - NeRSemble for r2 (teeth/skin);
   - TalkBody4D, ActorsHQ and 4D-DRESS for j0 (method and jacket test);
   - ViSpeR and LRW-AR to sanity-check Arabic lip sync in r1 and gate r;
   - BEAT2 for j4 gestures, **if** its Apache-2.0 status is confirmed and the SMPL-X commercial licence is in place.
4. Send three licence emails now (cost: zero):
   - **TII** (ViSpeR commercial licence);
   - **BEAT2 authors** (confirm Apache-2.0 for the data);
   - **UMN** (HUMBI quote).
   Also confirm SMPL-X/Meshcapade status after the reported acquisition.
5. If recording is impossible: keep the current generated-clip plan (r1/j1), but **validate Arabic lip sync against ViSpeR/LRW-AR real speakers** before learning letter shapes from generated video.

---

## Sources (all accessed 2 Dec 2026, through search-engine extracts; direct page fetch was blocked in this session)

- ViSpeR: https://huggingface.co/datasets/tiiuae/visper ; https://arxiv.org/abs/2406.00038
- ArEnAV: https://arxiv.org/abs/2505.22581 ; https://iclr.cc/virtual/2026/poster/10010662 ; https://mbzuai.ac.ae/?p=25691
- LRW-AR: https://osf.io/rz49x ; https://arxiv.org/html/2402.11520v2 ; https://www.mdpi.com/2227-7080/13/1/26 ; https://crns-smartvision.github.io/lrwar
- MuAViC: https://github.com/facebookresearch/muavic ; https://arxiv.org/abs/2303.00628
- TalkVid: https://freedomintelligence.github.io/talk-vid ; https://huggingface.co/datasets/FreedomIntelligence/TalkVid ; https://arxiv.org/abs/2508.13618
- HDTF: https://github.com/MRzzm/HDTF ; https://huggingface.co/datasets/global-optima-research/HDTF
- MEAD: https://wywu.github.io/projects/MEAD/MEAD.html ; https://github.com/uniBruce/Mead
- CelebV-HQ: https://github.com/celebv-hq/CelebV-HQ ; https://arxiv.org/abs/2207.12393
- TalkingHead-1KH: https://github.com/tcwang0509/TalkingHead-1KH
- VoxCeleb2: https://mm.kaist.ac.kr/datasets/voxceleb/ ; https://www.fon.hum.uva.nl/praat/manual/VoxCeleb_CC-BY-4_0_license.html
- AVSpeech: https://looking-to-listen.github.io/avspeech ; https://arxiv.org/pdf/2303.09455
- Nexdata: https://huggingface.co/datasets/Nexdata/1998_People_Lip_Language_Video_Data ; https://huggingface.co/datasets/Nexdata/Multi-angle_Lip_Multimodal_Video_Data
- Shofo: https://huggingface.co/datasets/Shofo/shofo-talking-head-en
- NeRSemble: https://tobias-kirschstein.github.io/nersemble ; https://kaldir.vc.cit.tum.de/nersemble_benchmark/
- Ava-256 / Goliath-4: https://www.meta.com/emerging-tech/codec-avatars/ava256/ ; https://www.meta.com/emerging-tech/codec-avatars/goliath4/ ; https://proceedings.neurips.cc/paper_files/paper/2024/hash/9712b78386cebdc3db7f1a48c2d20edb-Abstract.html
- Multiface: https://github.com/facebookresearch/multiface ; https://arxiv.org/abs/2207.11243
- RenderMe-360: https://github.com/RenderMe-360/RenderMe-360 ; https://arxiv.org/abs/2305.13353
- NVFAIR: https://research.nvidia.com/labs/nxp/nvfair
- 16-camera AV head set: https://arxiv.org/pdf/2411.18675
- TalkBody4D / TaoAvatar: https://huggingface.co/datasets/PixelAI-Team/TalkBody4D ; https://pixelai-team.github.io/TaoAvatar ; https://arxiv.org/pdf/2503.17032
- ActorsHQ: https://synthesiaresearch.github.io/humanrf ; https://arxiv.org/abs/2305.06356
- DNA-Rendering: https://dna-rendering.github.io ; https://dna-rendering.github.io/inner-download.html
- MVHumanNet++: https://arxiv.org/abs/2505.01838 ; https://github.com/GAP-LAB-CUHK-SZ/MVHumanNet_plusplus
- THuman2.1: https://github.com/ytrock/THuman2.0-Dataset ; https://liuyebin.com/dataset.html
- 4D-DRESS: https://eth-ait.github.io/4d-dress ; https://arxiv.org/abs/2404.18630
- X-Humans: https://cs.paperswithcode.com/dataset/x-humans
- HuMMan: https://huggingface.co/datasets/caizhongang/HuMMan ; https://caizhongang.github.io/projects/HuMMan/recon
- HUMBI: https://license.umn.edu/product/humbi-dataset---high-resolution-multiview-images-of-human-body-expressions
- BEAT2: https://huggingface.co/datasets/H-Liu1997/BEAT2 ; https://is.mpg.de/ps/projects/beat2-dataset-for-holistic-co-speech-gesture-generation ; https://github.com/PantoMatrix/PantoMatrix
- BEAT: https://arxiv.org/abs/2203.05297
- TalkSHOW: https://talkshow.is.tue.mpg.de/ ; https://arxiv.org/abs/2212.04420
- Talking With Hands / GENEA: https://zenodo.org/records/6998231
- Embody 3D: https://arxiv.org/abs/2510.16258 ; https://www.meta.com/emerging-tech/codec-avatars/embody-3d
- Seamless Interaction: https://ai.meta.com/research/seamless-interaction/ ; https://arxiv.org/abs/2506.22554
- Lecture gesture: https://link.springer.com/article/10.1007/s41701-025-00197-2 ; https://arxiv.org/abs/2506.11143
- InterHand2.6M: https://github.com/facebookresearch/InterHand2.6M ; https://arxiv.org/abs/2008.09309
- ARCTIC: https://arctic.is.tue.mpg.de/ ; https://github.com/zc-alexfan/arctic
- GigaHands: https://github.com/brown-ivl/GigaHands ; https://arxiv.org/abs/2412.04244
- HOT3D: https://projectaria.com/datasets/hot3D/license
- SMPL-X / FLAME / Meshcapade: https://smpl-x.is.tue.mpg.de/modellicense.html ; https://flame.is.tue.mpg.de/modellicense.html ; https://meshcapade.com/assets/body-models
- Vendors: https://oxylabs.io/products/video-datasets ; https://dev.to/rita_ho_d399c28be9d8a25a3/open-multiscene360-dataset-multi-camera-resource-for-generative-vision-ai-2fp3 ; https://www.biometricupdate.com/202305/vaisual-introduces-consented-biometric-video-series-to-dataset-shop-for-ai-training ; https://renderpeople.com/ ; https://www.shutterstock.com/data-licensing

---

## TalkBody4D alternatives (no form)

*Added 2 Dec 2026. Goal: data that downloads **with no access form, request or approval** (direct link, script, or ungated Hugging Face repo), for:*
- ***j0:*** *benchmark GaussianAvatar, ExAvatar, 3DGS-Avatar and GART on realistic full-body footage of a person talking and gesturing;*
- ***j3:*** *test attaching a separately trained head.*

*Same caveat as above: facts come from search-engine extracts of official repos and pages (direct fetch was blocked). **V** = seen in a primary-source extract, **U** = unverified. "Form-free" means no form, no approval and no account. A script that downloads from a public server counts.*

### Bottom line
- **No form-free dataset matches TalkBody4D** (60 synced 4K views of one person talking, with 12 face cameras and SMPL-X fits).
- The closest form-free substitutes are:
  - **CMU Panoptic Studio**: real multi-view talking and gesturing, but low face resolution;
  - **Goliath-4**: the same person's head and body captured separately, which is ideal for j3, but form-free status is unverified;
  - **GaussianAvatar's sample data**: plug-and-play for j0, but no talking.
- The cheapest *true* substitute is still **2–3 min of our own phone video** of a colleague in a jacket talking at a whiteboard. It needs no form, and it is exactly the j1 protocol.

### Table

| Dataset | Form-free? | Views / resolution / amount | Talking or gestures? Audio? | Clothing / hands | SMPL / SMPL-X fits included? | Size | j0 substitute | j3 substitute |
|---|---|---|---|---|---|---|---|---|
| **CMU Panoptic Studio** (incl. haggling / social sequences) | **Yes**: `getData.sh` from the panoptic-toolbox pulls from the CMU server, or an SNU mirror via `--snu-endpoint` **V** | **31 HD views (1920×1080)** + 480 VGA + 10 Kinects **V**. Haggling: **180 sequences, 122 subjects**, 3 people each **V** | **Yes: natural talking with gestures** (haggling game). **Binary speaking labels** per person in the SSP release **V**. Raw audio track: **U** (not confirmed in the download) | Everyday clothes (some jackets, U). **3D hand keypoints** **V** | **No official SMPL/SMPL-X**: 3D body/face/hand keypoints only **V**. Fit SMPL-X ourselves (e.g. EasyMocap supports Panoptic, U) | Per sequence with 31 HD videos: tens of GB (U) | **Good.** The only form-free *multi-view, real talking + gesturing* footage. Limits: 3 people (occlusion), dome distance means each body is roughly 600–900 px tall (U), flat light | **Weak.** Face is small in HD views (U); can test the neck seam, not face quality |
| **Goliath-4** (Meta Codec Avatars) | **U**: the repo has a download path for its 4 capture types; no form was mentioned in extracts, but this was not confirmed. **Repo archived (read-only) 1 Jan 2026** **S** | Per subject: **relightable head, relightable hands, fully-clothed body, minimally-clothed body**, plus **phone captures** of each **V**. 4 subjects **V**. Multi-view dome, high res (U) | Range-of-motion and expression captures; **talking: U** | Casual and minimal clothing **V**; **dedicated hand captures** **V** | Meta's own registered meshes, keypoints and segmentations **V**; **not SMPL** (U) | Very large (TB-scale, U) | **Good for realism** (studio full body) if downloadable; not talking | **Best of all.** The **same person's head and body captured separately**, exactly the j3 test (head trained on one capture, attached to a body from another) |
| **GaussianAvatar repo sample data** (aipixel) | **Yes**: OneDrive links in the README (`assets.zip`, `gs_data.zip`, `pretrained_models.zip`) **V** | **Monocular.** Processed **People-Snapshot** subjects (e.g. `m4c`) **V** plus the authors' **DynVideo** (phone video of a person turning and moving) **V** | No talking; turning and varied movement **V** | Casual. Hands are weak in this method (blurred loose clothing and dresses noted in the supplement) **V** | **Yes**: processed SMPL fits ready for the method **V** (the SMPL/SMPL-X model files are downloaded separately **V**) | Small (a few GB, U) | **Plug-and-play sanity test.** GaussianAvatar, 3DGS-Avatar and GART all train on People-Snapshot, so one data drop benchmarks three methods quickly. Not a realism test for talking | No |
| **AIST++** | **Yes for annotations** (public Google Cloud bucket); **videos come via the official downloader script** from the AIST Dance DB server **V** (the site may show terms, but no form, U) | **9 views**, 1080p (U), 60 fps (U); 30 dancers, **10.1M frames** **V** | **Dance to music; no talking** | Street clothes; **no hand articulation** (SMPL, not SMPL-X) | **Yes: SMPL fits and cameras** **V** | Annotations small; videos about 1 TB+ (U) | **OK for multi-view body methods** (cameras + SMPL ready). Wrong motion type (dance, not lecture) | No (faces small) |
| **UBC-Fashion** | **Yes**: download script and video lists on `vision.cs.ubc.ca/datasets/fashion` **V** | **Monocular**, 500 train / 100 test videos, about 350 frames each **V** | No talking; **models turning 360°** **V** | **Loose fashion clothing** (dresses, some jackets/coats, U); hands visible but small | **No** (pre-processed fits exist in GART-style pipelines, U) | About 10 GB (U) | **Useful for one question: loose clothing on a 360° turn** (the jacket risk). No gestures | No |
| **NeuMan** (Apple) | **Yes**: direct `dataset.zip` from Apple's docs-assets server plus `setup_data_and_models.sh` **V** | **Monocular phone**, **6 videos of 10–20 s** (Seattle, Citron, Parking, Bike, Jogging, Lab) **V** | No talking; walking **V** | Casual; small in frame | SMPL from ROMP in the pipeline **V**; processed fits in the zip **U** (ExAvatar ships processed NeuMan, U) | Small | **Weak.** Short and outdoor; mainly an ExAvatar demo set | No |
| **Audio2Photoreal** (Meta) | **Yes**: per-person zips on GitHub Releases plus `download_alldatasets.sh` **V** | 4 participants, **8 h dyadic conversation**, captured multi-view **V** | **Yes: conversation with audio** **V** | – | Released data is **processed pose and face codes plus audio; raw multi-view RGB not included (U)** | Small | **No**: no images to train an avatar on (motion data only; useful for j4 instead) | No |
| **SynBody** (caizhongang, HF) | **Appears ungated** (no gate label seen, U) | Synthetic renders, SMPL-X subset, HumanNeRF subset **V** | No talking | Synthetic clothes | **SMPL-X** **V** | Zip parts of 21.5 GB each **V** | **No**: synthetic, so it cannot judge realism | No |
| **HuMMan** | **U**: the official HF repo `caizhongang/HuMMan` exists **V**; gating unclear; the OpenXLab route needs an account (U) | Recon subset: multi-view RGB-D (about 10 Kinects, U) plus iPhone (U); 1,000 subjects, 400k sequences overall **V** | Actions, not talking | Casual | SMPL (U) | Large | Medium, if ungated | No |
| **ZJU-MoCap** | **No**: signed agreement PDF **V** | 20+ synced cameras **V** | – | – | SMPL | – | – | – |
| **MVHumanNet / ++** | **No**: Google form to get links **V** | – | – | – | – | – | – | – |
| **HuGe100K** (LHM) | **No**: Google registration form **S** | – | – | – | – | – | – | – |
| **BEDLAM / BEDLAM2** | **No**: account plus licence acceptance; BEDLAM2 HF mirror still behind registration **V** | – | – | – | – | – | – | – |
| **HUMBI** | **U**: public site `humbi-data.net`, but the university licensing page says "contact us" **V** | 107 GoPro HD cameras, 772 subjects, body/face/hands/garment **V** | No talking | Varied clothes, hands | Body/hand/face model fits (U) | >14 TB **V** | Medium, if open | No |
| **TalkCuts** (NeurIPS 2025) | **U**: download route not found | Monocular, **1080p, 500+ h, 164k clips, 10k+ speakers**; close-up, half-body and full-body shots **V** | **Yes: talking with gestures, with audio** (YouTube speech videos) **V** | Real clothes and hands | **SMPL-X estimates + 2D whole-body keypoints** **V** | Large | **Potentially good for talking full-body monocular**, if downloadable | No (monocular) |
| **SpeakerVid-5M** (ICLR 2026) | **U**: authors say "open-source the entire dataset"; no HF dataset linked yet **V** | 8,743 h, 5.2M clips incl. **full-body** and side views **V** | **Yes: talking, with audio** **V** | Real | U | Huge | Same as TalkCuts, if released | No |
| **Embody 3D** (Meta, 2025) | **U**: `facebookresearch/embody-3d` tools repo exists (S); access not confirmed | 80 × 24 MP cameras, 500 person-hours **V** | **Talking and gestures, with audio** **V** | Hands-focused segments (111 h) **V** | U | Huge | **Would be ideal** if images and downloads are open. Verify | Possibly |

### Ranked substitutes for TalkBody4D (form-free only)
1. **CMU Panoptic Studio (haggling sequences).**
   - Form-free, 31 synced HD views of real people **talking and gesturing**, with hands in 3D keypoints.
   - Best for **j0**: crop one person and fit SMPL-X ourselves.
   - Weak for j3 (small faces).
2. **Goliath-4.**
   - Head, hands and clothed body of the **same person, captured separately**. This is the ideal **j3** test, and a high-realism **j0** body.
   - **Form-free status is unverified** (repo archived Jan 2026). Check the README's download section first.
   - Not talking (U).
3. **GaussianAvatar sample data (People-Snapshot processed + DynVideo).**
   - Form-free OneDrive, fits included, runs GaussianAvatar, 3DGS-Avatar and GART with zero preprocessing.
   - A quick **j0 sanity benchmark**, but no talking and no jacket.
- **Honourable mentions:**
  - **AIST++**: form-free, 9 views plus SMPL fits, but dance only.
  - **UBC-Fashion**: form-free; loose-clothing 360° turns.
- **Watch list:** TalkCuts, SpeakerVid-5M and Embody 3D. They would be the best talking-full-body substitutes if their downloads turn out to be open.

### Sources (accessed 2 Dec 2026)
- Panoptic toolbox: https://github.com/CMU-Perceptual-Computing-Lab/panoptic-toolbox ; SSP (haggling): https://github.com/CMU-Perceptual-Computing-Lab/ssp ; https://openaccess.thecvf.com/content_CVPR_2019/supplemental/Joo_Towards_Social_Artificial_CVPR_2019_supplemental.pdf
- Goliath: https://github.com/facebookresearch/goliath ; https://www.meta.com/emerging-tech/codec-avatars/goliath4/
- GaussianAvatar: https://github.com/aipixel/GaussianAvatar ; https://arxiv.org/abs/2312.02134
- AIST++: https://google.github.io/aistplusplus_dataset/download.html ; https://github.com/google/aistplusplus_api
- UBC-Fashion: https://vision.cs.ubc.ca/datasets/fashion ; https://arxiv.org/abs/1910.09139
- NeuMan: https://github.com/apple/ml-neuman ; https://arxiv.org/abs/2203.12575
- ExAvatar: https://github.com/mks0601/ExAvatar_RELEASE
- Audio2Photoreal: https://github.com/facebookresearch/audio2photoreal
- SynBody: https://huggingface.co/datasets/caizhongang/SynBody
- HuMMan: https://huggingface.co/datasets/caizhongang/HuMMan ; https://caizhongang.github.io/projects/HuMMan
- ZJU-MoCap agreement: https://pengsida.net/project_page_assets/files/ZJU-MoCap_Agreement.pdf
- MVHumanNet: https://github.com/GAP-LAB-CUHK-SZ/MVHumanNet
- BEDLAM: https://bedlam.is.tue.mpg.de/download.html ; https://bedlam2.is.tue.mpg.de/
- HUMBI: https://arxiv.org/abs/2110.00119 ; https://license.umn.edu/product/humbi-dataset---high-resolution-multiview-images-of-human-body-expressions
- TalkCuts: https://talkcuts.github.io ; https://arxiv.org/abs/2510.07249
- SpeakerVid-5M: https://dorniwang.github.io/SpeakerVid-5M ; https://arxiv.org/abs/2507.09862
- Embody 3D: https://arxiv.org/abs/2510.16258 ; https://www.meta.com/emerging-tech/codec-avatars/embody-3d

---

## Arabic AV without YouTube

*Added 2 Dec 2026. Goal: Arabic (MSA preferred) talking-face video that is **hosted as files** (not YouTube IDs) and needs **no access form**. YouTube is blocked on our servers, so ViSpeR, MuAViC, TalkVid (official route) and AVSpeech are out. Same caveat: search-engine extracts only. **V** = seen in a primary-source extract, **U** = unverified.*

### Bottom line
- **Very little exists.** The only real hits are:
  - **LRW-AR**: MSA news anchors, word level, files on OSF;
  - the **VoxCeleb2 mp4 mirror on Hugging Face**: hosted and ungated, but Arabic must be filtered out ourselves, with no transcripts;
  - the **Quranic letters/words lip set (AQAND)**: letter level and multi-view, which fits our letter→mouth map, but the download location is not confirmed.
- Everything else is YouTube-ID-only, gated, "on request", or audio-only.
- **No form-free, hosted, sentence-level MSA talking-face set was found.**

### Table

| Dataset | Form-free + hosted files (not YouTube)? | Hours / clips / speakers / resolution | MSA or dialect | Level | Transcripts / alignments | Size |
|---|---|---|---|---|---|---|
| **LRW-AR** (Daou et al., 2024/2025) | **Likely yes**: listed as a public OSF project (`osf.io/rz49x`); OSF hosts files directly (**U**: file listing not seen). The clips were *originally* cut from YouTube news but are distributed as files **V** | **20,000 clips**, 100 words × about 200 each, **36 speakers** **V**; about 1–2 s clips, so roughly 6–10 h total (U); crop resolution U | **MSA (TV news anchors)** **V** | **Word** | Word label per clip **V**; no phoneme alignment | U (a few GB, U) |
| **VoxCeleb2 mp4 mirror** (HF `ProgramComputer/voxceleb`) | **Yes**: ungated HF repo hosting `vox2_mp4_1..6.zip` plus AAC audio **V** (gate not seen, U) | About 2,400 h total (U), 6,112 speakers (U), **224×224 face crops** (U); **Arabic share unknown** (no language labels) | Mixed: Arabic speakers likely a small %, mostly dialect and interview speech (U) | Utterance | **None** (speaker IDs only). Needs language ID plus ASR to find and align Arabic | **About 27 GB per mp4 part, 6 parts ≈ 160 GB+** **V/U** |
| **AQAND: Quranic Arabic alphabets and words lip-reading** (Aljohani & Jaha, CSSE 2023) | **U**: the paper says "publicly available" **V**, but no hosting link found (may be GitHub, Drive or on request) | **10,490 videos, multiple viewpoints** **V**; speakers and resolution U | **Classical/Quranic (Al-Qaida Al-Noorania)**, very close to MSA articulation | **Letter + disjoined letters + word** **V** | Class labels | U |
| **ArEnAV** (MBZUAI, 2025) | **No**: HF gated (EULA) **S** | 765 h, 387k videos (real + fake) **V** | MSA + Egyptian/Levantine/Gulf **V** | Sentence | Transcripts (U) | Large |
| **TalkVid** | **No**: official route is a YouTube download script **V**; `Holasyb918/TalkVid-Raw` hosts video but is **gated** **V** | 1,244 h, 15 languages incl. Arabic **V** | Mixed | Sentence | Captions (U) | Large |
| **ViSpeR** | **No**: YouTube IDs plus processing scripts **V** | Arabic about 1,200 h **V** | Mixed | Sentence | Transcripts **V** | – |
| **MuAViC** | **No**: built from TED/TEDx YouTube (U) | Arabic 16 h **V** | MSA-leaning | Sentence | Transcripts **V** | – |
| **AVSpeech HF copies** | **No usable mirror found**: official is CSV only **V**; HF repos hold partial or parquet audio only **S** | – | – | – | – | – |
| **MTFD / MTFB** (arXiv 2510.06612, 2025) | **U**: no download link found | about 95 h, 12 languages, **targets Arabic** **V**; news and interviews | News Arabic (MSA likely, U) | Sentence | Phoneme-viseme alignment in the method (U for the data) | U |
| **AVAS** (Tolba et al., 2013) | **No link found** | Studio-recorded AVSR corpus with pose and illumination variation **V** | U | U | U | U |
| **AVSD** (Elrefaei et al., 2019) | **No link found** | 1,100 videos, **10 words, 22 speakers**, smartphone **V** | U | Word | Labels | Small |
| **Nexdata Arabic numerals lip video** (HF) | **No**: HF page is only a sample or empty; full set is paid **S** | 1,998 people, about 87 h, 640×480 **V** | Arabic digits | Word (digits) | Yes | – |
| GitHub word-level Arabic lip-reading repos (`mohamed-gasser/...`, `Megamind22/lstArab100words`) | **No**: locally collected; data "on request / contact the team" **S** | e.g. 9,000 videos / 86 speakers / 100 words; 1,051 videos **S** | U | Word | Labels | – |
| Arabic multimodal sentiment (`belgats/Arabic-Multimodal-Dataset`) | **U**: GitHub; videos may be YouTube-sourced | 60 videos, 23 speakers **S** | Dialect vlogs | Utterance | Transcripts (U) | Tiny |
| Quran recitation sets (Quran-MD, Tadabur, QDAT) | Hosted, but **audio only, no faces** **V** | – | Classical | Verse/word | Yes | – |
| **Internet Archive TV News Archive** (Arabic channels) | **Lead only, U**: archive.org hosts video files directly (not YouTube); Arabic-language TV items exist **S**. Not a curated dataset | Potentially many hours of **MSA news anchors** | MSA (news) | – | Closed captions for some channels (U) | – |

### Ranked (form-free, no YouTube)
1. **LRW-AR (OSF)**:
   - real **MSA news anchors**, 36 speakers, 100 words, word labels;
   - best ready-made test for "do our Arabic mouth shapes look like real MSA speakers?";
   - confirm the OSF file listing first.
2. **VoxCeleb2 mp4 mirror (HF)**:
   - hosted and ungated, large;
   - **Arabic must be filtered out ourselves** (language ID plus ASR), with no transcripts;
   - mostly dialect interviews at low resolution;
   - useful for the lip-sync scorer, weak for letter-level shapes.
3. **AQAND Quranic letters/words**:
   - **letter-level and multi-view**, which directly matches the Arabic letter→mouth map (r3);
   - **download location not confirmed**: check the paper's data-availability note.
- **Lead:** Internet Archive TV News Archive (Arabic news channels, MSA, hosted files), with our own face-cropping and alignment.
- **Practical note:** recording 10–20 consenting MSA speakers ourselves (front phone + ARKit, about 20 min each) is still the fastest way to get **sentence-level, aligned MSA** mouth data.

### Sources (accessed 2 Dec 2026)
- LRW-AR: https://osf.io/rz49x ; https://crns-smartvision.github.io/lrwar ; https://arxiv.org/abs/2402.11520 ; https://www.mdpi.com/2227-7080/13/1/26
- VoxCeleb mirror: https://huggingface.co/datasets/ProgramComputer/voxceleb
- AQAND: https://techscience.com/csse/v46n3/52198 ; https://file.techscience.com/files/csse/2023/TSP_CSSE-46-3/TSP_CSSE_37113/TSP_CSSE_37113.pdf
- ArEnAV: https://arxiv.org/abs/2505.22581
- TalkVid: https://github.com/FreedomIntelligence/talk-vid ; https://huggingface.co/datasets/Holasyb918/TalkVid-Raw
- ViSpeR: https://huggingface.co/datasets/tiiuae/visper
- AVSpeech: https://looking-to-listen.github.io/avspeech/download.html
- MTFD: https://arxiv.org/abs/2510.06612
- AVAS: https://sindex.sdl.edu.sa/esploro/outputs/conferenceProceeding/AVAS-Speech-database-for-multimodal-recognition/9918021008331
- AVSD: https://www.bu.edu.eg/staff/lamiaalrefaai3-publications/46157
- Nexdata: https://huggingface.co/datasets/Nexdata/1998_People_Lip_Language_Video_Data
- GitHub lip-reading repos: https://github.com/mohamed-gasser/Word-Level-LipReading-in-Arabic ; https://www.github.com/Megamind22/lstArab100words
- Arabic multimodal sentiment: https://github.com/belgats/Arabic-Multimodal-Dataset ; https://arxiv.org/abs/2306.06322
- Quran-MD: https://arxiv.org/abs/2601.17880
- Internet Archive TV News (Arabic): https://blog.gdeltproject.org/a-first-look-at-the-linguistic-geography-of-the-internet-archives-tv-news-archive-2-5m-hours-spanning-159-languages/ ; https://archive.org/details/full-video-arabic
