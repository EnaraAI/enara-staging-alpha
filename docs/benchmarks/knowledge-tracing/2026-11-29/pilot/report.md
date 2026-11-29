# Knowledge tracing Phase 1 gate run (2026-11-29)

- **Gate (BKT learners, overall): NOT PASSED**
  - pass: Recovery error (B) < 0.1 (0.088)
  - FAIL: Next-answer AUC (B) >= 0.75 (0.659)
  - pass: False mastery (B) < 5% (0.000)
  - FAIL: Turns per newly mastered skill: B < A0 and B < A1 (B 12.000, A0 9.600, A1 12.000)
  - FAIL: Retention +7 days: B > A0 and B > A1 (B 0.217, A0 0.222, A1 0.217)
  - FAIL: Retention +30 days: B > A0 and B > A1 (B 0.191, A0 0.191, A1 0.191)
  - pass: Next-item correctness: B > A0 and B > A1 (B 0.438, A0 0.417, A1 0.375)
- Learners: 8 BKT + 4 non-BKT in all (settings: 2 + 1 per subject); subjects ar-l1, en-efl, math, sci-physics; 2 sessions (days 0, 1) × 3 turns; seed 1.
- Tutor model: deepseek-ai/DeepSeek-V4.1-Flash-1017 in every condition. Learner voice: templates (no Anthropic key was given). Hidden learning from explanations: T_explain = 0.3 × T.
- Calls: tutor/grader model 372 (open-answer grades 12), voice 0 (≈ $0); failures 0; errors 0; 1 min. Model calls whose tutor context carried the knowledge-tracing plan (B only): 72.

## BKT learners, overall (95% bootstrap intervals over learners)

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Mastery recovery error (|ENARA P - oracle P|) | 0.088 [0.054, 0.137] | 0.101 [0.060, 0.152] | 0.106 [0.057, 0.184] | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.126 [0.073, 0.180] | 0.139 [0.078, 0.198] | 0.144 [0.080, 0.212] | reported |
| Next-answer AUC | 0.659 [0.480, 0.774] | 0.712 [0.482, 0.902] | 0.474 [0.342, 0.612] | B ≥ 0.75 |
| Turns per newly mastered skill | 12.000 [6.857, 48.000] | 9.600 [5.333, 24.000] | 12.000 [6.857, 48.000] | B < A0, A1 |
| Retention at +7 days (expected unaided correctness) | 0.217 [0.150, 0.291] | 0.222 [0.150, 0.300] | 0.217 [0.150, 0.293] | B > A0, A1 |
| Retention at +30 days | 0.191 [0.135, 0.256] | 0.191 [0.135, 0.258] | 0.191 [0.135, 0.257] | B > A0, A1 |
| False mastery (ENARA mastered, hidden not) | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | B < 5% |
| Next-item correctness after help (unaided) | 0.438 [0.229, 0.667] | 0.417 [0.250, 0.583] | 0.375 [0.208, 0.563] | B > A0, A1 |

## BKT learners: ar-l1

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Mastery recovery error (|ENARA P - oracle P|) | 0.097 [0.069, 0.124] | 0.110 [0.091, 0.129] | 0.088 [0.069, 0.107] | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.123 [0.087, 0.158] | 0.238 [0.227, 0.248] | 0.172 [0.158, 0.186] | reported |
| Next-answer AUC | 0.625 [0.125, 0.625] | 0.953 [0.944, 1.000] | 0.343 [0.125, 0.500] | B ≥ 0.75 |
| Turns per newly mastered skill | 6.000 [6.000, 6.000] | 4.000 [3.000, 6.000] | 6.000 [6.000, 6.000] | B < A0, A1 |
| Retention at +7 days (expected unaided correctness) | 0.207 [0.100, 0.315] | 0.228 [0.100, 0.355] | 0.207 [0.100, 0.313] | B > A0, A1 |
| Retention at +30 days | 0.199 [0.098, 0.300] | 0.202 [0.098, 0.306] | 0.199 [0.098, 0.300] | B > A0, A1 |
| False mastery (ENARA mastered, hidden not) | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | B < 5% |
| Next-item correctness after help (unaided) | 0.667 [0.333, 1.000] | 0.667 [0.500, 0.833] | 0.417 [0.333, 0.500] | B > A0, A1 |

## BKT learners: en-efl

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Mastery recovery error (|ENARA P - oracle P|) | 0.153 [0.075, 0.230] | 0.170 [0.092, 0.249] | 0.218 [0.075, 0.361] | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.139 [0.118, 0.160] | 0.126 [0.054, 0.198] | 0.264 [0.160, 0.368] | reported |
| Next-answer AUC | 0.500 [0.444, 0.500] | 0.444 [0.000, 0.750] | 0.531 [0.500, 0.531] | B ≥ 0.75 |
| Turns per newly mastered skill | n/a | n/a | n/a | B < A0, A1 |
| Retention at +7 days (expected unaided correctness) | 0.244 [0.076, 0.413] | 0.245 [0.075, 0.416] | 0.248 [0.076, 0.421] | B > A0, A1 |
| Retention at +30 days | 0.219 [0.090, 0.349] | 0.220 [0.090, 0.349] | 0.220 [0.090, 0.350] | B > A0, A1 |
| False mastery (ENARA mastered, hidden not) | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | B < 5% |
| Next-item correctness after help (unaided) | 0.417 [0.333, 0.500] | 0.500 [0.333, 0.667] | 0.667 [0.333, 1.000] | B > A0, A1 |

