# Saudi curricula and questions: coverage (ENARA internal reference)

Collected 2026-12-02. **Internal reference only. Nothing here may go into the product or any repo.**
Full row-level index: `saudi_data/COLLECTION_INDEX.csv` (894 rows after the second round; copy on R2 at `INDEX/COLLECTION_INDEX.csv`).
R2 bucket: `enara-saudi-books`.

## Totals

| Category | Files on R2 (new this round) | Size | Notes |
|---|---|---|---|
| A1/A2 textbooks, 1447 edition | 133 new (123 `books/` + 10 `english-books/`) + 161 earlier (bucket root) = 294 | 4.33 GB new; 4.45 GB earlier | official MOE PDFs via wajibati.net mirror (1 advert page prepended). All 133 new files are iText-produced like iEN exports; edition 1447 is inferred from mirror upload dates (Aug 2025 to Feb 2026) because the cover year is not in the text layer and covers were not visually checked one by one |
| Teacher guides | 0 new (first round); 20 in second round, see below | – | only PE: the 10 earlier PE files are MOE's دليل المعلم (PE has no student book) |
| A3 curriculum docs | 69 | 0.19 GB | ETEC framework + evaluation standards, ETEC teacher-licence subject standards and test guides (45), MOE study-plan guides ed. 1443-1447 + curriculum-development overview, IEA encyclopedia chapters, OECD review |
| B1 official questions | 30 | 0.16 GB | ETEC Qudurat/GAT (AR+EN), Tahsili/SAAT (AR+EN) trial tests + guides (16); IEA TIMSS 2011 G4/G8 maths+science and PIRLS/prePIRLS 2011 released items with scoring guides (6 zips, EN); PISA released items (7) + PISA 2025 framework (EN) |
| B2 third-party exams (sample) | 78 | 0.41 GB | madty.net (64), wajibati.net (14); 49 with answer model found in text, 8 confirmed visually, 14 unverified image PDFs, 7 questions-only |
| Link-only catalogue rows | 17 | – | blocked or permission-gated sources and third-party site catalogue |

New storage this round: **about 5.1 GB** (budget 8 GB). Duplicates skipped by sha256: 3.

## Coverage matrix (subject group x stage)

Books = student books on R2 (semesters present across the stage, grades with at least one book).
Curriculum doc: subject-level documents are ETEC teacher-licence standards (they describe subject content
expected of teachers), not grade-level student standards; the grade-level national subject standards were not found.
Q&A = exams with an answer model found (text match or visual check). Official items (ETEC/IEA/PISA) are counted separately below.

