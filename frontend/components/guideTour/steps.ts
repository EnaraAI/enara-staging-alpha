// Guide accounts' guided tour (owner GO, 16 Dec 2026; switch LMS_GUIDE_TOUR, lms-test only; docs/lms/GUIDE_TOUR.md).
// Three accounts of the full-seed school (Nile Valley International School): a student, a teacher and an admin. Each gets a
// spotlight tour of every page and main button of its role's menu, in Egyptian Arabic (right to left) or in English: one language
// on screen at a time, chosen with the tour's ع / EN button (the student's own ع / EN button on Assignments moves it too).
// It is shown only when the signed-in email is one of GUIDE_EMAILS AND the server says the switch is on (GET /api/guide-tour).
//
// Rules for the steps (owner):
//   - every page in the role's menu has a step (backend/test/guideTour.test.ts reads the menus and checks it), in menu order;
//   - Next only moves to the step's page (the app's own 'enara-navigate' event) and spotlights something: the tour never presses
//     a button. Paid actions (a live call, Visualize, typing to the tutor, an AI draft, Explanation, the assistant) are pointed at
//     and explained in an amber "look only" bubble (warn), never pressed (PAID_ACTIONS); buttons that change data are never pointed
//     at (FORBIDDEN_TARGETS);
//   - a page this account's menu does not offer (a feature the school has off) is passed over (App puts the menu on <body>);
//   - a step whose element is not on the page shows its bubble over the page; nothing crashes.
// The tour keeps its place in localStorage (wrapped in try/catch), so it continues across page loads.

export const GUIDE_EMAILS = {
  student: 'guide.student@school.enara.app',
  teacher: 'guide.teacher@school.enara.app',
  admin: 'guide.admin@school.enara.app',
} as const;
export type GuideRole = keyof typeof GUIDE_EMAILS;
export type GuideLang = 'ar' | 'en';

export function guideRoleOf(email: string | null | undefined): GuideRole | null {
  const e = String(email ?? '').trim().toLowerCase();
  return (Object.keys(GUIDE_EMAILS) as GuideRole[]).find((r) => GUIDE_EMAILS[r] === e) ?? null;
}

/** One way to find an element: a CSS selector, optionally only the matches whose text matches. */
export type Target = { sel: string; text?: RegExp };
export type Step = {
  id: string;
  /** The main-app page the step lives on (sent as the app's own 'enara-navigate' event). */
  page: string;
  /** Short Egyptian Arabic text (عامية مصرية). */
  ar: string;
  /** The same meaning in plain English. */
  en: string;
  /** Tried in order; the first visible match is spotlit. None: the bubble sits over the page. */
  targets?: Target[];
  /** A "look only" bubble (amber): a paid action, pointed at and explained, never pressed. */
  warn?: boolean;
};

const tour = (name: string): Target => ({ sel: `[data-tour="${name}"]` });
const CONTENT = tour('guide-content');
const MENU = tour('guide-menu');
// At phone width the side menu is folded away; the menu button that opens it is shown instead.
const MENU_BUTTON = tour('guide-menu-button');

