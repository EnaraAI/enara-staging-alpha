# Plan: linking learning objectives to their curriculum's outcomes (outcome map)

Approved by Mohamed, Dec 18, 2026. Switch: `outcomeMap` (named-only, not part of `all`).
Code: `backend/src/services/outcomeMap/`, models in `backend/src/models/OutcomeLink.ts`,
tests in `backend/test/outcomeMap.test.ts` and `backend/test/outcomeFrameworks.test.ts`.

## Outcome lists per curriculum (step 2 of OUTCOME_MAP_MULTI_PLAN, Mohamed's go Dec 18, 2026; no AI, $0)

ENARA teaches many curricula, so each objective is linked to the outcome list ("framework") of its own curriculum. No objective
is ever "outside": it either gets a list or waits for one, with the reason.

- **Lists** (`frameworks.ts`): key, name, source (`official`, `official-draft`, `extracted`), status, language, and a loader that
  returns outcomes `{code, text, passage, subject, level}`.
  - `nafs2026`: the NAFS catalogue (149 outcomes; subjects reading, math, science; levels "3", "6", "9"). Key unchanged.
  - `cefr`: the ENARA CEFR outcome bank, `data/outcomes/outcomes.json` (95 outcomes, English, A1 49 and A2 46; the bank is marked
    DRAFT, so the list is `official-draft`). Embedded as `<skill>: <statement>`.
  - `eg-national`: registered with no outcomes (its seed files are empty and unverified).
  - Later lists (eg-national once filled, ap-biology, igcse-physics, Saudi subjects outside NAFS, lists extracted from a
    curriculum) plug in with `registerFramework()`; the picker uses a list as soon as it has outcomes for the subject and level.
- **Picker** (`pick.ts`), in order:
  1. English (subject english, "English Language Arts", a course named English; any country) with a CEFR level (A1..C2, Pre-A1)
     on the objective, its curriculum key or its curriculum (level, course name, name): `cefr` at that level. B1 and up wait with
     `no_list_yet:cefr:english:<level>` until the bank grows.
  2. AP, IGCSE / Cambridge, IB, A level (from the curriculum key, course or curriculum name): wait with `no_list_yet:<programme>-<subject>`
     (e.g. `no_list_yet:ap-biology`, `no_list_yet:igcse-physics`).
  3. A registered list named by the objective's own curriculumKey.
  4. Saudi (as before: school country SA, an SA-MOE code, or a curriculumKey starting `sa`): NAFS subjects at NAFS grades go to
     `nafs2026` exactly as before (`gradeBands` unchanged). NAFS subjects at other grades 1-9 wait with
     `no_list_yet:nafs2026:<subject>:g<grade>` (gradeBands links them); other subjects, KG and grades 10-12 wait with
     `no_list_yet:sa-moe:<subject>`.
  5. Anything else: the curriculumKey, else the school country (`eg` -> `eg-national`), else `unknown`; waits with
     `no_list_yet:<curriculum>:<subject>` until that list exists (e.g. `no_list_yet:eg-national:math`).
  English course names ("Math", "Science") are now read as subjects too, so a Saudi course named in English can reach NAFS.
