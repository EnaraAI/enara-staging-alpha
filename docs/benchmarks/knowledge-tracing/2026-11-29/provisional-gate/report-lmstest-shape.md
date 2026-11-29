# Knowledge tracing gate run (2026-11-29) (FAKE: canned tutor replies): variant v4-twoday + {"prereqEvidencedOnly":true,"reviewLine":0.9}, default H 7 days, spacing effect on, seed 3

- **Gate (BKT learners, overall): NOT PASSED**
  - FAIL: PRIMARY: unaided correctness over all skills at +30 days: B above A0 and A1, intervals apart (B 0.228, A0 0.225, A1 0.228 (better, but the intervals overlap: a tie))
  - FAIL: Recovery error (B) < 0.1 (0.104)
  - FAIL: Next-answer AUC (B) >= 0.75 (0.596)
  - pass: False mastery, lasting status (B) < 5% (0.000)
  - FAIL: Turns per newly mastered skill: B below A0 and A1, intervals apart (B 12.698, A0 15.238, A1 9.195)
  - FAIL: Retention +7 days: B above A0 and A1, intervals apart (B 0.243, A0 0.235, A1 0.243 (better, but the intervals overlap: a tie))
  - pass: Next-item correctness: B above A0 and A1, intervals apart (B 0.537, A0 0.435, A1 0.457)
- Turns on a skill the learner already knew: B 42.3%, A1 29.7%, A0 32% (BKT learners). Review turns in B: 0%.
- Per-learner forgetting factor in B (BKT learners; 1 = off or no reviews yet): mean 1.00 for fast forgetters (true H 3-5 days, n 60), 1.00 for middle (7-11, n 54), 1.00 for slow (15-25, n 46).
- Skills wrongly called mastered (lasting status, all learners): A0:ar-l1.singular-dual-plural ×3, B:math.fractions-equivalent ×2, A0:sci-physics.distance-time-graphs ×2, B:sci-physics.distance-displacement ×2, B:en-efl.prepositions-time ×1, A1:ar-l1.mubtada-khabar-produce ×1, B:ar-l1.mubtada-khabar-identify ×1, A1:math.fractions-equivalent ×1, A0:sci-physics.forces-push-pull ×1, B:sci-physics.forces-push-pull ×1. By P ≥ 0.95 now: A0:ar-l1.singular-dual-plural ×3, A0:ar-l1.kana-sisters ×1, A1:ar-l1.mubtada-khabar-produce ×1, A1:math.fractions-equivalent ×1, B:math.fractions-equivalent ×1, B:sci-physics.distance-displacement ×1, B:sci-physics.forces-push-pull ×1.
- Learners: 160 BKT + 40 non-BKT in all (settings: 40 + 10 per subject); subjects en-efl, ar-l1, math, sci-physics; 5 sessions (days 0, 7, 14, 21, 28) × 2 turns; seed 3.
- Tutor model: deepseek-ai/DeepSeek-V4.1-Flash-1017 in every condition. Learner voice: templates (fake run). Hidden learning from explanations: T_explain = 0.3 × T.
- Calls: tutor/grader model 10319 (open-answer grades 319), voice 0 (≈ $0); failures 0; errors 0; 10 min. Model calls whose tutor context carried the knowledge-tracing plan (B only): 2000.

## BKT learners, overall (95% bootstrap intervals over learners)

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.228 [0.212, 0.243] | 0.225 [0.209, 0.240] | 0.228 [0.212, 0.243] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | 0.104 [0.096, 0.112] | 0.111 [0.101, 0.122] | 0.128 [0.117, 0.140] | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.189 [0.177, 0.201] | 0.158 [0.142, 0.171] | 0.192 [0.176, 0.205] | reported |
| Next-answer AUC | 0.596 [0.570, 0.618] | 0.681 [0.654, 0.703] | 0.597 [0.568, 0.624] | B ≥ 0.75 |
| Turns per newly mastered skill | 12.698 [11.111, 15.094] | 15.238 [13.115, 18.182] | 9.195 [8.205, 10.458] | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.243 [0.226, 0.260] | 0.235 [0.219, 0.251] | 0.243 [0.226, 0.259] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.000 [0.000, 0.000] | 0.059 [0.000, 0.208] | 0.000 [0.000, 0.000] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.537 [0.510, 0.564] | 0.435 [0.407, 0.465] | 0.457 [0.438, 0.477] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 0.000 [0.000, 0.000] | 0.034 [0.000, 0.097] | 0.000 [0.000, 0.000] | B < 5% |
| False mastery, lasting status including due skills | 0.047 [0.015, 0.083] | 0.030 [0.000, 0.086] | 0.000 [0.000, 0.000] | reported |
| Share of turns on a skill the learner already knew | 0.423 [0.388, 0.460] | 0.320 [0.282, 0.359] | 0.297 [0.271, 0.324] | reported |
| Share of turns that were review | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | 0.195 [0.185, 0.204] | 0.153 [0.145, 0.162] | 0.179 [0.168, 0.189] |  |
| mastery-v1: Brier score vs the hidden state | 0.205 [0.192, 0.217] | 0.176 [0.164, 0.188] | 0.202 [0.191, 0.212] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.582 [0.552, 0.612] | 0.599 [0.560, 0.636] | 0.550 [0.517, 0.580] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 0.000 [0.000, 0.000] | 0.043 [0.000, 0.125] | 0.000 [0.000, 0.000] |  |

