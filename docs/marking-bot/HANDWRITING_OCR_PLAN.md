# Plan: train a reader for Arabic handwriting (waits on Mohamed's go; no spending before it)

## Why
Rounds 1-2 (19 Dec 2026, KHATT paragraphs): Claude (claude-opus-5-5) misreads about 9-10% of letters and 24-27% of words; better
prompts and a second checking pass barely help (CER 9.0-9.5%). On Claude's reading, Mishkat's total drops 1.8 of 10 on average
(1.5 of 8 without spelling). Goal: a reader good enough that Mishkat's marks on the photo text are close to its marks on the true text.

## What
1. **Model:** a LoRA fine-tune of an open vision-language model (Qwen2.5-VL-7B-Instruct; Qwen3-VL-8B if it loads in the same stack),
   on Modal (L40S), the same way the Mishkat training runs: one ephemeral job, weights to a Modal volume, the bill read before/after.
2. **Data:** KHATT paragraphs (3,996 pages, public, pinned by sha256), split **by writer** (the id before `_Para`) so test writers are
   never seen in training: about 80% train, 10% validation, 10% test. The 140 pages of rounds 1-2 go to test. KHATT lines (6,673,
   public) can be added to training if paragraphs alone are not enough.
3. **Measure on the test writers:** CER/WER (same normalisation as rounds 1-2), then Mishkat r3 on the true text vs the new reader's
   text vs Claude's text, per criterion and total.
4. **Gate (decided now):** keep the reader only if its CER on test writers is below Claude's (about 9%) **and** Mishkat's average total
   drop on its text is under 1 of 10. Otherwise stop and report.

## Cost (estimate)
- Training: about 3,200 pages x 2 epochs on one L40S, roughly 1-2 hours: **$3-5**.
- Evaluation: the reader on about 400 test pages + Mishkat on 3 texts per page: **about $1**.
- Claude on the test pages for comparison (only pages it has not read yet, about 260): **about $3**.
- **Total about $7-9; hard stop at $12.** Later, reading a page on our own GPU costs a fraction of Claude's ~$0.011 a page at scale.

## Honest risks
- A published fine-tune of a 4B open model on Arabic manuscripts reached about 8.6% CER on its own test set, close to Claude's 9%,
  so the gain may be small.
- KHATT is adults' handwriting. Students' handwriting is harder, and no public set of Arabic student essays in handwriting exists
  that we know of; the real test is photos of real student papers later.

## Order
Owner go -> one dry run (data split counts, free) -> training job -> evaluation -> short report with the gate's answer and the bill.
