import { AppError } from '../middleware/errorHandler';
import { Institution } from '../models/Institution';

// The Saudi pack's per-school settings (docs/saudi/SAUDI_PACK.md), kept on the school's Institution document (saPack) and edited
// by the school admin. Every value is an editable DEFAULT, labelled with its source (SA_SOURCES; PR 10 checked them against the
// official 2025-2026 documents, research file SAUDI_OFFICIAL_SOURCES.md of 1 Dec 2026):
//
//   OFFICIAL (MOE 2025): the grade bands (grades 3 primary to 3 intermediate: 5; secondary: 10), the early-grade levels
//     (متفوق 95 / متقدم 85 / متمكن 75 / غير مجتاز), the mark-distribution models of دليل توزيع درجات المواد 2025, the pass mark 50 and
//     the conditional 20% of the written final, behaviour 80 + 20; the teacher-performance elements and weights (2nd ed., 2026);
//     the Madrasati lesson-preparation fields (teacher guide, 7 Jan 2026).
//   ENARA (no official rule): which grade band gets which group plan, the points per behaviour note, the manual-time estimates.
//   UNVERIFIED: the common paper lesson-plan fields, the evidence (شواهد) per performance element, the Noor export columns.
// The school can change all of it; the UI shows the source and edition beside each value.

export type PlanKind = 'remedial' | 'reinforcement' | 'enrichment';
export const PLAN_KINDS: PlanKind[] = ['remedial', 'reinforcement', 'enrichment'];
export const PLAN_LABELS: Record<PlanKind, string> = { remedial: 'خطة علاجية', reinforcement: 'خطة تعزيزية', enrichment: 'خطة إثرائية' };
// The subject groups of دليل توزيع درجات المواد الدراسية 2025 (نموذج 1-7) used in primary, intermediate and secondary science;
// 'formative' is the generic group of configs saved before PR 10 (kept so they still load).
export type SubjectCategory = 'math_science' | 'arabic_languages' | 'islamic' | 'social' | 'arts_life' | 'digital' | 'secondary_science' | 'formative';
export const SUBJECT_CATEGORIES: SubjectCategory[] = ['math_science', 'arabic_languages', 'islamic', 'social', 'arts_life', 'digital', 'secondary_science', 'formative'];

export interface SaComponent { key: string; label: string; weight: number }
export interface SaDistribution { category: SubjectCategory; label: string; components: SaComponent[] }
export interface SaLevel { key: string; label: string; min: number; plan: PlanKind; symbol?: string }
export interface SaMasteryLevel { key: string; label: string; min: number; mastered: boolean }
export interface SaSubject { name: string; category: SubjectCategory }
export interface SaLessonField { key: string; label: string; hidden: boolean; custom?: boolean }
/** A band of the secondary stage (official, 10 bands); stored for secondary schools and shown in the settings. */
export interface SaBand { key: string; label: string; symbol: string; min: number }
export type TimeTask = 'lesson_plan' | 'test_analysis' | 'group_plan' | 'parent_report' | 'spec_table' | 'import';
export interface SaTimeBaseline { task: TimeTask; label: string; minutes: number }
export interface SaPortfolioElement { key: string; label: string; weight: number }
export interface SaBehaviourSettings { baseLabel: string; baseMax: number; distinguishedLabel: string; distinguishedMax: number; followUpPoints: number; positivePoints: number; counsellorIds: string[] }
export interface SaPackConfig {
  country: 'SA';
  academicYear: string;
  semesters: { key: string; name: string }[];
  passMark: number;
  /** PR 10: the conditional percentage of the written final exam needed to pass (official: 20). */
  conditionalPercent: number;
  markDistribution: SaDistribution[];
  subjects: SaSubject[];
  /** Grades whose skills are recorded as mastered / not mastered, with no numbers (default 1-2). */
  earlyGrades: { grades: number[]; masteredLabel: string; notMasteredLabel: string };
  primaryMasteryLevels: SaMasteryLevel[];
  classificationLevels: SaLevel[];
  /** PR 10: the official secondary grade bands (10). */
  secondaryBands: SaBand[];
  /** Optional school logo for printed reports: a small PNG or JPEG data URL. */
  logoDataUrl?: string;
  /** PR 4: the fields of the school's lesson-plan template (rename, add or hide). Not an official form. */
  lessonTemplate: SaLessonField[];
  /** PR 6: behaviour marks (UNVERIFIED secondary source: إيجابي 80 + متميز 20; editable) and the school's student counsellors. */
  behaviour: SaBehaviourSettings;
  /** PR 7: the elements of the teacher performance file (ملف الإنجاز) and their weights (UNVERIFIED secondary source; editable). */
  portfolioElements: SaPortfolioElement[];
  /** PR 8: minutes each task takes by hand (ESTIMATES; the school edits them). */
  timeBaselines: SaTimeBaseline[];
  updatedAt?: Date;
  updatedBy?: string;
}

// ------------------------------------------------------------------ sources (PR 10)
export type SourceStatus = 'official' | 'mixed' | 'enara' | 'unverified';
export interface SaRef { title: string; edition: string; part?: string; url?: string }
export interface SaSource { status: SourceStatus; verified: boolean; note: string; refs: SaRef[]; contradiction?: string }

