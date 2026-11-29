# Knowledge tracing gate run (2026-11-29) (FAKE: canned tutor replies): variant v4-twoday + {"prereqEvidencedOnly":true,"displayLine":0.95}, default H 7 days, spacing effect on, sudden forgetting, seed 3

- **Gate (BKT learners, overall): NOT PASSED**
  - FAIL: PRIMARY: unaided correctness over all skills at +30 days: B above A0 and A1, intervals apart (B 0.280, A0 0.246, A1 0.258 (better, but the intervals overlap: a tie))
  - pass: Recovery error (B) < 0.1 (0.099)
  - FAIL: Next-answer AUC (B) >= 0.75 (0.649)
  - FAIL: False mastery, lasting status (B) < 5% (0.077)
  - FAIL: Turns per newly mastered skill: B below A0 and A1, intervals apart (B 21.532, A0 50.000, A1 23.163 (better, but the intervals overlap: a tie))
  - pass: Retention +7 days: B above A0 and A1, intervals apart (B 0.413, A0 0.310, A1 0.340)
  - FAIL: Next-item correctness: B above A0 and A1, intervals apart (B 0.592, A0 0.616, A1 0.651)
- Turns on a skill the learner already knew: B 48.6%, A1 57%, A0 49.9% (BKT learners). Review turns in B: 11.4%.
- Per-learner forgetting factor in B (BKT learners; 1 = off or no reviews yet): mean 1.00 for fast forgetters (true H 3-5 days, n 60), 1.00 for middle (7-11, n 54), 1.00 for slow (15-25, n 46).
- Skills wrongly called mastered (lasting status, all learners): A0:ar-l1.pronouns ×7, A0:en-efl.countable-uncountable ×5, B:math.fractions-multiply ×5, B:sci-physics.speed-time-graphs ×5, A0:sci-physics.weight-mass ×5, B:sci-physics.newton-second-law ×5, A0:en-efl.past-simple-irregular-recognise ×4, A1:ar-l1.naat ×4, A0:ar-l1.main-idea ×4, A0:ar-l1.mudari-cases ×4, A0:math.unit-rate ×4, B:sci-physics.balanced-unbalanced ×4. By P ≥ 0.95 now: A0:ar-l1.pronouns ×7, A0:en-efl.countable-uncountable ×6, A0:math.unit-rate ×6, A0:en-efl.past-simple-irregular-recognise ×5, B:math.fractions-multiply ×5, B:math.fractions-add-subtract ×5, A0:sci-physics.newton-first-law ×5, B:sci-physics.speed-time-graphs ×5, A0:sci-physics.weight-mass ×5, B:sci-physics.newton-second-law ×5, A1:ar-l1.naat ×4, A0:ar-l1.main-idea ×4.
- Learners: 160 BKT + 40 non-BKT in all (settings: 40 + 10 per subject); subjects en-efl, ar-l1, math, sci-physics; 13 sessions (days 0, 2, 5, 7, 9, 12, 14, 16, 19, 21, 23, 26, 28) × 10 turns; seed 3.
- Tutor model: deepseek-ai/DeepSeek-V4.1-Flash-1017 in every condition. Learner voice: templates (fake run). Hidden learning from explanations: T_explain = 0.3 × T.
- Calls: tutor/grader model 141298 (open-answer grades 11298), voice 0 (≈ $0); failures 0; errors 0; 51 min. Model calls whose tutor context carried the knowledge-tracing plan (B only): 26000.

