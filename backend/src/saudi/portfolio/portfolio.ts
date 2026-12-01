import { randomUUID } from 'crypto';
import { Types } from 'mongoose';
import { AppError } from '../../middleware/errorHandler';
import { Assessment } from '../../models/Assessment';
import { AssessmentAttempt } from '../../models/AssessmentAttempt';
import { Assignment } from '../../models/Assignment';
import { CourseInstance } from '../../models/CourseInstance';
import { LessonPlan } from '../../models/LessonPlan';
import { User } from '../../models/User';
import { loadSaConfig, PLAN_LABELS, SA_SOURCES } from '../config';
import { SaBehaviourNote, SaPlan, SaPortfolioItem, SaReportShare, SaSpec } from '../models';
import { SA_LESSON_MARK } from '../lessons/lessons';

// The teacher performance file (ملف الإنجاز; Saudi pack PR 7, docs/saudi/SAUDI_PACK.md): the school's elements and weights
// (secondary source, editable), each with evidence (شواهد) gathered from what the teacher did in ENARA, plus what the teacher
// adds by hand (PLC records, initiatives, model lessons, with an optional small file). Printed as one file organised by element.
// Gathered evidence per element (by key): e6 lesson plans; e4 the strategies in them; e10 test analyses (tests with released
// results in the teacher's classes, and the plans drafted from them); e5 approved plans; e3 parent reports shared; e11 tests built
// from tables of specifications; e9 behaviour notes. A teacher sees their own file; the school admin reads any teacher's.
export type Actor = { id: string; role: string };
const bad = (m: string) => new AppError(m, 400, 'VALIDATION_ERROR');
const notFound = () => new AppError('Not found', 404, 'NOT_FOUND');
const DAY = 86_400_000;
export const MAX_FILE = 600_000;
const day = (d?: Date | string | null) => (d ? new Date(d).toISOString().slice(0, 10) : '');
export interface Evidence { source: string; title: string; date: string; detail?: string }

/** The teacher whose file is shown: oneself; the school admin may name any teacher of the school. */
async function whose(actor: Actor, institutionId: string, teacherId?: unknown) {
  const id = actor.role === 'admin' || actor.role === 'enara-admin' ? (typeof teacherId === 'string' && teacherId ? teacherId : actor.id) : actor.id;
  if (!Types.ObjectId.isValid(id)) throw notFound();
  const u = await User.findOne({ _id: id, institutionId, role: { $in: ['teacher', 'admin', 'academic_manager'] } }).select('name role').lean();
  if (!u) throw notFound();
  return { id, name: u.name };
}