## BKT learners: math

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Mastery recovery error (|ENARA P - oracle P|) | 0.064 [0.041, 0.086] | 0.086 [0.041, 0.131] | 0.064 [0.041, 0.086] | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.025 [0.015, 0.035] | 0.026 [0.017, 0.035] | 0.025 [0.015, 0.035] | reported |
| Next-answer AUC | 0.773 [0.773, 0.800] | 0.575 [0.400, 0.800] | 0.773 [0.773, 0.800] | B ≥ 0.75 |
| Turns per newly mastered skill | n/a | n/a | n/a | B < A0, A1 |
| Retention at +7 days (expected unaided correctness) | 0.225 [0.204, 0.247] | 0.225 [0.203, 0.247] | 0.225 [0.204, 0.247] | B > A0, A1 |
| Retention at +30 days | 0.205 [0.194, 0.215] | 0.205 [0.194, 0.215] | 0.205 [0.194, 0.215] | B > A0, A1 |
| False mastery (ENARA mastered, hidden not) | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | B < 5% |
| Next-item correctness after help (unaided) | 0.083 [0.000, 0.167] | 0.167 [0.167, 0.167] | 0.083 [0.000, 0.167] | B > A0, A1 |

## BKT learners: sci-physics

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Mastery recovery error (|ENARA P - oracle P|) | 0.041 [0.024, 0.058] | 0.040 [0.023, 0.057] | 0.056 [0.027, 0.085] | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.218 [0.145, 0.291] | 0.164 [0.146, 0.183] | 0.116 [0.084, 0.148] | reported |
| Next-answer AUC | 0.671 [0.563, 0.671] | 0.703 [0.200, 0.944] | 0.563 [0.500, 0.750] | B ≥ 0.75 |
| Turns per newly mastered skill | 6.000 [6.000, 6.000] | 6.000 [6.000, 6.000] | 6.000 [6.000, 6.000] | B < A0, A1 |
| Retention at +7 days (expected unaided correctness) | 0.190 [0.156, 0.224] | 0.189 [0.154, 0.224] | 0.188 [0.152, 0.224] | B > A0, A1 |
| Retention at +30 days | 0.140 [0.116, 0.163] | 0.139 [0.115, 0.164] | 0.139 [0.114, 0.163] | B > A0, A1 |
| False mastery (ENARA mastered, hidden not) | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | B < 5% |
| Next-item correctness after help (unaided) | 0.583 [0.500, 0.667] | 0.333 [0.167, 0.500] | 0.333 [0.333, 0.333] | B > A0, A1 |

## Non-BKT learners (slow continuous learning), overall

