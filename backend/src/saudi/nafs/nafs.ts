import { randomUUID } from 'crypto';
import { AppError } from '../../middleware/errorHandler';
import { Assessment } from '../../models/Assessment';
import { AssessmentAttempt } from '../../models/AssessmentAttempt';
import { Assignment } from '../../models/Assignment';
import { CourseInstance } from '../../models/CourseInstance';
import { Curriculum } from '../../models/Curriculum';
import { Student } from '../../models/Student';
import { askForJson } from '../../services/aiJson';
import { logger } from '../../utils/logging';
import { aiNotice } from '../analysis/plans';
import { BLOOM } from '../analysis/analysis';
import { SaNafsItem, type ISaNafsItem } from '../models';
import { checkItem, cleanText, type DraftItem } from './checks';
import { findSubdomain, frameworkFor, NAFS_DISCLAIMER, NAFS_FORMAT_NOTE, NAFS_FRAMEWORK, NAFS_LEVELS, NAFS_SOURCE, nafsLevelOf, type NafsGrade } from './framework';

// NAFS-style practice (Saudi pack PR 12, docs/saudi/SAUDI_PACK.md): practice items on the NAFS framework (official domains, 2026),
// each tagged to a domain and a Bloom level, drafted by the school's metered AI (or written by a teacher), checked by free rules,
// approved by a teacher; only approved items go into a practice test (a draft ENARA test the teacher publishes and assigns as usual).
// A readiness report per student and per class, by domain. Every screen and test says «تدريب على نمط نافس — ليست أسئلة رسمية».
export type Actor = { id: string; role: string };
export const NAFS_TEST_PREFIX = 'AS-NAFS-';
const FEATURE = 'sa_nafs_items';
const bad = (m: string) => new AppError(m, 400, 'VALIDATION_ERROR');
const notFound = () => new AppError('Item not found', 404, 'NOT_FOUND');
const writer = (a: Actor) => ['teacher', 'admin', 'enara-admin'].includes(a.role);
const READY = [{ key: 'ready', label: 'مستعد', min: 80 }, { key: 'near', label: 'يقترب', min: 60 }, { key: 'support', label: 'يحتاج إلى دعم', min: 0 }];
export const READINESS_NOTE = 'مستويات الاستعداد (مستعد 80% فأكثر، يقترب 60% إلى أقل من 80%، يحتاج إلى دعم أقل من 60%) قيم افتراضية من إنارة، وليست تصنيفاً رسمياً من هيئة تقويم التعليم والتدريب. يُقدَّر المجال بعد ثلاث إجابات على الأقل.';

const view = (i: ISaNafsItem) => {
  const f = findSubdomain(i.subject, i.grade, i.subdomain);
  return {
    id: i.id, grade: i.grade, subject: i.subject, subjectLabel: f?.subject.label ?? i.subject, domain: i.domain, domainLabel: f?.domain.label ?? i.domain, subdomain: i.subdomain, subdomainLabel: f?.subdomain.label ?? i.subdomain,
    code: f?.subdomain.code ? `${i.grade}-${f.subdomain.code}` : null, bloom: i.bloom, bloomLabel: BLOOM.find((b) => b.level === i.bloom)?.label ?? '', nafsLevel: nafsLevelOf(i.bloom).label,
    stem: i.stem, passage: i.passage ?? '', options: i.options, answerIndex: i.answerIndex, explanation: i.explanation ?? '', status: i.status, checks: i.checks, draftedBy: i.draftedBy, updatedAt: i.updatedAt ?? null,
  };
};

async function curriculaOf(actor: Actor, institutionId: string) {
  const own = actor.role === 'teacher' ? await CourseInstance.find({ institutionId, instructorIds: actor.id }).select('curriculumId').lean() : null;
  const ids = own ? [...new Set(own.map((c) => c.curriculumId).filter(Boolean))] as string[] : null;
  return Curriculum.find({ institutionId, ...(ids ? { id: { $in: ids } } : {}) }).select('id name courseName').lean();
}
async function classesOf(actor: Actor, institutionId: string) {
  return CourseInstance.find({ institutionId, ...(actor.role === 'teacher' ? { instructorIds: actor.id } : {}) }).select('id courseName batchId').lean();
}

