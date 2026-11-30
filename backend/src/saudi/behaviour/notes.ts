import { randomUUID } from 'crypto';
import { AppError } from '../../middleware/errorHandler';
import { AssessmentAttempt } from '../../models/AssessmentAttempt';
import { User } from '../../models/User';
import { classify, loadSaConfig, SA_SOURCES, type SaBehaviourSettings } from '../config';
import { SaBehaviourNote } from '../models';
import { studentsInScope } from '../parentReport/report';

// Behaviour notes (Saudi pack PR 6, docs/saudi/SAUDI_PACK.md). A teacher logs a quick note about a learner of their classes from a
// fixed list. No free text about health or family: the optional comment is at most 140 characters and refused when it mentions
// health, family, contact details or links. The periodic report (academic + behaviour) is for the principal (the school admin) and
// the student counsellors the school names in its settings (الموجّه الطلابي); a teacher sees only the learners of their classes.
export type Actor = { id: string; role: string };
const DAY = 86_400_000;
const bad = (m: string) => new AppError(m, 400, 'VALIDATION_ERROR');
const notFound = () => new AppError('Not found', 404, 'NOT_FOUND');

export const BEHAVIOUR_TYPES: { key: string; kind: 'positive' | 'followUp'; label: string; area: string }[] = [
  { key: 'participation', kind: 'positive', label: 'مشاركة فاعلة في الحصة', area: 'المشاركة' },
  { key: 'discipline', kind: 'positive', label: 'انضباط والتزام بالأنظمة', area: 'الانضباط' },
  { key: 'cooperation', kind: 'positive', label: 'تعاون مع الزملاء', area: 'التعاون' },
  { key: 'homework', kind: 'positive', label: 'إنجاز الواجبات بإتقان', area: 'الواجبات' },
  { key: 'initiative', kind: 'positive', label: 'مبادرة وتميز', area: 'المبادرة' },
  { key: 'respect', kind: 'positive', label: 'احترام وأدب في التعامل', area: 'الاحترام' },
  { key: 'participation_low', kind: 'followUp', label: 'ضعف المشاركة', area: 'المشاركة' },
  { key: 'discipline_issue', kind: 'followUp', label: 'عدم الانضباط في الصف', area: 'الانضباط' },
  { key: 'late', kind: 'followUp', label: 'التأخر عن الحصة', area: 'الانضباط' },
  { key: 'cooperation_low', kind: 'followUp', label: 'ضعف التعاون مع الزملاء', area: 'التعاون' },
  { key: 'homework_missing', kind: 'followUp', label: 'عدم إنجاز الواجبات', area: 'الواجبات' },
  { key: 'device_misuse', kind: 'followUp', label: 'استخدام غير مناسب للأجهزة', area: 'الانضباط' },
];
const typeOf = (key: string) => BEHAVIOUR_TYPES.find((t) => t.key === key);