| Subject group | Stage | Lang | Books | Teacher guide | Curriculum doc | Q&A (3rd-party) |
|---|---|---|---|---|---|---|
| arabic | primary | ar | ✓ S1+S2 (g01, g02, g03, g04, g05, g06) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework); PIRLS encyclopedia (EN) | 0 |
| arabic | intermediate | ar | ✓ S1+S2 (g07_int1, g08_int2, g09_int3) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework) | 3 |
| arabic | secondary | ar | ✓ S1+S2 (g10_sec1, g11_sec2, g12_sec3) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework) | 3 |
| math | primary | ar | ✓ S1+S2 (g01, g02, g03, g04, g05, g06) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework); IEA encyclopedia (EN) | 2 |
| math | intermediate | ar | ✓ S1+S2 (g07_int1, g08_int2, g09_int3) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework); IEA encyclopedia (EN) | 4 |
| math | secondary | ar | ✓ S1+S2 (g10_sec1, g11_sec2, g12_sec3) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework) | 5 |
| science | primary | ar | ✓ S1+S2 (g01, g02, g03, g04, g05, g06) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework); IEA encyclopedia (EN) | 4 |
| science | intermediate | ar | ✓ S1+S2 (g07_int1, g08_int2, g09_int3) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework); IEA encyclopedia (EN) | 4 |
| science | secondary | ar | ✓ S1+S2 (g10-12_sec_unverified, g10_sec1, g11_sec2, g12_sec3) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework) | 8 |
| english | primary | en | ✓ S1+S2 (g01, g02, g03, g04, g04-06_unverified, g05, g06) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework) | 0 |
| english | intermediate | en | ✓ S1+S2 (g07_int1, g08_int2, g09_int3) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework) | 3 |
| english | secondary | en | ✓ S1+S2 (g10_sec1, g11_sec2, g12_sec3) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework) | 3 |
| islamic | primary | ar | ✓ S1+S2 (g01, g02, g03, g04, g05, g06) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework) | 0 |
| islamic | intermediate | ar | ✓ S1+S2 (g07_int1, g08_int2, g09_int3) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework) | 0 |
| islamic | secondary | ar | ✓ S1+S2 (g10-12_sec_unverified, g10_sec1, g11_sec2, g12_sec3) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework) | 2 |
| social_studies | primary | ar | ✓ S1+S2 (g04, g05, g06) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework) | 2 |
| social_studies | intermediate | ar | ✓ S1+S2 (g07_int1, g08_int2, g09_int3) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework) | 2 |
| social_studies | secondary | ar | ✓ S1+S2 (g10-12_sec_unverified, g10_sec1, g11_sec2, g12_sec3) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework) | 2 |
| digital | primary | ar | ✓ S1+S2 (g04, g05, g06) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework) | 0 |
| digital | intermediate | ar | ✓ S1+S2 (g07_int1, g08_int2, g09_int3) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework) | 2 |
| digital | secondary | ar | ✓ S1+S2 (g10-12_sec_unverified, g10_sec1, g11_sec2, g12_sec3) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework) | 2 |
| life_skills | primary | ar | ✓ S1+S2 (g01, g02, g03, g04, g05, g06) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework) | 1 |
| life_skills | intermediate | ar | ✓ S1+S2 (g07_int1, g08_int2, g09_int3) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework) | 0 |
| life_skills | secondary | ar | ✓ S1+S2 (g10_sec1, g11_sec2, g12_sec3) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework) | 1 |
| art | primary | ar | ✓ S1+S2 (g01, g02, g03, g04, g05, g06) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework) | 2 |
| art | intermediate | ar | ✓ S1+S2 (g07_int1, g08_int2, g09_int3) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework) | 1 |
| art | secondary | ar | ✓ S1+S2 (g10-12_sec_unverified, g11_sec2) | ✗ | ✓ (ETEC teacher-licence subject standards + general framework) | 0 |
| pe | primary | ar | ✗ | ✓ PE book is the دليل المعلم (S1 only) | ✓ (ETEC teacher-licence subject standards + general framework) | 2 |
| pe | intermediate | ar | ✗ | ✓ PE book is the دليل المعلم (S1 only) | ✓ (ETEC teacher-licence subject standards + general framework) | 2 |
| pe | secondary | ar | ✓ S1+S2 (g11_sec2) | ✓ PE book is the دليل المعلم (S1 only) | ✓ (ETEC teacher-licence subject standards + general framework) | 2 |
| critical_thinking | primary | ar | ✗ | ✗ | ◐ general framework only | 0 |
| critical_thinking | intermediate | ar | ✓ S1+S2 (g09_int3) | ✗ | ◐ general framework only | 0 |
| critical_thinking | secondary | ar | ✓ S1+S2 (g10-12_sec_unverified, g12_sec3) | ✗ | ◐ general framework only | 1 |

Official items with keys (not in the matrix): Qudurat GAT 2 AR trial tests + EN trial + guides; Tahsili scientific AR trial test + guide; SAAT EN trial tests (2); TIMSS 2011 G4/G8 maths and science (all released items + keys + scoring guides); PIRLS 2011 + prePIRLS released passages; PISA maths/reading/science released items (EN). ETEC teacher-licence guides (24) include sample items with answer keys.

## Per-grade gaps in the textbook set (after this round)

