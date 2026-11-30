import { randomUUID } from 'crypto';
import writeXlsxFile from 'write-excel-file/node';
import { AppError } from '../../middleware/errorHandler';
import { Batch } from '../../models/Batch';
import { CourseInstance } from '../../models/CourseInstance';
import { GradeLedgerEntry } from '../../models/GradeLedger';
import { Student } from '../../models/Student';
import { gradeLedgerOn } from '../../services/gradeLedger';
import { loadSaConfig } from '../config';
import { SaImport, type ISaImport, type ISaImportRow } from '../models';
import { cellText, detectHeader, fieldsFor, type Cell, type FieldDef, type FieldKey } from './headers';
import { digitsToAscii, normaliseArabic, normaliseClass, normaliseName } from './normalize';
import { fileBytes, readSheets } from './parse';

// Noor / Madrasati import (Saudi pack PR 1, docs/saudi/SAUDI_PACK.md): file -> header detection -> mapping -> preview (dry run:
// matched / unmatched / why) -> import -> export back in the same column layout.
// Grades go to the grade ledger as external grades (reason external_import, source noor | madrasati), never as KT evidence.
// A national id column (رقم الهوية / السجل المدني) is read only in memory during the request: to spot the same learner twice in a
// file. It is never returned, stored, hashed or logged, and the export leaves that column empty.
export type Source = 'noor' | 'madrasati';
export type Actor = { id: string; role: string };
export interface ImportInput { file?: unknown; fileName?: unknown; source?: unknown; subject?: unknown; semester?: unknown; sheet?: unknown; mapping?: unknown }

const bad = (m: string) => new AppError(m, 400, 'VALIDATION_ERROR');
const PREVIEW_ROWS = 300;

function source(v: unknown): Source { if (v !== 'noor' && v !== 'madrasati') throw bad('اختر مصدر الملف: نور أو مدرستي'); return v; }
function shortText(v: unknown, field: string, max = 80): string {
  const t = typeof v === 'string' ? v.replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim() : '';
  if (!t || t.length > max) throw bad(`${field} مطلوب`);
  return t;
}

/** The number in a grade cell ("٨٥", "85.5", "85,5"), or null when empty; NaN when it is not a number. */
export function gradeValue(c: Cell): number | null {
  if (c === null || c === undefined || c === '') return null;
  if (typeof c === 'number') return c;
  const t = digitsToAscii(String(c)).replace('٫', '.').replace(/(\d),(\d)/, '$1.$2').trim();
  if (!t || t === '-') return null;
  return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : Number.NaN;
}

/** First and family name of a normalised name (two words at least), for files that list fewer or more names than ENARA. */
export function firstAndLast(name: string): string | null {
  const w = normaliseName(name).split(' ').filter(Boolean);
  return w.length >= 2 ? `${w[0]} ${w[w.length - 1]}` : null;
}

/** Does a row's class (grade + section cells) name this class? Every word of the class name must appear (1/2/3 also as أ/ب/ج). */
export function classMatches(rowGrade: string, rowSection: string, className: string): boolean {
  const letters: Record<string, string> = { 1: 'ا', 2: 'ب', 3: 'ج', 4: 'د', 5: 'ه', 6: 'و' };
  const row = new Set(normaliseClass(`${rowGrade} ${rowSection}`).split(' ').filter(Boolean));
  for (const t of [...row]) if (letters[t]) row.add(letters[t]);
  const cls = normaliseClass(className).split(' ').filter(Boolean);
  return cls.length > 0 && cls.every((t) => row.has(t));
}

