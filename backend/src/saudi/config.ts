import { AppError } from '../middleware/errorHandler';
import { Institution } from '../models/Institution';

// The Saudi pack's per-school settings (docs/saudi/SAUDI_PACK.md), kept on the school's Institution document (saPack) and edited
// by the school admin. Everything here is an editable DEFAULT, labelled with how sure we are of its source:
//
//   - Two semesters a year from 1447 AH (official: Ministry of Education news, 5 Aug 2025).
//   - Mark distribution (UNVERIFIED: a secondary source; the official 2025 assessment guide could not be reached):
//       maths and science      performance tasks and participation 40 + written assessments 20 + end-of-term test 40
//       Arabic and languages   performance tasks and participation 40 + oral and written assessments 20 + end-of-term test 40
//       formative subjects     performance tasks and participation 40 + assessments 60
//     pass mark 50; grades 1-2 record skills as mastered / not mastered (no numbers).
//   - Primary mastery levels (UNVERIFIED: older executive rules, secondary source): 100, 90 to <100, 80 to <90, <80 not mastered.
//   - Test-analysis classification levels (UNVERIFIED: no official thresholds exist; ENARA's editable default):
//       excellent >= 90, very good 80 to <90, good 65 to <80, acceptable 50 to <65, weak < 50, mapped to plans:
//       weak and acceptable -> remedial; good -> reinforcement; very good and excellent -> enrichment.
// The school can change all of it; the UI marks these values "قابلة للتعديل من المدرسة".

export type PlanKind = 'remedial' | 'reinforcement' | 'enrichment';
export const PLAN_KINDS: PlanKind[] = ['remedial', 'reinforcement', 'enrichment'];
export const PLAN_LABELS: Record<PlanKind, string> = { remedial: 'خطة علاجية', reinforcement: 'خطة تعزيزية', enrichment: 'خطة إثرائية' };
export type SubjectCategory = 'math_science' | 'arabic_languages' | 'formative';
export const SUBJECT_CATEGORIES: SubjectCategory[] = ['math_science', 'arabic_languages', 'formative'];