// ---------- what each page is, in both languages (staff texts; the teacher's own words where they differ)
type Text = { ar: string; en: string };
const PAGE: Record<string, Text> = {
  dashboard: { ar: 'دي لوحة المدرسة: عدد الطلبة، النشاط، الدرجات، واللي محتاج انتباهك النهارده. كله من شغل الطلبة الحقيقي.', en: 'This is the school dashboard: students, activity, scores and what needs your attention today, all from real student work.' },
  people: { ar: '«الحسابات»: هنا بتضيف مدرّسين وطلبة وموظفين، أو تبعت دعوة، أو ترفع ملف CSV فيه حسابات كتير مرة واحدة. الجولة بتشرح بس ومش بتضيف حد.', en: 'Accounts: add teachers, students and staff, send an invitation, or upload a CSV with many accounts at once. The tour only explains; it adds no one.' },
  students: { ar: 'دليل الطلبة: كل طالب في المدرسة وتقدّمه. تفتح ملف أي طالب بضغطة.', en: 'The student directory: every student in the school and their progress. Open any profile with one click.' },
  'parents-admin': { ar: 'أولياء الأمور: تشغّل أو تقفل دخول أولياء الأمور، وتختار النتايج توصلهم إمتى (بعد ما المدرّس يعتمدها)، وتطلّع أكواد الربط.', en: 'Parents: turn parent access on or off, choose when results reach parents (after the teacher releases them), and make link codes.' },
  'bus-admin': { ar: 'الباصات: مشرفين الباص، والخطوط، وخريطة الباص المباشرة اللي أولياء الأمور بيشوفوها.', en: 'Buses: bus supervisors, routes, and the live bus map parents see.' },
  'age-bands': { ar: 'الفئات العمرية: تحدّد سن الأطفال والمراهقين والكبار، والمدرّس الذكي بيغيّر أسلوبه مع كل فئة.', en: 'Age bands: set the ages for children, teens and adults; the AI tutor adapts its style to each band.' },
  accessibility: { ar: 'إمكانية الوصول: إنت أو المدرّس بتختاروا لكل طالب أو فصل حجم الخط، والتباين العالي، والترجمة في الحصة المباشرة، والكتابة بدل الكلام. الطالب بيشوفها شغّالة ومقفولة.', en: 'Accessibility: you or the teacher choose, per student or class, larger text, high contrast, captions in the live lesson, and typing instead of speaking. The student sees them switched on and locked.' },
  teaching: { ar: '«الفصول»: لوحة التدريس لكل فصول المدرسة: الطلبة، مين محتاج متابعة، والمواعيد.', en: 'Classes: the teaching dashboard for every class in the school: students, who needs support, and due dates.' },
  curriculum: { ar: 'المنهج: الكورسات والوحدات والدروس. المدرّس الذكي بيشرح من نفس الدروس دي.', en: 'Curriculum: courses, units and lessons. The AI tutor teaches from these same lessons.' },
  'lesson-planner': { ar: 'تحضير الدروس: تحضّر خطة الدرس وتحفظ نسخها. زرار المسودة بالذكاء الاصطناعي بيستهلك رصيد، والجولة مش بتدوس عليه.', en: 'Lesson planner: write lesson plans and keep their versions. Its AI draft button uses credit, so the tour never presses it.' },
  documents: { ar: 'الملفات: ترفع مواد التدريس، وبعد ما تتراجع المدرّس الذكي يقدر يشرح منها ويستشهد بيها.', en: 'Documents: upload teaching materials; once checked, the AI tutor can teach from them and quote them.' },
  'assessment-builder': { ar: '«إنشاء»: هنا بتعمل اختبار جديد وتكتب أسئلته. مفيش حاجة بتوصل للطلبة غير لما تنشر الاختبار وتدّيه لفصل.', en: 'Create: make a new assessment and write its questions. Nothing reaches students until you publish it and assign it to a class.' },
  assignments: { ar: '«مراجعة»: كل الاختبارات اللي اتعملت. تفتح أي واحد تراجعه أو تعدّله أو تشوف نتايجه.', en: 'Review: every assessment made so far. Open one to check it, edit it or see its results.' },
  'class-assignments': { ar: '«تكليف»: تدّي اختبار منشور لفصل: المواعيد، عدد المحاولات، التسليم المتأخر، والمدرّس الذكي يساعد قد إيه وقت الاختبار. وفيه حماية من الغش: قفل جوّه المنصّة، امتحان مقفول بـ Safe Exam Browser، وترتيب أسئلة مختلف لكل طالب.', en: 'Assign: give a published assessment to a class: dates, attempts, late work and how much the AI tutor may help meanwhile. It also has anti-cheating: an in-platform lock, a locked exam in Safe Exam Browser, and a different question order for each student.' },
  grading: { ar: 'التصحيح: إنارة بتصحّح كل إجابة وبتوريك الدرجة والسبب. إنت بتراجع، وتغيّر الدرجة لو عايز، وبعدين تعتمد النتيجة علشان توصل للطالب.', en: 'Grading: ENARA marks each answer and shows the score and the reason. You check it, change the grade if you want, then release the result to the student.' },
  'question-bank': { ar: 'بنك الأسئلة: كل الأسئلة اللي اتكتبت قبل كده. تدوّر فيها وتستخدمها تاني في اختبار جديد.', en: 'Question bank: every question written before. Search it and reuse questions in a new assessment.' },
  'exam-integrity': { ar: 'سلامة الاختبارات: علامات غش محتملة (نسخ، إجابات شبه بعض، جهازين في نفس الوقت). دي علامات تراجعها بنفسك، مش عقاب.', en: 'Exam integrity: possible cheating flags (copying, near-identical answers, two devices at once). They are flags for you to check, never a penalty.' },
  'school-insights': { ar: 'تقارير المدرسة: التعلّم على مستوى المدرسة كلها، من الأدلة المسجّلة.', en: 'School insights: learning across the whole school, from recorded evidence.' },
  'class-insights': { ar: 'تقارير الفصل: كل طالب واقف فين في كل هدف، والأخطاء المشتركة، واقتراحات تساعدهم.', en: 'Class insights: where each student stands on each objective, common mistakes and suggestions to help them.' },
  'course-intelligence': { ar: 'تقارير الكورسات: لكل كورس نسبة الإنجاز، وأسئلة الطلبة للمدرّس الذكي، وأكتر حاجة بيسألوا عنها.', en: 'Course intelligence: per course, completion, students\' questions to the AI tutor and what they ask most.' },
  outcomes: { ar: 'نواتج التعلّم: مستوى الطلبة في كل ناتج (زي مستويات الإنجليزي A1 و A2).', en: 'Outcomes: students\' levels on each learning outcome (such as English levels A1 and A2).' },
  'learning-objectives': { ar: 'الأهداف: إيه اللي الطالب لازم يعرف يعمله. الأهداف المعتمدة بتوجّه المدرّس الذكي والتقارير.', en: 'Objectives: what students should be able to do. Approved objectives guide the AI tutor and the reports.' },
  'institution-analytics': { ar: 'الحوكمة: أهم أرقام المدرسة في صفحة واحدة للقراءة بس.', en: 'Governance: the school\'s key figures on one read-only page.' },
  engagement: { ar: 'البحث والتحليلات: تحليل أعمق للتفاعل والتعلّم، بالفصل وبالطالب.', en: 'Research and insights: deeper analysis of engagement and learning, by class and by student.' },
  'learning-events': { ar: 'سجل التعلّم: كل حدث اتسجّل (درس خلص، اختبار اتسلّم، سؤال للمدرّس الذكي) بالوقت بتاعه.', en: 'Learning events: every recorded event (a lesson finished, a test handed in, a question to the tutor) with its time.' },
  'live-avatars': { ar: 'الأفاتار المباشر: تختار شكل المدرّس الذكي في الحصص المباشرة، للمدرسة كلها ولكل كورس. الجولة مش بتبدأ أي مكالمة.', en: 'Live avatar control: choose the face of the live AI tutor, for the school and per course. The tour never starts a call.' },
  'ai-chat': { ar: '«اسأل إنارة»: تسأل عن فصولك أو عن المنصّة. كل سؤال بيستهلك رصيد، فالجولة مش بتكتب حاجة.', en: 'Ask Enara: ask about your classes or the platform. Each question uses credit, so the tour types nothing.' },
  'avatar-characters': { ar: 'الشخصيات: شخصيات الأفاتار بتاعة المدرسة. عمل شخصية جديدة بيستهلك رصيد، والجولة مش بتعمله.', en: 'Characters: the school\'s avatar characters. Making a new one uses credit; the tour never does.' },
  credits: { ar: 'رصيد الذكاء الاصطناعي: المدرسة استهلكت قد إيه، بالأداة وعلى مدار الوقت.', en: 'AI credits: how much AI the school has used, by tool and over time.' },
  usage: { ar: 'الاستخدام: الاستخدام المقاس لكل أداة مقارنةً بباقة المدرسة.', en: 'Usage: measured use of each tool, against the school\'s plan.' },
  savings: { ar: 'التوفير: الوقت والفلوس اللي إنارة وفّرتها على المدرسة.', en: 'Savings: the time and money ENARA has saved the school.' },
  lms: { ar: 'ربط Moodle: اتصال المدرسة بـ Moodle. الطلبة بيدخلوا من Moodle، ودرجاتهم بتتبعت لدفتر درجات Moodle، وهنا بتشوف الدرجات اللي مستنية واللي اتبعتت.', en: 'LMS connections: the school\'s link to Moodle. Students come in from Moodle, their grades go to the Moodle gradebook, and here you see the grades waiting and sent.' },
  'lms-status': { ar: 'حالة الربط: كل خطوة في ربط Moodle خلصت ولا لسه، وإيه الناقص.', en: 'LMS connection status: which steps of the Moodle connection are done and what is still missing.' },
};
const TEACHER_PAGE: Record<string, Text> = {
  teaching: { ar: 'دي لوحة التدريس بتاعتك: فصولك، مين محتاج متابعة، وإيه اللي معاده قرّب. افتح أي طالب تشوف ملفه وإزاي المدرّس الذكي بيذاكر معاه.', en: 'Your teaching dashboard: your classes, who needs support and what is due soon. Open any student to see their profile and how the AI tutor teaches them.' },
  'parents-admin': { ar: 'أولياء الأمور: تطلّع ورقة أكواد لفصلك علشان كل ولي أمر يربط حسابه بابنه، وتشوف مين اتربط.', en: 'Parents: print a code sheet for your class so each parent can link to their child, and see who has linked.' },
};

