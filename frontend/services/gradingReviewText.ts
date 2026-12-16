// The words of the teacher's Grading page (pages/teaching/GradingReview.tsx) in the teacher's screen language: fusha Arabic (right to
// left) or English, chosen on the page (remembered on this device; at first the device's language). Content (question text, answers,
// reasons, feedback, names, titles) is shown as written and isolated, so Arabic and English side by side never swap punctuation.
// No grader names, model ids or internal codes: the teacher reads one score and one reason per criterion (owner, 15 Dec 2026).

export type GradingLang = 'ar' | 'en';

// The lines an answer shows while it waits for the teacher (same text as backend/src/services/waitingText.ts).
const WAITING = new Set(['سيراجع معلمك هذه الإجابة.', 'Your teacher will check this answer.', 'بانتظار معلمك.', 'Waiting for your teacher.']);
export const isWaitingText = (s: unknown): boolean => typeof s === 'string' && WAITING.has(s.trim());

export const GRADING_LANG_KEY = 'enara_grading_lang';
/** The page's language: the one chosen here before, else the one chosen on the exam integrity page, else the device's language. */
export function initialGradingLang(): GradingLang {
  try {
    for (const k of [GRADING_LANG_KEY, 'enara_integrity_lang']) {
      const v = localStorage.getItem(k);
      if (v === 'ar' || v === 'en') return v;
    }
  } catch { /* private window */ }
  return typeof navigator !== 'undefined' && /^ar\b/i.test(navigator.language || '') ? 'ar' : 'en';
}


