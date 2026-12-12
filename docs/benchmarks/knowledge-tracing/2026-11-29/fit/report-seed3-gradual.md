# Knowledge tracing gate run (2026-11-29) (FAKE: canned tutor replies): variant v4-twoday, default H 7 days, spacing effect on, gradual forgetting, seed 3

- **Gate (BKT learners, overall): NOT PASSED**
  - pass: PRIMARY: unaided correctness over all skills at +30 days: B above A0 and A1, intervals apart (B 0.314, A0 0.259, A1 0.269)
  - pass: Recovery error (B) < 0.1 (0.073)
  - FAIL: Next-answer AUC (B) >= 0.75 (0.714)
  - pass: False mastery, lasting status (B) < 5% (0.012)
  - pass: Turns per newly mastered skill: B below A0 and A1, intervals apart (B 15.328, A0 36.684, A1 21.246)
  - pass: Retention +7 days: B above A0 and A1, intervals apart (B 0.511, A0 0.372, A1 0.376)
  - FAIL: Next-item correctness: B above A0 and A1, intervals apart (B 0.653, A0 0.671, A1 0.685)
- Turns on a skill the learner already knew: B 60.3%, A1 63.7%, A0 61.3% (BKT learners). Review turns in B: 11%.
- Per-learner forgetting factor in B (BKT learners; 1 = off or no reviews yet): mean 1.00 for fast forgetters (true H 3-5 days, n 60), 1.00 for middle (7-11, n 54), 1.00 for slow (15-25, n 46).
- Skills wrongly called mastered (lasting status, all learners): A0:ar-l1.mudari-cases ×5, A0:ar-l1.pronouns ×5, A0:sci-physics.newton-first-law ×5, A0:en-efl.countable-uncountable ×4, A0:en-efl.past-simple-irregular-recognise ×4, B:ar-l1.mubtada-khabar-identify ×4, A0:math.unit-rate ×4, A0:sci-physics.weight-mass ×4, A0:en-efl.going-to-future ×3, B:en-efl.past-simple-irregular-recognise ×3, B:en-efl.prepositions-time ×3, A0:ar-l1.kana-sisters ×3. By P ≥ 0.95 now: A0:math.unit-rate ×6, A0:sci-physics.newton-first-law ×6, A0:ar-l1.mudari-cases ×5, A0:ar-l1.pronouns ×5, A0:en-efl.countable-uncountable ×4, A0:en-efl.past-simple-irregular-recognise ×4, B:ar-l1.mubtada-khabar-identify ×4, A0:math.fractions-multiply ×4, B:math.fractions-add-subtract ×4, A0:sci-physics.weight-mass ×4, A0:en-efl.going-to-future ×3, B:en-efl.past-simple-irregular-recognise ×3.
- Learners: 160 BKT + 40 non-BKT in all (settings: 40 + 10 per subject); subjects en-efl, ar-l1, math, sci-physics; 13 sessions (days 0, 2, 5, 7, 9, 12, 14, 16, 19, 21, 23, 26, 28) × 10 turns; seed 3.
- Tutor model: deepseek-ai/DeepSeek-V4.1-Flash-1017 in every condition. Learner voice: templates (fake run). Hidden learning from explanations: T_explain = 0.3 × T.
- Calls: tutor/grader model 141155 (open-answer grades 11155), voice 0 (≈ $0); failures 0; errors 0; 60 min. Model calls whose tutor context carried the knowledge-tracing plan (B only): 26000.