- **Grade 6 English S2**, **grade 3 life skills S2**, **PE S2 (all grades)**: not on the mirror.
- **Grade 10 maths S2** and several grade 10-12 S2 courses: not on the mirror. Secondary (Musarat) is course-based, so many courses run in one semester only; an S1-only row is often complete.
- **Grade 12 S1/S2 present** (40 books: maths, physics, chemistry S1, earth & space, human body systems, AI, cybersecurity, functional writing, literary studies, law, fiqh, etc.). Track membership of each course is not mapped.
- 13 earlier files are still labelled `grade10-12_sec_unverified` / `grade04-06_unverified`.
- **1448 edition: none collected.** The mirrors posted only 1448 distributions, tests and solutions; no 1448 student-book PDFs. Exception spotted: English *Top Goal 3* (grade 6, new in 1448) exists on wajibati only as image files whose nature (book vs. solutions) could not be confirmed, so it was not stored.
- **Teacher guides (دليل المعلم) for all subjects except PE: none.** Not on any mirror checked (wajibati, wajibi, madty, almualm, mhtwyat). The official host `iencontent.ien.edu.sa` is reachable but its **TLS certificate has expired**; the iEN portal returns 502. TLS checks were not bypassed.
- **Activity books / workbooks:** none confirmed. English `nshat` (workbook) files on wajibati are image-only and appear to be answer/solution files, so they were not stored.
- **English editions of Saudi maths/science:** none found.


## Teacher guides and answer keys (added 2026-12-02, second round)

Goal: answer keys for the textbook exercises. Official 1447 teacher guides (دليل المعلم) for the core subjects were **not obtainable**: no mirror hosts them, and the official host `iencontent.ien.edu.sa` has an expired TLS certificate (not bypassed); `www.ien.edu.sa/teacher` returns 502 through our proxy. So the answer keys collected are mainly **complete solution files (حلول)** from madty.net ("موقع مادتي"): the MOE student-book pages with every exercise answered, split by unit/chapter. They are third-party work, not MOE answer keys.

| Category | Files | Size | Where on R2 |
|---|---|---|---|
| Solutions, priority-1 subjects g1-9 (Arabic, maths, science, English SB+AB, social) | 296 | 3.45 GB | `solutions/<stage>/<grade>/<subject>/...` |
| Solutions, secondary (1446 3-term madty files + 1447 chemistry 1 + Mega Goal solved workbooks 1447/1448 from wajibati) | 39 | 0.55 GB | `solutions/secondary/...` (+1 g03 1448 workbook) |
| Solutions, Islamic studies g1-9 (توحيد/حديث/فقه/تفسير, دراسات إسلامية) | 41 | 0.51 GB | `solutions/<stage>/<grade>/islamic/...` |
| Teacher guides (real دليل المعلم) | 20 | 0.25 GB | `teacher-guides/...` |
| Link-only official teacher guides (expired cert) | 10 rows | - | index only |

Total new storage this round: **about 4.7 GB** (budget 6 GB). Every stored file passed: %PDF header, pdfinfo, page count >= 3, sha256 recorded, and a low-resolution render of page 2 and a middle page checked by eye (contact sheets).

Editions: madty uploads Jul 2025 - May 2026 are recorded as **1447**; uploads from Jun 2026 as **1448** (inferred from upload date; the mirror re-posted most books in June 2026, file sizes are close to the 1447 ones, so 1448 copies were only taken where the 1447 set was missing or where the book is new in 1448, e.g. Top Goal 3, grade 6). Where a 1447 set lacked chapters, the missing chapters come from the 1448 posting, so a few books mix editions (edition is per file in the index).

Legend: Sol = complete solutions of the student book; AB = solved activity book/workbook; TG = official teacher guide; number = edition (47 = 1447, 48 = 1448, 46 = 1446, 45 = 1445). T2/T3 = term of the older 3-term system.

