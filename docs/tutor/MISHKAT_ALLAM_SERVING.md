# Mishkat (ALLaM-7B + LoRA r3): serving contract

**What it is**
- The round 3 adapter, approved by the owner on 2 Dec 2026, served for **lms-test only**. saudi.enara.app is the same deployment; test.enara.app never uses it.
- Results behind it: `docs/tutor/MISHKAT_7B_RESULTS.md`.
- Code: `deploy/modal/mishkat-allam/app.py`. Deploy: `.github/workflows/mishkat-allam-deploy.yml`.

## Where it runs
| Item | Value |
|---|---|
| Modal app | `mishkat-allam`, class `Mishkat`, a separate app (the old `mishkat` app keeps running until the LMS switch flips) |
| Model | `humain-ai/ALLaM-7B-Instruct-preview`, commit `a28dd1e…`, licence Apache-2.0 |
| Adapter | LoRA `r3` from the Modal volume `mishkat-7b-ft` |
| Hardware | vLLM 0.8.5 on 1× L40S per container; up to 3 containers; up to 32 requests in flight per container |
| Scale | to zero, 5 min after the last request |
| Version string | `mishkat-allam-r3-a28dd1e` |

## Auth and settings (lms-test Vercel project `enara-lms-test`, production only)
- `MISHKAT7B_ENDPOINT` (plain): the base URL, for example `https://<workspace>--mishkat-allam-mishkat-web.modal.run`.
- `MISHKAT7B_TOKEN` (Sensitive): sent as `Authorization: Bearer <token>`.
  - The same value is in the Modal secret `mishkat-allam-auth` (key `MISHKAT7B_TOKEN`).
  - It is never printed or committed.
  - Without it, `/grade` and `/warm` return 401.

## Endpoints
### `POST /grade`
**Request (one answer):**
```json
{
  "lang": "ar",
  "type": "essay",
  "subject": "لغتي",
  "grade_level": 6,
  "question": "اكتب فقرة عن أهمية القراءة.",
  "model_answer": "optional",
  "rubric": [
    {"id": "grammar_accuracy", "title": "صحة القواعد",
     "levels": [{"points": 0, "descriptor": "..."}, {"points": 1, "descriptor": "..."}, {"points": 2, "descriptor": "..."}]}
  ],
  "answer": "نص إجابة الطالب"
}
```
- **`lang`:** `ar` or `en`.
- **`type`:** `essay` or `short_answer`.
- **`rubric`:** any criteria, in any order, each with 2 or more levels.
  - The service sorts levels by `points` and returns the chosen level's `points` value.
  - The model was trained on varied rubrics (subsets, orders, Arabic or English titles, 2- and 3-level scales, "content" and "overall" criteria), so it reads the rubric it is given.
- **`model_answer`:** optional. It is appended to the question, as in training, and helps content criteria.
- **`subject`, `grade_level`:** accepted and logged by the caller; not used by the model.
- **`source`** (optional; added 2 Dec 2026, backward compatible): `{"kind": "passage" | "transcript", "text": "..."}`, for humanities questions on a passage and listening questions on a recording's transcript.
  - It goes into the prompt as `Source (passage|transcript):` just before the answer, in the same format the model was trained on.
  - **Size cap:** ALLaM's whole context is 4,096 tokens (rubric, question, answer and the reply all have to fit). So the source gets whatever room is left, at most 2,000 tokens, about 1,500 English words or 1,000–1,300 Arabic words. A longer source is cut and ends with a note («…النص مقطوع» / "[… source truncated]"). The response then says `"sourceTruncated": true`.
  - A 6k-token source cannot fit this model. For long passages, send only the part the question is about.
  - **Until the round 4 adapter is live,** the field is accepted but left out of the prompt (`"sourceUsed": false`), because r3 was never trained with a source. Keep sending source-based items to v3b until `sourceUsed` is `true`.
  - **Source-based rubrics:** the humanities and listening rubrics are the checklist `point_1..point_n` (0–1 each, titled with the point), `accuracy_vs_source` (0–2) and `structure` (essay 0–2, short answer 0–1).

**Response:**
```json
{
  "version": "mishkat-allam-r3-a28dd1e",
  "criteria": [
    {"id": "grammar_accuracy", "level": 1, "reason": "...", "confidence": 0.93}
  ],
  "sourceUsed": false,
  "sourceTruncated": false,
  "latency_ms": 2400
}
```
- **`level`:** the `points` of the chosen level, or `null` if the model's JSON could not be read for that criterion. That happened on 0–2% of essays in the evaluation; treat it as "no mark" and fall back.
- **`reason`:** one short line, in the language of the answer.
- **`confidence`** (0–1): the probability of the chosen level digit, renormalised over that criterion's valid levels, from the token logprobs (top 5) at that position. It is 0.0 when the level is `null`.

**Batch:** `{"items": [request, …]}` with 1–64 requests. The answers are graded together on the GPU.
- Response: `{"version", "results": [{"criteria": […], "sourceUsed", "sourceTruncated"}, …], "latency_ms"}`, in the same order as the items.

**Errors:**
- `400`: bad JSON, missing `answer` or `rubric`, a criterion with fewer than 2 levels, or a malformed `source` (kind must be `passage` or `transcript`, text a string).
- `401`: no token or wrong token.

### `GET /health`
- No auth. Returns `{"ok": true, "version", "loadSec"}`.
- Calling it starts a container if none is running.

### `POST /warm`
- Auth required. Loads the model (if no container is running, this call pays the cold start) and returns `{"ok": true, "version", "loadSec"}`.
- Call it when a teacher opens a grading screen, so the first `/grade` is fast.

## Behaviour notes for the backend
- **Deterministic:** temperature 0. Up to 700 output tokens.
- **Merge guard:** keep the existing guard. Mishkat may never raise a score above v3b's. A 1-level disagreement goes to the teacher.
- **Low confidence:** suggest sending it to the teacher (for example below 0.6).
- **Fusha rule:** the Arabic training labels follow it (colloquial = grammar error; hamza, taa and alif misspellings = mechanics). The model's marks lean that way.
- **Timeouts:** allow about 5 minutes for a cold call, or warm first. A warm call is a few seconds.

## Measured numbers
Deploy run 46907194292, 2 Dec 2026, 1× L40S. The probe answers were written for the probe; no student data was used.

**Host:** `enaraai--mishkat-allam-mishkat-web.us-east.modal.run`. lms-test's `MISHKAT7B_ENDPOINT` holds the full URL.

| Measure | Value |
|---|---|
| Cold start | model load 148 s, plus container start: about 2.5–3 min in all |
| Warm `/grade`, one answer | 1.7–2.7 s (6 calls; Arabic essay about 2.2–2.7 s, English short answer about 1.7 s) |
| Batch `/grade`, 16 answers | 2.4 s in total, about 0.15 s per answer |
| Without the token | HTTP 401 |

- **Confidence values seen:** 0.56–1.00. The lowest were English content (0.56) and Arabic mechanics (0.59), both borderline cases.

**Cost per call** (Modal L40S list price about $1.95/h, about $0.00054 per GPU-second):

| Case | Cost |
|---|---|
| Warm, one answer at a time | about $0.001 |
| Batched | about $0.0001 per answer |
| One cold start | about $0.08–0.10 |
| Idle tail after the last request (5 min) | about $0.16 |

- A school day with occasional bursts costs roughly the GPU minutes it is awake.
- Keeping one container warm costs about $1.95/h. For school hours (8 am–4 pm, Sunday–Thursday) that is about $15.6 a day; the old app has a scheduled warm-up you can copy if wanted.