## BKT learners, overall (95% bootstrap intervals over learners)

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.280 [0.260, 0.299] | 0.246 [0.228, 0.263] | 0.258 [0.240, 0.274] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | 0.099 [0.094, 0.105] | 0.100 [0.096, 0.105] | 0.098 [0.092, 0.105] | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.161 [0.156, 0.166] | 0.145 [0.138, 0.152] | 0.119 [0.114, 0.124] | reported |
| Next-answer AUC | 0.649 [0.638, 0.661] | 0.693 [0.678, 0.704] | 0.735 [0.726, 0.742] | B ≥ 0.75 |
| Turns per newly mastered skill | 21.532 [20.273, 22.907] | 50.000 [46.429, 54.450] | 23.163 [21.735, 24.762] | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.413 [0.389, 0.439] | 0.310 [0.290, 0.329] | 0.340 [0.316, 0.361] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.064 [0.032, 0.101] | 0.029 [0.014, 0.045] | 0.016 [0.000, 0.037] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.592 [0.579, 0.606] | 0.616 [0.598, 0.634] | 0.651 [0.638, 0.662] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 0.077 [0.041, 0.122] | 0.027 [0.013, 0.044] | 0.025 [0.000, 0.058] | B < 5% |
| False mastery, lasting status including due skills | 0.117 [0.099, 0.137] | 0.038 [0.020, 0.058] | 0.053 [0.030, 0.077] | reported |
| Share of turns on a skill the learner already knew | 0.486 [0.463, 0.508] | 0.499 [0.468, 0.530] | 0.570 [0.548, 0.593] | reported |
| Share of turns that were review | 0.114 [0.111, 0.117] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | 0.274 [0.270, 0.279] | 0.257 [0.251, 0.263] | 0.376 [0.369, 0.383] |  |
| mastery-v1: Brier score vs the hidden state | 0.207 [0.203, 0.212] | 0.185 [0.178, 0.192] | 0.241 [0.236, 0.246] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.623 [0.611, 0.636] | 0.668 [0.654, 0.683] | 0.658 [0.644, 0.672] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 0.110 [0.073, 0.153] | 0.014 [0.000, 0.052] | 0.000 [0.000, 0.000] |  |

## BKT learners: en-efl

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.309 [0.268, 0.351] | 0.265 [0.230, 0.305] | 0.280 [0.241, 0.320] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | 0.081 [0.074, 0.089] | 0.091 [0.084, 0.100] | 0.087 [0.075, 0.098] | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.152 [0.142, 0.163] | 0.144 [0.129, 0.159] | 0.110 [0.100, 0.120] | reported |
| Next-answer AUC | 0.667 [0.645, 0.689] | 0.708 [0.680, 0.734] | 0.759 [0.739, 0.781] | B ≥ 0.75 |
| Turns per newly mastered skill | 22.222 [19.403, 25.366] | 50.000 [43.697, 59.091] | 25.490 [22.222, 29.050] | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.443 [0.391, 0.495] | 0.329 [0.289, 0.369] | 0.361 [0.313, 0.409] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.022 [0.000, 0.055] | 0.021 [0.000, 0.056] | 0.000 [0.000, 0.000] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.608 [0.581, 0.635] | 0.637 [0.603, 0.675] | 0.659 [0.631, 0.688] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 0.031 [0.000, 0.077] | 0.011 [0.000, 0.036] | 0.000 [0.000, 0.000] | B < 5% |
| False mastery, lasting status including due skills | 0.100 [0.057, 0.144] | 0.020 [0.000, 0.050] | 0.031 [0.000, 0.067] | reported |
| Share of turns on a skill the learner already knew | 0.490 [0.445, 0.536] | 0.497 [0.438, 0.562] | 0.547 [0.496, 0.597] | reported |
| Share of turns that were review | 0.116 [0.112, 0.121] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | 0.271 [0.264, 0.278] | 0.254 [0.241, 0.266] | 0.368 [0.355, 0.382] |  |
| mastery-v1: Brier score vs the hidden state | 0.202 [0.192, 0.214] | 0.180 [0.164, 0.195] | 0.228 [0.216, 0.239] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.630 [0.602, 0.657] | 0.687 [0.655, 0.715] | 0.694 [0.664, 0.723] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 0.129 [0.047, 0.228] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] |  |

