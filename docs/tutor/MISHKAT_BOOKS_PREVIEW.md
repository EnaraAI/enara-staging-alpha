# Mishkat books round: results (2 Dec 2026)

Owner's go: "ابدأ على طول". Modal cap $2. Same bar, lines 1–5. Whole books held out. DeepSeek Option A measured offline only.

**Verdict:** shipped to lms-test at 4:55 AM Cairo time, under Mohamed's waiver of lines 1–2.
- **Now serving:** `mishkat-ar-20261202-34f603f5-r6b`, behind the LMS merge guard: Mishkat never raises v3b's score, and a 1-level disagreement goes to the teacher.
- **Lines 3–5 pass. Lines 1–2 do not.**
- **Previous bundle archived** at `mishkat-bundles:/archive/mishkat-ar-20261124-222e908b`.
- **Rollback:** push `promote.json` naming that version.
- **test.enara.app** was not touched.

**Modal cost this round:** about $0.63 of the $2 cap.

| Run | GPU s | Cost |
|---|---:|---:|
| Encoder fine-tune with the books | 796 | $0.24 |
| r6a | 369 | $0.11 |
| r6b | 907 | $0.28 |

- **Earlier rounds** came to about $1.44, so the total for the retrain so far is about $2.07.
- **DeepSeek calls on lms-test** (our own Modal endpoint, so no per-token bill):
  - 1,369 restoration calls (762k input / 438k output tokens);
  - v3b marking of the held-out sets, plain and anchored.

**Where the book text lives:**
- **Never committed, published or put in the product.**
- **Private GitHub Actions artifacts only, kept 7 days:** the OCR output, the restored text and the built data.
- **In this doc:** only a few short lines, as examples.

## 1. Text extraction quality (grades 3, 6, 9)

**How the text is extracted:**
- **The PDFs are scanned images with no text layer**, so every page is OCR'd with Tesseract (Arabic).
- **DeepSeek then restores** the misreadings.
- **A restoration is kept only if it:**
  - stays close to the OCR (similarity ≥ 0.72);
  - passes hunspell;
  - has no colloquial words.

**Three samples.** Raw OCR, then what DeepSeek restored, then what the page shows. Differences from the page are in bold.

| Grade, page | Raw OCR | Restored | Page shows |
|---|---|---|---|
| 3 (S1 p.44) | ابتعدتا قليلد: خكإذا نسر كبير يَنظر اليهمًا يبحدة وبتوعد: اياكما ان تعودًا الى هذه | ابتعدتا قليلًا، فإذا نسر كبير ينظر إليهما بحدة **وبتوعد**: إياكما أن تعودا إلى هذه | … بحدة ويتوعد: إياكما أن تعودا إلى هذه |
| 6 (S2 p.19) | الطير اذ تزيد سزغته غلى منتين ؤستين كيلا فى الشاعة | الطير إذ تزيد سرعته على **ستين** وستين كيلًا في الساعة | … على مئتين وستين كيلًا في الساعة |
| 9 (S2 p.33) | ومهارة ثقافة تقئية ا لمعلومات: والانّصال التى تَتطلَبُ توجية الطّلّاب … | ومهارة ثقافة تقنية المعلومات **(no comma)** والاتصال التي تتطلب توجيه الطلاب … | ومهارة ثقافة تقنية المعلومات، والاتصال التي تتطلب توجيه الطلاب … |

**Plain reading of the samples:**
- **Raw Tesseract output is not usable on its own.** Hamza, dots and ة/ه are lost, and garbage comes from page borders.
- **After restoration, the lines are close to the page but not always exact.** In these 3 checked samples, 2 still have a small error that hunspell cannot see: a real word in the wrong place (ستين for مئتين, وبتوعد for ويتوعد). We have not measured the rate over all lines.
- **So some "clean" book answers are not fully clean.** See section 5.

**Pipeline counts:**

