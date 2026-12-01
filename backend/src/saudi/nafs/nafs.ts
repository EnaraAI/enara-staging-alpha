import { randomUUID } from 'crypto';
import { AppError } from '../../middleware/errorHandler';
import { validateImageUpload } from '../../utils/uploadSecurity';
import { Assessment } from '../../models/Assessment';
import { AssessmentAttempt } from '../../models/AssessmentAttempt';
import { Assignment } from '../../models/Assignment';
import { CourseInstance } from '../../models/CourseInstance';
import { Curriculum } from '../../models/Curriculum';
import { Student } from '../../models/Student';
import { askModel } from './nafsModel';
import { logger } from '../../utils/logging';
import { aiNotice } from '../analysis/plans';
import { BLOOM } from '../analysis/analysis';
import { SaNafsItem, SaQuestionImage, type ISaNafsItem } from '../models';
import { checkItem, cleanText, type DraftItem } from './checks';
import {
  findOutcome, frameworkFor, NAFS_AI_DRAFT_LABEL, NAFS_COUNTS, NAFS_COUNTS_SOURCE, NAFS_DISCLAIMER, NAFS_FORMAT_NOTE, NAFS_OFFICIAL_FORMS, NAFS_QUIRKS,
  NAFS_SHARE_LABEL, NAFS_SOURCE, nafsLevelOf, placeOf, subBranchName, type NafsGrade,
} from './framework';
import { NAFS_CATALOGUE } from './outcomes2026';
import { fewShot, fewShotBrief, judgeItem, JUDGE_FEATURE, type JudgeResult } from './judge';
import { rubricBrief, rubricFor, RUBRIC_LABEL, RUBRIC_SOURCE } from './rubric2026';
import { balanceShares, formDistribution, isOfficialId, listOfficial, officialItem, officialView, OFFICIAL_SOURCE_LABEL } from './officialForms';

// NAFS-style practice (Saudi pack PR 12; outcome level since PR 13; docs/saudi/SAUDI_PACK.md). Items target one OFFICIAL outcome of the
// ETEC 2026 document (and its indicators), are tagged to it and to a Bloom level, are drafted by the school's metered AI («مسودة للمعلم»)
// or written by a teacher, checked by free rules and approved by a teacher: only approved items go into a practice test (a draft ENARA
// test the teacher publishes and assigns as usual). ENARA supports the teacher; it never replaces the teacher's decision. Readiness per
// student and class by branch, sub-branch and outcome. Every screen and test says «تدريب على نمط نافس — ليست أسئلة رسمية».
export type Actor = { id: string; role: string };
export const NAFS_TEST_PREFIX = 'AS-NAFS-';
const FEATURE = 'sa_nafs_items';
const bad = (m: string) => new AppError(m, 400, 'VALIDATION_ERROR');
const notFound = () => new AppError('Item not found', 404, 'NOT_FOUND');
const writer = (a: Actor) => ['teacher', 'admin', 'enara-admin'].includes(a.role);
const READY = [{ key: 'ready', label: 'مستعد', min: 80 }, { key: 'near', label: 'يقترب', min: 60 }, { key: 'support', label: 'يحتاج إلى دعم', min: 0 }];
export const READINESS_NOTE = 'مستويات الاستعداد (مستعد 80% فأكثر، يقترب 60% إلى أقل من 80%، يحتاج إلى دعم أقل من 60%) قيم افتراضية من إنارة، وليست تصنيفاً رسمياً من هيئة تقويم التعليم والتدريب. يُقدَّر المستوى بعد ثلاث إجابات على الأقل.';

