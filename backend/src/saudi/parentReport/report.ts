import { createHmac, randomUUID, timingSafeEqual } from 'crypto';
import { getConfig } from '../../config/env';
import { AppError } from '../../middleware/errorHandler';
import { AssessmentAttempt } from '../../models/AssessmentAttempt';
import { Batch } from '../../models/Batch';
import { CourseInstance } from '../../models/CourseInstance';
import { ErrorToWorkOn } from '../../models/ErrorToWorkOn';
import { Institution } from '../../models/Institution';
import { LearningObjective } from '../../models/LearningObjective';
import { ParentLearnerLink } from '../../models/ParentLearnerLink';
import { ParentProfile } from '../../models/ParentProfile';
import { Student } from '../../models/Student';
import { StudentObjectiveMastery } from '../../models/StudentObjectiveMastery';
import { User } from '../../models/User';
import { fallbackRec } from '../../parents/recommendations';
import type { Family } from '../../parents/subjects';
import { SchoolDailyAttendance } from '../../schoolApp/models';
import { classify, loadSaConfig } from '../config';
import { saFeatureOn } from '../flags';
import { SaReportShare } from '../models';

// A learner's report for their parents (Saudi pack PR 5, docs/saudi/SAUDI_PACK.md): strengths, skills that need support (from mastery
// and the teacher's approved plans), home recommendations (the parents app's own code-written suggestions, parents/recommendations),
// released results, attendance, and behaviour once that feature exists for the school (otherwise hidden).
// The teacher shares it on WhatsApp: a wa.me / whatsapp:// link with a short formal message and a signed, expiring link to the report.
// Nothing is sent by ENARA; the teacher reviews the text in WhatsApp. The phone comes only from the guardian's own contact (the parent
// profile's WhatsApp number); without one, WhatsApp opens with no number.
export type Actor = { id: string; role: string };
const DAY = 86_400_000;
export const SHARE_DAYS = 14;
const notFound = () => new AppError('Not found', 404, 'NOT_FOUND');
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : 0);

/** The learners this person may report on: a teacher, the groups of the classes they teach; a school admin, the school. */
export async function studentsInScope(actor: Actor, institutionId: string) {
  const batchIds = actor.role === 'teacher' ? (await CourseInstance.find({ institutionId, instructorIds: actor.id }).select('batchId').lean()).map((c) => c.batchId).filter(Boolean) as string[] : null;
  const students = await Student.find({ institutionId, archivedAt: { $exists: false }, ...(batchIds ? { batchId: { $in: batchIds } } : {}) }).select('id name grade batchId').sort({ name: 1 }).lean();
  const batches = await Batch.find({ institutionId, id: { $in: [...new Set(students.map((s) => s.batchId).filter(Boolean))] } }).select('id name').lean();
  const nameOf = new Map(batches.map((b) => [b.id, b.name]));
  return students.map((s) => ({ id: s.id, name: s.name, grade: s.grade ?? '', className: (s.batchId && nameOf.get(s.batchId)) || '' }));
}

const familyOf = (subject: string): Family => (/رياضيات/.test(subject) ? 'maths' : /علوم/.test(subject) ? 'science' : /لغ|عربي|إنجليزي|انجليزي/.test(subject) ? 'language' : 'general');