Recovery error is n/a for them (no true BKT parameters). Their hidden 0/1 state for the Brier score is mastery ≥ 0.5; "mastered" is ≥ 0.8.

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Mastery recovery error (|ENARA P - oracle P|) | n/a | n/a | n/a | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.372 [0.305, 0.441] | 0.326 [0.190, 0.462] | 0.278 [0.170, 0.387] | reported |
| Next-answer AUC | 0.613 [0.379, 0.898] | 0.720 [0.656, 0.798] | 0.850 [0.771, 0.930] | B ≥ 0.75 |
| Turns per newly mastered skill | 12.000 [6.000, 24.000] | 24.000 [8.000, 24.000] | 24.000 [8.000, 24.000] | B < A0, A1 |
| Retention at +7 days (expected unaided correctness) | 0.289 [0.205, 0.365] | 0.292 [0.205, 0.371] | 0.290 [0.202, 0.368] | B > A0, A1 |
| Retention at +30 days | 0.273 [0.193, 0.348] | 0.275 [0.193, 0.351] | 0.274 [0.193, 0.350] | B > A0, A1 |
| False mastery (ENARA mastered, hidden not) | 0.500 [0.000, 1.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | B < 5% |
| Next-item correctness after help (unaided) | 0.667 [0.417, 0.917] | 0.542 [0.292, 0.792] | 0.583 [0.500, 0.667] | B > A0, A1 |

### Non-BKT learners: ar-l1

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Mastery recovery error (|ENARA P - oracle P|) | n/a | n/a | n/a | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.318 [0.318, 0.318] | 0.256 [0.256, 0.256] | 0.175 [0.175, 0.175] | reported |
| Next-answer AUC | n/a | 0.700 [0.700, 0.700] | 1.000 [1.000, 1.000] | B ≥ 0.75 |
| Turns per newly mastered skill | n/a | n/a | n/a | B < A0, A1 |
| Retention at +7 days (expected unaided correctness) | 0.197 [0.197, 0.197] | 0.198 [0.198, 0.198] | 0.193 [0.193, 0.193] | B > A0, A1 |
| Retention at +30 days | 0.187 [0.187, 0.187] | 0.187 [0.187, 0.187] | 0.187 [0.187, 0.187] | B > A0, A1 |
| False mastery (ENARA mastered, hidden not) | 1.000 [1.000, 1.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | B < 5% |
| Next-item correctness after help (unaided) | 1.000 [1.000, 1.000] | 0.833 [0.833, 0.833] | 0.667 [0.667, 0.667] | B > A0, A1 |

### Non-BKT learners: en-efl

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Mastery recovery error (|ENARA P - oracle P|) | n/a | n/a | n/a | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.292 [0.292, 0.292] | 0.123 [0.123, 0.123] | 0.165 [0.165, 0.165] | reported |
| Next-answer AUC | 0.500 [0.500, 0.500] | 0.611 [0.611, 0.611] | 0.944 [0.944, 0.944] | B ≥ 0.75 |
| Turns per newly mastered skill | n/a | n/a | n/a | B < A0, A1 |
| Retention at +7 days (expected unaided correctness) | 0.227 [0.227, 0.227] | 0.228 [0.228, 0.228] | 0.230 [0.230, 0.230] | B > A0, A1 |
| Retention at +30 days | 0.211 [0.211, 0.211] | 0.211 [0.211, 0.211] | 0.211 [0.211, 0.211] | B > A0, A1 |
| False mastery (ENARA mastered, hidden not) | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | B < 5% |
| Next-item correctness after help (unaided) | 0.667 [0.667, 0.667] | 0.500 [0.500, 0.500] | 0.500 [0.500, 0.500] | B > A0, A1 |

### Non-BKT learners: math

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Mastery recovery error (|ENARA P - oracle P|) | n/a | n/a | n/a | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.395 [0.395, 0.395] | 0.395 [0.395, 0.395] | 0.436 [0.436, 0.436] | reported |
| Next-answer AUC | 0.813 [0.813, 0.813] | 0.813 [0.813, 0.813] | 0.778 [0.778, 0.778] | B ≥ 0.75 |
| Turns per newly mastered skill | 6.000 [6.000, 6.000] | 6.000 [6.000, 6.000] | n/a | B < A0, A1 |
| Retention at +7 days (expected unaided correctness) | 0.366 [0.366, 0.366] | 0.366 [0.366, 0.366] | 0.370 [0.370, 0.370] | B > A0, A1 |
| Retention at +30 days | 0.354 [0.354, 0.354] | 0.354 [0.354, 0.354] | 0.356 [0.356, 0.356] | B > A0, A1 |
| False mastery (ENARA mastered, hidden not) | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | B < 5% |
| Next-item correctness after help (unaided) | 0.667 [0.667, 0.667] | 0.667 [0.667, 0.667] | 0.500 [0.500, 0.500] | B > A0, A1 |

### Non-BKT learners: sci-physics

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Mastery recovery error (|ENARA P - oracle P|) | n/a | n/a | n/a | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.482 [0.482, 0.482] | 0.530 [0.530, 0.530] | 0.337 [0.337, 0.337] | reported |
| Next-answer AUC | 0.250 [0.250, 0.250] | 0.700 [0.700, 0.700] | 0.813 [0.813, 0.813] | B ≥ 0.75 |
| Turns per newly mastered skill | 6.000 [6.000, 6.000] | n/a | 6.000 [6.000, 6.000] | B < A0, A1 |
| Retention at +7 days (expected unaided correctness) | 0.364 [0.364, 0.364] | 0.376 [0.376, 0.376] | 0.367 [0.367, 0.367] | B > A0, A1 |
| Retention at +30 days | 0.342 [0.342, 0.342] | 0.348 [0.348, 0.348] | 0.344 [0.344, 0.344] | B > A0, A1 |
| False mastery (ENARA mastered, hidden not) | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | B < 5% |
| Next-item correctness after help (unaided) | 0.333 [0.333, 0.333] | 0.167 [0.167, 0.167] | 0.667 [0.667, 0.667] | B > A0, A1 |

## Notes

- Recovery error is measured against an oracle BKT that knows each learner's true parameters and sees the same evidence (owner change 1); it also knows the explanations happened. ENARA learns only from answers in Phase 1, so part of the gap is the explanations it does not see.
- Retention is the expected unaided free-response correctness over the subject's skills, +7 and +30 days after the last session. Hidden half-lives do not change with review (no built-in spacing effect), so the simulation does not flatter review.
- Turns per newly mastered skill: all turns divided by the skills that were not known at the start and were known at the end (lower is better).
- Language-error routing: n/a until Phase 2.