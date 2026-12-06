// The Waad Academy demo school on lms-test (owner "go", 6 Dec 2026): "مدارس أكاديمية وعد (تجريبية)", Jeddah, KG to grade 12 on two
// pathways (American with AP, British with Cambridge IGCSE), both with the Saudi national subjects. Its logo is in the school's
// settings (saPack.logoDataUrl), so every role sees it in the header. Pure, like saudiPlan.ts: fixed ids and a seeded random
// generator, so a re-run updates the same documents. run.ts writes them under their own batch (WAAD_BATCH) in the hidden
// seed_registry, so they are removed on their own. Users carry no password here (run.ts adds the bcrypt hash of SEED_USER_PASSWORD).
import { norm } from '../../schoolApp/importSpec';
import { createHash } from 'crypto';
import { defaultSaConfig } from '../../saudi/config';
import type { FullSeedPlan, ModelName, PlannedDoc, SeedUser } from './plan';
import { WAAD_LOGO_DATA_URL } from './waadLogo';

/** Bump when the plan changes: the deploy step re-runs the seed only for a batch it has not written yet. */
export const WAAD_BATCH = 'waad-v2'; // v2: this week's activity (lessons completed, tutor questions) relative to the run time; v1: the school
export const WAAD_SCHOOL_ID = 'SA-JEDDAH-WAAD';
export const WAAD_SCHOOL_NAME = 'مدارس أكاديمية وعد (تجريبية)';
export const WAAD_EMAIL_DOMAIN = 'waad.school.enara.app';
export const WAAD_ADMIN_EMAIL = `admin@${WAAD_EMAIL_DOMAIN}`;
const YEAR = '1448';

export const waOid = (key: string) => createHash('sha1').update(`enara-waad-v1:${key}`).digest('hex').slice(0, 24);

function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

type Q = { id: string; text: string; options: string[]; answer: string; objective: number; topic: string };
type SubKey = 'ENG' | 'MATH' | 'SCI' | 'ARB' | 'ISL' | 'SOC' | 'AP' | 'IGCSE' | 'ENGK' | 'MATHK' | 'ARBK' | 'ISLK' | 'ENGH' | 'MATHH' | 'ARBH' | 'ISLH' | 'CHEM';
interface SubjectDef { key: SubKey; name: string; lang: 'ar' | 'en'; teacher: string; lessons: string[]; objectives: string[]; test: { title: string; questions: Q[] } }