const REF = {
  rules: { title: 'الإجراءات التنفيذية للائحة تقويم الطالب في التعليم العام', edition: '2025م (موافقة الوزير 1447/2/10هـ)', url: 'https://www.moe.gov.sa/media/uploads/04/043700987567b62dac9866208249661cf86a330c4818ff59d1002f468d59664a.pdf' },
  regulation: { title: 'لائحة تقويم الطالب في التعليم العام', edition: '2025م', url: 'https://www.moe.gov.sa/media/uploads/df/df9e53a2ecf9ddf227960ce87781df61617e1a70af1b31b68fbc9dfe9869d207.pdf' },
  marks: { title: 'دليل توزيع درجات المواد الدراسية', edition: '2025م', url: 'https://www.moe.gov.sa/media/uploads/d8/d8f35fe0518331890267b6bce4dce262f4a4ac55d106dcdbead9c551528d3dc0.pdf' },
  conduct: { title: 'قواعد السلوك والمواظبة لطلبة التعليم العام', edition: 'الإصدار الخامس 1447هـ–2025م', url: 'https://www.moe.gov.sa/media/uploads/9c/9c6cf94bdef31133ecf432689aa153ff0d5cd082c4a4c2c5770babc8f644ab83.pdf' },
  performance: { title: 'الدليل الإرشادي لإدارة الأداء الوظيفي لشاغلي الوظائف التعليمية', edition: 'الإصدار الثاني 2026م', url: 'https://www.moe.gov.sa/media/uploads/19/193f6dcdea50d6dcfb28aef8a14434f64df8b2c4f628c7f8c0303345bdcc4b49.pdf' },
  madrasati: { title: 'دليل المستخدم للمعلمين والمعلمات في منصة مدرستي', edition: '7 يناير 2026م', url: 'https://www.moe.gov.sa/media/uploads/7e/7ef781b2d9d6dca579120eb08d39033c97a88678578bf44795b41ccffc788aa9.pdf' },
  noor2012: { title: 'نظام نور: دليل المستخدم الخاص بالمعلم (EduWave v2.7)', edition: 'نسخة 3.0، 2012م (قديم)', url: 'https://noor.moe.gov.sa/userguides/' },
  semesters: { title: 'خبر وزارة التعليم: فصلان دراسيان ابتداءً من 1447هـ', edition: '5 أغسطس 2025م' },
} satisfies Record<string, SaRef>;
const src = (status: SourceStatus, note: string, refs: SaRef[], contradiction?: string): SaSource => ({ status, verified: status === 'official', note, refs, ...(contradiction ? { contradiction } : {}) });

/** The two places where the official texts disagree (SAUDI_OFFICIAL_SOURCES.md §8.7): quoted as published, not resolved. */
export const SA_CONTRADICTIONS = {
  mastery: 'تنبيه: النصان الرسميان غير متسقين تماماً، ونعرضهما كما نُشرا دون ترجيح. القاعدة 2-2-1 تشترط لمستوى «متفوق» إتقان معايير الحد الأدنى «بنسبة إتقان (100%)»، وتقبل في «متقدم» و«متمكن» نسبة «(90%) إلى أقل من (100%)» و«من (80%) إلى أقل من (90%)»، بينما تنص القاعدة 2-2-12 على أن الطالب يعد ناجحاً «بحصوله على (75%) على الأقل من معايير المادة، على أن تكون معايير الحد الأدنى من ضمنها».',
  absence: 'تنبيه: النصان الرسميان مختلفان، ونعرضهما كما نُشرا دون ترجيح. في غياب الطالب بدون عذر أكثر من (10%) من أيام العام الدراسي، تنص الإجراءات التنفيذية (3-23 و4-21) على أنه «يحرم من دخول الاختبار وعليه إعادة الصف الدراسي»، بينما تنص قواعد السلوك والمواظبة (الإصدار الخامس، المادة 31) في المرحلة الثانوية على أنه «يُحرم طالب المرحلة الثانوية من الانتقال إلى الفصل التالي».',
};