// Words that would bring health, family or personal circumstances into a behaviour record. Normalised Arabic and English.
const SENSITIVE_AR = /(مرض|مريض|صحته|صحتها|صحيه|دواء|ادويه|علاج|مستشفي|مستشفى|طبيب|عياده|نفسي|اكتئاب|توحد|فرط الحركه|اعاقه|سكري|ربو|حساسيه|والد|طلاق|منفصل|يتيم|وفاه|توفي|فقر|ديون|سجن|شرطه|حامل|مذهب|قبيله|اسرته|اسرتها|عائلته|عائلتها|العائله|الاسره)/;
// Short words checked as whole words only (أمه، أبوه، أهله ...), and English words at word boundaries.
const SENSITIVE_WORDS = /(^|\s)(امه|ابوه|ابيه|اهله|اهلها|امها|ابوها)(\s|$)/;
const SENSITIVE_EN = /\b(ill|sick|illness|medic\w*|doctor|hospital|therap\w*|depress\w*|anxiety|adhd|autis\w*|divorc\w*|family|father|mother|parents?|pregnan\w*|police|religio\w*)\b/i;
const sensitive = (t: string) => SENSITIVE_AR.test(t) || SENSITIVE_WORDS.test(t) || SENSITIVE_EN.test(t);
const CONTACT = /(https?:|www\.|@|\d{6,})/i;
const norm = (s: string) => s.replace(/[ً-ٟـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');

/** The optional comment: trimmed, at most 140 characters, and refused (with the reason) when it is about health, family or contact. */
export function checkComment(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string') throw bad('التعليق غير صالح');
  const t = raw.replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return undefined;
  if (t.length > 140) throw bad('التعليق 140 حرفاً على الأكثر');
  if (sensitive(norm(t))) throw bad('لا يُكتب في ملاحظات السلوك شيء عن الصحة أو الأسرة أو الظروف الشخصية؛ اختر من القائمة أو تواصل مع الموجّه الطلابي.');
  if (CONTACT.test(t)) throw bad('لا يُكتب في التعليق رقم هاتف أو بريد أو رابط.');
  return t;
}

/** The behaviour mark of a period (UNVERIFIED default: إيجابي 80 + متميز 20): the base starts full and each follow-up note takes
 *  points off; each positive note adds points to the distinguished part, up to its maximum. */
export function behaviourMark(notes: { kind: string }[], s: SaBehaviourSettings) {
  const pos = notes.filter((n) => n.kind === 'positive').length; const fol = notes.filter((n) => n.kind === 'followUp').length;
  const base = Math.max(0, s.baseMax - fol * s.followUpPoints); const distinguished = Math.min(s.distinguishedMax, pos * s.positivePoints);
  return { positive: pos, followUp: fol, base, distinguished, mark: base + distinguished, max: s.baseMax + s.distinguishedMax };
}

/** Principal (school admin) or one of the school's student counsellors: the whole school. */
async function seesWholeSchool(actor: Actor, institutionId: string) {
  if (actor.role === 'admin' || actor.role === 'enara-admin') return true;
  return (await loadSaConfig(institutionId)).config.behaviour.counsellorIds.includes(actor.id);
}
async function learners(actor: Actor, institutionId: string) {
  const all = await seesWholeSchool(actor, institutionId);
  // Anyone else (an academic manager not named as a counsellor) sees no learner here.
  if (!all && actor.role !== 'teacher') return { all, students: [] };
  return { all, students: await studentsInScope(all ? { id: actor.id, role: 'admin' } : actor, institutionId) };
}

export async function behaviourCatalog(actor: Actor, institutionId: string) {
  const { config } = await loadSaConfig(institutionId);
  return { types: BEHAVIOUR_TYPES, settings: { ...config.behaviour, counsellorIds: undefined }, note: SA_SOURCES.behaviour.note, wholeSchool: await seesWholeSchool(actor, institutionId), canWrite: actor.role === 'teacher' || actor.role === 'admin' };
}

const riyadhDay = (d = new Date()) => new Date(d.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);

export async function addNote(actor: Actor, institutionId: string, raw: Record<string, unknown>) {
  const t = typeof raw.type === 'string' ? typeOf(raw.type) : undefined;
  if (!t) throw bad('اختر نوع الملاحظة من القائمة');
  const sid = String(raw.studentId ?? '');
  if (!(await studentsInScope(actor, institutionId)).some((s) => s.id === sid)) throw notFound(); // only the learners of my classes
  const today = riyadhDay();
  const date = typeof raw.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.date) && raw.date <= today && raw.date >= riyadhDay(new Date(Date.now() - 14 * DAY)) ? raw.date : today;
  const comment = checkComment(raw.comment);
  const n = await SaBehaviourNote.create({ id: `sab_${randomUUID().replace(/-/g, '')}`, institutionId, studentId: sid, teacherId: actor.id, kind: t.kind, type: t.key, ...(comment ? { comment } : {}), date });
  return { id: n.id, kind: n.kind, type: n.type, label: t.label, comment: n.comment ?? null, date: n.date };
}

/** The author may take a note back within 24 hours; the principal at any time. */
export async function deleteNote(actor: Actor, institutionId: string, id: string) {
  const n = await SaBehaviourNote.findOne({ id: String(id).slice(0, 60), institutionId });
  if (!n) throw notFound();
  const own = n.teacherId === actor.id && Date.now() - (n.createdAt?.getTime() ?? 0) < DAY;
  if (!own && actor.role !== 'admin' && actor.role !== 'enara-admin') throw new AppError('لا يمكن حذف هذه الملاحظة', 403, 'FORBIDDEN');
  await n.deleteOne();
  return { id: n.id, deleted: true };
}

/** The behaviour of one learner over a period (for the report screens and the parent report). */
export async function behaviourSummary(institutionId: string, studentId: string, from: string, to: string) {
  const { config } = await loadSaConfig(institutionId);
  const notes = await SaBehaviourNote.find({ institutionId, studentId, date: { $gte: from, $lte: to } }).sort({ date: -1, createdAt: -1 }).lean();
  const m = behaviourMark(notes, config.behaviour);
  const counts = new Map<string, number>(); for (const n of notes.filter((x) => x.kind === 'positive')) counts.set(n.type, (counts.get(n.type) ?? 0) + 1);
  return { ...m, highlights: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => typeOf(k)?.label ?? k), notes, settings: config.behaviour };
}

