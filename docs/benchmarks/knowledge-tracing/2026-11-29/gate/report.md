# Knowledge tracing Phase 1 gate run (2026-11-29)

- **Gate (BKT learners, overall): NOT PASSED**
  - pass: Recovery error (B) < 0.1 (0.075)
  - FAIL: Next-answer AUC (B) >= 0.75 (0.746)
  - pass: False mastery (B) < 5% (0.035)
  - FAIL: Turns per newly mastered skill: B < A0 and B < A1 (B 15.842, A0 15.385, A1 13.873)
  - pass: Retention +7 days: B > A0 and B > A1 (B 0.281, A0 0.269, A1 0.272)
  - pass: Retention +30 days: B > A0 and B > A1 (B 0.227, A0 0.225, A1 0.225)
  - pass: Next-item correctness: B > A0 and B > A1 (B 0.576, A0 0.439, A1 0.513)
- Learners: 160 BKT + 40 non-BKT in all (settings: 40 + 10 per subject); subjects ar-l1, en-efl, math, sci-physics; 5 sessions (days 0, 1, 3, 6, 10) × 6 turns; seed 1.
- Tutor model: deepseek-ai/DeepSeek-V4.1-Flash-1017 in every condition. Learner voice: templates (no Anthropic key was given). Hidden learning from explanations: T_explain = 0.3 × T.
- Calls: tutor/grader model 31955 (open-answer grades 1897), voice 0 (≈ $0); failures 2; errors 0; 45 min. Model calls whose tutor context carried the knowledge-tracing plan (B only): 6024.

## BKT learners, overall (95% bootstrap intervals over learners)

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Mastery recovery error (|ENARA P - oracle P|) | 0.075 [0.070, 0.081] | 0.085 [0.080, 0.090] | 0.069 [0.064, 0.075] | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.137 [0.128, 0.145] | 0.140 [0.131, 0.150] | 0.123 [0.115, 0.130] | reported |
| Next-answer AUC | 0.746 [0.730, 0.760] | 0.721 [0.705, 0.738] | 0.762 [0.747, 0.776] | B ≥ 0.75 |
| Turns per newly mastered skill | 15.842 [14.590, 17.204] | 15.385 [13.873, 17.266] | 13.873 [12.500, 15.434] | B < A0, A1 |
| Retention at +7 days (expected unaided correctness) | 0.281 [0.264, 0.299] | 0.269 [0.252, 0.289] | 0.272 [0.255, 0.289] | B > A0, A1 |
| Retention at +30 days | 0.227 [0.213, 0.242] | 0.225 [0.210, 0.240] | 0.225 [0.210, 0.240] | B > A0, A1 |
| False mastery (ENARA mastered, hidden not) | 0.035 [0.012, 0.065] | 0.025 [0.000, 0.054] | 0.000 [0.000, 0.000] | B < 5% |
| Next-item correctness after help (unaided) | 0.576 [0.552, 0.599] | 0.439 [0.418, 0.461] | 0.513 [0.495, 0.532] | B > A0, A1 |

## BKT learners: ar-l1

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Mastery recovery error (|ENARA P - oracle P|) | 0.068 [0.059, 0.076] | 0.086 [0.077, 0.096] | 0.065 [0.057, 0.075] | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.122 [0.111, 0.132] | 0.139 [0.122, 0.157] | 0.115 [0.103, 0.129] | reported |
| Next-answer AUC | 0.752 [0.725, 0.777] | 0.724 [0.694, 0.755] | 0.762 [0.733, 0.795] | B ≥ 0.75 |
| Turns per newly mastered skill | 16.216 [14.118, 19.048] | 12.371 [10.714, 14.815] | 13.187 [11.215, 15.789] | B < A0, A1 |
| Retention at +7 days (expected unaided correctness) | 0.290 [0.260, 0.319] | 0.301 [0.266, 0.337] | 0.282 [0.253, 0.311] | B > A0, A1 |
| Retention at +30 days | 0.244 [0.215, 0.274] | 0.248 [0.217, 0.280] | 0.241 [0.210, 0.270] | B > A0, A1 |
| False mastery (ENARA mastered, hidden not) | 0.014 [0.000, 0.047] | 0.025 [0.000, 0.083] | 0.000 [0.000, 0.000] | B < 5% |
| Next-item correctness after help (unaided) | 0.607 [0.568, 0.643] | 0.483 [0.441, 0.523] | 0.520 [0.477, 0.560] | B > A0, A1 |