export const WAAD_SUBJECTS: SubjectDef[] = [
  { key: 'ENG', name: 'English Language Arts', lang: 'en', teacher: 'english',
    lessons: ['Reading for the main idea', 'Narrative writing', 'Parts of speech', 'Persuasive paragraphs'],
    objectives: ['Identify the main idea and supporting details', 'Use nouns, verbs and adjectives correctly', 'Write a clear persuasive paragraph'],
    test: { title: 'Unit test: reading and grammar', questions: [
      { id: 'q1', text: 'The main idea of a paragraph is…', options: ['what the paragraph is mostly about', 'the first word', 'the longest sentence', 'the title of the book'], answer: 'what the paragraph is mostly about', objective: 0, topic: 'Main idea' },
      { id: 'q2', text: 'Which word is a verb? "The children ran to the park."', options: ['ran', 'children', 'park', 'the'], answer: 'ran', objective: 1, topic: 'Parts of speech' },
      { id: 'q3', text: 'Which word is an adjective? "She wore a bright red scarf."', options: ['bright', 'wore', 'scarf', 'she'], answer: 'bright', objective: 1, topic: 'Parts of speech' },
      { id: 'q4', text: 'A persuasive paragraph should begin with…', options: ['a clear opinion', 'a list of facts only', 'a question about the weather', 'the conclusion'], answer: 'a clear opinion', objective: 2, topic: 'Persuasive writing' },
      { id: 'q5', text: 'Which sentence best supports "Reading every day helps students"?', options: ['Daily readers learn more new words.', 'Books have covers.', 'Libraries close at 5 pm.', 'Some books are long.'], answer: 'Daily readers learn more new words.', objective: 0, topic: 'Supporting details' },
    ] } },
  { key: 'MATH', name: 'Mathematics', lang: 'en', teacher: 'math',
    lessons: ['Integers', 'Fractions and decimals', 'Ratios and proportions', 'One-step equations'],
    objectives: ['Compare and order integers', 'Operate with fractions and decimals', 'Solve one-step equations'],
    test: { title: 'Unit test: numbers and equations', questions: [
      { id: 'q1', text: 'Which number is the smallest?', options: ['-7', '-2', '0', '3'], answer: '-7', objective: 0, topic: 'Integers' },
      { id: 'q2', text: '3/4 written as a decimal is…', options: ['0.75', '0.34', '0.43', '7.5'], answer: '0.75', objective: 1, topic: 'Fractions and decimals' },
      { id: 'q3', text: '(-8) + 5 =', options: ['-3', '3', '-13', '13'], answer: '-3', objective: 0, topic: 'Adding integers' },
      { id: 'q4', text: 'Solve: x + 9 = 4', options: ['-5', '5', '13', '-13'], answer: '-5', objective: 2, topic: 'Equations' },
      { id: 'q5', text: 'Solve: 3x = -15', options: ['-5', '5', '-45', '45'], answer: '-5', objective: 2, topic: 'Equations' },
    ] } },
  { key: 'SCI', name: 'Science', lang: 'en', teacher: 'science',
    lessons: ['Matter and its properties', 'States of matter', 'Physical and chemical changes', 'The cell'],
    objectives: ['Describe the properties of matter', 'Tell physical from chemical changes', 'Name the parts of a cell and their jobs'],
    test: { title: 'Unit test: matter and the cell', questions: [
      { id: 'q1', text: 'Which state of matter has a fixed shape and a fixed volume?', options: ['Solid', 'Liquid', 'Gas', 'Plasma'], answer: 'Solid', objective: 0, topic: 'States of matter' },
      { id: 'q2', text: 'Which is a chemical change?', options: ['Burning paper', 'Melting ice', 'Cutting wood', 'Dissolving sugar'], answer: 'Burning paper', objective: 1, topic: 'Chemical change' },
      { id: 'q3', text: 'Water freezing in a freezer is a…', options: ['physical change', 'chemical change', 'nuclear change', 'no change'], answer: 'physical change', objective: 1, topic: 'Physical change' },
      { id: 'q4', text: 'Which part controls the activities of the cell?', options: ['Nucleus', 'Cell membrane', 'Cytoplasm', 'Vacuole'], answer: 'Nucleus', objective: 2, topic: 'Parts of the cell' },
      { id: 'q5', text: 'What do plant cells have that animal cells do not?', options: ['A cell wall and chloroplasts', 'A nucleus', 'A membrane', 'Cytoplasm'], answer: 'A cell wall and chloroplasts', objective: 2, topic: 'Plant and animal cells' },
    ] } },
  { key: 'ARB', name: 'لغتي', lang: 'ar', teacher: 'arabic',
    lessons: ['الفهم القرائي', 'الهمزة المتوسطة', 'الجملة الاسمية', 'التعبير الكتابي'],
    objectives: ['استنتاج الفكرة الرئيسة من النص', 'كتابة الهمزة المتوسطة كتابة صحيحة', 'تمييز ركني الجملة الاسمية'],
    test: { title: 'اختبار الوحدة: الفهم القرائي والرسم الإملائي', questions: [
      { id: 'q1', text: 'الفكرة الرئيسة للنص هي:', options: ['المعنى العام الذي يدور حوله النص', 'أول جملة في النص', 'عنوان الدرس', 'آخر كلمة في النص'], answer: 'المعنى العام الذي يدور حوله النص', objective: 0, topic: 'الفكرة الرئيسة' },
      { id: 'q2', text: 'الكلمة المكتوبة كتابة صحيحة هي:', options: ['سُئِل', 'سُأل', 'سُءل', 'سؤِل'], answer: 'سُئِل', objective: 1, topic: 'الهمزة المتوسطة' },
      { id: 'q3', text: 'الكلمة المكتوبة كتابة صحيحة هي:', options: ['مسؤول', 'مسئول', 'مسأول', 'مسءول'], answer: 'مسؤول', objective: 1, topic: 'الهمزة المتوسطة' },
      { id: 'q4', text: 'المبتدأ في جملة (العلمُ نورٌ) هو:', options: ['العلم', 'نور', 'الجملة كلها', 'لا يوجد مبتدأ'], answer: 'العلم', objective: 2, topic: 'المبتدأ' },
      { id: 'q5', text: 'أي الجمل الآتية جملة اسمية؟', options: ['الطالبُ مجتهدٌ', 'نجح الطالب', 'يقرأ محمد الكتاب', 'اكتبْ درسك'], answer: 'الطالبُ مجتهدٌ', objective: 2, topic: 'الجملة الاسمية' },
    ] } },
  { key: 'ISL', name: 'الدراسات الإسلامية', lang: 'ar', teacher: 'islamic',
    lessons: ['أركان الإسلام', 'صلاة الجماعة', 'بر الوالدين', 'الصدق والأمانة'],
    objectives: ['بيان أركان الإسلام وشروطها', 'بيان أحكام صلاة الجماعة', 'بيان فضل بر الوالدين'],
    test: { title: 'اختبار الوحدة: العبادات والأخلاق', questions: [
      { id: 'q1', text: 'عدد أركان الإسلام:', options: ['خمسة', 'ستة', 'ثلاثة', 'أربعة'], answer: 'خمسة', objective: 0, topic: 'أركان الإسلام' },
      { id: 'q2', text: 'أول أركان الإسلام:', options: ['الشهادتان', 'الصلاة', 'الصوم', 'الحج'], answer: 'الشهادتان', objective: 0, topic: 'أركان الإسلام' },
      { id: 'q3', text: 'صلاة الجماعة تفضل صلاة الفرد بـ:', options: ['سبع وعشرين درجة', 'عشر درجات', 'درجتين', 'مئة درجة'], answer: 'سبع وعشرين درجة', objective: 1, topic: 'صلاة الجماعة' },
      { id: 'q4', text: 'أقل عدد تنعقد به صلاة الجماعة:', options: ['اثنان', 'خمسة', 'عشرة', 'أربعون'], answer: 'اثنان', objective: 1, topic: 'صلاة الجماعة' },
      { id: 'q5', text: 'من صور بر الوالدين:', options: ['طاعتهما في المعروف', 'رفع الصوت عليهما', 'تركهما وحدهما', 'إهمال نصيحتهما'], answer: 'طاعتهما في المعروف', objective: 2, topic: 'بر الوالدين' },
    ] } },
  { key: 'SOC', name: 'الدراسات الاجتماعية', lang: 'ar', teacher: 'islamic',
    lessons: ['موقع المملكة العربية السعودية', 'مناطق المملكة', 'رؤية المملكة 2030', 'الخرائط والاتجاهات'],
    objectives: ['تحديد موقع المملكة على الخريطة', 'تعداد مناطق المملكة الإدارية', 'بيان أهداف رؤية 2030'],
    test: { title: 'اختبار الوحدة: وطني المملكة العربية السعودية', questions: [
      { id: 'q1', text: 'عاصمة المملكة العربية السعودية:', options: ['الرياض', 'جدة', 'مكة المكرمة', 'الدمام'], answer: 'الرياض', objective: 0, topic: 'الموقع' },
      { id: 'q2', text: 'تطل جدة على:', options: ['البحر الأحمر', 'الخليج العربي', 'بحر العرب', 'البحر المتوسط'], answer: 'البحر الأحمر', objective: 0, topic: 'الموقع' },
      { id: 'q3', text: 'عدد المناطق الإدارية في المملكة:', options: ['ثلاث عشرة', 'عشر', 'خمس عشرة', 'ثماني'], answer: 'ثلاث عشرة', objective: 1, topic: 'المناطق' },
      { id: 'q4', text: 'من أهداف رؤية 2030:', options: ['تنويع مصادر الاقتصاد', 'إيقاف التعليم', 'تقليل السياحة', 'إغلاق المصانع'], answer: 'تنويع مصادر الاقتصاد', objective: 2, topic: 'رؤية 2030' },
      { id: 'q5', text: 'الاتجاه المقابل للشمال هو:', options: ['الجنوب', 'الشرق', 'الغرب', 'الشمال الشرقي'], answer: 'الجنوب', objective: 0, topic: 'الاتجاهات' },
    ] } },
  { key: 'AP', name: 'AP Biology', lang: 'en', teacher: 'science',
    lessons: ['Chemistry of life', 'Cell structure and function', 'Cellular energetics', 'Heredity'],
    objectives: ['Explain how water and macromolecules support life', 'Relate cell structures to their functions', 'Describe photosynthesis and respiration'],
    test: { title: 'AP practice: Units 1–3', questions: [
      { id: 'q1', text: 'Which property of water lets insects walk on its surface?', options: ['Surface tension (cohesion)', 'Low density of ice', 'High heat of vaporisation', 'Being nonpolar'], answer: 'Surface tension (cohesion)', objective: 0, topic: 'Water' },
      { id: 'q2', text: 'Enzymes are mostly made of…', options: ['proteins', 'lipids', 'carbohydrates', 'nucleic acids'], answer: 'proteins', objective: 0, topic: 'Macromolecules' },
      { id: 'q3', text: 'Where is most ATP made in a eukaryotic cell?', options: ['Mitochondria', 'Ribosomes', 'Golgi apparatus', 'Nucleus'], answer: 'Mitochondria', objective: 1, topic: 'Organelles' },
      { id: 'q4', text: 'The light reactions of photosynthesis take place in the…', options: ['thylakoid membranes', 'stroma', 'cytosol', 'mitochondrial matrix'], answer: 'thylakoid membranes', objective: 2, topic: 'Photosynthesis' },
      { id: 'q5', text: 'Which molecule is the final electron acceptor in aerobic respiration?', options: ['Oxygen', 'Glucose', 'NADH', 'Carbon dioxide'], answer: 'Oxygen', objective: 2, topic: 'Respiration' },
    ] } },
  { key: 'IGCSE', name: 'Cambridge IGCSE Physics', lang: 'en', teacher: 'physics',
    lessons: ['Motion', 'Forces', 'Energy, work and power', 'Thermal physics'],
    objectives: ['Calculate speed and acceleration', 'Apply F = ma', 'Use the conservation of energy'],
    test: { title: 'IGCSE practice: motion, forces and energy', questions: [
      { id: 'q1', text: 'A car travels 100 m in 20 s. Its average speed is…', options: ['5 m/s', '2000 m/s', '0.2 m/s', '120 m/s'], answer: '5 m/s', objective: 0, topic: 'Speed' },
      { id: 'q2', text: 'The unit of force is the…', options: ['newton', 'joule', 'watt', 'pascal'], answer: 'newton', objective: 1, topic: 'Forces' },
      { id: 'q3', text: 'A 2 kg mass accelerates at 3 m/s². The resultant force is…', options: ['6 N', '1.5 N', '5 N', '0.67 N'], answer: '6 N', objective: 1, topic: 'F = ma' },
      { id: 'q4', text: 'A falling ball loses gravitational potential energy and gains…', options: ['kinetic energy', 'chemical energy', 'nuclear energy', 'mass'], answer: 'kinetic energy', objective: 2, topic: 'Energy' },
      { id: 'q5', text: 'Power is…', options: ['work done per unit time', 'force times area', 'mass times velocity', 'energy times time'], answer: 'work done per unit time', objective: 2, topic: 'Power' },
    ] } },
  // waad-v2: courses of their own for the early years (KG2 and grade 2) and for the secondary grades (10 to 12), so no grade
  // sees another grade's lessons (v1 gave KG2 the grade-7 "Persuasive paragraphs").
  { key: 'ENGK', name: 'English', lang: 'en', teacher: 'english',
    lessons: ['Letters and sounds', 'Colours and shapes', 'My family and me', 'Reading short words'],
    objectives: ['Match letters to their sounds', 'Name colours and shapes', 'Read simple three-letter words'],
    test: { title: 'Check-in: letters and words', questions: [
      { id: 'q1', text: 'Which letter does "ball" start with?', options: ['b', 'd', 'p', 'a'], answer: 'b', objective: 0, topic: 'Letter sounds' },
      { id: 'q2', text: 'What colour is a banana?', options: ['yellow', 'blue', 'green', 'black'], answer: 'yellow', objective: 1, topic: 'Colours' },
      { id: 'q3', text: 'How many sides does a triangle have?', options: ['3', '4', '5', '2'], answer: '3', objective: 1, topic: 'Shapes' },
      { id: 'q4', text: 'Which word says "cat"?', options: ['cat', 'cut', 'cot', 'car'], answer: 'cat', objective: 2, topic: 'Reading words' },
      { id: 'q5', text: 'Which word rhymes with "hat"?', options: ['mat', 'hot', 'hit', 'ham'], answer: 'mat', objective: 0, topic: 'Rhyming' },
    ] } },
  { key: 'MATHK', name: 'Mathematics', lang: 'en', teacher: 'math',
    lessons: ['Counting to 10', 'Counting to 100', 'Adding within 20', 'Taking away within 20'],
    objectives: ['Count objects to 20', 'Add numbers within 20', 'Take away numbers within 20'],
    test: { title: 'Check-in: counting and adding', questions: [
      { id: 'q1', text: 'What number comes after 7?', options: ['8', '6', '9', '70'], answer: '8', objective: 0, topic: 'Counting' },
      { id: 'q2', text: '3 + 4 =', options: ['7', '6', '8', '34'], answer: '7', objective: 1, topic: 'Adding' },
      { id: 'q3', text: '10 − 2 =', options: ['8', '12', '7', '9'], answer: '8', objective: 2, topic: 'Taking away' },
      { id: 'q4', text: 'Which number is the biggest?', options: ['15', '12', '9', '5'], answer: '15', objective: 0, topic: 'Comparing numbers' },
      { id: 'q5', text: '9 + 6 =', options: ['15', '14', '16', '13'], answer: '15', objective: 1, topic: 'Adding' },
    ] } },
  { key: 'ARBK', name: 'لغتي', lang: 'ar', teacher: 'arabic',
    lessons: ['الحروف الهجائية', 'الحركات القصيرة', 'كلمات من ثلاثة حروف', 'جمل قصيرة'],
    objectives: ['تمييز الحروف الهجائية وأصواتها', 'قراءة الحرف بالحركات القصيرة', 'قراءة كلمات قصيرة قراءة صحيحة'],
    test: { title: 'تقويم: الحروف والكلمات', questions: [
      { id: 'q1', text: 'بأيّ حرفٍ تبدأ كلمة «بَاب»؟', options: ['ب', 'ت', 'ث', 'ن'], answer: 'ب', objective: 0, topic: 'الحروف' },
      { id: 'q2', text: 'أيُّ كلمةٍ تبدأ بحرف الشين؟', options: ['شَمْس', 'سَمَك', 'صَقْر', 'ثَوْب'], answer: 'شَمْس', objective: 0, topic: 'أصوات الحروف' },
      { id: 'q3', text: 'ما حركة الباء في «بُ»؟', options: ['الضمة', 'الفتحة', 'الكسرة', 'السكون'], answer: 'الضمة', objective: 1, topic: 'الحركات' },
      { id: 'q4', text: 'اقرأ: «قَلَم». كم حرفًا فيها؟', options: ['ثلاثة', 'اثنان', 'أربعة', 'خمسة'], answer: 'ثلاثة', objective: 2, topic: 'الكلمات' },
      { id: 'q5', text: 'أكمل: «ذَهَبَ الوَلَدُ إلى ...»', options: ['المَدْرَسَةِ', 'أَكَلَ', 'جَمِيلٌ', 'كَتَبَ'], answer: 'المَدْرَسَةِ', objective: 2, topic: 'الجمل القصيرة' },
    ] } },
  { key: 'ISLK', name: 'الدراسات الإسلامية', lang: 'ar', teacher: 'islamic',
    lessons: ['ربي الله', 'الوضوء', 'آداب الطعام', 'السلام والتحية'],
    objectives: ['معرفة أن الله هو الخالق', 'ذكر خطوات الوضوء بالترتيب', 'تطبيق آداب الطعام'],
    test: { title: 'تقويم: عبادتي وآدابي', questions: [
      { id: 'q1', text: 'ماذا نقول قبل الأكل؟', options: ['بسم الله', 'الحمد لله', 'السلام عليكم', 'صباح الخير'], answer: 'بسم الله', objective: 2, topic: 'آداب الطعام' },
      { id: 'q2', text: 'ماذا نقول بعد الأكل؟', options: ['الحمد لله', 'بسم الله', 'مع السلامة', 'شكرًا'], answer: 'الحمد لله', objective: 2, topic: 'آداب الطعام' },
      { id: 'q3', text: 'بأيّ يدٍ نأكل؟', options: ['اليمنى', 'اليسرى', 'باليدين معًا', 'لا فرق'], answer: 'اليمنى', objective: 2, topic: 'آداب الطعام' },
      { id: 'q4', text: 'مَن خلقنا؟', options: ['الله', 'الشمس', 'القمر', 'البحر'], answer: 'الله', objective: 0, topic: 'ربي الله' },
      { id: 'q5', text: 'بماذا نبدأ الوضوء؟', options: ['النية والتسمية', 'غسل الرجلين', 'مسح الرأس', 'غسل الوجه'], answer: 'النية والتسمية', objective: 1, topic: 'الوضوء' },
    ] } },
  { key: 'ENGH', name: 'English Language Arts', lang: 'en', teacher: 'english',
    lessons: ['Analysing argument and rhetoric', 'Literary analysis: theme and symbol', 'Research and citation', 'Writing the analytical essay'],
    objectives: ['Evaluate the claims and evidence in an argument', 'Analyse how an author develops a theme', 'Write a thesis-driven analytical essay'],
    test: { title: 'Unit test: argument and analysis', questions: [
      { id: 'q1', text: 'An appeal to the audience’s emotions is called…', options: ['pathos', 'logos', 'ethos', 'kairos'], answer: 'pathos', objective: 0, topic: 'Rhetoric' },
      { id: 'q2', text: 'Which is the strongest thesis statement?', options: ['Golding uses the conch to show how quickly order breaks down.', 'The novel is about some boys.', 'I enjoyed reading the novel.', 'Golding was born in 1911.'], answer: 'Golding uses the conch to show how quickly order breaks down.', objective: 2, topic: 'Thesis statements' },
      { id: 'q3', text: 'A symbol in a story is…', options: ['an object that stands for a larger idea', 'the main character', 'the setting', 'a rhyme'], answer: 'an object that stands for a larger idea', objective: 1, topic: 'Symbolism' },
      { id: 'q4', text: 'Which source is most reliable for a research essay?', options: ['A peer-reviewed journal article', 'An anonymous forum post', 'A social media comment', 'An advertisement'], answer: 'A peer-reviewed journal article', objective: 0, topic: 'Evaluating sources' },
      { id: 'q5', text: 'A counterargument in an essay…', options: ['states an opposing view and answers it', 'repeats the thesis', 'lists the sources', 'ends the essay'], answer: 'states an opposing view and answers it', objective: 2, topic: 'Counterarguments' },
    ] } },
  { key: 'MATHH', name: 'Mathematics', lang: 'en', teacher: 'math',
    lessons: ['Functions and their graphs', 'Quadratic equations', 'Exponential and logarithmic functions', 'Trigonometry'],
    objectives: ['Interpret functions and their graphs', 'Solve quadratic equations', 'Use exponents, logarithms and trigonometric ratios'],
    test: { title: 'Unit test: functions and equations', questions: [
      { id: 'q1', text: 'Solve: x² − 5x + 6 = 0', options: ['x = 2 or x = 3', 'x = −2 or x = −3', 'x = 1 or x = 6', 'x = 5'], answer: 'x = 2 or x = 3', objective: 1, topic: 'Quadratic equations' },
      { id: 'q2', text: 'If f(x) = 2x + 1, then f(3) =', options: ['7', '6', '5', '9'], answer: '7', objective: 0, topic: 'Functions' },
      { id: 'q3', text: 'log₁₀ 1000 =', options: ['3', '10', '100', '30'], answer: '3', objective: 2, topic: 'Logarithms' },
      { id: 'q4', text: 'sin 30° =', options: ['0.5', '1', '0', '√3/2'], answer: '0.5', objective: 2, topic: 'Trigonometry' },
      { id: 'q5', text: 'The vertex of y = (x − 2)² + 1 is…', options: ['(2, 1)', '(−2, 1)', '(1, 2)', '(2, −1)'], answer: '(2, 1)', objective: 0, topic: 'Graphs of functions' },
    ] } },
  { key: 'ARBH', name: 'اللغة العربية', lang: 'ar', teacher: 'arabic',
    lessons: ['البلاغة: التشبيه والاستعارة', 'النحو: أسلوب الشرط', 'الأدب: الشعر في العصر العباسي', 'كتابة المقال'],
    objectives: ['تمييز التشبيه من الاستعارة', 'إعراب أسلوب الشرط إعرابًا صحيحًا', 'كتابة مقال متماسك الفقرات'],
    test: { title: 'اختبار وحدة: البلاغة والنحو', questions: [
      { id: 'q1', text: 'في قولنا «العلمُ نورٌ» تشبيه، فما نوعه؟', options: ['تشبيه بليغ', 'تشبيه تمثيلي', 'استعارة مكنية', 'كناية'], answer: 'تشبيه بليغ', objective: 0, topic: 'التشبيه' },
      { id: 'q2', text: 'في «رأيتُ أسدًا يخطب» استعارة، فما نوعها؟', options: ['استعارة تصريحية', 'استعارة مكنية', 'تشبيه بليغ', 'مجاز مرسل'], answer: 'استعارة تصريحية', objective: 0, topic: 'الاستعارة' },
      { id: 'q3', text: 'ما حكم فعل الشرط في «إنْ تدرسْ تنجحْ»؟', options: ['مجزوم', 'مرفوع', 'منصوب', 'مبني على الفتح'], answer: 'مجزوم', objective: 1, topic: 'أسلوب الشرط' },
      { id: 'q4', text: 'أيّ الأدوات الآتية أداة شرط جازمة؟', options: ['مَنْ', 'إذا', 'لو', 'لولا'], answer: 'مَنْ', objective: 1, topic: 'أدوات الشرط' },
      { id: 'q5', text: 'يبدأ المقال الجيد بـ…', options: ['مقدمة تعرض الفكرة', 'الخاتمة', 'قائمة المراجع', 'عنوان فرعي فقط'], answer: 'مقدمة تعرض الفكرة', objective: 2, topic: 'كتابة المقال' },
    ] } },
  { key: 'ISLH', name: 'الدراسات الإسلامية', lang: 'ar', teacher: 'islamic',
    lessons: ['مقاصد الشريعة', 'فقه المعاملات: البيع', 'علوم القرآن', 'الأخلاق في الإسلام'],
    objectives: ['بيان الضروريات الخمس', 'معرفة شروط صحة البيع', 'تعريف علوم القرآن الأساسية'],
    test: { title: 'اختبار وحدة: المقاصد والمعاملات', questions: [
      { id: 'q1', text: 'ما الضروريات الخمس في مقاصد الشريعة؟', options: ['الدين والنفس والعقل والنسل والمال', 'الصلاة والزكاة والصوم والحج والجهاد', 'العلم والعمل والصبر والشكر والصدق', 'الأسرة والمجتمع والدولة والأمة والعالم'], answer: 'الدين والنفس والعقل والنسل والمال', objective: 0, topic: 'مقاصد الشريعة' },
      { id: 'q2', text: 'من شروط صحة البيع:', options: ['التراضي بين المتبايعين', 'أن يكون البيع ليلًا', 'أن يكون الثمن ذهبًا', 'حضور شاهدين دائمًا'], answer: 'التراضي بين المتبايعين', objective: 1, topic: 'شروط البيع' },
      { id: 'q3', text: 'ما أول ما نزل من القرآن الكريم؟', options: ['﴿اقْرَأْ بِاسْمِ رَبِّكَ الَّذِي خَلَقَ﴾', 'سورة الفاتحة', 'آية الكرسي', 'سورة البقرة'], answer: '﴿اقْرَأْ بِاسْمِ رَبِّكَ الَّذِي خَلَقَ﴾', objective: 2, topic: 'علوم القرآن' },
      { id: 'q4', text: 'من وسائل حفظ العقل في الشريعة:', options: ['تحريم المسكرات', 'إباحة البيع', 'فرض الزكاة', 'الأمر بصلة الرحم'], answer: 'تحريم المسكرات', objective: 0, topic: 'مقاصد الشريعة' },
      { id: 'q5', text: 'بيع الغرر هو بيع…', options: ['ما فيه جهالة وخطر', 'السلع الرخيصة', 'بالتقسيط', 'بين الأقارب'], answer: 'ما فيه جهالة وخطر', objective: 1, topic: 'البيوع المنهي عنها' },
    ] } },
  { key: 'CHEM', name: 'Chemistry', lang: 'en', teacher: 'science',
    lessons: ['Atomic structure', 'Chemical bonding', 'Stoichiometry', 'Acids and bases'],
    objectives: ['Describe the structure of the atom', 'Explain ionic and covalent bonding', 'Calculate amounts using the mole'],
    test: { title: 'Unit test: atoms, bonds and moles', questions: [
      { id: 'q1', text: 'The atomic number of an element is the number of…', options: ['protons', 'neutrons', 'electrons and neutrons', 'nucleons'], answer: 'protons', objective: 0, topic: 'Atomic structure' },
      { id: 'q2', text: 'Sodium chloride is held together by…', options: ['ionic bonds', 'covalent bonds', 'metallic bonds', 'hydrogen bonds'], answer: 'ionic bonds', objective: 1, topic: 'Ionic bonding' },
      { id: 'q3', text: 'How many moles are in 36 g of water (H₂O, 18 g/mol)?', options: ['2', '0.5', '18', '36'], answer: '2', objective: 2, topic: 'The mole' },
      { id: 'q4', text: 'A covalent bond forms when atoms…', options: ['share electrons', 'transfer electrons', 'share protons', 'lose neutrons'], answer: 'share electrons', objective: 1, topic: 'Covalent bonding' },
      { id: 'q5', text: 'Avogadro’s number is about…', options: ['6.02 × 10²³', '3.00 × 10⁸', '9.81', '1.60 × 10⁻¹⁹'], answer: '6.02 × 10²³', objective: 2, topic: 'The mole' },
    ] } },
];

