# Anti-cheating accuracy test (track B, steps 4–5)

14 Dec 2026, measured between 7:55 PM and 10:00 PM Cairo time. Arabic and English are measured separately. The headline number for
every flag is the **false-alarm rate on innocent students**. Thresholds were chosen on one half of the questions ("dev"), and the
numbers below come from the other half ("test") unless a line says otherwise. "Upper" is the 95% upper bound.

Code: the detectors are in `backend/src/examIntegrity/mishkat/` (pure functions, unit tests in
`backend/test/examIntegrityMishkat.test.ts`). The harness is in `research/anti-cheat/`. The recommended thresholds for track A's
config are in `research/anti-cheat/thresholds.json`.

## Bottom line

| Flag | Ship? | Innocent students wrongly flagged (test) | What it catches |
|---|---|---|---|
| mcq_copying, high (exams of 20+ questions) | **Yes** | 0 of 25,545 (20, 30 and 40 questions) | about half of full copies on 30–40-question exams; little on 20-question exams |
| mcq_copying, medium | **Yes** | 0 of 19,402 on 20–30 questions; 6 of 6,143 (0.1%) on 40 | 45–64% of full copies on 30–40 questions |
| semantic_similarity, English, 40+ words | **Yes, high** | 2 of 865 (0.23%, upper 0.84%); this one pair shares a whole paragraph, so it is probably real copying in the dataset | 100% of lightly edited copies, 98% of reworded, 94% of disguised, 69% of half-blended |
| semantic_similarity, English, 15–39 words | Yes, medium only | 0 of 1,175 (upper 0.31%) | 28% of lightly edited copies; reworded copies almost never |
| semantic_similarity, Arabic, 40+ words | **Owner decision** (see below) | 0 of 1,021 (upper 0.36%) | 35% of lightly edited copies; reworded copies almost never |
| semantic_similarity, Arabic, 15–39 words | **Owner decision** | 6 of 1,979 (0.30%, upper 0.66%), all near-identical wording | 44% of lightly edited copies; reworded copies almost never |
| semantic_similarity, under 15 words | **No**: never flag | | Short answers converge on the same words by themselves |
| writing_level_jump | **No** | 1 of 348 (0.3%), simulated students only | 37%. The data is too thin to prove a near-zero false-alarm rate (see below) |
| unexpected_correct (replaces weak_but_correct) | **Yes, approved**: typed / numeric / written items only, 10+ | about 0.1% of attempts by design (24 of 23,666 at 10 items) | 25–52% of weak pupils who copy all answers (10 to 40 items); 7–16% if they copy half |
| weak_but_correct (track A) | **No**: replaced by unexpected_correct | 9.7% of quiz attempts (1+ point) | 17% of full copiers |
| score_jump (track A) | **No**: context only | 4.5% low, 0.81% high | 28% / 9.5% of full copiers |
| speed (track A) | **No**: context only | 3.1% of sittings (1 fast hard answer) | depends only on how fast copying is |
| tab_leave, paste (track A) | Context only; not measurable | No real exam logs exist yet | |

**Owner decision needed: Arabic semantic_similarity.** It almost never raises an innocent pair. But in Arabic it only catches
copies that keep most of the wording (lazy copying). A student who rewords the copied answer is not caught. Choices:

- **(a)** Ship Arabic as a "near-identical answers" flag only, with exactly that wording to the teacher.
- **(b)** Hold Arabic until we have real ENARA Arabic classes to tune on.

I recommend (a): it is safe and it catches the common lazy case.

## Test data and sample sizes

No real student names are used anywhere. Student ids are the datasets' own anonymous ids. None of the data is committed (licences
below); the scripts rebuild it.

- **Written answers, innocent side.** Real answers from public datasets, grouped into "classes" of answers to the same question. Each
  answer comes from a different person writing alone, so every pair in a class is an innocent pair.
  - **Arabic: 5,397 answers in 155 classes, 96,925 pairs.**
    - AR-ASAG: 2,132 short answers, 48 questions.
    - AR-AES: 1,465 university answers in their real class groups.
    - LAILA: 1,440 essays.
    - The lms-test Mishkat simulation: 360 answers by 120 simulated learners.
  - **English: 9,545 answers in 255 classes, 176,090 pairs.**
    - SciEntsBank: 7,745 grade 3–6 short answers.
    - PERSUADE 2.0: 1,800 grade 6–12 essays.