## BKT learners, overall (95% bootstrap intervals over learners)

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.314 [0.294, 0.331] | 0.259 [0.241, 0.275] | 0.269 [0.250, 0.287] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | 0.073 [0.069, 0.077] | 0.083 [0.079, 0.087] | 0.060 [0.057, 0.063] | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.131 [0.124, 0.137] | 0.105 [0.098, 0.112] | 0.110 [0.103, 0.116] | reported |
| Next-answer AUC | 0.714 [0.702, 0.725] | 0.749 [0.738, 0.760] | 0.761 [0.752, 0.769] | B ≥ 0.75 |
| Turns per newly mastered skill | 15.328 [14.794, 15.914] | 36.684 [34.380, 39.245] | 21.246 [20.253, 22.584] | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.511 [0.490, 0.532] | 0.372 [0.355, 0.389] | 0.376 [0.353, 0.398] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.009 [0.000, 0.019] | 0.008 [0.002, 0.017] | 0.000 [0.000, 0.000] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.653 [0.637, 0.669] | 0.671 [0.652, 0.689] | 0.685 [0.673, 0.696] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 0.012 [0.000, 0.026] | 0.009 [0.002, 0.018] | 0.000 [0.000, 0.000] | B < 5% |
| False mastery, lasting status including due skills | 0.014 [0.008, 0.021] | 0.012 [0.003, 0.023] | 0.004 [0.000, 0.012] | reported |
| Share of turns on a skill the learner already knew | 0.603 [0.578, 0.628] | 0.613 [0.583, 0.644] | 0.637 [0.615, 0.660] | reported |
| Share of turns that were review | 0.110 [0.107, 0.113] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | 0.262 [0.256, 0.268] | 0.244 [0.237, 0.251] | 0.383 [0.376, 0.390] |  |
| mastery-v1: Brier score vs the hidden state | 0.188 [0.181, 0.194] | 0.135 [0.129, 0.142] | 0.243 [0.238, 0.248] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.687 [0.675, 0.698] | 0.735 [0.723, 0.746] | 0.725 [0.713, 0.736] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 0.012 [0.000, 0.028] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] |  |

## BKT learners: en-efl

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.346 [0.305, 0.386] | 0.279 [0.242, 0.318] | 0.295 [0.254, 0.336] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | 0.065 [0.056, 0.075] | 0.075 [0.068, 0.083] | 0.054 [0.049, 0.059] | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.117 [0.103, 0.130] | 0.105 [0.092, 0.119] | 0.104 [0.093, 0.119] | reported |
| Next-answer AUC | 0.750 [0.730, 0.769] | 0.766 [0.741, 0.789] | 0.781 [0.765, 0.795] | B ≥ 0.75 |
| Turns per newly mastered skill | 15.569 [14.485, 16.883] | 38.235 [33.766, 44.828] | 21.488 [19.259, 24.880] | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.548 [0.504, 0.588] | 0.385 [0.346, 0.424] | 0.408 [0.361, 0.454] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.008 [0.000, 0.027] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.677 [0.643, 0.710] | 0.677 [0.637, 0.719] | 0.698 [0.671, 0.724] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 0.011 [0.000, 0.035] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | B < 5% |
| False mastery, lasting status including due skills | 0.009 [0.002, 0.019] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| Share of turns on a skill the learner already knew | 0.614 [0.561, 0.663] | 0.587 [0.522, 0.654] | 0.626 [0.573, 0.677] | reported |
| Share of turns that were review | 0.103 [0.098, 0.108] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | 0.252 [0.244, 0.261] | 0.238 [0.225, 0.252] | 0.370 [0.358, 0.383] |  |
| mastery-v1: Brier score vs the hidden state | 0.176 [0.165, 0.188] | 0.132 [0.121, 0.142] | 0.231 [0.219, 0.241] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.719 [0.696, 0.740] | 0.761 [0.735, 0.784] | 0.751 [0.731, 0.772] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] |  |