## BKT learners: ar-l1

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.249 [0.217, 0.290] | 0.229 [0.198, 0.263] | 0.231 [0.202, 0.266] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | 0.080 [0.074, 0.088] | 0.096 [0.089, 0.102] | 0.073 [0.065, 0.081] | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.165 [0.155, 0.176] | 0.146 [0.132, 0.158] | 0.126 [0.117, 0.134] | reported |
| Next-answer AUC | 0.634 [0.609, 0.658] | 0.699 [0.675, 0.720] | 0.735 [0.720, 0.749] | B ≥ 0.75 |
| Turns per newly mastered skill | 24.074 [21.311, 27.660] | 48.148 [41.935, 56.522] | 23.529 [20.635, 27.225] | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.364 [0.316, 0.415] | 0.297 [0.259, 0.341] | 0.305 [0.268, 0.348] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.031 [0.000, 0.082] | 0.029 [0.000, 0.065] | 0.063 [0.000, 0.128] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.594 [0.567, 0.623] | 0.655 [0.619, 0.694] | 0.653 [0.632, 0.676] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 0.040 [0.000, 0.111] | 0.031 [0.000, 0.067] | 0.086 [0.000, 0.179] | B < 5% |
| False mastery, lasting status including due skills | 0.164 [0.122, 0.212] | 0.048 [0.017, 0.087] | 0.115 [0.053, 0.175] | reported |
| Share of turns on a skill the learner already knew | 0.452 [0.411, 0.496] | 0.531 [0.476, 0.592] | 0.533 [0.494, 0.575] | reported |
| Share of turns that were review | 0.106 [0.099, 0.113] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | 0.263 [0.254, 0.271] | 0.261 [0.243, 0.274] | 0.365 [0.356, 0.375] |  |
| mastery-v1: Brier score vs the hidden state | 0.203 [0.192, 0.212] | 0.189 [0.174, 0.201] | 0.238 [0.232, 0.245] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.626 [0.601, 0.651] | 0.658 [0.635, 0.682] | 0.654 [0.627, 0.678] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 0.153 [0.081, 0.238] | 0.043 [0.000, 0.148] | 0.000 [0.000, 0.000] |  |

## BKT learners: math

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.286 [0.248, 0.322] | 0.241 [0.206, 0.274] | 0.260 [0.224, 0.294] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | 0.115 [0.103, 0.127] | 0.117 [0.106, 0.129] | 0.119 [0.105, 0.133] | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.156 [0.144, 0.165] | 0.124 [0.113, 0.135] | 0.114 [0.103, 0.123] | reported |
| Next-answer AUC | 0.665 [0.640, 0.693] | 0.696 [0.672, 0.717] | 0.736 [0.720, 0.750] | B ≥ 0.75 |
| Turns per newly mastered skill | 18.773 [17.162, 20.800] | 52.525 [45.217, 63.415] | 21.138 [18.505, 25.121] | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.447 [0.403, 0.492] | 0.310 [0.267, 0.348] | 0.359 [0.313, 0.403] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.090 [0.015, 0.177] | 0.020 [0.000, 0.057] | 0.000 [0.000, 0.000] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.588 [0.562, 0.618] | 0.587 [0.547, 0.626] | 0.633 [0.605, 0.658] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 0.091 [0.000, 0.200] | 0.021 [0.000, 0.059] | 0.000 [0.000, 0.000] | B < 5% |
| False mastery, lasting status including due skills | 0.079 [0.052, 0.107] | 0.021 [0.000, 0.059] | 0.034 [0.000, 0.074] | reported |
| Share of turns on a skill the learner already knew | 0.522 [0.479, 0.572] | 0.502 [0.435, 0.567] | 0.583 [0.534, 0.627] | reported |
| Share of turns that were review | 0.119 [0.112, 0.126] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | 0.285 [0.275, 0.295] | 0.257 [0.245, 0.267] | 0.389 [0.373, 0.407] |  |
| mastery-v1: Brier score vs the hidden state | 0.211 [0.200, 0.221] | 0.167 [0.156, 0.178] | 0.250 [0.239, 0.261] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.629 [0.603, 0.654] | 0.682 [0.654, 0.703] | 0.647 [0.625, 0.674] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 0.054 [0.000, 0.138] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] |  |

