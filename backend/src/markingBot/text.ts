// Marking bot: what the bot says (simple Modern Standard Arabic, for teachers in Egypt and Saudi Arabia). Kept apart so an English
// version can be added later.
import type { Button, ClassRec, ExamRec, MarkOutcome, ResultRec } from './types';

export const B = {
  exam: { id: 'm:exam', label: '📝 امتحان جديد' },
  cls: { id: 'm:class', label: '👥 فصل جديد' },
  close: { id: 'm:close', label: '✅ إغلاق الامتحان' },
  sheet: { id: 'm:sheet', label: '📊 كشف الدرجات' },
  student: { id: 'm:student', label: '🧑‍🎓 درجات طالب' },
  exams: { id: 'm:exams', label: '🗂 امتحاناتي' },
  skip: { id: 'skip', label: 'تخطٍّ' },
  cancel: { id: 'cancel', label: 'إلغاء' },
  drop: { id: 'drop', label: 'تجاهل هذه الورقة' },
  quickNew: { id: 'q:new', label: '❓ سؤال جديد' },
} satisfies Record<string, Button>;

export const KINDS: { id: string; label: string; kind: ExamRec['kind']; lang: ExamRec['lang'] }[] = [
  { id: 'k:essay:ar', label: 'تعبير / مقال عربي', kind: 'essay', lang: 'ar' },
  { id: 'k:short_answer:ar', label: 'أسئلة إجابة قصيرة (عربي)', kind: 'short_answer', lang: 'ar' },
  { id: 'k:essay:en', label: 'English essay', kind: 'essay', lang: 'en' },
  { id: 'k:short_answer:en', label: 'English short answer', kind: 'short_answer', lang: 'en' },
];

export const kindLabel = (e: Pick<ExamRec, 'kind' | 'lang'>) => KINDS.find((k) => k.kind === e.kind && k.lang === e.lang)?.label ?? '';
export const examLine = (e: ExamRec, c?: ClassRec | null) => `📝 ${e.name}${c ? ` · ${c.name}` : ''}`;

