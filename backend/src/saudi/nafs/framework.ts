import { NAFS_CATALOGUE, NAFS_OUTCOME_COUNTS, NAFS_OUTCOMES_SOURCE, type NafsBranch, type NafsOutcome, type NafsSubBranch, type NafsSubjectCatalogue } from './outcomes2026';

// NAFS (نافس, ETEC's national assessments) catalogue for practice items (Saudi pack PR 12, outcome level since PR 13).
//
// OFFICIAL: every outcome and indicator of «وثيقة نواتج التعلم للاختبارات الوطنية … 2026م» (ETEC, الإصدار الثالث, PDF of 28 Jan 2026),
// loaded verbatim in outcomes2026.ts: reading (domain 2) for grades 3/6/9, maths (4) for 3/6/9, science (5) for 6/9; codes
// grade-domain-branch-subbranch-serial. Headings and names are shown as published, with the document's quirks (reading codes are all
// G-2-1-1-n although outcomes 2-3 sit under «الفهم القرائي»; grade 6 maths sub-branch 3-3 has no printed name; maths branch 4 is
// «الإحصاء والاحتمالات»). The question counts per section are official (school guide 2026). The document gives NO weights: the
// per-branch shares below are DERIVED from the number of outcomes, labelled «مشتق من عدد النواتج — ليس وزناً رسمياً», and used only to
// balance practice tests. Multiple choice only, four options (أ-د).
export type NafsSubject = 'reading' | 'math' | 'science';
export type NafsGrade = 3 | 6 | 9;

export const NAFS_DISCLAIMER = 'تدريب على نمط نافس — ليست أسئلة رسمية';
export const NAFS_AI_DRAFT_LABEL = 'مسودة للمعلم';
export const NAFS_SHARE_LABEL = 'مشتق من عدد النواتج — ليس وزناً رسمياً';
export const NAFS_SOURCE = { title: NAFS_OUTCOMES_SOURCE.title, issuer: NAFS_OUTCOMES_SOURCE.issuer, edition: 'الإصدار الثالث 2026م', date: '28 يناير 2026م (تاريخ ملف PDF)', url: NAFS_OUTCOMES_SOURCE.url, label: 'OFFICIAL' };
export const NAFS_COUNTS = NAFS_OUTCOME_COUNTS;
export const NAFS_FORMAT_NOTE = 'اختبارات نافس من نوع الاختيار من متعدد فقط، بأربعة بدائل (أ-د) (دليل المدرسة الإرشادي 2026م، دليل الطالب 2026م).';
/** Official questions per section (دليل المدرسة الإرشادي لاختبارات نافس الوطنية 2026م، ص 7؛ دليل التطبيق 2026م). */
export const NAFS_QUESTION_COUNTS: Record<NafsGrade, Partial<Record<NafsSubject, number>>> = { 3: { reading: 20, math: 20 }, 6: { reading: 20, math: 25, science: 25 }, 9: { reading: 20, math: 25, science: 25 } };
export const NAFS_COUNTS_SOURCE = { title: 'دليل المدرسة الإرشادي لاختبارات نافس الوطنية', edition: '2026م', url: 'https://media.etec.gov.sa/media/ys1mstka/دليل-المدرسة-الإرشادي-لاختبارات-نافس-الوطنية.pdf' };

/** The document's quirks, shown as published (Arabic, for the page). */
export const NAFS_QUIRKS = [
  'القراءة: رموز النواتج كلها بالصيغة (الصف-2-1-1-رقم)، مع أن الجدول يضع الناتجين الثاني والثالث تحت عنوان «الفهم القرائي»؛ ويُطبع رقم هذا المجال الفرعي 1-2 في الصفين الثالث والتاسع و2-1 في الصف السادس. نعرض الرموز والعناوين كما نُشرت.',
  'الرياضيات، الصف السادس: لا يحمل المجال الفرعي 3-3 (النواتج 6-4-3-3-1 إلى 3: وحدات القياس، والمحيط والمساحة، والحجم) عنواناً مطبوعاً في الوثيقة، فنعرضه بلا اسم.',
  'الرياضيات: اسم المجال الرابع في جداول 2026 «الإحصاء والاحتمالات».',
  'العلوم، الصف التاسع: عنوان المجال الفرعي 1-1 مطبوع «1-» دون الرقم الثاني.',
];
export const UNNAMED = 'مجال فرعي بلا اسم في الوثيقة الرسمية';

