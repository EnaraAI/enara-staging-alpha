# Saudi demo guided tour

An on-screen tour that takes a viewer through the Saudi demo on their own. It spotlights one thing at a time, with an arrow and a short callout in fusha Arabic, right to left.

## Who sees it
- Only `admin@riyadh.school.enara.app` and `student01@riyadh.school.enara.app` (school SA-RIYADH-DEMO).
- Only while the switch `LMS_SA_DEMO_TOUR` is `true`. It is set in `deploy/lms-test.flags.json`, so lms-test only.
- test.enara.app: frozen until Mohamed reopens.
- Every other account: nothing changes. The page does not even ask the server.

## How it works
- Gate: `GET /api/sa-demo-tour` (`backend/src/saudi/demoTour.ts`) answers `{on}`. It reads nothing from the database and writes nothing.
- Overlay: `frontend/components/saDemoTour/SaDemoTour.tsx`, mounted once in `frontend/index.tsx`.
- Steps: `frontend/components/saDemoTour/steps.ts`.
- The tour opens by itself the first time in a browser. After that, the small «ابدأ الجولة» button (bottom left) starts it again.
- Buttons: Next, Back, Skip, a step counter. Keys: Esc skips; left arrow is Next.
- While the tour is open, the page underneath takes no clicks. Next does the moving: it opens the step's page (`/sa/...` or a main-app page) and, for a report, presses the list row's own open button (a read).
- Progress is kept in this browser's localStorage (`enara_sa_demo_tour_v1`), so the tour continues across page loads.
- Phone width: the callout spans the screen and sits above or below the spotlight, or at the bottom.

## The steps (the read-only demo script)
- Leader (14 steps): dashboard («Need attention», topics to re-teach) → `/sa` analysis (maths test, levels, approved plans) → import (look only) → table of specifications → lesson plan → parent report → behaviour report → NAFS readiness → teacher portfolio → time saved → end.
- Student (4 steps): home (pick up where you left off, next steps) → results → end.

## Never
The tour never points at, or tells the viewer to press: Start call, AI draft or re-draft, Visualize, Quick assessment, typing a tutor message, running Import, Explanation, My progress, Study plan. `FORBIDDEN_TARGETS` in `steps.ts` lists them, and the unit test checks every step against it.

## Tests
- Unit: `backend/test/saudiDemoTour.test.ts` (gate on/off, demo email vs other email, no session; the steps' order and the forbidden list).
- E2E: `e2e/tests/73-saudi-demo-tour.spec.ts` (first step renders, Next advances, also to `/sa/analysis`; student at phone width; a teacher sees nothing).
- Other E2E scenarios that sign in as the two demo accounts set `enara_sa_demo_tour_v1` to `{"hidden":true}`, so the tour stays out of their way.
