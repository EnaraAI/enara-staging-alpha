// Saudi demo guided tour (owner, 14 Dec 2026; feature switch saDemoTour = LMS_SA_DEMO_TOUR, lms-test only; docs/saudi/SA_DEMO_TOUR.md).
// An Arabic (fusha), right-to-left spotlight tour of the read-only sales demo for the two demo accounts of SA-RIYADH-DEMO. It is
// shown only when the signed-in email is one of SA_DEMO_EMAILS AND the server says the switch is on (GET /api/sa-demo-tour).
//
// Rules for the steps (owner):
//   - read only: the tour never points at, and never tells the viewer to press, anything that generates content live or writes:
//     Start call, AI draft / re-draft, Visualize, Quick assessment, typing a tutor message, running Import (FORBIDDEN_TARGETS;
//     backend/test/saudiDemoTour.test.ts checks every step against it);
//   - student: never Explanation, My progress or Study plan;
//   - while the tour is open the page underneath does not take clicks; "Next" does the moving: it opens the step's page itself
//     (a /sa path, a main-app page, or a list row's own "open" button, which only reads);
//   - a step whose element is not on the page shows its bubble in the centre; nothing crashes.
// The tour keeps its place in localStorage (wrapped in try/catch), so it continues across page loads (e.g. the move to /sa).

export const SA_DEMO_EMAILS = ['admin@riyadh.school.enara.app', 'student01@riyadh.school.enara.app'] as const;
export type SaDemoRole = 'admin' | 'student';

export function saDemoRoleOf(email: string | null | undefined): SaDemoRole | null {
  const e = String(email ?? '').trim().toLowerCase();
  if (e === SA_DEMO_EMAILS[0]) return 'admin';
  if (e === SA_DEMO_EMAILS[1]) return 'student';
  return null;
}

/** One way to find an element: a CSS selector, optionally only the matches whose text matches, then a child inside it. */
export type Target = { sel: string; text?: RegExp; inner?: string };
export type Step = {
  id: string;
  /** Short fusha Arabic text in the bubble. */
  text: string;
  /** Where the step lives: '/' is the main app (then `page` is its page id); otherwise a /sa path. */
  path: string;
  /** Main app only: the page to show (sent as the app's own 'enara-navigate' event). */
  page?: string;
  /** /sa only: the step lives one level below `path` (a report opened from the list); reached by clicking `open`. */
  sub?: boolean;
  /** Clicked once when the step's element is not on the page yet (a list row's open button, a tab of the page). Reads only. */
  open?: Target[];
  /** Tried in order; the first visible match is spotlit. None: the bubble is centred. */
  targets?: Target[];
  /** A warning bubble (amber): look, do not press. */
  warn?: boolean;
};

const END = 'انتهت الجولة. يمكنك إعادتها في أي وقت من زر «ابدأ الجولة» أسفل الشاشة.';
const firstRowOpen = (list: string, text?: RegExp): Target[] => [
  ...(text ? [{ sel: `[data-testid="${list}"] tbody tr`, text, inner: 'button' }] : []),
  { sel: `[data-testid="${list}"] tbody tr`, inner: 'button' },
];
const MATHS_ROW: Target[] = [{ sel: '[data-testid="sa-analysis-list"] tbody tr', text: /رياضيات/, inner: 'button' }, ...firstRowOpen('sa-analysis-list')];