/** The students a person may import for: a school admin the whole school; a teacher the groups of the classes they teach. */
async function studentsInScope(actor: Actor, institutionId: string) {
  let batchIds: string[] | null = null;
  if (actor.role === 'teacher') batchIds = (await CourseInstance.find({ institutionId, instructorIds: actor.id }).select('batchId').lean()).map((c) => c.batchId).filter(Boolean) as string[];
  const students = await Student.find({ institutionId, archivedAt: { $exists: false }, ...(batchIds ? { batchId: { $in: batchIds } } : {}) }).select('id name grade batchId schoolStudentNumber').lean();
  const batches = await Batch.find({ institutionId, id: { $in: [...new Set(students.map((s) => s.batchId).filter(Boolean))] } }).select('id name').lean();
  const batchName = new Map(batches.map((b) => [b.id, b.name]));
  return students.map((s) => ({ id: s.id, name: s.name, grade: s.grade ?? '', className: (s.batchId && batchName.get(s.batchId)) || '', number: s.schoolStudentNumber ? digitsToAscii(s.schoolStudentNumber).trim() : '', key: normaliseName(s.name) }));
}
type ScopeStudent = Awaited<ReturnType<typeof studentsInScope>>[number];

interface RowResult extends ISaImportRow { fileName?: string; studentName?: string; className?: string; numberFromFile?: string }