- **Linking** is the same per list: embeddings first, the AI step only on request, the same thresholds and the same **$1 total cap
  over all lists**. Links and decisions carry the list key; NAFS rows keep `nafsGrade`/`nafsSubject` and every row also stores
  `subject` and `level`. NAFS curriculum keys are byte-for-byte the old ones, so existing links and decisions stay valid. Other
  lists use `ck:...` for seeded curricula and `tx:<list>:<level>:<subject>:<hash>` (text in the list's language) otherwise. The AI
  prompt names the list; the NAFS prompt is word for word the old one.
- **Runs are embeddings-only by default** (`useAi` false unless set). Thresholds were tuned for Arabic NAFS text; check the
  per-list distribution (`distributionByFramework`) before a real CEFR run.
- **Reports**: the run returns `waiting` (reason -> count) and `byFramework`; the report returns one block per list (links,
  decisions, coverage per outcome) plus the total AI spend; `objectives` shows `<list>:<subject>:<level>` or `waiting:<reason>` per
  group and `approvedByList`.
- Not in this step: extracting outcome lists from curriculum files with AI (step 3, needs Mohamed's separate go).

## What and why

ENARA tracks learning objectives (skills). Saudi schools are judged on the official NAFS
outcomes (ETEC 2026: reading, math, science, grades 3, 6 and 9, 149 outcomes). Linking each
objective to its NAFS outcomes lets later work (prediction, reports) say "this learner is ready
for outcome 6-4-1-2-1". It is done once per curriculum, not per teacher, mostly by code.
There is no human review queue and teachers see nothing new.

## How

1. **Scope (NAFS).** Approved objectives that the picker sends to `nafs2026`: Saudi schools (school country SA, an SA-MOE
   code, or a curriculumKey starting `sa`). Grade comes from the SA-MOE code, else the objective's level,
   else its curriculum's level (Arabic grade names are read, e.g. «الصف الثالث المتوسط» = 9).
   Subject comes from subjectKey, else the SA-MOE code, else the course name.
   - Math and science map to NAFS math and science.
   - **Arabic language (لغتي) maps to NAFS reading**, since NAFS reading is the Arabic reading
     test. Grammar, spelling and writing objectives usually find no close reading outcome and stay
     unlinked.
   - English, social studies, Islamic studies and the rest wait for a Saudi list (`no_list_yet:sa-moe:<subject>`), or go to
     `cefr` when an English objective has a CEFR level.
   - Only grades 3, 6 and 9 are linked by default; NAFS subjects at other grades 1-9 wait (`no_list_yet:nafs2026:<subject>:g<grade>`).
     Option `gradeBands: true` maps grades 1-3, 4-6 and 7-9 to NAFS 3, 6 and 9 (NAFS tests the
     content of the whole band). Note: the Saudi demo school is grade 7, so without this option it
     gets no links.
   - Every waiting objective is counted with its reason.
2. **Curriculum key.** Links are stored per key, not per objective. Seeded curricula use
   `ck:<curriculumKey>:<level>:<subject>:<code>`. A school's own objectives use
   `tx:g<NAFS grade>:<subject>:<hash of the normalised Arabic text>`, so two schools with the same
   objective share one link.
3. **Embeddings (free).** multilingual-e5-small on our own Modal CPU service (the anti-cheat
   embedder). The service adds the e5 `query: ` prefix to every text itself, so objectives and
   outcomes are embedded the same way. An outcome is embedded as its text plus its indicators.
   Each objective is compared (cosine) with the outcomes of its own NAFS subject and grade.
4. **Clear matches are applied at once** (method `embedding`).
5. **Unclear ones may go to AI**, the tutor model (DeepSeek adapter) through the metering gateway,
   one attempt, no fallback to any other provider. It sees the objective and the top 5 candidates
   and answers `{"codes":[...],"confidence":0-1}`. Codes not in the candidates, more than 2 codes,
   confidence below 0.6, or an unreadable reply leave the objective unlinked with the reason.
6. Each key gets a decision record. A key already decided is not evaluated again unless
   `force: true`, so AI is never paid twice for one objective. An AI call that fails is recorded
   as `ai_error` (its estimated cost counts); `force: true` retries it. Three failures in a row
   stop the run.

## Thresholds (initial, tunable by env)

| Env | Default | Meaning |
|---|---|---|
| `OUTCOME_MAP_HI` | 0.88 | top-1 cosine needed to apply without AI |
| `OUTCOME_MAP_MARGIN` | 0.03 | top-1 minus top-2 needed for one clear outcome |
| `OUTCOME_MAP_TWO_GAP` | 0.01 | both top-2 at or above HI and this close: two outcomes, weight 0.5 each |
| `OUTCOME_MAP_LO` | 0.78 | below this: no close outcome, nothing applied, nothing sent to AI |

e5-small squeezes cosines into a narrow band, so these start conservative. Every run (dry runs
too) returns the score distribution (top-1 and margin percentiles, a top-1 histogram) to tune them.

## Budget guard

- `OUTCOME_MAP_AI_BUDGET_USD` (default **$1**) caps the TOTAL AI spend of the outcome map across
  all runs (the sum stored on the decision records). A run can pass a lower `capUsd`, never higher.
- Before each call: estimate = (input chars / 3) tokens at the input price + 150 output tokens at
  the output price (`deepseekPrices()`). If spent + estimate would pass the cap, the run stops.
- After each call: the actual cost from the reply's token usage (the estimate if none is reported).
- A dry run (the default) never calls AI: it reports how many objectives would go to AI and the
  estimated cost within the cap.

## Routes (maintenance token; do nothing while the switch is off)

- `POST /api/maintenance/outcome-map/run` body
  `{curriculumKey?, institutionId?, framework?, dryRun = true, useAi = false, limit?, force = false, gradeBands = false, capUsd?}`
  returns counts (objectives seen, applied by embedding, unclear, no close outcome, sent to AI,
  applied by AI, AI no-link reasons, not sent because of the cap, skipped, waiting by reason, per list), the score
  distribution (overall and per list), and estimated and actual AI cost. `framework` runs one list only.
- `GET /api/maintenance/outcome-map/report[?framework=cefr]`: per list: links by method, status, subject and level, coverage
  per outcome, decisions, AI spent; plus the total AI spent and Q-matrix flag counts. No learner ids.
- `GET /api/maintenance/outcome-map/objectives`: objectives grouped by school and curriculum with the picked list or the
  waiting reason.
- `POST /api/maintenance/outcome-map/qmatrix` body `{institutionId?, minAnswers = 30, dryRun = true}`.

## Q-matrix refinement (flags only)

For each question -> objective link (`Assessment.questions[].objectiveIds`):

- Answers: the latest submitted `AssessmentAttempt` per learner (points / max points when graded with
  points, else `isCorrect`). Mastery: the learner's `kt_mastery_state` for that objective.
- Judged only with at least 30 answers. High mastery = p >= 0.7, low = p <= 0.4; each group needs 8.
- `masters_fail`: high-mastery learners get it right less than 35% of the time.
- `no_mastery_gap`: high-mastery accuracy minus low-mastery accuracy is under 10 points.
- A flag stores the reason and counts and rates only. Nothing is removed. A link that later passes
  has its open flag marked cleared.
- Caveat: mastery already includes this item's answers, which pushes the groups apart, so a flag is
  a strong sign and the rule errs toward not flagging.

## Out of scope

- NAFS practice tests (their questions have empty objectiveIds; they are tagged to outcomes directly).
- Any teacher screen or review queue.
- Training a model.
- Using the links in teaching or prediction (later, with Mohamed's go).

## First steps after merge

1. Dry run, no AI: `{"dryRun": true}` (add `"gradeBands": true` to include the grade 7 demo school).
2. Look at the distribution, adjust the thresholds by env if needed.
3. Real run, embeddings only: `{"dryRun": false}`.
4. AI for the unclear ones, inside the $1 cap: `{"dryRun": false, "useAi": true}`.
