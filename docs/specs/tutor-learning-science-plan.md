# Five learning-science methods driven by knowledge tracing (plan)

Status: **approved by Mohamed (30 Nov 2026), with the answers below.** Every switch ships off; turning a method on for LT-SCHOOL-A waits for his go after its simulation report (load caps for Kids also wait for his iPhone check).

## Ground rules

- **Branches:** `claude/tutor-kt-ls-*` (the E2E pipeline runs on `claude/tutor-kt*` branches).
- **Environments:**
  - lms-test only.
  - test.enara.app stays frozen until Mohamed reopens it.
- **KT:** stays in shadow, and on only for LT-SCHOOL-A.
- **Switches:**
  - Each method gets its own switch, off by default.
  - A switch does nothing for a learner unless KT is active for their school.
- **Testing:** every method is tested first in the free canned simulation, with no paid runs.
- **Licence (CC BY-SA 4.0):** we take ideas and cited research only.
  - Every prompt line and every piece of code is ENARA's own wording.
  - No plugin text is copied.
  - The papers are cited here and in `docs/specs/knowledge-tracing.md`.

## The short answer

**All five methods already exist in ENARA as text**, in the 23-method registry (`strategyRegistry.ts`):
- `retrieval_practice`
- `spaced_repetition`
- `worked_example`, with fading phases
- `interleaving`
- the child supports

**The language engine already has partial versions behind switches:**
- `reviewOpen`: open a later session with recall;
- `fadeKnown`: drop the worked example after 2 correct answers;
- `methodSelect`: interleave with a confusable form;
- `kidsBand` and `oneTaskMethod`.

**What is missing:**
- Today the model decides *when* and *how much*, from a paragraph of instructions.
- The plan moves each decision into code, driven by the KT state:
  - P(L), due times and the prerequisite graph;
  - for every subject, not only English.
- The model only writes the reply.

**So this is mostly a set of tweaks, plus one new piece:** a teaching-move model in the simulation, so each method can be tested.

## Per method

### 1. Retrieval first (`retrieval-practice-generator`)

**Type:** tweak.

**Today:**
- The `retrieval_practice` text says "recall before re-explaining", but nothing enforces it.
- KT review lines ask for one retrieval question.
- `reviewOpen` does this only for English.

**Change:** code decides the first move on a skill the learner has seen before.
- **The skill has evidence and P(L) is 0.3 or more:**
  - the first move is one unaided recall question (no hint, no example);
  - right: go on;
  - wrong: short re-teach (method 3 picks how much);
  - an explicit "explain again" from the learner always wins (`ragReuse` path).