/** The report's content, for the teacher's screen and the parent's link alike (same data, same wording). */
export async function buildReport(institutionId: string, studentId: string, now = new Date()) {
  const s = await Student.findOne({ institutionId, id: studentId }).select('id name grade batchId learnerAgeBand').lean() as { id: string; name: string; grade?: string; batchId?: string; learnerAgeBand?: string } | null;
  if (!s) throw notFound();
  const [school, batch, { config }] = await Promise.all([
    Institution.findOne({ id: institutionId }).select('name').lean(),
    s.batchId ? Batch.findOne({ id: s.batchId }).select('name').lean() : null,
    loadSaConfig(institutionId),
  ]);
  const from = new Date(now.getTime() - 90 * DAY);
  // Released results only (what the parent may see).
  const attempts = await AssessmentAttempt.find({ institutionId, studentId, status: 'submitted', gradingStatus: 'released', submittedAt: { $gte: from } }).select('assessmentId assessmentTitle subject score answers').sort({ submittedAt: -1 }).limit(20).lean();
  const { Assessment } = await import('../../models/Assessment');
  const tests = await Assessment.find({ institutionId, id: { $in: attempts.map((a) => a.assessmentId) } }).select('id questions.id questions.objectiveIds').lean();
  // Mastery per objective: from released answers, then the mastery model when it has a value.
  const perObjective = new Map<string, { got: number; of: number; subject: string }>();
  for (const a of attempts) {
    const t = tests.find((x) => x.id === a.assessmentId);
    for (const ans of a.answers ?? []) {
      const oid = t?.questions?.find((q) => q.id === ans.questionId)?.objectiveIds?.[0];
      if (!oid) continue;
      const cur = perObjective.get(oid) ?? { got: 0, of: 0, subject: a.subject ?? '' };
      cur.got += typeof ans.points === 'number' && typeof ans.maxPoints === 'number' && ans.maxPoints > 0 ? ans.points / ans.maxPoints : ans.isCorrect ? 1 : 0;
      cur.of += 1; perObjective.set(oid, cur);
    }
  }
  const mastery = await StudentObjectiveMastery.find({ studentId, masteryEstimate: { $ne: null } }).select('objectiveId masteryEstimate').lean();
  const planned = await ErrorToWorkOn.find({ studentId, errorCode: 'teacher_plan', status: 'open' }).select('objectiveId errorLabel').lean();
  const objIds = [...new Set([...perObjective.keys(), ...mastery.map((m) => m.objectiveId), ...planned.map((p) => p.objectiveId)])];
  const objectives = await LearningObjective.find({ id: { $in: objIds } }).select('id title curriculumId').lean();
  const titleOf = new Map(objectives.map((o) => [o.id, o.title]));
  const score = new Map<string, number>();
  for (const [oid, v] of perObjective) score.set(oid, pct(v.got, v.of));
  for (const m of mastery) if (!score.has(m.objectiveId) && typeof m.masteryEstimate === 'number') score.set(m.objectiveId, Math.round(m.masteryEstimate * 100));
  const subjectOf = (oid: string) => perObjective.get(oid)?.subject ?? '';
  const strengths = [...score].filter(([, v]) => v >= 80).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([oid, v]) => ({ objectiveId: oid, title: titleOf.get(oid) ?? oid, pct: v, subject: subjectOf(oid) }));
  const plannedIds = new Set(planned.map((p) => p.objectiveId));
  const support = [
    ...planned.map((p) => ({ objectiveId: p.objectiveId, title: titleOf.get(p.objectiveId) ?? p.objectiveId, pct: score.get(p.objectiveId) ?? null, subject: subjectOf(p.objectiveId), fromPlan: true })),
    ...[...score].filter(([oid, v]) => v < 65 && !plannedIds.has(oid)).sort((a, b) => a[1] - b[1]).map(([oid, v]) => ({ objectiveId: oid, title: titleOf.get(oid) ?? oid, pct: v, subject: subjectOf(oid), fromPlan: false })),
  ].slice(0, 5);
  const first = s.name.split(' ')[0];
  const tier = s.learnerAgeBand === 'child' ? 'kid' as const : '13plus' as const;
  const rec = (f: Parameters<typeof fallbackRec>[0], subject: string) => { const r = fallbackRec(f, { name: first, subject: { en: subject, ar: subject || 'المادة' }, family: familyOf(subject), tier }); return { do: r.do.ar, why: r.why.ar, say: r.say.ar }; };
  const recommendations = [
    ...support.slice(0, 2).map((x) => rec({ kind: 'error', topic: x.title }, x.subject)),
    ...strengths.slice(0, 1).map((x) => rec({ kind: 'celebrate', topic: x.title, score: x.pct }, x.subject)),
  ];
  const results = attempts.slice(0, 6).map((a) => ({ title: a.assessmentTitle ?? '', subject: a.subject ?? '', score: a.score ?? null, level: typeof a.score === 'number' ? classify(a.score, config.classificationLevels).label : null }));
  const days = await SchoolDailyAttendance.find({ institutionId, studentId, date: { $gte: from.toISOString().slice(0, 10) } }).select('status').lean();
  const attendance = days.length ? { days: days.length, present: days.filter((d) => d.status === 'present').length, absent: days.filter((d) => d.status === 'absent').length, late: days.filter((d) => d.status === 'late').length, excused: days.filter((d) => d.status === 'excused').length } : null;
  return {
    school: { name: school?.name ?? '', logoDataUrl: config.logoDataUrl ?? null },
    student: { firstName: first, name: s.name, grade: s.grade ?? '', className: batch?.name ?? '' },
    period: { from: from.toISOString().slice(0, 10), to: now.toISOString().slice(0, 10) },
    strengths, support, recommendations, results, attendance,
    // PR 6: behaviour over the same period, only when behaviour notes are on for the school (hidden otherwise).
    behaviour: saFeatureOn('behaviour', institutionId) ? await (async () => {
      const { behaviourSummary } = await import('../behaviour/notes');
      const b = await behaviourSummary(institutionId, studentId, from.toISOString().slice(0, 10), now.toISOString().slice(0, 10));
      return { positive: b.positive, followUp: b.followUp, mark: b.mark, max: b.max, highlights: b.highlights } as Record<string, unknown>;
    })() : null,
  };
}