/** Reads, detects, maps and matches. Writes nothing. The national id values live only inside this call. */
async function analyse(actor: Actor, institutionId: string, input: ImportInput) {
  const src = source(input.source);
  const subject = shortText(input.subject, 'المادة');
  const semester = shortText(input.semester, 'الفصل الدراسي', 40);
  const fileName = typeof input.fileName === 'string' ? input.fileName.slice(0, 200) : 'file';
  const { config } = await loadSaConfig(institutionId);
  const fields = fieldsFor(config);
  const sheets = await readSheets(fileBytes(input.file), fileName);
  const wanted = typeof input.sheet === 'string' ? sheets.find((s) => s.name === input.sheet) : undefined;
  // The first sheet with a recognisable header, unless one is named.
  const picked = wanted ?? sheets.find((s) => detectHeader(s.rows, fields)) ?? sheets[0];
  if (!picked) throw bad('الملف لا يحتوي على أي ورقة');
  const guess = detectHeader(picked.rows, fields);
  const width = Math.min(60, Math.max(0, ...picked.rows.map((r) => r.length)));
  const headerRows = guess ? guess.headerRows.map((r) => Array.from({ length: width }, (_, i) => cellText(picked.rows[r]?.[i]))) : [];
  const headers = guess ? guess.headers.concat(Array(Math.max(0, width - guess.headers.length)).fill('')).slice(0, width) : Array.from({ length: width }, (_, i) => `عمود ${i + 1}`);
  const auto: (FieldKey | null)[] = guess ? headers.map((_, i) => guess.fields[i] ?? null) : headers.map(() => null);

  // The school's last mapping for this source (by header text), then the person's own choices for this file (by column).
  const last = await SaImport.findOne({ institutionId, source: src }).sort({ createdAt: -1 }).select('columns').lean();
  const remembered = new Map((last?.columns ?? []).filter((c) => c.header).map((c) => [normaliseArabic(c.header), c.field]));
  const valid = new Set<string>(fields.map((f) => f.key));
  const chosen: (FieldKey | null)[] = headers.map((h, i) => { const r = remembered.get(normaliseArabic(h)); return r !== undefined && (r === '' || valid.has(r)) ? ((r || null) as FieldKey | null) : auto[i]; });
  if (input.mapping !== undefined && input.mapping !== null) {
    if (typeof input.mapping !== 'object' || Array.isArray(input.mapping)) throw bad('التعيين غير صالح');
    for (const [k, v] of Object.entries(input.mapping as Record<string, unknown>)) {
      const i = Number(k);
      if (!Number.isInteger(i) || i < 0 || i >= width) throw bad(`عمود غير موجود: ${k}`);
      if (v !== '' && (typeof v !== 'string' || !valid.has(v))) throw bad(`حقل غير معروف للعمود ${i + 1}`);
      chosen[i] = (v || null) as FieldKey | null;
    }
  }
  const dup = chosen.filter((f): f is FieldKey => !!f).find((f, i, a) => a.indexOf(f) !== i);
  if (dup) throw bad(`الحقل «${fields.find((f) => f.key === dup)?.label ?? dup}» معيَّن لأكثر من عمود`);
  const col = (f: FieldKey) => chosen.indexOf(f);
  const columns = headers.map((header, index) => ({ index, header, field: chosen[index] ?? '', auto: auto[index] ?? '' }));
  const gradeFields = chosen.map((f, i) => ({ f, i })).filter((x): x is { f: FieldKey; i: number } => !!x.f && (x.f === 'total' || x.f === 'absence' || x.f.startsWith('component:')));
  const mappingProblems: string[] = [];
  if (col('studentName') < 0 && col('schoolNumber') < 0) mappingProblems.push('حدّد عمود اسم الطالب أو رقم الطالب');
  if (!gradeFields.some((g) => g.f !== 'absence') && col('absence') < 0) mappingProblems.push('حدّد عموداً واحداً على الأقل للدرجات أو الغياب');

  const scope = await studentsInScope(actor, institutionId);
  const byNumber = new Map(scope.filter((s) => s.number).map((s) => [s.number, s]));
  const byName = new Map<string, ScopeStudent[]>();
  for (const s of scope) byName.set(s.key, [...(byName.get(s.key) ?? []), s]);
  const hasClass = col('grade') >= 0 || col('section') >= 0;
  const subjectKey = normaliseArabic(subject);
  const seenStudents = new Set<string>(); const seenIds = new Set<string>(); // the national ids: this Set lives only in this call
  const results: RowResult[] = [];
  const start = guess?.dataStart ?? 0;
  const at = (r: Cell[], f: FieldKey) => (col(f) >= 0 ? cellText(r[col(f)]) : '');

  for (let r = start; r < picked.rows.length && !mappingProblems.length; r++) {
    const cells = picked.rows[r] ?? [];
    const rowNo = r + 1;
    const name = at(cells, 'studentName'); const number = digitsToAscii(at(cells, 'schoolNumber')).trim();
    if (!name && !number) continue; // an empty row, or a footer line
    if (!number && /^(عدد|المجموع|الاجمالي|توقيع|اعتماد|مدير|معلم|ملاحظه)/.test(normaliseArabic(name))) continue; // a footer line (counts, signatures)
    if (guess && guess.headers.some((h, i) => h && normaliseArabic(cellText(cells[i])) === normaliseArabic(h) && (i === col('studentName') || i === col('schoolNumber')))) continue; // the header again (a new page)
    const res: RowResult = { row: rowNo, status: 'unmatched', fileName: name || undefined, numberFromFile: number || undefined };
    results.push(res);
    const rowSubject = at(cells, 'subject');
    if (rowSubject && normaliseArabic(rowSubject) !== subjectKey) { res.status = 'skipped'; res.reason = `مادة أخرى في الملف (${rowSubject.slice(0, 40)})`; continue; }
    const nid = col('nationalId') >= 0 ? digitsToAscii(cellText(cells[col('nationalId')])).replace(/\s/g, '') : '';
    if (nid) { if (seenIds.has(nid)) { res.reason = 'الطالب مكرر في الملف (رقم الهوية نفسه)'; continue; } seenIds.add(nid); }
    // Values first: a row with a grade that is not a number is not imported at all.
    const values: Record<string, number> = {}; let badValue = '';
    for (const g of gradeFields) {
      const v = gradeValue(cells[g.i]);
      if (v === null) continue;
      const def = fields.find((f) => f.key === g.f) as FieldDef;
      if (Number.isNaN(v) || v < 0 || v > (def.max ?? 100)) { badValue = `قيمة غير صالحة في «${headers[g.i] || def.label}»: ${cellText(cells[g.i]).slice(0, 20)}`; break; }
      values[g.f] = v;
    }
    let match: ScopeStudent | undefined; let how: ISaImportRow['matchedBy'];
    if (number && byNumber.has(number)) { match = byNumber.get(number); how = 'school_number'; }
    if (!match && name) {
      const inClassOf = (xs: ScopeStudent[]) => (hasClass ? xs.filter((s) => classMatches(at(cells, 'grade'), at(cells, 'section'), s.className)) : xs);
      let same = byName.get(normaliseName(name)) ?? [];
      let inClass = inClassOf(same);
      // A four-part name in the file and a shorter one in ENARA (or the other way): first and family name, if only one learner has them.
      if (!inClass.length) { const fl = firstAndLast(name); if (fl) { same = scope.filter((s) => firstAndLast(s.name) === fl); inClass = inClassOf(same); } }
      if (inClass.length === 1) { match = inClass[0]; how = hasClass ? 'name_class' : 'name'; }
      else if (inClass.length > 1) res.reason = 'أكثر من طالب بالاسم نفسه في هذا الفصل؛ أضف رقم الطالب';
      else if (same.length && hasClass) res.reason = 'الاسم موجود لكن في فصل آخر';
      else res.reason = number ? 'رقم الطالب غير موجود والاسم غير موجود في فصولك' : 'لم يُعثر على طالب بهذا الاسم في فصولك';
    }
    if (!match) { res.reason ??= 'رقم الطالب غير موجود في فصولك'; continue; }
    if (seenStudents.has(match.id)) { res.reason = 'الطالب مكرر في الملف'; continue; }
    seenStudents.add(match.id);
    if (badValue) { res.status = 'skipped'; res.reason = badValue; res.studentId = match.id; res.studentName = match.name; continue; }
    Object.assign(res, { status: 'imported', reason: undefined, studentId: match.id, matchedBy: how, studentName: match.name, className: match.className, values });
  }
  return { src, subject, semester, fileName, sheet: picked.name, sheets: sheets.map((s) => s.name), headerRows, columns, fields, results, mappingProblems, scope, numberCol: col('schoolNumber') };
}