- **P(L) is under 0.3, or the skill is new:** no recall question. Asking someone to recall what they never learned only frustrates (the registry's own limitation).

**Where:**
- `services/kt/plan.ts`: a new `firstMove` per skill (`recall` | `teach`).
- `learningContext.ts` `ktLines`: the line written to the model.
- The recall item is chosen server-side from the skill's code-graded items, so the grade does not depend on the model.

**Switch:** `KT_TUNING.retrievalFirst` (false).

**Precedence:** when planner2 or ESL5 `reviewOpen` is on for an English objective, the existing opener runs and this one stays silent (no double opener).

**Expected effect:**
- **More unaided evidence.** Unaided answers move P(L) more than supported ones (the engine's `support`), so KT finds forgetting sooner. That should lower false mastery under sudden forgetting, which was 7.7% in round 3.
- **+30-day correctness up a little**, from the testing effect.

**Research:** Karpicke & Roediger (2008); Roediger & Butler (2011); Rowland (2014) meta-analysis, testing vs restudy g ≈ 0.50; Agarwal et al. (2012); Dunlosky et al. (2013).

### 2. Review on KT due times (`spaced-practice-scheduler`)

**Type:** tweak. KT already schedules review by predicted recall (review line 0.8, `dueOnlyReview`).

**Two gaps:**

1. **Short sessions get no review at all.**
   - The review budget is floor(20% × turns).
   - On lms-test the median session has 2 tutor turns, so floor(0.4) = 0 review turns.
   - **Change:** when a skill is due and the session has 2 or more turns, give review at least 1 turn, at most 20% rounded up. The budget for new teaching barely moves.
2. **Four schedules can disagree:**
   - KT due times;
   - ret-v1 objective intervals (3/7/14/30/60 days);
   - per-question `ReviewItem` due dates;
   - the language profile's review days (1/3/7/14).
   - **Change:** when KT is active, KT's due list is the one shown to the tutor. The other three keep recording, but are dropped from the prompt when they duplicate a KT-due skill.

**Where:**
- `services/kt/plan.ts` (`reviewTurns`).
- `learningContext.ts` (merge and de-duplicate the review sources).

**Switch:** `KT_TUNING.reviewFloor` (false) and `KT_TUNING.ktReviewSource` (false).

**Expected effect:**
- **+30-day correctness up** in short-session schedules, because due skills actually get reviewed.
- **Turns per mastered skill up slightly.**
- **No change at 10-turn sessions.** Already floor(2) = 2 review turns.

**Research:** Ebbinghaus (1885/1913); Cepeda et al. (2006), where the best gap depends on the retention interval; Carpenter et al. (2012); Kornell & Bjork (2008).

### 3. Worked example → partly done → independent (`worked-example-fading-designer`)

**Type:** tweak, with one new field.
- The registry has the four phases.
- `fadeKnown` drops the example after 2 correct answers, for English only.
- Nothing picks the phase from mastery.

**Change:** for procedural skills, code picks the stage from P(L):

| P(L) | Stage |
|---|---|
| under 0.3 | full worked example, each step with its reason, then one "why this step?" question |
| 0.3–0.6 | same problem type with the last step left to the learner |
| 0.6–0.8 | only the first step given |
| 0.8 and up | independent problem |

**Rules around the stages:**
- **Expertise reversal:** a right unaided recall (method 1), or a high starting L0_eff, skips straight to the independent problem. No full example for someone who knows it.
- **A wrong independent answer** steps back one stage, not to the start.
- **Conceptual and vocabulary skills don't use fading.** They keep today's method rules.

**Where:**
- `services/kt/plan.ts`: `fadeStage` per current skill.
- `ktLines`: one line with the stage.
- Skill type:
  - a new optional `skillType` on the KT skill (`procedural` | `conceptual` | `vocabulary`);
  - default from the subject (maths, physics, chemistry → procedural);
  - unknown means no fading.

**Switch:** `KT_TUNING.fadeByMastery` (false).

**Expected effect:**
- **Fewer turns per mastered skill** for novices (examples teach faster than failed attempts).
- **Fewer turns on known skills** (expertise reversal).
- **False mastery unchanged.** Answers to partly done problems count as supported evidence, so they move P(L) less.

**Research:** Sweller & Cooper (1985); Atkinson et al. (2000); Renkl (2014), self-explanation; Kalyuga et al. (2003), expertise reversal; van Merriënboer & Kirschner (2018), fading.

### 4. Mix similar skills in review (`interleaving-unit-planner`)

**Type:** new code; the method text exists. `methodSelect` does this for confusable English forms only.

**Change:**
- **Review order:** when 2 or more due skills are "similar", code orders review so they alternate, and the line asks the learner to say which kind of problem it is before solving it.
- **After mastery:** practice on a mastered skill mixes in one item from a similar mastered skill.
- **Similar means:**
  - siblings in the skill graph (they share a prerequisite);
  - or a teacher-marked "confused with" pair (optional, later).
- **Never during first learning.** Only skills at P(L) 0.6 or more.
- **Grade 4 and up**, as in the registry's `minGrade`.

**Where:**
- `services/kt/plan.ts` (review order, a `mixWith` per mastered skill).
- `ktLines`.

**Switch:** `KT_TUNING.interleaveReview` (false).

**Expected effect:**
- **+30-day correctness up on similar-skill pairs.** Telling the skills apart is what fails on mixed tests.
- **Small cost in turns.**
- **No effect** where the graph has no siblings.

**Research:** Kornell & Bjork (2008); Taylor & Rohrer (2010); Rohrer et al. (2015), a classroom maths study on a delayed test; Bjork & Bjork (2011); Pan (2015).

### 5. Simpler steps for young children and EAL learners (`cognitive-load-analyser`)

**Type:** tweak plus one new checker.
- Already exists:
  - `kidsBand`: sentence length, one instruction per message;
  - `childSupports`;
  - `oneTaskMethod`;
  - LAD with 3 one-action commands;
  - the `ageFit` checker.
- Missing: a code rule on *how many new things* one reply asks the learner to hold.

**Change, for the child band (Enara Kids) and EAL learners:**
- **Per reply:**
  - at most 1 new term;
  - at most 2 worked-example steps (a longer example is split over turns);
  - one instruction.
- **A pure checker** (in `teachingQuality.ts`, next to `ageFit`) counts these on the draft reply.
- **On a breach:** one regeneration with the reason, otherwise trim, as `exampleGuard` already does.
- **Expertise reversal:** the caps ease as P(L) rises (0.8 or more: normal reply).
- **EAL means** the learner's English level (the planner's level signal) is under A2 (see open question 4).

**Where:**
- `teachingQuality.ts`: `loadCheck`.
- The reply path that already runs `ageFit`.
- `kids*` services: nothing changes there.

**Switch:** `ENARA_ENGINE_V2=loadCaps` (named-only, off). It is a reply check, so it sits with the other reply checks, not in KT_TUNING.

**Expected effect:**
- **In the simulation:** fewer overload slips for child and EAL learners, so fewer turns per mastered skill.
- **The real effect needs a real child:** one check on Mohamed's iPhone with the Kids interface, before the switch goes on for Kids.

**Research:** Sweller (1988, 1994); Paas & van Merriënboer (1994); Sweller et al. (2019); Kalyuga et al. (2003).

## Simulation check (free, canned)

**New piece first: a teaching-move model** (`scripts/ktSim/hidden.ts`, `ktSim.ts`).
- Today every tutor turn teaches the hidden learner by the same amount (0.3 T).
- After this change, code tags each turn with its move:
  - recall or re-explain;
  - fading stage;
  - mixed or blocked;
  - within or over the load caps.
- Each move has its own effect on the hidden learner.
- The tags come from the plan, not from the model, so canned mode works.
- Recall items use code-graded formats, so the canned grader's "every open answer is right" does not inflate results.

**Every method runs under two learner settings:**
- **No-effect:** moves teach no differently from today. This checks cost and safety only: nothing should get worse.
- **Research-effect:** move effects set from the papers' effect sizes, and also run at half strength.
  - **Honest limit:** this setting can only show what we put into the hidden learner.
  - It checks that the plumbing and the dose work. It is **not proof** that the method works.
  - Real proof needs real learners: a paid gate or a pilot.

**Runs:**
- 160 BKT and 40 continuous learners.
- The 30-day schedule, with both sudden and gradual forgetting.
- One extra 2-turn-session schedule for method 2.
- Conditions:
  - B, which is ENARA + KT today;
  - B + the method;
  - at the end, B + all five.
- Seeds:
  - thresholds are tuned on seed 4;
  - the final check runs once on seed 5;
  - seed 3 has been looked at too often, and seeds 1–2 were used for fitting.

**Scored, with the tie rule (intervals must not overlap):**

| Metric | Pass |
|---|---|
| +30-day correctness | not lower under no-effect; higher under research-effect |
| False mastery (shown mastered, not due), sudden and gradual | not higher under either setting |
| Turns per mastered skill | not higher by more than 5% |
| Turns on known skills | not higher (method 3 should lower it) |

## PR order

Each PR is small and lands with its switch off. Done means E2E passes on the PR; the pipeline then merges and deploys to lms-test.

1. **`claude/tutor-kt-ls-0-plan`:** this plan (docs only).
2. **`claude/tutor-kt-ls-1-sim`:** the teaching-move model in the simulation, with the no-effect and research-effect settings. No live change. It comes first so every later PR has its check.
3. **`claude/tutor-kt-ls-2-retrieval`:** method 1. The simplest change, and the biggest expected effect on KT's evidence.
4. **`claude/tutor-kt-ls-3-spacing`:** method 2 (review floor plus one review source).
5. **`claude/tutor-kt-ls-4-fading`:** method 3, plus `skillType`.
6. **`claude/tutor-kt-ls-5-interleave`:** method 4.
7. **`claude/tutor-kt-ls-6-load`:** method 5 (checker and switch).
8. **Report:** `docs/benchmarks/learning-science/<date>/`, one md and one chart per method, plus the all-five run.

**After that:** turning any switch on, even for LT-SCHOOL-A only, waits for Mohamed's go on the report.

## Risks

1. **The simulation is circular for benefits.**
   - It can prove "no harm" and "plumbing works", but not "helps real learners".
   - That's why every method gets a no-effect run.
2. **Turn budget.** Real sessions are short (median 2 turns), so recall, review and fading compete for the same turns. The all-five run checks this.
3. **Double openers with the language engine** (planner2, ESL5 `reviewOpen`, `fadeKnown`, `methodSelect`).
   - Rule: for English objectives the existing switch wins and the KT version stays silent.
   - Each PR gets a unit test for this.
4. **Wrong similar-skill pairs.** Graph siblings can be unrelated, so mixing would be noise. The teacher "confused with" mark would fix it later.
5. **The load checker on Arabic text.** Counting new terms in Arabic is harder. Fixture tests in both languages are needed before the switch goes on.
6. **Licence.**
   - Each PR's review checks that no plugin wording appears in prompts or code.
   - Citations live in the spec only.
7. **Prompt length.** Each method adds one line at most. Template voice only, so no cost in the free runs.

## Decisions (Mohamed, 30 Nov 2026)

1. **Short sessions:** review takes 1 turn in a 2–4-turn session, only when a skill is actually due.
2. **Skill type:** defaults from the subject; teachers can edit it.
3. **Similar skills:** graph siblings only for now. A teacher "confused with" mark comes later, in its own PR.
4. **EAL:** a school setting by default; an English level below A2 turns it on automatically when the level is known.
5. **Bar for LT-SCHOOL-A:** "no harm under no-effect" is enough to switch a method on for the test school. The research-effect run is a plumbing check only. Real schools need real data first.
6. **Seeds:** tune on seed 4, check once on seed 5.

**Reporting:**
- one line per deploy (Cairo time, 12-hour, passed or rolled back);
- after each method's PR, its simulation table: +30-day correctness, false mastery under sudden and gradual forgetting, turns per mastered skill, turns on known skills.
