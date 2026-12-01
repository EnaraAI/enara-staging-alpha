# Mishkat retrain: weak mechanics and grammar (owner go, 1 Dec 2026)

**Why:** the lms-test check of 1 Dec 2026 (run 46699712588) showed Mishkat never lowering a score.
- **Arabic labels:** short-answer mechanics is 1 in 260 of 260 answers, essay mechanics is never 0, and essay grammar is 2 in 162 of 222 answers.
- **Result:** Mishkat never saw weak mechanics.

**Scope:**
- Arabic bundle only. The English bundle is unchanged.
- lms-test only. test.enara.app is never touched: the Vercel script only targets the lms-test project and refuses a project that has test.enara.app.
- Branches: `claude/tutor-mishkat-rt*`.

## 1. Data with known labels (`data/mishkat-constructed/`, marked `source: "constructed"`)
### Clean base
- **Size:** about 600 clean فصحى answers:
  - about 300 essays of 80–200 words;
  - about 300 short answers of 8–40 words.
- **Questions:** Saudi-curriculum questions (لغتي, العلوم, الدراسات الاجتماعية, grades 4–9) and ENARA questions (the stems in `data/mishkat-dev`).
- **Writer:** DeepSeek on lms-test (`/api/maintenance/llm-compare`, the same path as the earlier Mishkat data).
- **Clean filter:**
  - no colloquial words from the list;
  - hunspell-ar finds no error;
  - a DeepSeek proofreading pass returns the text unchanged.

### Injected errors (code, not a model)
Each clean answer gets 4 variants with a known number and type of errors, drawn from 7 injectors:

| Kind | Criterion | Injection |
|---|---|---|
| Hamza | mechanics | أ/إ/آ→ا, ؤ→و, ئ→ي, ء dropped |
| Taa marbuta | mechanics | final ة→ه |
| Alif maqsura | mechanics | final ى→ي or final ي→ى (on a closed word list) |
| Punctuation | mechanics | a missing full stop (a dropped comma is often not an error in Arabic) |
| I'rab / case endings | grammar | tanween fath dropped (كتابًا→كتاب); sound masculine plural case swapped (المعلمون↔المعلمين); mood lost after أن/لن/لم (يذهبوا→يذهبون) |
| Gender agreement | grammar | a feminine ـية or common adjective after a feminine noun loses ة (الدورة الدموية→الدورة الدموي); هذا/هذه and الذي/التي that no longer agree |
| Colloquial | grammar | فصحى word → colloquial word (لماذا→ليش, هذا→ده, لا يوجد→مافي, أريد→أبغى, …) |

### Labels: a written mapping from the injected errors to the v3b scale (`labels.py`)
- **Essays (0–2), using the rubric's own wording ("most / several / only a few sentences"):**
  - **Mechanics:** share of sentences with a spelling or punctuation error:
    - ≤ 25% → 2;
    - ≤ 60% → 1;
    - otherwise 0, and also 0 when there are ≥ 2 errors per sentence on average.
  - **Grammar:** share of sentences with a grammar error:
    - ≤ 25% → 2;
    - otherwise 1;
    - 0 when the answer is mostly colloquial (owner rule, engine-v3c).
- **Short answers (0–1).** The rubric says "1 unless the errors make it hard to read / understand".
  - **Mechanics:** 0 when spelling and punctuation errors reach 1 per 6 words.
  - **Grammar:** 0 when grammar errors reach 1 per 6 words, or the answer is mostly colloquial.
  - One or two colloquial words alone do not lower a short answer's grammar (owner rule, 23 Nov).
- **Finer internal target for short answers**, with r = error density divided by the threshold:
  - below the threshold: t = 1 − 0.45·r, from 1 down to 0.55;
  - at or above it: t = 0.45·(2 − r), from 0.45 down to 0.
  - There is a gap at the rounding boundary.
  - The served output still rounds to 0/1, so the service and `merge.ts` are unchanged.

### Checks and licensing
- **Hand check:** 50 random samples, checking that every injected error is a real error and the clean text is clean. The result is recorded in `handcheck.md`.
- **Licensing:** no CC BY-SA text and no LAILA text is stored.

## 2. Training (Modal A10G; the same `train_mishkat.py`)
- **Stage 1:** unchanged (AR-AES + AR-ASAG, downloaded at run time).
- **Stage 2:** the constructed rows are added to the existing pool. Cross-validation folds are grouped by clean base and question.
- **Short-answer target:** the finer internal target above, for grammar and mechanics.
- **Encoder:** the encoder stays frozen first. Full fine-tuning only if the bar fails and the budget allows.
- **Budget:**
  - $10 in total for the round, meaning Modal GPU plus the DeepSeek calls (estimated from tokens).
  - A run cap of 50 minutes on the A10G (about $0.92).
  - The real cost is reported.

## 3. Bar to ship (fixed held-out set, never trained on)
**The held-out set:** today's 8 Arabic check answers plus 102 injected answers from 30 clean answers held out of training (with their 30 clean sources). The 2 English check answers stay with the English bundle, which is not retrained.

**The bar:**
1. No answer with errors gets a score above its true label.
2. Grammar and mechanics are lowered on at least 90% of the answers with errors:
   - the raw score of each error variant is below its clean source's;
   - the rounded score drops wherever the true label drops.
3. It beats v3b alone on grammar and mechanics (exact agreement with the true label). v3b uses the same DeepSeek marker prompt as the `marks.deepseek` column; for today's 10, v3b is the live result.
4. No drop on the LAILA human re-check (QWK per criterion), compared with the current bundle. ELLIPSE is unchanged because the English bundle is not retrained.

**Before and after:** the current bundle is scored on the same held-out set in the same Modal run.

If the bar fails: no ship, and a report instead.

## 4. Ship (only if the bar passes)
- **Rollback copy:** the current bundle is copied to `mishkat-bundles:/archive/<version>` first.
- **New bundle:** the new one goes to `/ar` with its own version string.
- **Service restart:** `mishkat-deploy` is re-run so that new containers load it. The endpoint is the same one, used only by lms-test.
- **Next:** the LMS session reruns the saudi-mishkat-check. `merge.ts` is not changed (the LMS session is adding its guard there).

## 5. Report (short, plain English)
- data counts;
- Modal cost;
- each line of the bar;
- per-answer scores on today's 10, before and after.