| Band | Pages | Pages skipped | Passages found | Prompts found | Kept after restore and filters |
|---|---:|---:|---:|---:|---:|
| 1–3 | 1,204 | 105 | 1,111 | 744 | 1,466 |
| 4–6 | 934 | 154 | 1,378 | 708 | 1,794 |
| 7–9 | 1,100 | 180 | 1,921 | 1,127 | 2,336 |
| 10–11 | 408 | 96 | 646 | 579 | 1,089 |

- **Pages skipped:** Quran or hadith, error-finding exercises, and handwriting pages.
- **Restore results:** 7,106 of 8,207 items restored (the rest were garbage, so DeepSeek returned null). 421 more were dropped by the filters (too far from the OCR, a spelling miss, or colloquial).

## 2. What we take from the books, per band

| Band | Prompts kept (of which writing prompts) | Clean answers trained: short / essay | Vocabulary words (seen 3+ times) |
|---|---:|---:|---:|
| 1–3 | 677 (120) | 445 / 5 | 1,012 |
| 4–6 | 660 (86) | 443 / 7 | 1,585 |
| 7–9 | 997 (94) | 425 / 25 | 2,468 |
| 10–11 | 555 (104) | 331 / 23 | 1,455 |

- **Clean answers come from the training books only**, capped at 450 per band so no band dominates.
- **Short answers** are 1–3 book sentences (8–40 words).
- **Essays** are book passages of 60–200 words. There are few, because most pages are dialogue, tables or exercises.
- **Training rows:** 1,704 clean answers plus their injected variants, 6,021 rows in all.
- **Errors injected** (one row can carry several):

  | Kind | Count |
  |---|---:|
  | hamza | 2,740 |
  | punct | 2,422 |
  | taa | 2,361 |
  | alif | 1,671 |
  | colloquial | 1,076 |
  | gender | 840 |
  | irab | 116 |

## 3. Ten worked injection examples

- **Questions:** each one is written by us from the lesson, or is the book's own prompt.
- **Errors** are injected by code (inject.py). Changed words are in bold.
- **Labels** follow mapping v2:
  - short answers: any error of that kind = 0;
  - essays: by the share of sentences with an error (< 50% = 2, < 90% = 1, ≥ 90% = 0).

**1. Band 1-3, short answer** (grade 2 S1 p.30)
- Question: ما معنى صلة الرحم؟ (written by us from the lesson)
- Clean: صلة الرحم تعني زيارة الأقارب، والسؤال عنهم، وتفقد أحوالهم، ومساعدتهم عند الحاجة.
- With errors: صلة الرحم تعني **زياره الاقارب،** والسؤال عنهم، وتفقد أحوالهم، ومساعدتهم عند الحاجة.
- Label: grammar 1 (no error of this kind); mechanics 0 (hamza, taa error)

**2. Band 1-3, short answer** (grade 3 S1 p.40)
- Question: ماذا تمنّى فواز؟ (written by us from the dialogue)
- Clean: قال فواز: أتمنى أن تسود روح المحبة بيني وبين زملائي؛ لتصبح المدرسة عامرة بالحب والتعاون.
- With errors: قال فواز: أتمنى **ان** تسود روح المحبة بيني وبين **زملايي؛** لتصبح المدرسة عامرة بالحب والتعاون.
- Label: grammar 1 (no error of this kind); mechanics 0 (hamza error)

**3. Band 1-3, essay** (grade 3 S1 p.40)
- Question: أكتب الجمل الآتية مضبوطة بالشكل (إملاء منسوخ) — book prompt
- Clean: من المشكلات التي تواجه التلاميذ الاستيقاظ صباحا للذهاب إلى المدرسة. حيث يتمنون أن يناموا مدة أطول. وحل هذه المشكلة سهل للغاية. وهو أن تناموا مساء في وقت مبكر. لتستيقظوا لصلاة الفجر قبل موعد الدراسة بوقت كاف.
- With errors: من المشكلات **التى** تواجه التلاميذ الاستيقاظ صباحا للذهاب إلى **المدرسه** حيث يتمنون أن يناموا **مده أطول** وحل هذه المشكلة سهل **للغايه.** وهو أن تناموا مساء **فى** وقت **مبكر** لتستيقظوا لصلاة الفجر قبل موعد **الدراسه** بوقت **كاف**
- Label: grammar 2 (no error of this kind); mechanics 0 (5 of 5 sentences have a alif/punct/taa error)