## BKT learners: ar-l1

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.277 [0.243, 0.316] | 0.244 [0.213, 0.277] | 0.250 [0.216, 0.290] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | 0.081 [0.070, 0.092] | 0.080 [0.072, 0.087] | 0.058 [0.052, 0.065] | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.142 [0.126, 0.158] | 0.088 [0.077, 0.101] | 0.127 [0.111, 0.142] | reported |
| Next-answer AUC | 0.704 [0.678, 0.726] | 0.777 [0.762, 0.792] | 0.765 [0.746, 0.784] | B ≥ 0.75 |
| Turns per newly mastered skill | 15.616 [14.525, 16.720] | 31.325 [28.729, 35.135] | 21.577 [18.978, 24.299] | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.458 [0.418, 0.500] | 0.378 [0.345, 0.414] | 0.356 [0.309, 0.405] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.658 [0.625, 0.694] | 0.730 [0.697, 0.762] | 0.692 [0.662, 0.723] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | B < 5% |
| False mastery, lasting status including due skills | 0.036 [0.019, 0.056] | 0.000 [0.000, 0.000] | 0.015 [0.000, 0.042] | reported |
| Share of turns on a skill the learner already knew | 0.565 [0.510, 0.628] | 0.672 [0.619, 0.724] | 0.605 [0.547, 0.661] | reported |
| Share of turns that were review | 0.100 [0.096, 0.103] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | 0.251 [0.242, 0.259] | 0.244 [0.226, 0.258] | 0.363 [0.350, 0.374] |  |
| mastery-v1: Brier score vs the hidden state | 0.182 [0.172, 0.192] | 0.134 [0.120, 0.147] | 0.225 [0.216, 0.234] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.682 [0.659, 0.703] | 0.743 [0.729, 0.757] | 0.735 [0.711, 0.757] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 0.040 [0.000, 0.088] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] |  |

## BKT learners: math

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.331 [0.294, 0.364] | 0.250 [0.216, 0.285] | 0.270 [0.231, 0.308] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | 0.070 [0.064, 0.076] | 0.088 [0.081, 0.097] | 0.063 [0.057, 0.069] | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.126 [0.116, 0.136] | 0.100 [0.091, 0.110] | 0.100 [0.090, 0.109] | reported |
| Next-answer AUC | 0.711 [0.693, 0.728] | 0.734 [0.718, 0.746] | 0.759 [0.743, 0.773] | B ≥ 0.75 |
| Turns per newly mastered skill | 14.404 [13.648, 15.339] | 42.623 [37.681, 49.057] | 20.392 [17.869, 23.318] | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.558 [0.522, 0.594] | 0.350 [0.315, 0.386] | 0.385 [0.334, 0.431] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.000 [0.000, 0.000] | 0.023 [0.000, 0.057] | 0.000 [0.000, 0.000] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.628 [0.603, 0.656] | 0.618 [0.581, 0.655] | 0.675 [0.658, 0.692] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 0.000 [0.000, 0.000] | 0.026 [0.000, 0.067] | 0.000 [0.000, 0.000] | B < 5% |
| False mastery, lasting status including due skills | 0.000 [0.000, 0.000] | 0.025 [0.000, 0.067] | 0.000 [0.000, 0.000] | reported |
| Share of turns on a skill the learner already knew | 0.612 [0.572, 0.658] | 0.565 [0.495, 0.628] | 0.666 [0.632, 0.696] | reported |
| Share of turns that were review | 0.124 [0.119, 0.130] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | 0.279 [0.270, 0.288] | 0.245 [0.232, 0.259] | 0.409 [0.393, 0.424] |  |
| mastery-v1: Brier score vs the hidden state | 0.199 [0.188, 0.210] | 0.127 [0.114, 0.141] | 0.263 [0.254, 0.272] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.683 [0.664, 0.698] | 0.735 [0.715, 0.751] | 0.722 [0.705, 0.736] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] |  |

