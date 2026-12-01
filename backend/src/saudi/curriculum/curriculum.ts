import { randomUUID } from 'crypto';
import { AppError } from '../../middleware/errorHandler';
import { Curriculum } from '../../models/Curriculum';
import { LearningObjective } from '../../models/LearningObjective';
import { askForJson } from '../../services/aiJson';
import { logger } from '../../utils/logging';
import { aiNotice } from '../analysis/plans';
import { saFeatureOn } from '../flags';
import { SaBook, type ISaBook, type ISaBookUnit } from '../models';
import { lessonCode, SA_MOE_FRAMEWORK, subjectCode } from './codes';

export { lessonCode, SA_MOE_FRAMEWORK, subjectCode };

// The school's textbook structure (Saudi pack PR 11, docs/saudi/SAUDI_PACK.md): grade -> semester -> subject -> unit -> lesson ->
// page range, filled by the school from its own textbooks (a table of contents pasted or uploaded as text, an uploaded table, or by
// hand). The AI may draft it from a table of contents; the teacher reviews and confirms. Titles and page numbers only: the text of
// MOE textbooks is never stored, bundled or redistributed.
//
// Codes: no official per-lesson learning-outcome codes were found (SAUDI_OFFICIAL_SOURCES §6: only NAFS grades 3/6/9 are coded), so each unit and lesson gets a stable ENARA
// code (ENR-SA.<subject>.G<grade>.S<semester>.U<unit>.L<lesson>), shown as an ENARA code, never as an official one. On confirm, the
// school's learning objectives linked to a lesson carry it as a knowledge-tracing curriculum code { framework: 'SA-MOE', code }.
export type Actor = { id: string; role: string };
export const CODE_NOTE = 'الرموز رموز ENARA ثابتة لكل وحدة ودرس، وليست رموزاً رسمية: لم نجد رموزاً رسمية لنواتج التعلم على مستوى الدرس (لا في الكتب ولا في منصة مدرستي). الرموز الرسمية المنشورة الوحيدة هي رموز نواتج التعلم للاختبارات الوطنية (نافس) للصفوف 3 و6 و9 (هيئة تقويم التعليم والتدريب، الإصدار الثالث 2026)، وتُستخدم في تدريب نافس. الترتيب (الصف ← الفصل الدراسي ← المادة ← الوحدة ← الدرس) هو ترتيب «المسار التعليمي للحصة» في منصة مدرستي (دليل المعلم، 7 يناير 2026).';
export const CONTENT_NOTE = 'يُحفظ فهرس الكتاب فقط (العناوين وأرقام الصفحات) كما تُدخله المدرسة من كتبها؛ لا تُحفظ نصوص الكتاب المدرسي ولا تُوزَّع.';
const TOC_FEATURE = 'sa_curriculum_toc';
const bad = (m: string) => new AppError(m, 400, 'VALIDATION_ERROR');
const notFound = () => new AppError('Book not found', 404, 'NOT_FOUND');
const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const writer = (a: Actor) => ['teacher', 'admin', 'enara-admin'].includes(a.role);

const toLatinDigits = (s: string) => s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
const page = (v: unknown) => { const n = Number(typeof v === 'string' ? toLatinDigits(v) : v); return Number.isInteger(n) && n >= 1 && n <= 2000 ? n : undefined; };

export interface DraftUnit { title: string; lessons: { title: string; pageFrom?: number; pageTo?: number }[] }

/** Fills missing page ends: a lesson ends the page before the next one starts (or on its own first page). */
function fillPages(units: DraftUnit[]): DraftUnit[] {
  const all = units.flatMap((u) => u.lessons);
  all.forEach((l, i) => {
    if (l.pageFrom !== undefined && l.pageTo === undefined) {
      const next = all.slice(i + 1).find((x) => x.pageFrom !== undefined)?.pageFrom;
      l.pageTo = next !== undefined && next > l.pageFrom ? next - 1 : l.pageFrom;
    }
    if (l.pageFrom !== undefined && l.pageTo !== undefined && l.pageTo < l.pageFrom) l.pageTo = l.pageFrom;
  });
  return units;
}