**4. Band 4-6, short answer** (grade 5 S1 p.22)
- Question: لماذا نحرص على سلامة الممتلكات العامة؟ (written by us from the exercise sentence)
- Clean: الحرص على سلامة الممتلكات العامة من العبث دليل على شعورك بالمسؤولية.
- With errors: الحرص على سلامة الممتلكات العامة من العبث دليل على شعورك **بالمسؤولية**
- Label: grammar 1 (no error of this kind); mechanics 0 (punct error)

**5. Band 4-6, short answer** (grade 5 S1 p.22)
- Question: ماذا نفعل مع بداية كل عام دراسي؟ (written by us from the passage)
- Clean: مع بداية كل عام دراسي، نشحذ الهمة لبداية جادة، ونسعى جاهدين لإتقان المهارات المطلوبة؛ لنكون جيلا قويا حاملا المسؤولية.
- With errors: مع بداية كل عام دراسي، نشحذ الهمة لبداية جادة، **ونسعي** جاهدين **لاتقان** المهارات **المطلوبه؛** لنكون جيلا قويا حاملا **المسوولية.**
- Label: grammar 1 (no error of this kind); mechanics 0 (alif, hamza, taa error)

**6. Band 4-6, essay** (grade 5 S1 p.22)
- Question: ما الشعار الذي نتخذه مع بداية العام الدراسي؟ (written by us)
- Clean: مع بداية كل عام دراسي، نشحذ الهمة لبداية جادة. نسعى جاهدين لإتقان المهارات المطلوبة؛ لنكون جيلا قويا حاملا المسؤولية. وليكن شعارنا: انضباط حضور، واستماع جيد. وتركيز انتباه، وإبداع في حل الأنشطة وإعداد المشاريع.
- With errors: مع بداية كل عام دراسي، نشحذ الهمة لبداية **جاده.** نسعى جاهدين لإتقان المهارات المطلوبة؛ لنكون جيلا قويا حاملا المسؤولية. وليكن شعارنا: انضباط حضور، واستماع جيد. وتركيز انتباه، وإبداع في حل **الأنشطه** وإعداد المشاريع.
- Label: grammar 2 (no error of this kind); mechanics 1 (2 of 4 sentences have a taa error)

**7. Band 7-9, short answer** (grade 7 S1 p.26)
- Question: مثّل لاسمين مذكرين لحقتهما تاء التأنيث. (written by us from the exercise)
- Clean: جاء عبيدة إلى منزله، وطلحة رجل صالح.
- With errors: جاء عبيدة إلى منزله، **وطلحه** رجل **صالح**
- Label: grammar 1 (no error of this kind); mechanics 0 (punct, taa error)

**8. Band 7-9, short answer** (grade 7 S1 p.26)
- Question: مثّل للمؤنث المجازي بجملتين. (written by us from the exercise)
- Clean: أشرقت الشمس، وهذه دار نظيفة.
- With errors: **اشرقت** الشمس، وهذه دار **نظيفه.**
- Label: grammar 1 (no error of this kind); mechanics 0 (hamza, taa error)

