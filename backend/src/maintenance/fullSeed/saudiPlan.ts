// The Saudi school on lms-test (docs/saudi/SAUDI_PACK.md): "مدارس الرياض الأهلية (تجريبية)" with its admin, teachers, classes,
// subjects, students (each with a school student number, never a national ID) and released end-of-term tests with results.
// Pure, like plan.ts: given the run time it returns every document to write, with fixed ids and a seeded random generator, so a
// re-run updates the same documents. run.ts writes them under their own batch (SAUDI_BATCH) in the hidden seed_registry, so they
// are removed on their own. Users carry no password here (run.ts adds the bcrypt hash).
import { createHash } from 'crypto';
import { defaultSaConfig } from '../../saudi/config';
import type { FullSeedPlan, ModelName, PlannedDoc, SeedUser } from './plan';
import { lessonCode, SA_MOE_FRAMEWORK, subjectCode } from '../../saudi/curriculum/codes';
import { checkItem } from '../../saudi/nafs/checks';
import { riyadhDay } from '../../saudi/day';
import { norm } from '../../schoolApp/importSpec';
import { currencyOfCountry } from '../../schoolApp/schoolCurrency';
import { findOutcome, NAFS_DISCLAIMER } from '../../saudi/nafs/framework';

/** Bump when the plan changes: the deploy step re-runs the seed only for a batch it has not written yet. */
export const SAUDI_BATCH = 'saudi-v13'; // v13: the English teacher, the trial class 7T with the test learner tester01@ and the English course on the MOE book SuperGoal 1, semester 2 (titles and pages only; the lesson text is loaded by sa-book-load.yml, never in the repo); v12: fees in SAR (the parents app's fees and in-app notifications sections on; 3 tuition instalments per learner, some overdue, some due within a week with the 7-day reminder sent); v11: parents (parent01..13@, linked to their children, consent given, weekly summaries on the Riyadh day); v10: NAFS items tagged to official outcomes, plus approved reading and science items (PR 13); v9: NAFS-style practice items and a released practice test for 7A (PR 12); v8: the textbook structure of grade 7, semester 1 (PR 11); v7: the official 2025 defaults in the school's settings (PR 10); v5: behaviour notes; v2: four-part names (as in Noor); v3: the maths question bank (table of specifications); v4: attendance (parent report)
export const SAUDI_SCHOOL_ID = 'SA-RIYADH-DEMO';
const SAUDI_COUNTRY = 'SA';
export const SAUDI_SCHOOL_NAME = 'مدارس الرياض الأهلية (تجريبية)';
export const SAUDI_EMAIL_DOMAIN = 'riyadh.school.enara.app';
export const SAUDI_ADMIN_EMAIL = `admin@${SAUDI_EMAIL_DOMAIN}`;
const YEAR = '1448';

export const saOid = (key: string) => createHash('sha1').update(`enara-saudi-v1:${key}`).digest('hex').slice(0, 24);

function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

type Q = { id: string; text: string; options: string[]; answer: string; objective: number; bloom: number; topic: string };
interface SubjectDef { key: 'MATH' | 'SCI' | 'ARB'; name: string; course: string; lessons: string[]; objectives: string[]; test: { title: string; questions: Q[] }; teacher: string }

// Bloom (revised): 1 تذكر, 2 فهم, 3 تطبيق, 4 تحليل, 5 تقويم, 6 تركيب (إبداع).
export const SA_SUBJECTS: SubjectDef[] = [
  {
    key: 'MATH', name: 'الرياضيات', course: 'الرياضيات', teacher: 'math',
    lessons: ['الأعداد الصحيحة', 'مقارنة الأعداد الصحيحة وترتيبها', 'جمع الأعداد الصحيحة وطرحها', 'ضرب الأعداد الصحيحة وقسمتها', 'حل المعادلات ذات الخطوة الواحدة'],
    objectives: ['مقارنة الأعداد الصحيحة وترتيبها', 'جمع الأعداد الصحيحة وطرحها', 'ضرب الأعداد الصحيحة وقسمتها', 'حل معادلات ذات خطوة واحدة'],
    test: {
      title: 'اختبار نهاية الفترة: الأعداد الصحيحة والمعادلات',
      questions: [
        { id: 'q1', text: 'أي الأعداد الآتية أصغر؟', options: ['-7', '-2', '0', '3'], answer: '-7', objective: 0, bloom: 1, topic: 'مقارنة الأعداد الصحيحة' },
        { id: 'q2', text: 'رتّب الأعداد تصاعدياً: 4، -5، 0، -1', options: ['-5، -1، 0، 4', '-1، -5، 0، 4', '4، 0، -1، -5', '0، -1، -5، 4'], answer: '-5، -1، 0، 4', objective: 0, bloom: 2, topic: 'ترتيب الأعداد الصحيحة' },
        { id: 'q3', text: 'ناتج (-8) + 5 يساوي:', options: ['-3', '3', '-13', '13'], answer: '-3', objective: 1, bloom: 3, topic: 'جمع الأعداد الصحيحة' },
        { id: 'q4', text: 'ناتج 6 - (-4) يساوي:', options: ['10', '2', '-10', '-2'], answer: '10', objective: 1, bloom: 3, topic: 'طرح الأعداد الصحيحة' },
        { id: 'q5', text: 'كانت درجة الحرارة -3 ثم ارتفعت 7 درجات، فكم أصبحت؟', options: ['4', '-10', '10', '-4'], answer: '4', objective: 1, bloom: 4, topic: 'مسائل على الأعداد الصحيحة' },
        { id: 'q6', text: 'ناتج (-6) × (-3) يساوي:', options: ['18', '-18', '9', '-9'], answer: '18', objective: 2, bloom: 1, topic: 'ضرب الأعداد الصحيحة' },
        { id: 'q7', text: 'ناتج (-24) ÷ 6 يساوي:', options: ['-4', '4', '-18', '18'], answer: '-4', objective: 2, bloom: 3, topic: 'قسمة الأعداد الصحيحة' },
        { id: 'q8', text: 'قال طالب إن ناتج ضرب عددين سالبين سالب. ما الحكم على قوله؟', options: ['خطأ، لأن الناتج موجب', 'صحيح دائماً', 'صحيح إذا كان العددان زوجيين', 'لا يمكن الحكم'], answer: 'خطأ، لأن الناتج موجب', objective: 2, bloom: 5, topic: 'قواعد الإشارات' },
        { id: 'q9', text: 'حل المعادلة: س + 9 = 4', options: ['-5', '5', '13', '-13'], answer: '-5', objective: 3, bloom: 3, topic: 'معادلات الجمع' },
        { id: 'q10', text: 'أي المعادلات الآتية حلها س = -3؟', options: ['4س = -12', 'س - 3 = 0', '2س = 6', 'س + 3 = 6'], answer: '4س = -12', objective: 3, bloom: 4, topic: 'معادلات الضرب' },
      ],
    },
  },
  {
    key: 'SCI', name: 'العلوم', course: 'العلوم', teacher: 'science',
    lessons: ['المادة وخصائصها', 'حالات المادة', 'التغيرات الفيزيائية والكيميائية', 'الخلية وتركيبها'],
    objectives: ['وصف خصائص المادة', 'التمييز بين التغيرات الفيزيائية والكيميائية', 'تعرّف تركيب الخلية ووظائف أجزائها'],
    test: {
      title: 'اختبار نهاية الفترة: المادة والخلية',
      questions: [
        { id: 'q1', text: 'المادة التي لها شكل ثابت وحجم ثابت هي المادة:', options: ['الصلبة', 'السائلة', 'الغازية', 'البلازما'], answer: 'الصلبة', objective: 0, bloom: 1, topic: 'حالات المادة' },
        { id: 'q2', text: 'لماذا يأخذ السائل شكل الإناء الذي يوضع فيه؟', options: ['لأن جزيئاته تتحرك وتنزلق بعضها فوق بعض', 'لأن جزيئاته ثابتة', 'لأنه ليس له حجم', 'لأن كتلته صغيرة'], answer: 'لأن جزيئاته تتحرك وتنزلق بعضها فوق بعض', objective: 0, bloom: 2, topic: 'خصائص السوائل' },
        { id: 'q3', text: 'أي مما يأتي تغير كيميائي؟', options: ['احتراق الورق', 'انصهار الجليد', 'تقطيع الخشب', 'ذوبان السكر في الماء'], answer: 'احتراق الورق', objective: 1, bloom: 2, topic: 'التغيرات الكيميائية' },
        { id: 'q4', text: 'لاحظت تكوّن فقاعات غاز عند وضع قرص فوّار في الماء. هذا دليل على:', options: ['حدوث تغير كيميائي', 'حدوث تغير فيزيائي فقط', 'تجمد الماء', 'تبخر القرص'], answer: 'حدوث تغير كيميائي', objective: 1, bloom: 4, topic: 'أدلة التغير الكيميائي' },
        { id: 'q5', text: 'صنّف: تجمد الماء في الثلاجة.', options: ['تغير فيزيائي', 'تغير كيميائي', 'تغير نووي', 'ليس تغيراً'], answer: 'تغير فيزيائي', objective: 1, bloom: 3, topic: 'التغيرات الفيزيائية' },
        { id: 'q6', text: 'الجزء المسؤول عن التحكم في أنشطة الخلية هو:', options: ['النواة', 'الغشاء البلازمي', 'السيتوبلازم', 'الفجوة'], answer: 'النواة', objective: 2, bloom: 1, topic: 'أجزاء الخلية' },
        { id: 'q7', text: 'ما الذي يميز الخلية النباتية عن الخلية الحيوانية؟', options: ['الجدار الخلوي والبلاستيدات الخضراء', 'النواة', 'الغشاء البلازمي', 'السيتوبلازم'], answer: 'الجدار الخلوي والبلاستيدات الخضراء', objective: 2, bloom: 4, topic: 'الخلية النباتية والحيوانية' },
        { id: 'q8', text: 'اقترح طالب أن الخلية بلا غشاء بلازمي تبقى حية. ما تقويمك؟', options: ['اقتراح غير صحيح لأن الغشاء ينظم دخول المواد وخروجها', 'اقتراح صحيح', 'صحيح للخلايا النباتية فقط', 'لا يمكن الحكم'], answer: 'اقتراح غير صحيح لأن الغشاء ينظم دخول المواد وخروجها', objective: 2, bloom: 5, topic: 'وظائف أجزاء الخلية' },
      ],
    },
  },
  {
    key: 'ARB', name: 'لغتي', course: 'لغتي الخالدة', teacher: 'arabic',
    lessons: ['الفهم القرائي', 'الهمزة المتوسطة', 'الجملة الاسمية', 'التعبير الكتابي'],
    objectives: ['استنتاج الفكرة الرئيسة من النص', 'كتابة الهمزة المتوسطة كتابة صحيحة', 'تمييز ركني الجملة الاسمية'],
    test: {
      title: 'اختبار نهاية الفترة: الفهم القرائي والرسم الإملائي',
      questions: [
        { id: 'q1', text: 'الفكرة الرئيسة للنص هي:', options: ['المعنى العام الذي يدور حوله النص', 'أول جملة في النص', 'عنوان الدرس', 'آخر كلمة في النص'], answer: 'المعنى العام الذي يدور حوله النص', objective: 0, bloom: 1, topic: 'الفكرة الرئيسة' },
        { id: 'q2', text: 'قرأت نصاً عن فوائد القراءة اليومية. أنسب عنوان له:', options: ['القراءة غذاء العقل', 'رحلة إلى البحر', 'فصل الشتاء', 'مباراة كرة القدم'], answer: 'القراءة غذاء العقل', objective: 0, bloom: 4, topic: 'استنتاج العنوان' },
        { id: 'q3', text: 'الكلمة المكتوبة كتابة صحيحة هي:', options: ['سُئِل', 'سُأل', 'سُءل', 'سؤِل'], answer: 'سُئِل', objective: 1, bloom: 3, topic: 'الهمزة المتوسطة على الياء' },
        { id: 'q4', text: 'كُتبت الهمزة في كلمة (يقرَؤون) على الواو لأن:', options: ['حركتها الضمة وهي أقوى من الفتحة', 'ما قبلها مكسور', 'حركتها الكسرة', 'هي في أول الكلمة'], answer: 'حركتها الضمة وهي أقوى من الفتحة', objective: 1, bloom: 2, topic: 'قاعدة الهمزة المتوسطة' },
        { id: 'q5', text: 'الكلمة المكتوبة كتابة صحيحة هي:', options: ['مسؤول', 'مسئول', 'مسأول', 'مسءول'], answer: 'مسؤول', objective: 1, bloom: 3, topic: 'الهمزة المتوسطة على الواو' },
        { id: 'q6', text: 'المبتدأ في جملة (العلمُ نورٌ) هو:', options: ['العلم', 'نور', 'الجملة كلها', 'لا يوجد مبتدأ'], answer: 'العلم', objective: 2, bloom: 1, topic: 'المبتدأ' },
        { id: 'q7', text: 'أي الجمل الآتية جملة اسمية؟', options: ['الطالبُ مجتهدٌ', 'نجح الطالب', 'يقرأ محمد الكتاب', 'اكتبْ درسك'], answer: 'الطالبُ مجتهدٌ', objective: 2, bloom: 2, topic: 'الجملة الاسمية' },
        { id: 'q8', text: 'كوّن جملة اسمية خبرها مفرد من الخيارات:', options: ['السماءُ صافيةٌ', 'صفت السماء', 'تصفو السماء', 'لتصفُ السماء'], answer: 'السماءُ صافيةٌ', objective: 2, bloom: 6, topic: 'تكوين الجملة الاسمية' },
      ],
    },
  },
];