export interface SaComponent { key: string; label: string; weight: number }
export interface SaDistribution { category: SubjectCategory; label: string; components: SaComponent[] }
export interface SaLevel { key: string; label: string; min: number; plan: PlanKind }
export interface SaMasteryLevel { key: string; label: string; min: number; mastered: boolean }
export interface SaSubject { name: string; category: SubjectCategory }
export interface SaLessonField { key: string; label: string; hidden: boolean; custom?: boolean }
export type TimeTask = 'lesson_plan' | 'test_analysis' | 'group_plan' | 'parent_report' | 'spec_table' | 'import';
export interface SaTimeBaseline { task: TimeTask; label: string; minutes: number }
export interface SaPortfolioElement { key: string; label: string; weight: number }
export interface SaBehaviourSettings { baseLabel: string; baseMax: number; distinguishedLabel: string; distinguishedMax: number; followUpPoints: number; positivePoints: number; counsellorIds: string[] }
export interface SaPackConfig {
  country: 'SA';
  academicYear: string;
  semesters: { key: string; name: string }[];
  passMark: number;
  markDistribution: SaDistribution[];
  subjects: SaSubject[];
  /** Grades whose skills are recorded as mastered / not mastered, with no numbers (default 1-2). */
  earlyGrades: { grades: number[]; masteredLabel: string; notMasteredLabel: string };
  primaryMasteryLevels: SaMasteryLevel[];
  classificationLevels: SaLevel[];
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

/** What the UI shows next to each group of defaults: where it came from. */
export const SA_SOURCES = {
  semesters: { verified: true, note: 'فصلان دراسيان ابتداءً من عام 1447هـ (خبر رسمي لوزارة التعليم، 5 أغسطس 2025).' },
  markDistribution: { verified: false, note: 'توزيع افتراضي من مصدر ثانوي؛ لم نتمكن من الوصول إلى دليل التقويم الرسمي لعام 2025.' },
  primaryMasteryLevels: { verified: false, note: 'مستويات من قواعد تنفيذية سابقة (مصدر ثانوي).' },
  classificationLevels: { verified: false, note: 'لا توجد حدود رسمية لتصنيف الطلاب في تحليل الاختبارات؛ هذه قيم افتراضية من إنارة.' },
  lessonTemplate: { verified: false, note: 'لا يوجد نموذج رسمي منشور لتحضير الدروس؛ هذه الحقول هي الشائعة في المدارس، وليست نموذجاً رسمياً.' },
  behaviour: { verified: false, note: 'درجة السلوك الافتراضية (إيجابي 80 + متميز 20) من مصدر ثانوي، وطريقة الاحتساب من الملاحظات افتراض من إنارة.' },
  portfolioElements: { verified: false, note: 'عناصر ملف الإنجاز وأوزانها من مصدر ثانوي، وقابلة للتعديل من المدرسة.' },
  timeBaselines: { verified: false, note: 'الأوقات اليدوية تقديرات افتراضية من إنارة لا تستند إلى قياس؛ عدّلها المدرسة حسب واقعها.' },
  editable: 'قابلة للتعديل من المدرسة',
} as const;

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

/** PR 7: the 11 elements of the teacher performance file and their weights (secondary source; editable). e1 ... e11 in this order. */
export const DEFAULT_PORTFOLIO: SaPortfolioElement[] = [
  { key: 'e1', label: 'أداء الواجبات الوظيفية', weight: 10 },
  { key: 'e2', label: 'التفاعل مع المجتمع المهني', weight: 10 },
  { key: 'e3', label: 'التفاعل مع أولياء الأمور', weight: 10 },
  { key: 'e4', label: 'التنويع في استراتيجيات التدريس', weight: 10 },
  { key: 'e5', label: 'تحسين نتائج المتعلمين', weight: 10 },
  { key: 'e6', label: 'إعداد وتنفيذ خطة التعلم', weight: 10 },
  { key: 'e7', label: 'توظيف تقنيات ووسائل التعلم المناسبة', weight: 10 },
  { key: 'e8', label: 'تهيئة البيئة التعليمية', weight: 5 },
  { key: 'e9', label: 'الإدارة الصفية', weight: 5 },
  { key: 'e10', label: 'تحليل نتائج المتعلمين وتشخيص مستوياتهم', weight: 10 },
  { key: 'e11', label: 'تنوع أساليب التقويم', weight: 10 },
];

export const DEFAULT_BEHAVIOUR: SaBehaviourSettings = { baseLabel: 'السلوك الإيجابي', baseMax: 80, distinguishedLabel: 'السلوك المتميز', distinguishedMax: 20, followUpPoints: 2, positivePoints: 2, counsellorIds: [] };

/** PR 4: the commonly used lesson-plan fields (no official MOE form was found; not an official form). */
export const DEFAULT_LESSON_FIELDS: SaLessonField[] = [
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

export function defaultSaConfig(): SaPackConfig {
  const performance = { key: 'performance', label: 'المهام الأدائية والمشاركة', weight: 40 };
  const final = { key: 'final', label: 'اختبار نهاية الفترة', weight: 40 };
  return {
    country: 'SA',
    academicYear: '1448',
    semesters: [{ key: 's1', name: 'الفصل الدراسي الأول' }, { key: 's2', name: 'الفصل الدراسي الثاني' }],
    passMark: 50,
    markDistribution: [
      { category: 'math_science', label: 'الرياضيات والعلوم', components: [{ ...performance }, { key: 'written', label: 'تقويمات تحريرية', weight: 20 }, { ...final }] },
      { category: 'arabic_languages', label: 'اللغة العربية واللغات', components: [{ ...performance }, { key: 'oral_written', label: 'تقويمات شفهية وتحريرية', weight: 20 }, { ...final }] },
      { category: 'formative', label: 'المواد ذات التقويم التكويني', components: [{ ...performance }, { key: 'assessments', label: 'التقويمات', weight: 60 }] },
    ],
    subjects: [
      { name: 'الرياضيات', category: 'math_science' },
      { name: 'العلوم', category: 'math_science' },
      { name: 'لغتي', category: 'arabic_languages' },
      { name: 'اللغة الإنجليزية', category: 'arabic_languages' },
      { name: 'الدراسات الاجتماعية', category: 'formative' },
      { name: 'التربية الفنية', category: 'formative' },
    ],
    earlyGrades: { grades: [1, 2], masteredLabel: 'متقن', notMasteredLabel: 'غير متقن' },
    primaryMasteryLevels: [
      { key: 'full', label: 'متقن للمعيار', min: 100, mastered: true },
      { key: 'advanced', label: 'متقدم', min: 90, mastered: true },
      { key: 'competent', label: 'متمكن', min: 80, mastered: true },
      { key: 'not_mastered', label: 'غير متقن', min: 0, mastered: false },
    ],
    classificationLevels: [
      { key: 'excellent', label: 'ممتاز', min: 90, plan: 'enrichment' },
      { key: 'very_good', label: 'جيد جداً', min: 80, plan: 'enrichment' },
      { key: 'good', label: 'جيد', min: 65, plan: 'reinforcement' },
      { key: 'acceptable', label: 'مقبول', min: 50, plan: 'remedial' },
      { key: 'weak', label: 'ضعيف', min: 0, plan: 'remedial' },
    ],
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

/** The mark distribution for a subject name (its category; formative when the subject is not listed). */
export function distributionFor(config: SaPackConfig, subjectName: string): SaDistribution {
  const cat = config.subjects.find((s) => normaliseLabel(s.name) === normaliseLabel(subjectName))?.category ?? 'formative';
  return config.markDistribution.find((d) => d.category === cat) ?? config.markDistribution[0];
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
  const markDistribution = arr(b.markDistribution, 'توزيع الدرجات', 1, 3).map((d, i) => {
    const o = obj(d, `التوزيع ${i + 1}`);
    if (!SUBJECT_CATEGORIES.includes(o.category as SubjectCategory)) throw bad(`التوزيع ${i + 1}: فئة غير معروفة`);
    const components = arr(o.components, `مكوّنات التوزيع ${i + 1}`, 1, 6).map((c, j) => { const x = obj(c, `المكوّن ${j + 1}`); return { key: key(x.key, `مفتاح المكوّن ${j + 1}`), label: text(x.label, `اسم المكوّن ${j + 1}`), weight: num(x.weight, `وزن المكوّن ${j + 1}`, 0, 100) }; });
    unique(components.map((c) => c.key), `مفاتيح مكوّنات التوزيع ${i + 1}`);
    const sum = components.reduce((n, c) => n + c.weight, 0);
    if (Math.abs(sum - 100) > 0.001) throw bad(`${text(o.label, `اسم التوزيع ${i + 1}`)}: مجموع الأوزان ${sum} ويجب أن يساوي 100`);
    return { category: o.category as SubjectCategory, label: text(o.label, `اسم التوزيع ${i + 1}`), components };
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
    return { key: key(o.key, `مفتاح المستوى ${i + 1}`), label: text(o.label, `اسم المستوى ${i + 1}`), min: num(o.min, `الحد الأدنى للمستوى ${i + 1}`, 0, 100), plan: o.plan as PlanKind };
  });
  checkLevels(levelsIn, 'مستويات التصنيف');
  const masteryIn = arr(b.primaryMasteryLevels, 'مستويات الإتقان', 2, 6).map((l, i) => {
    const o = obj(l, `مستوى الإتقان ${i + 1}`);
    return { key: key(o.key, `مفتاح مستوى الإتقان ${i + 1}`), label: text(o.label, `اسم مستوى الإتقان ${i + 1}`), min: num(o.min, `حد مستوى الإتقان ${i + 1}`, 0, 100), mastered: o.mastered === true };
  });
  checkLevels(masteryIn, 'مستويات الإتقان');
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
    country: 'SA', academicYear: text(b.academicYear, 'العام الدراسي', 20), semesters, passMark: num(b.passMark, 'درجة النجاح', 0, 100), markDistribution, subjects,
    earlyGrades: { grades, masteredLabel: text(e.masteredLabel, 'وصف المتقن', 30), notMasteredLabel: text(e.notMasteredLabel, 'وصف غير المتقن', 30) },
    primaryMasteryLevels: [...masteryIn].sort((x, y) => y.min - x.min), classificationLevels: [...levelsIn].sort((x, y) => y.min - x.min), ...(logoDataUrl ? { logoDataUrl } : {}),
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
