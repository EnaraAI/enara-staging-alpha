import { randomUUID } from 'crypto';
import { AppError } from '../../middleware/errorHandler';
import { User } from '../../models/User';
import { loadSaConfig, SA_SOURCES, TIME_TASKS, type TimeTask } from '../config';
import { SaTimeSession, SaTimeSurvey } from '../models';

// Time saved (Saudi pack PR 8, docs/saudi/SAUDI_PACK.md). For each kind of task, the school's manual-time baseline (default
// ESTIMATES, labelled as such; editable) against the time the teacher actually spent in ENARA: from opening the task's screen to
// saving / approving / sharing / building it, capped, finished tasks only. Plus a monthly one-question survey. The school dashboard
// and its CSV / printable case-study export are the evidence for the government route.
export type Actor = { id: string; role: string };
export const SESSION_CAP_MIN = 120;
const bad = (m: string) => new AppError(m, 400, 'VALIDATION_ERROR');
const notFound = () => new AppError('Not found', 404, 'NOT_FOUND');
export const SURVEY = {
  question: 'كم وفّرت من الوقت هذا الأسبوع؟',
  options: [
    { key: 'none', label: 'لم أوفّر وقتاً', hours: 0 },
    { key: 'lt1', label: 'أقل من ساعة', hours: 0.5 },
    { key: '1to2', label: 'من ساعة إلى ساعتين', hours: 1.5 },
    { key: '2to4', label: 'من ساعتين إلى أربع ساعات', hours: 3 },
    { key: 'gt4', label: 'أكثر من أربع ساعات', hours: 5 },
  ],
};
const monthOf = (d = new Date()) => new Date(d.getTime() + 3 * 3_600_000).toISOString().slice(0, 7); // Riyadh

export async function startTask(actor: Actor, institutionId: string, raw: Record<string, unknown>) {
  if (!TIME_TASKS.includes(raw.task as TimeTask)) throw bad('مهمة غير معروفة');
  const ref = typeof raw.ref === 'string' ? raw.ref.replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 80) : undefined;
  const s = await SaTimeSession.create({ id: `sat_${randomUUID().replace(/-/g, '')}`, institutionId, teacherId: actor.id, task: raw.task, ...(ref ? { ref } : {}), startedAt: new Date() });
  return { id: s.id };
}

/** The task was finished: its minutes (at least 1, at most the cap) and the baseline at that time. Once only. */
export async function finishTask(actor: Actor, institutionId: string, id: string, now = new Date()) {
  const s = await SaTimeSession.findOne({ id: String(id).slice(0, 60), institutionId, teacherId: actor.id });
  if (!s) throw notFound();
  if (s.endedAt) return { id: s.id, minutes: s.minutes, baseline: s.baseline, already: true };
  const { config } = await loadSaConfig(institutionId);
  const baseline = config.timeBaselines.find((b) => b.task === s.task)?.minutes ?? 0;
  const minutes = Math.max(1, Math.min(SESSION_CAP_MIN, Math.round((now.getTime() - s.startedAt.getTime()) / 60_000)));
  s.endedAt = now; s.minutes = minutes; s.baseline = baseline;
  await s.save();
  return { id: s.id, minutes, baseline, saved: Math.max(0, baseline - minutes) };
}

export async function surveyState(actor: Actor, institutionId: string) {
  const done = await SaTimeSurvey.findOne({ institutionId, teacherId: actor.id, month: monthOf() }).lean();
  return { due: actor.role === 'teacher' && !done, month: monthOf(), ...SURVEY, answered: done?.answer ?? null };
}

export async function answerSurvey(actor: Actor, institutionId: string, raw: Record<string, unknown>) {
  const o = SURVEY.options.find((x) => x.key === raw.answer);
  if (!o) throw bad('اختر إجابة من القائمة');
  await SaTimeSurvey.updateOne({ institutionId, teacherId: actor.id, month: monthOf() }, { $setOnInsert: { answer: o.key, hours: o.hours } }, { upsert: true });
  return { month: monthOf(), answer: o.key };
}

const monthRange = (m?: unknown) => {
  const month = typeof m === 'string' && /^\d{4}-\d{2}$/.test(m) ? m : 'all';
  if (month === 'all') return { month, from: new Date(0), to: new Date(8.64e15) };
  const [y, mo] = month.split('-').map(Number);
  return { month, from: new Date(Date.UTC(y, mo - 1, 1) - 3 * 3_600_000), to: new Date(Date.UTC(y, mo, 1) - 3 * 3_600_000) };
};