## BKT learners: sci-physics

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.300 [0.264, 0.346] | 0.261 [0.227, 0.299] | 0.260 [0.225, 0.300] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | 0.076 [0.068, 0.083] | 0.087 [0.079, 0.096] | 0.065 [0.060, 0.071] | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.138 [0.123, 0.151] | 0.126 [0.113, 0.140] | 0.108 [0.099, 0.116] | reported |
| Next-answer AUC | 0.685 [0.661, 0.709] | 0.702 [0.684, 0.720] | 0.734 [0.720, 0.747] | B ≥ 0.75 |
| Turns per newly mastered skill | 15.805 [14.689, 17.105] | 36.364 [31.902, 42.276] | 21.577 [19.549, 23.963] | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.480 [0.438, 0.529] | 0.377 [0.345, 0.412] | 0.354 [0.309, 0.401] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.026 [0.000, 0.059] | 0.014 [0.000, 0.036] | 0.000 [0.000, 0.000] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.649 [0.618, 0.682] | 0.660 [0.638, 0.682] | 0.674 [0.654, 0.693] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 0.038 [0.000, 0.083] | 0.015 [0.000, 0.038] | 0.000 [0.000, 0.000] | B < 5% |
| False mastery, lasting status including due skills | 0.012 [0.002, 0.025] | 0.030 [0.007, 0.057] | 0.000 [0.000, 0.000] | reported |
| Share of turns on a skill the learner already knew | 0.620 [0.570, 0.670] | 0.630 [0.583, 0.674] | 0.653 [0.609, 0.689] | reported |
| Share of turns that were review | 0.113 [0.109, 0.117] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | 0.266 [0.252, 0.278] | 0.250 [0.237, 0.263] | 0.389 [0.375, 0.404] |  |
| mastery-v1: Brier score vs the hidden state | 0.192 [0.180, 0.204] | 0.149 [0.136, 0.161] | 0.252 [0.243, 0.261] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.662 [0.637, 0.687] | 0.685 [0.666, 0.701] | 0.689 [0.667, 0.712] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] |  |

## Non-BKT learners (slow continuous learning), overall

Recovery error is n/a for them (no true BKT parameters). Their hidden 0/1 state for the Brier score is mastery ≥ 0.5; "mastered" is ≥ 0.8.

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.247 [0.212, 0.282] | 0.228 [0.195, 0.263] | 0.227 [0.195, 0.260] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | n/a | n/a | n/a | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.198 [0.177, 0.218] | 0.280 [0.251, 0.309] | 0.188 [0.170, 0.208] | reported |
| Next-answer AUC | 0.607 [0.586, 0.628] | 0.584 [0.561, 0.604] | 0.604 [0.584, 0.627] | B ≥ 0.75 |
| Turns per newly mastered skill | 64.198 [47.273, 94.545] | 200.000 [126.829, 472.727] | 98.113 [69.333, 136.842] | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.346 [0.302, 0.393] | 0.285 [0.248, 0.322] | 0.278 [0.243, 0.314] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.707 [0.612, 0.808] | 0.771 [0.662, 0.901] | 0.735 [0.587, 0.889] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.621 [0.595, 0.644] | 0.585 [0.547, 0.616] | 0.635 [0.616, 0.656] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 0.809 [0.703, 0.904] | 0.759 [0.640, 0.893] | 0.808 [0.657, 0.955] | B < 5% |
| False mastery, lasting status including due skills | 0.826 [0.760, 0.884] | 0.774 [0.659, 0.900] | 0.780 [0.674, 0.887] | reported |
| Share of turns on a skill the learner already knew | 0.140 [0.092, 0.190] | 0.069 [0.028, 0.116] | 0.120 [0.077, 0.173] | reported |
| Share of turns that were review | 0.108 [0.102, 0.113] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | n/a | n/a | n/a |  |
| mastery-v1: Brier score vs the hidden state | 0.236 [0.224, 0.247] | 0.215 [0.202, 0.228] | 0.262 [0.253, 0.273] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.543 [0.517, 0.566] | 0.575 [0.553, 0.594] | 0.575 [0.545, 0.604] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 0.706 [0.538, 0.889] | 1.000 [0.000, 1.000] | 0.000 [0.000, 0.000] |  |