## BKT learners: en-efl

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Mastery recovery error (|ENARA P - oracle P|) | 0.069 [0.060, 0.079] | 0.086 [0.077, 0.096] | 0.078 [0.066, 0.089] | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.141 [0.121, 0.160] | 0.139 [0.122, 0.156] | 0.146 [0.130, 0.164] | reported |
| Next-answer AUC | 0.725 [0.694, 0.755] | 0.705 [0.669, 0.744] | 0.716 [0.673, 0.755] | B ≥ 0.75 |
| Turns per newly mastered skill | 14.815 [12.903, 17.391] | 17.391 [13.483, 22.642] | 12.903 [10.909, 15.584] | B < A0, A1 |
| Retention at +7 days (expected unaided correctness) | 0.305 [0.271, 0.335] | 0.279 [0.242, 0.316] | 0.293 [0.259, 0.330] | B > A0, A1 |
| Retention at +30 days | 0.243 [0.216, 0.267] | 0.235 [0.210, 0.262] | 0.239 [0.213, 0.267] | B > A0, A1 |
| False mastery (ENARA mastered, hidden not) | 0.042 [0.000, 0.108] | 0.061 [0.000, 0.152] | 0.000 [0.000, 0.000] | B < 5% |
| Next-item correctness after help (unaided) | 0.632 [0.584, 0.677] | 0.481 [0.435, 0.528] | 0.536 [0.505, 0.566] | B > A0, A1 |

## BKT learners: math

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Mastery recovery error (|ENARA P - oracle P|) | 0.085 [0.073, 0.098] | 0.087 [0.078, 0.097] | 0.064 [0.055, 0.073] | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.140 [0.126, 0.154] | 0.145 [0.123, 0.165] | 0.108 [0.093, 0.123] | reported |
| Next-answer AUC | 0.730 [0.696, 0.758] | 0.706 [0.676, 0.736] | 0.771 [0.746, 0.796] | B ≥ 0.75 |
| Turns per newly mastered skill | 17.391 [14.815, 21.053] | 15.584 [12.245, 21.429] | 16.667 [13.793, 21.053] | B < A0, A1 |
| Retention at +7 days (expected unaided correctness) | 0.257 [0.220, 0.294] | 0.260 [0.215, 0.301] | 0.251 [0.214, 0.287] | B > A0, A1 |
| Retention at +30 days | 0.214 [0.179, 0.246] | 0.218 [0.182, 0.251] | 0.214 [0.179, 0.248] | B > A0, A1 |
| False mastery (ENARA mastered, hidden not) | 0.093 [0.000, 0.200] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | B < 5% |
| Next-item correctness after help (unaided) | 0.509 [0.464, 0.557] | 0.383 [0.336, 0.421] | 0.492 [0.443, 0.530] | B > A0, A1 |

## BKT learners: sci-physics

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Mastery recovery error (|ENARA P - oracle P|) | 0.080 [0.067, 0.092] | 0.080 [0.071, 0.090] | 0.070 [0.060, 0.081] | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.144 [0.127, 0.165] | 0.136 [0.120, 0.151] | 0.122 [0.107, 0.138] | reported |
| Next-answer AUC | 0.767 [0.737, 0.794] | 0.742 [0.711, 0.777] | 0.801 [0.773, 0.827] | B ≥ 0.75 |
| Turns per newly mastered skill | 15.190 [13.043, 17.910] | 17.391 [14.286, 22.222] | 13.333 [11.215, 16.216] | B < A0, A1 |
| Retention at +7 days (expected unaided correctness) | 0.271 [0.241, 0.301] | 0.238 [0.208, 0.271] | 0.261 [0.230, 0.290] | B > A0, A1 |
| Retention at +30 days | 0.209 [0.182, 0.238] | 0.200 [0.174, 0.229] | 0.206 [0.181, 0.233] | B > A0, A1 |
| False mastery (ENARA mastered, hidden not) | 0.014 [0.000, 0.045] | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] | B < 5% |
| Next-item correctness after help (unaided) | 0.555 [0.509, 0.593] | 0.408 [0.369, 0.446] | 0.506 [0.458, 0.545] | B > A0, A1 |