async function inScope(actor: Actor, institutionId: string, studentId: string) {
  if (!(await studentsInScope(actor, institutionId)).some((s) => s.id === studentId)) throw notFound();
}

/** The guardian's WhatsApp number, only from the parent's own profile (active link, the owner first). Digits only, or null. */
export async function guardianPhone(institutionId: string, studentId: string): Promise<string | null> {
  const links = await ParentLearnerLink.find({ institutionId, studentId, status: 'active' }).select('parentUserId role').lean();
  links.sort((a, b) => (a.role === 'owner' ? -1 : 0) - (b.role === 'owner' ? -1 : 0));
  for (const l of links) {
    const p = await ParentProfile.findOne({ userId: l.parentUserId }).select('whatsappNumber').lean();
    const d = (p?.whatsappNumber ?? '').replace(/[^\d]/g, '').replace(/^00/, '');
    if (/^\d{8,15}$/.test(d)) return d;
  }
  return null;
}

/** The short formal message the teacher reviews (and can change) before WhatsApp opens. {link} is replaced by the report link. */
export function defaultMessage(studentFirst: string, schoolName: string, teacherName: string) {
  return `السلام عليكم ورحمة الله وبركاته،\nولي أمر الطالب ${studentFirst} المحترم،\nنضع بين أيديكم تقرير مستوى ابنكم في ${schoolName}، ويتضمن نقاط القوة والمهارات التي تحتاج إلى دعم وتوصيات للمتابعة في المنزل:\n{link}\nيبقى الرابط صالحاً ${SHARE_DAYS} يوماً.\nمع خالص التحية،\n${teacherName}`;
}

export async function reportForStaff(actor: Actor, institutionId: string, studentId: string) {
  await inScope(actor, institutionId, studentId);
  const report = await buildReport(institutionId, studentId);
  const teacher = await User.findById(actor.id).select('name').lean().catch(() => null) as { name?: string } | null;
  const phone = await guardianPhone(institutionId, studentId);
  return { report, share: { message: defaultMessage(report.student.firstName, report.school.name, teacher?.name ?? 'معلم الفصل'), hasPhone: !!phone, days: SHARE_DAYS } };
}

