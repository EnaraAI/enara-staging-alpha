import { normaliseArabic } from './normalize';
import type { SaPackConfig } from '../config';

// Header detection for Noor / Madrasati exports (Saudi pack PR 1). The exact column headers of these exports could NOT be verified
// (research, 30 Nov and 1 Dec 2026: no current official Noor guide; the only official one is from 2012, with an obsolete grade model),
// so they stay UNVERIFIED. PR 10 adds the official 2025 component names (دليل توزيع درجات المواد 2025). Detection is by synonyms, the teacher confirms or changes every column on the mapping screen, and
// the school's last mapping is offered again next time. Grade components come from the school's mark distribution.
export type FieldKey = 'studentName' | 'schoolNumber' | 'nationalId' | 'grade' | 'section' | 'subject' | 'semester' | 'total' | 'absence' | `component:${string}`;
export interface FieldDef { key: FieldKey; label: string; synonyms: string[]; numeric?: boolean; max?: number; transient?: boolean }

export const BASE_FIELDS: FieldDef[] = [
  { key: 'studentName', label: 'اسم الطالب', synonyms: ['اسم الطالب', 'اسم الطالبة', 'الاسم', 'اسم الطالب رباعي', 'الاسم الرباعي', 'اسم الطالب الرباعي', 'الطالب', 'الطالبة', 'student name', 'name'] },
  { key: 'schoolNumber', label: 'رقم الطالب في المدرسة', synonyms: ['رقم الطالب', 'رقم الطالبة', 'الرقم المدرسي', 'رقم القيد', 'الرقم الأكاديمي', 'رقم الطالب في المدرسة', 'الرقم', 'student number', 'student id'] },
  // Never stored, not even hashed: used only in memory during the request (and left empty on export).
  { key: 'nationalId', label: 'رقم الهوية / السجل المدني (لا يُحفظ)', transient: true, synonyms: ['رقم الهوية', 'الهوية', 'الهوية الوطنية', 'رقم الهوية الوطنية', 'السجل المدني', 'رقم السجل المدني', 'السجل', 'رقم السجل', 'رقم الإقامة', 'الإقامة', 'هوية الطالب', 'national id', 'iqama'] },
  { key: 'grade', label: 'الصف', synonyms: ['الصف', 'الصف الدراسي', 'المرحلة الدراسية', 'المستوى', 'grade'] },
  { key: 'section', label: 'الفصل (الشعبة)', synonyms: ['الفصل', 'الشعبة', 'رقم الفصل', 'اسم الفصل', 'class', 'section'] },
  { key: 'subject', label: 'المادة', synonyms: ['المادة', 'اسم المادة', 'المقرر', 'subject'] },
  { key: 'semester', label: 'الفصل الدراسي', synonyms: ['الفصل الدراسي', 'الفترة', 'الفترة الدراسية', 'semester', 'term'] },
  { key: 'total', label: 'المجموع', numeric: true, max: 100, synonyms: ['المجموع', 'المجموع الكلي', 'الدرجة الكلية', 'الدرجة النهائية', 'المجموع النهائي', 'الإجمالي', 'الدرجة', 'المجموع من 100', 'total'] },
  { key: 'absence', label: 'الغياب (أيام)', numeric: true, max: 365, synonyms: ['الغياب', 'أيام الغياب', 'عدد أيام الغياب', 'مجموع الغياب', 'الغياب بدون عذر', 'absence', 'absences'] },
];

// Extra Arabic names for the default mark-distribution components (by component key).
const COMPONENT_SYNONYMS: Record<string, string[]> = {
  performance: ['المهام الأدائية والمشاركة والتفاعل', 'المهام الأدائية والمشاركة', 'المهام الأدائية', 'المشاركة', 'الأداء والمشاركة', 'المشاركة والتفاعل', 'المشاركة والتفاعل الصفي'],
  written: ['تقويمات تحريرية', 'التقويمات التحريرية', 'الاختبارات التحريرية', 'الاختبار التحريري', 'التحريري', 'الاختبارات القصيرة'],
  oral_written: ['تقويمات شفهية وتحريرية', 'التقويمات الشفهية والتحريرية', 'الشفهي والتحريري', 'الشفهي', 'الاختبارات الشفهية والتحريرية'],
  final: ['اختبار نهاية الفترة', 'الاختبار النهائي', 'اختبار نهاية الفصل', 'نهاية الفترة', 'الاختبار النهائي للفترة', 'اختبار نهاية الفصل الدراسي'],
  assessments: ['التقويمات', 'التقويم', 'التقويمات المستمرة'],
  // PR 10: the formative models of دليل توزيع درجات المواد 2025 (60 marks) and model 7 (secondary sciences).
  oral_written_f: ['تقويمات شفهية وتحريرية', 'التقويمات الشفهية والتحريرية', 'الشفهي والتحريري'],
  written_f: ['تقويمات تحريرية', 'التقويمات التحريرية', 'الاختبارات التحريرية'],
  varied: ['تقويمات تحريرية وأدوات تقويم متنوعة', 'أدوات تقويم متنوعة', 'أدوات التقويم المتنوعة', 'أدوات تقييم متنوعة'],
  practical: ['تقويمات تحريرية وتطبيقات عملية', 'التطبيقات العملية', 'تطبيقات عملية'],
  written_practical: ['تقويمات تحريرية وتطبيقات عملية', 'التطبيقات العملية', 'تطبيقات عملية'],
};

