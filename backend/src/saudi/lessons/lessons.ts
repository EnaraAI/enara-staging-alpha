import { randomUUID } from 'crypto';
import { AppError } from '../../middleware/errorHandler';
import { CourseInstance } from '../../models/CourseInstance';
import { Curriculum } from '../../models/Curriculum';
import { LearningObjective } from '../../models/LearningObjective';
import { LessonPlan, type ILessonPlan, type ILessonPlanSection } from '../../models/LessonPlan';
import { loadSaConfig, SA_SOURCES } from '../config';
import { SaSpec } from '../models';

// Lesson plans on the school's Saudi template (Saudi pack PR 4, docs/saudi/SAUDI_PACK.md). They are ordinary lesson plans of the
// existing lesson planner (lesson_plans; one section per template field, kind 'sa:<field key>'), so they also show in the planner.
// No official MOE lesson-plan form was found: the fields are the ones commonly used, which the school renames, adds or hides in its
// settings, and every screen says it is not an official form. A plan can take its objectives from a table of specifications.
export type Actor = { id: string; role: string };
export const SA_LESSON_MARK = 'sa-lesson-template-v1';
const bad = (m: string) => new AppError(m, 400, 'VALIDATION_ERROR');
const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f<>]/g, '').trim().slice(0, max) : '');

async function curriculaInScope(actor: Actor, institutionId: string) {
  const own = actor.role === 'teacher' ? (await CourseInstance.find({ institutionId, instructorIds: actor.id }).select('curriculumId courseName').lean()) : null;
  const ids = own ? [...new Set(own.map((c) => c.curriculumId).filter(Boolean))] as string[] : null;
  return Curriculum.find({ institutionId, ...(ids ? { id: { $in: ids } } : {}) }).select('id name courseName chapters.id chapters.title').lean();
}

/** The school's template, the teacher's subjects (lessons, objectives) and their tables of specifications. */
export async function lessonOptions(actor: Actor, institutionId: string) {
  const { config } = await loadSaConfig(institutionId);
  const curricula = await curriculaInScope(actor, institutionId);
  const objectives = await LearningObjective.find({ institutionId, curriculumId: { $in: curricula.map((c) => c.id) }, status: 'approved' }).select('id curriculumId code title lessonIds').sort({ code: 1 }).lean();
  const specs = await SaSpec.find({ institutionId, curriculumId: { $in: curricula.map((c) => c.id) }, ...(actor.role === 'teacher' ? { createdBy: actor.id } : {}) }).select('id title curriculumId topics').sort({ updatedAt: -1 }).limit(50).lean();
  return {
    fields: config.lessonTemplate.filter((f) => !f.hidden), note: SA_SOURCES.lessonTemplate.note,
    subjects: curricula.map((c) => ({
      curriculumId: c.id, name: c.courseName || c.name,
      lessons: (c.chapters ?? []).map((ch) => ({ id: ch.id, title: ch.title })),
      objectives: objectives.filter((o) => o.curriculumId === c.id).map((o) => ({ id: o.id, title: o.title, lessonIds: o.lessonIds ?? [] })),
      specs: specs.filter((s) => s.curriculumId === c.id).map((s) => ({ id: s.id, title: s.title, objectiveIds: s.topics.map((t) => t.objectiveId) })),
    })),
  };
}

/** A behavioural objective in the usual form: "أن + verb ..." (kept as written when the teacher already wrote one). */
export const behavioural = (title: string) => (/^أن\s/.test(title.trim()) ? title.trim() : `أن يتمكّن الطالب من ${title.trim()}`);

const view = (p: ILessonPlan, labels: Map<string, string>) => ({
  id: p.id, title: p.title, curriculumId: p.curriculumId, lessonId: p.lessonId ?? null, objectiveIds: p.objectiveIds, durationMinutes: p.durationMinutes,
  learnerLevel: p.learnerLevel, status: p.status, version: p.version, specId: (p.preferences ?? '').startsWith('spec:') ? (p.preferences ?? '').slice(5) : null, updatedAt: p.updatedAt,
  sections: p.sections.filter((s) => s.kind.startsWith('sa:')).map((s) => ({ key: s.kind.slice(3), label: labels.get(s.kind.slice(3)) ?? s.title, content: s.content })),
});