## BKT learners: sci-physics

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.276 [0.237, 0.321] | 0.248 [0.214, 0.288] | 0.259 [0.224, 0.301] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | 0.121 [0.111, 0.132] | 0.097 [0.090, 0.104] | 0.114 [0.104, 0.126] | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.172 [0.163, 0.179] | 0.166 [0.154, 0.178] | 0.125 [0.114, 0.136] | reported |
| Next-answer AUC | 0.631 [0.611, 0.654] | 0.661 [0.640, 0.684] | 0.705 [0.689, 0.723] | B ≥ 0.75 |
| Turns per newly mastered skill | 21.757 [19.476, 24.645] | 49.524 [42.276, 58.427] | 22.907 [20.553, 26.000] | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.400 [0.343, 0.462] | 0.303 [0.264, 0.350] | 0.335 [0.288, 0.388] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.117 [0.038, 0.200] | 0.048 [0.011, 0.092] | 0.000 [0.000, 0.000] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.580 [0.552, 0.610] | 0.586 [0.560, 0.617] | 0.658 [0.638, 0.679] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 0.148 [0.051, 0.250] | 0.049 [0.012, 0.096] | 0.000 [0.000, 0.000] | B < 5% |
| False mastery, lasting status including due skills | 0.129 [0.091, 0.170] | 0.067 [0.024, 0.118] | 0.022 [0.000, 0.061] | reported |
| Share of turns on a skill the learner already knew | 0.480 [0.434, 0.528] | 0.467 [0.415, 0.526] | 0.617 [0.577, 0.657] | reported |
| Share of turns that were review | 0.114 [0.108, 0.120] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | 0.277 [0.268, 0.285] | 0.257 [0.246, 0.268] | 0.382 [0.368, 0.396] |  |
| mastery-v1: Brier score vs the hidden state | 0.213 [0.204, 0.221] | 0.203 [0.191, 0.215] | 0.248 [0.239, 0.256] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.609 [0.591, 0.627] | 0.633 [0.605, 0.661] | 0.636 [0.611, 0.665] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 0.061 [0.000, 0.167] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] |  |

## Non-BKT learners (slow continuous learning), overall

Recovery error is n/a for them (no true BKT parameters). Their hidden 0/1 state for the Brier score is mastery ≥ 0.5; "mastered" is ≥ 0.8.

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.250 [0.214, 0.287] | 0.228 [0.195, 0.263] | 0.227 [0.195, 0.260] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | n/a | n/a | n/a | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.221 [0.205, 0.237] | 0.253 [0.229, 0.277] | 0.193 [0.178, 0.210] | reported |
| Next-answer AUC | 0.576 [0.558, 0.597] | 0.575 [0.551, 0.595] | 0.597 [0.576, 0.620] | B ≥ 0.75 |
| Turns per newly mastered skill | 63.415 [45.614, 98.113] | 200.000 [126.829, 472.727] | 98.113 [69.333, 136.842] | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.353 [0.306, 0.404] | 0.285 [0.248, 0.322] | 0.278 [0.243, 0.314] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.674 [0.563, 0.783] | 0.765 [0.652, 0.896] | 0.711 [0.521, 0.886] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.634 [0.610, 0.655] | 0.585 [0.547, 0.616] | 0.635 [0.616, 0.656] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 0.766 [0.654, 0.875] | 0.759 [0.641, 0.893] | 0.792 [0.577, 0.957] | B < 5% |
| False mastery, lasting status including due skills | 0.810 [0.737, 0.883] | 0.768 [0.655, 0.898] | 0.771 [0.671, 0.861] | reported |
| Share of turns on a skill the learner already knew | 0.149 [0.106, 0.196] | 0.069 [0.028, 0.116] | 0.120 [0.077, 0.173] | reported |
| Share of turns that were review | 0.115 [0.110, 0.119] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | n/a | n/a | n/a |  |
| mastery-v1: Brier score vs the hidden state | 0.239 [0.227, 0.251] | 0.215 [0.202, 0.228] | 0.262 [0.253, 0.273] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.535 [0.510, 0.565] | 0.575 [0.553, 0.594] | 0.575 [0.545, 0.604] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 0.929 [0.813, 1.000] | 1.000 [0.000, 1.000] | 0.000 [0.000, 0.000] |  |

