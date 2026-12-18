# ENARA self-evolving: plan for 4 features

Plan only. Nothing built, switched on or trained until Mohamed says go.
Dec 18, 2026. Read from `EnaraAI/enara-staging-alpha`, branch `lms-test-live`.

The idea: every school that uses ENARA makes it better for every other school. Four loops do that:

1. **Mishkat learns from teachers' grade edits.**
2. **Question difficulty calibrates itself** from answers in all schools.
3. **An explanations library** keeps the explanations that worked and drops the weak ones.
4. **Common mistakes** across schools become ready remedial practice.

All four share one rule: **schools share numbers and checked content, never a student's answer, name or words.**
Each loop runs behind its own switch, off by default, shadow first (logs only, students see no change).

---

## Summary table

| # | Feature | Data we collect today | Main gap | Effort (one Claude Code track) | Running cost |
|---|---|---|---|---|---|
| 2 | Question difficulty | Every graded answer, with `item_key` in `KtLedger` | Nothing computes item difficulty (`BankItem.stats` is never written) | ~1.5 weeks | Free (CPU job) |
| 1 | Mishkat from teacher edits | Teacher's score, reason code, Mishkat's own score, answer text | No export, post-release corrections lack a reason code, needs real teachers | ~1 week capture + per-school calibration, ~1 week retrain pipeline | ~$2-6 per retrain round (GPU), calibration free |
| 4 | Common mistakes to practice | Error codes per learner (`ErrorToWorkOn`), misconceptions, wrong options | No cross-school count, no ready practice sets | ~2.5 weeks | ~$5-20 per 100 checked practice items (estimate) |
| 3 | Explanations library | Tutor messages and the next graded answers | Nothing stores an explanation as a reusable card | ~3.5 weeks | Small: a check per new card (estimate under $10/month at pilot scale) |

All costs are my estimates. Effort assumes the usual rule: done means the E2E suite passes on the PR.

---

## 1. Mishkat learns from teachers' grade edits

### What it does
Every time a teacher keeps or changes Mishkat's mark on an essay or short answer, that decision becomes a labelled example. Mishkat first adjusts to each school (cheap, no training), then gets retrained on all schools' edits on a schedule, and only ships if it beats the current model and DeepSeek on held-out edits.

### What exists today (code)
- `AssessmentAttempt.answers[]` keeps:
  - `criteria[]` with `scoredBy: 'mishkat'` and `modelPoints`: Mishkat's own per-criterion marks.
  - `mishkat.version`: which Mishkat model marked it.
  - `teacherOverride { total, reasonCode: too_strict | too_lenient | wrong_criterion | rubric_unclear, at, by }`.
  - `criterionScores`: the teacher's final levels; `answerText`: the student's answer.
  - `history[]` with `action: 'override' | 'scored' | 'corrected'`, from/to and the reason.
- `services/gradingOverride.ts` already decides when a change is an "engine override" and requires a reason code.
- `GradeLedger` records every grade change (append-only).

### Gaps
- **No export job.** Nothing turns these rows into a training set.
- **Post-release corrections** (`correctGrade`, `grading.controller.ts` ~line 360) take a free-text reason but no `reasonCode` and don't set `teacherOverride`. These are often the most careful edits.
- **"Kept as is" is not marked as a label.** A teacher accepting Mishkat's mark is a confirmation, but only appears as `action: 'scored'`.
- **Anonymisation** (`services/anonymisedResults.ts`) drops `answerText` when a student is deleted. The training set must follow the same rule.
- **No real teachers yet**, so no edits on lms-test beyond demo use.