/** What the UI shows next to each group of defaults: its source (title, edition, part), and whether it is official. */
export const SA_SOURCES = {
  semesters: src('official', 'فصلان دراسيان ابتداءً من عام 1447هـ.', [REF.semesters]),
  markDistribution: src('official', 'نماذج توزيع الدرجات 1-7 (كل مادة من 100 في الفترة). المواد ذات الاختبار الختامي: الرياضيات واللغة العربية في الصفين الأول والثاني الابتدائي، والرياضيات واللغة العربية واللغة الإنجليزية والعلوم في باقي الصفوف. النماذج 8-12 (القرآن الكريم للثانوي، النشاط، السلوك، المواظبة، المجال الاختياري) غير مضمّنة هنا.', [{ ...REF.marks, part: 'النماذج 1-7، ص 4-5' }]),
  passRules: src('official', 'ينجح الطالب في المادة بحصوله على 50% على الأقل، وعلى النسبة الشرطية (20%) من درجة الاختبار التحريري في المواد التي تقوّم تقويماً ختامياً (نهاية العام في الابتدائي والمتوسط، ونهاية كل فترة في الثانوي)، وبأداء الاختبار الختامي.', [{ ...REF.rules, part: 'القاعدة 3-11 و4-11' }, { ...REF.marks, part: 'الفصل الأول' }]),
  primaryMasteryLevels: src('official', 'يُقوَّم الطالب في الصفين الأول والثاني الابتدائي تقويماً تكوينياً بمستويات الأداء، وتستثنى الرياضيات واللغة العربية فتقوَّمان بالدرجات من 100 (القاعدة 2-3). ثلاثة مستويات للإتقان (متفوق 95%، متقدم 85%، متمكن 75% من معايير المادة) ومستوى لعدم الإتقان (غير مجتاز).', [{ ...REF.rules, part: 'القاعدة الثانية 2-2-1، ص 7' }], SA_CONTRADICTIONS.mastery),
  classificationLevels: src('mixed', 'الحدود والتقديرات رسمية (من الثالث الابتدائي إلى الثالث المتوسط): ممتاز (أ) 90-100، جيد جداً (ب) 80 إلى أقل من 90، جيد (ج) 70 إلى أقل من 80، مقبول (د) 50 إلى أقل من 70، راسب (ر) أقل من 50. أما ربط كل تقدير بخطة علاجية أو تعزيزية أو إثرائية فقيمة افتراضية من إنارة (لا توجد قاعدة رسمية له).', [{ ...REF.rules, part: 'القاعدة الخامسة 5-3، ص 19-20' }]),
  secondaryBands: src('official', 'تقديرات المرحلة الثانوية العشرة. معدل المرحلة الثانوية التراكمي: 20% من السنة الأولى و40% من الثانية و40% من الثالثة (4-28).', [{ ...REF.rules, part: 'القاعدة الخامسة 5-5، ص 20' }]),
  lessonTemplate: src('mixed', 'الحقول الأربعة الأولى من شاشة «إعداد الدروس» في منصة مدرستي (رسمية). لم نجد نموذجاً ورقياً رسمياً لتحضير الدروس؛ بقية الحقول هي الشائعة في المدارس، وليست نموذجاً رسمياً.', [{ ...REF.madrasati, part: 'إعداد الدروس، ص 55' }]),
  behaviour: src('mixed', 'رسمي: 100 درجة للسلوك، منها 80 للسلوك الإيجابي يستحقها كل طالب تلقائياً بداية كل فصل، و20 للسلوك المتميز. تُحسم من الثمانين درجة واحدة لمشكلات الدرجة الأولى، ودرجتان للثانية، وثلاث للثالثة، وعشر للرابعة، وخمس عشرة للخامسة. المواظبة 100 درجة، تُحسم درجة عن كل يوم غياب بدون عذر. أما النقاط لكل ملاحظة في إنارة فقيمة افتراضية من إنارة (الملاحظات لا تُصنَّف بدرجات المخالفات).', [{ ...REF.rules, part: '3-21 و3-23' }, { ...REF.marks, part: 'النموذجان 10 و11' }, { ...REF.conduct, part: 'توزيع درجات الحسم ص 17، المادة 31 ص 47' }], SA_CONTRADICTIONS.absence),
  portfolioElements: src('official', 'نموذج تقييم أداء المعلم: 11 عنصراً وأوزانها. يُقدَّر كل عنصر من 1 إلى 5 (5 مثالي 90-100%، 4 تخطى التوقعات 80-89%، 3 وافق التوقعات 70-79%، 2 بحاجة إلى تطوير 60-69%، 1 غير مرضٍ أقل من 60%) ويُضرب في وزنه.', [{ ...REF.performance, part: 'نموذج تقييم أداء المعلم ص 14؛ مقياس التصنيف ص 6' }]),
  portfolioEvidence: src('unverified', 'لا يتضمن الدليل الرسمي (الإصدار الثاني) قائمة شواهد لكل عنصر؛ القوائم المتداولة غير رسمية. الشواهد هنا ما جمعته إنارة من عمل المعلم وما يضيفه بنفسه.', [{ ...REF.performance, part: 'خطة تحسين فجوة الأداء ص 11' }]),
  noorColumns: src('unverified', 'لم نجد دليلاً رسمياً حديثاً لأعمدة ملفات نور المصدّرة؛ الدليل الرسمي المتاح من 2012 ونموذج درجاته قديم. لذلك تُكتشف الأعمدة بالمرادفات، ويؤكد المعلم كل عمود.', [REF.noor2012]),
  timeBaselines: src('enara', 'الأوقات اليدوية تقديرات افتراضية من إنارة لا تستند إلى قياس؛ عدّلها المدرسة حسب واقعها.', []),
  editable: 'قابلة للتعديل من المدرسة',
} as const;

/** PR 10: the official keys of the lesson template (the Madrasati lesson-preparation fields). */
export const MADRASATI_LESSON_KEYS = ['lessonPath', 'lessonType', 'learningMode', 'learningItem'];