| Grade | Arabic | Maths | Science | English | Social | Islamic | PE | Digital |
|---|---|---|---|---|---|---|---|---|
| g01 | S1: Sol47<br>S2: Sol47 | S1: Sol47<br>S2: Sol47 | S1: Sol47<br>S2: Sol47 | S1: AB47+Sol47<br>S2: AB47+Sol47 | ✗ | S1: Sol47<br>S2: Sol47 | S1: TG47<br>S2: TG46 | ✗ |
| g02 | S1: Sol47<br>S2: Sol47 | S1: Sol47<br>S2: Sol47 | S1: Sol47<br>S2: Sol47 | S1: AB47+Sol47<br>S2: AB47+Sol47 | ✗ | S1: Sol47<br>S2: Sol47 | S1: TG47<br>S2: TG46 | ✗ |
| g03 | S1: Sol47+TG(1430 trial)<br>S2: Sol47 | S1: Sol47<br>S2: Sol47 | S1: Sol47<br>S2: Sol47 | S1: AB47+AB48+Sol47<br>S2: AB47+Sol47 | ✗ | S1: Sol47<br>S2: Sol47 | S1: TG47<br>S2: TG46 | ✗ |
| g04 | S1: Sol47<br>S2: Sol47 | S1: Sol47<br>S2: Sol47 | S1: Sol47+Sol48<br>S2: Sol47 | S1: AB47+Sol47<br>S2: AB47+Sol47 | S1: Sol47+Sol48<br>S2: Sol47 | S1: Sol47<br>S2: Sol47 | S1: TG47<br>S2: TG46 | all: TG45 |
| g05 | S1: Sol47<br>S2: Sol47 | S1: Sol47<br>S2: Sol47 | S1: Sol47<br>S2: Sol47 | S1: AB47+Sol47<br>S2: AB47+Sol47 | S1: Sol47<br>S2: Sol47 | S1: Sol47<br>S2: Sol47 | S1: TG47<br>S2: TG46 | all: TG45 |
| g06 | S1: Sol47<br>S2: Sol47 | S1: Sol47+Sol48<br>S2: Sol47 | S1: Sol47<br>S2: Sol47 | S1: AB48+Sol48 | S1: Sol47<br>S2: Sol47 | S1: Sol47<br>S2: Sol47 | S1: TG47<br>S2: TG46 | ✗ |
| g07 | S1: Sol47<br>S2: Sol47 | S1: Sol47+Sol48<br>S2: Sol47 | S1: Sol47<br>S2: Sol47 | S1: AB47+Sol47<br>S2: AB47+Sol47 | S1: Sol47<br>S2: Sol47 | S1: Sol47<br>S2: Sol48 | S1: TG47<br>S2: TG46 | ✗ |
| g08 | S1: Sol47<br>S2: Sol47 | S1: Sol48+TG?(ch5 excerpt, grade unverified)<br>S2: Sol47 | S1: Sol47<br>S2: Sol47+TG(old Obeikan ed.) | S1: AB48+Sol47<br>S2: AB48+Sol48 | S1: Sol47<br>S2: Sol47 | S1: Sol47<br>S2: Sol48 | S1: TG47<br>S2: TG46 | ✗ |
| g09 | S1: Sol47<br>S2: Sol47 | S1: Sol48<br>S2: Sol47 | S1: Sol47<br>S2: Sol47 | S1: AB47+Sol47<br>S2: AB48+Sol48 | S1: Sol47<br>S2: Sol47 | S1: Sol47<br>S2: Sol48 | S1: TG47<br>S2: TG46 | ✗ |
| g10 | ✗ | T3: Sol46 | S1: Sol47<br>T2: Sol46 | S1: AB47+AB48+TG44(Mega Goal x.1)<br>S2: AB47 | ✗ | ✗ | S1: TG47 | ✗ |
| g11 | T2: Sol46 | ✗ | T2: Sol46 | S1: AB47+AB48+TG44(Mega Goal x.1)<br>S2: AB47<br>T2: AB46+Sol46 | ✗ | ✗ | S1: TG47 | ✗ |
| g12 | ✗ | T3: Sol46 | ✗ | S1: AB47+AB48<br>S2: AB47<br>T2: AB46+Sol46 | ✗ | ✗ | S1: TG47 | ✗ |

Also held, not in the grid: We Can! Teacher's Guides 1, 2 and 5 (McGraw-Hill adaptation 2023; grade mapping unverified), law applications teacher guide (grade 12, 1445, unverified), PE teacher guides S2 1446 for g1-9 (g01/g03 semester unverified).

### Still missing (answer keys)