## Non-BKT learners (slow continuous learning), overall

Recovery error is n/a for them (no true BKT parameters). Their hidden 0/1 state for the Brier score is mastery ≥ 0.5; "mastered" is ≥ 0.8.

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Mastery recovery error (|ENARA P - oracle P|) | n/a | n/a | n/a | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.211 [0.193, 0.229] | 0.217 [0.195, 0.240] | 0.236 [0.211, 0.258] | reported |
| Next-answer AUC | 0.597 [0.564, 0.628] | 0.641 [0.615, 0.666] | 0.618 [0.588, 0.653] | B ≥ 0.75 |
| Turns per newly mastered skill | 35.294 [26.667, 52.174] | 150.000 [66.667, 600.000] | 35.294 [26.667, 52.174] | B < A0, A1 |
| Retention at +7 days (expected unaided correctness) | 0.263 [0.231, 0.294] | 0.276 [0.240, 0.309] | 0.253 [0.218, 0.284] | B > A0, A1 |
| Retention at +30 days | 0.224 [0.193, 0.253] | 0.228 [0.196, 0.258] | 0.221 [0.190, 0.251] | B > A0, A1 |
| False mastery (ENARA mastered, hidden not) | 0.667 [0.542, 0.806] | 0.840 [0.667, 1.000] | 0.762 [0.583, 0.917] | B < 5% |
| Next-item correctness after help (unaided) | 0.632 [0.606, 0.655] | 0.479 [0.439, 0.518] | 0.558 [0.528, 0.589] | B > A0, A1 |

### Non-BKT learners: ar-l1

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Mastery recovery error (|ENARA P - oracle P|) | n/a | n/a | n/a | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.200 [0.176, 0.225] | 0.210 [0.165, 0.257] | 0.199 [0.155, 0.244] | reported |
| Next-answer AUC | 0.576 [0.505, 0.637] | 0.620 [0.565, 0.678] | 0.637 [0.556, 0.701] | B ≥ 0.75 |
| Turns per newly mastered skill | 60.000 [33.333, 150.000] | n/a | 50.000 [27.273, 150.000] | B < A0, A1 |
| Retention at +7 days (expected unaided correctness) | 0.231 [0.176, 0.285] | 0.237 [0.179, 0.294] | 0.217 [0.166, 0.268] | B > A0, A1 |
| Retention at +30 days | 0.195 [0.145, 0.247] | 0.197 [0.147, 0.249] | 0.193 [0.144, 0.245] | B > A0, A1 |
| False mastery (ENARA mastered, hidden not) | 0.846 [0.583, 1.000] | 1.000 [0.000, 1.000] | 0.800 [0.333, 1.000] | B < 5% |
| Next-item correctness after help (unaided) | 0.623 [0.587, 0.660] | 0.413 [0.360, 0.480] | 0.517 [0.460, 0.560] | B > A0, A1 |

### Non-BKT learners: en-efl

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Mastery recovery error (|ENARA P - oracle P|) | n/a | n/a | n/a | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.168 [0.133, 0.198] | 0.197 [0.155, 0.249] | 0.232 [0.184, 0.282] | reported |
| Next-answer AUC | 0.560 [0.491, 0.642] | 0.673 [0.632, 0.714] | 0.596 [0.520, 0.680] | B ≥ 0.75 |
| Turns per newly mastered skill | 37.500 [20.000, 150.000] | 300.000 [100.000, 300.000] | 50.000 [33.333, 100.000] | B < A0, A1 |
| Retention at +7 days (expected unaided correctness) | 0.252 [0.188, 0.319] | 0.260 [0.189, 0.333] | 0.224 [0.166, 0.292] | B > A0, A1 |
| Retention at +30 days | 0.203 [0.139, 0.267] | 0.205 [0.142, 0.270] | 0.195 [0.139, 0.258] | B > A0, A1 |
| False mastery (ENARA mastered, hidden not) | 0.714 [0.478, 1.000] | 0.889 [0.571, 1.000] | 0.800 [0.429, 1.000] | B < 5% |
| Next-item correctness after help (unaided) | 0.687 [0.640, 0.733] | 0.523 [0.450, 0.590] | 0.617 [0.570, 0.653] | B > A0, A1 |