/** Each course's curriculum level, shown on its curriculum. */
const LEVEL: Record<SubKey, string> = { ENG: 'Grade 7', MATH: 'Grade 7', SCI: 'Grade 7', ARB: 'Grade 7', ISL: 'Grade 7', SOC: 'Grade 7', AP: 'Grade 11', IGCSE: 'Year 11',
  ENGK: 'KG–Grade 2', MATHK: 'KG–Grade 2', ARBK: 'KG–Grade 2', ISLK: 'KG–Grade 2', ENGH: 'Grades 10–12', MATHH: 'Grades 10–12', ARBH: 'Grades 10–12', ISLH: 'Grades 10–12', CHEM: 'Grade 12' };

type Chat = { title: string; turns: [string, string][] };
/** Tutor chats per course (waad-v2), each on that course's own lessons and level. */
const CHATS: Record<SubKey, Chat[]> = {
  ENG: [
    { title: 'Help with the main idea', turns: [['How do I find the main idea of a paragraph?', 'Ask yourself: what is this paragraph mostly about? Read the first and last sentences again. What do you think?'], ['It is about why reading every day helps.', 'Exactly. Now find one sentence that supports that idea.']] },
    { title: 'Starting a persuasive paragraph', turns: [['How should I start my persuasive paragraph?', 'Begin with your opinion in one clear sentence. What do you want your reader to believe?'], ['School should start at 8:30 because students need more sleep.', 'Great topic sentence. Now add a fact that supports it.']] },
  ],
  MATH: [
    { title: 'Solving x + 9 = 4', turns: [['How do I solve x + 9 = 4?', 'What can you do to both sides to get x by itself?'], ['Subtract 9 from both sides, so x = -5.', 'Correct! Check it: -5 + 9 = 4.']] },
    { title: 'Adding integers', turns: [['What is -8 + 5?', 'Picture a number line: start at -8 and move 5 steps to the right. Where do you land?'], ['At -3.', 'Correct! -8 + 5 = -3.']] },
  ],
  SCI: [
    { title: 'Chemical or physical change?', turns: [['Is melting ice a chemical change?', 'Think about it: is a new substance made when ice melts?'], ['No, it is still water.', 'Right, so melting is a physical change.']] },
    { title: 'Parts of the cell', turns: [['What does the nucleus do?', 'Think of the cell as a school. Which part would be the head office?'], ['The nucleus, because it controls the cell.', 'Exactly. It holds the DNA and controls the cell’s activities.']] },
  ],
  ARB: [
    { title: 'الهمزة المتوسطة', turns: [['كيف أكتب الهمزة في كلمة سُئِل؟', 'انظر إلى حركة الهمزة وحركة ما قبلها، ثم اختر الأقوى. ما حركة الهمزة هنا؟'], ['الكسرة.', 'أحسنت، الكسرة أقوى الحركات، فتُكتب الهمزة على نبرة: سُئِل.']] },
    { title: 'الجملة الاسمية', turns: [['ما ركنا الجملة الاسمية؟', 'انظر إلى جملة «الجوُّ جميلٌ». بماذا بدأت؟ وماذا أخبرتنا عنه؟'], ['المبتدأ «الجوُّ» والخبر «جميلٌ».', 'أحسنت، هذان ركناها.']] },
  ],
  ISL: [
    { title: 'أركان الإسلام', turns: [['ما أركان الإسلام؟', 'كم ركنًا تتذكر؟ ابدأ بالأول.'], ['الشهادتان، ثم الصلاة، ثم الزكاة، ثم الصوم، ثم الحج.', 'إجابة صحيحة، أحسنت.']] },
    { title: 'بر الوالدين', turns: [['كيف أبرّ والديّ؟', 'فكّر في عمل تفعله اليوم يُسعد والدتك. ما هو؟'], ['أساعدها في ترتيب البيت وأطيعها.', 'أحسنت، هذا من البر، ومنه أيضًا الدعاء لهما.']] },
  ],
  SOC: [
    { title: 'رؤية المملكة 2030', turns: [['ما محاور رؤية المملكة 2030؟', 'للرؤية ثلاثة محاور. هل تتذكر أحدها؟'], ['مجتمع حيوي.', 'أحسنت، والمحوران الآخران: اقتصاد مزدهر ووطن طموح.']] },
  ],
  AP: [
    { title: 'Photosynthesis and respiration', turns: [['How is photosynthesis related to cellular respiration?', 'Compare the inputs and outputs of each. What does photosynthesis produce?'], ['Glucose and oxygen, which respiration uses to make ATP.', 'Exactly: the products of one are the reactants of the other.']] },
  ],
  IGCSE: [
    { title: 'Using F = ma', turns: [['A 2 kg mass accelerates at 3 m/s². What is the force?', 'Which equation links force, mass and acceleration?'], ['F = ma, so 2 × 3 = 6 N.', 'Correct: 6 newtons.']] },
  ],
  ENGK: [
    { title: 'Letter sounds', turns: [['What sound does the letter m make?', 'Close your lips and hum: mmm. Can you think of a word that starts with mmm?'], ['Moon!', 'Yes! Moon starts with m. Well done!']] },
    { title: 'Colours and shapes', turns: [['What shape is a door?', 'Let us count its sides together. How many sides does a door have?'], ['Four.', 'Great! Four sides, two long and two short: a rectangle.']] },
  ],
  MATHK: [
    { title: 'Counting to 10', turns: [['How many fingers do I have?', 'Let us count them together, one finger at a time. How many on one hand?'], ['Five, so ten on two hands.', 'Exactly! Five and five make ten.']] },
    { title: 'Adding within 20', turns: [['What is 8 + 5?', 'Start at 8 and count on five more. What do you get?'], ['9, 10, 11, 12, 13. It is 13!', 'Well done! 8 + 5 = 13.']] },
  ],
  ARBK: [
    { title: 'أصوات الحروف', turns: [['كيف أنطق حرف الضاد؟', 'ضع لسانك على أضراسك من جانبه، ثم قل: ضَ. جرّب!'], ['ضَ، ضُ، ضِ.', 'أحسنت! والآن قل كلمةً فيها ضاد.']] },
    { title: 'الحركات القصيرة', turns: [['ما الفرق بين «بَ» و«بِ»؟', 'في «بَ» نفتح الفم، وفي «بِ» نخفض الصوت إلى الأسفل. أيّهما في كلمة «بِنْت»؟'], ['«بِ» بالكسرة.', 'صحيح، أحسنت!']] },
  ],
  ISLK: [
    { title: 'خطوات الوضوء', turns: [['بماذا أبدأ الوضوء؟', 'نبدأ بالنية ونقول: بسم الله. ثم ماذا نغسل بعد ذلك؟'], ['نغسل الكفين ثلاث مرات.', 'أحسنت! ثم المضمضة والاستنشاق.']] },
    { title: 'آداب الطعام', turns: [['ماذا أقول قبل أن آكل؟', 'نقول كلمتين قبل الأكل. هل تعرفهما؟'], ['بسم الله.', 'أحسنت! ونأكل باليد اليمنى، ونقول بعد الأكل: الحمد لله.']] },
  ],
  ENGH: [
    { title: 'Writing a thesis statement', turns: [['Is "The novel is about power" a good thesis?', 'It names a topic. What does the author say about power, and how does the novel show it?'], ['The novel shows that power without rules makes people cruel, through the boys on the island.', 'Much stronger: it makes a claim you can prove with evidence.']] },
    { title: 'Ethos, pathos and logos', turns: [['How do I tell logos from pathos in a speech?', 'Look at what the speaker uses to persuade: facts and reasoning, or feelings? Pick one line and tell me.'], ['"Thousands of families will lose their homes" sounds like pathos.', 'Good: it moves the audience. A statistic with its source would be logos.']] },
  ],
  MATHH: [
    { title: 'Factorising a quadratic', turns: [['How do I solve x² − 5x + 6 = 0?', 'Look for two numbers that multiply to 6 and add to −5. Which pair works?'], ['−2 and −3, so (x − 2)(x − 3) = 0 and x = 2 or x = 3.', 'Correct! Substitute x = 2 to check it.']] },
    { title: 'What a logarithm means', turns: [['What does log₂ 8 mean?', 'It asks: 2 to what power gives 8? Try a few powers of 2.'], ['2³ = 8, so it is 3.', 'Exactly. A logarithm is an exponent.']] },
  ],
  ARBH: [
    { title: 'التشبيه والاستعارة', turns: [['ما الفرق بين التشبيه والاستعارة؟', 'التشبيه يُذكر فيه الطرفان، والاستعارة يُحذف فيها أحدهما. ما الطرف المحذوف في «رأيتُ أسدًا يخطب»؟'], ['حُذف المشبَّه، وهو الرجل الشجاع.', 'أحسنت، فهي استعارة تصريحية.']] },
    { title: 'إعراب أسلوب الشرط', turns: [['كيف أعرب «إنْ تجتهدْ تنجحْ»؟', 'ابدأ بالأداة: ما نوعها؟ ثم ما حكم الفعلين بعدها؟'], ['«إنْ» حرف شرط جازم، و«تجتهدْ» فعل الشرط مجزوم، و«تنجحْ» جواب الشرط مجزوم.', 'إجابة صحيحة، أحسنت.']] },
  ],
  ISLH: [
    { title: 'الضروريات الخمس', turns: [['ما المقصود بالضروريات الخمس؟', 'هي ما لا تستقيم الحياة إلا بحفظه. هل تستطيع أن تذكر اثنتين منها؟'], ['حفظ الدين وحفظ النفس.', 'أحسنت، والثلاث الباقية: العقل والنسل والمال.']] },
  ],
  CHEM: [
    { title: 'Moles of water', turns: [['How many moles are in 36 g of water?', 'Moles = mass ÷ molar mass. What is the molar mass of H₂O?'], ['2 + 16 = 18 g/mol, so 36 ÷ 18 = 2 moles.', 'Correct! Two moles of water.']] },
    { title: 'Ionic or covalent?', turns: [['Is CO₂ ionic or covalent?', 'Are carbon and oxygen metals or non-metals?'], ['Both are non-metals, so it is covalent.', 'Right: non-metals share electrons.']] },
  ],
};