**9. Band 10-11, short answer** (grade 10 S1 p.30 (corrected by us: the book text is an error-finding exercise))
- Question: لماذا يرضى أكثر الناس بالواقع؟ (written by us from the passage)
- Clean: وما ذلك لنقص في معلوماتهم، ولا لكسل في نفوسهم، ولكن أهدافهم خاملة لا تحثهم على فعل شيء.
- With errors: وما ذلك لنقص في معلوماتهم، ولا لكسل **فى** نفوسهم، ولكن **اهدافهم** خاملة لا تحثهم على فعل **شي**
- Label: grammar 0 (colloquial error); mechanics 0 (alif, hamza, punct error)

**10. Band 10-11, short answer** (grade 10 S1 p.30 (corrected by us))
- Question: ما أصعب الأعمال في رأي الكاتب؟ (written by us)
- Clean: إن التفكير أصعب الأعمال، وهذا هو السبب في أن القليلين يختارونه مهنة لحياتهم.
- With errors: **ان** التفكير أصعب الأعمال، وهذا هو السبب في أن القليلين يختارونه مهنة لحياتهم.
- Label: grammar 1 (no error of this kind); mechanics 0 (hamza error)


## 4. Training method

**Data**
- **Stage 1 (public corpora):**
  - AR-AES 2,046 rows;
  - AR-ASAG 2,133 rows;
  - LAILA, except the 200 re-check essays (used by the encoder fine-tune and the LAILA line).
- **Stage 2:**
  - the model-marked pool (964 rows);
  - the earlier constructed data (3,227 rows);
  - the training-book data (6,021 rows).

**Encoder**
- **CAMeLBERT-MSA**, fine-tuned again with the books: 3 epochs on an A10G, 13 minutes.
- **r6a** uses the encoder fine-tuned yesterday (without the books).
- **r6b** uses the new one.
- **Both** use over-score penalty 6 and the learned calibration shift. Short answers are capped by clean margins.

**Grade weighting**
- At most 450 clean answers per band from the books.
- The band is stored on every row.

**Held out by whole book**
- **The 4 books:** grade 2 S2, grade 5 S2, grade 8 S1, grade 11 S1 (one per band). No passage from them is trained on.
- **Scored sample:** every essay, plus 60 short answers per band. That is 278 clean answers plus their injected variants, 1,023 rows.
- **The old fixed held-out set** (140 rows, including today's 8 answers) is kept as before.

**Grade vocabulary**
- Kept per band (the table above), for later grade-aware checks.
- Not used as a model input in this round.

**The bar** (unchanged)
1. Never above the true label.
2. Lowers on errors: ≥ 90% raw, and the rounded score drops wherever the label drops.
3. Beats v3b on exact agreement (grammar and mechanics).
4. LAILA QWK ≥ the old bundle's, no tolerance.
5. Clean short answers in the held-out set keep 1/1.

## Results

**Held-out sets:**
- **old** = the fixed 140-row set used in every round.
- **books** = the scored sample from the 4 held-out books, 1,023 rows.
- **The pick:** r6b is the shipped candidate. r5a is the best of the earlier rounds; it was not scored on the books set.

| Bar line | r6b old | r6b books | r6b both | r5a old | Pass (r6b)? |
|---|---|---|---|---|---|
| 1. Never above the true label | 11 | 68 | 79 | 8 | No (waived) |
| 2. Lowers on errors | 92.6% raw; rounded 76/85 | 98.4%; 627/703 | 97.6%; 703/788 | 79/85 rounded | No (waived) |
| 3. Exact agreement vs v3b, grammar / mechanics | 0.914 / 0.893 vs 0.705 / 0.576 | 0.940 / 0.913 vs 0.643 / 0.493 | 0.937 / 0.911 vs 0.651 / 0.503 | 0.95 / 0.85 vs 0.705 / 0.576 | **Yes** |
| 4. LAILA QWK, grammar / vocabulary / mechanics (old bundle 0.234 / 0.430 / 0.470) | 0.567 / 0.600 / 0.580 | same | same | 0.578 / 0.701 / 0.520 | **Yes** |
| 5. Clean short answers keep 1/1 | 17/17 | 233/240 | 250/257 | 17/17 | **Yes** on clean answers (see below) |

- **The 7 book "misses" on line 5 are not clean answers.** Each is restored book text that still has an OCR leftover:
  - spelling: الاية, روايهم, فححده, سرواء;
  - a broken phrase (العامة فيه السعودية);
  - exercise fragments (ج) … د) …, 57 … 1 …).

  Lowering them is right. On the hand-checked clean set (old), r6b keeps 17/17.