## BKT learners: en-efl

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.243 [0.206, 0.283] | 0.243 [0.207, 0.281] | 0.241 [0.206, 0.278] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | 0.091 [0.081, 0.100] | 0.099 [0.083, 0.117] | 0.129 [0.108, 0.151] | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.177 [0.155, 0.199] | 0.152 [0.123, 0.182] | 0.192 [0.157, 0.228] | reported |
| Next-answer AUC | 0.610 [0.563, 0.659] | 0.707 [0.651, 0.749] | 0.600 [0.556, 0.650] | B ≥ 0.75 |
| Turns per newly mastered skill | 15.385 [11.111, 23.529] | 16.000 [12.500, 25.000] | 10.256 [7.692, 14.815] | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.258 [0.218, 0.298] | 0.256 [0.215, 0.296] | 0.254 [0.216, 0.296] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.550 [0.495, 0.613] | 0.468 [0.400, 0.527] | 0.482 [0.438, 0.527] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | B < 5% |
| False mastery, lasting status including due skills | 0.037 [0.000, 0.130] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| Share of turns on a skill the learner already knew | 0.470 [0.380, 0.557] | 0.388 [0.295, 0.472] | 0.328 [0.273, 0.380] | reported |
| Share of turns that were review | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | 0.203 [0.184, 0.221] | 0.149 [0.137, 0.164] | 0.186 [0.169, 0.205] |  |
| mastery-v1: Brier score vs the hidden state | 0.191 [0.160, 0.217] | 0.164 [0.139, 0.187] | 0.209 [0.186, 0.230] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.604 [0.533, 0.661] | 0.621 [0.542, 0.684] | 0.551 [0.505, 0.596] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] |  |

## BKT learners: ar-l1

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.210 [0.180, 0.242] | 0.211 [0.180, 0.243] | 0.212 [0.182, 0.244] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | 0.084 [0.073, 0.095] | 0.076 [0.068, 0.086] | 0.095 [0.078, 0.113] | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.196 [0.172, 0.220] | 0.151 [0.128, 0.175] | 0.181 [0.160, 0.203] | reported |
| Next-answer AUC | 0.584 [0.519, 0.643] | 0.699 [0.646, 0.747] | 0.593 [0.533, 0.654] | B ≥ 0.75 |
| Turns per newly mastered skill | 12.500 [9.756, 16.667] | 14.286 [10.811, 21.053] | 9.756 [7.692, 12.903] | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.225 [0.193, 0.256] | 0.221 [0.191, 0.254] | 0.227 [0.196, 0.262] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.000 [0.000, 0.000] | 0.077 [0.000, 0.273] | 0.000 [0.000, 0.000] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.540 [0.492, 0.590] | 0.405 [0.347, 0.465] | 0.458 [0.422, 0.497] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | B < 5% |
| False mastery, lasting status including due skills | 0.100 [0.000, 0.238] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| Share of turns on a skill the learner already knew | 0.370 [0.295, 0.448] | 0.297 [0.235, 0.370] | 0.268 [0.217, 0.318] | reported |
| Share of turns that were review | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | 0.183 [0.163, 0.199] | 0.157 [0.141, 0.173] | 0.172 [0.154, 0.189] |  |
| mastery-v1: Brier score vs the hidden state | 0.209 [0.188, 0.231] | 0.180 [0.154, 0.208] | 0.190 [0.172, 0.211] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.599 [0.536, 0.662] | 0.612 [0.529, 0.691] | 0.558 [0.492, 0.616] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] |  |

