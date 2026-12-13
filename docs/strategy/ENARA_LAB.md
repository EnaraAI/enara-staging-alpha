# ENARA Lab — strategy and 2027 plan

> **معمل إنارة:** الذراع البحثي لإنارة. الهدف إن إنارة نفسها، مش بس مؤسسها، تبقى مشارك فعّال في مجال الذكاء الاصطناعي المتقدم والذكاء الفائق وأمانه، من مصر وللمنطقة العربية.

Last updated: 2026-12-13. This is a living document; update it when decisions change.

## 1. Why ENARA Lab exists

ENARA will not train frontier models. Building superintelligence takes billions in compute, and that is not ENARA's race. The race ENARA can win is different: **be the company in Egypt and the Arab region that understands frontier AI deeply and applies it safely where it matters most, in children's education.**

ENARA should be an **active participant** in the field, not a spectator. ENARA Lab is how that happens: a small research arm under the ENARA name, so the reputation builds for the company and not only for one person.

ENARA has something the big labs do not: **real students learning with AI every day, in Arabic, in real classrooms.** That is the lab's core asset.

## 2. Context (as of Dec 2026)

- Egypt's National AI Strategy, second edition (2025–2030), targets 30,000+ AI specialists and 250+ AI startups by 2030.
- Egypt issued National Generative AI Guidelines in March 2026 and National Guidelines for Trustworthy and Responsible AI.
- Most model safety testing happens in English. Models are often weaker in other languages, including Arabic and Egyptian dialect. Child-safety evaluation in Arabic is a largely open gap.
- As far as we know, there is no organized AI safety community in Egypt yet.

## 3. The five roles of ENARA Lab

1. **Research arm under the ENARA name.** All research, evaluations and hackathon submissions are published as ENARA Lab.
2. **Real-world testbed.** The big open question in the field is how AI actually affects people, including children, outside the lab. ENARA Lab publishes findings on that: did students learn more, when did the tutor get things wrong, when did a child rely on AI too much.
3. **Open Arabic safety benchmark.** An open evaluation set for model safety with children in Arabic (MSA and Egyptian dialect), working name **"ENARA-Safe"**. Anyone testing a model in Arabic can use it, and the ENARA name travels with it.
4. **Community host.** Run local AI safety hackathons (e.g. "ENARA × Apart Cairo") and study groups, so the Egyptian AI safety community forms around ENARA.
5. **Policy partner.** Be a pilot site for applying Egypt's AI-in-education guidelines, with real results.

## 4. 2027 roadmap — four parallel tracks

| Track | Q1 · Foundation (Jan–Mar) | Q2 · Build (Apr–Jun) | Q3 · Publish (Jul–Sep) | Q4 · Lead (Oct–Dec) |
|---|---|---|---|---|
| **01 Most trustworthy AI tutor** — Arabic child-safety evals, published openly | Write ENARA's kids safety policy, mapped to Egypt's Generative AI Guidelines. Build 200+ test prompts in Arabic and English: harmful requests, made-up facts, age fit | Run the evals automatically in GitHub Actions on every tutor release. Fix failures, record a baseline score | **Milestone:** publish ENARA Safety Report v1 (AR + EN). Add live safety scores to the Trust page | Open-source the Arabic child-safety test set (ENARA-Safe). Present it to NCAI and the ministry |
| **02 "AI and the future" track** — teach students how AI works, its risks, and how to use it well | Design 8 lessons for ages 12–17, folded into the thinking-skills curriculum. Arabic and English, taught by the ENARA tutor | Build the lessons inside the tutor. **Milestone:** pilot with a first cohort from an existing client | Measure learning gains with ENARA grading. Refine, add a completion certificate | Offer to every ENARA school. Position it as a contribution to Egypt's 30,000-specialist goal |
| **03 Arabic voice on frontier AI** — explain where AI is heading and what it means for Egypt | Pick 2 channels (e.g. LinkedIn + YouTube). 1 Arabic post a week | 2 posts a week, 1 longer explainer video a month | **Milestone:** first public talk (Cairo university or tech event). 1–2 Arabic tech podcasts | Publish an Arabic "State of AI 2027" piece. Launch a monthly newsletter |
| **04 Global safety community** — credibility and contacts the local competition won't have | Apply to a BlueDot Impact AI safety cohort. Join the Apart Research community | **Milestone:** first Apart hackathon submission, using the Arabic evals from Track 01 | Write it up publicly in English. Start the ARENA curriculum | Second hackathon or research sprint. Reach out to lab and safety researchers |

### End-of-2027 targets

- 1 public safety report, plus an open Arabic eval set (ENARA-Safe)
- 500+ students through the "AI and the future" track
- 50 Arabic posts and videos, plus 1 public talk
- 2 global hackathon or research submissions

## 5. First research project (≈3 months)

**Arabic vs. English safety gap in frontier models.**

- Test 3–4 leading models with risky or sensitive prompts in MSA and Egyptian dialect, and the same prompts in English.
- Focus on what matters for children: harmful requests, made-up facts, age-inappropriate content, over-reliance.
- Publish the results and release the prompt set openly as the seed of ENARA-Safe.
- Doubles as ENARA's first Apart hackathon submission (Track 04) and the base of the tutor's own safety evals (Track 01).

Design still to be done: model list, prompt categories, scoring method.

## 6. Rules and guardrails

- **Student data:** any research on real students needs school and parent consent, and fully anonymised data. Build this in from the start; it is also what makes schools trust ENARA.
- **The sales message stays simple.** Schools buy learning results, not superintelligence research. ENARA is sold as one AI learning ecosystem with real learning gains. The lab is a **credibility layer** that supports the sale ("the only tutor that tests its own safety and publishes the results"), never the main pitch.
- **Sales come first.** Lab work must not take time from the sales goal. Wherever possible, lab work should also improve the product (e.g. safety evals run in CI on every tutor release).

## 7. Notes for Claude sessions

- When working on the tutor, safety, evaluations, curriculum, or marketing, keep ENARA Lab's goals in mind and connect the work to the tracks above where it fits.
- Safety evals for the tutor belong in automated per-feature testing (GitHub Actions), consistent with how other ENARA features are tested.
- This repository is **public**: do not add client names, pricing, pipeline details, or student data to this document.