const UNIT_LINE = /^(?:ال)?(?:وحدة|فصل|باب)\s*(?:رقم\s*)?([^\s:：\-–—.]+)?\s*[:：\-–—.]?\s*(.*)$/;
const LESSON_PREFIX = /^(?:ال)?(?:درس|موضوع)\s*(?:رقم\s*)?[0-9]*(?:[-–.][0-9]+)?\s*[:：\-–—.]?\s*/;
const NUM_PREFIX = /^[0-9]+(?:[-–.][0-9]+)*\s*[:：\-–—.)]?\s+/;
const PAGES_AT_END = /[\s.…·_\-–—]*(?:(?:ص|صفحة|الصفحات)\.?\s*)?([0-9]{1,4})(?:\s*[-–—]\s*([0-9]{1,4}))?\s*$/;

/** A table of contents as text (pasted, or a .txt / .csv file the school uploaded) -> units and lessons with pages. No model. */
export function parseToc(raw: string): DraftUnit[] {
  const lines = toLatinDigits(String(raw ?? '')).split(/\r?\n/).map((s) => s.replace(/‏|‎/g, '').trim()).filter(Boolean).slice(0, 400);
  // A table: unit, lesson, first page[, last page] separated by tabs, commas or semicolons (a header row is skipped).
  const cells = lines.map((l) => l.split(/\t|;|,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((c) => c.replace(/^"|"$/g, '').trim()));
  if (cells.length && cells.filter((c) => c.length >= 3).length >= Math.max(1, Math.ceil(cells.length * 0.8))) {
    const units: DraftUnit[] = [];
    for (const c of cells) {
      if (page(c[2]) === undefined) continue; // the header row
      const ut = clean(c[0], 160) || 'الوحدة';
      let u = units[units.length - 1];
      if (!u || u.title !== ut) { u = { title: ut, lessons: [] }; units.push(u); }
      const lt = clean(c[1], 160);
      if (lt) u.lessons.push({ title: lt, pageFrom: page(c[2]), pageTo: page(c[3]) });
    }
    return fillPages(units.filter((u) => u.lessons.length));
  }
  const units: DraftUnit[] = [];
  for (const line of lines) {
    const um = UNIT_LINE.exec(line);
    if (um) {
      const title = clean((um[2] || um[1] || '').replace(PAGES_AT_END, ''), 160);
      units.push({ title: title || `الوحدة ${units.length + 1}`, lessons: [] });
      continue;
    }
    const pm = PAGES_AT_END.exec(line);
    const text = (pm ? line.slice(0, pm.index) : line).replace(LESSON_PREFIX, '').replace(NUM_PREFIX, '').replace(/[.…·_]+$/, '');
    const title = clean(text, 160);
    if (!title || /^(?:الفهرس|المحتويات|فهرس المحتويات|الموضوع|الصفحة)$/.test(title)) continue;
    if (!units.length) units.push({ title: 'الوحدة الأولى', lessons: [] });
    units[units.length - 1].lessons.push({ title, pageFrom: pm ? page(pm[1]) : undefined, pageTo: pm?.[2] ? page(pm[2]) : undefined });
  }
  return fillPages(units.filter((u) => u.lessons.length));
}

const SYSTEM = [
  'أنت مساعد يستخرج بنية كتاب مدرسي من نص فهرسه كما نسخه المعلم: الوحدات، ودروس كل وحدة، وصفحة بداية كل درس ونهايته.',
  'انقل العناوين كما وردت في الفهرس دون تأليف أو تلخيص، ولا تضف وحدة أو درساً غير موجود، ولا تضف أي محتوى من الكتاب.',
  'إن لم يذكر الفهرس صفحة النهاية فاتركها فارغة. أعد JSON فقط بالشكل: {"units":[{"title":"...","lessons":[{"title":"...","pageFrom":12,"pageTo":15}]}]}',
].join('\n');

/** Checks a drafted (or posted) list of units: titles, pages, sizes. */
export function validateDraftUnits(v: unknown): DraftUnit[] {
  const units = (v as { units?: unknown })?.units ?? v;
  if (!Array.isArray(units) || !units.length || units.length > 40) throw new Error('units must be a list of 1 to 40');
  return fillPages(units.map((u) => {
    const lessons = (u as { lessons?: unknown })?.lessons;
    if (!Array.isArray(lessons) || lessons.length > 60) throw new Error('each unit needs a list of lessons');
    const title = clean((u as { title?: unknown }).title, 160);
    if (!title) throw new Error('a unit needs a title');
    return { title, lessons: lessons.map((l) => {
      const lt = clean((l as { title?: unknown }).title, 160);
      if (!lt) throw new Error('a lesson needs a title');
      return { title: lt, pageFrom: page((l as { pageFrom?: unknown }).pageFrom), pageTo: page((l as { pageTo?: unknown }).pageTo) };
    }) };
  }));
}

/** A draft structure from a table of contents: the AI (the school's metered model) when asked, else (or on failure) the parser. Not saved. */
export async function draftFromToc(actor: Actor, institutionId: string, raw: Record<string, unknown>) {
  if (!writer(actor)) throw new AppError('Forbidden', 403, 'FORBIDDEN');
  const text = String(raw.text ?? '').slice(0, 8000);
  if (text.trim().length < 5) throw bad('الصق نص الفهرس أو ارفع ملفاً نصياً به');
  const parsed = parseToc(text);
  if (raw.useAi === true) {
    try {
      const { value } = await askForJson({ feature: TOC_FEATURE, system: SYSTEM, user: `نص الفهرس:\n${text}`, maxTokens: 2500, institutionId, validate: validateDraftUnits, validationAttempts: 1, allowFallback: false });
      return { units: value, draftedBy: 'ai' as const, notice: null };
    } catch (error) {
      logger.info('sa_toc_parser_fallback', { institutionId, reason: (error as { code?: string }).code ?? 'error' });
      if (!parsed.length) throw bad(aiNotice(error) ?? 'تعذّر استخراج الوحدات والدروس من هذا النص؛ اكتب كل وحدة في سطر يبدأ بكلمة «الوحدة» وكل درس في سطر ينتهي برقم صفحته.');
      return { units: parsed, draftedBy: 'parser' as const, notice: aiNotice(error) ?? 'تعذّرت الصياغة بالذكاء الاصطناعي، فاستُخرج الفهرس بالقواعد. راجعه قبل الحفظ.' };
    }
  }
  if (!parsed.length) throw bad('تعذّر استخراج الوحدات والدروس من هذا النص؛ اكتب كل وحدة في سطر يبدأ بكلمة «الوحدة» وكل درس في سطر ينتهي برقم صفحته.');
  return { units: parsed, draftedBy: 'parser' as const, notice: null };
}

async function schoolLessons(institutionId: string, curriculumId?: string) {
  if (!curriculumId) return null;
  const cur = await Curriculum.findOne({ institutionId, id: curriculumId }).select('id chapters.id chapters.title').lean();
  return cur ? new Set((cur.chapters ?? []).map((c) => c.id)) : null;
}

const view = (b: ISaBook) => ({
  id: b.id, grade: b.grade, semester: b.semester, subject: b.subject, subjectName: b.subjectName, edition: b.edition ?? '', curriculumId: b.curriculumId ?? null,
  status: b.status, source: b.source, confirmedAt: b.confirmedAt ?? null, updatedAt: b.updatedAt ?? null, units: b.units,
  lessons: b.units.reduce((n, u) => n + u.lessons.length, 0),
});

export async function listBooks(_actor: Actor, institutionId: string) {
  const rows = await SaBook.find({ institutionId }).sort({ grade: 1, semester: 1, subjectName: 1 }).limit(200).lean();
  const curricula = await Curriculum.find({ institutionId }).select('id name courseName chapters.id chapters.title').limit(100).lean();
  return {
    books: rows.map((b) => { const v = view(b as unknown as ISaBook); return { ...v, units: undefined, unitCount: b.units.length }; }),
    curricula: curricula.map((c) => ({ id: c.id, name: c.courseName || c.name, lessons: (c.chapters ?? []).map((ch) => ({ id: ch.id, title: ch.title })) })),
    codeNote: CODE_NOTE, contentNote: CONTENT_NOTE, framework: SA_MOE_FRAMEWORK,
  };
}

export async function getBook(_actor: Actor, institutionId: string, id: string) {
  const b = await SaBook.findOne({ institutionId, id: String(id).slice(0, 80) }).lean();
  if (!b) throw notFound();
  return view(b as unknown as ISaBook);
}

/** Saves a book (new, or the same grade/semester/subject again) as a draft: the teacher confirms it after checking it. */
export async function saveBook(actor: Actor, institutionId: string, raw: Record<string, unknown>) {
  if (!writer(actor)) throw new AppError('Forbidden', 403, 'FORBIDDEN');
  const grade = Number(raw.grade); const semester = Number(raw.semester);
  if (!Number.isInteger(grade) || grade < 1 || grade > 12) throw bad('الصف من 1 إلى 12');
  if (!Number.isInteger(semester) || semester < 1 || semester > 3) throw bad('الفصل الدراسي غير صحيح');
  const subjectName = clean(raw.subjectName, 80);
  if (!subjectName) throw bad('اختر المادة');
  let units: DraftUnit[];
  try { units = validateDraftUnits(raw.units); } catch (e) { throw bad(`بنية الكتاب غير صحيحة: ${(e as Error).message}`); }
  const curriculumId = typeof raw.curriculumId === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(raw.curriculumId) ? raw.curriculumId : undefined;
  const allowed = await schoolLessons(institutionId, curriculumId);
  if (curriculumId && !allowed) throw bad('المادة المختارة في ENARA غير موجودة في المدرسة');
  const subject = subjectCode(subjectName);
  const postedLinks = (Array.isArray(raw.units) ? raw.units : []) as { lessons?: { lessonIds?: unknown }[] }[];
  const built: ISaBookUnit[] = units.map((u, ui) => ({
    n: ui + 1, title: u.title, code: lessonCode(subject, grade, semester, ui + 1),
    lessons: u.lessons.map((l, li) => {
      const ids = postedLinks[ui]?.lessons?.[li]?.lessonIds;
      const lessonIds = allowed && Array.isArray(ids) ? [...new Set(ids.filter((x): x is string => typeof x === 'string' && allowed.has(x)))].slice(0, 10) : [];
      return { n: li + 1, title: l.title, code: lessonCode(subject, grade, semester, ui + 1, li + 1), pageFrom: l.pageFrom, pageTo: l.pageTo, lessonIds };
    }),
  }));
  const source = ['manual', 'toc_ai', 'toc_parsed', 'table'].includes(String(raw.source)) ? (raw.source as ISaBook['source']) : 'manual';
  const existing = typeof raw.id === 'string' ? await SaBook.findOne({ institutionId, id: raw.id.slice(0, 80) }).select('id').lean() : null;
  const key = { institutionId, grade, semester, subject };
  const clash = await SaBook.findOne(key).select('id').lean();
  if (clash && existing && clash.id !== existing.id) throw bad('يوجد كتاب محفوظ لهذه المادة في هذا الصف والفصل');
  const id = existing?.id ?? clash?.id ?? `sabk_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const doc = await SaBook.findOneAndUpdate(
    { institutionId, id },
    { $set: { ...key, subjectName, edition: clean(raw.edition, 80) || undefined, curriculumId, units: built, status: 'draft', source }, $unset: { confirmedBy: 1, confirmedAt: 1 }, $setOnInsert: { id, createdBy: actor.id } },
    { upsert: true, new: true, runValidators: true },
  ).lean();
  return view(doc as unknown as ISaBook);
}

/** The teacher confirms the structure: the tutor may then cite it, and the linked objectives carry the lesson's code (SA-MOE). */
export async function confirmBook(actor: Actor, institutionId: string, id: string) {
  if (!writer(actor)) throw new AppError('Forbidden', 403, 'FORBIDDEN');
  const b = await SaBook.findOne({ institutionId, id: String(id).slice(0, 80) });
  if (!b) throw notFound();
  if (!b.units.some((u) => u.lessons.length)) throw bad('أضف درساً واحداً على الأقل قبل الاعتماد');
  b.status = 'confirmed'; b.confirmedBy = actor.id; b.confirmedAt = new Date();
  await b.save();
  const tagged = await tagObjectives(institutionId, b.toObject() as ISaBook);
  return { ...view(b.toObject() as ISaBook), objectivesTagged: tagged };
}

/** The school's approved objectives on a linked lesson get { framework: 'SA-MOE', code } (once; no save hooks, no version bump). */
export async function tagObjectives(institutionId: string, b: Pick<ISaBook, 'units'>): Promise<number> {
  let n = 0;
  for (const u of b.units) for (const l of u.lessons) {
    if (!l.lessonIds.length) continue;
    const r = await LearningObjective.collection.updateMany(
      { institutionId, lessonIds: { $in: l.lessonIds }, curriculumCodes: { $not: { $elemMatch: { framework: SA_MOE_FRAMEWORK, code: l.code } } } },
      { $push: { curriculumCodes: { framework: SA_MOE_FRAMEWORK, code: l.code } } } as never,
    );
    n += r.modifiedCount;
  }
  return n;
}

const SEMESTER_NAMES = ['', 'الأول', 'الثاني', 'الثالث'];
const GRADE_NAMES: Record<number, string> = { 1: 'الأول الابتدائي', 2: 'الثاني الابتدائي', 3: 'الثالث الابتدائي', 4: 'الرابع الابتدائي', 5: 'الخامس الابتدائي', 6: 'السادس الابتدائي', 7: 'الأول المتوسط', 8: 'الثاني المتوسط', 9: 'الثالث المتوسط', 10: 'الأول الثانوي', 11: 'الثاني الثانوي', 12: 'الثالث الثانوي' };
export const gradeName = (g: number) => GRADE_NAMES[g] ?? `الصف ${g}`;

/** For the tutor: the textbook place of a linked lesson in a confirmed book (unit, lesson, pages), or null. */
export async function textbookRef(institutionId: string | undefined, lessonId: string | undefined): Promise<string | null> {
  if (!institutionId || !lessonId || !saFeatureOn('curriculum', institutionId)) return null;
  const b = await SaBook.findOne({ institutionId, status: 'confirmed', 'units.lessons.lessonIds': lessonId }).lean();
  if (!b) return null;
  for (const u of b.units) for (const l of u.lessons) {
    if (!l.lessonIds.includes(lessonId)) continue;
    const pages = l.pageFrom ? (l.pageTo && l.pageTo !== l.pageFrom ? `الصفحات ${l.pageFrom}–${l.pageTo}` : `الصفحة ${l.pageFrom}`) : '';
    return [`كتاب ${b.subjectName}، الصف ${gradeName(b.grade)}، الفصل الدراسي ${SEMESTER_NAMES[b.semester] ?? b.semester}`, `الوحدة ${u.n}: ${u.title}`, `الدرس ${l.n}: ${l.title}`, pages].filter(Boolean).join('، ');
  }
  return null;
}

/** The line the tutor gets when the lesson is linked: cite the place, never quote the book. */
export const textbookLine = (ref: string) => `Textbook reference for this lesson (the school's own book): ${ref}. When you point the learner to the textbook, cite this unit, lesson and page range exactly as written. Never quote or reproduce the textbook's text.`;
