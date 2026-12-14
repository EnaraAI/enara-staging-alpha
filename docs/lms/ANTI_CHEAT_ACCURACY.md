# Anti-cheating accuracy test (track B, step 4)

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
| score_jump (track A) | **No, not as a flag** | 0.2% of attempts, at the strictest setting tested | 0.3% of cheaters |
| weak_but_correct (track A) | **No, not as a flag** | 0.1% of attempts | 0.3% of cheaters |
| speed (track A) | **No, not as a flag** | 0.05% of exam sittings | 1.3% of cheaters |
| tab_leave, paste (track A) | Not measurable | No real exam logs exist yet | |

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
  - **A second opinion from DeepSeek on raised "innocent" pairs** (775 pairs, blind): rejected. It called 15–25% of ordinary
    on-topic pairs "copied" and 36 of 43 independent simulated pairs "copied". It cannot be used to clean labels.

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

### Track A's rule flags (do not ship as flags)

**score_jump** (Eedi, 222,523 attempts):

| Setting | Innocent attempts flagged | Cheating caught |
|---|---|---|
| jump ≥ 0.4, score ≥ 0.9, z ≥ 2 | 2,090 (0.94%) | 37/2,668 (1.4%) |
| jump ≥ 0.6, score ≥ 0.9 | 447 (0.20%) | 7/2,668 |

**weak_but_correct** (weak ≤ 0.4, 3+ earlier quizzes, hard ≤ 0.5):

| Setting | Innocent attempts flagged | Cheating caught |
|---|---|---|
| 3+ such questions | 743 (0.33%) | 26/2,668 (1%) |
| 4+ such questions | 227 (0.10%) | 7/2,668 |

**speed** (EdNet, 218,927 sittings): a right answer to a hard question in a quarter of the usual time and half the student's own
pace, for a below-median student, at least 3 times in a sitting.

| Setting | Innocent sittings flagged | Cheating caught |
|---|---|---|
| hard ≤ 0.4 | 108 (0.05%) | 50/4,000 (1.3%); 40/911 when 5 answers were copied fast |
| hard ≤ 0.55 | 612 (0.28%) | 435/4,000 (11%) |

**What this means.** Every setting flags more innocent students than cheaters, often many times more. Real students jump, guess
fast and get hard questions right far more often than cheating shows up in these signals. If track A keeps them, they should be
context on another flag, not flags of their own. Scores here are 0 to 1 shares of the quiz.

**tab_leave and paste** cannot be measured: there are no real exam event logs yet. Measure them on the first real exams before any
strength above low.

## Thresholds for track A

`research/anti-cheat/thresholds.json` holds the semantic_similarity and mcq_copying settings above, in the shapes the detector code
takes:
- `SimilarityThresholds` per language;
- `McqThresholds` plus `minQuestions: 20` and `minClassSize: 10`.

For the rule flags, the least noisy settings measured are the "strictest setting tested" rows above. My recommendation is still not to
raise them as flags.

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
   - the other flags: `eval_rules_eedi.py`, `eval_speed_ednet.py` and `eval_writing_jump.py`.

Each script's header gives its exact arguments.