const pageStep = (role: 'teacher' | 'admin', page: string): Step => ({ id: `${role[0]}-${page}`, page, ...((role === 'teacher' && TEACHER_PAGE[page]) || PAGE[page]), targets: [CONTENT] });

const END: Text = {
  ar: 'كده خلصنا الجولة! تقدر تعيدها في أي وقت من زرار «ابدأ الجولة» اللي تحت، أو من زرار الجولة في القائمة.',
  en: 'That\'s the tour! Start it again any time with the «Start the tour» button at the bottom, or the tour button in the menu.',
};
const MENU_TEXT: Text = {
  ar: 'دي القائمة: منها بتوصل لكل صفحة. لما تدوس «التالي» الجولة هتفتحلك كل صفحة لوحدها.',
  en: 'This is the menu: it takes you to every page. When you press Next, the tour opens each page for you.',
};
const welcome = (who: Text): Text => ({
  ar: `أهلاً بيك في إنارة! ${who.ar} دوس «التالي» علشان نكمّل، أو «تخطّي» لو عايز تقفلها. وزرار EN بيحوّل الكلام للإنجليزي.`,
  en: `Welcome to ENARA! ${who.en} Press Next to go on, or Skip to close it. The ع button switches the text to Arabic.`,
});

// ---------- student: Home (Today, Study plan) · My courses (tutor, live lesson) · Assignments · Progress (My progress, Results) · account
export const STUDENT_STEPS: Step[] = [
  { id: 's-welcome', page: 'dashboard', ...welcome({ ar: 'الجولة دي هتوريك كل صفحة وكل زرار عندك، خطوة خطوة.', en: 'This tour shows you every page and button you have, step by step.' }) },
  { id: 's-menu', page: 'dashboard', ...MENU_TEXT, targets: [MENU, MENU_BUTTON] },
  { id: 's-dashboard', page: 'dashboard', ar: 'دي الصفحة الرئيسية: هتلاقي فيها الدرس الجاي، والواجبات اللي معادها قرّب، والخطوات اللي إنارة بتقترحها عليك على حسب شغلك إنت.', en: 'This is your home page: your next lesson, work that is due soon, and next steps ENARA suggests from your own work.', targets: [CONTENT] },
  { id: 's-courses', page: 'courses', ar: 'هنا «دروسي»: الكورسات والدروس بتاعتك. جنب كل درس فيه مدرّس ذكي بيشرحلك خطوة خطوة وعلى قدّك.', en: 'My learning: your courses and lessons. Beside every lesson there is an AI tutor that explains step by step, at your pace.', targets: [CONTENT] },
  { id: 's-tutor', page: 'courses', warn: true, ar: 'لما تفتح أي درس، هتلاقي جنبه خانة تكتب فيها للمدرّس الذكي وتسأله أي سؤال. أول ما تبعت رسالة بتستهلك رصيد، فالجولة مش بتكتب حاجة.', en: 'When you open a lesson, there is a box beside it to write to the AI tutor and ask anything. Sending a message uses credit, so the tour types nothing.', targets: [tour('guide-tutor-input'), tour('tutor'), CONTENT] },
  { id: 's-live', page: 'courses', warn: true, ar: 'وفي نفس المكان زرار «Live AI Tutor»: حصة مباشرة بالصوت والصورة مع المدرّس الذكي. بتستهلك رصيد، فالجولة بتشرحها بس ومش بتبدأ مكالمة.', en: 'In the same place, the Live AI Tutor button starts a live voice and video lesson with the AI tutor. It uses credit, so the tour only explains it and never starts a call.', targets: [tour('guide-live'), CONTENT] },
  { id: 's-visualize', page: 'courses', warn: true, ar: 'وزرار «Visualize» بيرسم الفكرة في صورة توضيحية. ده كمان بيستهلك رصيد، والجولة مش بتدوس عليه.', en: 'The Visualize button draws the idea as a picture. It uses credit too, so the tour never presses it.', targets: [tour('guide-visualize'), CONTENT] },
  { id: 's-assignments-student', page: 'assignments-student', ar: 'هنا الواجبات والاختبارات بتاعتك ومعاد تسليم كل واحد. وإنت بتحل، المدرّس الذكي بيديك تلميحات بس، مش الإجابة. وزرار ع / EN اللي فوق بيغيّر لغة الاختبار.', en: 'Your assignments and tests, each with its due date. While you work, the AI tutor gives hints only, not answers. The ع / EN button at the top changes the test\'s language.', targets: [CONTENT] },
  { id: 's-results', page: 'results', ar: 'هنا نتايجك: الدرجة وتعليق المدرّس بعد ما يعتمد النتيجة، وإيه اللي جاوبته صح وإيه اللي محتاج تراجعه.', en: 'Your results: your score and your teacher\'s feedback once the result is released, what you got right and what to review.', targets: [CONTENT] },
  { id: 's-explain', page: 'results', warn: true, ar: 'وده زرار «Explanation»: بيشرحلك الإجابة الصح وليه إجابتك كانت غلط. بيستخدم الذكاء الاصطناعي، فالجولة مش بتدوس عليه.', en: 'This is the Explanation button: it explains the right answer and why yours was wrong. It uses AI, so the tour never presses it.', targets: [tour('guide-explain'), CONTENT] },
  { id: 's-progress', page: 'progress', ar: '«تقدّمي»: كل مهارة إنت وصلت فيها لفين، وإيه الخطوة الجاية.', en: 'My progress: how far you are on each skill, and what to do next.', targets: [CONTENT] },
  { id: 's-study-plan', page: 'study-plan', ar: 'خطة المذاكرة: تذاكر إيه وإمتى، ومراجعات صغيرة في معادها علشان متنساش.', en: 'Study plan: what to practise and when, with short reviews on time so you don\'t forget.', targets: [CONTENT] },
  { id: 's-account', page: 'dashboard', ar: 'ومن هنا حسابك: تغيّر صورتك أو تسجّل خروج.', en: 'And this is your account: change your photo or sign out.', targets: [tour('guide-account')] },
  { id: 's-end', page: 'dashboard', ...END, targets: [tour('tour-button')] },
];

