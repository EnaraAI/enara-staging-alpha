# Full live-lesson stack on ONE card (6 Dec, owner request)

- Goal: how many students one GPU card holds with brain + voice + listening + avatar in ONE container, and the real
  cost per student-hour (target 50 EGP = $0.93).
- Card: H100 80 GB. Brain = Gemma 4 31B 4-bit (same weights and vLLM 0.34.0 as tutor-gemma, ~20 GB), share 0.45 of
  memory; voice VoxCPM2 + LoRA e1_s1400; listening Omnilingual 1B; avatar half body, idle cache, 20 fps.
- Test app: `enara-fullstack-card` (ephemeral `modal run`, stops with the run). Branch `claude/lms-fullstack-card`.
  Copies the card harness of `claude/avatar-live-factory`; no other branch or app is touched.
- Per student: real recorded clip (Egyptian / fusha / English) streams into the listener -> saved real ENARA tutor
  prompt (21 Nov, ~3.5k in / 100 out) -> brain -> voice -> avatar. Teacher speaks ~45% of the time.
- The shared LiveKit gateway is not used (it routes load tests to the colleague's app): avatar frames go to a
  counting sink at the source (fps / gaps measured there; WebRTC encode not counted).
- Smoke: 1 student, 2 min. Ramp: 2, 4, 6, 8, 12 students, 3 min each, stop at the first failing level.
- Pass (every student): avatar 20 fps, near-zero underruns; voice first audio p95 < 1 s, RTF < 1; listening final
  p95 < 1.5 s, no lost sentence ends; brain first token p95 < 1 s; 0 errors.
- Budget: $2.00 GPU in total; the driver stops before a level that would pass it. test.enara.app: frozen until
  Mohamed reopens.
