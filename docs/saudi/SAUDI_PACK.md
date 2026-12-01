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
- **Sign-in:** every account uses the password in Vercel as `SEED_USER_PASSWORD` (not in the repo). Admin `admin@riyadh.school.enara.app`; teachers `noura.alotaibi@`, `fahad.alshehri@`, `sara.aldosari@riyadh.school.enara.app`; students `student01@` … `student32@riyadh.school.enara.app`.
- **Open:** sign in at https://lms-test.enara.app/sa (or https://saudi.enara.app/sa once the domain is live), or use "أدوات المدارس السعودية" in the staff menu.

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

## NAFS-style practice (PR 12)

Switch: `LMS_SA_NAFS_SCHOOLS`. Page: `/sa/nafs` («التدريب على نمط نافس»). Every screen and every practice test carries «تدريب على نمط نافس — ليست أسئلة رسمية». ENARA never presents the items as official.

- **Framework (OFFICIAL):** the domains and sub-domains are from ETEC's 2026 learning-outcomes document (3rd edition): reading (vocabulary, comprehension), maths (numbers, algebra, geometry and measurement, data and probability) and science (life, physical, earth and space). The tested grades are 3, 6 and 9. Grades 1–3 practise at grade-3 level, 4–6 at grade 6, and 7–9 at grade 9. The cognitive levels are المعرفة والفهم / التطبيق / الاستدلال, and Bloom 1–6 maps onto them. The maths sub-domain codes are shown as published (e.g. 9-4-2-2). Reading and science sub-domains carry no code, because their numbers were not in the research notes; none is invented. Per-domain weights were not found and are not used.
- **Format:** multiple choice only, four options (أ–د), as NAFS 2025–2026.
- **Items:** «صياغة بالذكاء الاصطناعي» drafts 1–5 items for one sub-domain and Bloom level with the school's metered AI (feature `sa_nafs_items`; the daily cap and the test-spend cap apply). If a cap is reached, no items are drafted and the Arabic notice is shown. A teacher can also write an item. Every item is tagged to its domain, sub-domain and Bloom level.
- **Free checks (no paid judge):** exactly four distinct options and one answer (after Arabic normalisation); no «كل ما سبق» / «لا شيء مما سبق»; an answer much longer than the others is flagged; answer words that appear in the stem are flagged; stem, passage, option and sentence length for the grade; mostly Arabic text; similarity to the official sample items of the NAFS guides (blocked at Jaccard ≥ 0.5) and to the school's own bank (warning). A problem blocks approval; a warning is shown.
- **Teacher approval:** an item is a draft until a teacher approves it, and an edit sends it back to draft. Only approved items go into a practice test. The test is created as a draft ENARA test, which the teacher publishes and assigns as usual, so learners see nothing before that.
- **Readiness:** per class and per student, by domain, from released practice tests. The levels are مستعد ≥ 80%, يقترب 60–79% and يحتاج إلى دعم < 60%. These are ENARA defaults, labelled as such, and a domain is rated only after three answers.
- **Demo school:** nine approved maths items written by ENARA (grade-9 framework) and a released practice test for 7A (seed saudi-v9).

## Privacy

A Saudi national id (رقم الهوية / السجل المدني) is never stored, not even hashed. An import file that has one may use it only in memory during that request.