// ---------- teacher: Today · Classes (insights, objectives, outcomes, parents) · Assessments (create, review, assign, bank,
// integrity) · Grading · Lesson plans (planner, curriculum) · Content · Ask Enara · account
const TEACHER_PAGES = ['teaching', 'class-insights', 'learning-objectives', 'outcomes', 'parents-admin', 'accessibility', 'assessment-builder', 'assignments', 'class-assignments', 'question-bank', 'exam-integrity', 'grading', 'lesson-planner', 'curriculum', 'documents', 'ai-chat'];
export const TEACHER_STEPS: Step[] = [
  { id: 't-welcome', page: 'teaching', ...welcome({ ar: 'الجولة دي هتوريك كل صفحة وكل زرار عندك كمدرّس، خطوة خطوة.', en: 'This tour shows you every page and button you have as a teacher, step by step.' }) },
  { id: 't-menu', page: 'teaching', ...MENU_TEXT, targets: [MENU, MENU_BUTTON] },
  ...TEACHER_PAGES.flatMap((p): Step[] => {
    const s = pageStep('teacher', p);
    if (p !== 'assessment-builder') return [s];
    return [s,
      { id: 't-new-assessment', page: p, ar: 'زرار «New assessment» بيفتحلك اختبار جديد فاضي تكتب فيه أسئلتك.', en: 'The New assessment button opens a new, empty assessment for your questions.', targets: [tour('guide-new-assessment'), CONTENT] },
      { id: 't-ai-draft', page: p, warn: true, ar: 'وزرار «Draft with AI» بيكتبلك مسودة أسئلة بالذكاء الاصطناعي وإنت تراجعها. بيستهلك رصيد، فالجولة بتشاور عليه بس.', en: 'The Draft with AI button writes draft questions with AI for you to check. It uses credit, so the tour only points at it.', targets: [tour('guide-ai-draft'), CONTENT] },
    ];
  }),
  { id: 't-account', page: 'teaching', ar: 'ومن هنا حسابك: تسجيل الخروج.', en: 'And this is your account: sign out from here.', targets: [tour('guide-account')] },
  { id: 't-end', page: 'teaching', ...END, targets: [tour('tour-button')] },
];