// The read-only demo script, leader: dashboard -> /sa analysis (maths, approved plans) -> import (look only) -> spec -> lessons ->
// parents -> behaviour -> NAFS -> portfolio -> time saved.
export const ADMIN_STEPS: Step[] = [
  { id: 'a-atrisk', path: '/', page: 'dashboard', text: 'مرحبًا بك في جولة إنارة. هذه لوحة المدرسة: يرى قائد المدرسة هنا الطلاب الذين يحتاجون إلى متابعة هذا الأسبوع.', targets: [{ sel: '[data-tour="sa-atrisk"]' }] },
  { id: 'a-reteach', path: '/', page: 'dashboard', text: 'وهنا الموضوعات التي تحتاج إلى إعادة شرح، مع نسبة الإجابات الصحيحة في كلٍّ منها.', targets: [{ sel: '[data-tour="sa-reteach"]' }] },
  { id: 'a-analysis', path: '/sa/analysis', text: 'أدوات المدارس السعودية: تحليل نتائج الاختبارات. هذا اختبار الرياضيات، وستفتح الجولة تحليله عند الضغط على «التالي».', targets: [{ sel: '[data-testid="sa-analysis-list"] tbody tr', text: /رياضيات/ }, { sel: '[data-testid="sa-analysis-list"] tbody tr' }] },
  { id: 'a-levels', path: '/sa/analysis', sub: true, open: MATHS_ROW, text: 'تقرير التحليل: تصنيف الطلاب في المستويات الخمسة، ثم نسبة الإتقان لكل هدف.', targets: [{ sel: '[data-testid="sa-levels-table"]' }] },
  { id: 'a-plans', path: '/sa/analysis', sub: true, open: MATHS_ROW, text: 'الخطط المعتمدة: خطة علاجية وأخرى تعزيزية وثالثة إثرائية، لكل مجموعة من الطلاب بحسب مستواها.', targets: [{ sel: '[data-testid="sa-group-remedial"] [data-tour="sa-plan-view"]' }, { sel: '[data-testid="sa-group-remedial"] h2' }] },
  { id: 'a-import', path: '/sa/import', warn: true, text: 'استيراد ملفات نور ومدرستي: تُرفع الدرجات من ملف Excel كما صُدِّر، وتظهر هنا عمليات الاستيراد السابقة. هذه الصفحة للعرض فقط في الجولة.', targets: [{ sel: '[data-testid="sa-import-history"]' }, { sel: '[data-tour="sa-import-intro"]' }] },
  { id: 'a-spec', path: '/sa/spec', sub: true, open: firstRowOpen('sa-spec-list'), text: 'جدول المواصفات: أهداف الاختبار مقابل مستويات بلوم بأوزانها، جاهزٌ للطباعة.', targets: [{ sel: '[data-testid="sa-spec-table"]' }, { sel: '[data-testid="sa-spec-editor"]' }] },
  { id: 'a-lesson', path: '/sa/lessons', sub: true, open: firstRowOpen('sa-lesson-list', /حل المعادلات ذات الخطوة الواحدة/), text: 'تحضير الدرس على قالب المدرسة، محفوظًا بنسخه.', targets: [{ sel: '[data-testid="sa-lesson-fields"]' }, { sel: '[data-testid="sa-lesson-editor"]' }] },
  { id: 'a-parent', path: '/sa/parents', sub: true, open: firstRowOpen('sa-parent-list', /راكان عبدالعزيز/), text: 'تقرير وليّ الأمر: نقاط القوة، وما يحتاج إلى دعم، واقتراحات للمتابعة في البيت.', targets: [{ sel: '[data-testid="sa-pr-strengths"]' }, { sel: '[data-testid="sa-parent-report"]' }] },
  { id: 'a-behaviour', path: '/sa/behaviour', open: [{ sel: '[data-testid="sa-beh-tab-report"]' }], text: 'السلوك والمواظبة: التقرير الدوري لقائد المدرسة والموجّه الطلابي.', targets: [{ sel: '[data-testid="sa-beh-report"]' }] },
  { id: 'a-nafs', path: '/sa/nafs', open: [{ sel: '[data-testid="sa-nafs-tab-readiness"]' }], text: 'التدريب على نمط «نافس»: تقرير استعداد الطلاب لكل ناتج من نواتج التعلّم.', targets: [{ sel: '[data-testid="sa-nafs-readiness"]' }] },
  { id: 'a-portfolio', path: '/sa/portfolio', text: 'ملف إنجاز المعلم: تُجمع شواهده من عمله في إنارة، جاهزًا للطباعة.', targets: [{ sel: '[data-tour="sa-portfolio-head"]' }, { sel: '[data-testid="sa-portfolio"]' }] },
  { id: 'a-time', path: '/sa/time', text: 'الوقت الموفَّر: تقدير الوقت الذي وفّرته إنارة على معلمي المدرسة هذا الشهر.', targets: [{ sel: '[data-tour="sa-time-kpis"]' }, { sel: '[data-testid="sa-time"]' }] },
  { id: 'a-end', path: '/sa/time', text: END },
];

// The read-only demo script, student: home -> results.
export const STUDENT_STEPS: Step[] = [
  { id: 's-resume', path: '/', page: 'dashboard', text: 'مرحبًا بك في جولة إنارة. هذه الصفحة الرئيسية للطالب: يكمل دروسه من حيث توقّف.', targets: [{ sel: '[data-tour="sa-resume"]' }, { sel: '.sp-next' }] },
  { id: 's-next', path: '/', page: 'dashboard', text: 'وهنا خطواته التالية، تقترحها إنارة بناءً على عمله هو.', targets: [{ sel: '[data-tour="sa-next-steps"]' }] },
  { id: 's-results', path: '/', page: 'results', text: 'صفحة «النتائج»: درجات الطالب في اختباراته بعد أن يعتمدها المعلم، مع نقاط قوته وما يحتاج إلى تحسين.', targets: [{ sel: '[data-tour="sa-results-scores"]' }] },
  { id: 's-end', path: '/', page: 'results', text: END },
];

