# Mishkat simulation: input data

> **Simulated learners: development only, not for claims.**
> No student here is real. Every answer was written by an AI model (Claude) role-playing a pupil, and every error was planted on purpose. Use this data only to check Mishkat's behaviour (fairness, teacher-review rate, latency, stability, cost) during development. Don't use it as evidence of how well Mishkat grades real pupils.

This data follows the approved plan in `../MISHKAT_SIM_PLAN.md`. It contains data only: nothing has been graded, deployed or pushed.

## Files

| file | contents |
|---|---|
| `students.json` | 120 simulated students (S001–S120). Fields: `id`, `class`, `class_label`, `level`, `error_profile`, `error_frequency`, `simulated: true`. There are no names and no personal data. |
| `questions.json` | 12 questions (Q01–Q12): 3 per class, 2 short-answer and 1 essay. Fields: `id`, `class`, `slot`, `type`, `text`, `target_words` or `target_sentences`, and `source` (book, URL, PDF page, verbatim or adapted, OCR-cleaned original wording, note). |
| `answers.json` | 360 answers (A001–A360). Fields: `id`, `student`, `class`, `question`, `type`, `text`, `intended_level`, `intended_errors` (a list of `{type, count}`), `word_count`, `repeat`, `simulated: true`. |
| `source/` | Scripts and the tagged source answers, so the data can be rebuilt (see below). |

## How the data was made