async function labelsOf(institutionId: string) {
  const { config } = await loadSaConfig(institutionId);
  return { config, labels: new Map(config.lessonTemplate.map((f) => [f.key, f.label])) };
}

/** A new plan on the template: objectives (from the lesson, or a table of specifications) written as behavioural objectives. */
export async function createLesson(actor: Actor, institutionId: string, raw: Record<string, unknown>) {
  const curricula = await curriculaInScope(actor, institutionId);
  const cur = curricula.find((c) => c.id === raw.curriculumId);
  if (!cur) throw bad('اختر مادة من موادك');
  const title = clean(raw.title, 160);
  if (!title) throw bad('عنوان الدرس مطلوب');
  const lessonId = typeof raw.lessonId === 'string' && cur.chapters?.some((c) => c.id === raw.lessonId) ? raw.lessonId : undefined;
  let objectiveIds: string[] = [];
  let specId: string | undefined;
  if (typeof raw.specId === 'string' && raw.specId) {
    const spec = await SaSpec.findOne({ institutionId, id: raw.specId, curriculumId: cur.id }).select('id topics').lean();
    if (!spec) throw bad('جدول المواصفات غير موجود في هذه المادة');
    specId = spec.id; objectiveIds = spec.topics.map((t) => t.objectiveId);
  }
  if (Array.isArray(raw.objectiveIds)) objectiveIds = [...new Set([...objectiveIds, ...raw.objectiveIds.filter((x): x is string => typeof x === 'string')])];
  if (!objectiveIds.length && lessonId) objectiveIds = (await LearningObjective.find({ institutionId, curriculumId: cur.id, lessonIds: lessonId }).select('id').lean()).map((o) => o.id);
  const objectives = await LearningObjective.find({ institutionId, curriculumId: cur.id, id: { $in: objectiveIds } }).select('id title').lean();
  const minutes = Number(raw.durationMinutes ?? 45);
  if (!Number.isInteger(minutes) || minutes < 10 || minutes > 240) throw bad('مدة الدرس من 10 إلى 240 دقيقة');
  const { config } = await labelsOf(institutionId);
  const sections: ILessonPlanSection[] = config.lessonTemplate.filter((f) => !f.hidden).map((f) => ({
    id: `s${randomUUID().slice(0, 8)}`, kind: `sa:${f.key}`, title: f.label, origin: 'teacher',
    content: f.key === 'objectives' ? objectives.map((o) => behavioural(o.title)).join('\n') : f.key === 'lessonPath' ? [cur.courseName || cur.name, cur.chapters?.find((c) => c.id === lessonId)?.title].filter(Boolean).join(' ← ') : '',
  }));
  const plan = await LessonPlan.create({
    id: `lp_${randomUUID().replace(/-/g, '')}`, institutionId, curriculumId: cur.id, lessonId, objectiveIds: objectives.map((o) => o.id), title, durationMinutes: minutes,
    learnerLevel: clean(raw.className, 80), language: 'ar', sections, status: 'draft', version: 0, versions: [], generatedBy: SA_LESSON_MARK, createdBy: actor.id,
    ...(specId ? { preferences: `spec:${specId}` } : {}),
  });
  return view(plan.toObject() as ILessonPlan, (await labelsOf(institutionId)).labels);
}

async function myLesson(actor: Actor, institutionId: string, id: string, write = false) {
  const plan = await LessonPlan.findOne({ id: String(id).slice(0, 80), institutionId, generatedBy: SA_LESSON_MARK });
  // As in the lesson planner: plans are private to their author; a school admin may read the school's.
  if (!plan || (plan.createdBy !== actor.id && (write || actor.role === 'teacher'))) throw new AppError('Lesson plan not found', 404, 'NOT_FOUND');
  return plan;
}