/** PR 8: the default manual times (ESTIMATES, clearly labelled; the school edits them). */
export const DEFAULT_TIME_BASELINES: SaTimeBaseline[] = [
  { task: 'lesson_plan', label: 'تحضير درس', minutes: 45 },
  { task: 'test_analysis', label: 'تحليل نتائج اختبار', minutes: 120 },
  { task: 'group_plan', label: 'خطة علاجية أو تعزيزية أو إثرائية', minutes: 60 },
  { task: 'parent_report', label: 'تقرير لولي الأمر', minutes: 20 },
  { task: 'spec_table', label: 'جدول مواصفات وبناء اختبار', minutes: 90 },
  { task: 'import', label: 'نقل درجات من نور أو مدرستي', minutes: 60 },
];
export const TIME_TASKS = DEFAULT_TIME_BASELINES.map((b) => b.task);

/** PR 7: the 11 elements of the teacher performance file and their weights (official: performance guide, 2nd ed. 2026, p. 14; editable). */
export const DEFAULT_PORTFOLIO: SaPortfolioElement[] = [
  { key: 'e1', label: 'أداء الواجبات الوظيفية', weight: 10 },
  { key: 'e2', label: 'التفاعل مع المجتمع المهني', weight: 10 },
  { key: 'e3', label: 'التفاعل مع أولياء الأمور', weight: 10 },
  { key: 'e4', label: 'التنويع في إستراتيجيات التدريس', weight: 10 },
  { key: 'e5', label: 'تحسين نتائج المتعلمين', weight: 10 },
  { key: 'e6', label: 'إعداد وتنفيذ خطة التعلم', weight: 10 },
  { key: 'e7', label: 'توظيف تقنيات ووسائل التعلم المناسبة', weight: 10 },
  { key: 'e8', label: 'تهيئة بيئة تعليمية', weight: 5 },
  { key: 'e9', label: 'الإدارة الصفية', weight: 5 },
  { key: 'e10', label: 'تحليل نتائج المتعلمين وتشخيص مستوياتهم', weight: 10 },
  { key: 'e11', label: 'تنوع أساليب التقويم', weight: 10 },
];

export const DEFAULT_BEHAVIOUR: SaBehaviourSettings = { baseLabel: 'السلوك الإيجابي', baseMax: 80, distinguishedLabel: 'السلوك المتميز', distinguishedMax: 20, followUpPoints: 2, positivePoints: 2, counsellorIds: [] };

/** PR 4: the commonly used lesson-plan fields (no official paper form was found); PR 10: first, the Madrasati lesson-preparation
 *  fields (official, teacher guide of 7 Jan 2026, p. 55). */
export const DEFAULT_LESSON_FIELDS: SaLessonField[] = [
  { key: 'lessonPath', label: 'المسار التعليمي للحصة (الوحدة والدرس)', hidden: false },
  { key: 'lessonType', label: 'نوع الحصة (درس، مراجعة، اختبار)', hidden: false },
  { key: 'learningMode', label: 'نمط التعلم (افتراضي متزامن أو غير متزامن)', hidden: false },
  { key: 'learningItem', label: 'العنصر التعليمي الإلزامي (واجب، اختبار، نشاط، إثراء)', hidden: false },
  { key: 'objectives', label: 'الأهداف السلوكية', hidden: false },
  { key: 'warmup', label: 'التمهيد', hidden: false },
  { key: 'vocabulary', label: 'مفردات الدرس', hidden: false },
  { key: 'strategies', label: 'الاستراتيجيات (التعلّم النشط)', hidden: false },
  { key: 'resources', label: 'الوسائل والمصادر', hidden: false },
  { key: 'thinking', label: 'مهارات التفكير', hidden: false },
  { key: 'formative', label: 'التقويم المرحلي', hidden: false },
  { key: 'summative', label: 'التقويم الختامي', hidden: false },
  { key: 'closure', label: 'غلق الدرس', hidden: false },
  { key: 'homework', label: 'الواجب', hidden: false },
  { key: 'realLife', label: 'الربط بالواقع', hidden: false },
];

/** PR 10: the ten official secondary grade bands (الإجراءات التنفيذية 2025، 5-5). */
export const DEFAULT_SECONDARY_BANDS: SaBand[] = [
  { key: 'a_plus', label: 'ممتاز مرتفع', symbol: 'أ+', min: 95 },
  { key: 'a', label: 'ممتاز', symbol: 'أ', min: 90 },
  { key: 'b_plus', label: 'جيد جداً مرتفع', symbol: 'ب+', min: 85 },
  { key: 'b', label: 'جيد جداً', symbol: 'ب', min: 80 },
  { key: 'c_plus', label: 'جيد مرتفع', symbol: 'ج+', min: 75 },
  { key: 'c', label: 'جيد', symbol: 'ج', min: 70 },
  { key: 'd_plus', label: 'مقبول مرتفع', symbol: 'د+', min: 65 },
  { key: 'd', label: 'مقبول', symbol: 'د', min: 60 },
  { key: 'e', label: 'ضعيف', symbol: 'ض', min: 50 },
  { key: 'f', label: 'راسب', symbol: 'ر', min: 0 },
];

