# Mishkat 7B baseline: plan (2 Dec 2026)

This is step 1 of "big Mishkat". Approved by Mohamed through the LMS session.
- Offline only.
- No fine-tuning.
- Cap: $3 of Modal.
- lms-test and test.enara.app are untouched.

## Model
- **ALLaM-7B-Instruct-preview** (humain-ai/ALLaM-7B-Instruct-preview), commit a28dd1e on main (internal version 7b-alpha-v2.33.0.30, the card's "v2").
- **Licence** on the Hugging Face model card: `license: apache-2.0`.
  - The model is not gated.
  - Commercial use is allowed.
  - So the Qwen2.5-7B fallback is not needed.
- **Specs:** Llama architecture, 4,096-token context.

## Serving
- **Modal app:** `mishkat-7b-baseline`, a separate app.
- **Hardware:** vLLM on one L40S, scale-to-zero (stops 60 s after the last call).
- **Weights:** cached on a new Volume, `mishkat-7b-hf`.
- **Not touched:** the `mishkat` app and the `mishkat-bundles` Volume.

## Data (human-scored, held out)
The first 100 ids of the same 200-essay samples that v3b and Mishkat were measured on (`claude/tutor-lms-recal-results` summary.json):

| Language | Source | Licence | Mapping to ENARA 0–2 |
|---|---|---|---|
| English | ELLIPSE test split | CC BY 4.0 | as in Mishkat stage 1 (see below) |
| Arabic | LAILA re-check set | — | as in Mishkat stage 1 (see below) |

- **English mapping:** ≤ 2.5 → 0, ≤ 3.5 → 1, otherwise 2.
  - grammar = mean(Grammar, Syntax);
  - vocabulary = mean(Vocabulary, Phraseology);
  - organisation = Cohesion;
  - mechanics = Conventions.
- **Arabic mapping:** 0–1 → 0, 2–3 → 1, 4–5 → 2. Relevance becomes task completion.
- **Text handling:** essays are downloaded at run time and never stored. Only ids, levels and timings are published.

## Prompt
- **Zero-shot**, with ENARA's v3b language-essay rubric (templates.ts: the 5 criteria and their level descriptors, in the essay's language).
- **Input:** the essay prompt, if the dataset has one, and the essay.
- **Output:** JSON with a level and a one-line reason per criterion.
- **Decoding:** temperature 0, no guided decoding, so that JSON validity is measured as it really is.

## Measures (per language and criterion)
- QWK and exact agreement against the humans.
- JSON validity rate.
- Latency p50 / p95 (one essay at a time, warm).
- GPU-seconds per essay, and real $ per essay including the cold start, at L40S $1.95/h. Two figures:
  - one at a time;
  - a batched pass.
- **Compared with:**
  - v3b (DeepSeek), from the existing 200-essay numbers;
  - Mishkat: Arabic r6b and the old bundle, English two-stage, also on the 200.

## Output
- Results branch: `claude/tutor-mishkat-7b-results` (numbers only).
- A short report to the LMS session: a table, the cost per essay, and whether ALLaM looks like a good base for fine-tuning.
