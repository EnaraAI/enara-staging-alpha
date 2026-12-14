// The words of the "Exam integrity" page (pages/teaching/ExamIntegrityPage.tsx; docs/lms/ANTI_CHEAT.md): fusha Arabic (right to
// left) and English. Numbers stay Western digits in both, as on the student pages (services/studentTestText.ts). Counted nouns in
// Arabic agree with the number (1, 2, 3-10, 11+); most facts are "label: number" so the noun never has to agree.

export type IntegrityLang = 'ar' | 'en';

type Case = 'nom' | 'gen';
function countAr(n: number, f: { one: string; two: { nom: string; gen: string }; few: string; many: string }, c: Case = 'gen'): string {
  if (n === 1) return f.one;
  if (n === 2) return f.two[c];
  if (n >= 3 && n <= 10) return `${n} ${f.few}`;
  return `${n} ${f.many}`;
}
const secondsAr = (n: number, c: Case) => countAr(n, { one: 'ثانية واحدة', two: { nom: 'ثانيتان', gen: 'ثانيتين' }, few: 'ثوانٍ', many: 'ثانية' }, c);
const minutesAr = (n: number, c: Case) => countAr(n, { one: 'دقيقة واحدة', two: { nom: 'دقيقتان', gen: 'دقيقتين' }, few: 'دقائق', many: 'دقيقة' }, c);