export function defaultSaConfig(): SaPackConfig {
  const performance = { key: 'performance', label: 'المهام الأدائية والمشاركة والتفاعل', weight: 40 };
  const final = { key: 'final', label: 'اختبار نهاية الفترة', weight: 40 };
  return {
    country: 'SA',
    academicYear: '1448',
    semesters: [{ key: 's1', name: 'الفصل الدراسي الأول' }, { key: 's2', name: 'الفصل الدراسي الثاني' }],
    passMark: 50,
    conditionalPercent: 20,
    // دليل توزيع درجات المواد الدراسية 2025: نموذج 2, 3, 1, 4, 5, 6, 7.
    markDistribution: [
      { category: 'math_science', label: 'نموذج 2: الرياضيات، والعلوم (ابتدائي ومتوسط)', components: [{ ...performance }, { key: 'written', label: 'تقويمات تحريرية', weight: 20 }, { ...final }] },
      { category: 'arabic_languages', label: 'نموذج 3: اللغة العربية واللغة الإنجليزية', components: [{ ...performance }, { key: 'oral_written', label: 'تقويمات شفهية وتحريرية', weight: 20 }, { ...final }] },
      { category: 'islamic', label: 'نموذج 1: القرآن الكريم والدراسات الإسلامية (تكويني)', components: [{ ...performance }, { key: 'oral_written_f', label: 'تقويمات شفهية وتحريرية', weight: 60 }] },
      { category: 'social', label: 'نموذج 4: الدراسات الاجتماعية والتفكير الناقد (تكويني)', components: [{ ...performance }, { key: 'written_f', label: 'تقويمات تحريرية', weight: 60 }] },
      { category: 'arts_life', label: 'نموذج 5: التربية الفنية، والمهارات الحياتية والأسرية، والتربية البدنية (تكويني)', components: [{ ...performance }, { key: 'varied', label: 'تقويمات تحريرية وأدوات تقويم متنوعة', weight: 60 }] },
      { category: 'digital', label: 'نموذج 6: المهارات الرقمية (تكويني)', components: [{ ...performance }, { key: 'practical', label: 'تقويمات تحريرية وتطبيقات عملية', weight: 60 }] },
      { category: 'secondary_science', label: 'نموذج 7: الأحياء والفيزياء والكيمياء وعلوم الثانوي', components: [{ ...performance }, { key: 'written_practical', label: 'تقويمات تحريرية وتطبيقات عملية', weight: 20 }, { ...final }] },
    ],
    subjects: [
      { name: 'الرياضيات', category: 'math_science' },
      { name: 'العلوم', category: 'math_science' },
      { name: 'لغتي', category: 'arabic_languages' },
      { name: 'اللغة الإنجليزية', category: 'arabic_languages' },
      { name: 'الدراسات الإسلامية', category: 'islamic' },
      { name: 'القرآن الكريم', category: 'islamic' },
      { name: 'الدراسات الاجتماعية', category: 'social' },
      { name: 'التفكير الناقد', category: 'social' },
      { name: 'التربية الفنية', category: 'arts_life' },
      { name: 'المهارات الحياتية والأسرية', category: 'arts_life' },
      { name: 'التربية البدنية والدفاع عن النفس', category: 'arts_life' },
      { name: 'المهارات الرقمية', category: 'digital' },
    ],
    earlyGrades: { grades: [1, 2], masteredLabel: 'مجتاز', notMasteredLabel: 'غير مجتاز' },
    primaryMasteryLevels: [
      { key: 'superior', label: 'متفوق', min: 95, mastered: true },
      { key: 'advanced', label: 'متقدم', min: 85, mastered: true },
      { key: 'competent', label: 'متمكن', min: 75, mastered: true },
      { key: 'not_passed', label: 'غير مجتاز', min: 0, mastered: false },
    ],
    // The official bands of grades 3 primary to 3 intermediate; the plan of each band is ENARA's default.
    classificationLevels: [
      { key: 'excellent', label: 'ممتاز', symbol: 'أ', min: 90, plan: 'enrichment' },
      { key: 'very_good', label: 'جيد جداً', symbol: 'ب', min: 80, plan: 'enrichment' },
      { key: 'good', label: 'جيد', symbol: 'ج', min: 70, plan: 'reinforcement' },
      { key: 'acceptable', label: 'مقبول', symbol: 'د', min: 50, plan: 'remedial' },
      { key: 'weak', label: 'راسب', symbol: 'ر', min: 0, plan: 'remedial' },
    ],
    secondaryBands: DEFAULT_SECONDARY_BANDS.map((b) => ({ ...b })),
    lessonTemplate: DEFAULT_LESSON_FIELDS.map((f) => ({ ...f })),
    behaviour: { ...DEFAULT_BEHAVIOUR, counsellorIds: [] },
    portfolioElements: DEFAULT_PORTFOLIO.map((e) => ({ ...e })),
    timeBaselines: DEFAULT_TIME_BASELINES.map((b) => ({ ...b })),
  };
}

/** The classification level of a percentage (levels sorted by min, highest first). */
export function classify(percent: number, levels: SaLevel[]): SaLevel {
  const sorted = [...levels].sort((a, b) => b.min - a.min);
  return sorted.find((l) => percent >= l.min) ?? sorted[sorted.length - 1];
}

