# Tutor algorithms: how the pieces fit

Dec 18, 2026. An overview of the tutor's decision and prediction algorithms, with links to the detailed docs.

![How the tutor algorithms fit: knowledge tracing gives a predicted score and range, which feeds an early warning to the teacher and the bandit's p_hat; the bandit picks a method inside the rule guardrails and learns from the reward](algorithms-diagram.png)

The diagram's source is [algorithms-diagram.svg](algorithms-diagram.svg).

## The flow

**Teaching method, each soft decision (bandit, shadow mode):**
1. **Rules guardrails** decide the hard cases: teacher's method, weak prerequisite, review openers,
   misconception rows, switchMove, KT "stuck". Integrity rules (no open exam items, answer release
   after two tries, child limits) stay outside the bandit.
2. **Allowed methods** = the main methods that pass `usable()` and planner2's `allowedMain`.
3. **Thompson sampling pick** among the allowed methods.
4. **Tutor** teaches with the method.
5. **Reward** from the learner's next graded answers, now and at the next spaced review.
6. **Update** the method's counts for this learner and their cluster; back to step 3 next time.

**Prediction (switch `prediction`, built on lms-test, option (a) with the Eedi blend):** knowledge tracing (KT) per skill and outcome gives each learner a predicted
score with a range for the next assessment. It drives an **early warning** to the teacher (who is
heading below their target, and on which outcomes), and its expected chance of a right answer is the
bandit's **p_hat**.

**Panel link:** the floating tutor panel now carries the course and lesson (and a `course_fallback`
objective), so many more panel sessions reach a method decision. More decisions mean more data for
the bandit and more evidence for KT.

## The formulas in short

**Bandit** (Thompson sampling, Beta per method, shrunk toward similar learners):
- prior: (a0, b0) = (8, 2) for the rules' pick, (1, 2) for the other allowed methods
- cluster mean: m = (S_c + 1) / (S_c + F_c + 2)
- cluster weight: k = min(k0 * n0 / (n0 + n_learner), n_cluster), with k0 = n0 = 10
- alpha = a0 + k * m + S_learner;  beta = b0 + k * (1 - m) + F_learner
- pick: theta ~ Beta(alpha, beta) for each allowed method; take the largest theta
- reward: g = y - p_hat;  r = 0.6 * (1 + g_now)/2 + 0.4 * (1 + g_later)/2
- update: S += r, F += 1 - r (learner and cluster)

**Prediction** (`services/prediction/predictMath.ts`):
- skill level at date t: p_s(t) = l0 + (p_s - l0) * 2^(-(t - last)/H), range from
  Beta(p * m_s, (1 - p) * m_s), m_s = 2 + min(evidence, 20)
- outcome level: M_O = sum of w_Os * p_s(t) over the outcome's skills
- item (the Eedi blend, `EEDI_SIM_REPORT.md`): logit(q_i) = -0.72 + 0.44 logit(P_KT) + 0.93 logit(question right rate in
  the school) + 0.71 logit(learner's running right rate), P_KT = P(L)(1 - S) + (1 - P(L)) G; no skill = no KT term
- next assessment: expected score = sum of pts_i * q_i; 80% range = 10th-90th percentile of 2,000 simulated sittings

## What is live and what is planned

| Piece | Status |
|---|---|
| `panelContext` (panel gets course and lesson) | Live on lms-test |
| `methodBandit` shadow (logs only, students see no change) | In review, PR #399 |
| Score and outcome prediction, early warning (read-only teacher view, calibration log); score from boosted trees `pred-gbdt-v1` (trained offline on Eedi), the Eedi blend as fallback | Built behind `prediction` (lms-test), draft PR #403 |
| `outcomeMap` (objectives to NAFS outcomes, Q-matrix flags; maintenance routes only) | Live on lms-test (switch on) |
| Knowledge tracing | Live on lms-test: used in teaching in every school since 18 Dec 2026 (owner); was LT-SCHOOL-A and SA-RIYADH-DEMO only |
| Method picker vs rules page (ENARA admins: Learning data, "Method picker vs rules") | Built; shown while `methodBandit` is on (read-only, `GET /api/method-compare/report`) |

Any live share of the bandit waits for Mohamed's go. Prediction steps built so far are listed at the end of PREDICTION_PLAN.md; the rest waits for his go.

## Detailed docs

- [PREDICTION_PLAN.md](PREDICTION_PLAN.md): level per skill and outcome, next-assessment score and
  range, early warning, 90/90 tracking, mapping gaps; what is built is at its end. Routes: teacher
  `GET /api/learning/classes/:classId/predictions`, maintenance `GET /prediction/report` (409 while the switch is off).
- [METHOD_BANDIT_PLAN.md](METHOD_BANDIT_PLAN.md): the method picker, its formulas, shadow logging and
  offline report. The tuned values above are in the PR #399 version of this doc.
- [PANEL_LESSON_PLAN.md](PANEL_LESSON_PLAN.md): giving the floating panel the course and lesson.
- [OUTCOME_MAP_PLAN.md](OUTCOME_MAP_PLAN.md): linking objectives to official NAFS 2026 outcomes (embeddings
  first, AI under a $1 cap) and Q-matrix flags on question-objective links.
- [../specs/knowledge-tracing.md](../specs/knowledge-tracing.md): the knowledge tracing model.
- Related: [LEARNER_MEMORY_PHASE1.md](LEARNER_MEMORY_PHASE1.md) (workOn and learner memory),
  [ASSESSMENT_ENGINE_PLAN.md](ASSESSMENT_ENGINE_PLAN.md) (item bank),
  [MOODLE_QUIZ_IMPORT_PLAN.md](MOODLE_QUIZ_IMPORT_PLAN.md) (Moodle quiz results to objectives).
