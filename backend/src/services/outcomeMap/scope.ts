// Outcome map (docs/tutor/OUTCOME_MAP_PLAN.md): the NAFS grade and subject of a Saudi objective, subject and grade reading for every
// curriculum (the picker, pick.ts, uses them), the curriculum-level key links are shared under, and the text that is compared. Pure (no database, no network), so it is unit-tested directly.
import { createHash } from 'crypto';
import { SA_MOE_FRAMEWORK, subjectCode } from '../../saudi/curriculum/codes';

export type NafsSubject = 'reading' | 'math' | 'science';
/** The grades NAFS 2026 publishes outcomes for. */
export const NAFS_GRADES = [3, 6, 9] as const;


/** What the run needs from an objective (a lean LearningObjective row). */
export interface ObjectiveLike {
  id: string;
  institutionId?: string;
  curriculumId?: string;
  curriculumKey?: string;
  level?: string;
  subjectKey?: string;
  code?: string;
  title?: string;
  description?: string;
  language?: 'en' | 'ar';
  translations?: { en?: { title?: string; description?: string }; ar?: { title?: string; description?: string } };
  curriculumCodes?: { framework: string; code: string }[];
}
/** What the run needs from the objective's curriculum and school. */
export interface CurriculumLike { level?: string; courseName?: string; name?: string; type?: string }

const AR_ORDINALS: [RegExp, number][] = [
  [/(?:الأول|الاول|أول|اول)/, 1], [/(?:الثاني|ثاني|الثانى)/, 2], [/(?:الثالث|ثالث)/, 3],
  [/(?:الرابع|رابع)/, 4], [/(?:الخامس|خامس)/, 5], [/(?:السادس|سادس)/, 6],
];
const toLatinDigits = (s: string) => s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));

/** A school grade (1-12) from a level text: "G4", "9", "Grade 3", "الصف الثالث المتوسط" (= 9), "الصف السادس الابتدائي" (= 6). */
export function gradeFromLevel(level: string | undefined | null): number | null {
  if (!level) return null;
  const s = toLatinDigits(String(level)).trim();
  const latin = s.match(/^(?:g|grade|gr\.?|year|y)?\s*-?\s*(\d{1,2})$/i) ?? s.match(/\b(?:grade|g)\s*-?\s*(\d{1,2})\b/i);
  if (latin) { const n = Number(latin[1]); return n >= 1 && n <= 12 ? n : null; }
  const stage = /ابتدائ/.test(s) ? 0 : /متوسط/.test(s) ? 6 : /ثانو/.test(s) ? 9 : null;
  if (stage === null) return null;
  const ord = AR_ORDINALS.find(([re]) => re.test(s.replace(/الصف/g, '')))?.[1];
  if (!ord || (stage > 0 && ord > 3)) return null;
  return stage + ord;
}

/** Grade and subject code from an SA-MOE ENARA code (ENR-SA.<subject>.G<grade>.S<semester>.U<unit>[.L<lesson>]). */
export function fromSaMoeCode(codes: ObjectiveLike['curriculumCodes']): { grade: number; subject: string } | null {
  const c = (codes ?? []).find((x) => x.framework === SA_MOE_FRAMEWORK && /^ENR-SA\.[A-Z0-9]+\.G\d{1,2}\./.test(x.code));
  if (!c) return null;
  const m = c.code.match(/^ENR-SA\.([A-Z0-9]+)\.G(\d{1,2})\./)!;
  return { subject: m[1], grade: Number(m[2]) };
}

/**
 * The NAFS subject for a subject key or code. Decision (documented in the plan): Arabic language (لغتي, ARB, "arabic") maps to
 * NAFS reading, because NAFS reading is the Arabic reading test and لغتي is the school subject that teaches it. Its grammar,
 * spelling and writing objectives usually find no close reading outcome and stay unlinked. English, social studies, Islamic
 * studies and the rest have no NAFS outcomes.
 */
export function nafsSubjectOf(subject: string | undefined | null): NafsSubject | null {
  const s = String(subject ?? '').trim().toLowerCase();
  if (!s) return null;
  if (['math', 'maths', 'mathematics'].includes(s)) return 'math';
  if (['sci', 'science', 'biology', 'physics', 'chemistry', 'earth_science', 'general_science'].includes(s)) return 'science';
  if (['arb', 'arabic', 'lughati', 'reading'].includes(s)) return 'reading';
  return null;
}

/** Grade band (an option, off by default): NAFS grade 3 tests the content of grades 1-3, grade 6 of 4-6, grade 9 of 7-9. */
export const bandGrade = (g: number): number | null => (g >= 1 && g <= 3 ? 3 : g >= 4 && g <= 6 ? 6 : g >= 7 && g <= 9 ? 9 : null);

export type NafsSkip = 'no_grade' | 'grade_not_in_nafs' | 'no_subject' | 'subject_not_in_nafs';
export type NafsPlacement = { ok: true; grade: number; nafsGrade: number; subject: NafsSubject } | { ok: false; reason: NafsSkip; grade?: number; subject?: string };

/**
 * Where a SAUDI objective sits for NAFS (the picker, pick.ts, decides that it is Saudi first; nothing is ever "outside"). Grade: the
 * SA-MOE code, else the objective's level, else its curriculum's level. Subject: the objective's subjectKey, else the SA-MOE code's
 * subject, else the course name. Without gradeBands only grades 3, 6 and 9 are linked (the owner's brief); with it, a grade 1-9 maps
 * to the NAFS grade of its band. Unchanged from the NAFS-only version, except that English course names ("Math") are read too.
 */