- **Official 1447/1448 teacher guides for Arabic, maths, science, English, social studies, Islamic studies: none.** Only obtainable from iEN in a normal browser on a valid connection. The only official teacher-guide URLs seen on any reachable page are the 1448 PE ones (listed in the index as `link only (expired cert)`): `https://iencontent.ien.edu.sa/Storage/PdfFiles/GE-PE-K01-SM1-Tspr-TG1.pdf` ... `GE-PE-K06-...`, `GE-ME-K07..K09-SM1-Tspr-TG1.pdf`. Teacher guides sit under the same `Storage/PdfFiles/GE-<PE|ME|SE>-K<grade>-SM<sem>-<code>-TG<n>.pdf` scheme; the subject codes for other subjects were not seen, so no URLs were guessed.
- **Official activity books as blank MOE PDFs:** not collected (English activity books exist only as solved copies on the mirrors).
- **Social studies g1-3:** no such subject. **Secondary (g10-12), 1447 2-semester:** solutions only for chemistry 1 (g10 S1) and English workbooks; maths, physics, biology, Arabic (الكفايات اللغوية) are 1446 3-term solutions for some terms only; social studies, Islamic studies and most track courses: none.
- **Grade 6 English S2, grade 8-9 English S2 1447:** only 1448 postings exist.

## Curriculum documents still missing

- National Curriculum Framework (الإطار الوطني للمناهج) from the National Curriculum Center (sncc.gov.sa, HTTP 403 from here). Only the ETEC 2nd-edition draft standards framework (2022) is held.
- ETEC learning-area standards per subject (Arabic, maths, science...), and scope-and-sequence (المدى والتتابع) per subject: no official download found. PE teacher guides contain PE scope & sequence tables.
- MOE Arabic PISA guides: old MOE links 404 after the site rebuild.

## Questions still missing

- **STEP (English test):** ETEC publishes no sample or guide PDF (product page checked through ETEC's CMS API).
- **Tahsili theoretical track:** info sheet only, no trial test.
- **MOE-released finals / model answers, central exams (الاختبارات المركزية 1448) and MOE/Madrasati/iEN question banks:** not public or not reachable.
- **TIMSS/PIRLS in Arabic** and items after 2011 (restricted-use): need IEA permission. **PISA in Arabic:** OECD test page 403 from here; Arabic released PDFs not found.

## Licence risks

| Source | Status | Risk |
|---|---|---|
| MOE textbooks (via wajibati/wajibi mirrors) | MOE copyright; MOE terms allow personal, non-profit educational use only **[ARR]** | No product use, no text ingestion, without written MOE permission. Mirror copies add an advert page; covers verified only on samples |
| ETEC (Qiyas tests, guides, framework, teacher-licence docs) | "جميع الحقوق محفوظة لهيئة تقويم التعليم والتدريب" **[ARR]** | Reference/format only; item reuse needs ETEC licence |
| MOE study-plan guides | MOE copyright **[ARR]** | Facts (period counts) fine to cite; no copying |
| IEA TIMSS/PIRLS released items | **[NC]** non-commercial, educational and research only; prior notice/permission for assessments or learning materials | **No commercial use** without IEA written permission; passages may carry third-party copyright |
| OECD PISA released items (ACER/NCES copies) | OECD copyright; terms page not readable (403) **[unclear]** | Treat as non-commercial until confirmed |
| Third-party exam sites (madty, wajibati, almualm) | No licence; teacher-made content, sites disclaim ownership **[ARR]** | Real authors unknown; internal reference only. almanahj.com explicitly forbids commercial reuse **[NC]** |
| CC BY-SA / CC BY-NC | None of the stored files carries a CC licence. Earlier-flagged NC/SA datasets (LAILA, ArabicMMLU, EXAMS, GATmath) were **not** collected |  |

## Needs Mohamed

1. **Teacher guides, activity books and the 1448 edition:** download from iEN on a Saudi connection or a normal browser (iencontent.ien.edu.sa has an expired TLS certificate from here; www.ien.edu.sa 502), or ask MOE/NCC for the PDFs.
2. **Written MOE permission** before any textbook content is used beyond internal reference.
3. **ETEC:** request the learning-area standards documents, STEP sample material, and a licence if Qiyas-style items are ever reused.
4. **IEA:** permission request (secretariat@iea.nl) for Arabic TIMSS/PIRLS items and any commercial use; ETEC is the Saudi national centre.
5. **National Curriculum Center (sncc.gov.sa):** blocked here (403); someone in KSA should check for the national curriculum framework and scope-and-sequence documents.
