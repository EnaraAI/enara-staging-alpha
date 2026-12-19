# ENARA Knowledge Tracing Spec

As of 29 Nov 2026. Approved with the owner's changes (marked **Owner change**). The Phase 1 build plan is `docs/specs/knowledge-tracing-phase1-plan.md`.

## Summary and scope

ENARA keeps a live mastery probability for every skill, for every learner, in every subject it teaches. A plain AI tutor loses track of what the learner knows when the chat ends; this gives ENARA a lasting model of each learner that it can explain.

- **Subject-agnostic engine.** One model and one pipeline. Each subject plugs in its own skill graph and evidence extractor. The engine never hard-codes a subject.
- **LMS-agnostic reporting.** Mastery leaves ENARA through one adapter interface. Moodle is the first adapter; Google Classroom, Canvas, Blackboard and others follow through the same interface.
- **Built on Bayesian Knowledge Tracing (BKT),** extended for a conversational tutor: soft evidence from conversation, credit adjusted for format and hints, forgetting, prerequisites and error attribution.

In scope: the mastery engine, skill graphs, evidence from quizzes, assessments and conversation, review scheduling, the ledger, reporting and simulation. Per-method learning rates and misconception tracking come in Phase 3, once real learner data exists.

## The model

Each (learner, skill) pair holds one number: P(L), the probability the learner has mastered that skill. It updates after every piece of evidence. Four parameters per skill drive it, plus a forgetting half-life. The defaults below are starting values until real data fits them (see Parameter fitting and cold start).

| Parameter | Meaning | Starting value | Bound |
| --- | --- | --- | --- |
| P(L0) | Knows the skill before any practice | From the subject's placement test; else 0.2 | 0–1 |
| T | Chance of learning it per practice opportunity | 0.1 | 0.01–0.5 |
| G | Correct without knowing it (guess) | Set by item format (below) | ≤ 0.3 for a skill's own override |
| S | Wrong despite knowing it (slip) | 0.1 | ≤ 0.1; ≤ 0.15 for the youngest age band |
| H | Forgetting half-life, per learner and skill | 7 days (chosen in simulation over 4, 14 and 30) | 1–180 days |

The G bound applies to a guess rate stored on a skill. Format guesses come from the item-format table (true/false is 0.5 because a learner who does not know it still gets half right).

**Step 1: forgetting.** Before each update, mastery decays toward the starting level by the time since the last evidence (Δt): P(L) ← P(L0) + (P(L) − P(L0)) · 2^(−Δt/H). H doubles after each successful unaided review and halves after a failed one, within its bounds. This is what makes review spacing grow.

**Per-learner forgetting (learned in shadow; not used in decisions yet).** Each learner has one forgetting factor f, across all skills, that scales every half-life: H_eff = H · f. It is learned from reviews, meaning unaided, confident answers on a learned skill at least a day after its last evidence.
- After each review, log f moves by a step that shrinks with the number of reviews, toward explaining the outcome: right or wrong, against the chance of a right answer that the current f predicted.
- A fast forgetter gets f below 1 after a few missed reviews. f stays between 0.25 and 4.
- The ledger row records the f used, so a rebuild reproduces it.
- f is derived data, erased with the mastery state.
- **Live default:** f is learned and logged for every learner, in `kt_learner_profiles`, but decisions use f = 1. Real review outcomes will show how learners forget, whether all at once or gradually; the simulation's verdict depended on this. A switch (`learnerForgetting`) turns its use on later.

**Step 2: evidence.**
- P(L|right) = P(L)(1−S) / [P(L)(1−S) + (1−P(L))G_eff]
- P(L|wrong) = P(L)S / [P(L)S + (1−P(L))(1−G_eff)]

ENARA's evidence is graded, not binary. Each event carries a score s (0 to 1) and the grader's confidence c (0 to 1). They combine with Jeffrey's rule, shrinking toward the prior when confidence is low:
P'(L) = c[s·P(L|right) + (1−s)·P(L|wrong)] + (1−c)·P(L).

**Step 3: learning.** P(L_next) = P'(L) + (1 − P'(L))·T_eff, with T_eff = T · min(1, mean prerequisite mastery ÷ 0.95) at the time of the evidence (it mirrors L0_eff: practice on a skill whose prerequisites are weak teaches less). The ledger stores T_eff on each row, so a rebuild reproduces it.

**Step 4: the mastered status (lasting).** "Mastered" is a status, not a reading of P(L) at the moment. A skill becomes mastered when P(L) reaches its move-on line (recognition 0.90; production 0.95 plus one unaided free-response item) **and** the learner has given unaided right answers on two different days. Forgetting never removes the status. It only makes the skill due for review once decayed mastery falls below 0.8. Only a failed unaided answer while mastered (a failed review) removes it, and then two fresh days are needed again. A careless slip or a hinted miss does not remove it. States written before this rule existed fall back to P(L) ≥ 0.95 until their next evidence.