// ---------- admin: Overview · People · Classes & courses · Assessments · Insights · AI tutor · Settings (Moodle) · account
const ADMIN_PAGES = [
  'dashboard',
  'people', 'students', 'parents-admin', 'bus-admin', 'age-bands', 'accessibility',
  'teaching', 'curriculum', 'lesson-planner', 'documents',
  'assessment-builder', 'assignments', 'class-assignments', 'grading', 'question-bank', 'exam-integrity',
  'school-insights', 'class-insights', 'course-intelligence', 'outcomes', 'learning-objectives', 'institution-analytics', 'engagement', 'learning-events',
  'live-avatars', 'ai-chat', 'avatar-characters', 'credits', 'usage', 'savings',
  'lms', 'lms-status',
];
export const ADMIN_STEPS: Step[] = [
  { id: 'a-welcome', page: 'dashboard', ...welcome({ ar: 'الجولة دي هتوريك كل صفحة وكل زرار عندك كمدير للمدرسة، خطوة خطوة.', en: 'This tour shows you every page and button you have as the school admin, step by step.' }) },
  { id: 'a-menu', page: 'dashboard', ...MENU_TEXT, targets: [MENU, MENU_BUTTON] },
  ...ADMIN_PAGES.flatMap((p): Step[] => {
    const s = pageStep('admin', p);
    if (p === 'dashboard') return [s, { id: 'a-assistant', page: p, warn: true, ar: 'وده المساعد: تسأله عن بيانات مدرستك من أي صفحة. كل سؤال بيستهلك رصيد، فالجولة مش بتفتحه.', en: 'This is the assistant: ask it about your school\'s data from any page. Each question uses credit, so the tour never opens it.', targets: [tour('assistant'), CONTENT] }];
    if (p === 'assessment-builder') return [s, { id: 'a-ai-draft', page: p, warn: true, ar: 'زرار «Draft with AI» بيكتب مسودة أسئلة بالذكاء الاصطناعي. بيستهلك رصيد، فالجولة بتشاور عليه بس.', en: 'The Draft with AI button writes draft questions with AI. It uses credit, so the tour only points at it.', targets: [tour('guide-ai-draft'), CONTENT] }];
    return [s];
  }),
  { id: 'a-account', page: 'dashboard', ar: 'ومن هنا حسابك: تسجيل الخروج.', en: 'And this is your account: sign out from here.', targets: [tour('guide-account')] },
  { id: 'a-end', page: 'dashboard', ...END, targets: [tour('tour-button')] },
];