/** The evidence ENARA gathered for one teacher since `from`, per element key. */
export async function gatherEvidence(institutionId: string, teacherId: string, from: Date): Promise<Record<string, Evidence[]>> {
  const out: Record<string, Evidence[]> = {};
  const push = (k: string, e: Evidence) => { (out[k] ??= []).push(e); };
  const plans = await LessonPlan.find({ institutionId, createdBy: teacherId, generatedBy: SA_LESSON_MARK, status: 'saved', updatedAt: { $gte: from } }).select('title updatedAt sections version').sort({ updatedAt: -1 }).limit(60).lean();
  const strategies = new Map<string, string>();
  for (const p of plans) {
    push('e6', { source: 'lesson_plan', title: `تحضير درس: ${p.title}`, date: day(p.updatedAt), detail: `النسخة ${p.version}` });
    for (const line of (p.sections.find((s) => s.kind === 'sa:strategies')?.content ?? '').split(/\n|،|,/)) { const t = line.trim(); if (t && !strategies.has(t)) strategies.set(t, `${p.title} (${day(p.updatedAt)})`); }
  }
  for (const [s, where] of [...strategies].slice(0, 30)) push('e4', { source: 'strategy', title: s, date: '', detail: `في تحضير: ${where}` });
  const classes = await CourseInstance.find({ institutionId, instructorIds: teacherId }).select('id').lean();
  const asgs = await Assignment.find({ institutionId, classId: { $in: classes.map((c) => c.id) } }).select('id assessmentId').lean();
  const released = await AssessmentAttempt.aggregate<{ _id: string; n: number; last: Date }>([
    { $match: { institutionId, assignmentId: { $in: asgs.map((a) => a.id) }, gradingStatus: 'released', submittedAt: { $gte: from } } },
    { $group: { _id: '$assessmentId', n: { $sum: 1 }, last: { $max: '$submittedAt' } } },
  ]);
  const tests = await Assessment.find({ institutionId, id: { $in: released.map((r) => r._id) } }).select('id title').lean();
  for (const r of released) push('e10', { source: 'test_analysis', title: `تحليل نتائج: ${tests.find((t) => t.id === r._id)?.title ?? r._id}`, date: day(r.last), detail: `${r.n} نتيجة` });
  const groupPlans = await SaPlan.find({ institutionId, createdBy: teacherId, updatedAt: { $gte: from } }).select('kind status assessmentId studentIds approvedAt updatedAt errorsWritten').lean();
  for (const p of groupPlans) {
    const t = tests.find((x) => x.id === p.assessmentId)?.title ?? (await Assessment.findOne({ institutionId, id: p.assessmentId }).select('title').lean())?.title ?? '';
    push('e10', { source: 'group_plan', title: `${PLAN_LABELS[p.kind]} (${p.status === 'approved' ? 'معتمدة' : 'مسودة'}): ${t}`, date: day(p.updatedAt), detail: `${p.studentIds.length} طالباً` });
    if (p.status === 'approved') push('e5', { source: 'approved_plan', title: `${PLAN_LABELS[p.kind]} معتمدة: ${t}`, date: day(p.approvedAt), detail: `${p.studentIds.length} طالباً${p.errorsWritten ? `، ${p.errorsWritten} مهارة للمتابعة مع المعلم الذكي` : ''}` });
  }
  const shares = await SaReportShare.countDocuments({ institutionId, createdBy: teacherId, createdAt: { $gte: from } });
  const lastShare = await SaReportShare.findOne({ institutionId, createdBy: teacherId, createdAt: { $gte: from } }).sort({ createdAt: -1 }).select('createdAt').lean();
  if (shares) push('e3', { source: 'parent_reports', title: `تقارير مستوى أُرسلت لأولياء الأمور: ${shares}`, date: day(lastShare?.createdAt), detail: 'عبر واتساب، برابط آمن مؤقت' });
  const specs = await SaSpec.find({ institutionId, createdBy: teacherId, assessmentId: { $exists: true }, updatedAt: { $gte: from } }).select('title totalItems build updatedAt').lean();
  for (const s of specs) push('e11', { source: 'spec_test', title: `اختبار مبني على جدول مواصفات: ${s.title}`, date: day(s.updatedAt), detail: `${s.totalItems} سؤالاً${s.build ? `، التغطية ${s.build.coveragePct}٪` : ''}` });
  const notes = await SaBehaviourNote.aggregate<{ _id: string; n: number }>([{ $match: { institutionId, teacherId, createdAt: { $gte: from } } }, { $group: { _id: '$kind', n: { $sum: 1 } } }]);
  if (notes.length) push('e9', { source: 'behaviour_notes', title: `ملاحظات سلوك مسجّلة: ${notes.reduce((n, x) => n + x.n, 0)}`, date: '', detail: `إيجابية ${notes.find((x) => x._id === 'positive')?.n ?? 0}، تحتاج متابعة ${notes.find((x) => x._id === 'followUp')?.n ?? 0}` });
  return out;
}