// ---------------------------------------------------------------- signed links
const secret = () => createHmac('sha256', getConfig().jwtSecret).update('enara:sa-parent-report:v1').digest();
const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');
export function signToken(shareId: string, exp: Date): string {
  const payload = `${shareId}.${Math.floor(exp.getTime() / 1000)}`;
  return `${b64(payload)}.${b64(createHmac('sha256', secret()).update(payload).digest()).slice(0, 32)}`;
}
export function verifyToken(token: string, now = new Date()): string | null {
  const m = /^([A-Za-z0-9_-]{8,120})\.([A-Za-z0-9_-]{32})$/.exec(String(token ?? ''));
  if (!m) return null;
  const payload = Buffer.from(m[1], 'base64url').toString('utf8');
  const want = b64(createHmac('sha256', secret()).update(payload).digest()).slice(0, 32);
  if (want.length !== m[2].length || !timingSafeEqual(Buffer.from(want), Buffer.from(m[2]))) return null;
  const [id, exp] = payload.split('.');
  if (!/^sar_[0-9a-f]{32}$/.test(id ?? '') || !(Number(exp) * 1000 > now.getTime())) return null;
  return id;
}

/** The teacher shares: a share row, the signed link, and the WhatsApp link with the reviewed message (nothing is sent by ENARA). */
export async function shareReport(actor: Actor, institutionId: string, studentId: string, raw: { message?: unknown; app?: unknown }, origin: string) {
  await inScope(actor, institutionId, studentId);
  const exp = new Date(Date.now() + SHARE_DAYS * DAY);
  const share = await SaReportShare.create({ id: `sar_${randomUUID().replace(/-/g, '')}`, institutionId, studentId, createdBy: actor.id, channel: 'whatsapp', expiresAt: exp });
  const url = `${origin}/sa/r/${signToken(share.id, exp)}`;
  const msg = typeof raw.message === 'string' && raw.message.trim() ? raw.message.replace(/[\u0000-\u0009\u000b-\u001f<>]/g, '').slice(0, 1200) : '';
  const text = (msg.includes('{link}') ? msg.replace('{link}', url) : `${msg}\n${url}`).trim();
  const phone = await guardianPhone(institutionId, studentId);
  const q = encodeURIComponent(text);
  return {
    url, expiresAt: exp, hasPhone: !!phone,
    whatsapp: phone ? `https://wa.me/${phone}?text=${q}` : `https://wa.me/?text=${q}`,
    whatsappApp: phone ? `whatsapp://send?phone=${phone}&text=${q}` : `whatsapp://send?text=${q}`,
  };
}

/** The parent's view through the link: valid signature, not expired, not revoked, and the school still has the feature on. */
export async function reportByToken(token: string) {
  const id = verifyToken(token);
  if (!id) throw notFound();
  const share = await SaReportShare.findOneAndUpdate({ id, revokedAt: { $exists: false }, expiresAt: { $gt: new Date() } }, { $inc: { opened: 1 } }, { new: true }).lean();
  if (!share || !saFeatureOn('parents', share.institutionId)) throw notFound();
  return { report: await buildReport(share.institutionId, share.studentId), expiresAt: share.expiresAt };
}

export async function listShares(actor: Actor, institutionId: string, studentId: string) {
  await inScope(actor, institutionId, studentId);
  const rows = await SaReportShare.find({ institutionId, studentId }).sort({ createdAt: -1 }).limit(20).lean();
  return { shares: rows.map((r) => ({ id: r.id, createdAt: r.createdAt, expiresAt: r.expiresAt, revoked: !!r.revokedAt, opened: r.opened ?? 0 })) };
}

export async function revokeShare(actor: Actor, institutionId: string, shareId: string) {
  const r = await SaReportShare.findOne({ id: String(shareId).slice(0, 60), institutionId });
  if (!r) throw notFound();
  await inScope(actor, institutionId, r.studentId);
  r.revokedAt = new Date(); await r.save();
  return { id: r.id, revoked: true };
}