- **Written answers, copying side.** DeepSeek played a student copying a classmate. It made 762 jobs, 394 Arabic and 370 English.
  Each job has four versions:
  - **light:** a few words changed;
  - **reworded:** every sentence reworded;
  - **disguised:** ideas reordered, vocabulary changed, one detail added and one dropped;
  - **half-blended:** half the copier's own answer, half the classmate's.

  That gives 3,048 copies. It kept the student's level and spelling mistakes. Each copy replaces the copier's real answer in the
  class, so it is judged against real classmates.
- **MCQ.** Eedi (a real maths diagnostic platform with real wrong-option choices) gave 4,000 class-by-quiz exams (56,280
  student-exams). To get longer exams, quizzes taken by the same class were joined into exams of 20, 30 and 40 questions:
  - 20 questions: 1,633 exams, 22,079 student-exams;
  - 30 questions: 1,207 exams, 15,781;
  - 40 questions: 930 exams, 11,986.

  Copying cases (1,860 to 3,266 per length) are made inside each exam: a student takes 30%, 50%, 80% or 100% of a classmate's answers.
  The source is either a stronger student or a random one. As a sanity check, the lms-test demo-school MCQ exams were rebuilt from
  the seed code: 130 exams and 3,342 pairs, all innocent. No flag was raised on them.