/** A duration in words: "3 دقائق و20 ثانية" / "3 min 20 s". Under a second counts as one. */
export function duration(ms: number, lang: IntegrityLang, c: Case = 'nom'): string {
  const total = Math.max(1, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (lang === 'en') return m ? (s ? `${m} min ${s} s` : `${m} min`) : `${s} s`;
  if (!m) return secondsAr(s, c);
  if (!s) return minutesAr(m, c);
  return `${minutesAr(m, c)} و${secondsAr(s, c)}`;
}

export const localeOf = (lang: IntegrityLang) => (lang === 'ar' ? 'ar-u-nu-latn' : 'en-GB');
/** A percentage; in Arabic isolated so the sign stays after the number inside Arabic text. */
export const pct = (n: number, lang: IntegrityLang) => (lang === 'ar' ? `⁦${Math.round(n)}٪⁩` : `${Math.round(n)}%`);

const en = {
  lang: 'en' as IntegrityLang,
  dir: 'ltr' as 'ltr' | 'rtl',
  title: 'Exam integrity',
  intro: 'Flags are evidence for you to look at, never a verdict: the system does not punish anyone. Students and parents do not see them.',
  scope: { school: 'The whole school', classes: 'Your classes' } as Record<string, string>,
  switchTo: 'العربية',
  statusFilter: 'Show',
  status: { all: 'All', new: 'New', normal: 'Normal', needs_followup: 'Needs follow-up' } as Record<string, string>,
  classLabel: 'Class',
  allClasses: 'All classes',
  selfPaced: 'Self-paced tests',
  testLabel: 'Test',
  allTests: 'All tests',
  strengthLabel: 'Strength',
  allStrengths: 'All strengths',
  typeLabel: 'Kind',
  allTypes: 'All kinds',
  strength: { low: 'Low', medium: 'Medium', high: 'High' } as Record<string, string>,
  type: { weak_but_correct: 'Weak, yet right on hard questions', score_jump: 'Score jump', speed: 'Unusually fast answers', tab_leave: 'Left the test page', paste: 'Pasted text', auto_closed: 'Test closed automatically' } as Record<string, string>,
  loading: 'Loading…',
  loadFailed: 'Could not load the flags.',
  retry: 'Try again',
  empty: 'No flags yet. When a test raises one, it appears here.',
  emptyFiltered: 'No flags match these choices.',
  more: (shown: number, total: number) => `Showing the newest ${shown} of ${total}.`,
  open: 'Open',
  back: 'All flags',
  student: 'Student',
  classCol: 'Class',
  test: 'Test',
  submitted: 'Submitted',
  flagged: 'Flagged',
  why: 'Why it was raised',
  evidence: 'Evidence',
  noEvents: 'No page events were recorded for this test.',
  facts: {
    leaves: 'Times away from the page', awayMs: 'Time away in total', longestAwayMs: 'Longest time away', pastes: 'Pastes', pasteChars: 'Characters pasted',
    devices: 'Devices', pages: 'Times the test page was opened', events: 'Events recorded',
  } as Record<string, string>,
  periodsTitle: 'Times away',
  away: { hidden: 'another tab or app', blur: 'another window' } as Record<string, string>,
  stillAway: 'did not come back before the end',
  questionN: (n: number | string) => `Question ${n}`,
  otherFlags: 'Other flags on this test',
  contextTitle: 'Context from this test',
  contextNote: 'Signals the rules recorded on the same test. They are never a flag on their own.',
  decision: 'Your decision',
  normal: 'Normal',
  followUp: 'Needs follow-up',
  note: 'Note (optional)',
  saved: 'Saved',
  notSaved: 'Not saved',
  reviewedBy: (status: string, name: string | null, when: string) => `${status}${name ? `, by ${name}` : ''}, ${when}.`,
  notReviewed: 'Not looked at yet.',
  // weak_but_correct
  levelBefore: 'Level before the test',
  hardBecause: 'Hard because',
  masteryStatus: { emerging: 'emerging', developing: 'developing', proficient: 'proficient', mastered: 'mastered' } as Record<string, string>,
  ktLevel: (p: number) => `chance of mastery ${Math.round(p * 100)}%`,
  hard: { difficulty: (d: number) => `difficulty ${d} of 5`, bloom: (c: number) => `Bloom level ${c} of 6`, classmates: (r: number) => `${Math.round(r * 100)}% of classmates got it right` },
  objective: 'Objective',
  // speed
  answeredIn: 'Answered in',
  classMedian: 'Class median',
  ownUsual: 'Their usual time',
  // score_jump
  thisTest: 'This test',
  earlierAverage: 'Earlier average',
  jump: 'Difference (points)',
  points: (n: number) => `+${Math.round(n)}`,
  earlierTests: 'Earlier tests in this subject',
  // paste
  answerLength: 'Answer length',
  // auto_closed (locked exam, track C)
  reopen: 'Reopen',
  reopened: 'Reopened',
  reopenedBy: (name: string | null, when: string) => `Reopened${name ? ` by ${name}` : ''}, ${when}.`,
  closeCause: 'Cause',
  closedAt: 'Closed at',
  closes: 'Times closed',
  cause: { page_hidden: 'left the page', fullscreen_exit: 'left full screen', heartbeat_lost: 'the test page lost its connection' } as Record<string, string>,
};

export type IntegrityText = typeof en;

const ar: IntegrityText = {
  lang: 'ar',
  dir: 'rtl',
  title: 'سلامة الاختبارات',
  intro: 'التنبيهات أدلّةٌ تنظر فيها، وليست حكمًا؛ فالنظام لا يعاقب أحدًا. ولا يراها الطلاب ولا أولياء الأمور.',
  scope: { school: 'المدرسة كلها', classes: 'فصولك' },
  switchTo: 'English',
  statusFilter: 'عرض',
  status: { all: 'الكل', new: 'جديد', normal: 'طبيعي', needs_followup: 'يحتاج متابعة' },
  classLabel: 'الفصل',
  allClasses: 'كل الفصول',
  selfPaced: 'الاختبارات الذاتية',
  testLabel: 'الاختبار',
  allTests: 'كل الاختبارات',
  strengthLabel: 'القوة',
  allStrengths: 'كل الدرجات',
  typeLabel: 'النوع',
  allTypes: 'كل الأنواع',
  strength: { low: 'خفيف', medium: 'متوسط', high: 'قوي' },
  type: { weak_but_correct: 'ضعيف وأجاب صحيحًا عن أسئلة صعبة', score_jump: 'قفزة في الدرجة', speed: 'سرعة غير معتادة في الإجابة', tab_leave: 'الخروج من صفحة الاختبار', paste: 'لصق نص', auto_closed: 'أُغلق الاختبار تلقائيًا' },
  loading: 'جارٍ التحميل…',
  loadFailed: 'تعذّر تحميل التنبيهات.',
  retry: 'حاول مرة أخرى',
  empty: 'لا توجد تنبيهات بعد. حين يُثير اختبارٌ تنبيهًا يظهر هنا.',
  emptyFiltered: 'لا توجد تنبيهات مطابقة لهذه الاختيارات.',
  more: (shown, total) => `تُعرض أحدث ${shown} من ${total}.`,
  open: 'فتح',
  back: 'كل التنبيهات',
  student: 'الطالب',
  classCol: 'الفصل',
  test: 'الاختبار',
  submitted: 'وقت التسليم',
  flagged: 'وقت التنبيه',
  why: 'سبب التنبيه',
  evidence: 'الدليل',
  noEvents: 'لم تُسجَّل أحداث للصفحة في هذا الاختبار.',
  facts: {
    leaves: 'مرات الابتعاد عن الصفحة', awayMs: 'مدة الابتعاد إجمالًا', longestAwayMs: 'أطول مدة ابتعاد', pastes: 'مرات اللصق', pasteChars: 'عدد الأحرف الملصقة',
    devices: 'عدد الأجهزة', pages: 'مرات فتح صفحة الاختبار', events: 'عدد الأحداث المسجلة',
  },
  periodsTitle: 'أوقات الابتعاد',
  away: { hidden: 'تبويب أو تطبيق آخر', blur: 'نافذة أخرى' },
  stillAway: 'لم يرجع قبل النهاية',
  questionN: (n) => `السؤال ${n}`,
  otherFlags: 'تنبيهات أخرى في هذا الاختبار',
  contextTitle: 'سياق من هذا الاختبار',
  contextNote: 'إشاراتٌ سجّلتها القواعد في الاختبار نفسه، ولا تُعدّ تنبيهًا وحدها.',
  decision: 'قرارك',
  normal: 'طبيعي',
  followUp: 'يحتاج متابعة',
  note: 'ملاحظة (اختيارية)',
  saved: 'حُفظ',
  notSaved: 'لم يُحفظ',
  reviewedBy: (status, name, when) => `${status}${name ? `، بقرار ${name}` : ''}، ${when}.`,
  notReviewed: 'لم يُنظر فيه بعد.',
  levelBefore: 'المستوى قبل الاختبار',
  hardBecause: 'سبب الصعوبة',
  masteryStatus: { emerging: 'ضعيف', developing: 'يتعلّم', proficient: 'متمكّن', mastered: 'متقن' },
  ktLevel: (p) => `احتمال الإتقان ${pct(p * 100, 'ar')}`,
  hard: {
    difficulty: (d) => `الصعوبة ${d} من 5`,
    bloom: (c) => `مستوى بلوم ${c} من 6`,
    classmates: (r) => `نسبة الزملاء الذين أجابوا صحيحًا ${pct(r * 100, 'ar')}`,
  },
  objective: 'الهدف',
  answeredIn: 'زمن الإجابة',
  classMedian: 'وسيط الصف',
  ownUsual: 'وقته المعتاد',
  thisTest: 'هذا الاختبار',
  earlierAverage: 'المتوسط السابق',
  jump: 'الفرق بالنقاط',
  points: (n) => `\u2066+${Math.round(n)}\u2069`,
  earlierTests: 'الاختبارات السابقة في المادة نفسها',
  answerLength: 'طول الإجابة',
  reopen: 'إعادة فتح',
  reopened: 'أُعيد فتحه',
  reopenedBy: (name, when) => `أُعيد فتحه${name ? ` بقرار ${name}` : ''}، ${when}.`,
  closeCause: 'السبب',
  closedAt: 'وقت الإغلاق',
  closes: 'مرات الإغلاق',
  cause: { page_hidden: 'مغادرة الصفحة', fullscreen_exit: 'الخروج من وضع ملء الشاشة', heartbeat_lost: 'انقطاع اتصال صفحة الاختبار' },
};

export const integrityText = (lang: IntegrityLang): IntegrityText => (lang === 'ar' ? ar : en);
