# Calm tutor chat + tutor reactions (lms-test)

Owner picks, 18 Dec 2026: concept "A · Calm" from the four chat concepts, then "Yes, after Calm" for tutor reactions.
Plan doc and moving mockups were shared with the owner before the build.

## What changes (both tutor chats: the course tutor in CoursePage, the floating tutor in AIAssistant)
- **Thinking:** a turning spark with a soft shimmer on "Thinking…" (Arabic "يفكّر…") replaces the bouncing dots and the spinner. "Visualize" shows "Drawing a picture…" with a picture placeholder.
- **Messages rise in** gently (320 ms).
- **Words fade in:** while a reply streams (course tutor), each new word fades in; a reply that arrives whole (floating tutor) fades in as a quick cascade. Code is left alone.
- **Pictures and lesson diagrams:** a soft placeholder until loaded, then blur to sharp.
- **Next-step chips** under the latest reply: "Give me a hint", "Quiz me on this", "Explain it simpler" (Arabic when the reply is Arabic). A tap sends the chip's prompt.
- **Tutor reactions:** at most one emoji on the learner's message: 🎉 right answer, 👍 partly right or right in other words, 🤔 wrong ("let's look again"), 💡 a real question now and then (not twice within 3 replies). Read from the model's own trusted hidden grading line in the same call: no extra model call, no extra cost. None on off-topic, unsafe or fallback turns. Stored as `meta.reaction` on the tutor reply. Engine switch `tutorReactions` (in ENARA_ENGINE_V2, lms-test flags manifest).
- **Reduce motion:** every animation stops with the device setting, or when `<html data-reduce-motion="true">` is set (hook for the teacher-set accessibility preset).

## Files
- `frontend/components/tutor/TutorMotion.tsx`, `tutorMotion.css` (new), `TutorText.tsx`, `MessageContent.tsx`, `pages/CoursePage.tsx`, `components/AIAssistant.tsx`, `types.ts`
- `backend/src/services/tutorReaction.ts` (new), `tutor.controller.ts`, `engineV2.ts`, `models/TutorMessage.ts`
- Tests: `backend/test/tutorReaction.test.ts`, `e2e/tests/85-tutor-calm-chat.spec.ts`

## Cost
None. test.enara.app stays frozen; this is lms-test only.