const MALE = ['محمد', 'عبدالرحمن', 'فيصل', 'سلطان', 'تركي', 'خالد', 'ناصر', 'بندر', 'ريان', 'يزيد', 'عمر', 'سعود', 'مشعل', 'نواف', 'عبدالعزيز', 'ماجد', 'راكان', 'زياد', 'حمد', 'إبراهيم', 'يوسف', 'أنس', 'مازن', 'هشام', 'عبدالله', 'سامي', 'وليد', 'معاذ', 'طلال', 'فارس'];
const FEMALE = ['نورة', 'سارة', 'لمى', 'جود', 'ريم', 'لطيفة', 'العنود', 'الجوهرة', 'مها', 'هند', 'دانة', 'رغد', 'فاطمة', 'حصة', 'ليان', 'تالا'];
const FAMILY = ['الغامدي', 'الزهراني', 'الحربي', 'باعشن', 'الجهني', 'الشمري', 'بخاري', 'العمري', 'القرني', 'المالكي', 'باناجة', 'الرشيدي', 'الحارثي', 'السلمي', 'الشهراني', 'العسيري', 'الدوسري', 'العتيبي', 'اللحياني', 'الثقفي'];

export interface WaGroupDef { key: string; name: string; grade: string; gradeNumber: number; size: number; kids: boolean; subjects: SubKey[] }
// Older groups first, so a younger sibling (KG, grade 2) can take an older learner's family line.
export const WAAD_GROUPS: WaGroupDef[] = [
  { key: 'G7US', name: 'Grade 7 – American pathway', grade: 'Grade 7', gradeNumber: 7, size: 6, kids: false, subjects: ['ENG', 'MATH', 'SCI', 'ARB', 'ISL', 'SOC'] },
  { key: 'G10UK', name: 'Year 11 – British pathway (IGCSE)', grade: 'Grade 10', gradeNumber: 10, size: 6, kids: false, subjects: ['ENGH', 'MATHH', 'IGCSE', 'ARBH', 'ISLH'] },
  { key: 'G11US', name: 'Grade 11 – American pathway (AP)', grade: 'Grade 11', gradeNumber: 11, size: 6, kids: false, subjects: ['ENGH', 'MATHH', 'AP', 'ARBH', 'ISLH'] },
  { key: 'G12', name: 'Grade 12', grade: 'Grade 12', gradeNumber: 12, size: 4, kids: false, subjects: ['ENGH', 'MATHH', 'CHEM', 'ARBH'] },
  { key: 'KG2', name: 'KG2', grade: 'KG2', gradeNumber: 0, size: 4, kids: true, subjects: ['ENGK', 'ARBK'] },
  { key: 'G2', name: 'Grade 2', grade: 'Grade 2', gradeNumber: 2, size: 4, kids: true, subjects: ['ENGK', 'MATHK', 'ARBK', 'ISLK'] },
];
// Younger sibling -> older learner number (the same father's line): student23 (KG2) of student01, student27 (grade 2) of student07.
const SIBLINGS: Record<number, number> = { 23: 1, 27: 7 };