const view = (i: ISaNafsItem) => {
  const p = placeOf(i);
  const subj = NAFS_CATALOGUE.find((s) => s.key === i.subject);
  return {
    id: i.id, grade: i.grade, subject: i.subject, subjectLabel: subj?.label ?? i.subject,
    branch: p.branch?.code ?? i.domain, branchLabel: p.branch?.name ?? i.domain, subBranch: p.subBranch?.code ?? i.subdomain, subBranchLabel: p.subBranch ? subBranchName(p.subBranch) : i.subdomain,
    outcome: p.outcome?.code ?? null, outcomeText: p.outcome?.text ?? null,
    bloom: i.bloom, bloomLabel: BLOOM.find((b) => b.level === i.bloom)?.label ?? '', nafsLevel: nafsLevelOf(i.bloom, i.subject).label,
    stem: i.stem, passage: i.passage ?? '', image: i.image ? { url: i.image.url, alt: i.image.alt } : null, options: i.options, answerIndex: i.answerIndex, explanation: i.explanation ?? '', status: i.status, checks: i.checks, draftedBy: i.draftedBy,
    label: i.status === 'draft' && i.draftedBy === 'ai' ? NAFS_AI_DRAFT_LABEL : null, updatedAt: i.updatedAt ?? null,
    judge: i.judge ?? null,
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
    disclaimer: NAFS_DISCLAIMER, aiDraftLabel: NAFS_AI_DRAFT_LABEL, source: NAFS_SOURCE, counts: NAFS_COUNTS, countsSource: NAFS_COUNTS_SOURCE, formatNote: NAFS_FORMAT_NOTE,
    shareLabel: NAFS_SHARE_LABEL, quirks: NAFS_QUIRKS, officialForms: NAFS_OFFICIAL_FORMS, readinessNote: READINESS_NOTE,
    teacherNote: 'إنارة تساعد المعلم ولا تحل محله: لا يصل أي سؤال إلى الطلاب قبل أن يعتمده المعلم.',
    gradeNote: 'يتدرّب طلاب الصفوف 1-3 على مستوى الصف الثالث، و4-6 على مستوى الصف السادس، و7-9 على مستوى الصف التاسع (المحتوى الذي يغطيه كل اختبار).',
    grades: ([3, 6, 9] as NafsGrade[]).map((g) => ({ grade: g, subjects: frameworkFor(g).map((s) => ({ ...s, formDistribution: formDistribution(s.key, g) })) })),
    officialSource: OFFICIAL_SOURCE_LABEL,
    blooms: BLOOM.map((b) => ({ ...b })),
    curricula: (await curriculaOf(actor, institutionId)).map((c) => ({ id: c.id, name: c.courseName || c.name })),
    classes: (await classesOf(actor, institutionId)).map((c) => ({ id: c.id, name: c.courseName })),
    canWrite: writer(actor),
  };
}

function target(raw: Record<string, unknown>) {
  const f = findOutcome(String(raw.outcome ?? ''));
  if (!f) throw bad('اختر ناتج تعلم من وثيقة نواتج التعلم الرسمية');
  const bloom = Number(raw.bloom);
  if (!Number.isInteger(bloom) || bloom < 1 || bloom > 6) throw bad('اختر مستوى بلوم');
  return { grade: f.grade, subject: f.subject.key, domain: f.branch.code, subdomain: f.subBranch.code, outcome: f.outcome.code, bloom, f };
}
const bankStems = async (institutionId: string, grade: number, subject: string, except?: string) =>
  (await SaNafsItem.find({ institutionId, grade, subject, status: { $ne: 'rejected' }, ...(except ? { id: { $ne: except } } : {}) }).select('stem').limit(500).lean()).map((x) => x.stem);

function parseItem(raw: unknown): DraftItem & { explanation?: string } {
  const o = (raw ?? {}) as Record<string, unknown>;
  const options = Array.isArray(o.options) ? o.options.map((x) => cleanText(x, 300)) : [];
  return { stem: cleanText(o.stem, 1000), passage: cleanText(o.passage, 4000) || undefined, options, answerIndex: Number(o.answerIndex), explanation: cleanText(o.explanation, 1000) || undefined };
}

const SYSTEM = [
  'أنت تساعد معلماً سعودياً في إعداد مسودات أسئلة تدريبية على نمط الاختبارات الوطنية (نافس) بالعربية الفصحى؛ المعلم يراجعها ويقرر.',
  'اكتب أسئلة اختيار من متعدد فقط، لكل سؤال أربعة بدائل بالضبط، وإجابة صحيحة واحدة لا لبس فيها، وثلاثة مشتتات معقولة خاطئة بوضوح.',
  'استهدف ناتج التعلم المحدد ومؤشراته. لا تستخدم «كل ما سبق» ولا «لا شيء مما سبق». اجعل البدائل متقاربة الطول. لا تنسخ أي سؤال رسمي من أدلة نافس أو نماذج التهيئة؛ اكتب أسئلة جديدة من تأليفك.',
  'اجعل اللغة مناسبة لعمر الطالب وجملها قصيرة واضحة. في القراءة اكتب نصاً قصيراً جديداً من تأليفك في حقل passage.',
  'أعد JSON فقط بالشكل: {"items":[{"passage":"(اختياري)","stem":"...","options":["...","...","...","..."],"answerIndex":0,"explanation":"..."}]}',
].join('\n');