export const STEPS: Record<SaDemoRole, Step[]> = { admin: ADMIN_STEPS, student: STUDENT_STEPS };

/** What the tour must never point at or name (live generation, import, calls, tutor input; for the student explanation, progress,
 *  study plan). Checked against every step's selectors and text by the unit test. */
export const FORBIDDEN_TARGETS: RegExp[] = [
  /sa-plan-draft/, /sa-plan-approve/, /إعادة الصياغة/, /صياغة/, /sa-import-confirm/, /sa-import-file/, /Start call/i, /بدء المكالمة/, /Visuali[sz]e/i,
  /Quick assessment/i, /sa-nafs-generate/, /sa-nafs-build/, /sa-spec-build/, /sa-pr-whatsapp/, /sa-pr-message/, /sa-lesson-create/, /sa-toc-ai/,
  /draft/i, /explanation/i, /شرح الإجابة/, /data-tour="progress"/, /study-plan/, /data-tab="progress"/, /textarea/, /input/, /tutor/i,
  /الخطة الدراسية/, /تقدّمي/, /المعلم الذكي/, /اكتب/, /اضغط زر الاستيراد/,
];

// ---------- the place in the tour, kept per browser (localStorage), one entry per role
export const STORAGE_KEY = 'enara_sa_demo_tour_v1';
export type RoleState = { i: number; open: boolean; offered: boolean };
type Stored = Partial<Record<SaDemoRole, RoleState>> & { hidden?: boolean };

function readAll(): Stored {
  try {
    const v = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    return v && typeof v === 'object' ? (v as Stored) : {};
  } catch { return {}; }
}
/** This browser's place in the role's tour; never throws (storage blocked: a fresh, unopened tour). */
export function loadState(role: SaDemoRole): RoleState {
  const v = readAll()[role];
  const n = STEPS[role].length;
  return v && Number.isInteger(v.i) ? { i: Math.min(Math.max(0, v.i), n - 1), open: !!v.open, offered: !!v.offered } : { i: 0, open: false, offered: false };
}
export function saveState(role: SaDemoRole, s: RoleState): void {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...readAll(), [role]: s })); } catch { /* storage unavailable */ }
}
/** Set by other E2E scenarios that use the demo accounts, so the tour stays out of their way (no auto-start, no restart button). */
export function tourHidden(): boolean { return readAll().hidden === true; }

// ---------- whether the demo tour is open on this page (the product tour stands aside while it is)
let active = false;
export const saDemoTourActive = () => active;
export const setSaDemoTourActive = (v: boolean) => { active = v; };

// ---------- where the browser is, and whether a step lives there
const cleanPath = (p: string) => p.replace(/\/+$/, '') || '/';
const onSa = (p: string) => /^\/sa(\/|$)/.test(p);
/** True when the current path is where the step lives (the main app counts as '/', whatever its page). */
export function atStepPath(step: Step, pathname: string): boolean {
  const p = cleanPath(pathname);
  if (step.path === '/') return !onSa(p);
  return step.sub ? p.startsWith(`${step.path}/`) : p === step.path;
}
/** True when the step is reached from where the browser is by clicking its `open` element (the list page of a report). */
export function onOpenPage(step: Step, pathname: string): boolean {
  return !!step.sub && cleanPath(pathname) === step.path;
}

// ---------- finding a step's element
const isVisible = (el: Element | null): el is HTMLElement => {
  if (!el || !(el as HTMLElement).getBoundingClientRect) return false;
  const r = (el as HTMLElement).getBoundingClientRect();
  return r.width > 0 && r.height > 0;
};

/** The first visible element for the targets, or null. Never throws. */
export function findFirst(targets: Target[] | undefined, root: ParentNode = document): HTMLElement | null {
  if (!targets) return null;
  for (const t of targets) {
    try {
      for (const el of Array.from(root.querySelectorAll(t.sel))) {
        if (t.text && !t.text.test(el.textContent || '')) continue;
        const pick = t.inner ? el.querySelector(t.inner) : el;
        if (isVisible(pick)) return pick;
      }
    } catch { /* a bad selector never breaks the page */ }
  }
  return null;
}
export const findTarget = (step: Step | undefined, root: ParentNode = document) => findFirst(step?.targets, root);
