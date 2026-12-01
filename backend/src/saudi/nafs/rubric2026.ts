// The writing rubric for NAFS-style practice items (Saudi pack PR 15), per subject and grade band, DERIVED from ETEC's 12 official
// practice forms (نماذج تهيئة 2026; the Arabic forms; lengths from their text items): «مستنتج من نماذج التهيئة — ليس معياراً رسمياً».
// Measured by the extraction scripts (scratchpad forms_scripts/rubric.py) on 1 Dec 2026; the qualitative lines were read from the forms.
// Used to brief the generator and by the judge; never shown as an official standard.
export const RUBRIC_LABEL = 'مستنتج من نماذج التهيئة — ليس معياراً رسمياً';
export const RUBRIC_SOURCE = { title: 'نماذج التهيئة الرسمية لاختبارات نافس (12 نموذجاً، العربية)', issuer: 'هيئة تقويم التعليم والتدريب', year: 2026, page: 'https://etec.gov.sa/ar/programs/nafs' };

export interface Rubric {
  subject: 'reading' | 'math' | 'science'; grade: 3 | 6 | 9;
  basis: { items: number; textItems: number; figureItems: number };
  format: string;
  stemWords: [number, number]; optionWordsMax: number; optionLengthRatioMax: number; sentenceWordsMax: number; passageWords: [number, number] | null;
  distractors: string[]; language: string[]; asks: string[];
}

const FORMAT = 'اختيار من متعدد فقط: جذع سؤال واحد، وأربعة بدائل مرقّمة (أ، ب، ج، د)، وإجابة صحيحة واحدة.';
const MATH_DISTRACTORS = [
  'البدائل أعداد أو عبارات قصيرة من النوع نفسه ووحدة القياس نفسها، مرتبة ترتيباً متسقاً.',
  'كل مشتت ناتج عن خطأ شائع محدد: عملية خاطئة، أو خطوة ناقصة، أو قراءة خاطئة للمعطيات، أو خطأ في الوحدة.',
  'لا يكون المشتت بعيداً عن المعقول، ولا تدل صيغة البدائل على الإجابة.',
];
const SCIENCE_DISTRACTORS = [
  'البدائل مصطلحات أو عبارات علمية متوازية في الصياغة والطول.',
  'المشتتات مفاهيم قريبة أو تصورات بديلة شائعة لدى الطلاب، وليست خاطئة خطأً ظاهراً.',
];
const READING_DISTRACTORS = [
  'البدائل متوازية في التركيب والطول (كلمة مقابل كلمة، أو جملة مقابل جملة).',
  'المشتتات من ألفاظ النص أو قريبة من معناه، لكنها لا تطابق المطلوب؛ ولا يُستعمل «كل ما سبق».',
];

