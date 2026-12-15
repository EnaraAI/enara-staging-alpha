# Plan: rubric-conditioned marking of r3 (inference only)

Written 15 Dec 2026, 10:34 PM Cairo, before any scoring (dry run 49640992019: split reproduced on the runner, 4,590 requests). Owner-approved goal; owner correction at 10:26 PM: Mishkat follows a small, known set of **education-system rubrics**, so results are reported per system.

## Rules
- Branch `claude/lms-mishkat-rubric-cond` (LMS track). No PR, nothing ships. Nothing live: the `mishkat-allam` app is never called or redeployed, no /health.
- No training. One ephemeral GPU job (`mishkat-rubric-cond`), r3 read-only. Spend guard: stop if the workspace bill would pass $12.50.
- No new DeepSeek calls, no Anthropic. DeepSeek numbers are reused only (v3b on the QAES 50 and on LAILA-200).
- Never loaded: the 145 QAES test essays, the Egyptian test questions 3/6/16/17/22. LAILA-200 is a final report row only.

## Systems, rubrics and data
| System | Conditioning rubric (source, faithfulness) | Human-marked data used | r3 saw it? |
|---|---|---|---|
| Qatari (CAST, Qatar University Testing Center) | CAST trait rubric, Arabic, verbatim from LAILA's published rubric files (QAES uses the same CAST rubric) | QAES dev 50; LAILA outside the 200; LAILA-200 (final row) | QAES: no. LAILA: yes, trained on it (with the LMS descriptors, not CAST's) |
| Egyptian | Answer-key marking (the ministry's model-answer practice: mark out of the question's marks, meaning in own words accepted); our wording | Zenodo short-answer set, non-test questions | no |
| Algerian (extra) | Same answer-key marking | AR-ASAG questions r3 held out | no (other AR-ASAG questions: yes) |
| Saudi | No official composition rubric found; no human-marked K-12 data | none | — |
| Egyptian composition (تعبير) | No official rubric text reachable; no human-marked data | none | — |

TAQEEM 2025 is skipped: its data went to registered teams only, and LAILA contains all of it (so r3 trained on it).

## Variants (all are plain LMS requests through today's contract)
- Essays: **E0** today's LMS rubric (default); **C3** CAST criteria and descriptors merged onto Mishkat's 3 levels (CAST 0–1 / 2–3 / 4–5); **C6** CAST's own 0–5 scale verbatim (relevance 0–2), read back with the same 0–1/2–3/4–5 edges; **C3s / C6s** the same plus a one-paragraph system line in the task ("marked with CAST; apply the descriptors exactly; relevance 0 → all 0").
- Short answers: **S0** today's LMS rubric (points checklist + accuracy + clarity; mark = 5 × points / n); **S6** one criterion "mark out of 5" with six answer-key descriptors and the model answer; **S6s** S6 plus the system line ("marked against the official model answer; own words accepted"); **S3** three answer-key levels (0 / 2.5 / 5).

## Split (fixed in `split.json`, committed before scoring)
- QAES 50: 20 pick / 30 held (stratified by human total). LAILA outside the 200: 64 pick / 152 held (8 prompts). LAILA-200: final row.
- Egypt: pick = 13 non-test, non-validation questions × 12; held = questions 1, 8, 19, 21 × 50 (by mark bin).
- AR-ASAG: its 5 held-out questions, 40% pick / 60% held.

## Choice and report
- Per system, the non-default variant with the best pick score (Qatari: mean of QAES and LAILA mean-trait QWK; answer-key systems: QWK of the 0–5 mark). Written to `choice.json` and committed before the held-out file is opened.
- Held-out: per-criterion QWK with 95% bootstrap CI, r3 default vs r3 + chosen system rubric, paired difference CI; all variants as secondary rows; DeepSeek v3b where it already exists.
- "Prompting is enough" for a system only if the chosen rubric beats the default on the held-out data with a paired CI above 0 on most criteria, without hurting LAILA-200 by more than 0.03 on any trait.