const counts = (rs: RowResult[]) => ({ rows: rs.length, matched: rs.filter((r) => r.status === 'imported').length, unmatched: rs.filter((r) => r.status === 'unmatched').length, skipped: rs.filter((r) => r.status === 'skipped').length });

/** The dry run: what would be imported, and why each other row would not. Writes nothing. */
export async function previewImport(actor: Actor, institutionId: string, input: ImportInput) {
  const a = await analyse(actor, institutionId, input);
  return {
    source: a.src, subject: a.subject, semester: a.semester, sheet: a.sheet, sheets: a.sheets, headerRows: a.headerRows,
    columns: a.columns, fields: a.fields.map((f) => ({ key: f.key, label: f.label, transient: f.transient === true })), mappingProblems: a.mappingProblems,
    counts: counts(a.results), ledgerOn: gradeLedgerOn(),
    // Rows as the uploader sees them: the name from their own file, the learner it matched, the values; never a national id.
    rows: a.results.slice(0, PREVIEW_ROWS).map((r) => ({ row: r.row, status: r.status, reason: r.reason ?? null, fileName: r.fileName ?? null, studentId: r.studentId ?? null, studentName: r.studentName ?? null, className: r.className ?? null, matchedBy: r.matchedBy ?? null, values: r.values ?? {} })),
  };
}

const extAttempt = (src: Source, subject: string, semester: string, studentId: string) => `ext:${src}:${normaliseArabic(subject).replace(/ /g, '_')}:${normaliseArabic(semester).replace(/ /g, '_')}:${studentId}`.slice(0, 200);
const componentOf = (f: string) => (f === 'total' ? 'total' : f.replace(/^component:/, ''));