// The maths department's question bank (a draft, never given to learners): more questions per objective and Bloom level, so a
// table of specifications can be filled from the school's own questions (PR 3).
export const SA_MATH_BANK: Q[] = [
  { id: 'b1', text: 'أي العددين أكبر: -3 أم -9؟', options: ['-3', '-9', 'متساويان', 'لا يمكن المقارنة'], answer: '-3', objective: 0, bloom: 1, topic: 'مقارنة الأعداد الصحيحة' },
  { id: 'b2', text: 'القيمة المطلقة للعدد -12 هي:', options: ['12', '-12', '0', '1'], answer: '12', objective: 0, bloom: 1, topic: 'القيمة المطلقة' },
  { id: 'b3', text: 'لماذا يكون -1 أكبر من -10؟', options: ['لأنه أقرب إلى الصفر على خط الأعداد', 'لأن 1 أصغر من 10', 'لأن الإشارة موجبة', 'لأنهما متساويان'], answer: 'لأنه أقرب إلى الصفر على خط الأعداد', objective: 0, bloom: 2, topic: 'خط الأعداد' },
  { id: 'b4', text: 'سُجلت درجات حرارة: -4، 2، -1. أي ترتيب تنازلي صحيح؟', options: ['2، -1، -4', '-4، -1، 2', '-1، 2، -4', '2، -4، -1'], answer: '2، -1، -4', objective: 0, bloom: 3, topic: 'ترتيب الأعداد الصحيحة' },
  { id: 'b5', text: 'ناتج (-7) + (-5) يساوي:', options: ['-12', '12', '-2', '2'], answer: '-12', objective: 1, bloom: 1, topic: 'جمع عددين سالبين' },
  { id: 'b6', text: 'ما معنى طرح عدد سالب؟', options: ['جمع معكوسه الجمعي', 'طرح قيمته المطلقة', 'ضربه في -1 ثم الطرح', 'لا يجوز طرح عدد سالب'], answer: 'جمع معكوسه الجمعي', objective: 1, bloom: 2, topic: 'طرح الأعداد الصحيحة' },
  { id: 'b7', text: 'ناتج 3 - 11 يساوي:', options: ['-8', '8', '14', '-14'], answer: '-8', objective: 1, bloom: 3, topic: 'طرح الأعداد الصحيحة' },
  { id: 'b8', text: 'في حساب بنكي 200 ريال، سُحب منه 350 ريالاً. ما الرصيد؟', options: ['-150', '150', '550', '-550'], answer: '-150', objective: 1, bloom: 4, topic: 'مسائل حياتية' },
  { id: 'b9', text: 'حلّ طالب: -6 - 4 = -2. ما تقويمك لحلّه؟', options: ['خطأ، والصواب -10', 'صحيح', 'خطأ، والصواب 10', 'خطأ، والصواب 2'], answer: 'خطأ، والصواب -10', objective: 1, bloom: 5, topic: 'تقويم الحلول' },
  { id: 'b10', text: 'ناتج (-4) × 5 يساوي:', options: ['-20', '20', '1', '-9'], answer: '-20', objective: 2, bloom: 1, topic: 'ضرب الأعداد الصحيحة' },
  { id: 'b11', text: 'لماذا ناتج (-2) × (-3) موجب؟', options: ['لأن ضرب عددين لهما الإشارة نفسها موجب', 'لأن 2 × 3 = 6', 'لأن الإشارة السالبة تختفي دائماً', 'لأن العددين صغيران'], answer: 'لأن ضرب عددين لهما الإشارة نفسها موجب', objective: 2, bloom: 2, topic: 'قواعد الإشارات' },
  { id: 'b12', text: 'غطس غوّاص 3 أمتار كل دقيقة لمدة 4 دقائق. كم أصبح موقعه بالنسبة لسطح الماء؟', options: ['-12', '12', '-7', '7'], answer: '-12', objective: 2, bloom: 4, topic: 'مسائل على الضرب' },
  { id: 'b13', text: 'حل المعادلة: 3س = -15', options: ['-5', '5', '-45', '45'], answer: '-5', objective: 3, bloom: 3, topic: 'معادلات الضرب' },
  { id: 'b14', text: 'اكتب معادلة تمثّل: عدد إذا طُرح منه 4 كان الناتج -9.', options: ['س - 4 = -9', 'س + 4 = -9', '4 - س = -9', 'س = -9 - 4 - 4'], answer: 'س - 4 = -9', objective: 3, bloom: 6, topic: 'كتابة المعادلات' },
  { id: 'b15', text: 'ما الخطوة الأولى لحل المعادلة س + 7 = 2؟', options: ['طرح 7 من الطرفين', 'جمع 7 للطرفين', 'قسمة الطرفين على 7', 'ضرب الطرفين في 7'], answer: 'طرح 7 من الطرفين', objective: 3, bloom: 2, topic: 'خطوات حل المعادلة' },
  { id: 'b16', text: 'حل المعادلة: س ÷ (-2) = 6', options: ['-12', '12', '-3', '3'], answer: '-12', objective: 3, bloom: 3, topic: 'معادلات القسمة' },
];