### Non-BKT learners: en-efl

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.236 [0.164, 0.316] | 0.203 [0.133, 0.279] | 0.202 [0.137, 0.273] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | n/a | n/a | n/a | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.193 [0.162, 0.232] | 0.253 [0.207, 0.308] | 0.176 [0.152, 0.205] | reported |
| Next-answer AUC | 0.605 [0.580, 0.630] | 0.564 [0.522, 0.600] | 0.622 [0.581, 0.660] | B ≥ 0.75 |
| Turns per newly mastered skill | 61.905 [34.211, 185.714] | 185.714 [86.667, 1300.000] | 130.000 [76.471, 260.000] | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.362 [0.266, 0.453] | 0.267 [0.192, 0.351] | 0.264 [0.198, 0.333] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.579 [0.350, 0.875] | 0.783 [0.579, 1.000] | 0.667 [0.389, 0.923] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.659 [0.625, 0.694] | 0.618 [0.568, 0.671] | 0.662 [0.632, 0.698] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 0.769 [0.533, 1.000] | 0.810 [0.591, 1.000] | 0.833 [0.000, 1.000] | B < 5% |
| False mastery, lasting status including due skills | 0.837 [0.689, 0.977] | 0.810 [0.591, 1.000] | 0.789 [0.542, 0.950] | reported |
| Share of turns on a skill the learner already knew | 0.161 [0.083, 0.244] | 0.081 [0.013, 0.178] | 0.145 [0.054, 0.258] | reported |
| Share of turns that were review | 0.118 [0.108, 0.126] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | n/a | n/a | n/a |  |
| mastery-v1: Brier score vs the hidden state | 0.241 [0.215, 0.265] | 0.203 [0.170, 0.234] | 0.256 [0.240, 0.274] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.560 [0.525, 0.586] | 0.587 [0.539, 0.624] | 0.600 [0.554, 0.641] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 1.000 [1.000, 1.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] |  |

### Non-BKT learners: ar-l1

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.289 [0.242, 0.346] | 0.264 [0.226, 0.317] | 0.257 [0.217, 0.312] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | n/a | n/a | n/a | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.226 [0.197, 0.254] | 0.204 [0.176, 0.229] | 0.206 [0.176, 0.235] | reported |
| Next-answer AUC | 0.581 [0.524, 0.643] | 0.596 [0.541, 0.650] | 0.579 [0.517, 0.634] | B ≥ 0.75 |
| Turns per newly mastered skill | 50.000 [27.660, 144.444] | 92.857 [52.000, 325.000] | 216.667 [86.667, 1300.000] | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.399 [0.317, 0.480] | 0.341 [0.295, 0.396] | 0.312 [0.263, 0.377] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.619 [0.333, 0.857] | 0.645 [0.447, 0.900] | 0.714 [0.375, 1.000] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.653 [0.616, 0.694] | 0.662 [0.621, 0.704] | 0.649 [0.622, 0.687] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 0.615 [0.357, 0.833] | 0.645 [0.447, 0.900] | 0.727 [0.385, 1.000] | B < 5% |
| False mastery, lasting status including due skills | 0.723 [0.556, 0.878] | 0.667 [0.452, 0.909] | 0.833 [0.667, 1.000] | reported |
| Share of turns on a skill the learner already knew | 0.183 [0.085, 0.306] | 0.161 [0.036, 0.295] | 0.113 [0.029, 0.245] | reported |
| Share of turns that were review | 0.110 [0.102, 0.118] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | n/a | n/a | n/a |  |
| mastery-v1: Brier score vs the hidden state | 0.231 [0.213, 0.247] | 0.232 [0.210, 0.254] | 0.256 [0.243, 0.271] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.488 [0.441, 0.538] | 0.550 [0.515, 0.590] | 0.542 [0.469, 0.615] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 0.667 [0.000, 1.000] | 1.000 [0.000, 1.000] | 0.000 [0.000, 0.000] |  |