### Non-BKT learners: en-efl

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.229 [0.157, 0.308] | 0.203 [0.133, 0.279] | 0.202 [0.137, 0.273] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | n/a | n/a | n/a | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.196 [0.153, 0.242] | 0.292 [0.239, 0.344] | 0.189 [0.158, 0.228] | reported |
| Next-answer AUC | 0.639 [0.611, 0.665] | 0.574 [0.531, 0.612] | 0.621 [0.582, 0.658] | B ≥ 0.75 |
| Turns per newly mastered skill | 56.522 [33.333, 162.500] | 185.714 [86.667, 1300.000] | 130.000 [76.471, 260.000] | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.346 [0.259, 0.431] | 0.267 [0.192, 0.351] | 0.264 [0.198, 0.333] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.690 [0.516, 0.880] | 0.810 [0.591, 1.000] | 0.692 [0.438, 0.929] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.650 [0.603, 0.702] | 0.618 [0.568, 0.671] | 0.662 [0.632, 0.698] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 0.824 [0.625, 1.000] | 0.810 [0.591, 1.000] | 0.833 [0.000, 1.000] | B < 5% |
| False mastery, lasting status including due skills | 0.825 [0.708, 0.939] | 0.810 [0.591, 1.000] | 0.773 [0.560, 0.950] | reported |
| Share of turns on a skill the learner already knew | 0.154 [0.059, 0.254] | 0.081 [0.013, 0.178] | 0.145 [0.054, 0.258] | reported |
| Share of turns that were review | 0.101 [0.092, 0.110] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | n/a | n/a | n/a |  |
| mastery-v1: Brier score vs the hidden state | 0.225 [0.201, 0.250] | 0.203 [0.170, 0.234] | 0.256 [0.240, 0.274] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.546 [0.503, 0.578] | 0.587 [0.539, 0.624] | 0.600 [0.554, 0.641] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 0.500 [0.000, 0.667] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] |  |

### Non-BKT learners: ar-l1

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.283 [0.239, 0.337] | 0.264 [0.226, 0.317] | 0.257 [0.217, 0.312] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | n/a | n/a | n/a | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.186 [0.145, 0.235] | 0.190 [0.160, 0.217] | 0.195 [0.161, 0.230] | reported |
| Next-answer AUC | 0.595 [0.532, 0.658] | 0.602 [0.551, 0.656] | 0.589 [0.529, 0.642] | B ≥ 0.75 |
| Turns per newly mastered skill | 50.000 [30.233, 108.333] | 92.857 [52.000, 325.000] | 216.667 [86.667, 1300.000] | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.388 [0.319, 0.462] | 0.341 [0.295, 0.396] | 0.312 [0.263, 0.377] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.630 [0.385, 0.815] | 0.645 [0.429, 0.905] | 0.765 [0.550, 1.000] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.638 [0.596, 0.682] | 0.662 [0.621, 0.704] | 0.649 [0.622, 0.687] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 0.737 [0.467, 0.923] | 0.645 [0.429, 0.905] | 0.786 [0.600, 1.000] | B < 5% |
| False mastery, lasting status including due skills | 0.789 [0.645, 0.920] | 0.686 [0.475, 0.920] | 0.840 [0.667, 1.000] | reported |
| Share of turns on a skill the learner already knew | 0.177 [0.075, 0.299] | 0.161 [0.036, 0.295] | 0.113 [0.029, 0.245] | reported |
| Share of turns that were review | 0.095 [0.087, 0.105] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | n/a | n/a | n/a |  |
| mastery-v1: Brier score vs the hidden state | 0.243 [0.223, 0.264] | 0.232 [0.210, 0.254] | 0.256 [0.243, 0.271] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.538 [0.484, 0.599] | 0.550 [0.515, 0.590] | 0.542 [0.469, 0.615] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 0.750 [0.500, 1.000] | 1.000 [0.000, 1.000] | 0.000 [0.000, 0.000] |  |