/** The primary mastery level of a percentage. */
export function masteryLevel(percent: number, levels: SaMasteryLevel[]): SaMasteryLevel {
  const sorted = [...levels].sort((a, b) => b.min - a.min);
  return sorted.find((l) => percent >= l.min) ?? sorted[sorted.length - 1];
}

/** The mark distribution for a subject name (its category; a subject not listed gets the generic formative model: the school's
 *  'formative' group if it has one, else نموذج 4, performance 40 + written 60). */
export function distributionFor(config: SaPackConfig, subjectName: string): SaDistribution {
  const cat = config.subjects.find((s) => normaliseLabel(s.name) === normaliseLabel(subjectName))?.category;
  return (cat && config.markDistribution.find((d) => d.category === cat))
    || config.markDistribution.find((d) => d.category === 'formative') || config.markDistribution.find((d) => d.category === 'social') || config.markDistribution[0];
}

const normaliseLabel = (s: string) => s.replace(/\s+/g, ' ').trim();

// ------------------------------------------------------------------ validation
const bad = (message: string) => new AppError(message, 400, 'VALIDATION_ERROR');
const KEY = /^[a-z][a-z0-9_]{0,29}$/;
function text(v: unknown, field: string, max = 60): string {
  if (typeof v !== 'string') throw bad(`${field}: نص مطلوب`);
  const t = v.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim();
  if (!t || t.length > max) throw bad(`${field}: من 1 إلى ${max} حرفاً`);
  return t;
}
function num(v: unknown, field: string, lo: number, hi: number): number {
  const n = typeof v === 'number' ? v : Number.NaN;
  if (!Number.isFinite(n) || n < lo || n > hi) throw bad(`${field}: رقم من ${lo} إلى ${hi}`);
  return Math.round(n * 100) / 100;
}
function arr(v: unknown, field: string, lo: number, hi: number): unknown[] {
  if (!Array.isArray(v) || v.length < lo || v.length > hi) throw bad(`${field}: من ${lo} إلى ${hi} عناصر`);
  return v;
}
const obj = (v: unknown, field: string): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad(`${field}: كائن مطلوب`);
  return v as Record<string, unknown>;
};
const key = (v: unknown, field: string) => { if (typeof v !== 'string' || !KEY.test(v)) throw bad(`${field}: مفتاح غير صالح`); return v; };
const unique = <T>(xs: T[], field: string) => { if (new Set(xs).size !== xs.length) throw bad(`${field}: قيم مكررة`); };