const STAFF = [
  { key: 'admin', first: 'رشا', last: 'الزهبي', email: WAAD_ADMIN_EMAIL, role: 'admin', state: 'المديرة التنفيذية (مشرفة حساب المدرسة)' },
  { key: 'manager.us', first: 'هالة', last: 'باعشن', email: `hala.baeshen@${WAAD_EMAIL_DOMAIN}`, role: 'academic_manager', state: 'مشرفة المسار الأمريكي' },
  { key: 'manager.uk', first: 'ماجد', last: 'الثقفي', email: `majed.althaqafi@${WAAD_EMAIL_DOMAIN}`, role: 'academic_manager', state: 'مشرف المسار البريطاني' },
  { key: 'english', first: 'Sarah', last: 'Collins', email: `sarah.collins@${WAAD_EMAIL_DOMAIN}`, role: 'teacher', state: 'English teacher' },
  { key: 'math', first: 'لمى', last: 'الغامدي', email: `lama.alghamdi@${WAAD_EMAIL_DOMAIN}`, role: 'teacher', state: 'Mathematics teacher' },
  { key: 'science', first: 'فهد', last: 'الحربي', email: `fahad.alharbi@${WAAD_EMAIL_DOMAIN}`, role: 'teacher', state: 'Science and AP Biology teacher' },
  { key: 'physics', first: 'James', last: 'Walker', email: `james.walker@${WAAD_EMAIL_DOMAIN}`, role: 'teacher', state: 'IGCSE Physics teacher' },
  { key: 'arabic', first: 'نورة', last: 'الجهني', email: `noura.aljuhani@${WAAD_EMAIL_DOMAIN}`, role: 'teacher', state: 'معلمة لغتي' },
  { key: 'islamic', first: 'عبدالله', last: 'المالكي', email: `abdullah.almalki@${WAAD_EMAIL_DOMAIN}`, role: 'teacher', state: 'معلم الدراسات الإسلامية والاجتماعية' },
] as const;