export const T = {
  welcome: (free: number) => [
    'أهلًا بك في مصحِّح إنارا 👋',
    'أصحّح أوراق امتحانات طلابك بمُصحِّح إنارا «مشكاة» في ثوانٍ.',
    '',
    '⚡ تصحيح سريع: أرسل الورقة (نصًّا أو ملف PDF أو Word) وفي أولها «السؤال: ...» ثم الإجابة، وتصلك الدرجة فورًا.',
    '📝 للتنظيم: افتح فصلًا وامتحانًا باسمه لتُحفظ الدرجات لكل طالب ويصلك كشف Excel.',
    '',
    `أول ${free} ورقة مجانًا.`,
  ].join('\n'),
  help: [
    'كيف أستخدم المصحِّح؟',
    '• ⚡ تصحيح سريع: أرسل الورقة وفي أولها «السؤال: ...» ثم الإجابة. يبقى السؤال محفوظًا للأوراق التالية حتى ترسل سؤالًا جديدًا.',
    '• «فصل جديد»: اسم الفصل ثم أسماء الطلاب، كل اسم في سطر.',
    '• «امتحان جديد»: الفصل ونوع السؤال واسم الامتحان والسؤال والإجابة النموذجية.',
    '• كل ورقة ترسلها تذهب للامتحان المفتوح فقط، ويظهر اسمه أعلى كل نتيجة.',
    '• اكتب في أول سطر من الورقة: الاسم: ... أو رقم: ... (أو سمِّ الملف باسم الطالب).',
    '• أكثر من ورقة في ملف واحد؟ افصل بينها بسطر -----',
    '• «إغلاق الامتحان» يرسل لك كشف الدرجات Excel.',
  ].join('\n'),
  askClassName: 'ما اسم الفصل؟ (مثلًا: ٢/٣ متوسط)',
  askRoster: (name: string) => `أرسل أسماء طلاب «${name}»، كل اسم في سطر. سيأخذ كل طالب رقمًا ثابتًا حسب ترتيبه.`,
  rosterEmpty: 'لم أجد أسماء. أرسل كل اسم في سطر.',
  classSaved: (c: ClassRec) => `تم حفظ «${c.name}»: ${c.students.length} طالبًا.\n${c.students.slice(0, 40).map((s) => `${s.no}. ${s.name}`).join('\n')}`,
  needClass: 'أرسل قائمة الفصل أولًا.',
  pickClass: 'لأي فصل هذا الامتحان؟',
  pickKind: 'ما نوع السؤال؟',
  askExamName: 'ما اسم الامتحان؟ (مثلًا: تعبير شهر نوفمبر)',
  askQuestion: 'أرسل نص السؤال كما كُتب للطلاب.',
  askModel: 'أرسل الإجابة النموذجية أو نقاطها، أو اضغط «تخطٍّ».',
  examOpened: (e: ExamRec, c: ClassRec, closed?: ExamRec | null) => [
    closed ? `أغلقت «${closed.name}».` : '',
    `✅ الامتحان المفتوح الآن: ${e.name} · ${c.name} (${kindLabel(e)})`,
    'أرسل الأوراق الآن. كل ورقة ستُسجَّل لهذا الامتحان فقط حتى تغلقه أو تفتح غيره.',
    'اكتب في أول سطر: الاسم: ... أو رقم: ...',
  ].filter(Boolean).join('\n'),
  noOpenExam: 'لا يوجد امتحان مفتوح. افتح امتحانًا أولًا ثم أرسل الأوراق.',
  quickName: '⚡ تصحيح سريع',
  quickAskQuestion: 'ما السؤال الذي أجاب عنه الطلاب؟ أرسل نصه مرة واحدة، وسأصحح عليه هذه الورقة والأوراق التالية.',
  quickQuestionSaved: 'تمام، حفظت السؤال. أرسل الآن أوراق الطلاب.',
  quickHow: 'أرسل الورقة وفي أولها «السؤال: ...» ثم الإجابة، أو افتح امتحانًا من «امتحان جديد».',
  photoSoon: 'تصحيح صور الأوراق المكتوبة بخط اليد قادم قريبًا. الآن أرسل الإجابة نصًّا، أو ملف PDF أو Word.',
  fileType: 'أقرأ الآن ملفات PDF وWord (.docx) والنص (.txt) فقط.',
  fileBig: 'الملف أكبر من ٥ ميجابايت. أرسل ملفًا أصغر.',
  fileNoText: 'لم أجد نصًّا في الملف (يبدو أنه صورة). تصحيح الصور قادم قريبًا؛ أرسل الإجابة نصًّا الآن.',
  notAPaper: 'إن كانت هذه ورقة طالب فاكتب في أول سطر: الاسم: ... أو رقم: ... ثم الإجابة.',
  emptyPaper: 'الورقة فارغة، لم أصححها.',
  whose: (hint: string, preview: string) => `لمن هذه الورقة؟${hint ? ` (مكتوب: ${hint})` : ''}\n«${preview}»\nاختر الطالب أو اكتب رقمه.`,
  notInList: 'هذا الرقم أو الاسم ليس في قائمة الفصل. اختر من القائمة أو اكتب الرقم.',
  dropped: 'تجاهلت الورقة.',
  // Mishkat waking (owner, 19 Dec 2026): never "try again"; the papers are queued and their marks follow by themselves.
  queued: (n: number) => (n === 1 ? '⏳ جاري تصحيح الورقة، وسأرسل الدرجة هنا فور جاهزيتها.' : `⏳ جاري تصحيح ${n} أوراق، وسأرسل كل درجة هنا فور جاهزيتها.`),
  queueGaveUp: (who: string) => `لم أتمكن من تصحيح ورقة ${who} خلال يوم كامل، فلم أضع لها درجة. صحّحها بنفسك.`,
  failed: 'عذرًا، لم أستطع التعامل مع هذه الرسالة.',
  cap: (free: number, url: string) => `انتهت أوراقك المجانية (${free}). أنشئ حسابك المجاني على إنارا لتكمل وتحتفظ بكل النتائج: ${url}`,
  closed: (e: ExamRec, done: number, total: number, avg: string, review: number) =>
    `✅ أُغلق «${e.name}». صُحِّحت ${done} من ${total} ورقة، المتوسط ${avg}${review ? `، و${review} ورقة تحتاج تصحيحك` : ''}. كشف الدرجات مرفق.`,
  sheetCaption: (e: ExamRec, done: number, total: number) => `كشف «${e.name}»: ${done} من ${total} طالبًا.`,
  noExams: 'لا توجد امتحانات بعد.',
  pickExam: 'أي امتحان؟',
  pickStudentClass: 'طالب من أي فصل؟',
  askStudent: 'اكتب اسم الطالب أو رقمه.',
  noHistory: (name: string) => `لا توجد درجات لـ ${name} بعد.`,
  cancelled: 'تم الإلغاء.',
  unknown: 'لم أفهم. اختر من الأزرار، أو أرسل /help.',
};

