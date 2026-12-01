// NAFS (نافس, the national assessments of ETEC) framework for practice items (Saudi pack PR 12, docs/saudi/SAUDI_PACK.md).
//
// OFFICIAL, from «وثيقة نواتج التعلم للاختبارات الوطنية في مجالات القراءة، الرياضيات، والعلوم الطبيعية 2026م» (ETEC, الإصدار الثالث,
// https://media.etec.gov.sa/media/sszdnh2h/نواتج-التعلم-2026.pdf) and the NAFS guides (School Guide 2026, Student Guide 2025):
//   - tested grades: 3 (reading, maths: content of grades 1-3), 6 (reading, maths, science: grades 4-6), 9 (the same: grades 7-9);
//   - domains and sub-domains below; cognitive levels المعرفة (والفهم) / التطبيق / الاستدلال;
//   - multiple choice only, four options (أ-د); questions per section 2025-2026: grade 3 reading 20, maths 20; grades 6 and 9
//     reading 20, maths 25, science 25.
// Codes: the 2026 document numbers outcomes grade-domain-branch-sub-branch-serial (e.g. 6-4-1-1-1); the domain codes 2 (reading) and
// 4 (maths) and the maths branch/sub-branch numbers are as published. The science domain code and the reading and science sub-branch
// numbers were not in the research notes, so those sub-domains carry an ENARA key only (no official code is invented). Per-outcome
// codes and per-domain weights are not included (weights were not found: UNVERIFIED).
export type NafsSubject = 'reading' | 'math' | 'science';
export type NafsGrade = 3 | 6 | 9;
export interface NafsSubdomain { key: string; label: string; code: string | null; grades: NafsGrade[] }
export interface NafsDomain { key: string; label: string; code: string | null; subdomains: NafsSubdomain[] }
export interface NafsSubjectDef { key: NafsSubject; label: string; domainCode: string | null; grades: NafsGrade[]; questions: Record<number, number>; domains: NafsDomain[] }

export const NAFS_DISCLAIMER = 'تدريب على نمط نافس — ليست أسئلة رسمية';
export const NAFS_SOURCE = { title: 'وثيقة نواتج التعلم للاختبارات الوطنية (نافس)', edition: 'هيئة تقويم التعليم والتدريب، الإصدار الثالث 2026م', url: 'https://media.etec.gov.sa/media/sszdnh2h/نواتج-التعلم-2026.pdf' };
export const NAFS_FORMAT_NOTE = 'اختبارات نافس من نوع الاختيار من متعدد فقط، بأربعة بدائل (أ-د) (دليل المدرسة 2026م، دليل الطالب 2025م).';
export const NAFS_LEVELS = [
  { key: 'knowledge', label: 'المعرفة والفهم', blooms: [1, 2] },
  { key: 'application', label: 'التطبيق', blooms: [3] },
  { key: 'reasoning', label: 'الاستدلال', blooms: [4, 5, 6] },
] as const;
export const nafsLevelOf = (bloom: number) => NAFS_LEVELS.find((l) => (l.blooms as readonly number[]).includes(bloom)) ?? NAFS_LEVELS[0];

