# LMS redesign plan: simpler for every role, Enara Spark look

Scope: lms-test.enara.app only. test.enara.app is frozen until Mohamed reopens it.

## Rollback point: the classic design
- The classic design is lms-test-live at commit `62cb61d9` (Merge PR #313), 10 Dec 2026.
- A tag `design-classic-2026-12-10` on that commit marks it. Mohamed creates it, because the session cannot push tags.
- Steps 2 to 7 ship behind a switch, `uiDesign: 'classic' | 'spark'`. The classic screens stay in the code until the new ones are stable.
  - Going back means flipping the switch: no code change and no deploy.
- Step 1, the sign-in change, is small and goes back with a revert pull request.
- If a step breaks lms-test, a revert pull request of that step's merge takes the site back to the commit before it.
  - The revert goes through the same E2E suite and auto-deploy.

## Principles
- Each role starts on its "Today" page.
- At most 7 menu items for each role.
- Each job lives in one place only.
- The account's role opens the right portal; there is no portal picker.
- The Enara Spark look:
  - cards with an icon, the change and the trend;
  - text no smaller than 12px;
  - Arabic and RTL on every page.

## Steps (one pull request each, E2E green before merge)
1. **One sign-in form.** The portal tabs go away; the role opens its portal. The page design stays as it is. A "Parent?" link opens the parents' options. *This PR.*
2. **Shared shell and cards.** Adds the sidebar, top bar and card components, behind `uiDesign`.
3. **Student and Kids.** 5 items: Home (with the study plan), My courses, Assignments, Tutor, Progress (with results).
4. **Teacher.** 7 items: Today, Classes, Assessments, Grading, Lesson plans, Content, Ask Enara.
   - Assessments is one flow: create → review → assign.
5. **School admin and academic manager.** Overview, People, Classes & courses, Assessments, Insights, AI tutor, and Settings.
   - Insights is one page with 5 tabs. The academic manager sees it read-only.
6. **ENARA team.** 5 groups: Overview, Schools, Money, Platform, Learning data.
7. **Saudi tools** move inside the shell. Parents and Bus keep their layout and get the new look.

## Done for each step
- The E2E suite passes on the pull request.
- The pipeline merges, deploys to lms-test and runs the health check.
- The report is one line per deploy.