export async function nafsOptions(actor: Actor, institutionId: string) {
  return {
    disclaimer: NAFS_DISCLAIMER, source: NAFS_SOURCE, formatNote: NAFS_FORMAT_NOTE, readinessNote: READINESS_NOTE,
    gradeNote: 'يتدرّب طلاب الصفوف 1-3 على مستوى الصف الثالث، و4-6 على مستوى الصف السادس، و7-9 على مستوى الصف التاسع (المحتوى الذي يغطيه كل اختبار).',
    grades: ([3, 6, 9] as NafsGrade[]).map((g) => ({ grade: g, subjects: frameworkFor(g) })),
    blooms: BLOOM.map((b) => ({ ...b, nafsLevel: nafsLevelOf(b.level).label })), levels: NAFS_LEVELS.map((l) => ({ key: l.key, label: l.label })),
    curricula: (await curriculaOf(actor, institutionId)).map((c) => ({ id: c.id, name: c.courseName || c.name })),
    classes: (await classesOf(actor, institutionId)).map((c) => ({ id: c.id, name: c.courseName })),
    canWrite: writer(actor),
  };
}

function target(raw: Record<string, unknown>) {
  const grade = Number(raw.grade); const subject = String(raw.subject ?? ''); const subdomain = String(raw.subdomain ?? ''); const bloom = Number(raw.bloom);
  const f = findSubdomain(subject, grade, subdomain);
  if (!f) throw bad('اختر الصف والمادة والمجال الفرعي من إطار نافس');
  if (!Number.isInteger(bloom) || bloom < 1 || bloom > 6) throw bad('اختر مستوى بلوم');
  return { grade: grade as NafsGrade, subject, domain: f.domain.key, subdomain, bloom, f };
}
const bankStems = async (institutionId: string, grade: number, subject: string, except?: string) =>
  (await SaNafsItem.find({ institutionId, grade, subject, status: { $ne: 'rejected' }, ...(except ? { id: { $ne: except } } : {}) }).select('stem').limit(500).lean()).map((x) => x.stem);

function parseItem(raw: unknown): DraftItem & { explanation?: string } {
  const o = (raw ?? {}) as Record<string, unknown>;
  const options = Array.isArray(o.options) ? o.options.map((x) => cleanText(x, 300)) : [];
  return { stem: cleanText(o.stem, 1000), passage: cleanText(o.passage, 4000) || undefined, options, answerIndex: Number(o.answerIndex), explanation: cleanText(o.explanation, 1000) || undefined };
}

const SYSTEM = [
  'أنت معلم سعودي خبير في بناء أسئلة تدريبية على نمط الاختبارات الوطنية (نافس) بالعربية الفصحى.',
  'اكتب أسئلة اختيار من متعدد فقط، لكل سؤال أربعة بدائل بالضبط، وإجابة صحيحة واحدة لا لبس فيها، وثلاثة مشتتات معقولة خاطئة بوضوح.',
  'لا تستخدم «كل ما سبق» ولا «لا شيء مما سبق». اجعل البدائل متقاربة الطول. لا تنسخ أي سؤال رسمي من أدلة نافس؛ اكتب أسئلة جديدة من تأليفك.',
  'اجعل اللغة مناسبة لعمر الطالب وجملها قصيرة واضحة. في القراءة اكتب نصاً قصيراً جديداً من تأليفك في حقل passage.',
  'أعد JSON فقط بالشكل: {"items":[{"passage":"(اختياري)","stem":"...","options":["...","...","...","..."],"answerIndex":0,"explanation":"..."}]}',
].join('\n');