export const NAFS_FRAMEWORK: NafsSubjectDef[] = [
  {
    key: 'reading', label: 'القراءة', domainCode: '2', grades: [3, 6, 9], questions: { 3: 20, 6: 20, 9: 20 },
    domains: [
      { key: 'vocabulary', label: 'اكتساب المفردات وتوظيف الدلالات اللفظية', code: null, subdomains: [{ key: 'vocabulary', label: 'اكتساب المفردات وتوظيف الدلالات اللفظية', code: null, grades: [3, 6, 9] }] },
      { key: 'comprehension', label: 'الفهم القرائي', code: null, subdomains: [{ key: 'comprehension', label: 'الفهم القرائي (استيعاب المقروء)', code: null, grades: [3, 6, 9] }] },
    ],
  },
  {
    key: 'math', label: 'الرياضيات', domainCode: '4', grades: [3, 6, 9], questions: { 3: 20, 6: 25, 9: 25 },
    domains: [
      { key: 'numbers', label: 'الأعداد والعمليات عليها', code: '4-1', subdomains: [
        { key: 'numbers_sets', label: 'الأعداد ومجموعات الأعداد', code: '4-1-1', grades: [3, 6, 9] },
        { key: 'operations', label: 'العمليات على الأعداد والحس العددي', code: '4-1-2', grades: [3, 6, 9] },
      ] },
      { key: 'algebra', label: 'الجبر والتحليل', code: '4-2', subdomains: [
        { key: 'patterns', label: 'الأنماط والعلاقات والدوال', code: '4-2-1', grades: [3, 6, 9] },
        { key: 'expressions', label: 'البنى الجبرية والعبارات الرياضية', code: '4-2-2', grades: [3, 6, 9] },
      ] },
      { key: 'geometry', label: 'الهندسة والقياس', code: '4-3', subdomains: [
        { key: 'shapes', label: 'الأشكال الهندسية', code: '4-3-1', grades: [3, 6, 9] },
        { key: 'measurement_g3', label: 'القياس ووحداته', code: '4-3-2', grades: [3] },
        { key: 'coordinates', label: 'الإحداثيات والتحويلات الهندسية', code: '4-3-2', grades: [6, 9] },
        { key: 'measurement_g9', label: 'القياس ووحداته', code: '4-3-3', grades: [9] },
      ] },
      { key: 'data', label: 'البيانات والاحتمالات', code: '4-4', subdomains: [
        { key: 'statistics', label: 'الإحصاء والتمثيلات البيانية', code: '4-4-1', grades: [3, 6, 9] },
        { key: 'analysis', label: 'تحليل البيانات وتفسيرها', code: '4-4-2', grades: [3, 6, 9] },
        { key: 'probability', label: 'حساب الاحتمالات', code: '4-4-3', grades: [6, 9] },
      ] },
    ],
  },
  {
    key: 'science', label: 'العلوم الطبيعية', domainCode: null, grades: [6, 9], questions: { 6: 25, 9: 25 },
    domains: [
      { key: 'life', label: 'علوم الحياة', code: null, subdomains: [
        { key: 'structure', label: 'التركيب والوظيفة في المخلوقات الحية', code: null, grades: [6, 9] },
        { key: 'ecosystems', label: 'الأنظمة البيئية وتفاعلاتها', code: null, grades: [6, 9] },
        { key: 'heredity', label: 'الوراثة', code: null, grades: [6, 9] },
      ] },
      { key: 'physical', label: 'العلوم الفيزيائية', code: null, subdomains: [
        { key: 'matter', label: 'المادة وتفاعلاتها', code: null, grades: [6, 9] },
        { key: 'forces', label: 'الحركة والقوى', code: null, grades: [6, 9] },
        { key: 'energy', label: 'الطاقة', code: null, grades: [6, 9] },
        { key: 'waves', label: 'الموجات والاهتزازات', code: null, grades: [6, 9] },
        { key: 'em', label: 'الكهرومغناطيسية', code: null, grades: [6, 9] },
      ] },
      { key: 'earth', label: 'علوم الأرض والفضاء', code: null, subdomains: [
        { key: 'universe', label: 'الكون والنظام الشمسي', code: null, grades: [6, 9] },
        { key: 'earth_system', label: 'النظام الأرضي', code: null, grades: [6, 9] },
        { key: 'human_activity', label: 'الأرض والنشاط البشري', code: null, grades: [9] },
      ] },
    ],
  },
];

/** The NAFS level for a school grade: grades 1-3 practise for grade 3, 4-6 for grade 6, 7-9 for grade 9 (the content each test covers). */
export const nafsGradeFor = (grade: number): NafsGrade | null => (grade >= 1 && grade <= 3 ? 3 : grade <= 6 ? 6 : grade <= 9 ? 9 : null);

export function findSubdomain(subject: string, grade: number, subdomain: string) {
  const s = NAFS_FRAMEWORK.find((x) => x.key === subject);
  if (!s || !s.grades.includes(grade as NafsGrade)) return null;
  for (const d of s.domains) for (const sd of d.subdomains) if (sd.key === subdomain && sd.grades.includes(grade as NafsGrade)) return { subject: s, domain: d, subdomain: sd };
  return null;
}

/** The framework for one grade (the subjects, domains and sub-domains tested there). */
export function frameworkFor(grade: NafsGrade) {
  return NAFS_FRAMEWORK.filter((s) => s.grades.includes(grade)).map((s) => ({
    key: s.key, label: s.label, domainCode: s.domainCode, questions: s.questions[grade],
    domains: s.domains.map((d) => ({ key: d.key, label: d.label, code: d.code, subdomains: d.subdomains.filter((x) => x.grades.includes(grade)).map((x) => ({ key: x.key, label: x.label, code: x.code })) })).filter((d) => d.subdomains.length),
  }));
}

// The official sample items' texts (NAFS guides 2025-2026, as quoted in the research notes): drafted items are compared against
// them so that ENARA never presents a copy of an official item. Only the short quoted parts are kept, for the comparison.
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