/** Every field the mapping screen offers: the base fields plus one per mark-distribution component of the school. */
export function fieldsFor(config: SaPackConfig): FieldDef[] {
  const comps = new Map<string, FieldDef>();
  // One column per component name: models that share a name (e.g. «تقويمات تحريرية», 20 in model 2 and 60 in model 4) share a field
  // with the larger maximum, so a header is never split between two fields.
  const byLabel = new Map<string, string>();
  for (const d of config.markDistribution) for (const c0 of d.components) {
    const k = byLabel.get(normaliseArabic(c0.label)) ?? c0.key;
    byLabel.set(normaliseArabic(c0.label), k);
    const c = { ...c0, key: k };
    const prev = comps.get(c.key);
    comps.set(c.key, { key: `component:${c.key}`, label: c.label, numeric: true, max: Math.max(prev?.max ?? 0, c.weight), synonyms: [...new Set([...(prev?.synonyms ?? []), c.label, ...(COMPONENT_SYNONYMS[c.key] ?? []), ...(COMPONENT_SYNONYMS[c0.key] ?? [])])] });
  }
  return [...BASE_FIELDS, ...comps.values()];
}

const norm = (s: unknown) => normaliseArabic(s);

/** The field a header text names, or null. Exact (normalised) synonym first, then the longest synonym the header contains. */
export function fieldOfHeader(header: unknown, fields: FieldDef[]): FieldKey | null {
  const h = norm(header);
  if (!h) return null;
  for (const f of fields) if (f.synonyms.some((s) => norm(s) === h)) return f.key;
  let best: { key: FieldKey; len: number } | null = null;
  for (const f of fields) for (const s of f.synonyms) {
    const n = norm(s);
    if (n.length >= 3 && h.includes(n) && (!best || n.length > best.len)) best = { key: f.key, len: n.length };
  }
  return best?.key ?? null;
}

export type Cell = string | number | boolean | Date | null | undefined;
export interface HeaderGuess { headerRows: number[]; dataStart: number; headers: string[]; fields: (FieldKey | null)[]; score: number }

const text = (c: Cell) => (c === null || c === undefined ? '' : c instanceof Date ? c.toISOString().slice(0, 10) : String(c).replace(/\s+/g, ' ').trim());

/** The label of each column when the header spans rows r and r+1 (a merged group title above its sub-headers). */
function combined(rows: Cell[][], r: number, width: number): string[] {
  const top = Array.from({ length: width }, (_, i) => text(rows[r]?.[i]));
  // A merged title cell is only in its first column: carry it right over the empty cells it covers.
  for (let i = 1; i < width; i++) if (!top[i] && top[i - 1] && text(rows[r + 1]?.[i])) top[i] = top[i - 1];
  return top.map((t, i) => { const sub = text(rows[r + 1]?.[i]); return sub || t; });
}

/** Finds the header row (or two merged rows) in the first rows of a sheet: the candidate naming the most fields. */
export function detectHeader(rows: Cell[][], fields: FieldDef[]): HeaderGuess | null {
  const width = Math.min(60, Math.max(0, ...rows.slice(0, 40).map((r) => r.length)));
  let best: HeaderGuess | null = null;
  const consider = (headerRows: number[], headers: string[]) => {
    const used = new Set<FieldKey>();
    const fs = headers.map((h) => { const f = fieldOfHeader(h, fields); if (!f || (used.has(f) && !f.startsWith('component:'))) return null; used.add(f); return f; });
    const score = fs.filter(Boolean).length + (fs.includes('studentName') || fs.includes('schoolNumber') ? 2 : 0);
    if (score >= 3 && (!best || score > best.score)) best = { headerRows, dataStart: headerRows[headerRows.length - 1] + 1, headers, fields: fs, score };
  };
  for (let r = 0; r < Math.min(rows.length, 15); r++) {
    consider([r], Array.from({ length: width }, (_, i) => text(rows[r]?.[i])));
    if (r + 1 < rows.length) consider([r, r + 1], combined(rows, r, width));
  }
  return best;
}

export const cellText = text;