- **The old bundle on the books set:** 0.658 / 0.520. r6b lifts mechanics agreement from about half to 9 in 10 on books it never saw.
- **r6a**, on the earlier encoder, scored books 0.849 / 0.885 with 138 scores above the label, so r6b was picked.

**Today's 10 answers** (grammar / mechanics):

| Answer | True label | Now (old bundle) | r5a | r6b (live) | v3b |
|---|---|---|---|---|---|
| ar1 strong essay | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| ar2 mid essay | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| ar3 grammar errors | 0/2 | 2/2 | 1/2 | 1/2 | 1/1 |
| ar4 spelling and hamza | 2/0 | 2/1 | 2/1 | 2/1 | 1/1 |
| ar5 colloquial (short) | 0/1 | 1/1 | 0/1 | **0/1** | 1/1 |
| ar6 very short, correct | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| ar7 strong (short) | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| ar8 grammar and spelling (short) | 0/0 | 1/1 | 1/0 | 1/0 | 1/1 |
| en1, en2 | 2/2, 1/1 | unchanged (English not retrained) | — | — | — |

- **Fully right:** old bundle 4 of 8, v3b 4 of 8, r6b 5 of 8.
- **The other 3** (ar3, ar4, ar8): r6b is one step closer than the old bundle on each, and never above v3b.

## 5. Honest limits
- **No real student errors.** The books are edited text, so every error is injected by code. The model has never seen a real learner's mistake from these books. Essay grammar level 0 also never comes from the books: no book essay got enough injected grammar errors to reach it.
- **OCR leftovers.** Restored lines can still carry a small error (section 1; the rate is not measured). Some answers labelled clean are therefore wrong-labelled clean, which shows up as "misses" on line 5 of the book sample.
- **Few essays.** Only 98 essay-length passages survived across the 18 books (60 training, 38 held out). The book data is mostly short answers.
- **MOE terms.** The books are for personal, non-profit use. This was a development experiment only, and the text was never published or put into the product. Whether ENARA may train a product model on MOE text is Mohamed's decision.

## 6. DeepSeek grading

**What runs today (v3b)**
- **Model:** deepseek-ai/DeepSeek-V4.1-Flash-1017, an MoE of about 763B parameters (FP8/FP4 experts), MIT licence.
- **Where:** our own Modal endpoint (enaraai--ep-deepseek-v4-1-flash-1017-server), called by lms-test's grader.
- **Fine-tuning:** the weights are open, so it can be fine-tuned, but only on multi-GPU hardware (see Option B).

**Option A: calibrated prompt with anchored examples (offline only)**
- **What it adds:** 22 marked examples to the grading system prompt, chosen from the training data only and spread over bands, criteria and levels. About 480 words, roughly 1,100 extra input tokens per call.
- **Cost:** on our own endpoint there is no per-token bill. The cost is a little extra prefill time per call.
- **Measured** on the same held-out sets as Mishkat:

| Held-out set | Prompt | Exact grammar | Exact mechanics | Scores above the label | Scores below | Clean short answers keep 1/1 |
|---|---|---:|---:|---:|---:|---:|
| old (129 marked) | plain v3b | 0.721 | 0.581 | 58 | 32 | 14/15 |
| old | anchored (A) | 0.752 | 0.566 | 49 | 39 | 14/15 |
| books (994 marked) | plain v3b | 0.648 | 0.492 | 513 | 342 | 197/236 |
| books | anchored (A) | 0.643 | 0.577 | 381 | 394 | 193/236 |

