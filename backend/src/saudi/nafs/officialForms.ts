import { NAFS_QUESTION_COUNTS, derivedShares, findOutcome, subBranchName, type NafsGrade, type NafsSubject } from './framework';
import { NAFS_CATALOGUE } from './outcomes2026';
import { OFFICIAL_FORMS, OFFICIAL_FORMS_SOURCE, type OfficialForm, type OfficialFormItem } from './officialForms2026';

// The 12 official practice forms (نماذج تهيئة 2026, ETEC), copied on the owner's instruction as a separate, READ-ONLY source
// («نماذج تهيئة رسمية — هيئة تقويم التعليم والتدريب»). They are never mixed with the school's bank or with AI drafts: an official item
// keeps its form's title, year and URL, and its printed crop. The teacher decides which ones go into a practice test (text items with a
// key; since PR 14 an item that needs its figure goes in as its printed image). Their mapping to the catalogue is «واضح» (vocabulary: the
// sub-branch has one outcome) or «تقديري» (keywords; the teacher checks).
export const OFFICIAL_SOURCE_LABEL = OFFICIAL_FORMS_SOURCE;
export const FORM_DIST_LABEL = 'توزيع مستنتج من نماذج التهيئة الرسمية — ليس وزناً رسمياً';
export const FORM_DIST_SHORT_NOTE = 'نماذج التهيئة قصيرة (ليست بطول الاختبار الرسمي)، فلا يُستخدم هذا التوزيع في موازنة الاختبارات التدريبية؛ تُستخدم نسبة النواتج المشتقة.';
const SUBJECT_AR: Record<string, string> = { reading: 'القراءة', math: 'الرياضيات', science: 'العلوم' };

const byId = new Map<string, { form: OfficialForm; item: OfficialFormItem }>();
for (const form of OFFICIAL_FORMS) for (const item of form.items) byId.set(item.id, { form, item });
export const isOfficialId = (id: string) => byId.has(id);
export const officialItem = (id: string) => byId.get(id) ?? null;

/** An official item for the page: its text, crop, key, source (title, year, URL) and catalogue place (with the mapping basis). */
export function officialView(form: OfficialForm, it: OfficialFormItem) {
  const g = NAFS_CATALOGUE.find((s) => s.key === it.subject)?.grades.find((x) => x.grade === form.grade);
  const branch = g?.branches.find((b) => b.code === it.branch) ?? null;
  const sb = branch?.subBranches.find((x) => x.code === it.subBranch) ?? null;
  const passage = it.passage ? form.passages.find((p) => p.id === it.passage) ?? null : null;
  return {
    id: it.id, n: it.n, grade: form.grade, subject: it.subject, subjectLabel: SUBJECT_AR[it.subject], lang: form.lang,
    source: { label: OFFICIAL_SOURCE_LABEL, title: form.title, year: form.year, url: form.url, page: it.page },
    stem: it.stem, options: it.options, answerIndex: it.key, image: it.image, figure: it.figure, textStatus: it.textStatus,
    passage: passage ? { text: passage.text, image: passage.image } : null,
    branch: it.branch, branchLabel: branch?.name ?? null, subBranch: it.subBranch, subBranchLabel: sb ? subBranchName(sb) : null,
    outcome: it.outcome, outcomeText: it.outcome ? findOutcome(it.outcome)?.outcome.text ?? null : null, mapping: it.branch ? it.mapping : 'تقديري', mappingNote: it.branch ? it.mappingNote : 'لم يُحدَّد المجال؛ يحدده المعلم',
    // PR 14: every item with a key can go into a practice test; an image-only one is shown to the learner as its printed crop.
    imageOnly: it.textStatus !== 'clean' || (it.subject === 'reading' && !!it.passage && !passage?.text),
    usable: it.key !== null,
  };
}

export function listOfficial(q: { grade?: number; subject?: string; lang?: string }) {
  const forms = OFFICIAL_FORMS.filter((f) => (!q.grade || f.grade === q.grade) && (!q.lang || f.lang === q.lang));
  return {
    label: OFFICIAL_SOURCE_LABEL,
    forms: forms.map((f) => ({ id: f.id, title: f.title, year: f.year, url: f.url, grade: f.grade, form: f.form, lang: f.lang, items: f.items.length })),
    items: forms.flatMap((f) => f.items.filter((i) => !q.subject || i.subject === q.subject).map((i) => officialView(f, i))),
  };
}

/** Items per branch / sub-branch / outcome in the official forms (Arabic forms; the English ones translate the same tests), per
 *  subject and grade, with how many items it rests on and whether a form is full length (the official question counts). */
export function formDistribution(subject: string, grade: number) {
  const forms = OFFICIAL_FORMS.filter((f) => f.lang === 'ar' && f.grade === grade);
  const items = forms.flatMap((f) => f.items.filter((i) => i.subject === subject));
  const official = NAFS_QUESTION_COUNTS[grade as NafsGrade]?.[subject as NafsSubject] ?? 0;
  const fullLength = forms.some((f) => f.items.filter((i) => i.subject === subject).length === official);
  const count = (k: (i: OfficialFormItem) => string | null) => {
    const m = new Map<string, number>();
    for (const i of items) { const v = k(i) ?? '—'; m.set(v, (m.get(v) ?? 0) + 1); }
    return [...m.entries()].map(([code, n]) => ({ code, n, share: items.length ? Math.round((n / items.length) * 1000) / 10 : 0 })).sort((a, b) => a.code.localeCompare(b.code));
  };
  return {
    subject, grade, items: items.length, forms: forms.map((f) => ({ id: f.id, title: f.title, items: f.items.filter((i) => i.subject === subject).length })), officialQuestions: official, fullLength,
    label: FORM_DIST_LABEL, note: fullLength ? null : FORM_DIST_SHORT_NOTE, mapping: 'تقديري',
    branches: count((i) => i.branch), subBranches: count((i) => i.subBranch), outcomes: count((i) => i.outcome).filter((x) => x.code !== '—'),
    cognitiveLevels: 'لا تذكر نماذج التهيئة المستوى المعرفي لأي سؤال.',
  };
}

/** The shares for balancing a practice test: the forms' distribution where it rests on at least one full-length form, else the
 *  DERIVED share of outcomes. Both are labelled; neither is an official weight. */
export function balanceShares(subject: string, grade: number) {
  const d = formDistribution(subject, grade);
  const derived = derivedShares(subject, grade);
  if (d.fullLength && d.items) {
    return { basis: 'forms' as const, label: FORM_DIST_LABEL, shares: derived.map((x) => ({ branch: x.branch, name: x.name, share: d.branches.find((b) => b.code === x.branch)?.share ?? 0 })) };
  }
  return { basis: 'outcomes' as const, label: 'مشتق من عدد النواتج — ليس وزناً رسمياً', shares: derived.map((x) => ({ branch: x.branch, name: x.name, share: x.share })) };
}
