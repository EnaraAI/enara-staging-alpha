# Live avatar call: handoff (12 Dec 2026)

This is for the next session that works on the live tutor call on **lms-test**: the avatar, voice, listening, smart board and latency. It covers what is live, how the pieces connect, the owner's rules, and the **open problems from the owner's phone test on 12 Dec**. Read sections 1 and 5 first.

Owner: Mohamed. Reply to him in Egyptian Arabic, short and plain, with times in Cairo 12-hour format.

---

## 1. Rules the owner set (do not skip)

- **test.enara.app and its database are frozen** until Mohamed reopens them. No deploys, migrations, flags, data copies or reads. All work goes to **lms-test.enara.app** (branch `lms-test-live`).
- **Plan first.** For anything non-trivial, write a short plan as an md file and wait for his "go". No manual runbooks.
- **Done means the E2E suite passes on the PR.** The pipeline then merges, deploys, health-checks and rolls back on failure. Open PRs ready for review, not as drafts, unless he asks for a draft. Report one line per deploy, in the form `<title>: deployed to lms-test — passed`.
- **Branches:** `claude/lms-*`, or `claude/tutor-*` for tutor-engine work, per CLAUDE.md.
- **GitHub:** `gh api` REST only.
- **Commits** end with the trailers in CLAUDE.md. No model ids in commits or PRs.
- **Secrets:** never ask for them in chat, and never print, log or commit them.
- **Modal credit is tight.** The new workspace `mohamedsaberelkholy` has about $30 a month of free credit.
  - **Don't run test lessons, offline GPU checks or recordings unless he agrees.** On 12 Dec he said: "don't test, just finish and publish, I'll test".
  - Say the expected cost before spending.
- **Show him videos and screenshots before publishing anything visual.** Look at them yourself first: hair, lips, head drift, text.
- The automatic Claude code review on PRs is skipped (org has no extra usage). It isn't required.

---

## 2. How the live call works (map)

```
Browser (frontend/components/enara/LiveAvatarModal.tsx)
  │  mic audio ──► enara-listen (Modal) ── transcript ──┐
  │                                                     ▼
  │                         backend /avatar turn (backend/src/controllers/avatar.controller.ts)
  │                           setup: teaching plan + language context (DB reads, #313 runs them in parallel)
  │                           reply: tutor model via tutor-relay → DeepSeek, streamed sentence by sentence
  │                           grading (language lessons) runs alongside (#308, switch liveParallelGrade)
  │                           smart board: generateBoard() in backend/src/services/avatarVisuals.ts, runs beside the reply
  │                           voice: enara-voice-tts (Modal) per sentence, streamed to the room in pieces (#311)
  ▼
Avatar room / card (Modal app avatar-live-body, MuseTalk + fine-tuned UNet) ── video ──► browser
```

**Modal endpoints** (new workspace, `https://mohamedsaberelkholy--...modal.run`, all `min_containers=0`):

| Service | App |
|---|---|
| avatar | `avatar-live-body-speak` |
| voice | `enara-voice-tts` |
| listening | `enara-listen-listen-web` (Omnilingual for Arabic and Egyptian; a Whisper large-v3-turbo pool for English lessons) |
| tutor | `tutor-relay-web/v1` → DeepSeek |

The old `enaraai` workspace is disabled. GitHub secrets are `MODAL2_TOKEN_ID` and `MODAL2_TOKEN_SECRET`; the owner was told to rotate them.

**Avatar config:** `avatar-hybrid/live.json` (musetalk block):
- fine-tuned UNet `/work/mtft/ckpt/unet-6979.pth`;
- listening clip `calmlive`;
- `live_motion` with speech-driven head motion, zero-mean nods and a whole-head mask.

`avatar-hybrid/deploy_body.sh` exports these.

**Engine switches:** `deploy/lms-test.flags.json` (`ENARA_ENGINE_V2` list). Remove a name from the list to switch it off on lms-test.

---

## 3. What went live recently (newest last)