export function nafsPlacement(o: ObjectiveLike, cur: CurriculumLike | null, opts: { gradeBands?: boolean }): NafsPlacement {
  const moe = fromSaMoeCode(o.curriculumCodes);
  const grade = moe?.grade ?? gradeFromLevel(o.level) ?? gradeFromLevel(cur?.level);
  const raw = rawSubject(o, cur);
  if (!grade) return { ok: false, reason: 'no_grade', subject: raw || undefined };
  const nafsGrade = (NAFS_GRADES as readonly number[]).includes(grade) ? grade : opts.gradeBands ? bandGrade(grade) : null;
  if (!nafsGrade) return { ok: false, reason: 'grade_not_in_nafs', grade, subject: raw || undefined };
  if (!raw) return { ok: false, reason: 'no_subject', grade };
  const subject = nafsSubjectOf(raw) ?? nafsSubjectOf(canonicalSubject(raw));
  if (!subject) return { ok: false, reason: 'subject_not_in_nafs', grade, subject: raw };
  return { ok: true, grade, nafsGrade, subject };
}

/** The subject as written: the objective's subjectKey, else the SA-MOE code's subject, else the course (or curriculum) name. */
export function rawSubject(o: ObjectiveLike, cur: CurriculumLike | null): string {
  const moe = fromSaMoeCode(o.curriculumCodes);
  const course = cur?.courseName || cur?.name || '';
  if (o.subjectKey || moe?.subject) return (o.subjectKey || moe?.subject)!;
  if (!course) return '';
  // A known Arabic subject name gives its SA-MOE code (as before); anything else (an English name such as "Math") is kept as written.
  const code = subjectCode(course);
  return KNOWN_CODES.has(code) ? code : course;
}

const KNOWN_CODES = new Set(['MATH', 'SCI', 'ARB', 'ENG', 'SOC', 'ART', 'ISL', 'DIG', 'PE']);

const SUBJECT_RULES: [RegExp, string][] = [
  // Order matters: "Computer Science", "Social Science", "العلوم الشرعية" and "دراسات إسلامية" are not science or social studies.
  [/^(?:math|maths|mathematics)$|رياضيات|\bmath(?:s|ematics)?\b/i, 'math'],
  [/^dig$|digital|computer|\bict\b|رقمي|حاسب/i, 'digital'],
  [/^isl$|islamic|quran|qur'an|إسلامي|اسلامي|قرآن|توحيد|فقه|حديث|شرعي|الدين|ديني/i, 'islamic'],
  [/^soc$|social|history|geography|اجتماعي|دراسات|تاريخ|جغرافيا/i, 'social'],
  [/^bio$|biology|أحياء|احياء/i, 'biology'],
  [/^phy$|physics|فيزياء/i, 'physics'],
  [/^chem$|chemistry|كيمياء/i, 'chemistry'],
  [/^(?:sci|general_science|earth_science)$|\bscience\b|علوم/i, 'science'],
  [/^(?:arb|lughati|reading)$|\barabic\b|لغتي|العربية|لغة عربية/i, 'arabic'],
  [/^eng$|\benglish\b|\bela\b|إنجليزي|انجليزي|انجليزية|إنجليزية/i, 'english'],
  [/^art$|\bart\b|فني|الفنية/i, 'art'],
  [/^pe$|physical education|بدني|صحية/i, 'pe'],
];
/** One subject key for any spelling (a subjectKey, an SA-MOE subject code, an English or Arabic course name); else a short slug. */
export function canonicalSubject(raw: string | undefined | null): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  for (const [re, k] of SUBJECT_RULES) if (re.test(s)) return k;
  return s.toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'unknown';
}

/** Arabic text normalised for keys: no diacritics or tatweel, one alef and ya form, single spaces, lower case. */
export function normaliseText(s: string): string {
  return String(s ?? '')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ').trim().toLowerCase();
}

/** The text compared with the outcomes, title then description: in the list's language when the objective has it (NAFS outcomes are
 *  Arabic, so Arabic is the default; CEFR outcomes are English), else the other language. */
export function objectiveText(o: ObjectiveLike, prefer: 'ar' | 'en' = 'ar'): string {
  const ar = o.language === 'ar' ? { title: o.title, description: o.description } : o.translations?.ar;
  const en = o.language === 'ar' ? o.translations?.en : { title: o.title, description: o.description };
  const [first, second] = prefer === 'ar' ? [ar, en] : [en, ar];
  const pick = first?.title?.trim() ? first : second;
  const t = (pick?.title ?? '').trim();
  const d = (pick?.description ?? '').trim();
  return (d && normaliseText(d) !== normaliseText(t) ? `${t}. ${d}` : t).slice(0, 1500);
}

/**
 * The curriculum-level key links are shared under. Seeded curricula (curriculumKey + level + subject + code) use those; a school's
 * own objectives use the NAFS grade, subject and a hash of the normalised text, so every school with the same objective (the same
 * Saudi curriculum) reuses one link instead of one per teacher.
 */
export function curriculumKeyOf(o: ObjectiveLike, scope: { nafsGrade: number; subject: NafsSubject }): string {
  if (o.curriculumKey && o.code && o.level && o.subjectKey) return `ck:${o.curriculumKey}:${o.level}:${o.subjectKey}:${o.code}`.slice(0, 300);
  const h = createHash('sha256').update(normaliseText(objectiveText(o))).digest('hex').slice(0, 24);
  return `tx:g${scope.nafsGrade}:${scope.subject}:${h}`;
}
