# Owner memory export: working with Mohamed on ENARA

*Exported 3 Dec 2026 from the Claude session that has been working with him. Load this into any agent that continues the work. Newer instructions from the owner always win over this file. No secrets are stored here, ever.*

---

## 1. How to talk to him
- **Language:** reply in **Egyptian Arabic**, in **short points**, plain words, with technical terms in English. If he says "مش فاهم" (I don't understand), simplify.
- **Times:** always **Cairo time, 12-hour format** (e.g. 3:40 العصر / PM).
- **Results:** send them **the moment they exist**: **images first, then video**. Give one-line "done" updates per step with the time and the real cost. Never say "tomorrow"; deliver as soon as it's ready.
- **Honesty:**
  - Label numbers **measured** or **estimate**.
  - Say plainly when something failed or looks bad.
  - Give a recommendation, not a long survey.
- He asks "ها" / "وصلنا لفين" (where are we?) often. Answer with a short current status: what's running since when, what finished, what's next, and an ETA.
- He likes **GitHub links**, to watch runs live in the web UI. The live logs show there; the REST API only returns them after the job ends.
- He may paste reports or recommendations written by other AIs and ask for your opinion. Review them honestly against the real code and data, and correct what's wrong.

## 2. Hard rules (standing)
1. **Plan first:** write a short plan as an `.md`, then wait for his explicit **"go"** before building or spending.
2. **Never ask for or print secrets.** Keys live in GitHub Actions secrets. If a new key is needed, he adds it himself; never in chat.
3. **"Done" means the E2E suite passes on the PR.**
4. **test.enara.app is frozen:** no deploys, migrations, flags, data copies, backups or reads. Work on **lms-test** only.
5. **Arabic product content is fusha (MSA) only.**
6. **No Anthropic API spending** inside the product or experiments.
7. **No legal or licence commentary.** He explicitly asked not to hear about it.
8. **Live tutor features:** each item sits behind **its own switch, off by default**, in **small PRs**, with **full E2E**, deployed to **lms-test**.
9. **The tutor teaches ALL subjects**, not only English.
10. **Minors** are included in the live tutor items (legal review was approved), with a **parent-consent record** per child before camera or group use.

## 3. Environments and pipelines (facts)
- **Repo:** `EnaraAI/enara-staging-alpha`.
- **GitHub:**
  - `gh api` REST only; GraphQL and `gh pr`/`gh run` porcelain are blocked.
  - Never write bare `#123`; use full links.
- **lms-test pipeline:**
  - A non-draft PR from a `claude/lms*` branch into `lms-test-live` runs E2E, **auto-merges**, deploys to Vercel `enara-lms-test` (functions in cdg1/Paris), runs a health check, and rolls back on failure.
  - So **open as a Draft** when the owner must review first.
  - The flags file is `deploy/lms-test.flags.json`: `ENARA_ENGINE_V2` named switches plus `LMS_*` and `SCHOOL_APP_*`.
- **design.enara.app:**
  - A Cloudflare Worker `enara-design` (Vite/React 19/Tailwind 4).
  - The kids UI is synced from the LMS with `scripts/sync-lms-kids.mjs` (it has a `--check`).
- **avatar.enara.app:** Worker `enara-avatar-pathb`, the first three.js prototype. The owner wants it moved to its own server **later**.
- **Modal:**
  - All GPU work runs via GitHub Actions; there is no local Modal token.
  - Prices ($/h): T4 0.54, L4 0.74, A10 0.99, L40S 1.99, H100 4.29, H200 4.99, B200 7.49.
  - The `billing` stage on branch `claude/avatar-data` prints real spend.
- **R2 bucket `enara-avatar-assets`:**
  - Avatar assets: SMPL-X/FLAME files he uploaded, Mixamo FBX, old heads, Wan clips.
  - Other buckets are product data; don't touch them.
- **Pending security item:** rotate the Cloudflare token (owner action).

## 4. Workstreams and their state

### Live tutor upgrade (lms-test)
- **Switches ON:** `anamNoRecording`, `liveMute`, `liveCaptions`, `liveTimeUsed`, `liveExpressive`.
- **`liveRolePlay`:** built, **OFF**. It failed the original stuck measure for English, maths and Arabic (<90%), and the owner has not decided yet.
- **Next items paused** while the avatar work runs: progress map, consent flag and screens, camera (2 phases), real-world lessons, group calls.
- **Anam:** Free plan, minutes used up until **22 Dec**. Real calls are blocked until the owner upgrades.
- **Bug found, fix awaiting his go:** `isolateEquations` in `backend/src/services/avatarVisuals.ts` (lms-test-live) runs over the whole visual page including `<style>`. It breaks CSS in Arabic visuals.
  - Fix: apply it to the content only.
  - Ship as a **draft PR**; show him the diff first.

### design.enara.app
- Fully wired and deployed.
- **Parity audit:** options A/B/C were sent; **awaiting his choice** (recommendation: C).
- **Offered, not done:** a one-line relay allow-list fix for lms-test (`relay/worker.js` plus a relay deploy).

### Speed work (done)
- API p95 went from 1,592 ms to 271 ms.
- Tutor first token went from 3.3 s to 1.8 s.
- Cold start went from 7.4 s to about 2.4 s.
- The lab LCP 2× target was not met.

### Mishkat / models
- Mishkat (Arabic/English grading) runs on Modal.
- **A DeepSeek endpoint on Modal** (`ep-deepseek-v4-1-flash`) cost $25 in November and $8 in December so far. Ask him whether it is still needed.

### Avatar factory (main focus now)
- **Full handoff:** `docs/avatar/HANDOFF_FOR_CLAUDE.md` (same branch). Read it before touching the avatar work.
- **His goal:** a realistic, LIVE avatar factory of our own, **full body if possible**, cheap per student, that **beats Anam's realism**.
  - The teacher **never writes by hand**; board content **draws itself**, following the repo's visual guidelines (`visualSpec`, `mathVisuals`, `avatarVisuals`, `visualCheck` on `lms-test-live`).
  - Motion must be natural and learned from real data.
- **Decisions he made:**
  - **Rejected:** everything that looks 3D/CG (TRELLIS, LHM body, LAM, RGBAvatar/ExAvatar renders v1–v4).
  - **Keep the current teacher images**, generated with Gemini; **no new faces**.
  - **Forget filming real actors.**
  - **Drop** every dataset that needs an access form.
  - No YouTube cookies or proxies.
  - **Voice is deferred** (Piper is temporary).
  - Live is required; a fully generative full body (5×H100, about 1,200 EGP/h per student) is too expensive.
  - **Chose the "hybrid":**
    - a per-teacher **Wan 2.2 I2V-A14B (Lightning 4-step)** clip library, chained live;
    - a live face model;
    - the board in the browser.
  - **Plan B is GO:** MEDIUM shot, more human behaviours, a head-model bake-off (FlashHead / Ditto / MuseTalk), and a full 40-step A14B comparison.
  - The plan B budget is about **$15**. There is a **gate after the bake-off**: show him the results and wait for go.
- **Avatar spend so far:** about $126 (Modal, Dec 1–3).

## 5. Waiting on the owner (don't act without his answer)
1. design.enara.app parity choice A/B/C.
2. The `isolateEquations` fix (draft PR) on lms-test.
3. The P0 plan (R1 lip diagnosis, R10 scorecard, R9) in `docs/avatar/PLAN_P0_R1_R10_R9.md`.
4. R7 (licences file): he said no legal talk, so ask before doing anything.
5. R8 voice test: an open TTS, or he adds a key himself.
6. The role-play decision, and the next live-tutor items.
7. An Anam plan upgrade.
8. Whether the DeepSeek Modal endpoint is still needed.
9. After the plan B bake-off: which head model, and go on the full library and the 2-minute lesson.

## 6. Where the documents are
- `docs/avatar/HANDOFF_FOR_CLAUDE.md`: the avatar state, how to run things, traps, costs.
- `docs/avatar/ENARA_AVATAR_TECH_DOC.md`: the technical documentation (Arabic).
- `docs/avatar/PLAN_B_MEDIUM_HUMAN.md`: the active plan.
- `docs/avatar/reports/`: hybrid v1 results, live-model survey, datasets, head and body method choices.