/** The dashboard: per task (done, average minutes in ENARA, baseline, minutes saved), per teacher, and the survey answers.
 *  A school admin sees the school; a teacher their own. */
export async function dashboard(actor: Actor, institutionId: string, raw: { month?: unknown }) {
  const all = actor.role === 'admin' || actor.role === 'enara-admin';
  const { month, from, to } = monthRange(raw.month);
  const { config } = await loadSaConfig(institutionId);
  const sessions = await SaTimeSession.find({ institutionId, endedAt: { $gte: from, $lt: to }, ...(all ? {} : { teacherId: actor.id }) }).select('teacherId task minutes baseline').lean();
  const saved = (x: { minutes?: number; baseline?: number }) => Math.max(0, (x.baseline ?? 0) - (x.minutes ?? 0));
  const tasks = config.timeBaselines.map((b) => {
    const s = sessions.filter((x) => x.task === b.task);
    const avg = s.length ? Math.round((s.reduce((n, x) => n + (x.minutes ?? 0), 0) / s.length) * 10) / 10 : null;
    return { task: b.task, label: b.label, baseline: b.minutes, done: s.length, averageMinutes: avg, savedMinutes: s.reduce((n, x) => n + saved(x), 0) };
  });
  const teacherIds = [...new Set(sessions.map((x) => x.teacherId))];
  const users = await User.find({ _id: { $in: teacherIds.filter((x) => /^[0-9a-f]{24}$/.test(x)) } }).select('name').lean();
  const nameOf = new Map(users.map((u) => [String(u._id), u.name]));
  const teachers = teacherIds.map((t) => { const s = sessions.filter((x) => x.teacherId === t); return { id: t, name: nameOf.get(t) ?? '', done: s.length, minutesInEnara: s.reduce((n, x) => n + (x.minutes ?? 0), 0), savedMinutes: s.reduce((n, x) => n + saved(x), 0) }; }).sort((a, b) => b.savedMinutes - a.savedMinutes);
  const surveys = await SaTimeSurvey.find({ institutionId, ...(month === 'all' ? {} : { month }), ...(all ? {} : { teacherId: actor.id }) }).select('answer hours').lean();
  return {
    month, wholeSchool: all, note: SA_SOURCES.timeBaselines.note, cap: SESSION_CAP_MIN,
    totals: { done: sessions.length, minutesInEnara: sessions.reduce((n, x) => n + (x.minutes ?? 0), 0), savedMinutes: tasks.reduce((n, t) => n + t.savedMinutes, 0) },
    tasks, teachers: all ? teachers : teachers.filter((t) => t.id === actor.id),
    survey: { question: SURVEY.question, answers: surveys.length, averageHoursPerWeek: surveys.length ? Math.round((surveys.reduce((n, s) => n + s.hours, 0) / surveys.length) * 10) / 10 : null, byOption: SURVEY.options.map((o) => ({ key: o.key, label: o.label, count: surveys.filter((s) => s.answer === o.key).length })) },
  };
}

const csvCell = (v: unknown) => { const t = String(v ?? ''); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
/** The case-study export (school admin): CSV with a BOM so Excel opens Arabic correctly. */
export async function exportCsv(actor: Actor, institutionId: string, raw: { month?: unknown }) {
  const d = await dashboard(actor, institutionId, raw);
  const rows: unknown[][] = [
    ['الشهر', d.month === 'all' ? 'كل الأشهر' : d.month],
    ['ملاحظة', d.note],
    [],
    ['المهمة', 'الوقت اليدوي التقديري (دقيقة)', 'عدد المهام المنجزة في إنارة', 'متوسط الوقت في إنارة (دقيقة)', 'الوقت الموفّر (دقيقة)'],
    ...d.tasks.map((t) => [t.label, t.baseline, t.done, t.averageMinutes ?? '', t.savedMinutes]),
    ['المجموع', '', d.totals.done, '', d.totals.savedMinutes],
    [],
    ['المعلم', 'المهام', 'الوقت في إنارة (دقيقة)', 'الوقت الموفّر (دقيقة)'],
    ...d.teachers.map((t) => [t.name, t.done, t.minutesInEnara, t.savedMinutes]),
    [],
    [d.survey.question, 'عدد الإجابات', d.survey.answers, 'متوسط الساعات أسبوعياً', d.survey.averageHoursPerWeek ?? ''],
    ...d.survey.byOption.map((o) => [o.label, o.count]),
  ];
  return { body: `﻿${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`, fileName: `enara-time-saved-${d.month}.csv` };
}