/** Drafts practice items with the school's AI (metered; the daily cap and the test-spend cap apply); each is checked and saved as a draft. */
export async function generateItems(actor: Actor, institutionId: string, raw: Record<string, unknown>) {
  if (!writer(actor)) throw new AppError('Forbidden', 403, 'FORBIDDEN');
  const t = target(raw);
  const count = Math.min(5, Math.max(1, Number(raw.count) || 3));
  const bloomLabel = BLOOM.find((b) => b.level === t.bloom)!.label;
  const user = `الصف (مستوى نافس): ${t.grade}. المادة: ${t.f.subject.label}. المجال: ${t.f.domain.label}. المجال الفرعي: ${t.f.subdomain.label}. مستوى بلوم: ${bloomLabel} (${nafsLevelOf(t.bloom).label}). عدد الأسئلة: ${count}.`;
  let drafted: (DraftItem & { explanation?: string })[];
  let model: string | undefined;
  try {
    const r = await askForJson({
      feature: FEATURE, system: SYSTEM, user, maxTokens: 2500, institutionId, validationAttempts: 2, allowFallback: false,
      validate: (v) => { const items = (v as { items?: unknown })?.items; if (!Array.isArray(items) || !items.length) throw new Error('items must be a non-empty list'); return items.slice(0, count).map(parseItem); },
    });
    drafted = r.value; model = r.model;
  } catch (error) {
    logger.info('sa_nafs_ai_unavailable', { institutionId, code: (error as { code?: string }).code ?? 'error' });
    return { items: [], notice: aiNotice(error) ?? 'تعذّرت صياغة الأسئلة بالذكاء الاصطناعي الآن. يمكنك كتابة سؤال بنفسك.' };
  }
  const bank = await bankStems(institutionId, t.grade, t.subject);
  const out = [];
  for (const d of drafted) {
    const checks = checkItem(d, t.grade, bank);
    bank.push(d.stem);
    const doc = await SaNafsItem.create({ id: `nafs_${randomUUID().replace(/-/g, '').slice(0, 20)}`, institutionId, grade: t.grade, subject: t.subject, domain: t.domain, subdomain: t.subdomain, bloom: t.bloom,
      stem: d.stem || '—', passage: d.passage, options: d.options.length ? d.options : ['—'], answerIndex: Number.isInteger(d.answerIndex) && d.answerIndex >= 0 && d.answerIndex <= 3 ? d.answerIndex : 0, explanation: d.explanation,
      status: 'draft', checks, draftedBy: 'ai', aiModel: model, createdBy: actor.id });
    out.push(view(doc.toObject() as ISaNafsItem));
  }
  return { items: out, notice: null };
}

/** A teacher writes an item, or edits one: checked again, and back to draft (it needs approval again). */
export async function saveItem(actor: Actor, institutionId: string, raw: Record<string, unknown>, id?: string) {
  if (!writer(actor)) throw new AppError('Forbidden', 403, 'FORBIDDEN');
  const t = target(raw);
  const d = parseItem(raw);
  if (d.options.length !== 4) throw bad('اكتب أربعة بدائل (نمط نافس: اختيار من متعدد فقط)');
  if (!Number.isInteger(d.answerIndex) || d.answerIndex < 0 || d.answerIndex > 3) throw bad('حدّد الإجابة الصحيحة');
  if (!d.stem) throw bad('اكتب نص السؤال');
  const checks = checkItem(d, t.grade, await bankStems(institutionId, t.grade, t.subject, id));
  const set = { grade: t.grade, subject: t.subject, domain: t.domain, subdomain: t.subdomain, bloom: t.bloom, stem: d.stem, passage: d.passage, options: d.options, answerIndex: d.answerIndex, explanation: d.explanation, status: 'draft' as const, checks };
  if (id) {
    const doc = await SaNafsItem.findOne({ institutionId, id: String(id).slice(0, 80) });
    if (!doc) throw notFound();
    doc.set({ ...set, approvedBy: undefined, approvedAt: undefined });
    await doc.save();
    return view(doc.toObject() as ISaNafsItem);
  }
  const doc = await SaNafsItem.create({ id: `nafs_${randomUUID().replace(/-/g, '').slice(0, 20)}`, institutionId, ...set, draftedBy: 'teacher', createdBy: actor.id });
  return view(doc.toObject() as ISaNafsItem);
}