## BKT learners: math

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.221 [0.187, 0.254] | 0.215 [0.181, 0.248] | 0.220 [0.187, 0.253] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | 0.112 [0.097, 0.128] | 0.166 [0.136, 0.192] | 0.134 [0.114, 0.155] | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.174 [0.156, 0.196] | 0.171 [0.131, 0.212] | 0.165 [0.139, 0.192] | reported |
| Next-answer AUC | 0.586 [0.527, 0.653] | 0.690 [0.640, 0.736] | 0.595 [0.530, 0.655] | B ≥ 0.75 |
| Turns per newly mastered skill | 10.811 [8.889, 13.793] | 14.815 [10.811, 22.222] | 8.889 [7.273, 11.429] | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.240 [0.206, 0.275] | 0.226 [0.192, 0.261] | 0.237 [0.202, 0.272] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.547 [0.492, 0.608] | 0.415 [0.355, 0.470] | 0.438 [0.398, 0.475] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | B < 5% |
| False mastery, lasting status including due skills | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| Share of turns on a skill the learner already knew | 0.443 [0.370, 0.510] | 0.290 [0.223, 0.355] | 0.273 [0.212, 0.330] | reported |
| Share of turns that were review | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | 0.194 [0.174, 0.216] | 0.167 [0.148, 0.185] | 0.190 [0.170, 0.209] |  |
| mastery-v1: Brier score vs the hidden state | 0.202 [0.179, 0.226] | 0.173 [0.151, 0.200] | 0.195 [0.170, 0.219] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.584 [0.501, 0.644] | 0.602 [0.516, 0.673] | 0.591 [0.530, 0.642] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] |  |

## BKT learners: sci-physics

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.237 [0.204, 0.273] | 0.232 [0.200, 0.268] | 0.238 [0.205, 0.275] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | 0.129 [0.109, 0.151] | 0.103 [0.089, 0.118] | 0.155 [0.131, 0.180] | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.210 [0.188, 0.233] | 0.157 [0.134, 0.180] | 0.229 [0.192, 0.263] | reported |
| Next-answer AUC | 0.597 [0.560, 0.628] | 0.641 [0.593, 0.691] | 0.603 [0.555, 0.646] | B ≥ 0.75 |
| Turns per newly mastered skill | 12.903 [10.000, 18.182] | 16.000 [11.429, 25.000] | 8.163 [6.154, 11.111] | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.251 [0.217, 0.288] | 0.237 [0.203, 0.274] | 0.254 [0.220, 0.293] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.510 [0.458, 0.560] | 0.453 [0.395, 0.510] | 0.450 [0.410, 0.492] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 0.000 [0.000, 0.000] | 0.125 [0.000, 0.333] | 0.000 [0.000, 0.000] | B < 5% |
| False mastery, lasting status including due skills | 0.063 [0.000, 0.152] | 0.125 [0.000, 0.333] | 0.000 [0.000, 0.000] | reported |
| Share of turns on a skill the learner already knew | 0.410 [0.338, 0.490] | 0.305 [0.223, 0.383] | 0.320 [0.270, 0.367] | reported |
| Share of turns that were review | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | 0.199 [0.185, 0.215] | 0.141 [0.125, 0.160] | 0.167 [0.148, 0.187] |  |
| mastery-v1: Brier score vs the hidden state | 0.216 [0.189, 0.245] | 0.186 [0.164, 0.210] | 0.212 [0.188, 0.239] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.541 [0.478, 0.588] | 0.552 [0.475, 0.621] | 0.481 [0.401, 0.553] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 0.000 [0.000, 0.000] | 0.167 [0.000, 0.385] | 0.000 [0.000, 0.000] |  |

## Non-BKT learners (slow continuous learning), overall