const en = {
  lang: 'en' as GradingLang,
  dir: 'ltr' as 'ltr' | 'rtl',
  switchTo: 'العربية',
  status: {
    grading_exception: 'Needs you: grader stopped', grading_failed: 'Grading, will retry', grading_in_progress: 'Grading', grading_queued: 'Waiting to grade',
    needs_review: 'Needs you: grade by hand', graded_draft: 'Scored, not final', finalized: 'Final, not released', released: 'Released', grading_pending: 'Grading',
  } as Record<string, string>,
  reasons: {
    ai_provider_error: 'The AI service failed on every try', ai_invalid_output: 'The AI replies kept failing the checks', conflicting_results: 'Independent evaluations kept disagreeing',
    integrity_flag: 'The answer may contain instructions to the grader', missing_rubric: 'An open question has no rubric', feedback_leak: 'Feedback kept revealing the answer key or model answer',
    ai_grading_off: 'AI grading is turned off for your school', ai_unavailable: 'AI is not configured', version_missing: 'The assessment version is missing',
    unsupported_question: 'A question type can’t be graded automatically',
  } as Record<string, string>,
  method: { rule: 'Graded by the answer key', ai: 'Graded by Enara', teacher: 'Graded by the teacher', ai_proposal: 'Graded by the teacher (from Enara’s proposal)', code: 'Graded by fixed rules' } as Record<string, string>,
  gradedByMishkat: 'Graded by Mishkat',
  flags: {
    low_confidence: 'the grader was not sure', runs_disagree: 'two grading runs disagreed', near_pass_mark: 'close to the pass mark', model_unavailable: 'the grader was not available', second_unavailable: 'the second grader was not available, so only one grader scored it',
    model_error: 'a grading run failed', integrity: 'the answer may contain instructions to the grader', graders_disagree: 'the two graders disagree by 2 or more levels',
  } as Record<string, string>,
  proposalFlags: { possible_integrity_issue: 'the answer may contain instructions to the grader', off_topic: 'the answer may be off the topic' } as Record<string, string>,
  needsCheck: 'Needs your check: ',
  // The grader's marks on the school's education-system rubric (switch LMS_MISHKAT_SYSTEM_RUBRIC; backend grading-engine/systemRubric.ts).
  system: {
    title: (name: string) => `On your school’s rubric: ${name}`,
    names: { qa_cast: 'Qatar (CAST)', eg: 'Egypt', sa: 'Saudi Arabia', bh: 'Bahrain', ma: 'Morocco', lb: 'Lebanon', dz: 'Algeria' } as Record<string, string>,
    criteria: {
      content: 'Content and ideas', organisation: 'Organisation and coherence', language: 'Language accuracy (grammar, vocabulary and style)', mechanics: 'Spelling and punctuation',
      cast_task: 'Task completion', cast_organization: 'Organization', cast_language: 'Grammar, vocabulary and style', cast_mechanics: 'Spelling, punctuation and layout',
      answer_key: 'Content against the model answer',
    } as Record<string, string>,
    level: (x: number, y: number) => `${x} of ${y}`,
    castBand: (lo: number, hi: number, max: number) => (lo === hi ? `CAST ${lo} of ${max}` : `CAST ${lo}–${hi} of ${max}`),
    total: (n: number) => `Total on this rubric: ${n}%`,
    mark: (x: number, max: number) => `Mark against the model answer: ${x} of ${max}`,
    equalWeights: 'The four criteria count equally: the official weights are not on file.',
    castNote: 'CAST’s development trait is not marked here, so the total leaves it out.',
    pointsNote: 'The mark is the share of the model answer’s points found in the answer.',
    answerKeyNote: 'Marked against the whole model answer. On trial answers this way gave about half a mark less than teachers did.',
  },
  confidence: (n: number) => `confidence ${n}%`,
  studentAnswer: 'Student’s answer',
  studentAnswerSpoken: 'Student’s answer (said to the AI examiner)',
  conversation: 'Conversation with the AI examiner',
  student: 'Student', examiner: 'Examiner', examinerFollowUp: 'Examiner · follow-up',
  answerKey: 'Answer key: ',
  modelAnswer: 'Model answer (never shown to students): ',
  was: (n: number) => `was ${n}`,
  howGraded: 'How Enara graded this',
  score: (x: number | string, y: number | string) => `Score: ${x} of ${y}`,
  reason: 'Reason: ',
  evidence: 'From the answer: ',
  technical: 'Technical details',
  secondGrader: (x: number, y: number) => `Second grader’s view: ${x} of ${y}`,
  reasonCodes: {
    mishkat_low_conf_no_v3b: 'The grader was not sure on this criterion, so it has the lowest score until you check it.',
    mishkat_missing: 'This criterion was not scored, so it has the lowest score until you check it.',
  } as Record<string, string>,
  why: 'Why: ', strengths: 'Strengths: ', improve: 'To improve: ',
  flagsLine: 'Note: ',
  feedbackSeen: 'Feedback the student sees: ',
  correctThis: 'Correct this grade',
  points: 'Points',
  feedbackPlaceholder: 'Feedback for the student (specific and with a next step)',
  whyChanged: 'Why you changed the score',
  whyChangedNeeded: 'Why you changed the score (needed if you change it)',
  reasonCodeOptions: { too_strict: 'The grader was too strict', too_lenient: 'The grader was too lenient', wrong_criterion: 'Scored against the wrong criterion', rubric_unclear: 'The rubric is unclear here' } as Record<string, string>,
  reasonLabel: 'Reason',
  reasonCorrect: 'Reason for the correction (required, kept in the history)',
  reasonScore: 'Reason (required when changing an answer-key score)',
  saveCorrection: 'Save correction', saveScore: 'Save score',
  saved: 'Saved', corrected: 'Grade corrected', correctedNote: 'The student sees the new grade; the original is kept in the history.', notSaved: 'Not saved',
  appealsTitle: 'Review requests from the student',
  appealAbout: (q: string) => `About “${q}”`, appealAboutAll: 'About the whole result',
  replyLabel: 'Reply', replyPlaceholder: 'Your reply to the student. If you agree, correct the grade above first.',
  agree: 'Agree', keep: 'Keep the grade', agreed: 'Agreed', kept: 'Grade kept', replySent: 'Reply sent', notSent: 'Not sent',
  couldNotOpen: 'Could not open submission', notDone: 'Not done', loading: 'Loading…',
  back: '← Back',
  summary: (status: string, total: number | string, max: number | string, when: string) => `${status} · ${total} / ${max} points · submitted ${when}`,
  late: 'late', version: (v: number | string) => `version ${v}`, conversationExam: 'conversation exam',
  gradeHistory: 'Grade history', tryAgain: 'Try the grader again', sentBack: 'Sent back to the grader',
  finalizeRelease: 'Finalize and release', releaseNow: 'Release these grades to the student now?', release: 'Release', cancel: 'Cancel', released: 'Released to the student',
  stopped: (reason: string, runs: number) => `The grader stopped: ${reason} (${runs} tries). No grade was given. Grade it by hand below and release, or send it back to the grader.`,
  grading: 'Enara is grading this submission. It will be released to the student as soon as it passes its checks.',
  overall: 'Overall feedback', saveFeedback: 'Save feedback', feedbackSaved: 'Feedback saved',
  history: 'Grading history',
  // The list
  title: 'Grading',
  intro: 'Enara grades submissions, checks each result and releases it to the student. Look over any of them here, correct a grade with a reason, and answer students’ review requests.',
  sparkHelp: 'Enara grades every submission, checks it and releases it. You only step in where it asks you to.',
  show: 'Show',
  filters: { '': 'Everything', grading_exception: 'Grader stopped', appeals: 'Review requests', released: 'Released', grading_failed: 'Retrying', needs_review: 'Grade by hand' } as Record<string, string>,
  notEnabled: 'The teaching workflow isn’t enabled for your school.',
  couldNotLoad: 'Could not load submissions',
  stoppedCount: (n: number) => `${n} submission(s) the grader couldn’t finish. `,
  requestsCount: (n: number) => `${n} review request(s) from students.`,
  requests: (n: number) => `${n} request${n === 1 ? '' : 's'}`,
  nothing: 'Nothing here.', noneYet: 'No submissions yet. They show here as soon as students hand in work.',
  cols: { student: 'Student', assignment: 'Assignment', submitted: 'Submitted', status: 'Status', score: 'Score' },
  open: 'Open',
  kpi: { stopped: 'Grader stopped', stoppedNote: 'grade these by hand', requests: 'Review requests', requestsNote: 'students asked you to look again', byHand: 'Grade by hand', byHandNote: 'open answers waiting for you', released: 'Released', releasedNote: 'results students can see' },
};
export type GradingText = typeof en;