export function buildWaadPlan(now: Date): FullSeedPlan {
  const R = rng(20261206); const RA = rng(20261207); const RP = rng(20261208);
  const DAY = 86_400_000;
  const ago = (days: number, hour = 9) => { const d = new Date(now.getTime() - days * DAY); d.setUTCHours(hour, 0, 0, 0); return d.getTime() > now.getTime() - 20 * 60_000 ? new Date(now.getTime() - 20 * 60_000) : d; };
  const docs: PlannedDoc[] = []; const users: SeedUser[] = [];
  const add = (model: ModelName, key: string, doc: Record<string, unknown>) => { docs.push({ model, key, doc: { _id: waOid(`${model}:${key}`), ...doc } }); };
  const uid = (key: string) => waOid(`User:${key}`);
  const school = WAAD_SCHOOL_ID; const created = ago(60);
  const user = (key: string, name: string, email: string, role: string, state: string, extra: Record<string, unknown> = {}, at = created) => {
    add('User', key, { email, role, name, status: 'active', origin: 'live', tokenVersion: 0, institutionId: school, createdAt: at, updatedAt: at, ...extra });
    users.push({ key, role, name, email, schoolId: school, school: WAAD_SCHOOL_NAME, state, userId: uid(key) });
  };

  for (const s of STAFF) user(`wa.${s.key}`, `${s.first} ${s.last}`, s.email, s.role, s.state);
  const admin = uid('wa.admin');
  const config = { ...defaultSaConfig(), logoDataUrl: WAAD_LOGO_DATA_URL, updatedAt: created, updatedBy: admin };
  add('Institution', school, {
    id: school, name: WAAD_SCHOOL_NAME, status: 'active', createdBy: admin, contactName: 'رشا الزهبي', contactEmail: WAAD_ADMIN_EMAIL, timeZone: 'Asia/Riyadh', country: 'SA', emailLanguage: 'ar',
    parentPortal: { access: 'free', showResults: 'after_release', codeTtlDays: 14, teachersMayIssueCodes: true, updatedAt: created, updatedBy: WAAD_ADMIN_EMAIL },
    learningSettings: { pathwayMode: 'teacher_controlled' }, saPack: config,
    // waad-v2: the parents' School tab (timetable, announcements, attendance, notifications); the rest stays off for the demo.
    schoolApp: { sections: { timetable: true, announcements: true, attendance: true, notifications: true, fees: false, buses: false, requests: false, consents: false, chat: false }, updatedAt: created, updatedBy: WAAD_ADMIN_EMAIL },
    createdAt: created, updatedAt: created,
  });

  const curId = (k: string) => `CUR-WA-${k}`;
  for (const sub of WAAD_SUBJECTS) {
    const by = uid(`wa.${sub.teacher}`);
    add('Curriculum', curId(sub.key), {
      id: curId(sub.key), name: sub.name, institutionId: school, courseName: sub.name, type: sub.key === 'AP' ? 'AP' : sub.key === 'IGCSE' ? 'IGCSE' : sub.lang === 'ar' ? 'National' : 'American', level: LEVEL[sub.key],
      languages: [sub.lang === 'ar' ? 'Arabic' : 'English'], summary: sub.name, description: sub.lessons.join(sub.lang === 'ar' ? '، ' : ', '),
      lastUpdated: created.toISOString().slice(0, 10), subjectsCount: sub.lessons.length, status: 'deployed', origin: 'live', createdBy: by,
      chapters: sub.lessons.map((t, i) => ({ id: `${curId(sub.key)}-L${i + 1}`, title: t, description: t, uploads: [] })), createdAt: created, updatedAt: created,
    });
    sub.objectives.forEach((t, i) => add('LearningObjective', `${curId(sub.key)}-O${i + 1}`, {
      id: `${curId(sub.key)}-O${i + 1}`, institutionId: school, curriculumId: curId(sub.key), courseId: sub.key, lessonIds: [`${curId(sub.key)}-L${Math.min(i + 2, sub.lessons.length)}`], code: `WA-${sub.key}-${i + 1}`, title: t, description: t,
      language: sub.lang, difficultyLevel: 2 + (i % 3), status: 'approved', version: 1, origin: 'teacher', approvedBy: admin, approvedAt: created, createdBy: by, createdAt: created, updatedAt: created,
    }));
    const asId = `AS-WA-${sub.key}-1`; const at = ago(24);
    const questions = sub.test.questions.map((q) => ({ id: q.id, type: 'multiple-choice', text: q.text, options: q.options, correctAnswer: q.answer, explanation: '', points: 1, source: 'manual', topic: q.topic, objectiveIds: [`${curId(sub.key)}-O${q.objective + 1}`], difficulty: 2 }));
    add('Assessment', asId, { id: asId, title: sub.test.title, subject: sub.name, institutionId: school, curriculumId: curId(sub.key), duration: 30, status: 'completed', difficulty: 'Medium', assessmentKind: 'unit_test', lifecycle: 'published', publishedVersion: 1,
      hasUnpublishedChanges: false, maxAttempts: 1, answerReveal: 'after-close', questions, createdBy: by, language: sub.lang, origin: 'live', dueDate: ago(14).toISOString().slice(0, 10), createdAt: at, updatedAt: at });
    add('AssessmentVersion', asId, { assessmentId: asId, institutionId: school, version: 1, title: sub.test.title, subject: sub.name, duration: 30, questions, totalPoints: questions.length, publishedBy: by, publishedAt: at });
  }

  let n = 0; const used = new Set<string>();
  const roster: { n: number; id: string; key: string; name: string; at: string; ability: number; subjects: SubKey[]; kids: boolean }[] = [];
  for (const g of WAAD_GROUPS) {
    const gid = `GRP-WA-${g.key}`; const band = g.kids ? 'child' : 'teen';
    const members: { id: string; key: string; ability: number }[] = [];
    for (let i = 0; i < g.size; i++) {
      n += 1;
      const girl = R() < 0.45;
      let name = '';
      for (let tries = 0; !name || used.has(name); tries++) name = `${girl ? FEMALE[Math.floor(R() * FEMALE.length)] : MALE[Math.floor(R() * MALE.length)]} ${MALE[Math.floor(R() * MALE.length)]} ${MALE[Math.floor(R() * MALE.length)]} ${FAMILY[Math.floor(R() * FAMILY.length)]}`;
      const older = SIBLINGS[n] !== undefined ? roster.find((r) => r.n === SIBLINGS[n]) : undefined;
      if (older) name = `${name.split(' ')[0]} ${older.name.split(' ').slice(1).join(' ')}`;
      used.add(name);
      const ability = Math.min(0.98, Math.max(0.25, 0.97 - (i / Math.max(1, g.size - 1)) * 0.65 + (R() - 0.5) * 0.08));
      const id = `STU-WA-${String(n).padStart(3, '0')}`; const key = `wa.s${n}`; const email = `student${String(n).padStart(2, '0')}@${WAAD_EMAIL_DOMAIN}`;
      add('Student', id, { id, name, email, grade: g.grade, avatar: `${name[0]}${name.split(' ').slice(-1)[0].replace(/^ال/, '')[0]}`, institutionId: school, batchId: gid, academicYear: YEAR, learnerAgeBand: band,
        schoolStudentNumber: `WA${String(g.gradeNumber).padStart(2, '0')}${String(n).padStart(4, '0')}`, uiMode: g.kids ? 'kids' : 'standard', uiLanguage: g.subjects.some((k) => k.startsWith('ENG')) && !g.kids ? 'en' : 'ar', learningGoal: 'school',
        status: ability > 0.85 ? 'excelling' : ability < 0.5 ? 'at risk' : 'on track', progress: Math.round(ability * 80), avgScore: Math.round(ability * 100), origin: 'live', createdAt: created, updatedAt: created });
      user(key, name, email, 'student', `${g.name}${g.kids ? ' (شاشة الأطفال)' : ''}`, { studentId: id });
      add('ClassEnrollment', `${id}:${gid}`, { id: `enr-${id.toLowerCase()}-${gid.toLowerCase()}`, institutionId: school, studentId: id, scope: 'group', targetId: gid, role: 'learner', status: 'active', source: 'manual', startedAt: created, createdBy: admin, createdAt: created, updatedAt: created });
      members.push({ id, key, ability });
      roster.push({ n, id, key, name, at: g.name, ability, subjects: g.subjects, kids: g.kids });
      // Daily attendance for the last eight school weeks (Sunday to Thursday).
      for (let d = 1; d <= 56; d++) {
        const day = new Date(now.getTime() - d * DAY); const wd = day.getUTCDay();
        if (wd === 5 || wd === 6) continue;
        const date = day.toISOString().slice(0, 10); const r = RA();
        const status = r < 0.04 + (1 - ability) * 0.05 ? 'absent' : r < 0.08 + (1 - ability) * 0.07 ? 'late' : r < 0.1 ? 'excused' : 'present';
        add('SchoolDailyAttendance', `${id}:${date}`, { id: `att-${waOid(`att:${id}:${date}`).slice(0, 16)}`, institutionId: school, studentId: id, date, status, source: { kind: 'screen', ref: 'register', at: new Date(day.getTime() + 8 * 3_600_000) }, createdAt: day, updatedAt: day });
      }
    }
    add('Batch', gid, { id: gid, name: g.name, institutionId: school, academicYear: YEAR, studentCount: g.size, origin: 'live', learnerAgeBand: band, createdAt: created, updatedAt: created });
    for (const k of g.subjects) {
      const sub = WAAD_SUBJECTS.find((s) => s.key === k)!; const cid = `CLS-WA-${g.key}-${k}`; const teacher = uid(`wa.${sub.teacher}`);
      add('CourseInstance', cid, { id: cid, courseId: k, courseName: `${sub.name} – ${g.name}`, institutionId: school, visibility: 'student', isDemo: false, academicYear: YEAR, batchId: gid, curriculumId: curId(k), studentIds: [], instructorIds: [teacher], origin: 'live', createdAt: created, updatedAt: created });
      if (g.kids) continue; // KG and grade 2: skills only, no numeric test
      const asId = `AS-WA-${k}-1`; const asg = `ASG-${cid}-1`; const opens = ago(18, 7); const due = ago(15, 20); const rel = ago(12, 11);
      add('Assignment', asg, { id: asg, institutionId: school, assessmentId: asId, assessmentVersion: 1, title: sub.test.title, classId: cid, state: 'closed', opensAt: opens, dueAt: due, timeZone: 'Asia/Riyadh', latePolicy: 'not_accepted', maxAttempts: 1,
        releasePolicy: 'manual', answerReveal: 'after-close', tutorPolicy: 'hints_only', assessmentKind: 'unit_test', format: 'written', extensions: [], createdBy: teacher,
        history: [{ at: ago(19), by: teacher, action: 'published' }, { at: due, by: 'system', action: 'closed' }], origin: 'live', createdAt: ago(19), updatedAt: due });
      for (const m of members) {
        const answers = sub.test.questions.map((q) => {
          const right = R() < Math.min(0.98, Math.max(0.05, m.ability));
          const wrong = q.options.find((o) => o !== q.answer)!;
          return { questionId: q.id, questionText: q.text, topic: q.topic, studentAnswer: right ? q.answer : wrong, correctAnswer: q.answer, isCorrect: right, explanation: '', points: right ? 1 : 0, maxPoints: 1, method: 'rule' };
        });
        const pts = answers.reduce((s, a) => s + a.points, 0); const score = Math.round((pts / answers.length) * 100);
        const sub0 = new Date(opens.getTime() + DAY + Math.floor(R() * 6) * 3_600_000); const attId = `ATT-${cid}-1-${m.id}`;
        add('AssessmentAttempt', attId, { id: attId, assessmentId: asId, assessmentTitle: sub.test.title, subject: sub.name, studentId: m.id, institutionId: school, status: 'submitted', answers, score, startedAt: new Date(sub0.getTime() - 25 * 60_000), submittedAt: sub0,
          timeSpentSec: 1200 + Math.floor(R() * 600), assignmentId: asg, assessmentVersion: 1, gradingStatus: 'released', totalPoints: pts, maxPoints: answers.length, finalizedAt: sub0, releasedAt: rel,
          history: [{ at: sub0, by: uid(m.key), action: 'submitted' }], origin: 'live', createdAt: sub0, updatedAt: rel });
        add('GradeLedgerEntry', `${attId}:submitted`, { id: `gl-${waOid(`gl:${attId}:s`)}`, institutionId: school, assignmentId: asg, attemptId: attId, attemptNumber: 1, studentId: m.id, reason: 'submitted', actor: 'student', from: null, to: { points: pts, maxPoints: answers.length, percent: score, status: 'submitted' }, at: sub0, createdAt: sub0 });
        add('GradeLedgerEntry', `${attId}:released`, { id: `gl-${waOid(`gl:${attId}:r`)}`, institutionId: school, assignmentId: asg, attemptId: attId, attemptNumber: 1, studentId: m.id, reason: 'released', actor: teacher, from: { points: pts, maxPoints: answers.length, percent: score, status: 'finalized' }, to: { points: pts, maxPoints: answers.length, percent: score, status: 'released' }, at: rel, createdAt: rel });
      }
    }
  }

  // v2 (owner, 6 Dec 2026): activity that reaches the current week, relative to the run time, so the school's dashboards are alive:
  // lessons completed over the eight weeks with the latest in the last six days, and tutor chats (most within the last week).
  // Own random stream: the v1 data stays the same.
  {
    const RL = rng(20261209); const int = (a: number, b: number) => a + Math.floor(RL() * (b - a + 1));
    const at = (days: number, hour: number) => { const d = ago(days, hour); d.setUTCMinutes(int(0, 59)); return d.getTime() > now.getTime() - 20 * 60_000 ? new Date(now.getTime() - 20 * 60_000) : d; };
    // "This week" for a parent is Saturday to Friday (parents/time.ts): today, or yesterday afternoon, before the run time.
    const thisWeek = () => { const d = RL() < 0.6 ? ago(0, int(5, 11)) : ago(1, int(13, 19)); d.setUTCMinutes(int(0, 59)); return d.getTime() > now.getTime() - 60 * 60_000 ? new Date(now.getTime() - 60 * 60_000) : d; };
    const PARENT_KIDS = new Set([1, 23, 7, 27, 2, 3, 8, 9, 13, 14, 19, 20, 24, 28, 29, 25]); // learners with a parent account: lessons this week too
    for (const r of roster) {
      const subjects = r.subjects;
      const lessonsDone = Math.max(1, Math.round(r.ability * 3.4));
      for (const k of subjects) {
        const sub = WAAD_SUBJECTS.find((x) => x.key === k)!;
        for (let li = 0; li < Math.min(lessonsDone, sub.lessons.length); li++) {
          const lessonId = `${curId(k)}-L${li + 1}`;
          const last = li === Math.min(lessonsDone, sub.lessons.length) - 1; const recent = last && (RL() < 0.45 + r.ability * 0.5 || (PARENT_KIDS.has(r.n) && subjects.indexOf(k) < 2));
          const when = recent ? thisWeek() : at(52 - li * 12 - int(0, 5), int(13, 19));
          add('LessonProgress', `${r.id}:${lessonId}`, { studentId: r.id, institutionId: school, courseId: k, lessonId, status: 'completed', completedAt: when, createdAt: when, updatedAt: when });
          add('LearningEvent', `${r.id}:lesson:${lessonId}`, { id: `lev-${waOid(`lev:${r.id}:${lessonId}`)}`, institutionId: school, studentId: r.id, actorId: uid(r.key), type: 'lesson_completed', source: 'lesson', verified: true, conceptIds: [], subject: sub.name, topic: sub.lessons[li], refs: { courseId: k, lessonId }, durationMs: int(8, 25) * 60_000, at: when, recordedAt: when, objectiveIds: [], schemaVersion: 1 });
        }
      }
      // Tutor chats: one or two this week (10-20 minutes each), the rest over the last seven weeks; each metered (UsageEvent,
      // small credit amounts), so the managers' "credits used per course" has data.
      const nChats = r.kids ? 2 : 2 + Math.round(r.ability * 1.5);
      const recentChats = r.kids ? 1 : 2;
      for (let c = 0; c < nChats; c++) {
        const k = subjects[int(0, subjects.length - 1)]; const sub = WAAD_SUBJECTS.find((x) => x.key === k)!;
        const list = CHATS[k]; const chat = list[(c + r.n) % list.length];
        const start = c < recentChats ? thisWeek() : at(int(2, 50), int(15, 21)); const sid = `TS-${r.id}-${c + 1}`; const cid = `CLS-WA-${WAAD_GROUPS.find((g) => g.name === r.at)!.key}-${k}`;
        const msgs: Record<string, unknown>[] = []; let t0 = start.getTime();
        for (const [q, a] of chat.turns) { t0 += int(240, 480) * 1000; msgs.push({ role: 'user', text: q, timestamp: new Date(t0) }); t0 += int(4, 9) * 1000; msgs.push({ role: 'ai', text: a, timestamp: new Date(t0), meta: { intent: 'direct_model', version: 'deepseek', teachingMethod: 'socratic' } }); }
        const last = msgs[msgs.length - 1].timestamp as Date;
        add('TutorSession', sid, { id: sid, studentId: r.id, institutionId: school, title: chat.title, courseId: k, classId: cid, curriculumId: curId(k), teachingMethod: 'socratic', messageCount: msgs.length, mode: 'chat', lastMessageAt: last, origin: 'live', createdAt: start, updatedAt: last });
        msgs.forEach((m, mi) => add('TutorMessage', `${sid}:${mi}`, { id: `m-${waOid(`${sid}:${mi}`).slice(0, 12)}`, sessionId: sid, studentId: r.id, institutionId: school, ...m, createdAt: m.timestamp, updatedAt: m.timestamp }));
        add('UsageEvent', `${sid}:chat`, { id: `ue-${waOid(`ue:${sid}`)}`, userId: uid(r.key), studentId: r.id, institutionId: school, feature: 'chat', modelName: 'enara-orchestrator', requestId: `req-${waOid(`req:${sid}`).slice(0, 16)}`, sessionId: sid,
          tokensIn: int(2400, 3400) * chat.turns.length, tokensOut: int(90, 180) * chat.turns.length, creditsUsed: 10 * chat.turns.length + int(-2, 4), status: 'settled', timestamp: last, createdAt: last, updatedAt: last });
      }
    }
    // The teachers' week: a practice assignment open in every class with a test (due in two to five days), some answers waiting
    // for the teacher's review, and follow-ups for the learners who need them (one due soon, one overdue).
    for (const g of WAAD_GROUPS.filter((x) => !x.kids)) {
      const members = roster.filter((r) => r.at === g.name);
      for (const k of g.subjects) {
        const sub = WAAD_SUBJECTS.find((x) => x.key === k)!; const cid = `CLS-WA-${g.key}-${k}`; const teacher = uid(`wa.${sub.teacher}`);
        const asId = `AS-WA-${k}-P`; const asg = `ASG-${cid}-P`; const title = sub.lang === 'ar' ? `تدريب: ${sub.lessons[1]}` : `Practice: ${sub.lessons[1]}`;
        const questions = sub.test.questions.slice(0, 3).map((q) => ({ id: q.id, type: 'multiple-choice', text: q.text, options: q.options, correctAnswer: q.answer, explanation: '', points: 1, source: 'manual', topic: q.topic, objectiveIds: [`${curId(k)}-O${q.objective + 1}`], difficulty: 2 }));
        if (!docs.some((d) => d.model === 'Assessment' && d.key === asId)) {
          add('Assessment', asId, { id: asId, title, subject: sub.name, institutionId: school, curriculumId: curId(k), duration: 15, status: 'upcoming', difficulty: 'Easy', assessmentKind: 'practice', lifecycle: 'published', publishedVersion: 1,
            hasUnpublishedChanges: false, maxAttempts: 2, answerReveal: 'after-close', questions, createdBy: teacher, language: sub.lang, origin: 'live', createdAt: ago(4), updatedAt: ago(4) });
          add('AssessmentVersion', asId, { assessmentId: asId, institutionId: school, version: 1, title, subject: sub.name, duration: 15, questions, totalPoints: questions.length, publishedBy: teacher, publishedAt: ago(4) });
        }
        const opens = ago(3, 6); const due = new Date(now.getTime() + int(2, 5) * 86_400_000); due.setUTCHours(19, 0, 0, 0);
        add('Assignment', asg, { id: asg, institutionId: school, assessmentId: asId, assessmentVersion: 1, title, classId: cid, state: 'published', opensAt: opens, dueAt: due, timeZone: 'Asia/Riyadh', latePolicy: 'not_accepted', maxAttempts: 2,
          releasePolicy: 'manual', answerReveal: 'after-close', tutorPolicy: 'hints_only', assessmentKind: 'practice', format: 'written', extensions: [], createdBy: teacher,
          history: [{ at: opens, by: teacher, action: 'published' }], origin: 'live', createdAt: opens, updatedAt: opens });
        for (const m of members) {
          if (RL() > 0.55) continue;
          const answers = questions.map((q) => { const right = RL() < m.ability; const wrong = q.options.find((o) => o !== q.correctAnswer)!; return { questionId: q.id, questionText: q.text, topic: q.topic, studentAnswer: right ? q.correctAnswer : wrong, correctAnswer: q.correctAnswer, isCorrect: right, explanation: '', points: right ? 1 : 0, maxPoints: 1, method: 'rule' }; });
          const pts = answers.reduce((x, a) => x + a.points, 0); const score = Math.round((pts / answers.length) * 100);
          const sub0 = at(int(0, 2), int(6, 12)); const attId = `ATT-${cid}-P-${m.id}`;
          add('AssessmentAttempt', attId, { id: attId, assessmentId: asId, assessmentTitle: title, subject: sub.name, studentId: m.id, institutionId: school, status: 'submitted', answers, score, startedAt: new Date(sub0.getTime() - 10 * 60_000), submittedAt: sub0,
            timeSpentSec: int(300, 700), assignmentId: asg, assessmentVersion: 1, gradingStatus: 'needs_review', totalPoints: pts, maxPoints: answers.length, history: [{ at: sub0, by: uid(m.key), action: 'submitted' }], origin: 'live', createdAt: sub0, updatedAt: sub0 });
          add('GradeLedgerEntry', `${attId}:submitted`, { id: `gl-${waOid(`gl:${attId}:s`)}`, institutionId: school, assignmentId: asg, attemptId: attId, attemptNumber: 1, studentId: m.id, reason: 'submitted', actor: 'student', from: null, to: { points: pts, maxPoints: answers.length, percent: score, status: 'submitted' }, at: sub0, createdAt: sub0 });
        }
        // Follow-ups: the two weakest learners of the class in this subject.
        [...members].sort((a, b) => a.ability - b.ability).slice(0, 2).forEach((m, fi) => {
          const id = `li-wa-${waOid(`li:${cid}:${m.id}`).slice(0, 16)}`; const dueAt = fi === 0 ? new Date(now.getTime() + 2 * 86_400_000) : ago(1, 12);
          add('LearningIntervention', `${cid}:${m.id}`, { id, institutionId: school, studentId: m.id, objectiveId: `${curId(k)}-O${fi + 1}`, courseId: k, interventionType: fi === 0 ? 'check_in' : 'targeted_exercise',
            rationale: sub.lang === 'ar' ? `متابعة في «${sub.objectives[fi]}» بعد نتيجة الاختبار` : `Follow up on "${sub.objectives[fi]}" after the unit test`, ownerId: teacher, dueAt, status: 'assigned', assignedBy: 'teacher', assignedByUserId: teacher,
            sourceEvidenceIds: [], tutorSessionIds: [], history: [{ at: ago(3, 10), by: teacher, to: 'assigned' }], createdAt: ago(3, 10), updatedAt: ago(3, 10) });
        });
        // A follow-up that was reassessed: the third-weakest learner on the third objective (improved, or not yet).
        const third = [...members].sort((a, b) => a.ability - b.ability)[2];
        if (third) {
          const improved = third.ability > 0.5; const done = ago(int(4, 12), 11);
          add('LearningIntervention', `${cid}:${third.id}:done`, { id: `li-wa-${waOid(`li:${cid}:${third.id}:done`).slice(0, 16)}`, institutionId: school, studentId: third.id, objectiveId: `${curId(k)}-O3`, courseId: k, interventionType: 'revisit_lesson',
            rationale: sub.lang === 'ar' ? `إعادة شرح «${sub.objectives[2]}»` : `Reteach "${sub.objectives[2]}"`, ownerId: teacher, dueAt: done, status: 'completed', assignedBy: 'teacher', assignedByUserId: teacher, completedAt: done,
            outcome: { masteryStatus: improved ? 'proficient' : 'developing', masteryEstimate: improved ? 0.76 : 0.58, evidenceStrength: 'moderate', at: done, improved },
            sourceEvidenceIds: [], tutorSessionIds: [], history: [{ at: ago(20, 10), by: teacher, to: 'assigned' }, { at: done, by: teacher, to: 'completed' }], createdAt: ago(20, 10), updatedAt: done });
        }
      }
    }

    // Learning intelligence (class and school insights): per learner and objective, evidence over the eight weeks (the latest in
    // the last week), the mastery estimate with its first and latest history row, a completed quick check (diagnostic) per class,
    // and the misconceptions the weaker learners showed. AI credits: each learner's monthly balance from the metered chats.
    const MISCONCEPTION: Record<SubKey, string> = {
      ENG: 'Picks a detail instead of the main idea', MATH: 'Adds the absolute values when the signs differ', SCI: 'Calls every change of state a chemical change',
      ARB: 'يكتب الهمزة المتوسطة على الألف في كل حال', ISL: 'يخلط بين أركان الإسلام وأركان الإيمان', SOC: 'يخلط بين المناطق الإدارية ومدنها الرئيسة',
      AP: 'Thinks plants do photosynthesis instead of cellular respiration', IGCSE: 'Confuses speed with acceleration', ENGK: 'Mixes up the letters b and d',
      MATHK: 'Counts the starting number again when counting on', ARBK: 'يخلط بين الحروف المتشابهة في الشكل: ب، ت، ث', ISLK: 'ينسى ترتيب خطوات الوضوء',
      ENGH: 'Summarises the plot instead of making an arguable claim', MATHH: 'Keeps only the positive root of a quadratic', ARBH: 'يخلط بين التشبيه البليغ والاستعارة',
      ISLH: 'يخلط بين الضروريات والحاجيات', CHEM: 'Takes the mass number as the number of protons',
    };
    const statusOf = (m: number) => (m > 0.85 ? 'mastered' : m > 0.68 ? 'proficient' : m > 0.48 ? 'developing' : 'emerging');
    const credits = new Map<string, number>();
    for (const d of docs) if (d.model === 'UsageEvent' && +(d.doc.timestamp as Date) >= now.getTime() - 30 * DAY) credits.set(String(d.doc.studentId), (credits.get(String(d.doc.studentId)) ?? 0) + Number(d.doc.creditsUsed));
    for (const r of roster) {
      const g = WAAD_GROUPS.find((x) => x.name === r.at)!;
      add('StudentCredit', r.id, { studentId: r.id, institutionId: school, limit: 50000, usage: credits.get(r.id) ?? 0, period: 'monthly', status: 'active', restrictedFeatures: [], createdAt: ago(56), updatedAt: ago(0, 8) });
      for (const k of r.subjects) {
        const sub = WAAD_SUBJECTS.find((x) => x.key === k)!; const cid = `CLS-WA-${g.key}-${k}`;
        const objIds = sub.objectives.map((_, oi) => `${curId(k)}-O${oi + 1}`);
        if (RL() < 0.85) {
          const st = at(int(4, 26), int(6, 11)); const qs = sub.test.questions.slice(0, 5);
          const responses = qs.map((q, qi) => { const right = RL() < r.ability + 0.1; return { assessmentId: `AS-WA-${k}-1`, questionId: q.id, objectiveIds: [objIds[q.objective]], difficulty: 2, answer: right ? q.answer : q.options.find((o) => o !== q.answer)!, correct: right, servedAt: new Date(st.getTime() + qi * 90_000), answeredAt: new Date(st.getTime() + qi * 90_000 + 60_000) }; });
          add('DiagnosticSession', `${cid}:${r.id}`, { id: `dx-${waOid(`dx:${cid}:${r.id}`).slice(0, 16)}`, institutionId: school, studentId: r.id, courseId: cid, curriculumId: curId(k), objectiveIds: objIds, status: 'completed', currentItem: null, responses,
            questionsAnswered: responses.length, maxQuestions: 12, maxMinutes: 30, startedAt: st, completedAt: new Date(st.getTime() + responses.length * 90_000), stopReason: 'enough_evidence', algorithmVersion: 'diagnostic-v1', decisions: [], createdAt: st, updatedAt: st });
        }
        objIds.forEach((oid, oi) => {
          const m = Math.min(0.97, Math.max(0.3, r.ability + 0.12 + (RL() - 0.5) * 0.3 - oi * 0.04));
          const n = int(2, 4); const evIds: string[] = [];
          for (let e = 0; e < n; e++) {
            const when = e === n - 1 ? at(int(0, 6), int(8, 19)) : at(50 - e * 14 - int(0, 5), int(8, 19));
            const type = e === 0 ? 'diagnostic' : e === n - 1 ? 'independent_assessment' : 'guided_practice';
            const score = Math.min(1, Math.max(0, (e === 0 ? m - 0.15 : m) + (RL() - 0.5) * 0.2)); const id = `ev-${waOid(`ev:${r.id}:${oid}:${e}`).slice(0, 18)}`; evIds.push(id);
            add('LearningEvidence', `${r.id}:${oid}:${e}`, { id, institutionId: school, studentId: r.id, objectiveId: oid, sourceEventId: `lev-${waOid(`src:${r.id}:${oid}:${e}`).slice(0, 16)}`, evidenceType: type,
              result: score > 0.75 ? 'correct' : score > 0.45 ? 'partially_correct' : 'incorrect', normalizedScore: Math.round(score * 100) / 100, assistanceLevel: type === 'guided_practice' ? 'hint' : 'none', difficulty: 2 + (oi % 3), priorExposures: e,
              reliabilityWeight: type === 'independent_assessment' ? 1 : type === 'diagnostic' ? 0.8 : 0.5, evidenceVersion: 'evidence-v1', occurredAt: when, recordedAt: when, history: [], origin: 'live', createdAt: when, updatedAt: when });
          }
          const first = at(50 - int(0, 5), 18); const last = at(int(0, 6), 19); const m0 = Math.max(0.15, m - 0.12 - RL() * 0.1); const status = statusOf(m);
          add('StudentObjectiveMastery', `${r.id}:${oid}`, { institutionId: school, studentId: r.id, objectiveId: oid, masteryEstimate: Math.round(m * 100) / 100, evidenceStrength: n >= 4 ? 'substantial' : m > 0.7 ? 'moderate' : 'limited',
            masteryStatus: status, evidenceCount: n, independentEvidenceCount: 1, distinctIndependentItems: 1, needsVerification: n === 2 && RL() < 0.3, lastEvidenceAt: last, lastMasteryUpdateAt: last, modelVersion: 'mastery-v1', createdAt: first, updatedAt: last });
          add('MasteryHistory', `${r.id}:${oid}:0`, { institutionId: school, studentId: r.id, objectiveId: oid, masteryEstimate: Math.round(m0 * 100) / 100, evidenceStrength: 'limited', masteryStatus: statusOf(m0), evidenceCount: 1, trigger: 'diagnostic', modelVersion: 'mastery-v1', at: first });
          add('MasteryHistory', `${r.id}:${oid}:1`, { institutionId: school, studentId: r.id, objectiveId: oid, masteryEstimate: Math.round(m * 100) / 100, evidenceStrength: n >= 4 ? 'substantial' : 'moderate', masteryStatus: status, previousStatus: statusOf(m0), previousEstimate: Math.round(m0 * 100) / 100, evidenceCount: n, trigger: 'evidence', modelVersion: 'mastery-v1', at: last });
          if (m < 0.6 && oi === 1 && RL() < 0.7) {
            add('StudentMisconception', `${r.id}:${oid}`, { id: `mc-${waOid(`mc:${r.id}:${oid}`).slice(0, 16)}`, institutionId: school, studentId: r.id, objectiveId: oid, ruleKey: `seed.${k}.${oi + 1}`, category: 'conceptual', description: MISCONCEPTION[k],
              confidence: Math.round((0.6 + RL() * 0.3) * 100) / 100, supportingEvidenceIds: evIds.slice(-2), status: RL() < 0.4 ? 'confirmed' : 'suspected', source: 'rule', detectedAt: last, detectionVersion: 'misconception-v1', statusHistory: [{ at: last, to: 'suspected' }], createdAt: last, updatedAt: last });
          }
        });
      }
    }
  }

  // Parents: 15, parent01..15@. A father and a mother of student01 and his KG2 sibling student23; a father of student07 and his
  // grade 2 sibling student27; one parent each for twelve more learners; one link still waiting for the school. Consent given.
  // No school on the parent's account (as the full seed).
  {
    const pick = <T>(xs: readonly T[]) => xs[Math.floor(RP() * xs.length)];
    const learner = (k: number) => roster.find((r) => r.n === k)!;
    const plans: { kids: number[]; who: 'father' | 'mother'; pending?: number }[] = [
      { kids: [1, 23], who: 'father' }, { kids: [1, 23], who: 'mother' }, { kids: [7, 27], who: 'father' },
      { kids: [2], who: 'mother' }, { kids: [3], who: 'father' }, { kids: [8], who: 'mother' }, { kids: [9], who: 'father' }, { kids: [13], who: 'father' },
      { kids: [14], who: 'mother' }, { kids: [19], who: 'father' }, { kids: [20], who: 'mother' }, { kids: [24], who: 'mother' }, { kids: [28], who: 'father' },
      { kids: [29], who: 'mother' }, { kids: [25], who: 'father', pending: 25 },
    ];
    plans.forEach((pl, i) => {
      const num = String(i + 1).padStart(2, '0'); const key = `wa.parent${num}`; const email = `parent${num}@${WAAD_EMAIL_DOMAIN}`;
      const first = learner(pl.kids[0]);
      const name = pl.who === 'father' ? first.name.split(' ').slice(1).join(' ') : `${pick(FEMALE)} ${pick(MALE)} ${pick(FAMILY)}`;
      const linkedAt = ago(45 - i, 18); const second = i === 1;
      add('User', key, { email, role: 'parent', name, status: 'active', origin: 'live', tokenVersion: 0, createdAt: linkedAt, updatedAt: linkedAt });
      add('ParentProfile', key, { userId: uid(key), language: 'ar', alertChannels: ['email'], failedRedeems: 0, signIn: 'password', emailVerifiedAt: linkedAt, emailPrefs: { weeklySummary: true, newResults: true }, createdAt: linkedAt, updatedAt: linkedAt });
      const states: string[] = [];
      for (const [ci, k] of pl.kids.entries()) {
        const s = learner(k); const pending = pl.pending === k;
        add('ParentLearnerLink', `${key}:${s.id}`, { id: `pl-wa-parent${num}-${s.id.toLowerCase()}`, parentUserId: uid(key), studentId: s.id, institutionId: school, role: second ? 'full' : 'owner', status: pending ? 'pending' : 'active',
          consent: pending ? 'pending' : 'captured', learnerNotifiedAt: linkedAt, createdAt: new Date(linkedAt.getTime() + ci * 60_000), updatedAt: linkedAt });
        states.push(`${s.name.split(' ')[0]} (${s.at}${pending ? '، بانتظار موافقة المدرسة' : ''})`);
      }
      users.push({ key, role: 'parent', name, email, schoolId: school, school: WAAD_SCHOOL_NAME, state: `${pl.who === 'father' ? 'الأب' : 'الأم'}${second ? ' (ولي الأمر الثاني)' : ''}: ${states.join('؛ ')}`, userId: uid(key) });
    });
  }
  // waad-v2: the parents' School tab. A weekly timetable per class (Sunday to Thursday, six periods), announcements (school, a
  // grade, a scheduled one) and in-app notifications for linked parents (recent absences and lateness, and the open day).
  {
    const ttAt = ago(40, 8); const ttSource = { kind: 'screen', at: ttAt };
    const PERIODS: [string, string][] = [['07:00', '07:45'], ['07:50', '08:35'], ['08:40', '09:25'], ['09:50', '10:35'], ['10:40', '11:25'], ['11:30', '12:15']];
    for (const g of WAAD_GROUPS) {
      const names = g.subjects.map((k) => WAAD_SUBJECTS.find((x) => x.key === k)!);
      for (let day = 0; day <= 4; day++) for (let p = 1; p <= 6; p++) {
        const sub = names[(day * 6 + p) % names.length]; const t = STAFF.find((x) => x.key === sub.teacher)!;
        add('SchoolTimetableEntry', `${g.key}:${day}:${p}`, { id: `stt-wa-${waOid(`tt:${g.key}:${day}:${p}`).slice(0, 14)}`, institutionId: school, groupName: g.name, groupKey: norm(g.name), day, period: p,
          start: PERIODS[p - 1][0], end: PERIODS[p - 1][1], subject: sub.name, teacher: `${t.first} ${t.last}`, room: `قاعة ${100 + WAAD_GROUPS.indexOf(g) * 10 + (p % 3)}`, source: ttSource, createdAt: ttAt, updatedAt: ttAt });
      }
    }
    const ann = (key: string, a: { audience: string; audienceValue?: string; title: string; body: string; days: number; expires?: number }) => {
      const publishAt = new Date(now.getTime() - a.days * DAY); const written = new Date(Math.min(publishAt.getTime(), now.getTime() - 3_600_000));
      const doc = { id: `san-wa-${waOid(`ann:${key}`).slice(0, 14)}`, institutionId: school, audience: a.audience, ...(a.audienceValue ? { audienceValue: a.audienceValue, audienceKey: norm(a.audienceValue) } : {}), title: a.title, body: a.body, lang: 'ar', publishAt,
        ...(a.expires !== undefined ? { expiresAt: new Date(now.getTime() + a.expires * DAY) } : {}), createdBy: admin, source: { kind: 'screen', at: written }, createdAt: written, updatedAt: written };
      add('SchoolAnnouncement', key, doc); return doc;
    };
    const openDay = ann('open-day', { audience: 'school', title: 'لقاء أولياء الأمور يوم الأربعاء', body: 'يسعدنا لقاؤكم يوم الأربعاء من الساعة العاشرة صباحًا حتى الثانية عشرة ظهرًا في القاعة الرئيسة لمناقشة تقدّم أبنائكم. لا حاجة إلى موعد مسبق.', days: 1, expires: 4 });
    ann('exams', { audience: 'school', title: 'جدول اختبارات منتصف الفصل الدراسي الأول', body: 'تبدأ اختبارات منتصف الفصل يوم الأحد القادم، وجدول كل صف متاح في تبويب المدرسة.', days: 4, expires: 10 });
    ann('kg-day', { audience: 'grade', audienceValue: 'KG2', title: 'KG2: يوم الألوان', body: 'يحتفل أطفال الروضة بيوم الألوان يوم الثلاثاء. نرجو أن يرتدي الطفل قميصًا بلونه المفضّل.', days: 2, expires: 3 });
    ann('g7-trip', { audience: 'grade', audienceValue: 'Grade 7 – American pathway', title: 'الصف السابع: زيارة مركز العلوم', body: 'يزور طلاب الصف السابع مركز العلوم والتقنية يوم الخميس. يُرجى توقيع نموذج الموافقة وإرسال وجبة خفيفة.', days: 3, expires: 5 });
    ann('national-day', { audience: 'school', title: 'إجازة منتصف العام', body: 'تبدأ إجازة منتصف العام الدراسي يوم الخميس 7 يناير، ويعود الطلاب يوم الأحد 17 يناير.', days: -3 });
    const att = docs.filter((d) => d.model === 'SchoolDailyAttendance' && ['absent', 'late'].includes(String(d.doc.status)) && +new Date(`${d.doc.date}T12:00:00Z`) >= now.getTime() - 14 * DAY).map((d) => d.doc);
    for (const l of docs.filter((d) => d.model === 'ParentLearnerLink' && d.doc.status === 'active').map((d) => d.doc)) {
      const st = docs.find((d) => d.model === 'Student' && d.doc.id === l.studentId)!.doc; const first = String(st.name).split(' ')[0];
      for (const a of att.filter((x) => x.studentId === l.studentId)) {
        const at = new Date(`${a.date}T05:30:00Z`); const late = a.status === 'late';
        add('ParentNotification', `${l.parentUserId}:${a.id}`, { id: `pn-wa-${waOid(`pn:${l.parentUserId}:${a.id}`).slice(0, 14)}`, parentUserId: l.parentUserId, studentId: l.studentId, institutionId: school, kind: late ? 'late' : 'absence',
          refId: `${a.id}:${a.status}`, date: a.date, title: late ? `تأخّر ${first} صباح ${a.date}` : `غاب ${first} يوم ${a.date}`, body: 'من سجل الحضور في المدرسة.', ...(+at < now.getTime() - 3 * DAY ? { readAt: new Date(+at + 6 * 3_600_000) } : {}), createdAt: at });
      }
      add('ParentNotification', `${l.parentUserId}:${openDay.id}:${l.studentId}`, { id: `pn-wa-${waOid(`pn:${l.parentUserId}:${openDay.id}:${l.studentId}`).slice(0, 14)}`, parentUserId: l.parentUserId, studentId: l.studentId, institutionId: school, kind: 'announcement',
        refId: `${openDay.id}:${l.studentId}`, title: openDay.title, body: openDay.body.slice(0, 280), createdAt: openDay.publishAt });
    }
  }

  return { docs, users, codes: [] };
}