### Non-BKT learners: math

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Mastery recovery error (|ENARA P - oracle P|) | n/a | n/a | n/a | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.236 [0.198, 0.272] | 0.233 [0.187, 0.276] | 0.253 [0.203, 0.289] | reported |
| Next-answer AUC | 0.634 [0.578, 0.680] | 0.641 [0.570, 0.696] | 0.620 [0.583, 0.661] | B ≥ 0.75 |
| Turns per newly mastered skill | 25.000 [16.667, 42.857] | 150.000 [60.000, 300.000] | 27.273 [18.750, 50.000] | B < A0, A1 |
| Retention at +7 days (expected unaided correctness) | 0.277 [0.208, 0.341] | 0.295 [0.220, 0.365] | 0.275 [0.205, 0.333] | B > A0, A1 |
| Retention at +30 days | 0.240 [0.173, 0.303] | 0.245 [0.176, 0.310] | 0.239 [0.177, 0.296] | B > A0, A1 |
| False mastery (ENARA mastered, hidden not) | 0.526 [0.313, 0.737] | 1.000 [1.000, 1.000] | 0.800 [0.400, 1.000] | B < 5% |
| Next-item correctness after help (unaided) | 0.603 [0.550, 0.657] | 0.497 [0.403, 0.583] | 0.540 [0.463, 0.590] | B > A0, A1 |

### Non-BKT learners: sci-physics

| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |
|---|---|---|---|---|
| Mastery recovery error (|ENARA P - oracle P|) | n/a | n/a | n/a | B < 0.1 |
| Brier score of P(L) vs the hidden state | 0.240 [0.202, 0.280] | 0.227 [0.179, 0.287] | 0.258 [0.211, 0.303] | reported |
| Next-answer AUC | 0.598 [0.549, 0.649] | 0.639 [0.599, 0.672] | 0.620 [0.568, 0.673] | B ≥ 0.75 |
| Turns per newly mastered skill | 33.333 [20.000, 75.000] | 60.000 [21.429, 300.000] | 27.273 [14.286, 100.000] | B < A0, A1 |
| Retention at +7 days (expected unaided correctness) | 0.293 [0.224, 0.375] | 0.312 [0.238, 0.395] | 0.295 [0.223, 0.380] | B > A0, A1 |
| Retention at +30 days | 0.256 [0.191, 0.331] | 0.263 [0.197, 0.341] | 0.258 [0.195, 0.334] | B > A0, A1 |
| False mastery (ENARA mastered, hidden not) | 0.625 [0.316, 0.944] | 0.500 [0.000, 1.000] | 0.667 [0.250, 1.000] | B < 5% |
| Next-item correctness after help (unaided) | 0.613 [0.567, 0.670] | 0.483 [0.427, 0.550] | 0.560 [0.503, 0.623] | B > A0, A1 |

## Notes

- Recovery error is measured against an oracle BKT that knows each learner's true parameters and sees the same evidence (owner change 1); it also knows the explanations happened. ENARA learns only from answers in Phase 1, so part of the gap is the explanations it does not see.
- Retention is the expected unaided free-response correctness over the subject's skills, +7 and +30 days after the last session. Hidden half-lives do not change with review (no built-in spacing effect), so the simulation does not flatter review.
- Turns per newly mastered skill: all turns divided by the skills that were not known at the start and were known at the end (lower is better).
- Language-error routing: n/a until Phase 2.