**Adjustments to the guess rate.**
- By format: multiple choice uses 1 ÷ number of options; matching and true/false likewise; free response (spoken, written, worked solution) uses 0.02.
- By support: with support level h from 0 (unaided) to 1 (answer given), G_eff = G + (1 − G)·h.

**Answers that use several skills.** A right answer updates every skill involved. For a wrong answer, the evidence extractor names the skill at fault. If it cannot, the blame is split in proportion to 1 − P(L) of each skill.

**Errors with a different cause.** The extractor tags each error as concept, language of instruction, or careless.
- Concept errors update the subject skill.
- Language errors update the cross-subject language skill instead.
- Careless errors count as slips and use the slip rate only.

## Other models considered

BKT stays the core because every number can be explained.

| Model | Use |
| --- | --- |
| Elo / IRT | Difficulty calibration, Phase 3 |
| PFA / AFM | Challenger, Phase 3 |
| FSRS / half-life regression | Phase 1 uses the half-life doubling rule; a fitted forgetting model in Phase 3 |
| DKT / SAKT / AKT | Background challenger, Phase 3 |
| DINA | Option for diagnostics |
| LLM-based tracing | Not used; the LLM is the evidence extractor |

Promotion rule: a challenger replaces part of the engine only if it beats BKT on held-out next-answer prediction in every subject tested.

## Skill graph and data model

- **Subject:** id, name, level range, frameworks, evidence extractor id.
- **Skill:** id, subject_id, name, description, level, curriculum_codes[], prerequisites[] (skill_id, strength 0–1), skill_type recognition | production, params L0, T, G, S, H and param_version.
- **Item format:** id, name, default guess.
- **Mastery state:** learner_id, skill_id, p_mastery, half_life, last_evidence_at, evidence_count, param_version.
- **Cross-subject skill:** subject_id = `shared`. Reading comprehension, academic vocabulary in the language of instruction, written explanation.

One skill can carry codes from several frameworks: CEFR for foreign-language English or Arabic; the national curriculum where Arabic is the first language; Egypt, Saudi Arabia, Iraq and GCC national curricula; Cambridge, IB, US.

- **Prerequisites:** a skill is taught once its prerequisites are at 0.8 or more, or mastered. L0_eff = L0 · min(1, mean prerequisite mastery ÷ 0.95), and T_eff = T · min(1, mean prerequisite mastery ÷ 0.95) at every evidence. Both count only prerequisites that have evidence: an untested prerequisite is unknown, not weak. Counting untested ones as 0.2 made measurement worse where prerequisites are weak (recovery error 0.12 against 0.10).
- **Recognition vs production:** production depends on recognition.
- **Cross-subject skills** route language-of-instruction errors.
- The LLM drafts each subject's graph from official curriculum documents; simulation, then real data, validate it.

## Evidence pipeline

Sources (tutor conversation, quizzes and assessments, spoken answers) → evidence extractor per subject (skills, s, c, h, error cause) → subject-agnostic mastery engine (forget, evidence, learn) → append-only grading ledger → cached mastery state → consumers (tutor decisions, parents and teachers, LMS adapters) → loop.

Extractor contract: a versioned prompt plus a JSON schema, one object per skill, for example
`{"skill_id":"math.fractions.compare","score":0.5,"confidence":0.8,"support":0.3,"format":"free_response","error_cause":"concept","quote":"1/8 is bigger because 8 is bigger"}`.
Invalid events are rejected. Answers may be in English, Arabic or mixed.

## Tutor decisions

1. **Review first.** A learned skill (mastered, or once at 0.8 or more) is due when its decayed mastery is below 0.8. Due skills only open the session. A recent wrong answer is not a review: the skill stays the current skill, or an error to work on. Review takes at most 20% of the session's turns, counted from the real session length: floor(20% × turns), never more turns than due skills. The caller passes the session length. The live tutor uses the median of real sessions (config `KT_SESSION_TURNS`, default 10).
2. **Next.** Skills that are not mastered, with all prerequisites at 0.8 or more (or mastered), in curriculum order. A mastered skill never re-enters "next", however much it has decayed. Decay only feeds the review queue.
3. **Move on** when the skill is mastered (Step 4): recognition at 0.90, production at 0.95 plus one unaided free-response item, and in both cases unaided right answers on two different days. At the line but not yet confirmed, the tutor asks for one unaided answer.
4. **Not used (switches kept for later):**
   - a fixed check-up review after 7 days without practice: added review in simulation without lowering false mastery;
   - a cold-start fast track (step aside after the first right answers): saved some turns, but raised false mastery.
5. **Stuck.** After 10 opportunities without mastery: switch teaching method, check prerequisites, step back if one is weak.

Method choice in Phases 1–2 stays as now, with the method logged on every event; Thompson sampling comes in Phase 3.

## Ledger and learner memory