1. **Students.** `source/make_students.py` uses a fixed seed (20261202). It builds 4 classes of 30, with a mix of strong, mid, weak and very weak students close to 25/35/25/15%. Each student gets a habitual error profile taken from the 8 error types:
   - hamza, taa_marbuta, alif_maqsura, irab, agreement, punctuation, colloquial, run_on.
   - **By level:** strong students get 0–1 type (never colloquial or run_on), mid students 2, weak students 3, and very weak students 4–5 (always including colloquial).
   - **By grade:** younger classes lean towards spelling errors (hamza, taa, alif) and older classes towards grammar (i'rab, agreement).
2. **Questions.** The questions come from the 4 books held out of Mishkat's training. Each book was downloaded alone, with page 1 (the advert) skipped. The PDFs are scans with no text layer, so each book was OCR'd with Tesseract (`ara`). The PDF was deleted as soon as OCR finished, and the OCR text was deleted once the prompts were chosen. Prompts were then picked and cleaned of OCR noise. Each question records whether it is verbatim or adapted, and what changed (for example, a length limit added or an oral task turned into a written one). See the next section.
3. **Answers.** Claude wrote each answer in character, as that student, matching their level and error profile (`source/ans_*.txt`):
   - **Tagging:** each deliberate error is tagged inline as `{code:text}`. `build_answers.py` strips the tags to produce the final `text` and counts them to fill `intended_errors`.
   - **Profile check:** the build fails a tag whose type is not in the student's profile.
   - **Count units:** counts are per tagged span. A very weak pupil writing a whole clause in dialect produces many `colloquial` tags, which is why colloquial has the highest total.
   - **Untagged noise:** all prose outside the tags is meant to be correct فصحى. Expect a little untagged noise anyway: these are labels from the writer, not a gold annotation.
   - **No diacritics:** answers are written without tashkeel, as pupils write. i'rab errors therefore show only where they change a letter, such as a missing tanween alif, «ـون/ـين», or «أبو/أبا».
4. **Repeats.** 40 answers have `"repeat": true` (fixed seed 40). There are 10 per class. Per class the picks are 3 strong, 3 mid, 2 weak and 2 very weak, with one essay per level and the rest short answers. That gives 16 essays and 24 short answers. These answers are meant to be graded twice to measure stability.
5. **Validation.** `source/validate.py` checks the following, and all checks pass:
   - 120 students, 30 per class;
   - 12 questions, with 2 short and 1 essay per class;
   - 360 answers, with exactly 3 per student (Q1, Q2 and Q3 of the student's own class);
   - 40 repeats;
   - no empty fields and no leftover tags;
   - class, type and level consistent across all three files.

**Rebuild.** The scripts use absolute paths into this session's scratchpad (`simtools/`). Copy `source/` there, or edit the paths, then run `make_students.py`, `make_questions.py`, `build_answers.py` and `validate.py` with `python3 -I`.

## Question sources

All four are official MOE student books, listed in `../arabic_books.txt`.

| class | book used (held out) | Q1 (short) | Q2 (short) | Q3 (essay) |
|---|---|---|---|---|
| 4ب (grade 4) | لغتي, grade 2 S2 (unit آداب وسلوك) | p.40, verbatim: «ماذا يجب علينا عندما نرى أذى في الطريق؟» | p.64, adapted: proposing a fix for a quarrel over a broken toy | p.45, adapted: «سلوك أعجبني», 60–120 words |
| 6أ (grade 6) | لغتي الجميلة, grade 5 S2 (unit الوطن ولاء وعطاء) | p.31, verbatim: «لماذا يحب الإنسان وطنه؟» | p.47, verbatim: services for pilgrims | pp.138–139, adapted: biography of a national figure, 60–120 words |
| 2م (grade 8) | لغتي الخالدة, grade 8 (2nd intermediate) S1 (unit تقنيات) | p.55, verbatim: awareness and social media | p.89, adapted: the danger of TV for young children (cause and effect) | p.26, adapted: «اكتب عن اكتشاف أو اختراع شاهدته فأثار دهشتك», 100–200 words |
| 1ث (grade 10) | الكفايات اللغوية 2, grade 11 S1 | p.172, adapted: should a father guarantee a job for each son? (with reasoning) | p.177, adapted: emotional persuasion to quit smoking | p.158, adapted: scientific description of a natural phenomenon, 100–200 words |

Page numbers are PDF pages, and page 1 is the advert.

**Grade mismatch.** Two classes don't have a held-out book for their own grade:
- **4ب** uses the grade 2 book. The prompts were kept but lengthened for grade 4.
- **1ث** uses the grade 11 book, one year above.

**Fallback.** No original fallback prompts were needed: all 12 questions come from the held-out books.

## Counts

**Students per class and level**

| class | strong | mid | weak | very_weak | total |
|---|---|---|---|---|---|
| 4ب | 8 | 10 | 7 | 5 | 30 |
| 6أ | 7 | 11 | 8 | 4 | 30 |
| 2م | 7 | 11 | 7 | 5 | 30 |
| 1ث | 8 | 10 | 8 | 4 | 30 |
| all | 30 | 42 | 30 | 18 | 120 |

**Answers:** 360 in total. Each class has 90 answers: 60 short and 30 essays. Across all classes there are 240 short answers and 120 essays. 76 answers carry no tagged error.

## Word-length statistics (whitespace tokens)

| class | type | n | min | median | mean | max |
|---|---|---|---|---|---|---|
| 4ب | short | 60 | 4 | 14 | 13 | 23 |
| 4ب | essay | 30 | 16 | 61 | 51 | 77 |
| 6أ | short | 60 | 6 | 14 | 14 | 24 |
| 6أ | essay | 30 | 18 | 62 | 55 | 79 |
| 2م | short | 60 | 10 | 18.5 | 18 | 34 |
| 2م | essay | 30 | 25 | 103.5 | 89 | 127 |
| 1ث | short | 60 | 8 | 19 | 20 | 38 |
| 1ث | essay | 30 | 24 | 102.5 | 86 | 130 |
| all | short | 240 | 4 | 16 | 16 | 38 |
| all | essay | 120 | 16 | 66 | 70 | 130 |

**Essay length by level.** Strong and mid essays all fall inside the target range: 60–120 words for primary and 100–200 for intermediate and secondary. Weak and very weak students write shorter essays, as intended, which pulls the class means below the target minimum.

| level | short, mean words | essay, mean words | tagged errors per short answer | tagged errors per essay |
|---|---|---|---|---|
| strong | 22 | 93 | 0.0 | 0.4 |
| mid | 17 | 86 | 2.0 | 5.8 |
| weak | 15 | 52 | 3.4 | 9.3 |
| very_weak | 9 | 24 | 8.1 | 20.9 |

## Tagged errors by type

| error type | tagged instances | students with it in profile |
|---|---|---|
| colloquial | 552 | 33 |
| hamza | 320 | 48 |
| punctuation | 199 | 33 |
| run_on | 142 | 28 |
| agreement | 137 | 40 |
| irab | 80 | 31 |
| taa_marbuta | 78 | 31 |
| alif_maqsura | 71 | 26 |

## Caveats

- **Who wrote the answers.** A single model wrote every answer. The errors look plausible for Saudi pupils, but they are more consistent than real ones. Mishkat may find them easier or harder than real errors.
- **Facts in the essays.** Some essays name public national figures, such as الملك عبدالعزيز, الملك فيصل, الأمير سلطان بن سلمان, ريانة برناوي, غازي القصيبي and حمد الجاسر. These are curriculum-style biographies of public figures, not personal data. Weak students' facts are deliberately vaguer, and the facts were not checked to an exam standard.
- **Gender.** All students write in the masculine first person.

**Simulated learners: development only, not for claims.**
