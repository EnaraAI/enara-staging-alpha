# Saudi pack (Saudi Phase 1)

Owner-approved plan: Saudi Phase 1, 30 Nov 2026. lms-test only (also reachable as saudi.enara.app, the same Vercel project and database). test.enara.app is frozen until Mohamed reopens it.

## Switches (per school, off by default)

Same pattern as `KT_ENGINE_ON_SCHOOLS`: each switch is a comma list of school ids (`backend/src/saudi/flags.ts`). Every feature also needs the pack.

| Switch | What | PR |
|---|---|---|
| `LMS_SA_PACK_SCHOOLS` | Saudi settings at `/sa/settings` | PR 0 |
| `LMS_SA_IMPORT_SCHOOLS` | Noor / Madrasati Excel import and export at `/sa/import` | PR 1 |
| `LMS_SA_ANALYSIS_SCHOOLS` | Test analysis and remedial plans at `/sa/analysis` | PR 2 |
| `LMS_SA_SPEC_SCHOOLS` | Table of specifications at `/sa/spec` | PR 3 |
| `LMS_SA_LESSONS_SCHOOLS` | Lesson plans on the school's template at `/sa/lessons` | PR 4 |
| `LMS_SA_PARENTS_SCHOOLS` | Parent report and WhatsApp share at `/sa/parents` | PR 5 |
| `LMS_SA_BEHAVIOUR_SCHOOLS` | Behaviour notes and the periodic report at `/sa/behaviour` | PR 6 |
| `LMS_SA_PORTFOLIO_SCHOOLS` | Teacher performance file at `/sa/portfolio` | PR 7 |
| `LMS_SA_TIMESAVED_SCHOOLS` | Time saved dashboard at `/sa/time` | PR 8 |

On lms-test each is set to `SA-RIYADH-DEMO` only (`deploy/lms-test.flags.json`). Off: every `/api/sa` route answers 404 and the link is hidden.

## Settings (editable defaults)

Kept on the school (`Institution.saPack`), edited by the school admin; teachers and academic managers read them. `backend/src/saudi/config.ts`.

PR 10 checked every default against the official documents (research of 1 Dec 2026). The settings page shows the source, the edition and the part beside each value. "غير موثّق رسمياً" appears only where the source is not official.

| Setting | Default | Source |
|---|---|---|
| Semesters | 2 (from 1447 AH) | OFFICIAL: MOE news, 5 Aug 2025 |
| Mark models | نموذج 2 maths/science: 40 + written 20 + final 40. نموذج 3 Arabic/English: 40 + oral and written 20 + final 40. نموذج 1 Islamic studies: 40 + 60. نموذج 4 social studies and critical thinking: 40 + written 60. نموذج 5 art, PE, life skills: 40 + 60. نموذج 6 digital skills: 40 + 60. نموذج 7 secondary sciences: 40 + 20 + 40. The 40 is «المهام الأدائية والمشاركة والتفاعل» | OFFICIAL: دليل توزيع درجات المواد الدراسية 2025م |
| Pass rules | 50, plus the conditional 20% of the written final in subjects with a final | OFFICIAL: الإجراءات التنفيذية 2025م, 3-11 / 4-11 |
| Grade bands, grades 3–9 | ممتاز (أ) 90, جيد جداً (ب) 80, جيد (ج) 70, مقبول (د) 50, راسب (ر) <50 | OFFICIAL: الإجراءات التنفيذية 2025م, 5-3 |
| Grade bands, secondary | ten bands from ممتاز مرتفع (أ+) 95 to راسب (ر) <50 | OFFICIAL: same, 5-5 |
| Plans per band | راسب, مقبول → علاجية; جيد → تعزيزية; جيد جداً, ممتاز → إثرائية | ENARA default (no official rule) |
| Grades 1–2 | levels متفوق 95, متقدم 85, متمكن 75, غير مجتاز; Arabic and maths are marked out of 100 | OFFICIAL: الإجراءات التنفيذية 2025م, 2-2-1 and 2-3. The settings quote the contradiction with 2-2-12 |
| Behaviour | 80 positive + 20 distinguished; deductions 1/2/3/10/15 by degree; attendance 100, 1 per unexcused day | OFFICIAL: الإجراءات 3-21 / 3-23, دليل التوزيع نماذج 10–11, قواعد السلوك والمواظبة (5th ed.). The settings quote the contradiction on secondary absence over 10%. ENARA's points per note are ENARA's |
| Performance file | 11 elements and weights (10% each, 5% for تهيئة بيئة تعليمية and الإدارة الصفية); rating 1–5 | OFFICIAL: الدليل الإرشادي لإدارة الأداء الوظيفي, 2nd ed. 2026, p. 14 |
| Evidence per element (شواهد) | what ENARA gathered, plus the teacher's own items | UNVERIFIED: the official guide has no list |
| Lesson template | first four fields from Madrasati's «إعداد الدروس»: lesson path, lesson type, learning mode, required learning item | OFFICIAL: Madrasati teacher guide, 7 Jan 2026, p. 55. The other fields are common ones, not an official form |
| Noor export columns | detected by synonyms (including the official 2025 component names); the teacher confirms | UNVERIFIED: no current official Noor guide; the 2012 guide is obsolete |