Recovery error is n/a for them (no true BKT parameters). Their hidden 0/1 state for the Brier score is mastery ≥ 0.5; "mastered" is ≥ 0.8.

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.210 [0.179, 0.241] | 0.209 [0.178, 0.239] | 0.209 [0.178, 0.240] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | n/a | n/a | n/a | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.251 [0.221, 0.283] | 0.174 [0.131, 0.220] | 0.220 [0.188, 0.257] | reported |
| Next-answer AUC | 0.555 [0.499, 0.605] | 0.640 [0.573, 0.707] | 0.576 [0.516, 0.632] | B ≥ 0.75 |
| Turns per newly mastered skill | 400.000 [100.000, 400.000] | n/a | n/a | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.224 [0.192, 0.255] | 0.218 [0.186, 0.250] | 0.219 [0.189, 0.251] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 1.000 [0.000, 1.000] | 1.000 [0.000, 1.000] | 1.000 [0.000, 1.000] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.502 [0.458, 0.550] | 0.393 [0.338, 0.450] | 0.455 [0.420, 0.495] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 1.000 [1.000, 1.000] | 1.000 [1.000, 1.000] | 1.000 [0.000, 1.000] | B < 5% |
| False mastery, lasting status including due skills | 0.964 [0.889, 1.000] | 1.000 [1.000, 1.000] | 1.000 [1.000, 1.000] | reported |
| Share of turns on a skill the learner already knew | 0.003 [0.000, 0.007] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| Share of turns that were review | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | n/a | n/a | n/a |  |
| mastery-v1: Brier score vs the hidden state | 0.249 [0.221, 0.279] | 0.213 [0.183, 0.242] | 0.238 [0.204, 0.271] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.501 [0.436, 0.564] | 0.513 [0.442, 0.581] | 0.570 [0.505, 0.625] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 0.500 [0.000, 1.000] | 1.000 [0.000, 1.000] | 0.000 [0.000, 0.000] |  |

### Non-BKT learners: en-efl

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.179 [0.111, 0.248] | 0.178 [0.110, 0.249] | 0.178 [0.110, 0.248] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | n/a | n/a | n/a | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.277 [0.204, 0.337] | 0.172 [0.099, 0.229] | 0.209 [0.154, 0.261] | reported |
| Next-answer AUC | 0.489 [0.340, 0.617] | 0.586 [0.449, 0.745] | 0.527 [0.384, 0.683] | B ≥ 0.75 |
| Turns per newly mastered skill | 100.000 [33.333, 100.000] | n/a | n/a | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.194 [0.127, 0.267] | 0.191 [0.123, 0.266] | 0.191 [0.124, 0.263] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.520 [0.410, 0.620] | 0.410 [0.300, 0.540] | 0.480 [0.410, 0.560] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 1.000 [0.000, 1.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | B < 5% |
| False mastery, lasting status including due skills | 0.833 [0.400, 1.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| Share of turns on a skill the learner already knew | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| Share of turns that were review | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | n/a | n/a | n/a |  |
| mastery-v1: Brier score vs the hidden state | 0.235 [0.191, 0.277] | 0.179 [0.132, 0.224] | 0.250 [0.190, 0.319] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.491 [0.334, 0.607] | 0.581 [0.419, 0.678] | 0.586 [0.493, 0.661] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 0.000 [0.000, 0.000] | 1.000 [0.000, 1.000] | 0.000 [0.000, 0.000] |  |

### Non-BKT learners: ar-l1

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.235 [0.194, 0.284] | 0.233 [0.192, 0.282] | 0.232 [0.193, 0.281] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | n/a | n/a | n/a | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.261 [0.207, 0.330] | 0.257 [0.183, 0.357] | 0.277 [0.205, 0.366] | reported |
| Next-answer AUC | 0.524 [0.450, 0.599] | 0.757 [0.705, 0.825] | 0.611 [0.517, 0.688] | B ≥ 0.75 |
| Turns per newly mastered skill | n/a | n/a | n/a | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.250 [0.211, 0.300] | 0.245 [0.206, 0.292] | 0.243 [0.205, 0.290] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 0.000 [0.000, 0.000] | 1.000 [0.000, 1.000] | 1.000 [0.000, 1.000] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.600 [0.550, 0.650] | 0.460 [0.380, 0.530] | 0.480 [0.440, 0.520] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 1.000 [0.000, 1.000] | 1.000 [0.000, 1.000] | 1.000 [0.000, 1.000] | B < 5% |
| False mastery, lasting status including due skills | 1.000 [1.000, 1.000] | 1.000 [0.000, 1.000] | 1.000 [0.000, 1.000] | reported |
| Share of turns on a skill the learner already knew | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| Share of turns that were review | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | n/a | n/a | n/a |  |
| mastery-v1: Brier score vs the hidden state | 0.258 [0.224, 0.306] | 0.271 [0.216, 0.323] | 0.265 [0.208, 0.334] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.447 [0.285, 0.561] | 0.417 [0.311, 0.538] | 0.614 [0.441, 0.727] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] |  |

### Non-BKT learners: math

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.170 [0.121, 0.228] | 0.167 [0.119, 0.227] | 0.169 [0.121, 0.228] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | n/a | n/a | n/a | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.220 [0.161, 0.276] | 0.037 [0.015, 0.063] | 0.155 [0.111, 0.202] | reported |
| Next-answer AUC | 0.622 [0.521, 0.714] | 0.534 [0.321, 0.703] | 0.589 [0.500, 0.680] | B ≥ 0.75 |
| Turns per newly mastered skill | n/a | n/a | n/a | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.181 [0.134, 0.240] | 0.172 [0.124, 0.230] | 0.177 [0.130, 0.235] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 1.000 [0.000, 1.000] | 0.000 [0.000, 0.000] | 1.000 [0.000, 1.000] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.430 [0.370, 0.480] | 0.270 [0.190, 0.350] | 0.410 [0.360, 0.460] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 1.000 [0.000, 1.000] | 0.000 [0.000, 0.000] | 1.000 [0.000, 1.000] | B < 5% |
| False mastery, lasting status including due skills | 1.000 [1.000, 1.000] | 0.000 [0.000, 0.000] | 1.000 [0.000, 1.000] | reported |
| Share of turns on a skill the learner already knew | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| Share of turns that were review | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | n/a | n/a | n/a |  |
| mastery-v1: Brier score vs the hidden state | 0.212 [0.161, 0.264] | 0.142 [0.097, 0.190] | 0.159 [0.122, 0.192] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.499 [0.354, 0.626] | 0.372 [0.236, 0.490] | 0.520 [0.412, 0.593] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] |  |