/** The official practice forms (نماذج تهيئة) and the application guide: links only (their reproduction terms are not published). */
export const NAFS_OFFICIAL_FORMS = {
  title: 'نماذج رسمية من هيئة تقويم التعليم والتدريب',
  note: 'روابط إلى ملفات الهيئة كما نشرتها في صفحة نافس (etec.gov.sa/ar/programs/nafs). لا تُنسخ أسئلتها إلى بنك المدرسة؛ شروط إعادة نشرها غير منشورة.',
  page: 'https://etec.gov.sa/ar/programs/nafs',
  forms: [
    { grade: 3, form: 'أ', lang: 'ar', url: 'https://media.etec.gov.sa/media/xrsnq2oo/preparation-form-a-3rdgrade-ar.pdf' },
    { grade: 3, form: 'ب', lang: 'ar', url: 'https://media.etec.gov.sa/media/e0mdmekl/preparation-form-b-3rdgrade-ar.pdf' },
    { grade: 6, form: 'أ', lang: 'ar', url: 'https://media.etec.gov.sa/media/j2pgnt0a/preparation-form-a-6thgrade-ar.pdf' },
    { grade: 6, form: 'ب', lang: 'ar', url: 'https://media.etec.gov.sa/media/y5tljfa2/preparation-form-b-6thgrade-ar.pdf' },
    { grade: 9, form: 'أ', lang: 'ar', url: 'https://media.etec.gov.sa/media/zhpbzrhn/preparation-form-a-9thgrade-ar.pdf' },
    { grade: 9, form: 'ب', lang: 'ar', url: 'https://media.etec.gov.sa/media/yn3l35gc/preparation-form-b-9thgrade-ar.pdf' },
    { grade: 3, form: 'A', lang: 'en', url: 'https://media.etec.gov.sa/media/00ibr5qx/preparation-form-a-3rdgrade-en.pdf' },
    { grade: 3, form: 'B', lang: 'en', url: 'https://media.etec.gov.sa/media/2bgjsxnq/preparation-form-b-3rdgrade-en.pdf' },
    { grade: 6, form: 'A', lang: 'en', url: 'https://media.etec.gov.sa/media/imrkygcq/preparation-form-a-6thgrade-en.pdf' },
    { grade: 6, form: 'B', lang: 'en', url: 'https://media.etec.gov.sa/media/tnvfkfbs/preparation-form-b-6thgrade-en.pdf' },
    { grade: 9, form: 'A', lang: 'en', url: 'https://media.etec.gov.sa/media/qhplapuc/preparation-form-a-9thgrade-en.pdf' },
    { grade: 9, form: 'B', lang: 'en', url: 'https://media.etec.gov.sa/media/ojohfbyq/preparation-form-b-9thgrade-en.pdf' },
  ],
  guide: { title: 'دليل التطبيق - نافس 2026', edition: '2026م', url: 'https://media.etec.gov.sa/media/t01bnlik/دليل-التطبيق-نافس-2026.pdf' },
};

// Bloom 1-6 -> the subject's three official cognitive levels (the document defines them per subject; it does not tag outcomes).
const LEVEL_OF_BLOOM = (bloom: number) => (bloom <= 2 ? 0 : bloom === 3 ? 1 : 2);
export const NAFS_LEVELS = [{ key: 'knowledge', blooms: [1, 2] }, { key: 'application', blooms: [3] }, { key: 'reasoning', blooms: [4, 5, 6] }] as const;
export function nafsLevelOf(bloom: number, subject: string = 'math') {
  const s = NAFS_CATALOGUE.find((x) => x.key === subject) ?? NAFS_CATALOGUE[1];
  const i = LEVEL_OF_BLOOM(bloom);
  return { key: NAFS_LEVELS[i].key, label: s.cognitiveLevels[i]?.name ?? '' };
}

/** The NAFS level for a school grade: grades 1-3 practise for grade 3, 4-6 for grade 6, 7-9 for grade 9 (the content each test covers). */
export const nafsGradeFor = (grade: number): NafsGrade | null => (grade >= 1 && grade <= 3 ? 3 : grade <= 6 ? 6 : grade <= 9 ? 9 : null);

const subjectDef = (subject: string) => NAFS_CATALOGUE.find((s) => s.key === subject);
const gradeDef = (subject: string, grade: number) => subjectDef(subject)?.grades.find((g) => g.grade === grade);
export const subBranchName = (sb: NafsSubBranch) => sb.name ?? UNNAMED;

/** One outcome by its code, with where it sits (subject, grade, branch, sub-branch). */
export function findOutcome(code: string): { subject: NafsSubjectCatalogue; grade: NafsGrade; branch: NafsBranch; subBranch: NafsSubBranch; outcome: NafsOutcome } | null {
  for (const s of NAFS_CATALOGUE) for (const g of s.grades) for (const b of g.branches) for (const sb of b.subBranches) for (const o of sb.outcomes) {
    if (o.code === code) return { subject: s, grade: g.grade as NafsGrade, branch: b, subBranch: sb, outcome: o };
  }
  return null;
}