// PR 11: a demonstration table of contents for grade 7, semester 1 (generic topic titles and illustrative page counts; not the
// MOE textbook's own contents). `lesson` links a book lesson to the subject's ENARA lesson (index into SA_SUBJECTS[].lessons).
type BookDef = { title: string; lessons: { title: string; pages: number; lesson?: number }[] }[];
export const SA_BOOKS: Record<string, BookDef> = {
  MATH: [
    { title: 'الأعداد الصحيحة', lessons: [{ title: 'الأعداد الصحيحة وتمثيلها على خط الأعداد', pages: 5, lesson: 0 }, { title: 'مقارنة الأعداد الصحيحة وترتيبها', pages: 4, lesson: 1 }, { title: 'جمع الأعداد الصحيحة', pages: 5, lesson: 2 }, { title: 'طرح الأعداد الصحيحة', pages: 4, lesson: 2 }, { title: 'ضرب الأعداد الصحيحة وقسمتها', pages: 6, lesson: 3 }] },
    { title: 'المعادلات', lessons: [{ title: 'كتابة العبارات الجبرية', pages: 4 }, { title: 'حل المعادلات ذات الخطوة الواحدة', pages: 6, lesson: 4 }] },
  ],
  SCI: [
    { title: 'المادة', lessons: [{ title: 'المادة وخصائصها', pages: 6, lesson: 0 }, { title: 'حالات المادة', pages: 5, lesson: 1 }, { title: 'التغيرات الفيزيائية والكيميائية', pages: 7, lesson: 2 }] },
    { title: 'الخلايا', lessons: [{ title: 'الخلية وتركيبها', pages: 6, lesson: 3 }, { title: 'الخلية النباتية والخلية الحيوانية', pages: 5, lesson: 3 }] },
  ],
  ARB: [
    { title: 'الوحدة الأولى', lessons: [{ title: 'نص الفهم القرائي', pages: 6, lesson: 0 }, { title: 'الرسم الإملائي: الهمزة المتوسطة', pages: 4, lesson: 1 }, { title: 'الصنف اللغوي: الجملة الاسمية', pages: 5, lesson: 2 }, { title: 'التواصل الكتابي', pages: 4, lesson: 3 }] },
    { title: 'الوحدة الثانية', lessons: [{ title: 'نص الاستماع', pages: 3 }, { title: 'الأسلوب اللغوي', pages: 4 }] },
  ],
};

// PR 12: NAFS-style practice items of the maths department (written by ENARA for the demo; not official items), on the grade-9
// framework (the content of grades 7-9), approved by the maths teacher, and a released practice test for 7A built from them.
// PR 13: each item targets one official outcome (ETEC 2026); its branch and sub-branch come from the catalogue.
export const SA_NAFS_ITEMS: { key: string; outcome: string; bloom: number; stem: string; options: string[]; answer: number }[] = [
  { key: 'n1', outcome: '9-4-1-2-2', bloom: 3, stem: 'اشترى خالد ثلاثة دفاتر سعر الواحد 12 ريالاً، ودفع 50 ريالاً. كم ريالاً يتبقى له؟', options: ['14', '36', '24', '38'], answer: 0 },
  { key: 'n2', outcome: '9-4-1-1-1', bloom: 2, stem: 'أي الأعداد الآتية عدد نسبي وليس عدداً صحيحاً؟', options: ['0.75', '-4', '9', '0'], answer: 0 },
  { key: 'n3', outcome: '9-4-1-2-2', bloom: 4, stem: 'قارن بين ناتج (-3) × (-4) وناتج (-3) + (-4). أي العبارات الآتية صحيحة؟', options: ['الأول أكبر لأن ناتجه 12', 'الثاني أكبر لأن ناتجه 7', 'الناتجان متساويان', 'الأول أصغر لأن ناتجه -12'], answer: 0 },
  { key: 'n4', outcome: '9-4-2-2-1', bloom: 3, stem: 'إذا كانت س = 4، فما قيمة العبارة 3س − 5؟', options: ['7', '17', '2', '12'], answer: 0 },
  { key: 'n5', outcome: '9-4-2-1-1', bloom: 4, stem: 'تأمل النمط: 5، 9، 13، 17، ... ما الحد العاشر في هذا النمط؟', options: ['41', '45', '37', '49'], answer: 0 },
  { key: 'n6', outcome: '9-4-4-2-1', bloom: 3, stem: 'درجات خمسة طلاب في اختبار قصير: 6، 8، 7، 9، 10. ما المتوسط الحسابي لهذه الدرجات؟', options: ['8', '7', '9', '40'], answer: 0 },
  { key: 'n7', outcome: '9-4-4-1-1', bloom: 4, stem: 'مبيعات متجر في أربعة أيام: السبت 20، الأحد 35، الاثنين 10، الثلاثاء 30. في أي يومين كان مجموع المبيعات 50؟', options: ['السبت والثلاثاء', 'الأحد والاثنين', 'الأحد والثلاثاء', 'السبت والأحد'], answer: 0 },
  { key: 'n8', outcome: '9-4-3-1-1', bloom: 2, stem: 'مجموع قياسات الزوايا الداخلية لأي مثلث يساوي:', options: ['180 درجة', '360 درجة', '90 درجة', '270 درجة'], answer: 0 },
  { key: 'n9', outcome: '9-4-4-3-1', bloom: 3, stem: 'في كيس ثلاث كرات حمراء وخمس كرات زرقاء، سُحبت كرة واحدة عشوائياً. ما احتمال أن تكون حمراء؟', options: ['3/8', '5/8', '3/5', '1/3'], answer: 0 },
];

// PR 13: approved reading and science items (grade-9 framework; written by ENARA for the demo, not official items). Not in 7A's test.
export const SA_NAFS_READING_PASSAGE = 'في صباح يوم مشمس، قررت مدرسة الحي إطلاق حملة لتشجير الساحة الخلفية. اجتمع الطلاب مع معلميهم، ووزعوا المهام بينهم: فريق يحفر، وفريق يجلب الشتلات، وفريق يسقيها. وبعد أسابيع قليلة، صارت الساحة الجرداء حديقة صغيرة يستظل بها الطلاب في الفسحة، وأدرك الجميع أن العمل المشترك يصنع ما يعجز عنه الفرد.';
export const SA_NAFS_EXTRA: { key: string; subject: 'reading' | 'science'; outcome: string; bloom: number; stem: string; passage?: string; options: string[]; answer: number }[] = [
  { key: 'r1', subject: 'reading', outcome: '9-2-1-1-1', bloom: 2, passage: SA_NAFS_READING_PASSAGE, stem: 'ما معنى كلمة (الجرداء) كما وردت في النص؟', options: ['الخالية من النبات', 'المزدحمة بالناس', 'الواسعة جداً', 'المرتفعة عن الأرض'], answer: 0 },
  { key: 'r2', subject: 'reading', outcome: '9-2-1-1-2', bloom: 2, passage: SA_NAFS_READING_PASSAGE, stem: 'ما الفكرة الرئيسة للنص؟', options: ['قيمة العمل الجماعي', 'أهمية وقت الفسحة', 'طريقة سقي الشتلات', 'صعوبة حفر الأرض'], answer: 0 },
  { key: 'r3', subject: 'reading', outcome: '9-2-1-1-3', bloom: 5, passage: SA_NAFS_READING_PASSAGE, stem: 'أي العبارات الآتية أدق في تقويم قرار توزيع المهام على فرق؟', options: ['نظّم العمل وأشرك الجميع', 'أخّر إنجاز الحملة كثيراً', 'لم يكن له أثر في النتيجة', 'جعل العمل للمعلمين وحدهم'], answer: 0 },
  { key: 's1', subject: 'science', outcome: '9-5-1-1-1', bloom: 1, stem: 'ما الوحدة الأساسية لبناء المخلوقات الحية؟', options: ['الخلية', 'النسيج', 'العضو', 'الجهاز'], answer: 0 },
  { key: 's2', subject: 'science', outcome: '9-5-2-2-4', bloom: 3, stem: 'عندما تتوقف الحافلة فجأة يندفع الركاب إلى الأمام. ما الذي يفسر ذلك؟', options: ['القصور الذاتي', 'قوة الاحتكاك', 'الجاذبية الأرضية', 'قوة الطفو'], answer: 0 },
  { key: 's3', subject: 'science', outcome: '9-5-3-2-1', bloom: 2, stem: 'أي مما يأتي من أسباب التغير المناخي؟', options: ['زيادة غازات الدفيئة', 'دوران القمر حول الأرض', 'تعاقب الليل والنهار', 'حركة المد والجزر'], answer: 0 },
];