export const STEPS: Record<GuideRole, Step[]> = { student: STUDENT_STEPS, teacher: TEACHER_STEPS, admin: ADMIN_STEPS };

/** Menu pages a role's tour leaves out on purpose, and why (the unit test accepts only these). */
export const NOT_IN_TOUR: Record<GuideRole, Record<string, string>> = {
  student: { assessments: 'the old assessments list, shown only to a student who still has old-style assessments; class assignments replace it' },
  teacher: { saudi: 'Saudi schools only; it has its own tour (docs/saudi/SA_DEMO_TOUR.md)' },
  admin: { saudi: 'Saudi schools only; it has its own tour (docs/saudi/SA_DEMO_TOUR.md)' },
};

/** Paid actions: the tour may point at them only in a "look only" (warn) bubble, and never presses anything. */
export const PAID_ACTIONS: RegExp[] = [/guide-live/, /guide-visualize/, /guide-tutor-input/, /guide-ai-draft/, /guide-explain/, /"assistant"/, /"tutor"/];
/** Never pointed at: buttons that change data or end the session (the tour also never clicks: GuideTour.tsx has no click()). */
export const FORBIDDEN_TARGETS: RegExp[] = [
  /sign.?out|logout/i, /delete|remove/i, /publish|release/i, /submit/i, /import/i, /save/i, /approve/i, /regenerate/i, /textarea/i, /input(?!")/i, /sa-/,
];

// ---------- the place in the tour and the language, kept per browser (localStorage)
export const STORAGE_KEY = 'enara_guide_tour_v1';
export const LANG_KEY = 'enara_guide_tour_lang';
/** The app's ع / EN buttons say the new language with this event (detail: 'ar' | 'en'); the tour follows it. */
export const UI_LANG_EVENT = 'enara:ui-lang';
export type RoleState = { i: number; open: boolean; offered: boolean };
type Stored = Partial<Record<GuideRole, RoleState>> & { hidden?: boolean };

function readAll(): Stored {
  try {
    const v = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    return v && typeof v === 'object' ? (v as Stored) : {};
  } catch { return {}; }
}
export function loadState(role: GuideRole): RoleState {
  const v = readAll()[role];
  const n = STEPS[role].length;
  return v && Number.isInteger(v.i) ? { i: Math.min(Math.max(0, v.i), n - 1), open: !!v.open, offered: !!v.offered } : { i: 0, open: false, offered: false };
}
export function saveState(role: GuideRole, s: RoleState): void {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...readAll(), [role]: s })); } catch { /* storage unavailable */ }
}
/** Set by other E2E scenarios that sign in as a guide account, so the tour stays out of their way (no auto-start, no button). */
export function tourHidden(): boolean { return readAll().hidden === true; }
export function loadLang(): GuideLang {
  try { return localStorage.getItem(LANG_KEY) === 'en' ? 'en' : 'ar'; } catch { return 'ar'; }
}
export function saveLang(l: GuideLang): void { try { localStorage.setItem(LANG_KEY, l); } catch { /* storage unavailable */ } }