/** Drafts practice items for one official outcome with the school's AI (metered; caps apply), briefed with the rubric derived from the
 *  official forms and 2-3 official items as examples. Each draft is judged (rubric, outcome and indicators, exactly one correct key); a
 *  failed one is regenerated once, and if it fails again it still goes to the teacher, flagged, with the judge's reasons. All of them are
 *  «مسودة للمعلم»: the teacher approves or rejects every item. */
export async function generateItems(actor: Actor, institutionId: string, raw: Record<string, unknown>) {
  if (!writer(actor)) throw new AppError('Forbidden', 403, 'FORBIDDEN');
  const t = target(raw);
  const count = Math.min(5, Math.max(1, Number(raw.count) || 3));
  const bloomLabel = BLOOM.find((b) => b.level === t.bloom)!.label;
  const r = rubricFor(t.subject, t.grade);
  const examples = fewShot(t.subject, t.grade, t.domain);
  const brief = (n: number, avoid?: string[]) => [
    `الصف (مستوى نافس): ${t.grade}. المادة: ${t.f.subject.label}. المجال: ${t.f.branch.name}. المجال الفرعي: ${subBranchName(t.f.subBranch)}.`,
    `ناتج التعلم (${t.outcome}): ${t.f.outcome.text}`,
    `مؤشراته:\n${t.f.outcome.indicators.map((x, i) => `${i + 1}. ${x}`).join('\n')}`,
    `مستوى بلوم: ${bloomLabel} (${nafsLevelOf(t.bloom, t.subject).label}). عدد الأسئلة: ${n}.`,
    r ? rubricBrief(r) : '',
    fewShotBrief(examples),
    avoid?.length ? `ملاحظات المحكّم على محاولة سابقة (تجنّبها):\n${avoid.map((x) => `- ${x}`).join('\n')}` : '',
  ].filter(Boolean).join('\n\n');
  const draft = async (n: number, avoid?: string[]) => {
    const res = await askModel({
      feature: FEATURE, system: SYSTEM, user: brief(n, avoid), maxTokens: 2500, institutionId, validationAttempts: 2, allowFallback: false,
      validate: (v) => { const items = (v as { items?: unknown })?.items; if (!Array.isArray(items) || !items.length) throw new Error('items must be a non-empty list'); return items.slice(0, n).map(parseItem); },
    });
    return { items: res.value, model: res.model };
  };
  let first: Awaited<ReturnType<typeof draft>>;
  try { first = await draft(count); } catch (error) {
    logger.info('sa_nafs_ai_unavailable', { institutionId, code: (error as { code?: string }).code ?? 'error' });
    return { items: [], notice: aiNotice(error) ?? 'تعذّرت صياغة الأسئلة بالذكاء الاصطناعي الآن. يمكنك كتابة سؤال بنفسك.' };
  }
  const bank = await bankStems(institutionId, t.grade, t.subject);
  const tgt = { outcome: t.outcome, grade: t.grade, subject: t.subject };
  const fix = (d: DraftItem & { explanation?: string }) => ({ ...d, answerIndex: Number.isInteger(d.answerIndex) && d.answerIndex >= 0 && d.answerIndex <= 3 ? d.answerIndex : 0 });
  // Judge every draft; regenerate the failed ones once (one call for all of them), then judge again.
  const judged: { d: ReturnType<typeof fix>; j: Omit<JudgeResult, 'attempts' | 'flagged'>; attempts: number }[] = [];
  for (const d0 of first.items) { const d = fix(d0); judged.push({ d, j: await judgeItem(d, tgt, institutionId, bank), attempts: 1 }); bank.push(d.stem); }
  const failed = judged.filter((x) => !x.j.pass && x.j.judged);
  let notice: string | null = null;
  if (failed.length) {
    try {
      const again = await draft(failed.length, [...new Set(failed.flatMap((x) => x.j.reasons))].slice(0, 8));
      for (const [k, f] of failed.entries()) {
        const d0 = again.items[k]; if (!d0) continue;
        const d = fix(d0); const j2 = await judgeItem(d, tgt, institutionId, bank);
        bank.push(d.stem);
        // Keep the better of the two; the retry counts as the second attempt either way.
        if (j2.pass || (j2.score ?? -1) >= (f.j.score ?? -1)) { f.d = d; f.j = j2; }
        f.attempts = 2;
      }
    } catch (error) {
      notice = aiNotice(error);
      for (const f of failed) f.attempts = 2;
    }
  }
  const out = [];
  for (const x of judged) {
    const checks = checkItem(x.d, t.grade, bank.filter((b) => b !== x.d.stem));
    const judge = { ...x.j, attempts: x.attempts, flagged: !x.j.pass };
    const doc = await SaNafsItem.create({ id: `nafs_${randomUUID().replace(/-/g, '').slice(0, 20)}`, institutionId, grade: t.grade, subject: t.subject, domain: t.domain, subdomain: t.subdomain, outcome: t.outcome, bloom: t.bloom,
      stem: x.d.stem || '—', passage: x.d.passage, options: x.d.options.length ? x.d.options : ['—'], answerIndex: x.d.answerIndex, explanation: x.d.explanation,
      status: 'draft', checks, judge, draftedBy: 'ai', aiModel: first.model, createdBy: actor.id });
    out.push(view(doc.toObject() as ISaNafsItem));
  }
  return { items: out, notice, rubric: r ? { label: RUBRIC_LABEL, source: RUBRIC_SOURCE } : null, examples: examples.map((e) => e.id), judgeFeature: JUDGE_FEATURE };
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
  const set = { grade: t.grade, subject: t.subject, domain: t.domain, subdomain: t.subdomain, outcome: t.outcome, bloom: t.bloom, stem: d.stem, passage: d.passage, options: d.options, answerIndex: d.answerIndex, explanation: d.explanation, status: 'draft' as const, checks };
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

/** A teacher approves (only an item that passes the checks and targets an official outcome) or rejects an item. */
export async function reviewItem(actor: Actor, institutionId: string, id: string, decision: unknown) {
  if (!writer(actor)) throw new AppError('Forbidden', 403, 'FORBIDDEN');
  const doc = await SaNafsItem.findOne({ institutionId, id: String(id).slice(0, 80) });
  if (!doc) throw notFound();
  if (decision === 'approve') {
    if (!doc.checks?.ok) throw bad(`لا يمكن اعتماد السؤال قبل معالجة: ${(doc.checks?.problems ?? []).join('؛ ')}`);
    if (!doc.outcome || !findOutcome(doc.outcome)) throw bad('اربط السؤال بناتج تعلم رسمي قبل اعتماده');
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
  if (NAFS_CATALOGUE.some((s) => s.key === q.subject)) filter.subject = q.subject;
  if (['draft', 'approved', 'rejected'].includes(String(q.status))) filter.status = q.status;
  if (typeof q.outcome === 'string' && findOutcome(q.outcome)) filter.outcome = q.outcome;
  const rows = await SaNafsItem.find(filter).sort({ updatedAt: -1 }).limit(300).lean();
  return { items: rows.map((r) => view(r as unknown as ISaNafsItem)), disclaimer: NAFS_DISCLAIMER };
}

/** A balanced choice of approved items for a practice test of n questions: per branch, the DERIVED share of outcomes × n
 *  (largest remainders), spread over outcomes; never an official weight. Returns the chosen ids and the plan per branch. */
export function balancedPick(items: { id: string; branch: string | null; outcome: string | null }[], subject: string, grade: number, n: number) {
  const b = balanceShares(subject, grade);
  const raw = b.shares.map((s) => ({ ...s, exact: (s.share / 100) * n }));
  const plan = raw.map((s) => ({ branch: s.branch, name: s.name, share: s.share, want: Math.floor(s.exact), frac: s.exact - Math.floor(s.exact), got: 0 }));
  let left = n - plan.reduce((a, p) => a + p.want, 0);
  for (const p of [...plan].sort((a, c) => c.frac - a.frac)) { if (left <= 0) break; p.want += 1; left -= 1; }
  const chosen: string[] = [];
  for (const p of plan) {
    // Round-robin over outcomes, so one outcome does not take the whole branch.
    const byOutcome = new Map<string, string[]>();
    for (const i of items.filter((x) => x.branch === p.branch)) { const k = i.outcome ?? '-'; byOutcome.set(k, [...(byOutcome.get(k) ?? []), i.id]); }
    const queues = [...byOutcome.values()];
    while (p.got < p.want && queues.some((q) => q.length)) for (const q of queues) { if (p.got >= p.want) break; const x = q.shift(); if (x) { chosen.push(x); p.got += 1; } }
  }
  return { ids: chosen, plan: plan.map((p) => ({ branch: p.branch, name: p.name, share: p.share, want: p.want, got: p.got })), label: b.label, basis: b.basis };
}

/** The balanced choice for one grade and subject from the school's approved items (the teacher still decides). */
export async function suggestBalance(_actor: Actor, institutionId: string, q: Record<string, unknown>) {
  const grade = Number(q.grade); const subject = String(q.subject ?? '');
  const official = ([3, 6, 9] as number[]).includes(grade) ? (({ 3: { reading: 20, math: 20 }, 6: { reading: 20, math: 25, science: 25 }, 9: { reading: 20, math: 25, science: 25 } } as Record<number, Record<string, number>>)[grade][subject]) : undefined;
  if (!official) throw bad('اختر الصف والمادة');
  const n = Math.min(official, Math.max(1, Number(q.n) || official));
  const rows = (await SaNafsItem.find({ institutionId, grade, subject, status: 'approved' }).select('id domain subdomain outcome subject grade').lean());
  const items = rows.map((r) => ({ id: r.id, branch: placeOf(r).branch?.code ?? r.domain, outcome: r.outcome ?? null }));
  // The official forms' usable items (Arabic, text with a key) may be suggested too; the teacher still decides.
  if (q.official === 'true') for (const o of listOfficial({ grade, subject, lang: 'ar' }).items.filter((x) => x.usable)) items.push({ id: o.id, branch: o.branch ?? '', outcome: o.outcome });
  return { n, officialQuestions: official, ...balancedPick(items, subject, grade, n) };
}

/** A practice test from approved items: a draft ENARA test (the teacher publishes and assigns it as usual). Approved items only. */
export async function buildPractice(actor: Actor, institutionId: string, raw: Record<string, unknown>) {
  if (!writer(actor)) throw new AppError('Forbidden', 403, 'FORBIDDEN');
  const ids = Array.isArray(raw.itemIds) ? [...new Set(raw.itemIds.filter((x): x is string => typeof x === 'string'))].slice(0, 60) : [];
  if (!ids.length) throw bad('اختر أسئلة معتمدة');
  const officialIds = ids.filter(isOfficialId); const ownIds = ids.filter((x) => !isOfficialId(x));
  const items = ownIds.length ? await SaNafsItem.find({ institutionId, id: { $in: ownIds } }).lean() : [];
  if (items.length !== ownIds.length || items.some((i) => i.status !== 'approved')) throw bad('لا يدخل الاختبار التدريبي إلا الأسئلة المعتمدة من المعلم');
  const official = officialIds.map((id) => { const o = officialItem(id)!; return officialView(o.form, o.item); });
  if (official.some((o) => !o.usable)) throw bad('سؤال من النماذج الرسمية بلا مفتاح إجابة لا يدخل الاختبار التدريبي');
  const cur = (await curriculaOf(actor, institutionId)).find((c) => c.id === raw.curriculumId);
  if (!cur) throw bad('اختر مادة من موادك');
  const subjects = [...new Set([...items.map((i) => i.subject), ...official.map((o) => o.subject)].map((k) => NAFS_CATALOGUE.find((s) => s.key === k)!.label))];
  const n = ids.length;
  const title = official.length
    ? `تدريب على نمط نافس: ${subjects.join(' و')} (${n} سؤالاً)${items.length ? '، منها أسئلة من إعداد المدرسة' : ''} ومن ${OFFICIAL_SOURCE_LABEL}`
    : `${NAFS_DISCLAIMER}: ${subjects.join(' و')} (${n} سؤالاً)`;
  const order = new Map(ids.map((x, k) => [x, k]));
  const own = items.map((i) => {
    const p = placeOf(i);
    return { id: i.id, type: 'multiple-choice', text: i.passage ? `${i.passage}\n\n${i.stem}` : i.stem, options: i.options, correctAnswer: i.options[i.answerIndex], explanation: i.explanation ?? '', points: 1,
      topic: [p.outcome?.code, p.subBranch ? subBranchName(p.subBranch) : i.subdomain].filter(Boolean).join(' '), objectiveIds: [], cognitiveLevel: i.bloom, source: 'manual' as const,
      ...(i.image ? { image: { url: i.image.url, alt: i.image.alt } } : {}) };
  });
  const off = official.map((o) => {
    const src = `(${OFFICIAL_SOURCE_LABEL}: ${o.source.title}، ${o.source.year})`;
    // An image-only item: the learner reads the printed item and picks its letter (the key stays the form's own).
    const letters = o.lang === 'ar' ? ['أ', 'ب', 'ج', 'د'] : ['A', 'B', 'C', 'D'];
    const options = o.imageOnly ? letters : o.options;
    const text = o.imageOnly ? `${o.lang === 'ar' ? 'اقرأ السؤال في الصورة، ثم اختر حرف الإجابة الصحيحة.' : 'Read the question in the picture, then choose the letter of the correct answer.'}\n\n${src}`
      : `${o.passage?.text ? `${o.passage.text}\n\n` : ''}${o.stem}\n\n${src}`;
    return { id: o.id, type: 'multiple-choice', text, options, correctAnswer: options[o.answerIndex!], explanation: '', points: 1, topic: [o.outcome, o.subBranchLabel ?? o.branchLabel].filter(Boolean).join(' '), objectiveIds: [], source: 'manual' as const,
      ...(o.imageOnly ? { image: { url: o.image, alt: `السؤال ${o.n} كما طُبع في ${o.source.title} (${o.source.year})` } } : {}),
      ...(o.imageOnly && o.passage ? { passageImage: { url: o.passage.image, alt: `النص المقروء كما طُبع في ${o.source.title}` } } : {}) };
  });
  const questions = [...own, ...off].sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  const id = `${NAFS_TEST_PREFIX}${randomUUID().slice(0, 8)}`;
  const description = [items.length ? `${NAFS_DISCLAIMER} (أسئلة من إعداد المدرسة، اعتمدها المعلم).` : '', official.length ? `أسئلة منقولة من ${OFFICIAL_SOURCE_LABEL} كما نُشرت، اختارها المعلم.` : ''].filter(Boolean).join(' ');
  await Assessment.create({ id, title, subject: cur.courseName || cur.name, description, institutionId, curriculumId: cur.id, questions,
    lifecycle: 'draft', publishedVersion: 0, hasUnpublishedChanges: true, status: 'upcoming', assessmentKind: 'practice', language: 'ar', duration: Math.max(10, Math.round(questions.length * 1.8)), createdBy: actor.id, updatedBy: actor.id });
  return { assessmentId: id, title, questions: questions.length, official: official.length };
}

/** PR 14: a teacher's image for one of the school's items (png, jpg or webp, up to 2 MB), with alt text in فصحى. The item goes back to
 *  draft: the teacher approves it again with its image. Kept in the database (sa_question_images) and served at an unguessable public
 *  address, like the official-form crops (no new storage service). */
export const QUESTION_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const questionImageUrl = (id: string) => `/api/sa-public/question-image/${id}`;

/** The bytes of a question image, by its unguessable id (null when unknown). */
export async function questionImage(id: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) return null;
  const img = await SaQuestionImage.findOne({ id }).select('mime data').lean();
  if (!img) return null;
  const d = img.data as unknown as Buffer | { buffer: Buffer };
  return { mime: img.mime, body: Buffer.isBuffer(d) ? d : Buffer.from(d.buffer) };
}
export async function setItemImage(actor: Actor, institutionId: string, id: string, file: { originalname: string; mimetype: string; size: number; buffer: Buffer } | undefined, altRaw: unknown) {
  if (!writer(actor)) throw new AppError('Forbidden', 403, 'FORBIDDEN');
  const doc = await SaNafsItem.findOne({ institutionId, id: String(id).slice(0, 80) });
  if (!doc) throw notFound();
  const alt = cleanText(altRaw, 300);
  if (!alt) throw bad('اكتب وصفاً نصياً للصورة (النص البديل) بالعربية');
  if (!file) throw bad('اختر صورة');
  if (file.size > QUESTION_IMAGE_MAX_BYTES) throw new AppError('حجم الصورة أكبر من 2 ميغابايت', 413, 'UPLOAD_SIZE_NOT_ALLOWED');
  if (!/\.(png|jpe?g|webp)$/i.test(file.originalname)) throw new AppError('الصورة: PNG أو JPG أو WebP فقط', 415, 'UPLOAD_TYPE_NOT_ALLOWED');
  let info: { safeFileName: string; contentType: string };
  try { info = validateImageUpload(file); } catch { throw new AppError('الملف ليس صورة صالحة من النوع المذكور', 415, 'UPLOAD_TYPE_NOT_ALLOWED'); }
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(info.contentType)) throw new AppError('الصورة: PNG أو JPG أو WebP فقط', 415, 'UPLOAD_TYPE_NOT_ALLOWED');
  const imageId = randomUUID();
  await SaQuestionImage.create({ id: imageId, institutionId, mime: info.contentType, size: file.size, data: file.buffer, createdBy: actor.id });
  doc.image = { url: questionImageUrl(imageId), alt, imageId };
  doc.status = 'draft'; doc.approvedBy = undefined; doc.approvedAt = undefined;
  await doc.save();
  // The previous image stays: a test built earlier may still show it.
  return view(doc.toObject() as ISaNafsItem);
}