### Non-BKT learners: math

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.197 [0.145, 0.261] | 0.179 [0.131, 0.240] | 0.183 [0.134, 0.244] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | n/a | n/a | n/a | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.218 [0.189, 0.248] | 0.321 [0.269, 0.382] | 0.201 [0.169, 0.246] | reported |
| Next-answer AUC | 0.587 [0.566, 0.605] | 0.528 [0.488, 0.553] | 0.601 [0.557, 0.636] | B ≥ 0.75 |
| Turns per newly mastered skill | 100.000 [48.148, 433.333] | n/a | 56.522 [36.111, 118.182] | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.284 [0.211, 0.367] | 0.217 [0.169, 0.277] | 0.229 [0.173, 0.291] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.917 [0.727, 1.000] | 1.000 [1.000, 1.000] | 0.800 [0.500, 1.000] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.577 [0.536, 0.614] | 0.482 [0.435, 0.537] | 0.602 [0.579, 0.623] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 0.950 [0.826, 1.000] | 1.000 [1.000, 1.000] | 1.000 [1.000, 1.000] | B < 5% |
| False mastery, lasting status including due skills | 0.854 [0.727, 0.958] | 1.000 [1.000, 1.000] | 0.722 [0.474, 1.000] | reported |
| Share of turns on a skill the learner already knew | 0.089 [0.042, 0.152] | 0.000 [0.000, 0.000] | 0.108 [0.040, 0.192] | reported |
| Share of turns that were review | 0.117 [0.108, 0.127] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | n/a | n/a | n/a |  |
| mastery-v1: Brier score vs the hidden state | 0.251 [0.239, 0.265] | 0.211 [0.180, 0.245] | 0.274 [0.256, 0.293] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.516 [0.489, 0.529] | 0.548 [0.516, 0.567] | 0.551 [0.504, 0.584] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] |  |

### Non-BKT learners: sci-physics

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.277 [0.211, 0.344] | 0.266 [0.199, 0.331] | 0.265 [0.197, 0.330] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | n/a | n/a | n/a | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.191 [0.156, 0.228] | 0.317 [0.248, 0.371] | 0.169 [0.137, 0.206] | reported |
| Next-answer AUC | 0.599 [0.567, 0.629] | 0.562 [0.528, 0.592] | 0.599 [0.563, 0.638] | B ≥ 0.75 |
| Turns per newly mastered skill | 68.421 [41.935, 130.000] | 260.000 [130.000, 650.000] | 92.857 [61.905, 185.714] | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.364 [0.289, 0.446] | 0.314 [0.243, 0.384] | 0.305 [0.232, 0.379] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.579 [0.353, 0.824] | 0.765 [0.588, 0.938] | 0.667 [0.286, 1.000] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.619 [0.565, 0.679] | 0.578 [0.532, 0.632] | 0.626 [0.583, 0.672] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 0.667 [0.417, 1.000] | 0.750 [0.563, 0.938] | 0.667 [0.000, 1.000] | B < 5% |
| False mastery, lasting status including due skills | 0.840 [0.745, 0.935] | 0.750 [0.563, 0.938] | 0.765 [0.611, 1.000] | reported |
| Share of turns on a skill the learner already knew | 0.139 [0.052, 0.262] | 0.036 [0.003, 0.081] | 0.115 [0.040, 0.225] | reported |
| Share of turns that were review | 0.118 [0.109, 0.128] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | n/a | n/a | n/a |  |
| mastery-v1: Brier score vs the hidden state | 0.223 [0.198, 0.251] | 0.215 [0.196, 0.237] | 0.262 [0.235, 0.283] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.559 [0.495, 0.600] | 0.551 [0.516, 0.580] | 0.593 [0.549, 0.623] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 0.800 [0.500, 1.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] |  |

## Notes

- Recovery error is measured against an oracle BKT that knows each learner's true parameters and sees the same evidence (owner change 1); it also knows the explanations happened. ENARA learns only from answers in Phase 1, so part of the gap is the explanations it does not see.
- PRIMARY outcome: expected unaided correctness over ALL the subject's skills at +30 days after the last session, with the same turns in every condition. A "B beats" check passes only when the 95% intervals do not overlap (a tie is a tie).
- Spacing effect ON: a successful unaided recall of a known skill at or after its due time lengthens its hidden half-life by 1.5×.
- mastery-v1 is scored on the same answers as BKT (its estimate as P; its "mastered" status for false mastery).
- Turns per newly mastered skill: all turns divided by the skills that were not known at the start and were known at the end (lower is better).
- Language-error routing: n/a until Phase 2.