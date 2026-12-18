// Outcome map (docs/tutor/OUTCOME_MAP_PLAN.md): which NAFS grade and subject an ENARA objective belongs to, the curriculum-level
// key its links are shared under, and the text that is compared. Pure (no database, no network), so it is unit-tested directly.
import { createHash } from 'crypto';
import { SA_MOE_FRAMEWORK, subjectCode } from '../../saudi/curriculum/codes';

export type NafsSubject = 'reading' | 'math' | 'science';
/** The grades NAFS 2026 publishes outcomes for. */
export const NAFS_GRADES = [3, 6, 9] as const;

export type SkipReason = 'not_saudi' | 'no_grade' | 'grade_not_in_nafs' | 'no_subject' | 'subject_not_in_nafs' | 'no_text';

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
export interface CurriculumLike { level?: string; courseName?: string; name?: string }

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

export type Scope = { ok: true; grade: number; nafsGrade: number; subject: NafsSubject } | { ok: false; reason: SkipReason };

/**
 * Where an objective sits for NAFS. Grade: the SA-MOE code, else the objective's level, else its curriculum's level. Subject: the
 * objective's subjectKey, else the SA-MOE code's subject, else the code of the curriculum's course name (subjectCode). Only Saudi
 * objectives (a Saudi school, an SA-MOE code or a curriculumKey starting "sa") are mapped. Without gradeBands only grades 3, 6
 * and 9 are linked (the owner's brief); with it, a grade maps to the NAFS grade of its band.
 */
export function scopeOf(o: ObjectiveLike, cur: CurriculumLike | null, opts: { saudiSchool: boolean; gradeBands?: boolean }): Scope {
  const moe = fromSaMoeCode(o.curriculumCodes);
  const saudi = opts.saudiSchool || Boolean(moe) || /^sa(?:[-:_]|$)/i.test(o.curriculumKey ?? '');
  if (!saudi) return { ok: false, reason: 'not_saudi' };
  const grade = moe?.grade ?? gradeFromLevel(o.level) ?? gradeFromLevel(cur?.level);
  if (!grade) return { ok: false, reason: 'no_grade' };
  const nafsGrade = (NAFS_GRADES as readonly number[]).includes(grade) ? grade : opts.gradeBands ? bandGrade(grade) : null;
  if (!nafsGrade) return { ok: false, reason: 'grade_not_in_nafs' };
  const course = cur?.courseName || cur?.name || '';
  const raw = o.subjectKey || moe?.subject || (course ? subjectCode(course) : '');
  if (!raw) return { ok: false, reason: 'no_subject' };
  const subject = nafsSubjectOf(raw);
  if (!subject) return { ok: false, reason: 'subject_not_in_nafs' };
  return { ok: true, grade, nafsGrade, subject };
}

/** Arabic text normalised for keys: no diacritics or tatweel, one alef and ya form, single spaces, lower case. */
export function normaliseText(s: string): string {
  return String(s ?? '')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ').trim().toLowerCase();
}

/** The text compared with the outcomes: Arabic when the objective has it (NAFS outcomes are Arabic), title then description. */
export function objectiveText(o: ObjectiveLike): string {
  const ar = o.language === 'ar' ? { title: o.title, description: o.description } : o.translations?.ar;
  const en = o.language === 'ar' ? o.translations?.en : { title: o.title, description: o.description };
  const pick = ar?.title?.trim() ? ar : en;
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