export async function removeItemImage(actor: Actor, institutionId: string, id: string) {
  if (!writer(actor)) throw new AppError('Forbidden', 403, 'FORBIDDEN');
  const doc = await SaNafsItem.findOne({ institutionId, id: String(id).slice(0, 80) });
  if (!doc) throw notFound();
  doc.image = undefined; doc.status = 'draft'; doc.approvedBy = undefined; doc.approvedAt = undefined;
  await doc.save();
  return view(doc.toObject() as ISaNafsItem);
}

export const officialItems = (_actor: Actor, q: Record<string, unknown>) => listOfficial({ grade: [3, 6, 9].includes(Number(q.grade)) ? Number(q.grade) : undefined, subject: typeof q.subject === 'string' ? q.subject : undefined, lang: q.lang === 'en' ? 'en' : q.lang === 'all' ? undefined : 'ar' });

type Ans = { questionId: string; isCorrect?: boolean };
type Counts = { right: number; n: number };
const level = (c?: Counts) => {
  if (!c || c.n < 3) return { pct: c?.n ? Math.round((c.right / c.n) * 100) : null, answered: c?.n ?? 0, level: null, label: 'بيانات غير كافية' };
  const pct = Math.round((c.right / c.n) * 100); const l = READY.find((r) => pct >= r.min)!;
  return { pct, answered: c.n, level: l.key, label: l.label };
};