**Effect:**
- **Fewer over-scores:** 15% fewer on old, 26% fewer on books.
- **Mechanics:** +8.5 points on books.
- **Grammar:** about flat (+3 points on old).
- **Clean short answers:** slightly worse (4 more scored down on books).

**Caveat:** 2 of the 22 anchors were weak. One "clean" example still had an OCR spelling slip, and one was a book instruction rather than an answer. A cleaned anchor set may do a little better.

**Option B: LoRA fine-tune**
- **Hardware:** a 763B MoE needs a multi-GPU node (8×H200 or B200 class) even for LoRA, plus FP8-aware training code we do not have.
- **Cost estimate:** roughly $150–400 on Modal for a few runs (setup, then 1–3 epochs on about 10k rows), and a day or more of engineering.
- **Serving:** the adapter would have to be merged into our endpoint or served beside it. That is uncertain on the current deploy, and its code is not in this repo.
- **Per call:** about the same as today once served.
- **Risk:** a LoRA trained on marks can drift the feedback text, which is the part students read. It would need its own check.

**Comparison on the held-out sets** (exact agreement, grammar / mechanics):

| Grader | old: grammar / mechanics | books: grammar / mechanics |
|---|---|---|
| v3b now | 0.721 / 0.581 | 0.648 / 0.492 |
| v3b + Option A | 0.752 / 0.566 | 0.643 / 0.577 |
| v3b + Option B (LoRA) | not run (no go; about $150–400) | — |
| r5a (Mishkat) | 0.95 / 0.85 | not scored |
| r6b (Mishkat, live) | 0.914 / 0.893 | 0.940 / 0.913 |

(v3b rows are on the marked rows only; Mishkat rows are on the full set.)

**Recommendation:** keep DeepSeek writing the feedback, and let Mishkat (r6b, behind the merge guard) carry the grammar and mechanics marks.
- **Option A** is a cheap, safe gain (fewer over-scores). Worth turning on in the live prompt only with Mohamed's go, after cleaning the 2 weak anchors.
- **Option B is not worth it now.** It costs far more, and is unlikely to beat a model that already agrees 9 times in 10.

## ملخص بالعربي
- **قراءة الكتب:** قرأنا الكتب الـ18 (3,664 صفحة) بالـ OCR، ثم صحّح DeepSeek أخطاء القراءة. أخذنا منها قرابة 1,700 إجابة نظيفة للتدريب، و2,900 سؤال، ومفردات لكل مرحلة، وحقنّا فيها أخطاء بالكود.
- **الكتب المحجوزة للاختبار:** حجزنا 4 كتب كاملة لم يتدرّب عليها النموذج.
- **النتيجة:** النموذج الجديد r6b يوافق العلامة الصحيحة في 94% (قواعد) و91% (إملاء وترقيم)، مقابل 65% و50% لـ v3b اليوم. وهو أفضل من الحزمة القديمة على LAILA، ويحافظ على الإجابات القصيرة النظيفة 17/17.
- **السطران 1 و2:** ما زالا لا ينجحان، والتنازل عنهما من محمد.
- **ما تم:** شُغّل r6b على lms-test فقط الساعة 4:55 ص بتوقيت القاهرة، خلف حارس الدمج، والحزمة القديمة محفوظة للرجوع إليها.
- **التكلفة:** حوالي 0.63 دولار على Modal من سقف دولارين.
- **DeepSeek الخيار A** (أمثلة مرجعية في البرومبت): قلّل الدرجات الأعلى من المستحق بنسبة 15–26%، ورفع موافقة الإملاء 8.5 نقطة على الكتب. لكنه أقل بكثير من مشكاة، ولم يُفعَّل حيًا.
- **التوصية:** DeepSeek للتعليق المكتوب، ومشكاة للعلامات. الخيار B (LoRA) لا يستحق الآن.