| PR | What | Live |
|---|---|---|
| #305 / #306 | Speech-driven head motion, whole-head mask (hair fix), zero-mean nods (head no longer drops) | 8–9 Dec |
| #308 | `final` sent on its own, parallel grading on answer turns (`liveParallelGrade`), dead enaraai fallback removed, everything woken on lesson-page open | 9 Dec 11:58 AM |
| #309 → #310 | Streaming voice to the room; **reverted**: a barge-in left voice streams open and the next reply waited out the voice queue's 20 s cap | 9 Dec |
| #311 | Streaming again, plus the barge-in fix (stopped reply's streams cancelled at once), plus `avatar_piece` / `our_voice_queue_cap` logs | 9 Dec 2:22 PM |
| #312 | First sentence goes to the voice as soon as the next sentence starts (language and answer turns too) | 9 Dec 3:18 PM |
| #313 | Turn setup: language-context DB reads run in parallel and beside the plan; per-step timing in the `X-Enara-Setup` reply header and the `avatar_turn_timing.setup` log | 9 Dec 4:28 PM (no test lesson, at the owner's request) |
| #345 | Listening: in English lessons the language of each utterance is detected; Arabic is decoded as Arabic, not forced into English (switch `ourListenLangDetect`) | 12 Dec 12:03 PM |
| #346 | Hotfix for #345: the detector chooses **only between ar and en** (Arabic wins at ≥30% of the two). #345 let Whisper pick any language and produced Icelandic-looking gibberish | 12 Dec 12:40 PM |

**Measured numbers** (phone lessons, English, learner 30 s on the page first):

| | Before 9 Dec | Now |
|---|---|---|
| Call start to video | 22.6 s (science) | ~12.4 s |
| Student stops → tutor voice | 10.9 s | ~9.3–10.2 s |
| After a barge-in | up to ~20 s silence | ~10.7 s |
| Lip sync, LSE-C while speaking | ~8.2 | 8.2–9.1 |

Where the remaining time goes:
- **About 4 s from the request to the reply's headers.** It's not a model call: the 3.5–4.5 s call in the relay log is the board drawing, which runs in parallel. #313 parallelised the DB reads, but the real per-step breakdown on lms-test has **not been read yet**. It needs one real call: read `X-Enara-Setup`, or the server log on the KSA server.
- **About 5–6 s** for the model reply, the voice and the room.

---

## 4. Owner's phone test, 12 Dec 12:44 PM: what worked