Every evidence event and mastery update is appended; nothing is overwritten.

Event fields: event_id, learner_id, subject_id, skill_id, source, item_format, s, c, h, method_id, error_cause, misconception_id (Phase 3), quote, timestamp, extractor version, param_version, p_before, p_after.

**Owner change (ledger key).** The ledger's unique key includes `replay_run_id`: `live` for incremental writes and a fresh id for each replay. Late or re-graded evidence replays that learner and skill from the evidence's `occurred_at`, so the state matches what in-order processing would have produced. The rebuild test includes an out-of-order case.

Mastery state is a cached projection, replayed under a new param_version on refit.

## Reporting

Per subject, each skill is mastered, learning, due for review or not started, with its trend; any number opens to its evidence. **What is shown:** a mastered skill shows as "mastered" only while its decayed P(L) is at least **0.95**. Between the review line (0.8) and 0.95 it shows as "learning", and below 0.8 as "due for review". In simulation this cut false mastery (skills shown as mastered that the learner does not know) from about 10% to 2–8%, depending on how learners forget. **"Due for review" overrides "mastered" in every display:** a mastered skill whose decayed P(L) is below 0.8 shows as due for review to parents, teachers and reports. The lasting mastered status still governs what the tutor teaches next: a mastered skill is reviewed, not taught again.

- Parents portal.
- Teacher class view, with stuck learners flagged.
- LMS through one export interface with one adapter per LMS (Moodle first: competency frameworks plus gradebook).

## Parameter fitting and cold start

- Defaults, with guess by format; P(L0) from placement.
- Fit per skill at 200+ learners × 3+ opportunities (EM or bounded grid search).
- Per-learner offsets after 20+ events.
- Promote a new param_version only if it beats the current one on held-out AUC and RMSE, then replay.
- Fit by age band.
- **Built (switch `fittedParams`, off on lms-test):** `scripts/ktFit.ts` fits L0, T, S and H per skill from the ledger.
  - Method: maximum likelihood on a bounded grid with one refinement.
  - Shrinkage toward the defaults: weight n / (n + k), and the defaults below a minimum evidence.
  - G stays per item format.
  - Results go to `kt_skill_params` with a `fit_version`. Ledger rows that use a fit record its `fit_version`, and a rebuild replays each row's stored parameters.
  - Plan: `docs/specs/knowledge-tracing-fit-plan.md`.

## Simulation and evaluation

KT ships only when ENARA beats the plain AI tutor in agent simulation across subjects, before real learners.

- Simulated learners have a hidden true mastery per skill that follows BKT with known parameters, varying by age band, prior knowledge, forgetting speed and language-of-instruction gap.
- An LLM voices the learner, but whether each answer is right comes from the hidden state.
- Subjects: English, Arabic, math and one science subject (first run: Grade 8 physics, forces and motion).

**Owner change (conditions).** Three conditions, same learners, items and seeds: **A0** a plain AI tutor on the same live model; **A1** today's ENARA tutor without knowledge tracing; **B** ENARA with knowledge tracing. B must beat both.

**Owner change (hidden learning).** Hidden learning is defined the same way in every condition. Each practice item on a skill is a learning opportunity at the learner's hidden T; each tutor explanation of that skill is one at a smaller hidden rate T_explain (proposed 0.3 × T). Code tags which skill an explanation teaches.

| Metric | Target |
| --- | --- |
| **Mastery recovery error (Owner change):** mean \|ENARA's P(L) − an oracle BKT's P(L)\|, where the oracle knows each learner's true parameters and sees the same evidence | < 0.1 |
| **Brier score (Owner change)** of P(L) against the hidden 0/1 state, for BKT and non-BKT learners | Reported (lower is better) |
| Next-answer AUC | ≥ 0.75 |
| Turns to mastery | Fewer than both baselines |
| Retention at +7 and +30 days | Higher than both baselines |
| False mastery | < 5% |
| Language-error routing | ≥ 80% (Phase 2) |
| Next-item correctness | Higher than both baselines |

Learners whose hidden model is not BKT (for example, slow continuous learning) are also run, and every metric is reported for both learner types.

## Phased rollout

- **Phase 1 (engine on quiz evidence):** BKT core with forgetting; format and hint adjustments; ledger and mastery state; tutor review queue; simulation harness. **Gate:** recovery error < 0.1 against the oracle BKT, and B beats both A0 and A1 in simulation.
- **Phase 2:** conversation extractors, skill graphs, cross-subject skills, parent and teacher views, Moodle adapter.
- **Phase 3:** fitting from real data, bandit method choice, misconceptions, more adapters.

## Rules for the build

- Plan first (done, approved 29 Nov 2026).
- Test site (lms-test.enara.app) only; test.enara.app is frozen until the owner reopens it.
- Automated tests per feature in GitHub Actions; deploy to the test site only when they pass.
- No subject hard-coded. No LMS hard-coded. The ledger is append-only.