const ar: GradingText = {
  lang: 'ar',
  dir: 'rtl',
  switchTo: 'English',
  status: {
    grading_exception: 'تحتاج إليك: توقّف التصحيح', grading_failed: 'قيد التصحيح، وستُعاد المحاولة', grading_in_progress: 'قيد التصحيح', grading_queued: 'بانتظار التصحيح',
    needs_review: 'تحتاج إليك: صحّحها بنفسك', graded_draft: 'مصحّحة، وليست نهائية', finalized: 'نهائية، ولم تُعلَن', released: 'أُعلنت', grading_pending: 'قيد التصحيح',
  },
  reasons: {
    ai_provider_error: 'تعطّلت خدمة الذكاء الاصطناعي في كل المحاولات', ai_invalid_output: 'لم تجتز ردود الذكاء الاصطناعي الفحص', conflicting_results: 'اختلفت التقييمات المستقلة مرارًا',
    integrity_flag: 'قد تحتوي الإجابة على تعليمات موجّهة إلى المصحّح', missing_rubric: 'سؤال مفتوح بلا معايير تصحيح', feedback_leak: 'كانت الملاحظات تكشف مفتاح الإجابة أو الإجابة النموذجية',
    ai_grading_off: 'التصحيح بالذكاء الاصطناعي متوقّف في مدرستك', ai_unavailable: 'الذكاء الاصطناعي غير مُعدّ', version_missing: 'نسخة الاختبار مفقودة',
    unsupported_question: 'نوع سؤال لا يمكن تصحيحه آليًّا',
  },
  method: { rule: 'صُحّحت بمفتاح الإجابة', ai: 'صحّحتها إنارة', teacher: 'صحّحها المعلم', ai_proposal: 'صحّحها المعلم (من اقتراح إنارة)', code: 'صُحّحت بقواعد ثابتة' },
  gradedByMishkat: 'صحّحه مشكاة',
  flags: {
    low_confidence: 'لم يكن المصحّح متأكدًا', runs_disagree: 'اختلفت جولتا التصحيح', near_pass_mark: 'قريبة من درجة النجاح', model_unavailable: 'لم يكن المصحّح متاحًا', second_unavailable: 'لم يكن المصحّح الثاني متاحًا، فصحّحها مصحّح واحد',
    model_error: 'أخفقت إحدى جولات التصحيح', integrity: 'قد تحتوي الإجابة على تعليمات موجّهة إلى المصحّح', graders_disagree: 'اختلف المصحّحان بمستويين أو أكثر',
  },
  proposalFlags: { possible_integrity_issue: 'قد تحتوي الإجابة على تعليمات موجّهة إلى المصحّح', off_topic: 'قد تكون الإجابة خارج الموضوع' },
  needsCheck: 'تحتاج إلى مراجعتك: ',
  system: {
    title: (name: string) => `وفق سلّم مدرستك: ${name}`,
    names: { qa_cast: 'قطر (CAST)', eg: 'مصر', sa: 'السعودية', bh: 'البحرين', ma: 'المغرب', lb: 'لبنان', dz: 'الجزائر' },
    criteria: {
      content: 'المحتوى والأفكار', organisation: 'التنظيم والترابط', language: 'السلامة اللغوية (النحو والمفردات والأسلوب)', mechanics: 'الإملاء وعلامات الترقيم',
      cast_task: 'إنجاز المطلوب', cast_organization: 'التنظيم', cast_language: 'التراكيب النحوية والمفردات والأسلوب', cast_mechanics: 'الإملاء وعلامات الترقيم والتنسيق',
      answer_key: 'المحتوى وفق نموذج الإجابة',
    },
    level: (x: number, y: number) => `${x} من ${y}`,
    castBand: (lo: number, hi: number, max: number) => (lo === hi ? `في سلّم CAST: ${lo} من ${max}` : `في سلّم CAST: ${lo}–${hi} من ${max}`),
    total: (n: number) => `المجموع وفق هذا السلّم: ${n}٪`,
    mark: (x: number, max: number) => `الدرجة وفق نموذج الإجابة: ${x} من ${max}`,
    equalWeights: 'للمعايير الأربعة الوزن نفسه، إذ لا تتوفر لدينا الأوزان الرسمية.',
    castNote: 'لا تُقدَّر هنا سمة التطوير في سلّم CAST، فلا تدخل في المجموع.',
    pointsNote: 'الدرجة هي نسبة عناصر نموذج الإجابة التي وردت في إجابة الطالب.',
    answerKeyNote: 'قُدّرت الدرجة بمقارنة الإجابة بنموذج الإجابة كاملًا. وفي إجابات التجربة أعطت هذه الطريقة نحو نصف درجة أقل مما أعطاه المعلمون.',
  },
  confidence: (n: number) => `الثقة ${n}٪`,
  studentAnswer: 'إجابة الطالب',
  studentAnswerSpoken: 'إجابة الطالب (قالها للممتحن الآلي)',
  conversation: 'المحادثة مع الممتحن الآلي',
  student: 'الطالب', examiner: 'الممتحن', examinerFollowUp: 'الممتحن · سؤال متابعة',
  answerKey: 'مفتاح الإجابة: ',
  modelAnswer: 'الإجابة النموذجية (لا يراها الطلاب أبدًا): ',
  was: (n: number) => `كانت ${n}`,
  howGraded: 'كيف صحّحت إنارة هذه الإجابة',
  score: (x: number | string, y: number | string) => `الدرجة: ${x} من ${y}`,
  reason: 'السبب: ',
  evidence: 'من الإجابة: ',
  technical: 'تفاصيل فنية',
  secondGrader: (x: number, y: number) => `رأي المصحّح الثاني: ${x} من ${y}`,
  reasonCodes: {
    mishkat_low_conf_no_v3b: 'لم يكن المصحّح متأكدًا من هذا المعيار، فوُضعت له أدنى درجة إلى أن تراجعه.',
    mishkat_missing: 'لم يُصحَّح هذا المعيار، فوُضعت له أدنى درجة إلى أن تراجعه.',
  },
  why: 'سبب الدرجة: ', strengths: 'نقاط القوة: ', improve: 'ما يحتاج إلى تحسين: ',
  flagsLine: 'ملاحظة: ',
  feedbackSeen: 'الملاحظات التي يراها الطالب: ',
  correctThis: 'صحّح هذه الدرجة',
  points: 'الدرجة',
  feedbackPlaceholder: 'ملاحظات للطالب (محددة، مع خطوة تالية)',
  whyChanged: 'لماذا غيّرت الدرجة',
  whyChangedNeeded: 'لماذا غيّرت الدرجة (مطلوب إذا غيّرتها)',
  reasonCodeOptions: { too_strict: 'كان المصحّح متشددًا', too_lenient: 'كان المصحّح متساهلًا', wrong_criterion: 'صُحّحت على معيار غير صحيح', rubric_unclear: 'المعيار غير واضح هنا' },
  reasonLabel: 'السبب',
  reasonCorrect: 'سبب التصحيح (مطلوب، ويُحفظ في السجل)',
  reasonScore: 'السبب (مطلوب عند تغيير درجة مفتاح الإجابة)',
  saveCorrection: 'احفظ التصحيح', saveScore: 'احفظ الدرجة',
  saved: 'حُفظت', corrected: 'صُحّحت الدرجة', correctedNote: 'يرى الطالب الدرجة الجديدة، وتبقى الأصلية في السجل.', notSaved: 'لم تُحفظ',
  appealsTitle: 'طلبات مراجعة من الطالب',
  appealAbout: (q: string) => `بشأن «${q}»`, appealAboutAll: 'بشأن النتيجة كلها',
  replyLabel: 'الرد', replyPlaceholder: 'ردّك على الطالب. إذا وافقت، فصحّح الدرجة أعلاه أولًا.',
  agree: 'موافق', keep: 'أبقِ الدرجة', agreed: 'تمت الموافقة', kept: 'بقيت الدرجة', replySent: 'أُرسل الرد', notSent: 'لم يُرسل',
  couldNotOpen: 'تعذّر فتح التسليم', notDone: 'لم يتم', loading: 'جارٍ التحميل…',
  back: 'رجوع →',
  summary: (status: string, total: number | string, max: number | string, when: string) => `${status} · ${total} من ${max} · سُلّمت ${when}`,
  late: 'متأخرة', version: (v: number | string) => `النسخة ${v}`, conversationExam: 'اختبار محادثة',
  gradeHistory: 'سجل الدرجات', tryAgain: 'أعد التصحيح الآلي', sentBack: 'أُعيدت إلى التصحيح',
  finalizeRelease: 'اعتمد وأعلن', releaseNow: 'أتعلن هذه الدرجات للطالب الآن؟', release: 'أعلن', cancel: 'إلغاء', released: 'أُعلنت للطالب',
  stopped: (reason: string, runs: number) => `توقّف التصحيح: ${reason} (${runs} محاولات). لم تُعطَ درجة. صحّحها بنفسك أدناه ثم أعلنها، أو أعدها إلى التصحيح.`,
  grading: 'تصحّح إنارة هذا التسليم الآن، وستُعلن النتيجة للطالب حين تجتاز الفحص.',
  overall: 'ملاحظات عامة', saveFeedback: 'احفظ الملاحظات', feedbackSaved: 'حُفظت الملاحظات',
  history: 'سجل التصحيح',
  title: 'التصحيح',
  intro: 'تصحّح إنارة التسليمات وتفحص كل نتيجة ثم تعلنها للطالب. راجع أيًّا منها هنا، وصحّح الدرجة مع ذكر السبب، وأجب عن طلبات المراجعة.',
  sparkHelp: 'تصحّح إنارة كل تسليم وتفحصه وتعلنه. تتدخّل أنت حيث تطلب ذلك فقط.',
  show: 'اعرض',
  filters: { '': 'الكل', grading_exception: 'توقّف التصحيح', appeals: 'طلبات المراجعة', released: 'أُعلنت', grading_failed: 'تُعاد المحاولة', needs_review: 'صحّحها بنفسك' },
  notEnabled: 'مسار التدريس غير مفعّل في مدرستك.',
  couldNotLoad: 'تعذّر تحميل التسليمات',
  stoppedCount: (n: number) => `تسليمات لم يكملها التصحيح: ${n}. `,
  requestsCount: (n: number) => `طلبات مراجعة من الطلاب: ${n}.`,
  requests: (n: number) => `طلبات: ${n}`,
  nothing: 'لا شيء هنا.', noneYet: 'لا توجد تسليمات بعد. تظهر هنا حين يسلّم الطلاب أعمالهم.',
  cols: { student: 'الطالب', assignment: 'الواجب', submitted: 'التسليم', status: 'الحالة', score: 'الدرجة' },
  open: 'افتح',
  kpi: { stopped: 'توقّف التصحيح', stoppedNote: 'صحّحها بنفسك', requests: 'طلبات المراجعة', requestsNote: 'طلب الطلاب أن تنظر فيها مجددًا', byHand: 'صحّحها بنفسك', byHandNote: 'إجابات مفتوحة تنتظرك', released: 'أُعلنت', releasedNote: 'نتائج يراها الطلاب' },
};