- **Rule flags (track A's).**
  - score_jump and weak_but_correct: 20,000 Eedi pupils, 222,523 quiz attempts with 3 or more earlier quizzes, and 2,668 copying cases
    (a pupil takes part of a stronger classmate's answers).
  - speed: EdNet (an English test-prep app with real answer times), 14,220 students, 218,927 sittings, 4.7 million timed answers,
    and 4,000 copying cases (a weaker student answers 2, 3 or 5 hard questions correctly in 15–50% of the usual time).
- **writing_level_jump.** Real Mishkat7B trait scores from lms-test (run 46917923146): 116 simulated students with 3 graded
  answers each.

**The public datasets contain real copying.**
- AR-AES, AR-ASAG and SciEntsBank contain pairs of 14–98-word answers that are word-for-word identical, including the same spelling
  mistakes. There are 161 such Arabic pairs (150 of them in AR-AES) and 11 English pairs.
- These pairs are not innocent. They are reported apart. They are counted neither as false alarms nor as catches.
- The detector does raise them, which is the right behaviour: 23 at Arabic high.
- Some near-copies with small edits remain in the "innocent" side. They push the Arabic thresholds up. So the Arabic catch rates
  below are a floor.

## Results per flag

### mcq_copying (ship)

**Method.**
- The method is error-similarity analysis with a joint model. Two students who copy share the same *wrong* options.
- For each question, the chance that two students pick the same wrong option is estimated from the rest of the class's wrong
  choices and from each student's chance of getting it wrong (a Rasch estimate from their score).
- The count of identical wrong answers is compared with that chance (Poisson-binomial tail). It is then multiplied by the number of
  pairs in the class, so a big class does not produce chance hits.
- The joint model beat the plain version at every length.

| Exam length | Strength (rule) | Innocent students flagged, test / dev | Full copies caught | 80% copies | 50% copies |
|---|---|---|---|---|---|
| 40 questions | high (pAdj ≤ 1e-4, 5+ same wrong) | 0 / 6,143 · 0 / 5,843 | 123/246 (50%) | 52/225 (23%) | 3/213 |
| 40 questions | medium (pAdj ≤ 1e-3, 4+) | 6 / 6,143 · 4 / 5,843 | 158/246 (64%) | 86/225 (38%) | 11/213 |
| 30 questions | high | 0 / 8,020 · 0 / 7,761 | 80/296 (27%) | 16/284 (6%) | 1/303 |
| 30 questions | medium | 0 / 8,020 · 0 / 7,761 | 132/296 (45%) | 36/284 (13%) | 3/303 |
| 20 questions | high | 0 / 11,382 · 0 / 10,697 | 5/449 (1%) | 0/417 | 0/413 |
| 20 questions | medium | 0 / 11,382 · 0 / 10,697 | 35/449 (8%) | 7/417 (2%) | 0/413 |
| 10 questions | any | 0 / 27,202 | 8/946 (1%) | – | – |

- Copying 30% of answers is never caught at these settings.
- Copying a strong student is caught less often than copying a random one, because a strong student has few wrong answers to share.
  At 40 questions, high catches 67/476 of the "copied a stronger student" cases and 111/476 of the "copied a random classmate" cases.
- The 10 medium flags on 40-question exams may themselves be real copying: Eedi is homework, which students can do together.
- **Recommendation:**
  - run only on exams with 20 or more MCQ questions and 10 or more students;
  - high = pAdj ≤ 1e-4 and 5 or more identical wrong answers;
  - medium = pAdj ≤ 1e-3 and 4 or more.

**Pooling over a class's tests (step 5, shipped).** Most school quizzes are 10–20 questions, where one quiz shows almost nothing. A pair
who sit together every week leave evidence that adds up, so the live detector judges each pair on the class's last 8 tests together
(`backend/src/examIntegrity/mishkat/runMcq.ts`). Measured on 1,500 real classes with 8 real quizzes each (8–12 questions;
`prep_mcq_pool.py`, `eval_mcq_pool.ts`), the same thresholds:

| Quizzes pooled | 1 | 2 | 3 | 4 | 6 | 8 |
|---|---|---|---|---|---|---|
| Innocent pairs flagged high, test (of 182,439) | 0 | 0 | 0 | 0 | 2 | 5 |
| Innocent pairs flagged medium, test | 0 | 0 | 0 | 2 | 7 | 14 |
| Copying on every quiz, caught high (of 1,500) | 0% | 0% | 3% | 10% | 29% | 45% |
| Copying on every quiz, caught medium | 0% | 1% | 7% | 19% | 39% | 54% |
| Copying on half the quizzes, caught high | 0% | 0% | 0% | 0% | 1% | 4% |

- Dev half (186,612 pairs): 4 high and 9 medium at 8 quizzes. Re-judging the class after every new quiz ("any look", 2 to 8 quizzes)
  flagged 5 (test) and 6 (dev) innocent pairs high: about 1 in 35,000 pairs. In a school of 10 classes of 25 (3,000 pairs) with weekly
  quizzes (about 5 windows of 8 a year), that is under one false high flag a year.
- A random pair copying is caught more often (49% high at 8 quizzes) than a weak pupil copying a strong one (45%): a strong pupil has
  fewer wrong answers to share.
- Copying on a quarter of the quizzes is not caught. Shipped as high and medium; the reason names no one; the partner is in the
  evidence for the teacher.
- On the lms-test demo seed (every seeded wrong answer is the same option), nothing is raised; with E2E scenario 77's three extra
  tests, only its copying pair is (`seed_mcq_check.ts`).

### semantic_similarity (ship English; Arabic needs the owner's choice)

**Method.**
- Each answer is embedded with `multilingual-e5-small`, one model for both languages, small enough for CPU.
- Each pair in a class gets a score:

  `score = excess + margin + 0.25 × rareExcess`

  - **excess:** how far the pair's similarity stands above what each student usually reaches with the rest of the class;
  - **margin:** how far it stands above each student's next closest classmate;
  - **rareExcess:** the same "above the class" measure for shared words and word pairs that are rare in this class.
- The question, the model answer and the source text are left out of the word comparison.
- Arabic is normalised first: alef forms, taa marbuta / haa, alef maqsura, hamza seats, diacritics, tatweel, Arabic-Indic digits
  and common prefixes.
- Thresholds depend on the length of the shorter answer.

**Results** (test half; "innocent" is the share of innocent answers in that length band that were flagged):

| Language, length | Strength | Threshold | Innocent flagged | Light | Reworded | Disguised | Half-blended |
|---|---|---|---|---|---|---|---|
| English, 40+ words | high | 0.08 | 2 / 865 (upper 0.84%) | 54/54 | 53/54 | 51/54 | 37/54 |
| English, 15–39 words | medium | 0.33 | 0 / 1,175 (upper 0.31%) | 20/72 | 1/71 | 0/72 | 1/72 |
| Arabic, 40+ words | high | 0.29 | 0 / 1,021 (upper 0.36%) | 23/66 | 1/64 | 0/64 | 1/66 |
| Arabic, 15–39 words | medium | 0.23 | 6 / 1,979 (upper 0.66%) | 36/81 | 1/82 | 0/82 | 0/81 |
| under 15 words | none | – | – | 0 | 0 | 0 | 0 |

- **Copies paired with uninvolved classmates.** No raised pair was a copy matched with an uninvolved classmate: 0 of 26,320 Arabic
  and 0 of 26,084 English pairs.
- **On all questions (dev and test together):**
  - Arabic high flags 0 of 5,397 innocent answers;
  - Arabic medium flags 8;
  - English high flags 2 of 9,545;
  - English medium flags 0.
- **The 6 Arabic medium flags** are two students writing the same definition in nearly the same words, twice with the same spelling
  slips. This is copying or a memorised definition. If the teacher gives a model answer, its wording is excluded.
- **Why Arabic catches less.** The Arabic "innocent" data contains real near-copies that set the bar high, and the encoder separates
  Arabic rewordings less well. Measured against the cleanest innocent Arabic classes only (the lms-test simulation and LAILA), the
  same score catches 85–90% of light copies and 15–40% of reworded ones with no innocent pair above them. That is promising but not
  proven, so it is not what I recommend shipping.
- **What was tried and dropped:**
  - **Encoders:** paraphrase-multilingual-MiniLM (it squashes long Arabic essays together) and Mishkat's own CAMeLBERT-MSA /
    DeBERTa encoders. On the same Arabic subset, with 1 innocent pair in 1,000 raised, e5-small caught light 78%, reworded 44%,
    disguised 31%, while CAMeLBERT caught 71%, 19%, 12%. multilingual-e5-base (2.4× the size) was no better than e5-small.
  - **Sentence-by-sentence alignment:** no steady gain over the whole-answer score.

**Is the encoder the cause? (step 5, `enc_table.py`, 14 Dec, CPU.)** The Arabic test was re-run with six encoders after the same
normalisation, on the test half, with the threshold set so that 1 innocent pair in 1,000 is raised. The best of the two features (score
or excess over the class) is shown for each copy type: light / reworded / disguised / half-blended.

| Encoder | 15–39 words | 40+ words | 40+ words, cleanest classes only (14 per type) |
|---|---|---|---|
| multilingual-e5-small (current) | 52 / 23 / 9 / 5% | 21 / 8 / 6 / 5% | 100 / 71 / 71 / 100% |
| e5-small, Arabic normalised | 58 / 20 / 4 / 4% | 26 / 9 / 6 / 5% | 100 / 71 / 79 / 100% |
| multilingual-e5-large | 41 / 21 / 9 / 6% | 32 / 17 / 12 / 6% | 100 / 79 / 71 / 93% |
| BGE-M3 | 59 / 26 / 9 / 9% | 27 / 19 / 12 / 9% | 100 / 43 / 50 / 64% |
| Arabic-specific sentence encoder | 65 / 21 / 10 / 7% | 38 / 20 / 14 / 12% | 86 / 43 / 36 / 57% |
| Mishkat's encoder (CAMeLBERT) | 53 / 11 / 5 / 4% | 23 / 5 / 0 / 2% | 100 / 36 / 64 / 64% |
| Mishkat-ALLaM (the 7B model's own states) | pending: Modal is off | | |
| *English, e5-small, for comparison* | *92 / 37 / 22 / 25%* | *100 / 100 / 100 / 93%* | |

- No encoder makes Arabic as strong as English. Bigger multilingual models, BGE-M3, an Arabic-specific encoder and Mishkat's own
  encoder all catch about one reworded copy in five on the full data.
- The gap comes mostly from the Arabic data: on the cleanest classes the current e5-small catches 71% of reworded copies at 40+ words.
  That is only 14 copies per type, so it is a hint, not a result.
- So the encoder stays e5-small, and the owner choice above stands. Real ENARA Arabic classes are what will settle it.
  - **A second opinion from DeepSeek on raised "innocent" pairs** (775 pairs, blind): rejected. It called 15–25% of ordinary
    on-topic pairs "copied" and 36 of 43 independent simulated pairs "copied". It cannot be used to clean labels.

**Live path (step 6, `backend/src/examIntegrity/mishkat/runSimilarity.ts`).**
- **Daily job:** the same job as mcq_copying. It covers class tests with written answers submitted in the last 2 days, in schools
  with exam integrity on.
- **Grouping:** each written question's answers (each student's latest attempt) are split by script. A group needs 6+ answers.
- **Embedding:** our own service, `deploy/modal/anticheat-embed` (e5-small at the pinned revision, CPU, scales to zero).
  `MISHKAT_EMBED_ENDPOINT` holds its address; its key is derived (`anticheat-embed/v1`).
- **Flags:** one per attempt. The reason names the question, never the partner, and the evidence never holds answer text.
- **Strengths:** English uses the thresholds above (high at 40+ words, medium at 15–39, nothing under 15). Arabic: the owner chose
  option (a), "near-identical" answers only (high from 0.29 at 40+ words, medium from 0.23 at 15–39), worded that way.
- **The teacher's option:** "Alert me when two written answers are nearly identical" / «نبّهني إذا تطابقت إجابتان مكتوبتان تقريبًا»
  on each assignment with written answers (`Assignment.similarityAlerts`), on by default. It covers both languages. Off: nothing of
  that assignment is read or embedded. Shown in the teacher's language (the one chosen on the exam integrity page, else the
  browser's). Students see nothing; the flags go to the teacher and the director, summary first, numbers under "Technical details".
- **Service:** deployed and live-checked on 15 Dec 2026 at 9:10 AM Cairo (run 49484549673): 401 without a key, the 16 reference
  vectors equal to the accuracy test's (lowest cosine 1.00000), only the copied pair flagged in English and Arabic. Frugal
  settings: 1 CPU, no warm container, one container at most, gone 60 s after the last request (cold call 1.5 s, warm 0.15 s).
- **Without `MISHKAT_EMBED_ENDPOINT`** the job says `notConfigured` and raises nothing, quietly (the rollback). The E2E stack uses
  a stand-in in the same container (`maintenance/anticheatEmbedMock.ts`, scenario 80) with the real thresholds.
- **Live check:** `.github/workflows/anticheat-embed.yml` deploys the service and checks it through the server's own client:
  401 without a key, vectors equal to this test's reference, and only the copied pair flagged in a synthetic class.

### writing_level_jump (do not ship)

- **Data.** Real Mishkat7B trait scores (grammar, mechanics, vocabulary, organisation) for 116 simulated students with 3 answers each.
- **Rule.** A student's language level on one answer, against the mean of their other two.
- **Results.**
  - Jump ≥ 0.6: 1 of 348 innocent answers flagged (0.3%, upper 1.6%), catching 41 of 110 cheating cases (a below-middle student
    hands in the best classmate's answer).
  - Jump ≥ 0.5: 24 of 348 flagged (7%).
- **Why not ship.** The traits are coarse (most are 0/1). Two earlier answers are too few, and the students are simulated. This
  cannot show a near-zero false-alarm rate.
- **Revisit** when students have 5 or more graded written answers on lms-test.

### Track A's rule flags: root cause (do not ship as flags)

The first run (step 4) used an unfair simulation: the source was any classmate only 20 points higher, the "objective" was Eedi's 308
finest topics (few pupils had 3 earlier answers on one), and my own strict thresholds. That gave the 0.3% catch rate. The rerun below
uses track A's own rules and numbers (`rules.config.ts`, rules-v1), and a fair copier: a real attempt copies a classmate in the same
quiz scoring at least max(80%, own + 20 points), on a share f of the questions; the same attempt is replayed at each f
(`eval_rules_eedi2.py`, `diag_rules_eedi.py`, `diag_speed_ednet.py`). Eedi: 444,496 innocent attempts of 40,000 pupils, 1,500 copiers.

| Rule (track A's numbers) | Innocent attempts flagged | f = 30% | 50% | 80% | 100% |
|---|---|---|---|---|---|
| weak_but_correct, 1+ point | 9.7% | 14% | 15% | 16% | 17% |
| weak_but_correct, 4+ points | 2.0% | 3.8% | 4.7% | 5.3% | 6.9% |
| score_jump, low (25+ points) | 4.5% | 6% | 11% | 21% | 28% |
| score_jump, high (50+ points) | 0.81% | 0.8% | 1.9% | 5.6% | 9.5% |

**Why weak_but_correct fails (the rule, on 4-option quizzes).** Funnel per 10-question quiz (165,779 attempts, 3,000 copiers):
- about 2 questions are "hard" (40% of the class or fewer right), and the strong classmate gets only 1 of them right;
- so copying 100% adds 0.68 hard right answers, and 0.24 on a weak objective (0.5 for a weak copier);
- innocent weak pupils already get 28% of hard questions right, close to the 25% of guessing among 4 options.
- **Mastery source is not the cause:** ENARA's own knowledge tracing (kt-v1 defaults: L0 0.2, T 0.1, S 0.1, guess 1/4, 7-day forgetting;
  weak < 0.5, very weak < 0.3) gives 11.0% innocent vs 19.2% caught at 100%; the raw right rate 9.8% vs 17.7%; the finest topics
  lower on both sides.
- **Thresholds are not the cause:** at every points cut-off copiers are only 2–3 times as likely to be flagged as innocents.
- Weak copiers (earlier average under 50%): 36% flagged, but so are 24% of innocent weak pupils' attempts.

**Why score_jump fails.** Real scores swing: 10% of innocent quizzes are 25+ points above the pupil's last 5. A pupil already at 60–80%
cannot jump far by copying. Caught at low, f = 100%, by earlier average: under 40% 66%; 40–60% 31%; 60–80% 7%; 80%+ 0%.

**Why speed fails** (EdNet, 244,457 sittings, track A's numbers: 35% of the question's usual time and 50% of the pupil's own).
Innocent: 3.1% of sittings have 1+ fast right hard answer, 0.19% have 3+ (fast answers to hard questions are right 55% of the time).
Copiers: entirely set by how fast copying is, which no data shows. Three copied answers at 10–35% of the usual time: 82–96% caught
high; at 35% or slower: under 1%. Glancing at a neighbour's sheet is invisible to it.

**Combined trigger and a silent confirmation question.** Trigger = weak_but_correct (1+) AND (speed OR score_jump); Eedi has no
per-question times, so speed is bounded (never / always fires). The confirmation question is the pupil's next real answer on the
flagged objective (preferring hard ones). It does not separate: innocents and copiers fail it at the same rate (67% vs 64%), because
the trigger picks innocents who really are weak. End to end, one question, flagged if wrong: innocent 0.44% to 6.7%; copiers at
f = 30/50/80/100%: 1.1/2.2/4.3/5.8% (lower bound) to 9.5–11% (upper). Two questions, both wrong: innocent 0.31%, 4.5% caught at 100%.

**Questions that cannot be guessed** (`diag_rules_assist.py`; ASSISTments 2009-10, real pupils' typed numeric and algebra answers with
history; "exams" are blocks of a pupil's next 10/20/40 typed answers; copied answers right at strong pupils' rate on that problem).
Weak pupils get hard typed problems right 19–21% of the time, but such problems on a weak skill are rare (0.09 per 10 answers), so
weak_but_correct (KT) stays weak: 1+ point flags 1.4% of innocent blocks and catches 3.4% of full copiers (weak copiers 29% vs 11% of
innocent weak pupils). A residual check (right answers beyond what the KT level and each problem's difficulty predict), set at 0.1%
innocent blocks flagged, catches weak full copiers 24% / 34% / 53% at 10 / 20 / 40 answers (all copiers 2.2% / 2.9% / 4.3%); on
Eedi multiple choice the same check caught 1.9%. So a level-based check is useful only on non-guessable items, for weak pupils who
copy most of an exam.

**Recommendation.** None of the three as a teacher flag on its own; the confirmation question does not fix them. Show them as context
next to a stronger flag. If a level-based flag is wanted, use the residual check on typed / numeric / written items only, with the KT
level, and measure it on real ENARA exams first.

**tab_leave and paste** cannot be measured: there are no real exam event logs yet. Measure them on the first real exams before any
strength above low.

### unexpected_correct (approved; replaces weak_but_correct)

The owner approved the residual check on non-guessable items. score_jump, speed, tab_leave and paste become context only.
`diag_unexpected_assist.py`, ASSISTments typed answers; full spec in `thresholds.json` → `unexpected_correct`.
- Items: typed, numeric or written only, at least 10. p_i = sigmoid(logit(KT level) + logit(item right rate) − logit(0.65));
  z = (right − Σp) / sqrt(Σp(1−p)). KT level = weakest objective with 3+ evidence before the test, else 0.5.

| Typed items | z at 0.1% innocent | Innocent flagged | Weak copiers, all answers | Weak copiers, half | z at 1% | Weak copiers at 1% |
|---|---|---|---|---|---|---|
| 10–14 | 6.13 | 24 / 23,666 | 25% (507/2,052) | 7% | 3.71 | 59% |
| 15–19 | 6.14 | 16 / 15,154 | 28% (335/1,202) | 9% | 4.01 | 60% |
| 20–29 | 5.99 | 11 / 10,948 | 34% (267/782) | 10% | 4.16 | 68% |
| 30–39 | 6.42 | 7 / 6,829 | 36% (148/412) | 10% | 4.72 | 68% |
| 40+ | 6.41 | 5 / 4,830 | 52% (119/231) | 16% | 5.12 | 73% |

**Confirmation question** (each flagged pupil's next real typed answer on the skill of the least expected right answer), flagged at
the 1% level. Unlike Eedi, it separates: two questions both wrong, innocent vs weak copier, 23% vs 53% at 10 items, 16% vs 54% at 20,
6–8% vs 52% at 30–40. One question wrong: 34–49% vs 63–69% (16% vs 63% at 40). At the 0.1% level only 2–11 innocents are flagged per
length, too few to measure. Use it as supporting evidence on the flag, not as a gate. Recalibrate all of this on real ENARA exams.

## Thresholds for track A

`research/anti-cheat/thresholds.json` holds the semantic_similarity, mcq_copying and unexpected_correct settings above, in the shapes
the detector code takes:
- `SimilarityThresholds` per language;
- `McqThresholds` plus `minQuestions: 20` and `minClassSize: 10`;
- `unexpected_correct`: z thresholds by length band, `minItems: 10`, KT parameters, and the confirmation numbers.

## Caveats

- **The copies are synthetic** (DeepSeek playing a student). Real copiers may hide better or worse.
- **The innocent data contains real copying** (see above). The innocent false-alarm numbers are therefore upper bounds, and the Arabic
  catch rates are floors.
- **The data is not from ENARA schools.** Its sources are university Arabic answers, Arabic learner essays, US school science answers
  and essays, UK maths homework (Eedi), and Korean test prep (EdNet). Thresholds should be re-checked on the first real ENARA classes;
  the harness reruns as is.
- **writing_level_jump uses simulated students** only.

## Licences

- **CC BY 4.0:** AR-ASAG, AR-AES, SciEntsBank and PERSUADE 2.0. They were used, attributed in the run files, and nothing is
  committed.
- **LAILA (CC BY-NC-ND):** used only as innocent text. It was never rewritten and never sent to DeepSeek.
- **Eedi and EdNet** (non-commercial licences): used for measurement only. Nothing is committed. **Owner: please confirm that this
  evaluation-only use is acceptable.**
- **ASSISTments 2009-10** (skill builder): used for measurement only; nothing is committed.
- **ASAP** was not used: its licence is unclear.

## Spend

- **DeepSeek** (our tutor relay on Modal), priced at the upper bound:
  - copies: $1.73;
  - early test runs: about $0.05;
  - the second-opinion run: $0.57.
  - **Total about $2.35.**
- **Anthropic:** $0.
- **Modal GPU:** none. Embeddings ran on CPU in the session.

## How to rerun

1. Download the datasets into one folder, then run `prep_written.py`, `prep_mcq.py` and `prep_mcq_long.py`.
2. Make the copies: run `make_jobs.py`, then `gen_cheats.mjs` (through a `claude/lms-*-run` branch workflow, because the relay key
   lives only in GitHub Actions).
3. Embed: run `dump_texts.ts`, `embed_local.py <texts> <cache> e5s docs` and `export_emb.py`.
4. Evaluate:
   - written answers: `eval_written.ts … thresholds.json`, then `summary_written.py`;
   - threshold choice: `sweep_score.py`;
   - MCQ: `eval_mcq.ts`;
   - MCQ pooling: `prep_mcq_pool.py`, `eval_mcq_pool.ts`; the demo seed: `seed_mcq_check.ts`;
   - the other flags: `eval_rules_eedi2.py`, `diag_rules_eedi.py`, `diag_speed_ednet.py`, `diag_rules_assist.py` (the first run's
     `eval_rules_eedi.py`, `eval_speed_ednet.py`) and `eval_writing_jump.py`;
   - Arabic encoders: `embed_local.py` per model, `eval_written.ts`, then `enc_table.py`.

Each script's header gives its exact arguments.