const FLAG_TEXT: Record<string, string> = {
  low_confidence: 'المصحِّح غير متأكد',
  unreadable: 'معيار لم يُقرأ',
  long_essay: 'المقال أطول من ٢٥٠ كلمة، ومشكاة لا يصحح المقالات الطويلة بدقة بعد',
  integrity: 'في الإجابة كلام موجّه للمصحِّح',
};

const heldLines = (reasons: string[]) => [`⏸️ لم أضع درجة لهذه الورقة: ${reasons.map((f) => FLAG_TEXT[f] ?? f).join('، ')}.`, 'تحتاج تصحيحك.'];

export function resultText(e: ExamRec, c: ClassRec | null, r: ResultRec, replaced: boolean): string {
  if (r.held) return [examLine(e, c), `👤 ${r.studentNo}. ${r.studentName}`, ...heldLines(r.flagReasons)].join('\n');
  return [
    examLine(e, c),
    `👤 ${r.studentNo}. ${r.studentName}`,
    `الدرجة: ${r.points} من ${r.max}${replaced ? ' (بدلًا من درجته السابقة في هذا الامتحان)' : ''}`,
    ...r.criteria.map((x) => `• ${x.title}: ${x.points}/${x.max}${x.reason ? ` · ${x.reason}` : ''}`),
    '• الإملاء وعلامات الترقيم: يقدّرها المعلم',
    r.flagged ? `⚠️ تحتاج مراجعتك: ${r.flagReasons.map((f) => FLAG_TEXT[f] ?? f).join('، ')}` : '',
  ].filter(Boolean).join('\n');
}

export function historyText(name: string, rows: { exam: ExamRec; r: ResultRec }[]): string {
  return [`🧑‍🎓 ${name}`, ...rows.map(({ exam, r }) => `• ${exam.name} (${exam.date}): ${r.held ? 'تحتاج تصحيحك' : `${r.points}/${r.max}${r.flagged ? ' ⚠️' : ''}`}`)].join('\n');
}

export function quickResultText(question: string, name: string, m: Extract<MarkOutcome, { status: 'ok' }>): string {
  const head = [`${T.quickName}${name ? ` · 👤 ${name}` : ''}`, `السؤال: ${question.length > 80 ? `${question.slice(0, 80)}…` : question}`];
  if (m.held) return [...head, ...heldLines(m.flagReasons)].join('\n');
  return [
    ...head,
    `الدرجة: ${m.points} من ${m.max}`,
    ...m.criteria.map((x) => `• ${x.title}: ${x.points}/${x.max}${x.reason ? ` · ${x.reason}` : ''}`),
    '• الإملاء وعلامات الترقيم: يقدّرها المعلم',
    m.flagged ? `⚠️ تحتاج مراجعتك: ${m.flagReasons.map((f) => FLAG_TEXT[f] ?? f).join('، ')}` : '',
  ].filter(Boolean).join('\n');
}