/** Checks a full config from the admin (every field, the sums and the orders). Throws a 400 with an Arabic message. */
export function validateSaConfig(input: unknown): SaPackConfig {
  const b = obj(input, 'الإعدادات');
  const semesters = arr(b.semesters, 'الفصول الدراسية', 2, 3).map((s, i) => { const o = obj(s, `الفصل ${i + 1}`); return { key: key(o.key, `مفتاح الفصل ${i + 1}`), name: text(o.name, `اسم الفصل ${i + 1}`) }; });
  unique(semesters.map((s) => s.key), 'مفاتيح الفصول');
  const markDistribution = arr(b.markDistribution, 'توزيع الدرجات', 1, SUBJECT_CATEGORIES.length).map((d, i) => {
    const o = obj(d, `التوزيع ${i + 1}`);
    if (!SUBJECT_CATEGORIES.includes(o.category as SubjectCategory)) throw bad(`التوزيع ${i + 1}: فئة غير معروفة`);
    const components = arr(o.components, `مكوّنات التوزيع ${i + 1}`, 1, 6).map((c, j) => { const x = obj(c, `المكوّن ${j + 1}`); return { key: key(x.key, `مفتاح المكوّن ${j + 1}`), label: text(x.label, `اسم المكوّن ${j + 1}`), weight: num(x.weight, `وزن المكوّن ${j + 1}`, 0, 100) }; });
    unique(components.map((c) => c.key), `مفاتيح مكوّنات التوزيع ${i + 1}`);
    const sum = components.reduce((n, c) => n + c.weight, 0);
    if (Math.abs(sum - 100) > 0.001) throw bad(`${text(o.label, `اسم التوزيع ${i + 1}`, 100)}: مجموع الأوزان ${sum} ويجب أن يساوي 100`);
    return { category: o.category as SubjectCategory, label: text(o.label, `اسم التوزيع ${i + 1}`, 100), components };
  });
  unique(markDistribution.map((d) => d.category), 'فئات التوزيع');
  const subjects = arr(b.subjects, 'المواد', 0, 40).map((s, i) => {
    const o = obj(s, `المادة ${i + 1}`);
    if (!markDistribution.some((d) => d.category === o.category)) throw bad(`المادة ${i + 1}: لا يوجد توزيع لفئتها`);
    return { name: text(o.name, `اسم المادة ${i + 1}`), category: o.category as SubjectCategory };
  });
  unique(subjects.map((s) => s.name), 'أسماء المواد');
  const e = obj(b.earlyGrades, 'الصفوف الأولية');
  const grades = arr(e.grades, 'الصفوف الأولية', 0, 6).map((g) => num(g, 'الصف', 1, 12));
  unique(grades, 'الصفوف الأولية');
  const levelsIn = arr(b.classificationLevels, 'مستويات التصنيف', 2, 8).map((l, i) => {
    const o = obj(l, `المستوى ${i + 1}`);
    if (!PLAN_KINDS.includes(o.plan as PlanKind)) throw bad(`المستوى ${i + 1}: نوع خطة غير معروف`);
    const symbol = o.symbol === undefined || o.symbol === null || o.symbol === '' ? undefined : text(o.symbol, `رمز المستوى ${i + 1}`, 4);
    return { key: key(o.key, `مفتاح المستوى ${i + 1}`), label: text(o.label, `اسم المستوى ${i + 1}`), min: num(o.min, `الحد الأدنى للمستوى ${i + 1}`, 0, 100), plan: o.plan as PlanKind, ...(symbol ? { symbol } : {}) };
  });
  checkLevels(levelsIn, 'مستويات التصنيف');
  const masteryIn = arr(b.primaryMasteryLevels, 'مستويات الإتقان', 2, 6).map((l, i) => {
    const o = obj(l, `مستوى الإتقان ${i + 1}`);
    return { key: key(o.key, `مفتاح مستوى الإتقان ${i + 1}`), label: text(o.label, `اسم مستوى الإتقان ${i + 1}`), min: num(o.min, `حد مستوى الإتقان ${i + 1}`, 0, 100), mastered: o.mastered === true };
  });
  checkLevels(masteryIn, 'مستويات الإتقان');
  // PR 10: the secondary bands and the conditional percentage (a config saved before PR 10 has none: the official defaults).
  let secondaryBands = DEFAULT_SECONDARY_BANDS.map((x) => ({ ...x }));
  if (b.secondaryBands !== undefined && b.secondaryBands !== null) {
    secondaryBands = arr(b.secondaryBands, 'تقديرات المرحلة الثانوية', 2, 12).map((l, i) => {
      const o = obj(l, `تقدير ${i + 1}`);
      return { key: key(o.key, `مفتاح التقدير ${i + 1}`), label: text(o.label, `اسم التقدير ${i + 1}`), symbol: text(o.symbol, `رمز التقدير ${i + 1}`, 4), min: num(o.min, `حد التقدير ${i + 1}`, 0, 100) };
    });
    checkLevels(secondaryBands, 'تقديرات المرحلة الثانوية');
  }
  const conditionalPercent = b.conditionalPercent === undefined || b.conditionalPercent === null ? 20 : num(b.conditionalPercent, 'النسبة الشرطية', 0, 100);
  // PR 4: the lesson template (a config saved before PR 4 has none: the defaults).
  const lessonTemplate = b.lessonTemplate === undefined || b.lessonTemplate === null ? DEFAULT_LESSON_FIELDS.map((f) => ({ ...f })) : arr(b.lessonTemplate, 'حقول تحضير الدرس', 1, 20).map((f, i) => {
    const o = obj(f, `حقل التحضير ${i + 1}`);
    const k = typeof o.key === 'string' ? o.key : '';
    const builtIn = DEFAULT_LESSON_FIELDS.some((d) => d.key === k);
    if (!builtIn && !/^custom_[a-z0-9]{1,12}$/.test(k)) throw bad(`حقل التحضير ${i + 1}: مفتاح غير صالح`);
    return { key: k, label: text(o.label, `اسم حقل التحضير ${i + 1}`), hidden: o.hidden === true, ...(builtIn ? {} : { custom: true }) };
  });
  unique(lessonTemplate.map((f) => f.key), 'حقول تحضير الدرس');
  if (!lessonTemplate.some((f) => !f.hidden)) throw bad('حقول تحضير الدرس: أظهر حقلاً واحداً على الأقل');
  // PR 6: behaviour marks and counsellors (a config saved before PR 6 has none: the defaults).
  let behaviour: SaBehaviourSettings = { ...DEFAULT_BEHAVIOUR, counsellorIds: [] };
  if (b.behaviour !== undefined && b.behaviour !== null) {
    const o = obj(b.behaviour, 'السلوك');
    const ids = arr(o.counsellorIds ?? [], 'الموجّهون الطلابيون', 0, 10).map((x, i) => { if (typeof x !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(x)) throw bad(`الموجّه الطلابي ${i + 1}: معرّف غير صالح`); return x; });
    unique(ids, 'الموجّهون الطلابيون');
    behaviour = { baseLabel: text(o.baseLabel, 'اسم درجة السلوك', 40), baseMax: num(o.baseMax, 'درجة السلوك الإيجابي', 0, 100), distinguishedLabel: text(o.distinguishedLabel, 'اسم درجة التميز', 40), distinguishedMax: num(o.distinguishedMax, 'درجة السلوك المتميز', 0, 100), followUpPoints: num(o.followUpPoints, 'نقاط الملاحظة التي تحتاج متابعة', 0, 20), positivePoints: num(o.positivePoints, 'نقاط الملاحظة الإيجابية', 0, 20), counsellorIds: ids };
    if (behaviour.baseMax + behaviour.distinguishedMax <= 0) throw bad('درجة السلوك: يجب أن يكون المجموع أكبر من صفر');
  }
  // PR 7: the performance-file elements: the 11 keys, each once; labels and weights editable; the weights add up to 100.
  let portfolioElements = DEFAULT_PORTFOLIO.map((e) => ({ ...e }));
  if (b.portfolioElements !== undefined && b.portfolioElements !== null) {
    portfolioElements = arr(b.portfolioElements, 'عناصر ملف الإنجاز', 11, 11).map((e, i) => {
      const o = obj(e, `العنصر ${i + 1}`);
      if (!DEFAULT_PORTFOLIO.some((d) => d.key === o.key)) throw bad(`العنصر ${i + 1}: مفتاح غير معروف`);
      return { key: String(o.key), label: text(o.label, `اسم العنصر ${i + 1}`, 80), weight: num(o.weight, `وزن العنصر ${i + 1}`, 0, 100) };
    });
    unique(portfolioElements.map((e) => e.key), 'عناصر ملف الإنجاز');
    const sum = portfolioElements.reduce((n, e) => n + e.weight, 0);
    if (Math.abs(sum - 100) > 0.001) throw bad(`عناصر ملف الإنجاز: مجموع الأوزان ${sum} ويجب أن يساوي 100`);
    portfolioElements.sort((x, y) => Number(x.key.slice(1)) - Number(y.key.slice(1)));
  }
  // PR 8: manual-time baselines: every task once, 1 to 600 minutes.
  let timeBaselines = DEFAULT_TIME_BASELINES.map((x) => ({ ...x }));
  if (b.timeBaselines !== undefined && b.timeBaselines !== null) {
    timeBaselines = arr(b.timeBaselines, 'الأوقات اليدوية', TIME_TASKS.length, TIME_TASKS.length).map((x, i) => {
      const o = obj(x, `الوقت ${i + 1}`);
      if (!TIME_TASKS.includes(o.task as TimeTask)) throw bad(`الوقت ${i + 1}: مهمة غير معروفة`);
      return { task: o.task as TimeTask, label: text(o.label, `اسم المهمة ${i + 1}`, 60), minutes: num(o.minutes, `دقائق المهمة ${i + 1}`, 1, 600) };
    });
    unique(timeBaselines.map((x) => x.task), 'الأوقات اليدوية');
  }
  let logoDataUrl: string | undefined;
  if (b.logoDataUrl !== undefined && b.logoDataUrl !== null && b.logoDataUrl !== '') {
    if (typeof b.logoDataUrl !== 'string' || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(b.logoDataUrl) || b.logoDataUrl.length > 200_000) throw bad('الشعار: صورة PNG أو JPEG حتى 150 كيلوبايت تقريباً');
    logoDataUrl = b.logoDataUrl;
  }
  return {
    country: 'SA', academicYear: text(b.academicYear, 'العام الدراسي', 20), semesters, passMark: num(b.passMark, 'درجة النجاح', 0, 100), conditionalPercent, markDistribution, subjects,
    earlyGrades: { grades, masteredLabel: text(e.masteredLabel, 'وصف المتقن', 30), notMasteredLabel: text(e.notMasteredLabel, 'وصف غير المتقن', 30) },
    primaryMasteryLevels: [...masteryIn].sort((x, y) => y.min - x.min), classificationLevels: [...levelsIn].sort((x, y) => y.min - x.min), secondaryBands: [...secondaryBands].sort((x, y) => y.min - x.min), ...(logoDataUrl ? { logoDataUrl } : {}),
    lessonTemplate,
    behaviour,
    portfolioElements,
    timeBaselines,
  };
}