// ---------- whether the guide tour is on for this session (the product tour hands over to it) and open
let enabled = false;
let active = false;
export const GUIDE_START_EVENT = 'enara:start-guide-tour';
export const guideTourEnabled = () => enabled;
export const setGuideTourEnabled = (v: boolean) => { enabled = v; };
export const guideTourActive = () => active;
export const setGuideTourActive = (v: boolean) => { active = v; };
export const startGuideTour = () => window.dispatchEvent(new Event(GUIDE_START_EVENT));

// ---------- the menu the app offers (App.tsx puts it on <body data-enara-menu>)
/** False only when the app has said which pages its menu offers and this page is not one of them. */
export function pageOffered(page: string, menu: string | null | undefined): boolean {
  const pages = String(menu ?? '').split(/\s+/).filter(Boolean);
  return !pages.length || pages.includes(page);
}

// ---------- finding a step's element
const isVisible = (el: Element | null): el is HTMLElement => {
  if (!el || !(el as HTMLElement).getBoundingClientRect) return false;
  const r = (el as HTMLElement).getBoundingClientRect();
  // Off to the side (a closed phone menu) does not count; below the fold does (it is scrolled into view).
  return r.width > 0 && r.height > 0 && r.right > 0 && r.left < window.innerWidth;
};
/** The first visible element for the targets, or null. Never throws. */
export function findFirst(targets: Target[] | undefined, root: ParentNode = document): HTMLElement | null {
  if (!targets) return null;
  for (const t of targets) {
    try {
      for (const el of Array.from(root.querySelectorAll(t.sel))) {
        if (t.text && !t.text.test(el.textContent || '')) continue;
        if (isVisible(el)) return el;
      }
    } catch { /* a bad selector never breaks the page */ }
  }
  return null;
}