/** Imports the matched rows: an external_import ledger entry per changed grade, the import record, school numbers learned. */
export async function confirmImport(actor: Actor, institutionId: string, input: ImportInput) {
  if (!gradeLedgerOn()) throw new AppError('سجل الدرجات غير مفعّل في هذا الموقع؛ لا يمكن حفظ الدرجات', 409, 'GRADE_LEDGER_OFF');
  const a = await analyse(actor, institutionId, input);
  if (a.mappingProblems.length) throw bad(a.mappingProblems.join('؛ '));
  const importId = `sai_${randomUUID().replace(/-/g, '')}`;
  const now = new Date();
  const labels = new Map(a.fields.map((f) => [f.key, f.label]));
  const maxOf = new Map(a.fields.map((f) => [f.key, f.max ?? 100]));
  const imported = a.results.filter((r) => r.status === 'imported');
  const attemptIds = [...new Set(imported.map((r) => extAttempt(a.src, a.subject, a.semester, r.studentId!)))];
  const previous = new Map<string, number | null>();
  for (const e of await GradeLedgerEntry.find({ attemptId: { $in: attemptIds }, reason: 'external_import' }).sort({ at: 1, _id: 1 }).select('attemptId questionId to').lean()) previous.set(`${e.attemptId}|${e.questionId}`, e.to?.points ?? null);
  const entries: Record<string, unknown>[] = [];
  let unchanged = 0;
  for (const r of imported) {
    const attemptId = extAttempt(a.src, a.subject, a.semester, r.studentId!);
    let changed = 0;
    for (const [f, raw] of Object.entries(r.values ?? {})) {
      const v = Number(raw);
      if (f === 'absence') continue; // attendance, not a grade: kept on the import record only
      const component = componentOf(f); const key = `${attemptId}|${component}`; const max = maxOf.get(f as FieldKey) ?? 100;
      const before = previous.has(key) ? previous.get(key)! : undefined;
      if (before === v) continue;
      entries.push({
        institutionId, attemptId, studentId: r.studentId, reason: 'external_import', actor: actor.id.slice(0, 80), questionId: component, source: a.src,
        from: before === undefined ? null : { points: before, maxPoints: max, percent: before === null ? null : Math.round((before / max) * 1000) / 10, status: 'external' },
        to: { points: v, maxPoints: max, percent: Math.round((v / max) * 1000) / 10, status: 'external' },
        external: { importId, subject: a.subject, semester: a.semester, component, label: (labels.get(f as FieldKey) ?? component).slice(0, 80) }, at: now,
      });
      changed += 1;
    }
    if (!changed) { r.status = 'unchanged'; unchanged += 1; }
  }
  if (entries.length) await GradeLedgerEntry.insertMany(entries, { ordered: true });
  // School numbers the file taught us (matched by name and class, and the learner had none). Never a national id column.
  if (a.numberCol >= 0) {
    for (const r of imported.filter((x) => x.matchedBy !== 'school_number' && x.numberFromFile)) {
      const s = a.scope.find((x) => x.id === r.studentId);
      if (s && !s.number) await Student.updateOne({ id: s.id, institutionId, schoolStudentNumber: { $exists: false } }, { $set: { schoolStudentNumber: r.numberFromFile!.slice(0, 32) } });
    }
  }
  const doc = await SaImport.create({
    id: importId, institutionId, source: a.src, subject: a.subject, semester: a.semester, fileName: a.fileName, sheet: a.sheet, headerRows: a.headerRows,
    columns: a.columns.map(({ index, header, field }) => ({ index, header: header.slice(0, 200), field })),
    rows: a.results.map((r) => ({ row: r.row, status: r.status, ...(r.reason ? { reason: r.reason.slice(0, 120) } : {}), ...(r.studentId && r.status !== 'unmatched' ? { studentId: r.studentId } : {}), ...(r.matchedBy ? { matchedBy: r.matchedBy } : {}), ...(r.values && Object.keys(r.values).length ? { values: r.values } : {}) })),
    counts: { rows: a.results.length, matched: imported.length, unmatched: a.results.filter((r) => r.status === 'unmatched').length, ledgerEntries: entries.length, unchanged },
    createdBy: actor.id,
  });
  return { importId: doc.id, counts: doc.counts };
}

export async function listImports(actor: Actor, institutionId: string) {
  const rows = await SaImport.find({ institutionId, ...(actor.role === 'teacher' ? { createdBy: actor.id } : {}) }).sort({ createdAt: -1 }).limit(50).select('id source subject semester fileName counts createdAt createdBy').lean();
  return { imports: rows.map(({ _id, ...r }) => r) };
}