/** Readiness per class and per student, by branch, sub-branch and outcome: answers to approved items in released practice tests. */
export async function readiness(actor: Actor, institutionId: string, q: Record<string, unknown>) {
  const classes = await classesOf(actor, institutionId);
  const classId = typeof q.classId === 'string' && classes.some((c) => c.id === q.classId) ? q.classId : 'all';
  const inScope = classes.filter((c) => classId === 'all' || c.id === classId);
  const asgs = await Assignment.find({ institutionId, classId: { $in: inScope.map((c) => c.id) }, assessmentId: { $regex: `^${NAFS_TEST_PREFIX}` } }).select('id classId').lean();
  const classOf = new Map(asgs.map((a) => [a.id, a.classId]));
  const attempts = await AssessmentAttempt.find({ institutionId, assignmentId: { $in: asgs.map((a) => a.id) }, status: 'submitted', gradingStatus: { $in: ['released', 'finalized'] } }).select('studentId assignmentId answers').lean();
  const itemIds = [...new Set(attempts.flatMap((a) => ((a.answers ?? []) as Ans[]).map((x) => x.questionId)))];
  const items = new Map<string, { subject: string; grade: number; domain: string; subdomain: string; outcome?: string | null }>((await SaNafsItem.find({ institutionId, id: { $in: itemIds } }).select('id subject grade domain subdomain outcome').lean()).map((i) => [i.id, i]));
  for (const id of itemIds) { const o = officialItem(id); if (o && o.item.branch) items.set(id, { subject: o.item.subject, grade: o.form.grade, domain: o.item.branch, subdomain: o.item.subBranch ?? '', outcome: o.item.outcome }); }
  // The three levels, keyed by subject:grade:code.
  type Row = { key: string; level: 'branch' | 'subBranch' | 'outcome'; subject: string; grade: number; code: string; label: string; parent: string | null };
  const rows = new Map<string, Row>();
  const per = new Map<string, Map<string, Counts>>();
  const totals = new Map<string, Counts>();
  const studentClass = new Map<string, string>();
  const bump = (m: Map<string, Counts>, k: string, ok: boolean) => { const c = m.get(k) ?? { right: 0, n: 0 }; c.n += 1; if (ok) c.right += 1; m.set(k, c); };
  for (const a of attempts) {
    studentClass.set(a.studentId, classOf.get(a.assignmentId ?? '') ?? '');
    for (const x of (a.answers ?? []) as Ans[]) {
      const it = items.get(x.questionId); if (!it) continue;
      const p = placeOf(it); if (!p.branch) continue;
      const subj = NAFS_CATALOGUE.find((s) => s.key === it.subject)!;
      const base = `${it.subject}:${it.grade}`;
      const keys: Row[] = [{ key: `${base}:b${p.branch.code}`, level: 'branch', subject: subj.label, grade: it.grade, code: p.branch.code, label: p.branch.name, parent: null }];
      if (p.subBranch) keys.push({ key: `${base}:s${p.subBranch.code}`, level: 'subBranch', subject: subj.label, grade: it.grade, code: p.subBranch.code, label: subBranchName(p.subBranch), parent: keys[0].key });
      if (p.outcome) keys.push({ key: `${base}:o${p.outcome.code}`, level: 'outcome', subject: subj.label, grade: it.grade, code: p.outcome.code, label: p.outcome.text, parent: keys[keys.length - 1].key });
      const m = per.get(a.studentId) ?? new Map<string, Counts>(); per.set(a.studentId, m);
      for (const r of keys) { rows.set(r.key, r); bump(m, r.key, !!x.isCorrect); bump(totals, r.key, !!x.isCorrect); }
    }
  }
  const order = (r: Row) => `${r.subject}|${r.grade}|${r.level === 'outcome' ? r.code : r.code.padEnd(5, '~')}`;
  const all = [...rows.values()].sort((a, b) => order(a).localeCompare(order(b)));
  const branches = all.filter((r) => r.level === 'branch');
  const students = await Student.find({ institutionId, id: { $in: [...per.keys()] } }).select('id name').lean();
  return {
    disclaimer: NAFS_DISCLAIMER, note: READINESS_NOTE, classId, classes: classes.map((c) => ({ id: c.id, name: c.courseName })),
    rows: all.map((r) => ({ key: r.key, kind: r.level, subject: r.subject, grade: r.grade, code: r.code, name: r.label, parent: r.parent, ...level(totals.get(r.key)) })),
    // Kept from PR 12: the branch columns (the student table shows branches; the class table shows every level).
    domains: branches.map((b) => ({ key: b.key, subject: b.subject, label: b.label, code: b.code })),
    students: students.sort((a, b) => a.name.localeCompare(b.name, 'ar')).map((s) => ({
      id: s.id, name: s.name, classId: studentClass.get(s.id) ?? null,
      domains: branches.map((b) => ({ domain: b.key, ...level(per.get(s.id)?.get(b.key)) })),
      detail: all.map((r) => ({ key: r.key, ...level(per.get(s.id)?.get(r.key)) })).filter((d) => d.answered),
    })),
  };
}