const period = (raw: { from?: unknown; to?: unknown }) => {
  const to = typeof raw.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.to) ? raw.to : riyadhDay();
  const from = typeof raw.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.from) && raw.from <= to ? raw.from : riyadhDay(new Date(Date.parse(`${to}T12:00:00Z`) - 29 * DAY));
  return { from, to };
};

export async function studentBehaviour(actor: Actor, institutionId: string, studentId: string, raw: { from?: unknown; to?: unknown }) {
  const { students } = await learners(actor, institutionId);
  const s = students.find((x) => x.id === studentId);
  if (!s) throw notFound();
  const p = period(raw);
  const sum = await behaviourSummary(institutionId, studentId, p.from, p.to);
  const teachers = await User.find({ _id: { $in: [...new Set(sum.notes.map((n) => n.teacherId))].filter((x) => /^[0-9a-f]{24}$/.test(x)) } }).select('name').lean();
  const nameOf = new Map(teachers.map((t) => [String(t._id), t.name]));
  return {
    student: s, period: p, mark: { positive: sum.positive, followUp: sum.followUp, base: sum.base, distinguished: sum.distinguished, mark: sum.mark, max: sum.max },
    notes: sum.notes.map((n) => ({ id: n.id, kind: n.kind, type: n.type, label: typeOf(n.type)?.label ?? n.type, comment: n.comment ?? null, date: n.date, teacher: nameOf.get(n.teacherId) ?? '', mine: n.teacherId === actor.id })),
  };
}

/** The periodic report: every learner in scope with the academic side (released results) and the behaviour side. */
export async function periodicReport(actor: Actor, institutionId: string, raw: { from?: unknown; to?: unknown; classId?: unknown }) {
  const { all, students } = await learners(actor, institutionId);
  const p = period(raw);
  const shown = typeof raw.classId === 'string' && raw.classId ? students.filter((s) => s.className === raw.classId) : students;
  const { config } = await loadSaConfig(institutionId);
  const ids = shown.map((s) => s.id);
  const notes = await SaBehaviourNote.find({ institutionId, studentId: { $in: ids }, date: { $gte: p.from, $lte: p.to } }).select('studentId kind').lean();
  const attempts = await AssessmentAttempt.find({ institutionId, studentId: { $in: ids }, status: 'submitted', gradingStatus: 'released' }).select('studentId score').lean();
  const rows = shown.map((s) => {
    const mine = notes.filter((n) => n.studentId === s.id); const sc = attempts.filter((a) => a.studentId === s.id && typeof a.score === 'number').map((a) => a.score as number);
    const avg = sc.length ? Math.round((sc.reduce((a, b) => a + b, 0) / sc.length) * 10) / 10 : null;
    return { ...s, academic: { tests: sc.length, average: avg, level: avg === null ? null : classify(avg, config.classificationLevels).label }, behaviour: behaviourMark(mine, config.behaviour) };
  });
  return { period: p, wholeSchool: all, classes: [...new Set(students.map((s) => s.className))].filter(Boolean), settings: config.behaviour, note: SA_SOURCES.behaviour.note, rows };
}

/** The school admin chooses the counsellors in the settings: the school's staff (names only). */
export async function staffList(institutionId: string) {
  const rows = await User.find({ institutionId, role: { $in: ['teacher', 'academic_manager'] }, status: 'active' }).select('name role').sort({ name: 1 }).lean();
  return { staff: rows.map((u) => ({ id: String(u._id), name: u.name, role: u.role })) };
}
