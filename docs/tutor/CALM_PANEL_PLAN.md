# Calm Sheet tutor panel (lms-test)

Mohamed picked "A · Calm Sheet" on Dec 18, 2026 from three panel concepts (canvas "ENARA tutor chat concepts"). His pick is the go. lms-test only; nothing that costs money.

## What changes
- Students get a light panel in both themes. Staff (data assistant) keep today's look.
- Header: spark mark that gets a turning ring while the tutor thinks, "ENARA Tutor", and a subtitle that shows a shimmering "Thinking…" while it works. Close button.
- Chat / History is a segmented switch with a sliding white knob.
- Messages: tutor text with a small star, student bubble in soft grey, reactions and chips as before.
- Composer: pill input with mic and a round blue send button. No "Powered by" footer, no bottom bar (bar removed in PR #392).
- Reduce motion (device setting or ENARA's own switch) stops the ring and the knob slide. RTL slides the knob the other way.

## Files
- `frontend/components/AIAssistant.tsx` (a `calm` flag for students, new class names, all testids kept)
- `frontend/components/tutor/tutorMotion.css` (`.tm-sheet-*` styles)
- `e2e/tests/86-tutor-calm-chat.spec.ts` (checks the new header and switch, screenshot `86-tutor-calm-panel`)

## Done
E2E passes on the PR, the pipeline deploys to lms-test, the health check passes.