/** A teacher approves (only an item that passes the checks) or rejects an item. */
export async function reviewItem(actor: Actor, institutionId: string, id: string, decision: unknown) {
  if (!writer(actor)) throw new AppError('Forbidden', 403, 'FORBIDDEN');
  const doc = await SaNafsItem.findOne({ institutionId, id: String(id).slice(0, 80) });
  if (!doc) throw notFound();
  if (decision === 'approve') {
    if (!doc.checks?.ok) throw bad(`لا يمكن اعتماد السؤال قبل معالجة: ${(doc.checks?.problems ?? []).join('؛ ')}`);
    doc.status = 'approved'; doc.approvedBy = actor.id; doc.approvedAt = new Date();
  } else if (decision === 'reject') {
    doc.status = 'rejected'; doc.approvedBy = undefined; doc.approvedAt = undefined;
  } else throw bad('القرار: اعتماد أو رفض');
  await doc.save();
  return view(doc.toObject() as ISaNafsItem);
}

export async function listItems(_actor: Actor, institutionId: string, q: Record<string, unknown>) {
  const filter: Record<string, unknown> = { institutionId };
  if ([3, 6, 9].includes(Number(q.grade))) filter.grade = Number(q.grade);
  if (NAFS_FRAMEWORK.some((s) => s.key === q.subject)) filter.subject = q.subject;
  if (['draft', 'approved', 'rejected'].includes(String(q.status))) filter.status = q.status;
  const rows = await SaNafsItem.find(filter).sort({ updatedAt: -1 }).limit(300).lean();
  return { items: rows.map((r) => view(r as unknown as ISaNafsItem)), disclaimer: NAFS_DISCLAIMER };
}

/** A practice test from approved items: a draft ENARA test (the teacher publishes and assigns it as usual). Approved items only. */
export async function buildPractice(actor: Actor, institutionId: string, raw: Record<string, unknown>) {
  if (!writer(actor)) throw new AppError('Forbidden', 403, 'FORBIDDEN');
  const ids = Array.isArray(raw.itemIds) ? [...new Set(raw.itemIds.filter((x): x is string => typeof x === 'string'))].slice(0, 60) : [];
  if (!ids.length) throw bad('اختر أسئلة معتمدة');
  const items = await SaNafsItem.find({ institutionId, id: { $in: ids } }).lean();
  if (items.length !== ids.length || items.some((i) => i.status !== 'approved')) throw bad('لا يدخل الاختبار التدريبي إلا الأسئلة المعتمدة من المعلم');
  const cur = (await curriculaOf(actor, institutionId)).find((c) => c.id === raw.curriculumId);
  if (!cur) throw bad('اختر مادة من موادك');
  const subjects = [...new Set(items.map((i) => NAFS_FRAMEWORK.find((s) => s.key === i.subject)!.label))];
  const title = `${NAFS_DISCLAIMER}: ${subjects.join(' و')} (${items.length} سؤالاً)`;
  const order = new Map(ids.map((x, k) => [x, k]));
  const questions = [...items].sort((a, b) => order.get(a.id)! - order.get(b.id)!).map((i) => {
    const f = findSubdomain(i.subject, i.grade, i.subdomain);
    return { id: i.id, type: 'multiple-choice', text: i.passage ? `${i.passage}\n\n${i.stem}` : i.stem, options: i.options, correctAnswer: i.options[i.answerIndex], explanation: i.explanation ?? '', points: 1,
      topic: f ? `${f.domain.label}: ${f.subdomain.label}` : i.subdomain, objectiveIds: [], cognitiveLevel: i.bloom, source: 'manual' as const };
  });
  const id = `${NAFS_TEST_PREFIX}${randomUUID().slice(0, 8)}`;
  await Assessment.create({ id, title, subject: cur.courseName || cur.name, description: `${NAFS_DISCLAIMER}. أسئلة من تأليف المدرسة على نمط الاختبارات الوطنية، اعتمدها المعلم.`, institutionId, curriculumId: cur.id, questions,
    lifecycle: 'draft', publishedVersion: 0, hasUnpublishedChanges: true, status: 'upcoming', assessmentKind: 'practice', language: 'ar', duration: Math.max(10, Math.round(questions.length * 1.8)), createdBy: actor.id, updatedBy: actor.id });
  return { assessmentId: id, title, questions: questions.length };
}

