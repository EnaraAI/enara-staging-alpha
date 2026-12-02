# Mishkat 7B: ALLaM fine-tune plan (2 Dec 2026)

**Owner's decision (through the LMS session):**
- Get ALLaM-7B running, fine-tune it with LoRA, and bring results where every number is above 95%.
- Carry on without waiting for a go.
- Cap: $50 of Modal.
- Offline only: lms-test and test.enara.app are untouched.
- Saudi data is central. Use authorised by Mohamed on 2 Dec: `docs/saudi/data/USAGE_AUTHORIZATION.md` on `claude/lms-saudi-data-index`.

## 1. The metric, stated honestly (read first)

**ENARA scores each criterion 0, 1 or 2.** On a 3-level scale, "within 1 level" fails only when one grader says 0 and the other says 2. That makes the 95% within-1 target almost free. It is already met by:
- the human raters themselves;
- v3b (DeepSeek);
- today's Mishkat.

**Within-1 on the 0–2 scale:**

| Set | Humans vs each other | v3b (DeepSeek) | Mishkat r6b (Arabic) |
|---|---|---|---|
| LAILA re-check, 200 essays | 0.98–0.995 per criterion | 0.985–1.00 | 0.99–1.00 |
| ELLIPSE test, 200 essays | (only one final score per essay is published) | 1.00 on every criterion | — |

So "every number above 95%" needs a meaningful number next to it. On the same LAILA set, two human raters agree:

| Criterion | Exact (0–2) | QWK (0–2) | Within-1 on LAILA's own 0–5 scale |
|---|---:|---:|---:|
| grammar | 0.73 | 0.61 | 0.90 |
| vocabulary | 0.66 | 0.58 | 0.93 |
| organisation | 0.73 | 0.67 | 0.94 |
| mechanics | 0.74 | 0.62 | 0.93 |
| relevance → task completion | 0.86 | 0.78 | 0.99 |

**What 95% means against these numbers:**
- **Exact agreement of 95%** is far above what two trained human raters reach (66–86%).
- **No grader can be shown to beat that on these sets**, because the humans themselves disagree that often.

**What this round will report:**
1. **Within-1 on 0–2, per criterion and language:** the owner's target. Expected to pass.
2. **The real quality bar:** exact agreement and QWK against the humans, next to the human-human agreement on the same items.
   - "Better than other graders" = higher than v3b and Claude.
   - "As good as a teacher" = at or above human-human.
3. **The Saudi simulation set** (360 answers, 2 markers, never trained on): agreement with each marker and with their consensus.

## 2. Data

**English, human-scored (CC BY 4.0)**
- **ELLIPSE train:** analytic scores, mapped to grammar, vocabulary, organisation and mechanics as in Mishkat stage 1.
- **PERSUADE 2.0** (which includes the ASAP 2.0 essays): one holistic 1–6 score, used only for task completion and overall. It gives no per-criterion signal; this is a limit.

**English evaluation**
- ELLIPSE test.
- ASAP 2.0 / PERSUADE essays held out by prompt.

**Arabic, allowed for training**
- AR-ASAG (CC BY; short answers).
- The model-marked pools: consensus labels only.
- The books data (OCR'd MOE text, errors injected by code).
- The constructed and simulation-style data.

**Arabic, not allowed for training (limits)**
- LAILA (CC BY-NC-ND): evaluation only.
- AR-AES: needs the authors' permission.

**Saudi data (central)**
- **Source:** the 488-file collection: 294 MOE books for grades 1–12 across all subjects, ETEC documents with answer keys, Qudurat and Tahsili, TIMSS, PIRLS, PISA items with scoring guides, and exam papers with answers.
- **Questions:** open-ended and essay questions from the Arabic, science, social studies, Islamic studies and English books and from the exams, with model answers from the keys where they exist.
- **Answers:** Saudi student answers to those questions in the simulation style, at levels with realistic errors and colloquial slips, in Arabic and English.
- **Labels:** multi-marker consensus.
- **Held out:** whole books and units are kept out of training. The 360-answer `mishkat_sim` set is never trained on.
- **How the answers and marks are made:** per the house rule, through the Anthropic API, not by an agent standing in.
  - **Needs:** an Anthropic API key on this session (asked for through the secure form) and an API budget. The $50 cap covers Modal only.
  - **If no key:** I build everything else and train on the human and existing data only.

## 3. Model and training
- **Base:** ALLaM-7B-Instruct-preview (Apache-2.0), commit a28dd1e.
- **Method:** LoRA (r 16, all linear layers) in bf16 on one A100-80GB or H100 on Modal. Each run saves an adapter only.
- **Input:** the task as served: rubric JSON (criteria and level descriptors, which vary by item), the prompt, the answer.
- **Output:** JSON with a level and a one-line reason per criterion.
- **Where reasons come from:**
  - human data: a template from the level descriptor;
  - Saudi data: from the markers.
- **Rubric variation:** criteria order, wording (Arabic or English), the subset of criteria and the scale (0–1, 0–2) are varied, so the model reads the rubric instead of memorising it.
- **Rounds:**
  - Round 1: about 20k examples, 1 epoch.
  - Later rounds: adjust the data mix, epochs and weights by where the eval misses.
  - Cost is reported after every round.
  - Stop at the target or at $50.

## 4. Evaluation, every round
- **Sets:** the same held-out items for ALLaM-FT, ALLaM zero-shot, v3b, Claude, and Mishkat r6b where it applies.
- **Measures per criterion and language:**
  - within-1;
  - exact agreement;
  - QWK;
  - JSON validity.
- **Serving:** vLLM with the adapter, scale-to-zero. Report p50/p95 latency and $ per essay, including the cold start.

## Decisions during the run (2 Dec 2026)
- **DeepSeek instead of Anthropic** (owner).
  - The Saudi student answers and the two consensus marks come from DeepSeek V4.1 Flash, about $30 at most.
  - There's no Claude comparison column. The comparisons are v3b and human-human.
  - The repo has no `TUTOR_LLM_API_KEY`, so calls go through lms-test's `llm-compare` route. That route doesn't reserve test spend: the code says so, and the pilot showed the `test_spend:__environment__` counter unchanged at $12.0628.
  - Only one model is served there, so marker B is the same model with a different prompt and order. These labels share v3b's DeepSeek biases.
- **Saudi data used:**
  - Fetched: 423 files, about 33.7k pages.
  - Generated: 1,294 question and model-answer pairs, then 3,808 answers (552 of them from held-out books).
  - Agreement between marker A and marker B:

    | Criterion | Agreement |
    |---|---:|
    | grammar | 0.96 |
    | task completion | 0.88 |
    | mechanics | 0.87 |
    | content | 0.87 |
    | vocabulary | 0.80 |
    | organisation | 0.74 |

  - Cost: about $4.5 of DeepSeek.
- **Round 2: LAILA and AR-AES in training** (owner decision, «شغلهم عادي متقلقش»).
  - He was told LAILA is CC BY-NC-ND and AR-AES has no licence and needs the authors' permission. He accepts the risk.
  - LAILA trains minus the same 200 re-check essays, which stay held out.
  - AR-AES uses the mean of the two raters' final scores, mapped to content 0–2.