async function ownImport(actor: Actor, institutionId: string, id: string): Promise<ISaImport> {
  const doc = await SaImport.findOne({ id: String(id).slice(0, 80), institutionId, ...(actor.role === 'teacher' ? { createdBy: actor.id } : {}) }).lean<ISaImport>();
  if (!doc) throw new AppError('Import not found', 404, 'NOT_FOUND');
  return doc;
}

export async function importDetail(actor: Actor, institutionId: string, id: string) {
  const doc = await ownImport(actor, institutionId, id);
  const students = await Student.find({ institutionId, id: { $in: doc.rows.map((r) => r.studentId).filter(Boolean) } }).select('id name').lean();
  const names = new Map(students.map((s) => [s.id, s.name]));
  return { ...doc, _id: undefined, rows: doc.rows.map((r) => ({ ...r, studentName: r.studentId ? names.get(r.studentId) ?? null : null })) };
}

/** The import's file layout filled from ENARA: the learners it matched, their current values in the ledger; the national id column empty. */
export async function exportImport(actor: Actor, institutionId: string, id: string): Promise<{ body: Buffer; fileName: string }> {
  const doc = await ownImport(actor, institutionId, id);
  const ids = [...new Set(doc.rows.filter((r) => r.studentId && r.status !== 'unmatched').map((r) => r.studentId!))];
  const students = await Student.find({ institutionId, id: { $in: ids } }).select('id name grade batchId schoolStudentNumber').lean();
  const batches = await Batch.find({ institutionId, id: { $in: [...new Set(students.map((s) => s.batchId).filter(Boolean))] } }).select('id name').lean();
  const byId = new Map(students.map((s) => [s.id, s])); const batchName = new Map(batches.map((b) => [b.id, b.name]));
  const latest = new Map<string, number | null>();
  const attempt = (sid: string) => extAttempt(doc.source, doc.subject, doc.semester, sid);
  for (const e of await GradeLedgerEntry.find({ attemptId: { $in: ids.map(attempt) }, reason: 'external_import' }).sort({ at: 1, _id: 1 }).select('attemptId questionId to').lean()) latest.set(`${e.attemptId}|${e.questionId}`, e.to?.points ?? null);
  const width = Math.max(doc.columns.length, ...doc.headerRows.map((r) => r.length));
  type XCell = { value: string | number; type?: typeof Number | typeof String; fontWeight?: 'bold' } | null;
  const data: XCell[][] = doc.headerRows.map((r) => Array.from({ length: width }, (_, i) => (r[i] ? { value: r[i], fontWeight: 'bold' as const } : null)));
  if (!data.length) data.push(doc.columns.map((c) => ({ value: c.header, fontWeight: 'bold' as const })));
  for (const r of doc.rows) {
    const s = r.studentId && r.status !== 'unmatched' ? byId.get(r.studentId) : undefined;
    if (!s) continue;
    data.push(Array.from({ length: width }, (_, i): XCell => {
      const f = doc.columns.find((c) => c.index === i)?.field ?? '';
      const str = (v: string | undefined | null): XCell => (v ? { value: v, type: String } : null);
      const n = (v: number | null | undefined): XCell => (typeof v === 'number' ? { value: v, type: Number } : null);
      if (f === 'studentName') return str(s.name);
      if (f === 'schoolNumber') return str(s.schoolStudentNumber);
      if (f === 'nationalId') return null; // never stored
      if (f === 'grade') return str(s.grade);
      if (f === 'section') return str(s.batchId ? batchName.get(s.batchId) : '');
      if (f === 'subject') return str(doc.subject);
      if (f === 'semester') return str(doc.semester);
      if (f === 'absence') return n(typeof r.values?.absence === 'number' ? (r.values.absence as number) : null);
      if (f === 'total' || f.startsWith('component:')) { const k = `${attempt(s.id)}|${componentOf(f)}`; return n(latest.has(k) ? latest.get(k) : null); }
      return null;
    }));
  }
  const body = await writeXlsxFile(data as never, { rightToLeft: true } as never).toBuffer();
  const day = new Date().toISOString().slice(0, 10);
  return { body, fileName: `${doc.source}-${day}.xlsx` };
}