export async function listLessons(actor: Actor, institutionId: string) {
  const rows = await LessonPlan.find({ institutionId, generatedBy: SA_LESSON_MARK, status: { $ne: 'archived' }, ...(actor.role === 'admin' || actor.role === 'enara-admin' ? {} : { createdBy: actor.id }) }).sort({ updatedAt: -1 }).limit(100).lean();
  const { labels } = await labelsOf(institutionId);
  return { lessons: rows.map((p) => { const v = view(p as unknown as ILessonPlan, labels); return { id: v.id, title: v.title, curriculumId: v.curriculumId, status: v.status, version: v.version, updatedAt: v.updatedAt }; }) };
}

export async function getLesson(actor: Actor, institutionId: string, id: string) {
  const plan = await myLesson(actor, institutionId, id);
  const { labels, config } = await labelsOf(institutionId);
  const objectives = await LearningObjective.find({ institutionId, id: { $in: plan.objectiveIds } }).select('id code title').lean();
  const cur = await Curriculum.findOne({ institutionId, id: plan.curriculumId }).select('name courseName chapters.id chapters.title').lean();
  return { lesson: view(plan.toObject() as ILessonPlan, labels), subject: cur?.courseName || cur?.name || '', lessonTitle: cur?.chapters?.find((c) => c.id === plan.lessonId)?.title ?? null, objectives, note: SA_SOURCES.lessonTemplate.note, hiddenFields: config.lessonTemplate.filter((f) => f.hidden).map((f) => f.key) };
}

/** The teacher's edits: title, class, minutes and each field's text (only the template's own fields). */
export async function updateLesson(actor: Actor, institutionId: string, id: string, raw: Record<string, unknown>) {
  const plan = await myLesson(actor, institutionId, id, true);
  const { config, labels } = await labelsOf(institutionId);
  if (raw.title !== undefined) { const t = clean(raw.title, 160); if (!t) throw bad('عنوان الدرس مطلوب'); plan.title = t; }
  if (raw.className !== undefined) plan.learnerLevel = clean(raw.className, 80);
  if (raw.durationMinutes !== undefined) { const m = Number(raw.durationMinutes); if (!Number.isInteger(m) || m < 10 || m > 240) throw bad('مدة الدرس من 10 إلى 240 دقيقة'); plan.durationMinutes = m; }
  if (raw.sections !== undefined) {
    if (!Array.isArray(raw.sections) || raw.sections.length > 20) throw bad('الحقول غير صالحة');
    const known = new Set(config.lessonTemplate.map((f) => f.key));
    for (const s of raw.sections as Record<string, unknown>[]) {
      const key = typeof s?.key === 'string' ? s.key : '';
      if (!known.has(key)) throw bad(`حقل غير موجود في نموذج المدرسة: ${key.slice(0, 40)}`);
      const content = clean(s.content, 4000);
      const existing = plan.sections.find((x) => x.kind === `sa:${key}`);
      if (existing) { existing.content = content; existing.title = labels.get(key) ?? existing.title; existing.origin = 'teacher'; }
      else plan.sections.push({ id: `s${randomUUID().slice(0, 8)}`, kind: `sa:${key}`, title: labels.get(key) ?? key, content, origin: 'teacher' });
    }
    plan.markModified('sections');
  }
  await plan.save();
  return view(plan.toObject() as ILessonPlan, labels);
}

/** Saves a version (as the lesson planner does): the plan counts as prepared. */
export async function saveLessonVersion(actor: Actor, institutionId: string, id: string) {
  const plan = await myLesson(actor, institutionId, id, true);
  if (!plan.sections.some((s) => s.content.trim())) throw bad('اكتب محتوى حقل واحد على الأقل قبل الحفظ');
  plan.version += 1;
  plan.versions.push({ version: plan.version, title: plan.title, sections: JSON.parse(JSON.stringify(plan.sections)), savedAt: new Date(), savedBy: actor.id });
  plan.status = 'saved';
  await plan.save();
  return view(plan.toObject() as ILessonPlan, (await labelsOf(institutionId)).labels);
}
