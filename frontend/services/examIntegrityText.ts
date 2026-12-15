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
  type: { unexpected_correct: 'Unexpectedly right answers', weak_but_correct: 'Weak, yet right on hard questions', score_jump: 'Score jump', speed: 'Unusually fast answers', tab_leave: 'Left the test page', paste: 'Pasted text', auto_closed: 'Test closed automatically', semantic_similarity: 'Nearly identical written answers', mcq_copying: 'Same choices as a classmate', two_places: 'Two devices at the same time', same_device: 'One device, two students' } as Record<string, string>,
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
  // unexpected_correct
  uc: {
    items: 'Written-answer questions',
    right: 'Answered right',
    expected: 'Expected from their level',
    threshold: (z: number, level: string) => (level === 'review' ? `review level from ${z}` : `flag from ${z}`),
    confirm: 'Confirmation questions',
    confirmPlan: (n: number, skill: string | null) => `${n} short questions${skill ? ` on “${skill}”` : ''}, asked quietly after the test`,
    confirmAsked: (n: number, skill: string | null) => `${n} short questions${skill ? ` on “${skill}”` : ''} were asked after the test`,
    confirmOn: (skill: string | null) => `Confirmation questions${skill ? ` on “${skill}”` : ''}`,
    confirmState: { not_sent: 'not sent yet', starting: 'being sent', sent: 'sent, not answered yet', both_wrong: 'both answered wrong', not_both_wrong: 'not both wrong', skipped: 'not asked' } as Record<string, string>,
    confirmRight: (right: number, n: number) => `${right} of ${n} answered right`,
    confirmSkipped: { too_few_questions: 'not asked, as there are not enough questions on this objective that they have not seen', no_objective: 'not asked, as the questions have no objective' } as Record<string, string>,
    shownBecause: 'This flag is shown because both confirmation questions were answered wrong.',
    questionsTitle: 'The questions (the least expected right answers first)',
    rightMark: 'right', wrongMark: 'wrong',
    level: 'Level before the test',
    unknownLevel: (p: number) => `not known yet (${Math.round(p * 100)}% assumed)`,
    classmates: (r: number, n: number) => `${Math.round(r * 100)}% of ${n} classmates right`,
    noClassmates: (r: number) => `too few classmates (${Math.round(r * 100)}% assumed)`,
    chance: 'Chance of a right answer',
    summary: (right: number, items: number, expected: number, oneObjective: boolean, review: boolean) => {
      const n = Math.round(expected);
      const exp = n < 1 ? 'fewer than 1 was expected' : `about ${n} ${n === 1 ? 'was' : 'were'} expected`;
      return `Answered ${right} of ${items} correctly; from their level on ${oneObjective ? 'this objective' : 'these objectives'}, ${exp}. This is ${review ? '' : 'far '}above what is usual.`;
    },
    technical: 'Technical details',
    zPlain: 'How unusual (z score)',
  },
  // weak_but_correct (flags raised before rules-v2)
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
  // semantic_similarity (track B step 6): two written answers to the same question, nearly identical
  sim: {
    summary: (q: number | string, partner: string | null, near: boolean) => {
      const both = `this answer and ${partner ? `${partner}'s` : "a classmate's"}`;
      return near
        ? `Question ${q}: ${both} are near-identical. Answers written separately are rarely this close.`
        : `Question ${q}: ${both} are much closer in meaning than answers in this class usually are to each other.`;
    },
    caution: 'Look at both answers before deciding: one of them may have shown the other their answer, or they may have studied together.',
    question: 'Question',
    classmate: 'Classmate',
    lengths: 'Words in the two answers',
    wordsPair: (a: number, b: number) => `${a} and ${b}`,
    compared: 'Answers compared in this class',
    language: 'Language of the answers',
    langName: { ar: 'Arabic', en: 'English' } as Record<string, string>,
    alsoClose: 'Also close',
    alsoItem: (q: string, partner: string | null) => `${q}, with ${partner ?? 'a classmate'}`,
    score: 'Closeness score',
    threshold: (x: number) => `flag from ${x}`,
    cos: 'Similarity of meaning (cosine)',
    excess: 'Above their usual closeness to the class',
    margin: 'Ahead of the next closest classmate',
    rare: 'Shared rare wording',
    phrases: 'Shared phrases',
    model: 'Model',
  },
  // The teacher's option on an assignment with written answers (pages/teaching/SimilarityAlertsSettings.tsx)
  option: {
    label: 'Alert me when two written answers are nearly identical',
    help: 'Enara compares the written answers on this assignment, in Arabic and in English, and tells you and the school director when two are nearly identical. Answers under 15 words are not compared. Students see nothing, and grades do not change.',
    on: 'Alerts for nearly identical written answers: on',
    off: 'Alerts for nearly identical written answers: off',
    turnOn: 'Turn on',
    turnOff: 'Turn off',
    savedOn: 'You will be alerted when two written answers are nearly identical.',
    savedOff: 'No alerts for nearly identical written answers on this assignment.',
  },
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
  type: { unexpected_correct: 'إجاباتٌ صحيحة غير متوقعة', weak_but_correct: 'ضعيف وأجاب صحيحًا عن أسئلة صعبة', score_jump: 'قفزة في الدرجة', speed: 'سرعة غير معتادة في الإجابة', tab_leave: 'الخروج من صفحة الاختبار', paste: 'لصق نص', auto_closed: 'أُغلق الاختبار تلقائيًا', semantic_similarity: 'إجابتان مكتوبتان متطابقتان تقريبًا', mcq_copying: 'اختيارات مطابقة لاختيارات زميل', two_places: 'جهازان في الوقت نفسه', same_device: 'جهازٌ واحد لطالبين' },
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
  uc: {
    items: 'الأسئلة ذات الإجابة المكتوبة',
    right: 'أجاب عنها صحيحًا',
    expected: 'المتوقع بحسب مستواه',
    threshold: (z, level) => (level === 'review' ? `مستوى المراجعة من ${z}` : `التنبيه من ${z}`),
    confirm: 'أسئلة التأكيد',
    confirmPlan: (n, skill) => `${n === 2 ? 'سؤالان قصيران' : `${n} أسئلة قصيرة`}${skill ? ` في «${skill}»` : ''} تُطرح عليه بهدوء بعد الاختبار`,
    confirmAsked: (n, skill) => `طُرح عليه ${n === 2 ? 'سؤالان قصيران' : `${n} أسئلة قصيرة`}${skill ? ` في «${skill}»` : ''} بعد الاختبار`,
    confirmOn: (skill) => `أسئلة التأكيد${skill ? ` في «${skill}»` : ''}`,
    confirmState: { not_sent: 'لم تُرسل بعد', starting: 'تُرسل الآن', sent: 'أُرسلت ولم يُجب بعد', both_wrong: 'أخطأ في الاثنين', not_both_wrong: 'لم يخطئ في الاثنين', skipped: 'لم تُطرح' },
    confirmRight: (right, n) => `أجاب صحيحًا عن ${right} من ${n}`,
    confirmSkipped: { too_few_questions: 'لم تُطرح، إذ لا توجد أسئلةٌ كافية على هذا الهدف لم يرها من قبل', no_objective: 'لم تُطرح، إذ الأسئلة غير مرتبطة بهدف' },
    shownBecause: 'يظهر هذا التنبيه لأنه أخطأ في سؤالَي التأكيد كليهما.',
    questionsTitle: 'الأسئلة (الإجابات الصحيحة الأقل توقعًا أولًا)',
    rightMark: 'صحيحة', wrongMark: 'خاطئة',
    level: 'المستوى قبل الاختبار',
    unknownLevel: (p) => `غير معروف بعد (يُفترض ${pct(p * 100, 'ar')})`,
    classmates: (r, n) => `أجاب ${pct(r * 100, 'ar')} من ${countAr(n, { one: 'زميلٍ واحد', two: { nom: 'زميلين', gen: 'زميلين' }, few: 'زملاء', many: 'زميلًا' })} صحيحًا`,
    noClassmates: (r) => `عدد الزملاء قليل (يُفترض ${pct(r * 100, 'ar')})`,
    chance: 'احتمال الإجابة الصحيحة',
    summary: (right, items, expected, oneObjective, review) => {
      const n = Math.round(expected);
      const exp = n < 1 ? 'أقل من سؤالٍ واحد' : n === 1 ? 'نحو سؤالٍ واحد' : n === 2 ? 'نحو سؤالين' : `نحو ${n} ${n <= 10 ? 'أسئلة' : 'سؤالًا'}`;
      return `أجاب صحيحًا عن ${right} من ${items}، وكان المتوقع بحسب مستواه في ${oneObjective ? 'هذا الهدف' : 'هذه الأهداف'} ${exp}. هذا أعلى ${review ? '' : 'بكثير '}من المعتاد.`;
    },
    technical: 'تفاصيل فنية',
    zPlain: 'مدى الغرابة (درجة z)',
  },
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
  sim: {
    summary: (q, partner, near) => {
      const both = `إجابته وإجابة ${partner ?? 'أحد زملائه'}`;
      return near
        ? `السؤال ${q}: ${both} شبه متطابقتين، ونادرًا ما تتقارب إجابتان كُتبت كلٌّ منهما على حدة إلى هذا الحد.`
        : `السؤال ${q}: ${both} متقاربتان في المعنى تقاربًا أكبر بكثير مما تكون عليه إجابات هذا الصف عادةً.`;
    },
    caution: 'اطّلع على الإجابتين قبل أن تقرّر: فربما أطلع أحدهما الآخر على إجابته، وربما ذاكرا معًا.',
    question: 'السؤال',
    classmate: 'الزميل',
    lengths: 'عدد كلمات الإجابتين',
    wordsPair: (a, b) => `${a} و${b}`,
    compared: 'عدد الإجابات التي قورنت في الصف',
    language: 'لغة الإجابتين',
    langName: { ar: 'العربية', en: 'الإنجليزية' },
    alsoClose: 'متقاربة أيضًا',
    alsoItem: (q, partner) => `${q}، مع ${partner ?? 'أحد زملائه'}`,
    score: 'درجة التقارب',
    threshold: (x) => `التنبيه من ${x}`,
    cos: 'تشابه المعنى (جيب التمام)',
    excess: 'الزيادة على تقاربه المعتاد مع الصف',
    margin: 'الفارق عن أقرب زميل يليه',
    rare: 'كلمات نادرة مشتركة',
    phrases: 'عبارات مشتركة',
    model: 'النموذج',
  },
  option: {
    label: 'نبّهني إذا تطابقت إجابتان مكتوبتان تقريبًا',
    help: 'تقارن إنارة الإجابات المكتوبة في هذا الواجب، بالعربية والإنجليزية، وتنبّهك أنت ومدير المدرسة إذا تطابقت إجابتان تقريبًا. لا تُقارن الإجابات التي تقل عن 15 كلمة. لا يرى الطلاب شيئًا، ولا تتغير الدرجات.',
    on: 'التنبيه عند تطابق إجابتين مكتوبتين تقريبًا: مُفعَّل',
    off: 'التنبيه عند تطابق إجابتين مكتوبتين تقريبًا: غير مُفعَّل',
    turnOn: 'تفعيل',
    turnOff: 'إيقاف',
    savedOn: 'ستُنبَّه إذا تطابقت إجابتان مكتوبتان تقريبًا.',
    savedOff: 'لا تنبيه عند تطابق الإجابات المكتوبة في هذا الواجب.',
  },
};

export const integrityText = (lang: IntegrityLang): IntegrityText => (lang === 'ar' ? ar : en);