const MALE = ['محمد', 'عبدالرحمن', 'فيصل', 'سلطان', 'تركي', 'خالد', 'ناصر', 'بندر', 'ريان', 'يزيد', 'عمر', 'سعود', 'مشعل', 'نواف', 'عبدالعزيز', 'ماجد', 'راكان', 'زياد', 'حمد', 'إبراهيم', 'يوسف', 'أنس', 'مازن', 'هشام', 'عبدالله', 'سامي', 'وليد', 'معاذ', 'طلال', 'فارس', 'أسامة', 'بدر'];
const FEMALE = ['نورة', 'سارة', 'منيرة', 'هيفاء', 'أمل', 'ريم', 'لطيفة', 'العنود', 'الجوهرة', 'مها', 'هند', 'وفاء', 'أسماء', 'عبير', 'فاطمة', 'حصة'];
const FAMILY = ['الغامدي', 'الزهراني', 'الحربي', 'المطيري', 'العنزي', 'الشمري', 'السبيعي', 'العمري', 'القرني', 'البقمي', 'الجهني', 'الرشيدي', 'الحارثي', 'المالكي', 'الشهراني', 'العسيري', 'الدوسري', 'العتيبي', 'اليامي', 'الخالدي'];

// v11: younger siblings (grade 2) named after an older learner's father's line: learner number -> the older sibling's number.
const SIBLINGS: Record<number, number> = { 25: 1, 26: 13 };

export interface SaGroupDef { key: string; name: string; grade: string; gradeNumber: number; size: number; subjects: SubjectDef['key'][] }
export const SA_GROUPS: SaGroupDef[] = [
  { key: '7A', name: 'الأول المتوسط (أ)', grade: 'الصف الأول المتوسط', gradeNumber: 7, size: 12, subjects: ['MATH', 'SCI', 'ARB'] },
  { key: '7B', name: 'الأول المتوسط (ب)', grade: 'الصف الأول المتوسط', gradeNumber: 7, size: 12, subjects: ['MATH', 'SCI', 'ARB'] },
  { key: '2P', name: 'الثاني الابتدائي (أ)', grade: 'الصف الثاني الابتدائي', gradeNumber: 2, size: 8, subjects: ['ARB'] },
];
const STAFF = [
  { key: 'admin', first: 'عبدالله', last: 'القحطاني', email: SAUDI_ADMIN_EMAIL, role: 'admin', state: 'مدير المدرسة (مشرف حساب المدرسة)' },
  { key: 'math', first: 'نورة', last: 'العتيبي', email: `noura.alotaibi@${SAUDI_EMAIL_DOMAIN}`, role: 'teacher', state: 'معلمة الرياضيات' },
  { key: 'science', first: 'فهد', last: 'الشهري', email: `fahad.alshehri@${SAUDI_EMAIL_DOMAIN}`, role: 'teacher', state: 'معلم العلوم' },
  { key: 'arabic', first: 'سارة', last: 'الدوسري', email: `sara.aldosari@${SAUDI_EMAIL_DOMAIN}`, role: 'teacher', state: 'معلمة لغتي' },
  // v13: the English teacher (the trial class 7T's English course).
  { key: 'english', first: 'ريم', last: 'الحربي', email: `reem.alharbi@${SAUDI_EMAIL_DOMAIN}`, role: 'teacher', state: 'معلمة اللغة الإنجليزية' },
] as const;

// v13 (owner go, 7 Dec 2026): a test account on the live tutor with a real Saudi book. The trial class 7T («الأول المتوسط (تجريبي)»)
// has one learner, tester01@, and one course: English on the MOE student book of grade 7 (first intermediate), semester 2, 1447
// (SuperGoal 1, McGraw-Hill adaptation; Student Book units 9-16 and their Workbook pages). Only titles and page numbers are here.
// The lesson text is read from the book by .github/workflows/sa-book-load.yml (OCR) and uploaded as each lesson's file by the
// English teacher; it is never committed. deploy/lms-test/sabook/book.json holds the same lessons with the PDF's page numbers
// (test/saudiEnglishBook.test.ts keeps the two the same). Printed page = PDF page + 69 in the Student Book part.
export const SA_TRIAL_GROUP = 'GRP-SA-7T';
export const SA_TESTER_EMAIL = `tester01@${SAUDI_EMAIL_DOMAIN}`;
export const SA_ENGLISH_CURRICULUM = 'CUR-SA-ENG7S2';
export const SA_ENGLISH_TEACHER_EMAIL = `reem.alharbi@${SAUDI_EMAIL_DOMAIN}`;
export interface SaBookLesson { id: string; title: string; studentBook: [number, number]; workbook: [number, number] }
export const SA_ENGLISH_BOOK: SaBookLesson[] = [
  { id: 'L1', title: 'Unit 9: What Do You Do?', studentBook: [78, 85], workbook: [223, 226] },
  { id: 'L2', title: "Unit 10: What's School Like?", studentBook: [86, 93], workbook: [227, 230] },
  { id: 'L3', title: 'Unit 11: What Time Do You Get Up?', studentBook: [94, 101], workbook: [231, 234] },
  { id: 'L4', title: 'Unit 12: What Can You Do There?', studentBook: [102, 109], workbook: [235, 238] },
  { id: 'L5', title: 'Expansion: Units 9-12', studentBook: [110, 117], workbook: [239, 240] },
  { id: 'L6', title: 'Unit 13: What Are You Going to Wear There?', studentBook: [118, 125], workbook: [241, 244] },
  { id: 'L7', title: "Unit 14: Let's Celebrate", studentBook: [126, 133], workbook: [245, 248] },
  { id: 'L8', title: 'Unit 15: Then and Now', studentBook: [134, 141], workbook: [249, 252] },
  { id: 'L9', title: 'Unit 16: What Did You Do Last Week?', studentBook: [142, 149], workbook: [253, 256] },
  { id: 'L10', title: 'Expansion: Units 13-16', studentBook: [150, 154], workbook: [257, 258] },
];