### How it plugs in
1. **Capture (small, now):** add the reason code to `correctGrade`; write one `MishkatLabel` row per teacher decision: question id, rubric id and version, Mishkat version, Mishkat's per-criterion marks, teacher's per-criterion marks, decision (`kept | changed`), reason code, school id, curriculum, language, word count, date. The answer text is referenced by attempt id, not copied, so deleting a student removes it from training too.
2. **Per-school calibration (no GPU):** once a school has ~50 decisions on a question type, fit a small correction table per school and criterion (isotonic / histogram binning, as in the post-hoc calibration already used for short answers). Shown marks go through it. This is the "adjusted to each school" step suggested on Dec 15.
3. **Pooled retrain (GPU, monthly or at every +1,000 new edits):** LoRA on top of Mishkat7B r3 with all schools' edits plus the current public training data. Same gate as today.
4. **Routing:** low-confidence marks keep going to the teacher; those teacher decisions are the most useful labels.

### How we measure it
- **Held-out by time:** train on edits up to date T, test on edits after T, per school and pooled.
- **Metrics:** QWK and within-1 against the teacher's final mark, per criterion; **override rate** (share of Mishkat marks the teacher changes) month by month; **teacher minutes per essay**.
- **Gate to ship a retrain:** beats r3 on every criterion on held-out edits, does not drop on LAILA / QAES / the 500 short answers, and beats DeepSeek on the same held-out edits (DeepSeek run once on that set, only to get the number to beat).

