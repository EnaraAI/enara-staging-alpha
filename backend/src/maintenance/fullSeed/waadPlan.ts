// The Waad Academy demo school on lms-test (owner "go", 6 Dec 2026): "مدارس أكاديمية وعد (تجريبية)", Jeddah, KG to grade 12 on two
// pathways (American with AP, British with Cambridge IGCSE), both with the Saudi national subjects. Its logo is in the school's
// settings (saPack.logoDataUrl), so every role sees it in the header. Pure, like saudiPlan.ts: fixed ids and a seeded random
// generator, so a re-run updates the same documents. run.ts writes them under their own batch (WAAD_BATCH) in the hidden
// seed_registry, so they are removed on their own. Users carry no password here (run.ts adds the bcrypt hash of SEED_USER_PASSWORD).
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
type SubKey = 'ENG' | 'MATH' | 'SCI' | 'ARB' | 'ISL' | 'SOC' | 'AP' | 'IGCSE';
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
    lessons: ['أركان الإسلام', 'آداب الطعام', 'بر الوالدين', 'الصدق والأمانة'],
    objectives: ['تعداد أركان الإسلام', 'بيان آداب الطعام والشراب', 'بيان فضل بر الوالدين'],
    test: { title: 'اختبار الوحدة: العقيدة والآداب', questions: [
      { id: 'q1', text: 'عدد أركان الإسلام:', options: ['خمسة', 'ستة', 'ثلاثة', 'أربعة'], answer: 'خمسة', objective: 0, topic: 'أركان الإسلام' },
      { id: 'q2', text: 'أول أركان الإسلام:', options: ['الشهادتان', 'الصلاة', 'الصوم', 'الحج'], answer: 'الشهادتان', objective: 0, topic: 'أركان الإسلام' },
      { id: 'q3', text: 'من آداب الطعام أن يأكل المسلم:', options: ['بيمينه', 'بشماله', 'وهو يمشي', 'بسرعة'], answer: 'بيمينه', objective: 1, topic: 'آداب الطعام' },
      { id: 'q4', text: 'يقول المسلم قبل أن يبدأ الطعام:', options: ['بسم الله', 'الحمد لله', 'سبحان الله', 'الله أكبر'], answer: 'بسم الله', objective: 1, topic: 'آداب الطعام' },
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
];

const MALE = ['محمد', 'عبدالرحمن', 'فيصل', 'سلطان', 'تركي', 'خالد', 'ناصر', 'بندر', 'ريان', 'يزيد', 'عمر', 'سعود', 'مشعل', 'نواف', 'عبدالعزيز', 'ماجد', 'راكان', 'زياد', 'حمد', 'إبراهيم', 'يوسف', 'أنس', 'مازن', 'هشام', 'عبدالله', 'سامي', 'وليد', 'معاذ', 'طلال', 'فارس'];
const FEMALE = ['نورة', 'سارة', 'لمى', 'جود', 'ريم', 'لطيفة', 'العنود', 'الجوهرة', 'مها', 'هند', 'دانة', 'رغد', 'فاطمة', 'حصة', 'ليان', 'تالا'];
const FAMILY = ['الغامدي', 'الزهراني', 'الحربي', 'باعشن', 'الجهني', 'الشمري', 'بخاري', 'العمري', 'القرني', 'المالكي', 'باناجة', 'الرشيدي', 'الحارثي', 'السلمي', 'الشهراني', 'العسيري', 'الدوسري', 'العتيبي', 'اللحياني', 'الثقفي'];

export interface WaGroupDef { key: string; name: string; grade: string; gradeNumber: number; size: number; kids: boolean; subjects: SubKey[] }
// Older groups first, so a younger sibling (KG, grade 2) can take an older learner's family line.
export const WAAD_GROUPS: WaGroupDef[] = [
  { key: 'G7US', name: 'Grade 7 – American pathway', grade: 'Grade 7', gradeNumber: 7, size: 6, kids: false, subjects: ['ENG', 'MATH', 'SCI', 'ARB', 'ISL', 'SOC'] },
  { key: 'G10UK', name: 'Year 11 – British pathway (IGCSE)', grade: 'Grade 10', gradeNumber: 10, size: 6, kids: false, subjects: ['ENG', 'MATH', 'IGCSE', 'ARB', 'ISL'] },
  { key: 'G11US', name: 'Grade 11 – American pathway (AP)', grade: 'Grade 11', gradeNumber: 11, size: 6, kids: false, subjects: ['ENG', 'MATH', 'AP', 'ARB', 'ISL'] },
  { key: 'G12', name: 'Grade 12', grade: 'Grade 12', gradeNumber: 12, size: 4, kids: false, subjects: ['ENG', 'MATH', 'SCI', 'ARB'] },
  { key: 'KG2', name: 'KG2', grade: 'KG2', gradeNumber: 0, size: 4, kids: true, subjects: ['ENG', 'ARB'] },
  { key: 'G2', name: 'Grade 2', grade: 'Grade 2', gradeNumber: 2, size: 4, kids: true, subjects: ['ENG', 'MATH', 'ARB', 'ISL'] },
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
    learningSettings: { pathwayMode: 'teacher_controlled' }, saPack: config, createdAt: created, updatedAt: created,
  });

  const curId = (k: string) => `CUR-WA-${k}`;
  for (const sub of WAAD_SUBJECTS) {
    const by = uid(`wa.${sub.teacher}`);
    add('Curriculum', curId(sub.key), {
      id: curId(sub.key), name: sub.name, institutionId: school, courseName: sub.name, type: sub.key === 'AP' ? 'AP' : sub.key === 'IGCSE' ? 'IGCSE' : sub.lang === 'ar' ? 'National' : 'American', level: sub.key === 'AP' ? 'Grade 11' : sub.key === 'IGCSE' ? 'Year 11' : 'KG–12',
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
        schoolStudentNumber: `WA${String(g.gradeNumber).padStart(2, '0')}${String(n).padStart(4, '0')}`, uiMode: g.kids ? 'kids' : 'standard', uiLanguage: g.subjects.includes('ENG') && !g.kids ? 'en' : 'ar', learningGoal: 'school',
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
    const CHATS: Record<'ar' | 'en', { title: string; turns: [string, string][] }[]> = {
      en: [
        { title: 'Help with the main idea', turns: [['How do I find the main idea of a paragraph?', 'Ask yourself: what is this paragraph mostly about? Read the first and last sentences again. What do you think?'], ['It is about why reading every day helps.', 'Exactly. Now find one sentence that supports that idea.']] },
        { title: 'Solving x + 9 = 4', turns: [['How do I solve x + 9 = 4?', 'What can you do to both sides to get x by itself?'], ['Subtract 9 from both sides, so x = -5.', 'Correct! Check it: -5 + 9 = 4.']] },
        { title: 'Chemical or physical change?', turns: [['Is melting ice a chemical change?', 'Think about it: is a new substance made when ice melts?'], ['No, it is still water.', 'Right, so melting is a physical change.']] },
      ],
      ar: [
        { title: 'الهمزة المتوسطة', turns: [['كيف أكتب الهمزة في كلمة سُئِل؟', 'انظر إلى حركة الهمزة وحركة ما قبلها، ثم اختر الأقوى. ما حركة الهمزة هنا؟'], ['الكسرة.', 'أحسنت، الكسرة أقوى الحركات، فتُكتب الهمزة على نبرة: سُئِل.']] },
        { title: 'أركان الإسلام', turns: [['ما أركان الإسلام؟', 'كم ركنًا تتذكر؟ ابدأ بالأول.'], ['الشهادتان، ثم الصلاة، ثم الزكاة، ثم الصوم، ثم الحج.', 'إجابة صحيحة، أحسنت.']] },
      ],
    };
    for (const r of roster) {
      const subjects = r.subjects.filter((k) => !r.kids || k === 'ENG' || k === 'ARB');
      const lessonsDone = Math.max(1, Math.round(r.ability * 3.4));
      for (const k of subjects) {
        const sub = WAAD_SUBJECTS.find((x) => x.key === k)!;
        for (let li = 0; li < Math.min(lessonsDone, sub.lessons.length); li++) {
          const lessonId = `${curId(k)}-L${li + 1}`;
          const recent = li === Math.min(lessonsDone, sub.lessons.length) - 1 && RL() < 0.45 + r.ability * 0.5;
          const when = recent ? at(int(0, 5), int(13, 19)) : at(52 - li * 12 - int(0, 5), int(13, 19));
          add('LessonProgress', `${r.id}:${lessonId}`, { studentId: r.id, institutionId: school, courseId: k, lessonId, status: 'completed', completedAt: when, createdAt: when, updatedAt: when });
          add('LearningEvent', `${r.id}:lesson:${lessonId}`, { id: `lev-${waOid(`lev:${r.id}:${lessonId}`)}`, institutionId: school, studentId: r.id, actorId: uid(r.key), type: 'lesson_completed', source: 'lesson', verified: true, conceptIds: [], subject: sub.name, topic: sub.lessons[li], refs: { courseId: k, lessonId }, durationMs: int(8, 25) * 60_000, at: when, recordedAt: when, objectiveIds: [], schemaVersion: 1 });
        }
      }
      const nChats = r.kids ? 1 : 1 + Math.round(r.ability * 1.5);
      for (let c = 0; c < nChats; c++) {
        const k = subjects[int(0, subjects.length - 1)]; const sub = WAAD_SUBJECTS.find((x) => x.key === k)!;
        const list = CHATS[sub.lang]; const chat = list[(c + r.n) % list.length];
        const start = at(c === 0 ? int(0, 5) : int(6, 50), int(15, 21)); const sid = `TS-${r.id}-${c + 1}`; const cid = `CLS-WA-${WAAD_GROUPS.find((g) => g.name === r.at)!.key}-${k}`;
        const msgs: Record<string, unknown>[] = []; let t0 = start.getTime();
        for (const [q, a] of chat.turns) { t0 += int(30, 120) * 1000; msgs.push({ role: 'user', text: q, timestamp: new Date(t0) }); t0 += int(4, 9) * 1000; msgs.push({ role: 'ai', text: a, timestamp: new Date(t0), meta: { intent: 'direct_model', version: 'deepseek', teachingMethod: 'socratic' } }); }
        const last = msgs[msgs.length - 1].timestamp as Date;
        add('TutorSession', sid, { id: sid, studentId: r.id, institutionId: school, title: chat.title, courseId: k, classId: cid, curriculumId: curId(k), teachingMethod: 'socratic', messageCount: msgs.length, mode: 'chat', lastMessageAt: last, origin: 'live', createdAt: start, updatedAt: last });
        msgs.forEach((m, mi) => add('TutorMessage', `${sid}:${mi}`, { id: `m-${waOid(`${sid}:${mi}`).slice(0, 12)}`, sessionId: sid, studentId: r.id, institutionId: school, ...m, createdAt: m.timestamp, updatedAt: m.timestamp }));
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
  return { docs, users, codes: [] };
}