The demo school's settings are rewritten by the seed (batch saudi-v7) so lms-test shows the official defaults.

## The Saudi school on lms-test

"مدارس الرياض الأهلية (تجريبية)" (`SA-RIYADH-DEMO`), `backend/src/maintenance/fullSeed/saudiPlan.ts`: an admin, 3 teachers (Maths, Science, لغتي), 3 classes (two of الأول المتوسط, one of الثاني الابتدائي), 32 students with school student numbers, a released end-of-term test per subject with results across all five levels, and a maths question bank (a draft test) for tables of specifications. Made-up names; no national id anywhere.

- **Written by the deploy pipeline:** the step "Saudi school" (`node deploy/lms-test/cli.mjs saudi-seed`) after the health check, once per seed batch (`saudi-v5`); it never fails or rolls back a deploy.
- **By hand (maintenance token):** `POST /api/maintenance/full-seed` with `{"action":"run-saudi"}`, `ensure-saudi`, `remove-saudi` or `saudi-status`. Rows are listed in `seed_registry` under batch `saudi-v5`, so `remove-saudi` deletes exactly them.
- **Sign-in:** every account uses the password in Vercel as `SEED_USER_PASSWORD` (not in the repo). Admin `admin@riyadh.school.enara.app`; teachers `noura.alotaibi@`, `fahad.alshehri@`, `sara.aldosari@riyadh.school.enara.app`; students `student01@` … `student32@riyadh.school.enara.app`. Parents (seed saudi-v11, 6 Dec 2026) `parent01@` … `parent13@riyadh.school.enara.app`: parent01 (father) and parent02 (mother) of student01 and his grade 2 brother student25, parent03 of student13 and student26, one parent each for ten more learners (parent13's link still pending); consent given; weekly summaries on Thursday afternoon, Riyadh time.
- **Test account on the live tutor (seed saudi-v13, owner go, 7 Dec 2026):** `tester01@riyadh.school.enara.app` (learner, same seed password) in the trial class «الأول المتوسط (تجريبي)» (`GRP-SA-7T`), taught by the English teacher `reem.alharbi@riyadh.school.enara.app`. Its one course, English, is the MOE student book of grade 7 (first intermediate), semester 2, 1447 (SuperGoal 1, units 9-16 and their Workbook pages: 10 lessons). The seed has titles and page numbers only. `.github/workflows/sa-book-load.yml` downloads the book from its direct source link, reads the pages with OCR (the file is scanned), and the English teacher uploads one text file per lesson (`deploy/lms-test/sabook/`). The book's text is never in the repository. The live call gets the lesson's passages through the engine switch `avatarSources` (`backend/src/services/liveSources.ts`).
- **Open:** sign in at https://lms-test.enara.app/sa (or https://saudi.enara.app/sa once the domain is live), or use "أدوات المدارس السعودية" in the staff menu.
- **Guided tour (switch `LMS_SA_DEMO_TOUR`, lms-test only):** an Arabic spotlight tour of the read-only demo for `admin@` and `student01@` only. See `docs/saudi/SA_DEMO_TOUR.md`.

## Noor / Madrasati import (PR 1)

At `/sa/import` a teacher (their own classes) or the school admin (the whole school) uploads an .xlsx or .csv export.

1. **Read:** parser `read-excel-file` 9.3.20 and writer `write-excel-file` 4.1.1 (both MIT; npm audit on 30 Nov 2026: no advisories for them or their dependencies). Files up to 700 KB, 3,000 rows; the old .xls format is refused with a message.
2. **Headers:** the real Noor and Madrasati headers could not be verified, so the header row (or two merged rows) is found by Arabic synonyms per field (`backend/src/saudi/import/headers.ts`): name, school student number, national id, grade, section, subject, semester, each mark-distribution component, total, absence. The mapping screen shows every column with its guessed field; the teacher can change or ignore any. The school's last mapping is offered again.
3. **Dry run:** matched / not matched / not imported, with the reason for each row. Learners are matched by school student number, else by normalised Arabic name and class (ال، أ/إ/آ→ا، ة/ه، ى/ي and diacritics; "عبد الله" = "عبدالله"; first and family name when the file lists four names and ENARA fewer).
4. **Import:** each changed grade is an append-only grade-ledger entry, reason `external_import`, source `noor` or `madrasati` (old value → new value, who, when). Not KT evidence. Re-importing the same file adds nothing. Absence stays on the import record.
5. **Export:** the import's own column layout, filled with the learners and their current ledger values; the national id column stays empty.

Fixtures (made up): `backend/test/fixtures/saudi` (`generate.ts` writes them).

## Test analysis and plans (PR 2)

At `/sa/analysis` a teacher (the tests of the classes they teach) or the school admin opens a test with released results:

- **Report:** learners, average, pass rate (the school's pass mark); mastery per objective (and how many learners reached the school's mastered level, 80 by default); missed skills (objectives below it); correct answers per Bloom level; the five grade bands with counts and percentages (official bands; the plan per band is ENARA's). One class or all classes.
- **Plans:** one per group (ضعيف/مقبول → علاجية, جيد → تعزيزية, جيد جداً/ممتاز → إثرائية, as the school's levels say). "Draft" makes one model call through the AI gateway (`askForJson`, feature `sa_group_plan`: metered and tracked), in formal Arabic, with the subject, the group's levels and missed objectives, never a learner's name. With no model (paused, unconfigured, failed) the draft comes from a template. The teacher edits and approves; an approved plan is not changed.
- **Tutor focus:** approving a remedial or reinforcement plan adds each learner's missed objectives to their "errors to work on" (`errorCode` `teacher_plan`, usable at once), the list the tutor works from (`workOn`).
- **Print:** "طباعة / حفظ PDF" prints the report (A4, right to left) with the school's logo and name; the browser saves it as PDF. No server-side PDF library.

## Table of specifications (PR 3)

At `/sa/spec` a teacher (their subjects) or the school admin makes the standard two-way table for a test: the subject's learning objectives down the side, the Bloom levels تذكر، فهم، تطبيق، تحليل، تركيب، تقويم across the top (stored as the revised taxonomy: تركيب = create, تقويم = evaluate), weights on both (relative: lessons, pages or percentages; the level weights 20/25/25/15/5/10 are an editable default, not an official one).

- **Cells:** items = topic weight × level weight × number of items, rounded so that every row, column and the total add up exactly.
- **Build:** the test is filled cell by cell from the school's own questions with that objective and Bloom level (tests built from tables and unreviewed AI drafts excluded). When the teacher ticks it, the cells still short are drafted through the AI gateway (`generateAssessmentDraft`, one call per topic, formal Arabic) for the teacher to review. Whatever is still missing is a coverage warning (per cell), with the coverage percentage. The result is a draft test in the assessment builder.
- **Print:** the table and the built test print (A4, right to left) with the school's name.

## Lesson plans (PR 4)

Switch `LMS_SA_LESSONS_SCHOOLS`. At `/sa/lessons` a teacher prepares a lesson on the school's template:

- **Template:** no official MOE lesson-plan form was found, so the fields are the ones commonly used: الأهداف السلوكية، التمهيد، مفردات الدرس، الاستراتيجيات (التعلّم النشط)، الوسائل والمصادر، مهارات التفكير، التقويم المرحلي، التقويم الختامي، غلق الدرس، الواجب، الربط بالواقع. The school admin renames, adds or hides fields in `/sa/settings` ("نموذج تحضير الدروس"). Every screen says it is not an official form.
- **Objectives:** from the chosen lesson of the subject, or from a table of specifications (PR 3), written as behavioural objectives («أن يتمكّن الطالب من …»).
- **Storage:** an ordinary lesson plan of the existing lesson planner (`lesson_plans`; one section per field, kind `sa:<field>`); saving keeps a version. Plans are private to their author; the school admin may read them.
- **Print:** A4, right to left, with the school's name and logo and signature lines.

## Parent report and WhatsApp (PR 5)

Switch `LMS_SA_PARENTS_SCHOOLS`. At `/sa/parents` a teacher (their classes) or the school admin opens a learner's report:

- **Content:** strengths (objectives at 80% or more in released results, or the mastery model), skills that need support (the objectives of the teacher's approved plans first, then objectives under 65%), home suggestions in Arabic (the parents app's own code-written suggestions, `parents/recommendations`), released results with the school's levels, attendance, and behaviour once PR 6 is on for the school (hidden before).
- **Print:** A4, right to left, school name and logo.
- **WhatsApp:** "إرسال عبر واتساب" opens `https://wa.me/<number>?text=…` (or without a number) with a short formal message the teacher reviews and edits first, and a link to the report. ENARA sends nothing; no WhatsApp Business API.
- **The guardian's number** comes only from the parent's own profile (`ParentProfile.whatsappNumber`, active link, owner first). Missing: WhatsApp opens with no number.
- **The link** `/sa/r/<token>` needs no sign-in. It is HMAC-signed, expires after 14 days, can be revoked, and stops working when the school's switch is off. A share row (`sa_report_shares`) records who shared and when; no phone number or message text is stored. Deleted with the learner.

## Behaviour notes (PR 6)

Switch `LMS_SA_BEHAVIOUR_SCHOOLS`. At `/sa/behaviour`:

- **Notes:** a teacher notes a learner of their classes from a fixed list: positive (مشاركة، انضباط، تعاون، واجبات، مبادرة، احترام) or needs follow-up (ضعف المشاركة، عدم الانضباط، التأخر، ضعف التعاون، عدم إنجاز الواجبات، استخدام غير مناسب للأجهزة). An optional comment of at most 140 characters is refused when it mentions health, family or personal circumstances, a phone number, an email or a link. The author may delete a note within 24 hours; the principal at any time.
- **Mark:** default إيجابي 80 + متميز 20 (official, 2025; editable in the settings). The base starts at 80, and each follow-up note takes off 2. Each positive note adds 2 to the distinguished part, up to 20. ENARA chose this way of counting; the screen says so.
- **Periodic report:** academic (released results: count, average, the school's level) and behaviour, per learner and period, printable. It is for the principal (the school admin) and the student counsellors the admin names in the settings (الموجّه الطلابي). A teacher sees only the learners of their classes; others see nothing.
- **Parent report (PR 5):** shows the period's behaviour (counts, mark, the most frequent positive notes) when the switch is on.
- The Saudi school has a few notes per learner (seed v5). Notes are deleted with the learner.

## Teacher performance file (PR 7)

Switch `LMS_SA_PORTFOLIO_SCHOOLS`. At `/sa/portfolio`, ملف الإنجاز organised by the school's elements.

- **Elements and weights:** the 11 official elements with their weights (performance guide, 2nd ed. 2026), editable in the settings. The evidence per element stays labelled unverified. The weights must add up to 100.

  | # | Element | Weight |
  |---|---|---|
  | 1 | أداء الواجبات الوظيفية | 10 |
  | 2 | التفاعل مع المجتمع المهني | 10 |
  | 3 | التفاعل مع أولياء الأمور | 10 |
  | 4 | التنويع في استراتيجيات التدريس | 10 |
  | 5 | تحسين نتائج المتعلمين | 10 |
  | 6 | إعداد وتنفيذ خطة التعلم | 10 |
  | 7 | توظيف تقنيات ووسائل التعلم المناسبة | 10 |
  | 8 | تهيئة البيئة التعليمية | 5 |
  | 9 | الإدارة الصفية | 5 |
  | 10 | تحليل نتائج المتعلمين وتشخيص مستوياتهم | 10 |
  | 11 | تنوع أساليب التقويم | 10 |

- **Evidence gathered from ENARA** (the teacher's own work in the period):

  | Element | Evidence |
  |---|---|
  | 6 | saved lesson plans (PR 4) |
  | 4 | the strategies written in them |
  | 10 | tests with released results in the teacher's classes, and the group plans drafted from them (PR 2) |
  | 5 | approved plans |
  | 3 | parent reports shared (PR 5) |
  | 11 | tests built from tables of specifications (PR 3) |
  | 9 | behaviour notes (PR 6) |

- **Added by the teacher:** an item per element (PLC records, initiatives, model lessons), with an optional PDF, PNG or JPEG of up to 600 KB. The file type is checked against its bytes, and the file is kept in the database. Only the teacher and the school admin can open it.
- **Print:** one file, A4, right to left, organised by element; images print inline and PDFs are listed by name. The school admin reads any teacher's file, read-only.

## Time saved (PR 8)

Switch `LMS_SA_TIMESAVED_SCHOOLS`. This is the evidence for the government route.

- **Baselines:** the manual minutes per task, editable in the settings and labelled as estimates: تحضير درس 45، تحليل نتائج اختبار 120، خطة علاجية/تعزيزية/إثرائية 60، تقرير لولي الأمر 20، جدول مواصفات وبناء اختبار 90، نقل درجات من نور أو مدرستي 60. ENARA chose these defaults; they are not measured.
- **Time in ENARA:** recorded from opening a task's screen to finishing it. Each task ends with:

  | Task | Ends when |
  |---|---|
  | Lesson | saved |
  | Test analysis | printed, or a plan approved |
  | Group plan | approved |
  | Parent report | shared |
  | Spec table | the test is built |
  | Import | confirmed |

  Each task counts once, and only when finished. It counts at least 1 and at most 120 minutes. Time saved = baseline − time in ENARA (never below 0).
- **Monthly question:** «كم وفّرت من الوقت هذا الأسبوع؟», once a month per teacher, with five fixed answers.
- **Dashboard** (`/sa/time`): the school admin sees the school by task and by teacher, plus the survey. A teacher sees their own figures.
- **Export:** a CSV case study (UTF-8 with BOM, opens in Excel) and a printable case-study page.

## AI for the demo school (PR 9)

AI is paused on lms-test for every school (`AI_PAUSED`). `AI_UNPAUSED_SCHOOLS` in `deploy/lms-test.flags.json` lists the schools for which it runs anyway: `SA-RIYADH-DEMO:5` means the demo school, with a daily cap of $5 (edit the number after the colon; no number means $5).

- **Model:** the lms-test tutor model (`TUTOR_LLM_*`, DeepSeek on Modal). No Anthropic fallback for these drafts.
- **Limits:** the school's daily cap (the lower of that number and the school's own AI budget, if it has one), then the global `AI_TEST_SPEND_CAP_USD` as the hard stop. The school's own pause still stops it.
- **Metering:** every call is recorded in the usage ledger like any other.
- **When a limit is reached:** the remedial plan is drafted from the template with the notice «بلغت المدرسة الحدّ اليومي المخصّص للذكاء الاصطناعي…»; the spec table shows the same notice in its warnings.
- Other schools are unchanged: still paused.

## Curriculum structure (PR 11)

Switch: `LMS_SA_CURRICULUM_SCHOOLS`. Page: `/sa/curriculum` («بنية المنهج»).

- **Structure:** grade → semester → subject → unit → lesson → page range. This is the order of «المسار التعليمي للحصة» in Madrasati (المرحلة ← الصف ← الفصل الدراسي ← المادة ← الوحدة ← الدرس; Madrasati teacher guide, 7 Jan 2026, p. 55; OFFICIAL).
- **Filled by the school from its own books:** paste the table-of-contents page as text, upload a `.txt` or `.csv` file (unit, lesson, first page, last page), or type it in. «صياغة بالذكاء الاصطناعي» drafts it with the school's metered model (feature `sa_curriculum_toc`); «استخراج دون ذكاء اصطناعي» uses rules only, and is also the fallback. The draft is never saved until the teacher saves it, and it is used only after the teacher confirms it («اعتماد البنية»).
- **No textbook content:** only titles and page numbers are stored. MOE textbooks are never bundled or redistributed. Photos of TOC pages are not read: the tutor model is text-only.
- **Codes:** each unit and lesson gets a stable ENARA code, `ENR-SA.<subject>.G<grade>.S<semester>.U<unit>.L<lesson>`, and every screen says it is not an official code. We found no official per-lesson outcome codes. The only official coded outcomes are NAFS's, for grades 3, 6 and 9 (ETEC 2026, used in PR 12).
- **Knowledge tracing:** `SA-MOE` is a curriculum framework on the KT subjects ar-l1, math and sci-physics (migration `2026-12-12-kt-sa-moe-framework`), like EG-NC, CAM and CEFR. On confirm, the school's objectives on a linked lesson get `{ framework: 'SA-MOE', code: <lesson code> }`.
- **Tutor:** when a chat's lesson is linked in a confirmed book, the tutor gets the book, unit, lesson and pages, and cites them («الوحدة 1: …، الدرس 3: …، الصفحات 19–23»). It never quotes the book.
- **Demo school:** grade 7 (الأول المتوسط), semester 1, for الرياضيات, العلوم and لغتي الخالدة, confirmed and linked. It is a demonstration table of contents (generic titles, illustrative pages), labelled «فهرس تجريبي للعرض (ليس فهرس الكتاب الرسمي)».

## NAFS-style practice (PR 12; official outcomes and forms since PR 13)

Switch: `LMS_SA_NAFS_SCHOOLS`. Page: `/sa/nafs` («التدريب على نمط نافس»).

ENARA supports the teacher; it never replaces the teacher. No item reaches a learner until a teacher has approved it or chosen it.

- **Catalogue (OFFICIAL):** every outcome and indicator of ETEC's «وثيقة نواتج التعلم للاختبارات الوطنية … 2026م» (3rd edition, PDF of 28 Jan 2026), loaded verbatim in `backend/src/saudi/nafs/outcomes2026.ts`.
  - **Counts:** 149 outcomes and 533 indicators. Reading (domain 2) covers grades 3, 6 and 9 (3 outcomes each); maths (4) covers grades 3, 6 and 9 (13 / 21 / 25 outcomes); science (5) covers grades 6 and 9 (33 / 48).
  - **Codes:** grade-domain-branch-subbranch-serial.
  - **Quirks, shown as published:**
    - Reading codes are all G-2-1-1-n, even for the outcomes printed under «الفهم القرائي».
    - Grade 6 maths sub-branch 3-3 has no printed name.
    - Maths branch 4 is «الإحصاء والاحتمالات».
  - **Not followed:** the English edition's extra outcome 9-5-2-1-9. The Arabic edition is followed.
- **Question counts (OFFICIAL, school guide 2026):** grade 3: reading 20, maths 20. Grades 6 and 9: reading 20, maths 25, science 25. Multiple choice only, four options.
- **Shares (DERIVED, not official):**
  - **By outcome count:** each branch's share of the outcomes, labelled «مشتق من عدد النواتج — ليس وزناً رسمياً».
  - **By the official forms:** items per branch, sub-branch and outcome in the official practice forms, labelled «توزيع مستنتج من نماذج التهيئة الرسمية — ليس وزناً رسمياً», with the number of items it rests on.
  - **Balancing:** both distributions are used only to balance practice tests. The forms' distribution is preferred only where at least one form is full length for that subject and grade. No form is full length today (they have 8–10 items per section), so balancing uses the outcome shares.
  - **No official weights:** ETEC publishes no weights and no cognitive-level distribution, and the forms state no level for any item.
- **School items:** every school item targets one official outcome and its indicators, plus a Bloom level, which is mapped to the subject's official levels.
  - **AI drafts:** the school's metered AI drafts them (feature `sa_nafs_items`; the daily cap and the test-spend cap apply). They are labelled «مسودة للمعلم».
  - **Teacher items:** a teacher can also write items.
  - **Free checks:** one correct answer, distractor rules, readability and length, Arabic, and similarity to the official sample items. A teacher must approve every item, and an edit sends it back to draft.
  - **Older items:** items written before PR 13 keep their branch and sub-branch through their old keys.
- **Official practice forms (نماذج تهيئة 2026, 12 PDFs):**
  - **What was copied:** on the owner's instruction, the forms are copied as a separate, read-only source, «نماذج تهيئة رسمية — هيئة تقويم التعليم والتدريب», generated in `backend/src/saudi/nafs/officialForms2026.ts`. Every item shows its form's title, the year and the URL.
  - **Counts:** 260 items. The Arabic forms have 13, 13, 28, 27, 26 and 27 items; the English forms have 13, 13, 25, 25, 25 and 25.
  - **Content:** each item has its printed crop (`frontend/public/nafs-forms/<form>/<n>.png`; reading passages too), the extracted text and the answer key from the form's own key page.
  - **Arabic text fix:** the Arabic PDFs encode the final/isolated ج and ب as a TAB. These are restored by their glyph width.
  - **Kept apart:** official items are never copied into the school's bank and never mixed with AI items.
  - **Mapping:** vocabulary items map to the sub-branch's only outcome («واضح»). Everything else maps by keywords to a branch or sub-branch («تقديري»), and a few are left for the teacher.
  - **Use in tests:** the teacher picks which official items go into a practice test. Only text items with a key can be picked; items with figures, tables or formulas are shown as their printed image.
  - **Links:** the links to the 12 forms and to «دليل التطبيق - نافس 2026» stay on the page.
- **Readiness:** per class and per student, by branch, sub-branch and outcome, from released practice tests. This includes official items, through their mapping. The levels are ENARA's and labelled as such.
- **Demo school:**
  - Nine approved maths items tagged to official outcomes.
  - Three reading and three science items (grade-9 level).
  - A released practice test for 7A (seed saudi-v10).

## Images in tests (PR 14)

- **Question images:** a test question may carry an optional image of the question and an optional image of its passage, each with alt text in فصحى (`image`, `passageImage` on the question). The player shows them above the options at card width (phone width included). Tapping one opens a larger view, which closes with Escape, the × button or a tap outside. It works in RTL and inside the LMS (Moodle) iframe. Scoring does not change.
- **Official items:** every item has its form's answer key, so every official item can go into a practice test.
  - An image-only item (figure, table or formula) goes in as its printed crop, served from `/nafs-forms/...` like the bank, with the passage crop when it has one. The learner picks the letter (أ–د or A–D), and the form's key is that letter.
  - The teacher picks the items. Official items stay read-only and apart from the school bank.
- **Teacher images:** a teacher can add an image to one of the school's items: PNG, JPG or WebP, up to 2 MB, with alt text required.
  - **Why 2 MB:** the existing photo upload allows 50 MB, which is above the 4.5 MB request limit of the hosting.
  - **What happens:** the item goes back to draft, and the teacher approves it again.
  - **Storage:** the image is kept in the database (`sa_question_images`), like the portfolio files. It is served like the official crops: a public, unguessable address, `/api/sa-public/question-image/<id>`. This lets the `<img>` load in the player and the LMS iframe without a sign-in header. These are question illustrations, not personal data.

## Exam-generator rubric and judge (PR 15; no fine-tuning)

- **Rubric:** one per subject and grade band (maths 3/6/9, science 6/9, reading 3/6/9), derived from the 12 official practice forms and stored as data with its source (`backend/src/saudi/nafs/rubric2026.ts`). It is labelled «مستنتج من نماذج التهيئة — ليس معياراً رسمياً».
  - **Format:** multiple choice with four options, أ–د.
  - **Lengths:** stem and passage word ranges, maximum sentence length, option length and balance.
  - **Distractors:** how they are written. In maths, each comes from a named common error. In science, they are close concepts or misconceptions. In reading, they are parallel options drawn from the text.
  - **Language and task:** the language level, and what the item asks the student to do (the forms' openers, such as «حسب النص، …»).
- **Brief:** a request for one outcome sends the model:
  - the outcome and its indicators;
  - the rubric;
  - 2–3 official text items of the same subject and grade as examples, the same branch first.
- **Judge:** every draft is judged by a second metered call (feature `sa_nafs_judge`), which solves the item without being given the key. It scores fit to the outcome (0–5) and to the rubric (0–5), and the free checks also run.
  - **Score (0–100):** 40% outcome fit, 30% rubric fit, 30% exactly one correct key that matches the item's, minus 10 for each rubric issue.
  - **Pass:** exactly one correct key, the free checks pass, and a score of at least 70.
  - **On failure:** the item is regenerated once, with the judge's reasons. If it fails again, it still goes to the teacher, flagged («مُعلَّم للمراجعة»), with the reasons.
  - **What the teacher sees:** the score, the attempts and the reasons on every draft. Every AI draft is «مسودة للمعلم», and the teacher approves or rejects it; the judge approves nothing.
- **Cost:** every call (generation and judge) is metered against the demo school's daily cap and recorded in the usage ledger. `sa-nafs-check.yml` (a push to `claude/lms-sa-15-nafs-check`) runs three real items and reports the ledger cost per item.
- **E2E:** a deterministic stand-in replaces the model in the E2E stack only (`LMS_E2E_MOCK_AI` and a `*.local` database). The deploy refuses any switch whose name contains MOCK.

## Mishkat check on lms-test (PR 16)

- **Diagnostics:** every written language answer that Mishkat was asked about now keeps `mishkat` next to its grade: the status (`used`, `unchanged`, `unavailable`), the reason when unavailable (for example `timeout`), the scorer version, and the time of the Mishkat call in ms. It is for teachers and operations only. The grade itself is unchanged: when Mishkat is down, it is exactly v3b's grade.
- **The check:** `sa-mishkat-check.yml` (a push to `claude/lms-sa-16-mishkat-check`) runs 8 Arabic answers (فصحى) and 2 English ones through the real grading path (`processAttempt`), in the demo school. Its own steps:
  - turns the school's AI grading on, and puts it back at the end;
  - uses held, closed assignments, labelled as a check;
  - uses demo 7B accounts with no parent linked.
- **Safety guard (1 Dec 2026, until Mishkat is retrained):** the first check showed Mishkat raising weak answers. So now:
  - Mishkat never raises a criterion above v3b's score. When it is higher, v3b's score stays and the reason is `mishkat_higher_kept_v3b`.
  - It may still lower a score, or confirm it.
  - Any disagreement of 1 level or more flags `graders_disagree`, and the answer goes to the teacher.
- **Output:** per answer, each criterion's score and who scored it (code, v3b or Mishkat), v3b's points where Mishkat replaced them, the flags, the engine id and Mishkat's time; and the v3b ledger rows and their cost. Mishkat itself is not on the ledger.

## Mishkat simulation on lms-test (PR 17)

- `sa-mishkat-sim.yml` runs on a push to `claude/lms-sa-17-mishkat-sim`. It grades a synthetic dataset (`mishkat-sim/dataset.json` on that branch) through the real path: v3b, then Mishkat, then the merge guard. It runs in the demo school, with route `saudi-mishkat-sim`.
- **Load:** batches of 30 answers at once, with a pause between batches.
- **Stability:** every answer marked `repeat: true` is graded a second time, in a later batch.
- **Budget:** the run stops if the v3b spend passes the budget.
- **Isolation:**
  - The simulated learners are their own records (`STU-SA-SIM-*`, a reserved `.invalid` email, no account, no parent).
  - Each class (grade) has one held, closed assessment, plus one unanswered padding question. Without it, a single answer could get the attempt-level near-pass-mark flag.
  - The school's AI-grading switches are put back at the end.
- **Output:** one record per grading in `mishkat-sim-results.json` (the run's artifact), plus a summary.

## Load fixes after the simulation (PR 18, owner-approved)

At 30 answers at once, the first simulation run got 822 HTTP 429s from the model provider. Each rejected attempt kept its whole budget reservation as "unknown cost", and together they filled lms-test's $25 test-spend cap with no real spend behind it. Four fixes:

- **18a, one-off:** `sa-release-exposure.yml` (route `release-exposure`) settles at $0 the unknown-cost reservations of attempts rejected before any work. It touches four named counters only, writes an audit event, and records the counters before and after. Real spend and the caps are untouched.
- **18b:** from now on, an attempt rejected before any work (`http_429`, `http_408`, `APIConnectionError`) settles at $0 (`aiGateway.settleCost`). Other unknown costs are unchanged.
- **18c:** model calls queue per instance (`AI_PROVIDER_CONCURRENCY`, default 6; `AI_PROVIDER_QUEUE_MS`, default 20 s, then `AI_BUSY`). A 429 is retried once, after Retry-After.
- **18d:** 25 database connections per instance on lms-test (`MONGO_MAX_POOL_SIZE` in `deploy/lms-test.flags.json`; it was 10). The frontend already retries a GET that gets a 503 with Retry-After; writes are never re-sent.

## Mishkat7B: the ALLaM-7B grader (switch `mishkat7b`, owner-approved)

- **What it grades:** written essays and short answers in any domain with an open rubric.
  - Not maths steps, spoken answers or closed items.
  - Not answers judged against a source text (a listening transcript, a humanities passage): the service does not receive the source, so v3b grades those.
- **Service:** Mishkat7B on Modal (`MISHKAT7B_ENDPOINT`, `MISHKAT7B_TOKEN`; lms-test only). The contract is in `docs/tutor/MISHKAT_ALLAM_SERVING.md`; the code is in `backend/src/assessment/grading-engine/mishkat7b/`.
- **Flow:** Mishkat7B and v3b run in parallel.
  - Mishkat7B's level on each criterion is the final score: `scoredBy` is `mishkat` and the engine id is `mishkat@<round>` (for example `mishkat@r3`; users never see the base model's name).
  - v3b writes the feedback, and its own points stay visible to the teacher as `modelPoints`.
  - There is no "never above v3b" guard for this engine. The owner approved Mishkat7B's levels as final, with the teacher approving.
- **Fallback:**
  - A timeout (10 s; a cold start takes 2–3 minutes), an error or no reply: v3b's grade.
  - A criterion with confidence below 0.5, or with no readable level (`null`): v3b's level, reason `mishkat_low_conf` or `mishkat_missing`.
  - 2 or more levels apart: flagged `graders_disagree` (the teacher's queue).
  - v3b unavailable (rate-limited or paused): Mishkat7B's confident levels stand and the answer stays flagged for the teacher, who writes the feedback.
- **Source-grounded items (switch `mishkat7bSource`):** humanities answers judged against a passage and listening answers judged against a transcript. Kept off until the Tutor session confirms the source-grounded model (round 4) passed its bar. When on, these items go to Mishkat7B with `source: {kind: "passage" | "transcript", text}`, the same text v3b uses, and the same fallback and flags apply. When off, v3b grades them.
- **Pre-warm:** opening an assignment or assessment with such items sends `POST /warm`, fire-and-forget and at most once per 5 minutes per server instance.
- **Old Mishkat:** while `mishkat7b` is on, the CAMeLBERT split (`mishkatSplit`) does not run. Its code stays.
- **Teacher review:** unchanged, including the Saudi rule that the teacher approves before release. Changing a Mishkat7B score needs a reason code, as for v3b.
- **E2E:** scenario 63, with a stand-in service that exists only in the E2E stack (`maintenance/mishkat7bMock.ts`).

## Privacy

A Saudi national id (رقم الهوية / السجل المدني) is never stored, not even hashed. An import file that has one may use it only in memory during that request.