export const gradingText = (lang: GradingLang): GradingText => (lang === 'ar' ? ar : en);

/** Reasons that are internal codes or placeholders, never shown as a reason sentence. */
const INTERNAL_REASON = /^(mishkat_[a-z0-9_]+|scored by (mishkat|the model|code)\b.*)$/i;

export interface CriterionRow {
  id: string;
  title: string;
  points: number;
  max: number;
  /** The reason for the final score (the exam's language), or null when none explains it. */
  reason: string | null;
  /** Quotes from the answer behind the reason (only when they belong to the final score). */
  evidence: string[];
  /** The other grader's score when it differs from the final one (shown under "Technical details" only). */
  otherPoints: number | null;
}

type Crit = { code: string; points: number; max: number; scoredBy?: string; reason?: string; modelPoints?: number };
type Prop = { criterionId: string; levelId?: string; points: number; rationale?: string; evidence?: string[] };
type RubricC = { id: string; title?: string; maxPoints?: number; levels?: { id: string; points: number }[] };

/** One row per rubric criterion: the final score, the reason that explains THAT score, and the other grader's score when it differs.
 *  final: the answer's criteria (engine items); proposal: the model's proposal (its rationale and evidence per criterion). */
export function criterionRows(rubric: RubricC[] | undefined, final: Crit[] | undefined, proposal: Prop[] | undefined, t: GradingText): CriterionRow[] {
  const rub = rubric ?? [];
  const prop = new Map((proposal ?? []).map((p) => [p.criterionId, p]));
  const titleOf = (id: string) => rub.find((r) => r.id === id)?.title ?? id;
  const clean = (s: unknown) => (typeof s === 'string' ? s.trim() : '');
  if (final?.length) {
    return final.map((c) => {
      const p = prop.get(c.code);
      const own = clean(c.reason).replace(/^scored by code:\s*/i, '');
      const internal = !own || INTERNAL_REASON.test(own);
      const proposalExplains = !!p && p.points === c.points && !!clean(p.rationale);
      let reason: string | null = null;
      if (c.scoredBy === 'mishkat' || c.scoredBy === 'code') reason = internal ? (t.reasonCodes[own] ?? (proposalExplains ? clean(p!.rationale) : null)) : own;
      else reason = proposalExplains ? clean(p!.rationale) : (!internal ? own : t.reasonCodes[own] ?? null);
      const other = c.scoredBy === 'mishkat' && typeof c.modelPoints === 'number' && c.modelPoints !== c.points ? c.modelPoints : null;
      return { id: c.code, title: titleOf(c.code), points: c.points, max: c.max, reason, evidence: proposalExplains ? (p!.evidence ?? []) : [], otherPoints: other };
    });
  }
  return (proposal ?? []).map((p) => {
    const r = rub.find((x) => x.id === p.criterionId);
    const max = r?.maxPoints ?? Math.max(p.points, ...(r?.levels ?? []).map((l) => l.points));
    const reason = clean(p.rationale);
    return { id: p.criterionId, title: titleOf(p.criterionId), points: p.points, max, reason: reason && !INTERNAL_REASON.test(reason) ? reason : null, evidence: p.evidence ?? [], otherPoints: null };
  });
}