export const NAFS_RUBRICS: Rubric[] = [
  { subject: 'math', grade: 3, basis: { items: 16, textItems: 3, figureItems: 13 }, format: FORMAT, stemWords: [8, 30], optionWordsMax: 3, optionLengthRatioMax: 2, sentenceWordsMax: 17, passageWords: null,
    distractors: MATH_DISTRACTORS, language: ['فصحى بسيطة بجمل قصيرة، وأعداد صغيرة مناسبة للصف الثالث.', 'كثير من أسئلة النماذج تعتمد على شكل أو صورة (13 من 16).'],
    asks: ['مسألة حياتية قصيرة باسم شخص وموقف مألوف (مثل: «رسم خالد…»، «التقط بدر…»)، ثم سؤال واحد مباشر.', 'التعرف على شكل أو نمط أو كسر من تمثيل.', 'إجراء عملية حسابية واحدة أو اثنتين.'] },
  { subject: 'math', grade: 6, basis: { items: 20, textItems: 9, figureItems: 11 }, format: FORMAT, stemWords: [10, 43], optionWordsMax: 6, optionLengthRatioMax: 2, sentenceWordsMax: 13, passageWords: null,
    distractors: MATH_DISTRACTORS, language: ['فصحى واضحة، جمل لا تتجاوز نحو 13 كلمة، وسياقات سعودية مألوفة (الريال، المزرعة، المكتبة).'],
    asks: ['مسألة حياتية متعددة الخطوات تبدأ بشخص وموقف (مثل: «يسدد هشام…»، «قسمت أمل…»).', 'نسب مئوية، وكسور عشرية، وتقريب، واحتمال بسيط، وأنماط.', 'قراءة تمثيل بياني أو جدول (في أسئلة الأشكال).'] },
  { subject: 'math', grade: 9, basis: { items: 20, textItems: 4, figureItems: 16 }, format: FORMAT, stemWords: [13, 30], optionWordsMax: 8, optionLengthRatioMax: 1.6, sentenceWordsMax: 11, passageWords: null,
    distractors: MATH_DISTRACTORS, language: ['فصحى دقيقة برموز جبرية عربية (س، ص)، وجمل قصيرة.', 'أغلب أسئلة النماذج تعتمد على شكل أو جدول أو رموز (16 من 20).'],
    asks: ['مسألة سياقية (مركز طبي، جدول بيانات، مسافة) تتطلب نسبة أو معادلة أو نظرية فيثاغورس.', 'تبسيط عبارة جبرية، أو معادلة مستقيم، أو حد في متتابعة.', 'احتمال من بيانات معطاة.'] },
  { subject: 'science', grade: 6, basis: { items: 20, textItems: 8, figureItems: 12 }, format: FORMAT, stemWords: [6, 24], optionWordsMax: 10, optionLengthRatioMax: 2, sentenceWordsMax: 14, passageWords: null,
    distractors: SCIENCE_DISTRACTORS, language: ['فصحى علمية بسيطة بمصطلحات المنهج.', 'أكثر من نصف أسئلة النماذج تعتمد على صورة أو شكل (12 من 20).'],
    asks: ['موقف مشاهد (مثل: «تلقى أحمد…»، «يستخدم المزارع…») ثم سؤال عن التفسير أو التصنيف أو الطريقة الأنسب.', 'تحديد المثال الصحيح أو العبارة الصحيحة من بين عبارات.'] },
  { subject: 'science', grade: 9, basis: { items: 20, textItems: 8, figureItems: 12 }, format: FORMAT, stemWords: [12, 31], optionWordsMax: 17, optionLengthRatioMax: 1.8, sentenceWordsMax: 18, passageWords: null,
    distractors: SCIENCE_DISTRACTORS, language: ['فصحى علمية دقيقة بمصطلحات المرحلة المتوسطة.'],
    asks: ['موقف أو ملاحظة (مثل: «لاحظ محمد…»، «أثناء ممارسة الرياضة…») ثم تفسير علمي أو تحديد عضو أو مفهوم.', 'اختيار العبارة التي تصف ظاهرة أو تحولاً وصفاً صحيحاً.'] },
  { subject: 'reading', grade: 3, basis: { items: 10, textItems: 8, figureItems: 2 }, format: FORMAT, stemWords: [3, 12], optionWordsMax: 6, optionLengthRatioMax: 1.5, sentenceWordsMax: 11, passageWords: [116, 130],
    distractors: READING_DISTRACTORS, language: ['نص قصير مشكول جزئياً (نحو 120 كلمة) بجمل قصيرة ومفردات مألوفة.'],
    asks: ['«حسب النص، …» سؤال عن معلومة صريحة.', 'معنى كلمة أو مرادفها في سياقها.', 'العنوان المناسب للنص.'] },
  { subject: 'reading', grade: 6, basis: { items: 15, textItems: 15, figureItems: 0 }, format: FORMAT, stemWords: [2, 30], optionWordsMax: 12, optionLengthRatioMax: 2.3, sentenceWordsMax: 14, passageWords: [330, 376],
    distractors: READING_DISTRACTORS, language: ['نص معلوماتي أو أدبي (نحو 350 كلمة) بفصحى سليمة.'],
    asks: ['«حسب النص، …» فكرة أو معلومة أو سبب ونتيجة.', 'مرادف أو ضد أو معنى عبارة.', 'نوع النص، والعنوان المناسب، والجملة الأنسب.'] },
  { subject: 'reading', grade: 9, basis: { items: 13, textItems: 12, figureItems: 1 }, format: FORMAT, stemWords: [5, 15], optionWordsMax: 15, optionLengthRatioMax: 1.6, sentenceWordsMax: 15, passageWords: [372, 602],
    distractors: READING_DISTRACTORS, language: ['نص طويل (نحو 400 إلى 600 كلمة) بفصحى رفيعة وأساليب متنوعة.'],
    asks: ['«حسب النص، …» فكرة رئيسة أو ضمنية، أو معنى عبارة.', '«أي المضامين…»، «أي الآراء…»: تقويم النص ومضامينه.', 'مرادف أو ضد في السياق.'] },
];

export const rubricFor = (subject: string, grade: number) => NAFS_RUBRICS.find((r) => r.subject === subject && r.grade === grade) ?? null;

/** The rubric as a brief for the model (Arabic). */
export function rubricBrief(r: Rubric): string {
  return [
    `معايير الكتابة (${RUBRIC_LABEL}):`,
    `- الشكل: ${r.format}`,
    `- طول جذع السؤال: من ${r.stemWords[0]} إلى ${r.stemWords[1]} كلمة؛ لا تزيد الجملة على ${r.sentenceWordsMax} كلمة؛ البديل حتى ${r.optionWordsMax} كلمات، والبدائل متقاربة الطول.`,
    r.passageWords ? `- النص المقروء: من ${r.passageWords[0]} إلى ${r.passageWords[1]} كلمة، من تأليفك.` : '',
    `- المشتتات: ${r.distractors.join(' ')}`,
    `- اللغة: ${r.language.join(' ')}`,
    `- ما يطلبه السؤال عادةً: ${r.asks.join(' ')}`,
  ].filter(Boolean).join('\n');
}
