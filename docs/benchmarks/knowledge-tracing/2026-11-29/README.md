# Knowledge tracing Phase 1: gate run, 29 Nov 2026

Plan: `docs/specs/knowledge-tracing-phase1-plan.md` (§5–7). Spec: `docs/specs/knowledge-tracing.md`. Full tables: `gate/report.md`. Numbers and settings: `gate/results.json`, `gate/run.json`. The small pilot run before it: `pilot/`.

## Result: the gate is not passed

The run used BKT learners, all four subjects together. Values are B vs A0 vs A1, with 95% intervals in `gate/report.md`.

| Check | Target | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Pass? |
|---|---|---|---|---|---|
| Recovery error vs the oracle BKT | B < 0.1 | 0.075 | 0.085 | 0.069 | yes |
| Next-answer AUC | B ≥ 0.75 | 0.746 | 0.721 | 0.762 | **no** (just under) |
| False mastery | B < 5% | 3.5% | 2.5% | 0% | yes |
| Turns per newly mastered skill | B lowest | 15.8 | 15.4 | 13.9 | **no** |
| Retention +7 days | B highest | 0.281 | 0.269 | 0.272 | yes (small; intervals overlap) |
| Retention +30 days | B highest | 0.227 | 0.225 | 0.225 | yes (tiny; intervals overlap) |
| Next-item correctness after help | B highest | 0.576 | 0.439 | 0.513 | yes |

**Per subject (B):**

| Subject | Recovery error | AUC | Turns per mastered skill (B / A0 / A1) |
|---|---|---|---|
| Arabic | 0.068 | 0.752 | 16.2 / 12.4 / 13.2 |
| English | 0.069 | 0.725 | 14.8 / 17.4 / 12.9 |
| Math | 0.085 | 0.730 | 17.4 / 15.6 / 16.7 |
| Physics | 0.080 | 0.767 | 15.2 / 17.4 / 13.3 |

Math false mastery in B is 9.3% (interval 0–20%). Every other subject is under 5%.

**Learners whose hidden model is not BKT** (slow continuous learning): B's false mastery is high at 67%, against 84% for A0 and 76% for A1 on the same engine numbers. The BKT number says "mastered" (0.95) while these learners' hidden mastery is still between 0.5 and 0.8. AUC is 0.60.

## What it means, in plain words

- **The engine measures well.** It tracks each learner's true state within 0.075 of an oracle that knows the true parameters, using default parameters only. That passes the main Phase 1 target.
- **The tutor plan does not yet teach faster.** With KT on, ENARA needs about 2 more turns per newly mastered skill than ENARA today.
  - The likely cause is the plan's own rules. Review first takes up to 20% of turns, and skills are only left at 0.95.
  - So B spends turns confirming and reviewing that A1 spends on new skills.
  - B's next-item correctness is higher partly for the same reason: it practises what the learner already half knows.
- **Retention gains are small.** The hidden learners' forgetting does not slow with review. This is on purpose, so the simulation does not flatter review. As a result, review can only help retention by relearning, not by spacing.
- **AUC is one point short.** The engine uses default parameters (T 0.1, S 0.1, H 7 days) and no per-skill fit. Fitting is Phase 3.

## Proposed T_explain

T_explain = 0.3 × T (owner change 3), used in this run. A tutor explanation of a skill is a learning chance at 30% of the rate of a practice item. I propose keeping 0.3 until real data can fit it.

## Not run as the plan says: the learner voice

There is no usable Anthropic key, so the learners' words came from fixed templates.
- GitHub secrets: none of `ANTHROPIC_API_KEY`, `ANTHROPIC_KEY`, `CLAUDE_API_KEY`, `ANTHROPIC_API_KEY_SIM` or `KT_SIM_ANTHROPIC_KEY` is set.
- lms-test: its own key is "rejected" in the deploy env check.

Right or wrong never depended on the voice, which comes from the hidden learner, so the numbers above stand. Only the wording the tutor and the open-answer grader saw was simpler.

**To re-run with the voice:**
1. Add a valid key as the repository Actions secret `ANTHROPIC_API_KEY`.
2. Push any commit to `claude/tutor-kt-sim-run`.

## lms-test after PRs 1–4

- **Switch:** `KT_ENGINE=shadow` everywhere on lms-test, and `on` for the test school LT-SCHOOL-A. mastery-v1 still drives parents and teachers.
- **Backfill** (`kt-lmstest-ops.yml`, dry run first): lms-test has no assessment evidence yet, so nothing was applied. The ledger fills as learners answer quizzes.
- **Objectives without a subject:** 48. They are tracked under `unassigned` until a subject is set.
- **Share of assessment items with objective tags** (owner change 5). Untagged items produce no evidence:

| Subject | Items | Tagged | Share |
|---|---:|---:|---:|
| English | 52 | 45 | 86.5% |
| Maths | 47 | 36 | 76.6% |
| اللغة العربية | 27 | 27 | 100% |
| Science | 27 | 27 | 100% |
| Social Studies | 9 | 9 | 100% |
| Mathematics | 1 | 0 | 0% |
| All | 163 | 144 | 88.3% |

## Cost

About 32,000 calls to lms-test's tutor model (DeepSeek V4.1 Flash on Modal). That includes 1,897 open-answer grades. It took 45 minutes in four parallel jobs. No Anthropic spending.

## Your decision on Phase 2

My recommendation:
1. **Keep KT in shadow** (and `on` only for LT-SCHOOL-A). Do not switch parent or teacher screens yet.
2. **Before Phase 2, tune the tutor plan and re-run this gate.** Candidates:
   - review only when due, not on every recent error;
   - a lower move-on line for recognition skills;
   - count the review share within the turn budget more strictly.
   Each change is a small PR followed by the same run.
3. **Add the Anthropic key** so the re-run uses the real learner voice.