/** The whole file: elements (the school's labels and weights), gathered evidence and the teacher's own items, per element. */
export async function portfolio(actor: Actor, institutionId: string, raw: { teacherId?: unknown; days?: unknown }) {
  const t = await whose(actor, institutionId, raw.teacherId);
  const days = Math.min(400, Math.max(7, Number(raw.days) || 180));
  const from = new Date(Date.now() - days * DAY);
  const { config } = await loadSaConfig(institutionId);
  const auto = await gatherEvidence(institutionId, t.id, from);
  const items = await SaPortfolioItem.find({ institutionId, teacherId: t.id }).select('-file.data').sort({ date: -1 }).lean();
  return {
    teacher: t, period: { from: day(from), to: day(new Date()) }, note: SA_SOURCES.portfolioElements.note, evidenceNote: SA_SOURCES.portfolioEvidence.note, readOnly: t.id !== actor.id,
    elements: config.portfolioElements.map((e, i) => ({
      key: e.key, number: i + 1, label: e.label, weight: e.weight, auto: auto[e.key] ?? [],
      items: items.filter((x) => x.element === e.key).map((x) => ({ id: x.id, title: x.title, note: x.note ?? '', date: x.date, file: x.file ? { name: x.file.name, mime: x.file.mime, size: x.file.size } : null })),
    })),
  };
}

export async function teachers(institutionId: string) {
  const rows = await User.find({ institutionId, role: 'teacher', status: 'active' }).select('name').sort({ name: 1 }).lean();
  return { teachers: rows.map((u) => ({ id: String(u._id), name: u.name })) };
}

const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f<>]/g, '').trim().slice(0, max) : '');

/** The teacher adds an item to their own file: an element, a title, a note, and optionally a small PDF or image. */
export async function addItem(actor: Actor, institutionId: string, raw: Record<string, unknown>) {
  const { config } = await loadSaConfig(institutionId);
  if (!config.portfolioElements.some((e) => e.key === raw.element)) throw bad('اختر عنصراً من عناصر ملف الإنجاز');
  const title = clean(raw.title, 160);
  if (!title) throw bad('العنوان مطلوب');
  const date = typeof raw.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.date) ? raw.date : day(new Date());
  let file: { name: string; mime: string; size: number; data: Buffer } | undefined;
  if (raw.file && typeof raw.file === 'object') {
    const f = raw.file as Record<string, unknown>;
    const mime = String(f.mime ?? '');
    if (!['application/pdf', 'image/png', 'image/jpeg'].includes(mime)) throw bad('الملف: PDF أو PNG أو JPEG فقط');
    const data = Buffer.from(String(f.data ?? '').replace(/^data:[^,]*,/, ''), 'base64');
    if (!data.length || data.length > MAX_FILE) throw bad('الملف: حتى 600 كيلوبايت');
    // The bytes must be what the type says (no renamed files).
    const sig = mime === 'application/pdf' ? data.subarray(0, 4).toString('latin1') === '%PDF' : mime === 'image/png' ? data.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) : data[0] === 0xff && data[1] === 0xd8;
    if (!sig) throw bad('محتوى الملف لا يطابق نوعه');
    file = { name: clean(f.name, 160) || 'file', mime, size: data.length, data };
  }
  const item = await SaPortfolioItem.create({ id: `sapf_${randomUUID().replace(/-/g, '')}`, institutionId, teacherId: actor.id, element: String(raw.element), title, note: clean(raw.note, 1000) || undefined, date, ...(file ? { file } : {}) });
  return { id: item.id, element: item.element, title: item.title };
}

export async function deleteItem(actor: Actor, institutionId: string, id: string) {
  const r = await SaPortfolioItem.deleteOne({ id: String(id).slice(0, 60), institutionId, teacherId: actor.id });
  if (!r.deletedCount) throw notFound();
  return { id, deleted: true };
}

/** An item's file: its teacher, or the school admin. */
export async function itemFile(actor: Actor, institutionId: string, id: string) {
  const it = await SaPortfolioItem.findOne({ id: String(id).slice(0, 60), institutionId }).lean();
  if (!it?.file || (it.teacherId !== actor.id && actor.role !== 'admin' && actor.role !== 'enara-admin')) throw notFound();
  // A lean read gives the stored bytes as a BSON Binary (its .buffer), or a Buffer.
  const d = it.file.data as unknown as Buffer | { buffer: Uint8Array };
  return { body: Buffer.isBuffer(d) ? d : Buffer.from(d.buffer), mime: it.file.mime, name: it.file.name };
}