### Non-BKT learners: sci-physics

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Retention at +30 days | 0.257 [0.191, 0.317] | 0.256 [0.190, 0.316] | 0.257 [0.190, 0.317] | PRIMARY: B > A0, A1 (intervals apart) |
| Mastery recovery error (|ENARA P - oracle P|) | n/a | n/a | n/a | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.247 [0.201, 0.294] | 0.229 [0.159, 0.313] | 0.240 [0.172, 0.299] | reported |
| Next-answer AUC | 0.560 [0.451, 0.665] | 0.582 [0.480, 0.674] | 0.557 [0.463, 0.667] | B ≥ 0.75 |
| Turns per newly mastered skill | n/a | n/a | n/a | B < A0, A1 (apart) |
| Retention at +7 days (expected unaided correctness) | 0.269 [0.203, 0.329] | 0.265 [0.200, 0.325] | 0.267 [0.199, 0.329] | B > A0, A1 (apart) |
| False mastery (ENARA mastered, hidden not) | 1.000 [0.000, 1.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported (P ≥ 0.95 now) |
| Next-item correctness after help (unaided) | 0.460 [0.380, 0.560] | 0.430 [0.320, 0.530] | 0.450 [0.360, 0.560] | B > A0, A1 (apart) |
| False mastery, lasting status shown as mastered (not due) | 1.000 [1.000, 1.000] | 1.000 [0.000, 1.000] | 0.000 [0.000, 0.000] | B < 5% |
| False mastery, lasting status including due skills | 1.000 [1.000, 1.000] | 1.000 [0.000, 1.000] | 1.000 [0.000, 1.000] | reported |
| Share of turns on a skill the learner already knew | 0.010 [0.000, 0.030] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| Share of turns that were review | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | reported |
| mastery-v1: recovery error (|v1 estimate - oracle P|) | n/a | n/a | n/a |  |
| mastery-v1: Brier score vs the hidden state | 0.290 [0.231, 0.363] | 0.259 [0.208, 0.303] | 0.276 [0.210, 0.348] |  |
| mastery-v1: next-answer AUC (its estimate before the answer) | 0.468 [0.308, 0.582] | 0.543 [0.360, 0.716] | 0.581 [0.421, 0.722] |  |
| mastery-v1: false mastery (status "mastered", hidden not) | 1.000 [0.000, 1.000] | 1.000 [0.000, 1.000] | 0.000 [0.000, 0.000] |  |

## Notes

- Recovery error is measured against an oracle BKT that knows each learner's true parameters and sees the same evidence (owner change 1); it also knows the explanations happened. ENARA learns only from answers in Phase 1, so part of the gap is the explanations it does not see.
- PRIMARY outcome: expected unaided correctness over ALL the subject's skills at +30 days after the last session, with the same turns in every condition. A "B beats" check passes only when the 95% intervals do not overlap (a tie is a tie).
- Spacing effect ON: a successful unaided recall of a known skill at or after its due time lengthens its hidden half-life by 1.5×.
- mastery-v1 is scored on the same answers as BKT (its estimate as P; its "mastered" status for false mastery).
- Turns per newly mastered skill: all turns divided by the skills that were not known at the start and were known at the end (lower is better).
- Language-error routing: n/a until Phase 2.