### Non-BKT learners: math

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.197 [0.145, 0.262] | 0.179 [0.131, 0.240] | 0.183 [0.134, 0.244] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | n/a | n/a | n/a | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.230 [0.211, 0.253] | 0.275 [0.219, 0.340] | 0.208 [0.176, 0.246] | reported |
| Next-answer AUC | 0.543 [0.513, 0.574] | 0.526 [0.487, 0.552] | 0.594 [0.553, 0.632] | B ≥ 0.75 |
| Turns per newly mastered skill | 72.222 [37.143, 260.000] | n/a | 56.522 [36.111, 118.182] | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.287 [0.214, 0.368] | 0.217 [0.169, 0.277] | 0.229 [0.173, 0.291] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.778 [0.640, 0.926] | 1.000 [1.000, 1.000] | 0.800 [0.500, 1.000] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.603 [0.566, 0.638] | 0.482 [0.435, 0.537] | 0.602 [0.579, 0.623] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 0.895 [0.769, 1.000] | 1.000 [1.000, 1.000] | 1.000 [1.000, 1.000] | B < 5% |
| False mastery, lasting status including due skills | 0.824 [0.659, 0.951] | 1.000 [1.000, 1.000] | 0.737 [0.529, 0.933] | reported |
| Share of turns on a skill the learner already knew | 0.118 [0.058, 0.183] | 0.000 [0.000, 0.000] | 0.108 [0.040, 0.192] | reported |
| Share of turns that were review | 0.116 [0.108, 0.124] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | n/a | n/a | n/a |  |
| mastery-v1: Brier score vs the hidden state | 0.240 [0.224, 0.253] | 0.211 [0.180, 0.245] | 0.274 [0.256, 0.293] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.503 [0.465, 0.530] | 0.548 [0.516, 0.567] | 0.551 [0.504, 0.584] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 1.000 [0.000, 1.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] |  |

### Non-BKT learners: sci-physics

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.277 [0.211, 0.345] | 0.266 [0.199, 0.331] | 0.265 [0.197, 0.330] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | n/a | n/a | n/a | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.235 [0.197, 0.267] | 0.279 [0.232, 0.315] | 0.184 [0.163, 0.210] | reported |
| Next-answer AUC | 0.573 [0.528, 0.615] | 0.553 [0.521, 0.582] | 0.592 [0.555, 0.629] | B ≥ 0.75 |
| Turns per newly mastered skill | 76.471 [43.333, 185.714] | 260.000 [130.000, 650.000] | 92.857 [61.905, 185.714] | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.365 [0.290, 0.449] | 0.314 [0.243, 0.384] | 0.305 [0.232, 0.379] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.680 [0.469, 0.867] | 0.765 [0.588, 0.938] | 0.667 [0.250, 1.000] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.621 [0.570, 0.678] | 0.578 [0.532, 0.632] | 0.626 [0.583, 0.672] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 0.737 [0.429, 0.947] | 0.750 [0.563, 0.938] | 0.750 [0.000, 1.000] | B < 5% |
| False mastery, lasting status including due skills | 0.855 [0.750, 0.952] | 0.750 [0.563, 0.938] | 0.714 [0.529, 0.889] | reported |
| Share of turns on a skill the learner already knew | 0.134 [0.052, 0.237] | 0.036 [0.003, 0.081] | 0.115 [0.040, 0.225] | reported |
| Share of turns that were review | 0.115 [0.106, 0.124] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | n/a | n/a | n/a |  |
| mastery-v1: Brier score vs the hidden state | 0.245 [0.209, 0.281] | 0.215 [0.196, 0.237] | 0.262 [0.235, 0.283] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.575 [0.512, 0.623] | 0.551 [0.516, 0.580] | 0.593 [0.549, 0.623] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 1.000 [1.000, 1.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] |  |

## Notes

- Recovery error is measured against an oracle BKT that knows each learner's true parameters and sees the same evidence (owner change 1); it also knows the explanations happened. ENARA learns only from answers in Phase 1, so part of the gap is the explanations it does not see.
- PRIMARY outcome: expected unaided correctness over ALL the subject's skills at +30 days after the last session, with the same turns in every condition. A "B beats" check passes only when the 95% intervals do not overlap (a tie is a tie).
- Spacing effect ON: a successful unaided recall of a known skill at or after its due time lengthens its hidden half-life by 1.5×.
- mastery-v1 is scored on the same answers as BKT (its estimate as P; its "mastered" status for false mastery).
- Turns per newly mastered skill: all turns divided by the skills that were not known at the start and were known at the end (lower is better).
- Language-error routing: n/a until Phase 2.