type Ans = { questionId: string; isCorrect?: boolean };

/** Readiness by domain, per student and per class: answers to approved NAFS-style items in released practice tests. */
export async function readiness(actor: Actor, institutionId: string, q: Record<string, unknown>) {
  const classes = await classesOf(actor, institutionId);
  const classId = typeof q.classId === 'string' && classes.some((c) => c.id === q.classId) ? q.classId : 'all';
  const inScope = classes.filter((c) => classId === 'all' || c.id === classId);
  const asgs = await Assignment.find({ institutionId, classId: { $in: inScope.map((c) => c.id) }, assessmentId: { $regex: `^${NAFS_TEST_PREFIX}` } }).select('id classId').lean();
  const classOf = new Map(asgs.map((a) => [a.id, a.classId]));
  const attempts = await AssessmentAttempt.find({ institutionId, assignmentId: { $in: asgs.map((a) => a.id) }, status: 'submitted', gradingStatus: { $in: ['released', 'finalized'] } }).select('studentId assignmentId answers').lean();
  const itemIds = [...new Set(attempts.flatMap((a) => ((a.answers ?? []) as Ans[]).map((x) => x.questionId)))];
  const items = new Map((await SaNafsItem.find({ institutionId, id: { $in: itemIds } }).select('id subject grade domain subdomain').lean()).map((i) => [i.id, i]));
  const domains: { key: string; subject: string; label: string }[] = [];
  const key = (i: { subject: string; domain: string }) => `${i.subject}:${i.domain}`;
  const per = new Map<string, Map<string, { right: number; n: number }>>(); // student -> domain -> counts
  const classTotals = new Map<string, { right: number; n: number }>();
  const studentClass = new Map<string, string>();
  for (const a of attempts) {
    studentClass.set(a.studentId, classOf.get(a.assignmentId ?? '') ?? '');
    for (const x of (a.answers ?? []) as Ans[]) {
      const it = items.get(x.questionId); if (!it) continue;
      const k = key(it);
      if (!domains.some((d) => d.key === k)) { const s = NAFS_FRAMEWORK.find((y) => y.key === it.subject)!; domains.push({ key: k, subject: s.label, label: s.domains.find((d) => d.key === it.domain)?.label ?? it.domain }); }
      const m = per.get(a.studentId) ?? new Map(); per.set(a.studentId, m);
      const c = m.get(k) ?? { right: 0, n: 0 }; c.n += 1; if (x.isCorrect) c.right += 1; m.set(k, c);
      const t = classTotals.get(k) ?? { right: 0, n: 0 }; t.n += 1; if (x.isCorrect) t.right += 1; classTotals.set(k, t);
    }
  }
  const level = (c?: { right: number; n: number }) => {
    if (!c || c.n < 3) return { pct: c?.n ? Math.round((c.right / c.n) * 100) : null, answered: c?.n ?? 0, level: null, label: 'بيانات غير كافية' };
    const pct = Math.round((c.right / c.n) * 100); const l = READY.find((r) => pct >= r.min)!;
    return { pct, answered: c.n, level: l.key, label: l.label };
  };
  const students = await Student.find({ institutionId, id: { $in: [...per.keys()] } }).select('id name').lean();
  return {
    disclaimer: NAFS_DISCLAIMER, note: READINESS_NOTE, classId, classes: classes.map((c) => ({ id: c.id, name: c.courseName })),
    domains,
    classReadiness: domains.map((d) => ({ domain: d.key, ...level(classTotals.get(d.key)) })),
    students: students.sort((a, b) => a.name.localeCompare(b.name, 'ar')).map((s) => ({ id: s.id, name: s.name, classId: studentClass.get(s.id) ?? null, domains: domains.map((d) => ({ domain: d.key, ...level(per.get(s.id)?.get(d.key)) })) })),
  };
}
