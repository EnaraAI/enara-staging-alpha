# Modal move (8 Dec 2026)

The `enaraai` Modal workspace was disabled at 10:10 AM Cairo time. With the owner's approval, the live lms-test services moved to the second Modal account, workspace `mohamedsaberelkholy` (GitHub secrets `MODAL2_TOKEN_ID` and `MODAL2_TOKEN_SECRET`). The move workflows are on branch `claude/lms-modal-move` (`.github/workflows/modal-move*.yml`).

| Service | App | Address on the new workspace | Key |
|---|---|---|---|
| Live teacher | `avatar-live-body` | `https://mohamedsaberelkholy--avatar-live-body-speak.us-east.modal.run` (the gateway on the owner's server points to it) | derived `avatar-live/v1` (Modal secret `avatar-factory-auth`) |
| Mishkat7B grader | `mishkat-allam` | `https://mohamedsaberelkholy--mishkat-allam-mishkat-web.us-east.modal.run` | derived `mishkat7b/v1` (`mishkat-allam-auth`) |
| Voice | `enara-voice` | `https://mohamedsaberelkholy--enara-voice-tts.us-east.modal.run` | derived `enara-voice/v1` |
| Listening | `enara-listen` | `https://mohamedsaberelkholy--enara-listen-listen-web.us-east.modal.run` | derived `enara-listen/v1` |
| Tutor model | `tutor-relay`, in front of the shared endpoint `deepseek-tutor` (DeepSeek V4.1 Flash 1017, billed per token) | `https://mohamedsaberelkholy--tutor-relay-web.us-east.modal.run/v1` | derived `tutor-llm/v1`; the relay holds the Modal proxy token in the secret `tutor-llm-proxy` |

**Derived keys.** Each key is HMAC-SHA256 with key = `MAINTENANCE_CI_TOKEN` (the GitHub secret `LMSTEST_MAINTENANCE_TOKEN`) over the label, the same scheme voice and listening already used. The server computes each key itself, and the Modal secret holds the same value. Nobody sets a key by hand.

**Billing.** Credits pay for compute. Per-token use of the shared endpoint goes on the account's card, because Modal does not apply plan credits to it. The relay logs one `TUTOR_RELAY_DAY` line per request, with the Cairo day's requests and tokens. The same counts are kept in the Modal Dict `tutor-relay-usage`.

**What stayed on enaraai:**
- The head-only worker (`avatar-live`).
- The LivePortrait rollback renderer's files. The MuseTalk card on the new workspace has no LivePortrait fallback.
- Factory characters, and the avatar factory.
- The old CPU Mishkat scorer (switch `mishkatSplit`). It fails soft to v3b.
- Gemma.
- Research volumes. The research workflows (`avatar-mt-*`, `enara-voice-cost`) still use the old token.

**Switching back.** Use the `enaraai` addresses in `deploy/lms-test.flags.json` and the `MODAL_TOKEN_*` secrets in the four workflows (`avatar-live-musetalk`, `enara-listen`, `enara-voice`, `lms-test-musetalk-lesson`). Without `MAINTENANCE_CI_TOKEN`, the server keeps using its own `AVATAR_FACTORY_TOKEN`, `MISHKAT7B_TOKEN` and `TUTOR_LLM_API_KEY`.