function checkLevels(levels: { key: string; min: number }[], field: string) {
  unique(levels.map((l) => l.key), `${field}: المفاتيح`);
  unique(levels.map((l) => l.min), `${field}: الحدود الدنيا`);
  if (!levels.some((l) => l.min === 0)) throw bad(`${field}: يجب أن يبدأ أدنى مستوى من 0`);
}

/** The school's config: its saved settings, or the defaults when it has none yet. */
export async function loadSaConfig(institutionId: string): Promise<{ config: SaPackConfig; saved: boolean }> {
  const inst = await Institution.findOne({ id: institutionId }).select('saPack').lean<{ saPack?: SaPackConfig }>();
  if (!inst?.saPack) return { config: defaultSaConfig(), saved: false };
  try {
    return { config: { ...validateSaConfig(inst.saPack), updatedAt: inst.saPack.updatedAt, updatedBy: inst.saPack.updatedBy }, saved: true };
  } catch {
    return { config: defaultSaConfig(), saved: false }; // a stored value that no longer validates: show the defaults
  }
}

export async function saveSaConfig(institutionId: string, input: unknown, by: string): Promise<SaPackConfig> {
  const config = { ...validateSaConfig(input), updatedAt: new Date(), updatedBy: by };
  const r = await Institution.updateOne({ id: institutionId }, { $set: { saPack: config } });
  if (!r.matchedCount) throw new AppError('School not found', 404, 'NOT_FOUND');
  return config;
}