### Risks
- **Bad or rushed edits:** a teacher who always adds 2 points. Fix: detect per-teacher bias (a teacher whose edits all shift one way is used for that teacher's calibration, not for pooled training); drop edits made in under a few seconds; weight `rubric_unclear` edits low (the problem is the rubric, not Mishkat).
- **Selection bias:** teachers mostly look at flagged answers, so the labels lean to hard cases. Fix: also count "kept" decisions, and send a small random sample of confident marks to the review queue.
- **One school dominating:** cap each school's share of a training round.
- **Forgetting:** retraining on school edits can hurt public benchmarks. The gate above blocks that.
- **Needs volume:** calibration needs ~50 decisions per school and question type; a retrain needs roughly 1,000-2,000 edits.

### Effort and cost
- Capture + label table + export: ~4 days. Per-school calibration: ~3 days. Retrain pipeline with the gate: ~1 week.
- Cost: calibration free; each retrain round ~$2-6 on Modal (the last LoRA round cost $1.21), plus under $1 for the DeepSeek reference run.

---

## 2. Question difficulty calibrates itself

### What it does
Each question gets a measured difficulty from how students in all schools answered it, adjusted for how strong those students were. That number feeds prediction, practice picking and the teacher's view of each test.

### What exists today (code)
- `BankItem` has a `difficulty` tag (1-5, set when written) and a `stats` field (`attempts, correct, p_value, discrimination, avg_time_ms, flagged`). **Nothing writes `stats` today**: it stays at zero.
- `KtLedger` stores every graded answer with `item_key`, skill, score and P(learned) before and after.
- `LearningEvent.refs` carries `assessmentId` + `questionId`; `OutcomeLink` maps objectives to curriculum outcomes.
- `PREDICTION_PLAN.md` already uses an item difficulty `b_i` in its formula; today's Eedi check: the fitted KT went from AUC 0.689 to 0.784 when question difficulty and the student's running accuracy were added together (quiz error 26.0 to 21.2 points).

### How it plugs in
1. **Nightly CPU job `itemCalibration`:** for each item, fit difficulty jointly with student ability (a Rasch-style model: P(right) = sigmoid(ability - difficulty)), so an item isn't called "easy" just because a strong school answered it.
2. **Shrinkage:** an item with few answers starts at the difficulty its 1-5 tag implies and moves toward its measured value as answers come in (full weight at ~30 answers).
3. **Pooling across schools:** shared bank items (`school_id: null`) and imported items are pooled across schools. A school's own teacher-written items are calibrated inside that school only; across schools we pool at the skill and outcome level through the outcome map, so it works for every curriculum, not only NAFS.
4. **Write-back:** fill `BankItem.stats` and a per-item `difficulty_b` used by KT prediction (`q_i` in PREDICTION_PLAN) and by practice picking (choose items near the learner's level).
5. **Item flags for teachers:** too easy (almost all right), too hard, or negative discrimination (strong students get it wrong more than weak ones: usually a wrong key or unclear question).

### How we measure it
- Same as the Eedi check: next-answer AUC, log-loss and next-quiz error on held-out later answers, with and without measured difficulty. Before any real school: run it on Eedi and ASSISTments (already downloaded) to set the shrinkage values.
- Live: the share of flagged items a teacher confirms as broken.

### Risks
- **Schools differ in level:** solved by fitting ability and difficulty together, not raw percent right.
- **Too few answers per item:** shrinkage to the tag; items under 30 answers show "not measured yet".
- **Cheating or leaked items:** a sudden jump in correct rate on one item is flagged (exam integrity data already exists).
- **Many curricula:** items are calibrated within the curriculum they were written for; cross-curriculum pooling only through the outcome map.

### Effort and cost
- ~1.5 weeks (job, write-back, flags in the item bank view, offline check). Free: CPU only.

---

## 3. An explanations library that learns

### What it does
When the tutor explains a point and the student then answers right on their own, that explanation is saved as a card for that point. Next time a student in any school is stuck on the same point and the same mistake, the tutor gets the best cards as a starting point. Cards that stop working are dropped.

### What exists today (code)
- `TutorMessage` stores every reply with `meta.teaching` (`decisionId`, `objectiveId`, method, lesson shape).
- `TeachingEpisode` measures before/after evidence per teaching plan; `learnerMemory.whatWorksFor` tracks which **method** worked for each learner; the method bandit (shadow) learns which method works for similar learners.
- `ReviewItem.explanation` and bank items carry static explanations.
- **Missing:** nothing stores an explanation as reusable content, and nothing compares one explanation with another.

### How it plugs in
1. **Candidate capture:** after a tutor explanation on objective O for error code E, if the next 1-2 graded checks are right with no hint and no answer released, mark the explanation as a candidate. Score it the same way the bandit does: right minus the predicted chance of right (`p_hat` from KT, using feature 2's difficulty), so easy questions don't make an explanation look good.
2. **Clean card:** a model rewrites the candidate into a general card with no student words, names or session details: key, steps, one example. Stored as `ExplanationCard { objective, outcome codes, error code / misconception category, method, language, age band, level, text, version, status }`.
3. **Check before reuse:** an automatic correctness check (judge prompt against the objective and answer key), then a teacher approves it once in a "suggested explanations" list. Until approved, a card is used only in shadow.
4. **Reuse:** when the tutor reaches the same objective + mistake, it gets up to 2 approved cards in its prompt as "explanations that worked", and still adapts them to the student. Which card is offered is picked by Thompson sampling, with "write a fresh one" as one of the options, using the same machinery as `methodBandit`.
5. **Drop weak cards:** a card whose results fall below the "fresh" option for 30+ uses is retired; teachers can retire any card.

### How we measure it
- Shadow first: log which card would have been offered.
- Then a randomized split per decision (card vs fresh), reward = right minus predicted. The library is on only if cards beat fresh explanations; also track model tokens saved.
- Offline check before any school: ASSISTments E-TRIALS compares help types on real students (already used for the bandit); it can show whether reusing a proven explanation beats a new one.

### Risks
- **Privacy:** tutor messages are free text. Cards are rewritten and checked so no student words or names leave the school; raw messages are never shared.
- **A wrong card spreads to every school:** judge check + teacher approval + retirement rule; cards tied to a curriculum and language.
- **Too little volume per point:** cards for one point need many sessions; start with the points with most traffic.
- **Students differ:** cards are split by language, age band and level; the tutor still adapts them.

### Effort and cost
- ~3.5 weeks (capture, rewrite + check, teacher list, prompt hook, bandit arm, report). This is the largest of the four.
- Cost: one cheap rewrite and one check per new card (estimate under $10/month at pilot scale); reuse can lower model cost.

---

## 4. Common student mistakes become ready remedial practice

### What it does
Every night ENARA counts which mistakes repeat across all schools for each objective, and for the top ones prepares a short practice set (new questions aimed at that exact mistake) plus a plain-words description for teachers. The tutor and the remedial plans use these sets.

### What exists today (code)
- `ErrorToWorkOn`: per learner, objective + `errorCode` from graded work; the tutor works on them with **new** items (never the test's own).
- Grader error codes per domain (`ERROR_CODES` in `graders/domains/index.ts`); `BankItem.error_codes` tags items.
- `StudentMisconception` rules (`misc-rules-v1`): teacher-tagged wrong options and prerequisite gaps; categories in `misconceptionTaxonomy.ts`.
- `LearningEvent.outcome.answer` keeps the option or short answer given (up to 200 characters).
- Saudi remedial / reinforcement plans (`saudi/analysis/plans.ts`) are written per group on the teacher's ask; approving one adds the missed objectives to each learner's errors to work on.
- **Missing:** no count across schools, no automatic practice sets.

### How it plugs in
1. **Nightly count `mistakePatterns`:** per objective (and outcome through the outcome map): error codes, misconception categories and wrong options chosen, counted across schools. Short wrong answers are grouped by meaning (Mishkat's embedding client already exists in `examIntegrity/mishkat/embedClient.ts`). Only counts leave a school.
2. **Patterns worth acting on:** seen in at least 3 schools and 30 learners, and still open (learners don't fix it quickly). The pattern gets a plain description and the error code it maps to.
3. **Ready practice set:** for each top pattern, the existing generation pipeline (`assessment/generate/pipeline.ts`: generator, judge, teacher review) writes 5-8 new items tagged with that error code, at graded difficulty using feature 2. Approved items go into the bank.
4. **Use:** the tutor's errors-to-work-on review picks from these sets; teacher-asked remedial plans get them as ready activities; the teacher view shows "your class vs all schools" for each pattern.
5. **New misconception rules:** a wrong option chosen often in many schools is suggested to teachers as a tagged distractor, which feeds `misc-rules` rule A.

### How we measure it
- Learners who practise with a pattern's set vs. learners given general practice (randomized per decision): how fast the error leaves their list (two independent rights in a row) and their next graded score on that objective.
- Teacher approval rate of generated items, and how often teachers use the sets in plans.
- Before any school: the public Eedi misconceptions data (math wrong options labelled with misconceptions) can test the counting and grouping.

### Risks
- **Revealing one school:** a pattern is shared only above the 3-school / 30-learner bar, as counts and codes, never answer text.
- **Wrong generated items:** judge + teacher approval before any student sees them.
- **Many curricula and languages:** patterns are kept per curriculum and language; cross-curriculum only through the outcome map.
- **Grader error codes can be wrong:** feature 1 improves Mishkat's codes over time; patterns from teacher-confirmed codes weigh more.

### Effort and cost
- ~2.5 weeks (count job, grouping, practice generation hook, tutor and plan hooks, teacher view).
- Cost: item generation and checking, estimate ~$5-20 per 100 approved items; counting is free.

---

## Recommended order

1. **Week 1, collect now (all four):** small changes so data starts piling up the day the first school arrives: `MishkatLabel` capture and the reason code on corrections (1), a nightly item-stats job writing `BankItem.stats` (2), card candidates logged in shadow (3), nightly mistake counts (4). No student-facing change.
2. **Question difficulty (2):** free, already shown to help on Eedi, and features 3 and 4 need its predicted chance of right to judge fairly.
3. **Mishkat per-school calibration (1):** cheap, no GPU, turns on with the first ~50 teacher decisions. Retraining waits for ~1,000-2,000 edits.
4. **Common mistakes to practice (4):** builds on difficulty and the existing generation pipeline; gives teachers something they see.
5. **Explanations library (3):** last, because it is the most work and the most risky (a wrong card reaches every school), and it needs the most traffic.

Every step goes live on lms-test only, behind its own switch, after Mohamed's go. Anything that changes what real students see waits for a separate go.

## What can be tested before a real school
- Difficulty: Eedi and ASSISTments (on disk).
- Mistakes: Eedi misconceptions data.
- Explanations: ASSISTments E-TRIALS help-type experiments (on disk).
- Mishkat: nothing public has teacher edits; we can only test the pipeline with simulated edits built from LAILA's two raters (one rater as "Mishkat", the other as "teacher").

---

## Step 1, data capture (owner go "ابدأ الأربعة", 18 Dec 2026)

Switch `selfEvolve` in ENARA_ENGINE_V2 (the bundle of `mishkatLabels`, `itemCalibration`, `mistakePatterns`, `explainCards`;
each can also be named alone). Code only, no AI call, $0. Students and teachers see no change.

| Loop | What is stored | Where | When |
|---|---|---|---|
| 1 Mishkat labels | One row per teacher decision on a model-graded open answer: kept or changed, the model's and the teacher's levels per criterion, reason code, stage (review / correction), word count, seconds after submission. No answer text (read from the attempt at export time). | `mishkat_labels` (`services/selfEvolve/mishkatLabels.ts`) | At grading time (`scoreAnswer`, `correctGrade`; corrections now take an optional `reasonCode`) |
| 2 Question difficulty | Per question: n, right, p-value, Rasch difficulty `b` and its SE, point-biserial discrimination, flags (too easy, too hard, negative discrimination; only from 30 answers). Per school (`aq:<assessment>:<question>`) and pooled across schools (`bank:<item>:v<n>` or `cx:<content hash>`, 2+ schools). Questions copied from the bank also fill `BankItem.stats`. | `item_calibrations` (`services/selfEvolve/itemCalibration.ts`) | Nightly (`/api/cron/daily`) |
| 4 Repeated mistakes | Error codes per objective (errors to work on) and wrong options per closed question (by place, never text). Pooled rows only from 3 schools and 30 learners. | `mistake_patterns` (`services/selfEvolve/mistakePatterns.ts`) | Nightly |
| 3 Explanation outcomes | A tutor reply that answered a wrong check answer, and whether the learner's next check answer on the same objective was right on their own; the expected chance (mastery at the decision). Ids and codes only. | `explain_events` (`services/selfEvolve/explainEvents.ts`) | Nightly (last 3 days) |

Learner rows (`mishkat_labels`, `explain_events`) are erased with the student (`studentErasure.ts`); the other two hold no learner ids.

Maintenance routes (`maintenance/tutorOps.ts`, also on the KSA lms-test server): `POST /self-evolve/run` `{ jobs?, institutionId?, includeDemo?, dryRun? }`
and `GET /self-evolve/report?institutionId=` (counts and rates only).

Difficulty model: Rasch, P(right) = sigmoid(theta - b), joint MAP fit with theta ~ N(school mean, 1) and b ~ N(0.8 * (tag - 3), 1).
The school mean is fitted too, so a strong school's questions do not look harder or easier because of its learners.
`itemDifficulty()` gives the pooled value when a question is shared, else the school's; nothing reads it yet (live KT settings are
unchanged until the prediction error work says otherwise).

E2E: scenario 88 (`e2e/tests/88-self-evolve-capture.spec.ts`).

## Step 2, question difficulty for teachers

- An assessment's results (`GET /api/assessments/:id/attempts`) give each question `difficulty`: measured or not, answers counted,
  % right, level (easy below b = -0.7, hard above 0.7), easier / harder than the author's tag, flags, and whether other schools'
  answers to the same question are counted. The results window shows it as "Question difficulty" (`components/selfEvolve/QuestionDifficulty.tsx`).
- The item bank (`GET /api/item-bank`) adds `measured` to items that appeared in tests; the bank page shows it under the answer key.
- Flags read in plain words: "Almost everyone gets it right", "Almost no one gets it right", "Stronger students get it wrong more
  often than others: check the answer key and the wording". Only from 30 answers.
- Live KT and prediction do not read it yet (`itemDifficulty()` is ready for them).
- E2E: scenario 89.

## Step 3, Mishkat per-school calibration (switch mishkatCalib, in the selfEvolve bundle)

- Nightly job `mishkatCalibration` (`services/selfEvolve/mishkatCalibration.ts`): per school, language, question type and criterion,
  a monotone table from Mishkat's level to the level the school's teachers give (isotonic regression on the labels; changes with
  reason `rubric_unclear` left out). Stored in `mishkat_calibrations` (no learner ids).
- A table is active only from 50 labels and only when, fitted on the older 70%, it has a mean absolute error at least 0.05 points
  lower than Mishkat's raw levels on the school's newest 30%. Refitted and checked every night.
- At grading time (`open.ts`, after the Mishkat7B merge) only Mishkat's own levels move, snapped to a rubric level; the raw level is
  kept on the criterion (`rawPoints`), and labels learn from the raw level.
- No school has 50 labels yet, so no table is active and no mark changes today. E2E: scenario 88 (job runs, table stays off).
- Retraining Mishkat on the labels (GPU, about $2-6 a round) is a separate step and waits for Mohamed's yes with the amount.

## Step 4, repeated mistakes put to work (switch mistakePatterns)

- Results: each question's most chosen wrong option in this school (`commonWrong`), shown under "Question difficulty".
- Remedial and reinforcement plans (Saudi pack): the draft prompt lists each missed skill's common mistakes (the school's errors to
  work on) and says when the same mistake is common in other schools too; the template draft opens with an activity on the most
  common one (`services/selfEvolve/mistakeView.ts`).
- Practice sets (`services/selfEvolve/practiceSets.ts`, `POST /self-evolve/practice-sets`): for the top repeated mistakes with no
  set yet, the question generator and judge write about 5 items aimed at the mistake, tagged with it (`error_codes`), waiting for a
  teacher in the Question bank. Paid: a dry run (list and estimate, about $0.10 an item) unless `capUsd` is given; never nightly.
  Not run yet: waits for Mohamed's yes with the amount.
- Still to do: the tutor's errors-to-work-on review does not pick these items yet.

## Step 5, explanations library (switches explainCards, explainReuse, in the selfEvolve bundle)

- Candidates (`services/selfEvolve/explainCards.ts`): per objective (shared key) and mistake, tutor replies to a wrong answer whose
  learners then got the next one right on their own more often than expected: 8+ events and a lift (mean of y minus expected) of 0.1+.
- Cards (paid): a model rewrites the best 3 replies into one general card (no learner words, names or details; new examples), a second
  call checks it (AI review: every statement correct, on the mistake, teaches rather than gives the answer, no personal detail); only
  cards that pass are kept (`explanation_cards`, card-v2). `POST /self-evolve/explain-cards` is a dry run unless `capUsd`
  (at most $5; about $0.02 a card, an estimate). Not run yet: waits for Mohamed's yes with the amount.
- Publishing (Mohamed's word, 18 Dec 2026, replacing teacher approval): a card that passed the AI review is **published**, offered in
  every school that teaches the objective, once its source replies worked for 20+ events from 15+ learners with a lift of 0.15+.
  Below that it stays **suggested** (used only where a teacher turns it on); the nightly job publishes it when the evidence grows.
- Teachers: the Question bank page lists the cards for their school's objectives ("Explanations that worked"). A teacher can **Stop**
  any card for their school at any time, and **Start** it again (`/api/self-evolve/cards/:id/stop|start`; approve/remove still work).
- Tutor (explainReuse): in a session on that objective, Thompson sampling picks a card offered there or "fresh" (today's tutor), logged in
  `explain_offers`; a card goes into the tutor's learning-focus lines as a starting point to adapt. The nightly job credits the arm from
  the session's next explanation outcome (`explain_arm_stats`) and retires a card that does worse than fresh by 0.05 after 30 uses.
- Inert today: no card exists until the paid step runs (about $0.02 a card; Mohamed hears the expected cost before any bulk run).
  E2E: scenario 90.