/** DERIVED share of each branch: its outcomes / the outcomes of the grade and subject. Never an official weight. */
export function derivedShares(subject: string, grade: number) {
  const g = gradeDef(subject, grade);
  if (!g) return [];
  const total = g.branches.reduce((n, b) => n + b.subBranches.reduce((m, sb) => m + sb.outcomes.length, 0), 0);
  const questions = NAFS_QUESTION_COUNTS[grade as NafsGrade]?.[subject as NafsSubject] ?? 0;
  return g.branches.map((b) => {
    const outcomes = b.subBranches.reduce((m, sb) => m + sb.outcomes.length, 0);
    const share = total ? outcomes / total : 0;
    return { branch: b.code, name: b.name, outcomes, share: Math.round(share * 1000) / 10, notionalItems: Math.round(share * questions * 10) / 10 };
  });
}

/** The catalogue for one grade, for the page: subjects, official question counts, branches with derived shares, sub-branches, outcomes. */
export function frameworkFor(grade: NafsGrade) {
  return NAFS_CATALOGUE.filter((s) => s.grades.some((g) => g.grade === grade)).map((s) => {
    const g = gradeDef(s.key, grade)!;
    const shares = derivedShares(s.key, grade);
    return {
      key: s.key, label: s.label, domainCode: s.domainCode, questions: NAFS_QUESTION_COUNTS[grade][s.key] ?? 0, outcomeCount: g.outcomeCount, indicatorCount: g.indicatorCount, pdfPages: g.pdfPages,
      levels: s.cognitiveLevels.map((l) => l.name),
      branches: g.branches.map((b) => ({
        code: b.code, name: b.name, printedHeading: b.printedHeading, share: shares.find((x) => x.branch === b.code)!,
        subBranches: b.subBranches.map((sb) => ({ code: sb.code, name: subBranchName(sb), named: sb.name !== null, printedHeading: sb.printedHeading, note: sb.note ?? null, outcomes: sb.outcomes.map((o) => ({ code: o.code, text: o.text, indicators: o.indicators })) })),
      })),
    };
  });
}

// Items written before PR 13 were tagged with ENARA keys (domain / sub-domain, maths): their branch and sub-branch codes.
export const LEGACY_KEYS: Record<string, string> = {
  numbers: '1', algebra: '2', geometry: '3', data: '4', numbers_sets: '1-1', operations: '1-2', patterns: '2-1', expressions: '2-2', shapes: '3-1',
  measurement_g3: '3-2', coordinates: '3-2', measurement_g9: '3-3', statistics: '4-1', analysis: '4-2', probability: '4-3',
  vocabulary: '1', comprehension: '2', life: '1', physical: '2', earth: '3',
};

/** Where an item sits: its outcome, or (items written before PR 13) its branch and sub-branch codes. */
export function placeOf(item: { subject: string; grade: number; domain: string; subdomain: string; outcome?: string | null }) {
  const o = item.outcome ? findOutcome(item.outcome) : null;
  if (o) return { branch: o.branch, subBranch: o.subBranch, outcome: o.outcome };
  const g = gradeDef(item.subject, item.grade);
  const bc = LEGACY_KEYS[item.domain] ?? item.domain; const sc = LEGACY_KEYS[item.subdomain] ?? item.subdomain;
  const branch = g?.branches.find((b) => b.code === bc) ?? null;
  return { branch, subBranch: branch?.subBranches.find((sb) => sb.code === sc) ?? null, outcome: null };
}

// The official sample items' texts (NAFS guides 2025-2026): drafted items are compared against them so that ENARA never presents a copy
// of an official item. Only the short quoted parts are kept, for the comparison.
export const OFFICIAL_SAMPLE_TEXTS = [
  'ما مرادف كلمة عابرة ثابتة طارئة مضطربة أصيلة',
  'استنتاج مترادفات وأضداد المفردات الواردة في النص المقروء وتمييز المفردات المتشابهة في المعنى',
  'استخراج الأفكار الرئيسة والفرعية والضمنية للنص المقروء',
  'وصف عمليتي الضرب والقسمة خمس وثلاثون وردة توزع على خمس مزهريات بالتساوي',
  'جمع الأعداد الكلية ضمن سبع منازل وطرحها عدد زوار المكتبة 1221 1625 5012',
  'تحليل البيانات باستخدام مقاييس النزعة المركزية متوسط عدد الأزهار في عشرة أيام',
  'يمثل المجتمع الحيوي حدد موقع الغابات الاستوائية المطيرة على الخريطة',
  'تتبع بعض التغيرات التي حدثت للأرض نتيجة للنشاط البشري نسبة كود البناء',
];