English lesson "Everyday English A2". He spoke Egyptian. The captions showed **«ممكن تشرحي»** and **«بالمصري.»**, correct Arabic with no Latin letters. Listening (#346) works.

---

## 5. OPEN PROBLEMS (from the same screenshot); do these first

### P1. The smart board draws nonsense from the student's words: **safety issue**
- **Seen:** the board showed **"Smoke Near a Small Nip"** with a smoke drawing, in a daily-routines lesson.
- **Likely cause:** `startVisual()` in `backend/src/controllers/avatar.controller.ts` (around line 1048) builds the board context from the **last 4 messages, including the student's raw text** (`Student: …`). Before #346, the student's Egyptian was transcribed as gibberish ("Núkkun tæp bætti straxhebileg mosri"), and `generateBoard()` (`backend/src/services/avatarVisuals.ts`) drew something from it. A student who says anything off-topic or misheard can steer the board the same way, which is unsafe for children.
- **Fix the owner approved in principle (needs a plan and his go):**
  1. Draw only from the lesson (title, objective, lesson words, exercise) and the **tutor's** reply. Don't feed the student's raw text to the board model, or pass it only as a short, filtered hint.
  2. If the student's turn is unclear, off-topic or low-confidence, draw nothing new and keep the current board.
  3. Run a safety and relevance check on the board's title and labels before showing them. Anything not in the lesson vocabulary, or not child-safe, is rejected. `checkVisual()` already exists: extend it.
  4. Clear the board (`artifactHtml`) at the start of each lesson and call, so an old bad drawing doesn't persist. The screenshot showed "Step 4 of 4" of an old board.
  - Add unit tests with gibberish and off-topic student input; the board must stay on the lesson.

### P2. "المدرّس بيجهّز… · Your teacher is getting ready…" shows in the middle of the call
- **Seen:** the pill covered the transcript while the tutor was already talking.
- **Code:** `frontend/components/enara/LiveAvatarModal.tsx`, the `teacherPreparing` state (set at about line 626 when the stream sends `{"wait":"voice"}`, rendered at about line 1411, `absolute top-20 … z-20`).
- **Likely cause:** with streaming (#311/#312) the server sends `wait: voice` on later turns too, and the flag is only cleared by audio, avatar or said events. If a turn's voice is late or arrives through another path, the pill stays up.
- **Fix:**
  - Show it only before the first tutor audio of the call; after that, never.
  - Or show it only after a short delay (e.g. 1.5 s with no audio), and always clear it on any tutor text or audio.
  - Also move it so it never covers the transcript.

### P3. The demo bar covers the answer box and Send
- **Seen:** the "Demo: Student / Teacher / School admin / End demo" panel sat over "Type your answer…" and **Send**.
- **Code:** `frontend/components/DemoBar.tsx` (`fixed bottom-4 … z-[1000]`).
- **Fix:**
  - Hide or collapse it while the live call modal is open, e.g. to a small corner chip.
  - Or move it to the top.
  - Or make the modal reserve bottom space.
  - Check on a phone width (iPhone 13).

### P4. Owner decision needed: may the tutor explain in Egyptian when asked?
- The student said "ممكن تشرحي بالمصري" in an English lesson. The **English-only reply rule** for language lessons (engine `languageTurnPipeline`) keeps the tutor in English. Ask Mohamed whether a short Egyptian explanation is allowed when the learner asks or is clearly stuck. Don't change it without his answer.

### P5. Known trade-off from #312
In English lessons the first sentence is voiced before the "praise then correction" fix can run on it. So the tutor might open with praise on a wrong answer; later sentences are still fixed. The owner knows. Undo only if he asks.

### P6. Egyptian accuracy in English lessons
#345/#346 decode Arabic speech in English lessons with **Whisper (`language="ar"`)**, not the Omnilingual Egyptian pool, to avoid waking an L40S for every English lesson and a cold start of about 40 s. Egyptian may come out closer to MSA than in Arabic lessons. Revisit if the owner complains.

---

## 6. Other open items (not urgent)

- **Turn setup timing:** read the real per-step breakdown from one live call (`X-Enara-Setup` header), with the owner's OK, before more latency work.
- **enara.app** (repo `EnaraAI/enara-landing`):
  - The intro video and the email-gated Anam live call are live. Anam Free is 30 min a month, so caps are 10 calls a month, 3 a day and 2 per email; custom avatar "Alex" is `3e640f55-109d-4c02-83b2-0d266892bbe3`.
  - Section previews on branches `claude/section-why-numbers` and `claude/section-how-it-works` wait for the owner's pick.
  - The owner pasted an Anam key in chat; **he must rotate it**.
- **Avatar factory** (photo → new teacher): draft PR #307. Keep it a draft. GPU stages need his GO, about $12 a teacher.
- **Egyptian STT tuning:** stopped at the gate. Tuned checkpoints lost to base on human references; this needs human-checked Egyptian data.
- **Demo student** `demo@lms-test.enara.app`: delete when the owner says «امسحه» (branch `claude/lms-demo-student-run`, `deploy/lms-test/demo-student.json` → `"action":"delete"`).

---

## 7. Useful tools

- **Lesson recorder** (real phone-like lesson with timing, barge-in and SyncNet lip sync): `deploy/lms-test/musetalk/lesson.mjs` and `plan.json` on branch `claude/lms-avatar-musetalk-lesson-run`. Push a `_run` change to trigger it. **It costs Modal credit, so ask first.**
- **Log fetch** (CPU only, near-free): branch `claude/lms-latency-check`.
- **Docs:** `docs/lms/MODAL_MOVE.md`, `docs/lms/PLAN_MUSETALK_LIVE.md`, `docs/avatar/FACTORY.md` (in PR #307).