export function buildSaudiPlan(now: Date): FullSeedPlan {
  const R = rng(20261130);
  const RA = rng(20261201);
  const RB = rng(20261202); // behaviour notes (v5), own stream too // attendance (v4) has its own stream, so the names and results of v1-v3 stay the same
  const DAY = 86_400_000;
  const ago = (days: number, hour = 9) => { const d = new Date(now.getTime() - days * DAY); d.setUTCHours(hour, 0, 0, 0); return d.getTime() > now.getTime() - 20 * 60_000 ? new Date(now.getTime() - 20 * 60_000) : d; };
  const docs: PlannedDoc[] = []; const users: SeedUser[] = [];
  const add = (model: ModelName, key: string, doc: Record<string, unknown>) => { docs.push({ model, key, doc: { _id: saOid(`${model}:${key}`), ...doc } }); };
  const uid = (key: string) => saOid(`User:${key}`);
  const school = SAUDI_SCHOOL_ID; const created = ago(40);
  const user = (key: string, name: string, email: string, role: string, state: string, extra: Record<string, unknown> = {}, at = created) => {
    add('User', key, { email, role, name, status: 'active', origin: 'live', tokenVersion: 0, institutionId: school, createdAt: at, updatedAt: at, ...extra });
    users.push({ key, role, name, email, schoolId: school, school: SAUDI_SCHOOL_NAME, state, userId: uid(key) });
  };

  for (const s of STAFF) user(`sa.${s.key}`, `${s.first} ${s.last}`, s.email, s.role, s.state);
  const admin = uid('sa.admin');
  const config = { ...defaultSaConfig(), updatedAt: created, updatedBy: admin };
  add('Institution', school, {
    id: school, name: SAUDI_SCHOOL_NAME, status: 'active', createdBy: admin, contactName: 'عبدالله القحطاني', contactEmail: SAUDI_ADMIN_EMAIL, timeZone: 'Asia/Riyadh', country: SAUDI_COUNTRY, emailLanguage: 'ar',
    parentPortal: { access: 'free', showResults: 'after_release', codeTtlDays: 14, teachersMayIssueCodes: true, updatedAt: created, updatedBy: SAUDI_ADMIN_EMAIL },
    learningSettings: { pathwayMode: 'teacher_controlled' }, saPack: config, createdAt: created, updatedAt: created,
    // v12: the parents app's fees (and the in-app notifications that carry the fee reminders); the currency comes from the country.
    schoolApp: { sections: { fees: true, notifications: true }, feesVisibleTo: 'all', updatedAt: created, updatedBy: SAUDI_ADMIN_EMAIL },
  });

  // Subjects: a curriculum each, with lessons and objectives (Arabic), and the end-of-term test.
  const curId = (k: string) => `CUR-SA-${k}`;
  for (const sub of SA_SUBJECTS) {
    add('Curriculum', curId(sub.key), {
      id: curId(sub.key), name: sub.course, institutionId: school, courseName: sub.course, type: 'National', level: 'الصف الأول المتوسط', languages: ['Arabic'], summary: `${sub.course} للصف الأول المتوسط`, description: `دروس ${sub.course}`,
      lastUpdated: created.toISOString().slice(0, 10), subjectsCount: sub.lessons.length, status: 'deployed', origin: 'live', createdBy: uid(`sa.${sub.teacher}`),
      chapters: sub.lessons.map((t, i) => ({ id: `${curId(sub.key)}-L${i + 1}`, title: t, description: t, uploads: [] })), createdAt: created, updatedAt: created,
    });
    sub.objectives.forEach((t, i) => add('LearningObjective', `${curId(sub.key)}-O${i + 1}`, {
      id: `${curId(sub.key)}-O${i + 1}`, institutionId: school, curriculumId: curId(sub.key), courseId: sub.key, lessonIds: [`${curId(sub.key)}-L${Math.min(i + 2, sub.lessons.length)}`], code: `SA-${sub.key}-${i + 1}`, title: t, description: t,
      language: 'ar', difficultyLevel: 2 + (i % 3), status: 'approved', version: 1, origin: 'teacher', approvedBy: admin, approvedAt: created, createdBy: uid(`sa.${sub.teacher}`), createdAt: created, updatedAt: created,
    }));
    const asId = `AS-SA-${sub.key}-1`; const at = ago(21);
    const questions = sub.test.questions.map((q) => ({ id: q.id, type: 'multiple-choice', text: q.text, options: q.options, correctAnswer: q.answer, explanation: '', points: 1, source: 'manual', topic: q.topic, objectiveIds: [`${curId(sub.key)}-O${q.objective + 1}`], cognitiveLevel: q.bloom, difficulty: 2 + (q.bloom > 3 ? 1 : 0) }));
    add('Assessment', asId, { id: asId, title: sub.test.title, subject: sub.name, institutionId: school, curriculumId: curId(sub.key), duration: 40, status: 'completed', difficulty: 'Medium', assessmentKind: 'unit_test', lifecycle: 'published', publishedVersion: 1,
      hasUnpublishedChanges: false, maxAttempts: 1, answerReveal: 'after-close', questions, createdBy: uid(`sa.${sub.teacher}`), language: 'ar', origin: 'live', dueDate: ago(14).toISOString().slice(0, 10), createdAt: at, updatedAt: at });
    add('AssessmentVersion', asId, { assessmentId: asId, institutionId: school, version: 1, title: sub.test.title, subject: sub.name, duration: 40, questions, totalPoints: questions.length, publishedBy: uid(`sa.${sub.teacher}`), publishedAt: at });
  }

  {
    const id = 'AS-SA-MATH-BANK'; const at = ago(25);
    const questions = SA_MATH_BANK.map((q) => ({ id: q.id, type: 'multiple-choice', text: q.text, options: q.options, correctAnswer: q.answer, explanation: '', points: 1, source: 'manual', topic: q.topic, objectiveIds: [`${curId('MATH')}-O${q.objective + 1}`], cognitiveLevel: q.bloom, difficulty: 2 + (q.bloom > 3 ? 1 : 0) }));
    add('Assessment', id, { id, title: 'بنك أسئلة الرياضيات: الأعداد الصحيحة والمعادلات', subject: 'الرياضيات', institutionId: school, curriculumId: curId('MATH'), duration: 40, status: 'upcoming', difficulty: 'Medium', assessmentKind: 'practice', lifecycle: 'draft', publishedVersion: 0,
      hasUnpublishedChanges: true, maxAttempts: 1, answerReveal: 'never', questions, createdBy: uid('sa.math'), language: 'ar', origin: 'live', createdAt: at, updatedAt: at });
  }

  // PR 11: the textbook structure of grade 7, semester 1, for maths, science and لغتي الخالدة: a demonstration table of contents
  // (generic titles and illustrative pages, not the MOE book's own), linked to the subject's ENARA lessons and confirmed by its
  // teacher. The school replaces it with its own book's contents. No textbook text.
  {
    for (const sub of SA_SUBJECTS) {
      const code = subjectCode(sub.name);
      const book = SA_BOOKS[sub.key];
      let page = 10;
      const units = book.map((u, ui) => ({ n: ui + 1, title: u.title, code: lessonCode(code, 7, 1, ui + 1), lessons: u.lessons.map((l, li) => {
        const from = page; page += l.pages;
        return { n: li + 1, title: l.title, code: lessonCode(code, 7, 1, ui + 1, li + 1), pageFrom: from, pageTo: page - 1, lessonIds: l.lesson !== undefined ? [`${curId(sub.key)}-L${l.lesson + 1}`] : [] };
      }) }));
      add('SaBook', `${sub.key}-G7-S1`, { id: `sabk_seed_${sub.key.toLowerCase()}_g7s1`, institutionId: school, grade: 7, semester: 1, subject: code, subjectName: sub.key === 'ARB' ? 'لغتي الخالدة' : sub.name,
        edition: 'فهرس تجريبي للعرض (ليس فهرس الكتاب الرسمي)', curriculumId: curId(sub.key), units, status: 'confirmed', source: 'seed', createdBy: uid(`sa.${sub.teacher}`), confirmedBy: uid(`sa.${sub.teacher}`), confirmedAt: created, createdAt: created, updatedAt: created });
      // The objectives on a linked lesson carry its code under the SA-MOE framework (as confirming the book does).
      sub.objectives.forEach((_t, i) => {
        const lessonIdx = Math.min(i + 2, sub.lessons.length) - 1;
        const at = units.flatMap((u) => u.lessons).find((l) => l.lessonIds.includes(`${curId(sub.key)}-L${lessonIdx + 1}`));
        const obj = docs.find((d) => d.model === 'LearningObjective' && d.key === `${curId(sub.key)}-O${i + 1}`);
        if (at && obj) obj.doc.curriculumCodes = [{ framework: SA_MOE_FRAMEWORK, code: at.code }];
      });
    }
  }

  // Classes, students (with a school number) and their results.
  let n = 0; const used = new Set<string>();
  const roster: { n: number; id: string; key: string; name: string; grade: number; at: string }[] = [];
  for (const g of SA_GROUPS) {
    const gid = `GRP-SA-${g.key}`;
    const members: { id: string; key: string; ability: number; name: string }[] = [];
    for (let i = 0; i < g.size; i++) {
      n += 1;
      let name = '';
      // Four-part names (الاسم الرباعي), as Noor lists learners: first, father, grandfather, family.
      for (let tries = 0; !name || used.has(name); tries++) name = `${MALE[Math.floor(R() * MALE.length)]} ${MALE[Math.floor(R() * MALE.length)]} ${MALE[Math.floor(R() * MALE.length)]} ${FAMILY[Math.floor(R() * FAMILY.length)]}`;
      used.add(name);
      // v11: student25 (grade 2) and student26 are the younger siblings of student01 and student13 (the same father's line), so a
      // parent has two children in two grades. Only the name changes; the random stream (and every other learner) stays the same.
      const sibling = SIBLINGS[n] !== undefined ? roster.find((r) => r.n === SIBLINGS[n]) : undefined;
      if (sibling) { const own = name.split(' ')[0]; const line = sibling.name.split(' ').slice(1, 3).join(' '); name = `${own} ${line} ${sibling.name.split(' ').slice(-1)[0]}`; if (used.has(name)) name = `${MALE.find((m) => !used.has(`${m} ${line} ${sibling.name.split(' ').slice(-1)[0]}`))} ${line} ${sibling.name.split(' ').slice(-1)[0]}`; used.add(name); }
      // Abilities spread over the whole range, so every classification level has learners.
      const ability = Math.min(0.98, Math.max(0.2, 0.98 - (i / (g.size - 1)) * 0.72 + (R() - 0.5) * 0.08));
      const id = `STU-SA-${String(n).padStart(3, '0')}`; const key = `sa.s${n}`; const email = `student${String(n).padStart(2, '0')}@${SAUDI_EMAIL_DOMAIN}`;
      add('Student', id, { id, name, email, grade: g.grade, avatar: `${name.split(' ')[0][0]}${name.split(' ').slice(-1)[0].replace(/^ال/, '')[0]}`, institutionId: school, batchId: gid, academicYear: YEAR, learnerAgeBand: g.gradeNumber < 7 ? 'child' : 'teen',
        schoolStudentNumber: `44${g.gradeNumber}${String(n).padStart(4, '0')}`, uiMode: 'standard', uiLanguage: 'ar', learningGoal: 'school', status: ability > 0.85 ? 'excelling' : ability < 0.5 ? 'at risk' : 'on track',
        progress: Math.round(ability * 80), avgScore: Math.round(ability * 100), origin: 'live', createdAt: created, updatedAt: created });
      user(key, name, email, 'student', `${g.name}، رقم الطالب ${44}${g.gradeNumber}${String(n).padStart(4, '0')}`, { studentId: id });
      add('ClassEnrollment', `${id}:${gid}`, { id: `enr-${id.toLowerCase()}-${gid.toLowerCase()}`, institutionId: school, studentId: id, scope: 'group', targetId: gid, role: 'learner', status: 'active', source: 'manual', startedAt: created, createdBy: admin, createdAt: created, updatedAt: created });
      members.push({ id, key, ability, name });
      roster.push({ n, id, key, name, grade: g.gradeNumber, at: g.name });
      // A few behaviour notes over the last month from the class's teachers (grades 7 only): more positive notes for stronger learners.
      if (g.gradeNumber >= 7) for (let k = 0; k < 3; k++) {
        const positive = RB() < 0.35 + ability * 0.55; const types = positive ? ['participation', 'discipline', 'cooperation', 'homework', 'initiative', 'respect'] : ['participation_low', 'late', 'homework_missing', 'discipline_issue'];
        const type = types[Math.floor(RB() * types.length)]; const teacherKey = ['math', 'science', 'arabic'][k % 3]; const day = new Date(now.getTime() - (2 + Math.floor(RB() * 26)) * DAY);
        if (day.getUTCDay() === 5 || day.getUTCDay() === 6) day.setUTCDate(day.getUTCDate() - 2);
        add('SaBehaviourNote', `${id}:b${k}`, { id: `sab_${saOid(`beh:${id}:${k}`)}`, institutionId: school, studentId: id, teacherId: uid(`sa.${teacherKey}`), kind: positive ? 'positive' : 'followUp', type, date: day.toISOString().slice(0, 10), createdAt: day });
      }
      // Daily attendance for the last six school weeks (Sunday to Thursday): mostly present, a few absences and late arrivals.
      for (let d = 1; d <= 42; d++) {
        const day = new Date(now.getTime() - d * DAY); const wd = day.getUTCDay();
        if (wd === 5 || wd === 6) continue;
        const date = day.toISOString().slice(0, 10); const r = RA();
        const status = r < 0.05 + (1 - ability) * 0.06 ? 'absent' : r < 0.1 + (1 - ability) * 0.08 ? 'late' : r < 0.12 ? 'excused' : 'present';
        add('SchoolDailyAttendance', `${id}:${date}`, { id: `att-${saOid(`att:${id}:${date}`).slice(0, 16)}`, institutionId: school, studentId: id, date, status, source: { kind: 'import', ref: 'noor', at: new Date(day.getTime() + 9 * 3_600_000) }, createdAt: day, updatedAt: day });
      }
    }
    add('Batch', gid, { id: gid, name: g.name, institutionId: school, academicYear: YEAR, studentCount: g.size, origin: 'live', learnerAgeBand: g.gradeNumber < 7 ? 'child' : 'teen', createdAt: created, updatedAt: created });
    for (const k of g.subjects) {
      const sub = SA_SUBJECTS.find((s) => s.key === k)!; const cid = `CLS-SA-${g.key}-${k}`; const teacher = uid(`sa.${sub.teacher}`);
      add('CourseInstance', cid, { id: cid, courseId: k, courseName: `${sub.course} – ${g.name}`, institutionId: school, visibility: 'student', isDemo: false, academicYear: YEAR, batchId: gid, curriculumId: curId(k), studentIds: [], instructorIds: [teacher], origin: 'live', createdAt: created, updatedAt: created });
      if (g.gradeNumber < 7) continue; // grades 1-2: skills only (mastered / not mastered), no numeric test here
      const asId = `AS-SA-${k}-1`; const asg = `ASG-${cid}-1`; const opens = ago(16, 7); const due = ago(14, 20);
      add('Assignment', asg, { id: asg, institutionId: school, assessmentId: asId, assessmentVersion: 1, title: sub.test.title, classId: cid, state: 'closed', opensAt: opens, dueAt: due, timeZone: 'Asia/Riyadh', latePolicy: 'not_accepted', maxAttempts: 1,
        releasePolicy: 'manual', answerReveal: 'after-close', tutorPolicy: 'hints_only', assessmentKind: 'unit_test', format: 'written', extensions: [], createdBy: teacher,
        history: [{ at: ago(17), by: teacher, action: 'published' }, { at: due, by: 'system', action: 'closed' }], origin: 'live', createdAt: ago(17), updatedAt: due });
      for (const m of members) {
        // Each question: right with the learner's ability, harder for higher Bloom levels.
        const answers = sub.test.questions.map((q) => {
          const right = R() < Math.min(0.99, Math.max(0.03, m.ability - (q.bloom - 2) * 0.06));
          const wrong = q.options.find((o) => o !== q.answer)!;
          return { questionId: q.id, questionText: q.text, topic: q.topic, studentAnswer: right ? q.answer : wrong, correctAnswer: q.answer, isCorrect: right, explanation: '', points: right ? 1 : 0, maxPoints: 1, method: 'rule' };
        });
        const pts = answers.reduce((s, a) => s + a.points, 0); const score = Math.round((pts / answers.length) * 100);
        const sub0 = new Date(opens.getTime() + DAY + Math.floor(R() * 6) * 3_600_000); const rel = ago(12, 11); const attId = `ATT-${cid}-1-${m.id}`;
        add('AssessmentAttempt', attId, { id: attId, assessmentId: asId, assessmentTitle: sub.test.title, subject: sub.name, studentId: m.id, institutionId: school, status: 'submitted', answers, score, startedAt: new Date(sub0.getTime() - 30 * 60_000), submittedAt: sub0,
          timeSpentSec: 1500 + Math.floor(R() * 900), assignmentId: asg, assessmentVersion: 1, gradingStatus: 'released', totalPoints: pts, maxPoints: answers.length, finalizedAt: sub0, releasedAt: rel,
          history: [{ at: sub0, by: uid(m.key), action: 'submitted' }], origin: 'live', createdAt: sub0, updatedAt: rel });
        add('GradeLedgerEntry', `${attId}:submitted`, { id: `gl-${saOid(`gl:${attId}:s`)}`, institutionId: school, assignmentId: asg, attemptId: attId, attemptNumber: 1, studentId: m.id, reason: 'submitted', actor: 'student', from: null, to: { points: pts, maxPoints: answers.length, percent: score, status: 'submitted' }, at: sub0, createdAt: sub0 });
        add('GradeLedgerEntry', `${attId}:released`, { id: `gl-${saOid(`gl:${attId}:r`)}`, institutionId: school, assignmentId: asg, attemptId: attId, attemptNumber: 1, studentId: m.id, reason: 'released', actor: teacher, from: { points: pts, maxPoints: answers.length, percent: score, status: 'finalized' }, to: { points: pts, maxPoints: answers.length, percent: score, status: 'released' }, at: rel, createdAt: rel });
      }
    }
    // PR 12: the NAFS-style practice test of 7A (maths), released, from the approved demo items (answer order rotated per item).
    if (g.key === '7A') {
      const RN = rng(20261203); // own stream: the data of earlier batches stays the same
      const teacher = uid('sa.math'); const cid = 'CLS-SA-7A-MATH'; const asId = 'AS-NAFS-DEMO-1'; const asg = `ASG-${cid}-NAFS-1`; const opens = ago(9, 7); const due = ago(7, 20); const rel = ago(6, 11);
      const items = SA_NAFS_ITEMS.map((it, k) => {
        const rot = k % 4; const options = it.options.map((_, i) => it.options[(i + rot) % 4]); const answerIndex = (it.answer - rot + 4) % 4;
        const id = `nafs_seed_${it.key}`;
        const checks = checkItem({ stem: it.stem, options, answerIndex }, 9);
        const at = findOutcome(it.outcome)!;
        add('SaNafsItem', id, { id, institutionId: school, grade: 9, subject: 'math', domain: at.branch.code, subdomain: at.subBranch.code, outcome: it.outcome, bloom: it.bloom, stem: it.stem, options, answerIndex, status: 'approved', checks, draftedBy: 'seed', createdBy: teacher, approvedBy: teacher, approvedAt: ago(10), createdAt: ago(11), updatedAt: ago(10) });
        return { id, it, options, answerIndex };
      });
      for (const it of SA_NAFS_EXTRA) {
        const id = `nafs_seed_${it.key}`; const at = findOutcome(it.outcome)!; const by = uid(it.subject === 'science' ? 'sa.science' : 'sa.arabic');
        add('SaNafsItem', id, { id, institutionId: school, grade: 9, subject: it.subject, domain: at.branch.code, subdomain: at.subBranch.code, outcome: it.outcome, bloom: it.bloom, stem: it.stem, ...(it.passage ? { passage: it.passage } : {}), options: it.options, answerIndex: it.answer,
          status: 'approved', checks: checkItem({ stem: it.stem, passage: it.passage, options: it.options, answerIndex: it.answer }, 9), draftedBy: 'seed', createdBy: by, approvedBy: by, approvedAt: ago(10), createdAt: ago(11), updatedAt: ago(10) });
      }
      const title = `${NAFS_DISCLAIMER}: الرياضيات (${items.length} سؤالاً)`;
      const questions = items.map(({ id, it, options, answerIndex }) => ({ id, type: 'multiple-choice', text: it.stem, options, correctAnswer: options[answerIndex], explanation: '', points: 1, source: 'manual', topic: it.outcome, objectiveIds: [], cognitiveLevel: it.bloom, difficulty: 2 }));
      add('Assessment', asId, { id: asId, title, subject: 'الرياضيات', description: `${NAFS_DISCLAIMER}. أسئلة من تأليف المدرسة على نمط الاختبارات الوطنية، اعتمدها المعلم.`, institutionId: school, curriculumId: curId('MATH'), duration: 20, status: 'completed', difficulty: 'Medium', assessmentKind: 'practice', lifecycle: 'published', publishedVersion: 1,
        hasUnpublishedChanges: false, maxAttempts: 1, answerReveal: 'after-close', questions, createdBy: teacher, language: 'ar', origin: 'live', createdAt: ago(10), updatedAt: ago(10) });
      add('AssessmentVersion', asId, { assessmentId: asId, institutionId: school, version: 1, title, subject: 'الرياضيات', duration: 20, questions, totalPoints: questions.length, publishedBy: teacher, publishedAt: ago(10) });
      add('Assignment', asg, { id: asg, institutionId: school, assessmentId: asId, assessmentVersion: 1, title, classId: cid, state: 'closed', opensAt: opens, dueAt: due, timeZone: 'Asia/Riyadh', latePolicy: 'not_accepted', maxAttempts: 1,
        releasePolicy: 'manual', answerReveal: 'after-close', tutorPolicy: 'hints_only', assessmentKind: 'practice', format: 'written', extensions: [], createdBy: teacher,
        history: [{ at: ago(10), by: teacher, action: 'published' }, { at: due, by: 'system', action: 'closed' }], origin: 'live', createdAt: ago(10), updatedAt: due });
      for (const m of members) {
        const answers = items.map(({ id, it, options, answerIndex }) => {
          const right = RN() < Math.min(0.97, Math.max(0.05, m.ability - (it.bloom - 2) * 0.08));
          return { questionId: id, questionText: it.stem, topic: it.outcome, studentAnswer: right ? options[answerIndex] : options[(answerIndex + 1) % 4], correctAnswer: options[answerIndex], isCorrect: right, explanation: '', points: right ? 1 : 0, maxPoints: 1, method: 'rule' };
        });
        const pts = answers.reduce((x, a) => x + a.points, 0); const score = Math.round((pts / answers.length) * 100);
        const sub0 = new Date(opens.getTime() + DAY + Math.floor(RN() * 6) * 3_600_000); const attId = `ATT-${cid}-NAFS-1-${m.id}`;
        add('AssessmentAttempt', attId, { id: attId, assessmentId: asId, assessmentTitle: title, subject: 'الرياضيات', studentId: m.id, institutionId: school, status: 'submitted', answers, score, startedAt: new Date(sub0.getTime() - 20 * 60_000), submittedAt: sub0,
          timeSpentSec: 900 + Math.floor(RN() * 600), assignmentId: asg, assessmentVersion: 1, gradingStatus: 'released', totalPoints: pts, maxPoints: answers.length, finalizedAt: sub0, releasedAt: rel,
          history: [{ at: sub0, by: uid(m.key), action: 'submitted' }], origin: 'live', createdAt: sub0, updatedAt: rel });
        add('GradeLedgerEntry', `${attId}:submitted`, { id: `gl-${saOid(`gl:${attId}:s`)}`, institutionId: school, assignmentId: asg, attemptId: attId, attemptNumber: 1, studentId: m.id, reason: 'submitted', actor: 'student', from: null, to: { points: pts, maxPoints: answers.length, percent: score, status: 'submitted' }, at: sub0, createdAt: sub0 });
        add('GradeLedgerEntry', `${attId}:released`, { id: `gl-${saOid(`gl:${attId}:r`)}`, institutionId: school, assignmentId: asg, attemptId: attId, attemptNumber: 1, studentId: m.id, reason: 'released', actor: teacher, from: { points: pts, maxPoints: answers.length, percent: score, status: 'finalized' }, to: { points: pts, maxPoints: answers.length, percent: score, status: 'released' }, at: rel, createdAt: rel });
      }
    }
  }

  // v11: parents (owner, 6 Dec 2026). About one parent per two or three learners; parent01..13@. A father and a mother for student01
  // and his grade 2 brother student25 (two children in two grades, two guardians), a father for student13 and student26, and one
  // parent for each of ten more learners; one link still waiting for the school. Consent given (as the full seed records it). Each
  // signs in with the server's SEED_USER_PASSWORD (like every seed account). Parents have no school on their account (as the
  // full seed). Weekly summaries go out on Thursday afternoon, Riyadh time, keyed on the Riyadh day (#246).
  {
    const RP = rng(20261206); // own stream: the data of earlier batches stays the same
    const pickP = <T>(xs: readonly T[]) => xs[Math.floor(RP() * xs.length)];
    const learner = (k: number) => roster.find((r) => r.n === k)!;
    const fatherOf = (r: { name: string }) => r.name.split(' ').slice(1).join(' '); // the father's own three-part name
    const familyOf = (r: { name: string }) => r.name.split(' ').slice(-1)[0];
    const plans: { kids: number[]; who: 'father' | 'mother'; pending?: number }[] = [
      { kids: [1, 25], who: 'father' }, { kids: [1, 25], who: 'mother' }, { kids: [13, 26], who: 'father' },
      { kids: [2], who: 'father' }, { kids: [3], who: 'mother' }, { kids: [4], who: 'father' }, { kids: [5], who: 'mother' }, { kids: [14], who: 'father' },
      { kids: [15], who: 'mother' }, { kids: [16], who: 'father' }, { kids: [27], who: 'mother' }, { kids: [28], who: 'father' }, { kids: [29], who: 'father', pending: 29 },
    ];
    plans.forEach((pl, i) => {
      const num = String(i + 1).padStart(2, '0'); const key = `sa.parent${num}`; const email = `parent${num}@${SAUDI_EMAIL_DOMAIN}`;
      const first = learner(pl.kids[0]);
      const name = pl.who === 'father' ? fatherOf(first) : `${pickP(FEMALE)} ${pickP(MALE)} ${pickP(FAMILY)}`;
      const linkedAt = ago(30 - i, 18);
      const second = i === 1; // the mother of student01 and student25: the second guardian
      add('User', key, { email, role: 'parent', name, status: 'active', origin: 'live', tokenVersion: 0, createdAt: linkedAt, updatedAt: linkedAt });
      add('ParentProfile', key, { userId: uid(key), language: 'ar', alertChannels: ['email'], failedRedeems: 0, signIn: 'password', emailVerifiedAt: linkedAt, emailPrefs: { weeklySummary: true, newResults: true }, createdAt: linkedAt, updatedAt: linkedAt });
      const states: string[] = [];
      for (const [ci, k] of pl.kids.entries()) {
        const s = learner(k); const pending = pl.pending === k;
        add('ParentLearnerLink', `${key}:${s.id}`, { id: `pl-sa-parent${num}-${s.id.toLowerCase()}`, parentUserId: uid(key), studentId: s.id, institutionId: school, role: second ? 'full' : 'owner', status: pending ? 'pending' : 'active',
          consent: pending ? 'pending' : 'captured', learnerNotifiedAt: linkedAt, createdAt: new Date(linkedAt.getTime() + ci * 60_000), updatedAt: linkedAt });
        states.push(`${s.name.split(' ')[0]} (${s.at}${pending ? '، بانتظار موافقة المدرسة' : '، الموافقة مسجلة'})`);
      }
      users.push({ key, role: 'parent', name, email, schoolId: school, school: SAUDI_SCHOOL_NAME, state: `${pl.who === 'father' ? 'الأب' : 'الأم'}${second ? ' (ولي الأمر الثاني)' : ''}: ${states.join('؛ ')}`, userId: uid(key) });
      // Weekly summaries: Thursday 16:00 Riyadh (13:00 UTC) for the last six weeks after the link, keyed on the Riyadh day.
      const kid = learner(pl.kids.find((k) => k !== pl.pending) ?? pl.kids[0]);
      if (pl.kids.every((k) => k === pl.pending)) return;
      for (let w = 0; w < 6; w++) {
        const at = new Date(now.getTime() - w * 7 * DAY); at.setUTCDate(at.getUTCDate() - ((at.getUTCDay() - 4 + 7) % 7)); at.setUTCHours(13, 0, 0, 0);
        if (at.getTime() > now.getTime() - 20 * 60_000) at.setUTCDate(at.getUTCDate() - 7);
        if (at < linkedAt) continue;
        const day = riyadhDay(at);
        add('ParentEmailSend', `${key}:w:${day}`, { key: `weekly:${uid(key)}:${day}`, template: 'enara-weekly-progress', parentUserId: uid(key), studentId: kid.id, institutionId: school, status: 'sent', attempts: 1, at });
        add('ReminderLog', `${key}:w:${day}`, { kind: 'weekly_summary', recipientKey: uid(key), to: email, subject: `ملخص الأسبوع: ${kid.name.split(' ')[0]}`, sent: true, createdAt: at, updatedAt: at });
      }
    });

    // v12: fees (coordinator, 6 Dec 2026), display only: ENARA takes no payments. Tuition for the year in 3 instalments, in the school's
    // currency (SAR, from the school's country; the amounts are typical for a Riyadh private school: 24,000 SAR a year in the
    // intermediate grades, 18,000 SAR in the primary grades). Instalment 1 paid by everyone; instalment 2 paid by most, overdue for
    // the rest; instalment 3 due within a week for about a quarter (the 7-day reminder already in the parents' notifications; the
    // daily job sends the 1-day one), later for the others. student01 (parent01's and parent02's teen) has one overdue and one due
    // within a week; his brother student25 one due within a week. Own random stream: the data of earlier batches stays the same.
    const RF = rng(20261207);
    const riyadhAt = (days: number) => riyadhDay(new Date(now.getTime() + days * DAY));
    const tuition = 'الرسوم الدراسية 1448هـ';
    const feeCurrency = currencyOfCountry(SAUDI_COUNTRY); // SAR
    const feeImport = 'simp_sa_fees_1448';
    const importAt = ago(20, 7);
    add('SchoolImport', 'fees', { id: feeImport, institutionId: school, section: 'fees', fileName: 'الرسوم-الدراسية-1448.xlsx', status: 'confirmed', rows: [], counts: { new: roster.length * 3, changed: 0, unchanged: 0, removed: 0, rejected: 0, total: roster.length * 3 }, problems: [],
      createdBy: admin, confirmedBy: admin, confirmedAt: importAt, createdAt: importAt, updatedAt: importAt });
    const source = { kind: 'import', ref: feeImport, at: importAt };
    const linksOf = (n: number) => plans.flatMap((pl, i) => (pl.kids.includes(n) && pl.pending !== n ? [uid(`sa.parent${String(i + 1).padStart(2, '0')}`)] : []));
    for (const r of roster) {
      const amount = r.grade >= 7 ? 8_000 : 6_000;
      const overdue = r.n === 1 || (r.n !== 25 && RF() < 0.35);
      const soon = r.n === 1 || r.n === 25 || RF() < 0.25;
      const rows = [
        { n: 1, due: riyadhAt(-95), status: 'paid', paid: riyadhAt(-97 + Math.floor(RF() * 4)), reminders: ['d7', 'd1'] },
        { n: 2, due: riyadhAt(-12), status: overdue ? 'due' : 'paid', paid: overdue ? undefined : riyadhAt(-14 + Math.floor(RF() * 3)), reminders: ['d7', 'd1'] },
        { n: 3, due: soon ? riyadhAt(6) : riyadhAt(70), status: 'due', paid: undefined as string | undefined, reminders: soon ? ['d7'] : undefined },
      ];
      for (const row of rows) {
        const key = `${r.id}:tuition:${row.n}`;
        const id = `sin_sa_${saOid(key).slice(0, 20)}`;
        add('SchoolInstalment', key, { id, institutionId: school, studentId: r.id, planName: tuition, planKey: norm(tuition), academicYear: YEAR, number: row.n, amount, currency: feeCurrency, dueDate: row.due, status: row.status,
          ...(row.status === 'paid' ? { paidDate: row.paid, receiptRef: `RYD-${YEAR}-${String(1000 + Math.floor(RF() * 9000))}` } : {}), ...(row.reminders ? { reminders: row.reminders } : {}), source, createdAt: importAt, updatedAt: importAt });
        // The 7-day reminder of an instalment due within a week, as the daily job writes it (runFeeReminders).
        if (row.n === 3 && soon) for (const parentUserId of linksOf(r.n)) {
          add('ParentNotification', `${parentUserId}:${id}:d7`, { id: `pn_sa_${saOid(`${parentUserId}:${id}:d7`).slice(0, 20)}`, parentUserId, studentId: r.id, institutionId: school, kind: 'fee_due', refId: `${id}:d7`, date: row.due,
            title: `Fee instalment 3 (${tuition}): ${amount} ${feeCurrency} due on ${row.due}`, body: 'Payment is made at the school. ENARA only shows the school fee record.', createdAt: ago(1, 6) });
        }
      }
    }
  }
  // v13: the trial class 7T, its test learner and the English course (see SA_ENGLISH_BOOK). Its own block at the end, so the random
  // streams and every earlier document stay the same.
  {
    const teacher = uid('sa.english'); const at = ago(2, 8);
    const curriculum = SA_ENGLISH_CURRICULUM; const cid = 'CLS-SA-7T-ENG';
    add('Curriculum', curriculum, {
      id: curriculum, name: 'English: SuperGoal 1 (Semester 2)', institutionId: school, courseName: 'English', type: 'National', level: 'الصف الأول المتوسط', languages: ['English'],
      summary: "English for grade 7 (first intermediate), semester 2: the Ministry of Education's SuperGoal 1 Student Book, units 9-16, with their Workbook pages.",
      description: 'SuperGoal 1, semester 2 (1447)', lastUpdated: at.toISOString().slice(0, 10), subjectsCount: SA_ENGLISH_BOOK.length, status: 'deployed', origin: 'live', createdBy: teacher,
      chapters: SA_ENGLISH_BOOK.map((l) => ({ id: `${curriculum}-${l.id}`, title: l.title, description: `Student Book pages ${l.studentBook[0]}-${l.studentBook[1]}; Workbook pages ${l.workbook[0]}-${l.workbook[1]}.`, uploads: [] })),
      createdAt: at, updatedAt: at,
    });
    add('Batch', SA_TRIAL_GROUP, { id: SA_TRIAL_GROUP, name: 'الأول المتوسط (تجريبي)', institutionId: school, academicYear: YEAR, studentCount: 1, origin: 'live', learnerAgeBand: 'teen', createdAt: at, updatedAt: at });
    add('CourseInstance', cid, { id: cid, courseId: 'ENG', courseName: 'English – الأول المتوسط (تجريبي)', institutionId: school, visibility: 'student', isDemo: false, academicYear: YEAR, batchId: SA_TRIAL_GROUP,
      curriculumId: curriculum, studentIds: [], instructorIds: [teacher], origin: 'live', createdAt: at, updatedAt: at });
    const id = 'STU-SA-T01'; const name = 'طالب تجريبي';
    add('Student', id, { id, name, email: SA_TESTER_EMAIL, grade: 'الصف الأول المتوسط', avatar: 'طت', institutionId: school, batchId: SA_TRIAL_GROUP, academicYear: YEAR, learnerAgeBand: 'teen',
      schoolStudentNumber: '4479001', uiMode: 'standard', uiLanguage: 'en', learningGoal: 'school', status: 'on track', progress: 0, avgScore: 0, origin: 'live', createdAt: at, updatedAt: at });
    user('sa.tester01', name, SA_TESTER_EMAIL, 'student', 'الأول المتوسط (تجريبي): حساب تجريبي للمدرّس الحي، مادة English', { studentId: id }, at);
    add('ClassEnrollment', `${id}:${SA_TRIAL_GROUP}`, { id: `enr-${id.toLowerCase()}-${SA_TRIAL_GROUP.toLowerCase()}`, institutionId: school, studentId: id, scope: 'group', targetId: SA_TRIAL_GROUP, role: 'learner', status: 'active', source: 'manual', startedAt: at, createdBy: admin, createdAt: at, updatedAt: at });
    // PR 11: the book's structure (titles and printed pages), confirmed and linked, so the tutor cites the unit and pages.
    const code = subjectCode('اللغة الإنجليزية');
    add('SaBook', 'ENG-G7-S2', { id: 'sabk_seed_eng_g7s2', institutionId: school, grade: 7, semester: 2, subject: code, subjectName: 'اللغة الإنجليزية', edition: 'SuperGoal 1، كتاب الطالب وكتاب النشاط، 1447',
      curriculumId: curriculum, status: 'confirmed', source: 'seed', createdBy: teacher, confirmedBy: teacher, confirmedAt: at, createdAt: at, updatedAt: at,
      units: SA_ENGLISH_BOOK.map((l, i) => ({ n: i + 1, title: l.title, code: lessonCode(code, 7, 2, i + 1), lessons: [{ n: 1, title: l.title, code: lessonCode(code, 7, 2, i + 1, 1), pageFrom: l.studentBook[0], pageTo: l.studentBook[1], lessonIds: [`${curriculum}-${l.id}`] }] })) });
  }
  return { docs, users, codes: [] };
}
