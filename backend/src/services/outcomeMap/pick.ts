// Outcome map (docs/tutor/OUTCOME_MAP_PLAN.md, OUTCOME_MAP_MULTI_PLAN step 2): picks the outcome list ("framework") for each objective.
// ENARA teaches many curricula; no objective is ever "outside". An objective either gets a list (framework, subject, level) or waits,
// with the reason, for a list that does not exist yet: no_list_yet:<curriculum>:<subject> (e.g. no_list_yet:eg-national:math,
// no_list_yet:ap-biology). Pure (no database, no network), unit-tested in test/outcomeFrameworks.test.ts.
//
// Rules, in order:
//   1. English (subjectKey english, "English Language Arts", a course named English; any country) with a CEFR level (A1..C2, Pre-A1)
//      on the objective, its curriculum key, or its curriculum (level, course name, name): cefr at that level. The bank covers A1-A2
//      today, so B1 and up wait with no_list_yet:cefr:english:<level>. English with no CEFR level follows the rules below.
//   2. International programmes, from the curriculum key, course name or curriculum name: AP, IGCSE / Cambridge, IB, A level.
//      List key <programme>-<subject> (ap-biology, igcse-physics). Waits (no_list_yet:<key>) until such a list is registered.
//   3. A registered list named by the objective's own curriculumKey is used when it has outcomes for the subject and level.
//   4. Saudi (school country SA, an SA-MOE code, or a curriculumKey starting "sa"): NAFS subjects (math, science, Arabic as reading)
//      at grades 3, 6, 9 go to nafs2026 exactly as before (gradeBands maps grades 1-9 to their band). NAFS subjects at other grades
//      1-9 (without gradeBands) wait with no_list_yet:nafs2026:<subject>:g<grade>; other subjects, KG and grades 10-12 wait with
//      no_list_yet:sa-moe:<subject>. A Saudi NAFS-subject objective with no grade waits with no_grade; none with no subject: no_subject.
//   5. Any other curriculum: the curriculumKey, else the school's country ("eg" -> eg-national, else <cc>-national), else "unknown".
//      Routed to that list when it is registered with outcomes for the subject (and level, when the list has levels); else it waits
//      with no_list_yet:<curriculum>:<subject> (plus :<level> when the list exists but lacks that level).
import { createHash } from 'crypto';
import { CEFR_KEY, CEFR_LEVELS, NAFS_KEY, getFramework, hasOutcomes, outcomesOf } from './frameworks';
import { canonicalSubject, curriculumKeyOf, fromSaMoeCode, gradeFromLevel, nafsPlacement, nafsSubjectOf, normaliseText, objectiveText, rawSubject, type CurriculumLike, type NafsSubject, type ObjectiveLike } from './scope';

export type Picked = {
  ok: true;
  framework: string;
  /** The list's own subject key (nafs2026: reading | math | science; cefr: english). */
  subject: string;
  /** The list's own level (nafs2026: "3" | "6" | "9"; cefr: "A1" | "A2"). */
  level: string;
  /** NAFS only: the school grade and the NAFS grade and subject (unchanged fields of the NAFS-only version). */
  grade?: number;
  nafsGrade?: number;
  nafsSubject?: NafsSubject;
};
export type Waiting = { ok: false; waiting: string; subject?: string; level?: string };
export type Pick = Picked | Waiting;

export interface PickOpts {
  /** The school's ISO country code (Institution.country). */
  country?: string | null;
  gradeBands?: boolean;
}

const CEFR_RE = /(?:^|[^A-Za-z0-9])(pre-?a1|a1|a2|b1|b2|c1|c2)(?![A-Za-z0-9])/i;
/** A CEFR level written in a text ("A2", "English B1", "Level A2+", "Pre-A1"), else null. */
export function cefrLevelIn(text: string | undefined | null): (typeof CEFR_LEVELS)[number] | null {
  const m = String(text ?? '').match(CEFR_RE);
  if (!m) return null;
  const v = m[1].toUpperCase().replace(/^PRE-?A1$/, 'Pre-A1');
  return (CEFR_LEVELS as readonly string[]).includes(v) ? (v as (typeof CEFR_LEVELS)[number]) : null;
}

/** The CEFR level of an objective: its level, its curriculum key, then its curriculum's level, course name and name. */
export function cefrLevelOf(o: ObjectiveLike, cur: CurriculumLike | null): (typeof CEFR_LEVELS)[number] | null {
  for (const t of [o.level, o.curriculumKey, cur?.level, cur?.courseName, cur?.name]) { const l = cefrLevelIn(t); if (l) return l; }
  return null;
}

const PROGRAMMES: [RegExp, string][] = [
  [/\bAP\b/, 'ap'], [/advanced placement/i, 'ap'], [/igcse|cambridge/i, 'igcse'], [/\bIB\b/, 'ib'], [/international baccalaureate/i, 'ib'], [/\bA[- ]?[Ll]evels?\b/, 'a-level'],
];
const PROGRAMME_WORDS = /\bAP\b|advanced placement|igcse|cambridge|\bIB\b|international baccalaureate|\bA[- ]?levels?\b/gi;
/** An international programme named in the curriculum key, course name or curriculum name. */
export function programmeOf(o: ObjectiveLike, cur: CurriculumLike | null): string | null {
  const text = [o.curriculumKey, cur?.courseName, cur?.name].filter(Boolean).join(' | ');
  return PROGRAMMES.find(([re]) => re.test(text))?.[1] ?? null;
}

const KG_RE = /\bkg\s*\d?\b|kindergarten|pre-?k|روضة|رياض الأطفال|تمهيدي/i;
/** A short level label for reports: g<grade>, kg, a CEFR level, or the level text. */
function levelLabel(o: ObjectiveLike, cur: CurriculumLike | null): string | undefined {
  const g = fromSaMoeCode(o.curriculumCodes)?.grade ?? gradeFromLevel(o.level) ?? gradeFromLevel(cur?.level);
  if (g) return `g${g}`;
  const lv = o.level || cur?.level || '';
  if (KG_RE.test(lv)) return 'kg';
  return cefrLevelOf(o, cur) ?? (lv ? String(lv).trim().slice(0, 40) : undefined);
}

const isSaudi = (o: ObjectiveLike, country: string | null | undefined) =>
  String(country ?? '').toUpperCase() === 'SA' || Boolean(fromSaMoeCode(o.curriculumCodes)) || /^sa(?:[-:_]|$)/i.test(o.curriculumKey ?? '');

/** The curriculum key of a non-Saudi objective: its own curriculumKey, else the school's country, else unknown. */
function curriculumFamily(o: ObjectiveLike, country: string | null | undefined): string {
  if (o.curriculumKey) return o.curriculumKey.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 40);
  const cc = String(country ?? '').toLowerCase();
  return cc === 'eg' ? 'eg-national' : /^[a-z]{2}$/.test(cc) ? `${cc}-national` : 'unknown';
}

/** Routes to a registered list that has outcomes for the subject and level (or for the subject with no levels), else waits. A list
 *  that has the subject but not this level says so: no_list_yet:<list>:<subject>:<level>. */
function routeOrWait(key: string, subject: string, level: string | undefined): Pick {
  const all = getFramework(key) && subject ? outcomesOf(key, subject) : [];
  if (all.length) {
    if (level && all.some((x) => x.level === level)) return { ok: true, framework: key, subject, level };
    if (all.every((x) => !x.level)) return { ok: true, framework: key, subject, level: '' };
    return { ok: false, waiting: `no_list_yet:${key}:${subject}${level ? `:${level}` : ''}`, subject, level };
  }
  return { ok: false, waiting: `no_list_yet:${key}${subject ? `:${subject}` : ''}`, subject: subject || undefined, level };
}

/** The outcome list for one objective, or why it waits. Never "outside". */
export function pickFramework(o: ObjectiveLike, cur: CurriculumLike | null, opts: PickOpts = {}): Pick {
  const raw = rawSubject(o, cur);
  const subject = canonicalSubject(raw) || canonicalSubject(cur?.courseName || cur?.name);
  const level = levelLabel(o, cur);

  const ownKey = o.curriculumKey && o.curriculumKey !== NAFS_KEY ? getFramework(o.curriculumKey)?.key : undefined;

  // 1. English with a CEFR level -> cefr (before programmes: "Cambridge English A2" is a CEFR course).
  if (subject === 'english' || ownKey === CEFR_KEY) {
    const cefr = cefrLevelOf(o, cur);
    if (cefr) {
      if (hasOutcomes(CEFR_KEY, 'english', cefr)) return { ok: true, framework: CEFR_KEY, subject: 'english', level: cefr };
      return { ok: false, waiting: `no_list_yet:${CEFR_KEY}:english:${cefr}`, subject: 'english', level: cefr };
    }
  }

  // 2. International programmes.
  const prog = programmeOf(o, cur);
  if (prog) {
    const courseSubject = canonicalSubject((cur?.courseName || cur?.name || '').replace(PROGRAMME_WORDS, ' ').trim());
    const subj = courseSubject && courseSubject !== 'unknown' ? courseSubject : subject;
    const key = subj ? `${prog}-${subj}` : prog;
    const r = routeOrWait(key, subj, level);
    return r.ok ? r : { ok: false, waiting: `no_list_yet:${key}`, subject: subj || undefined, level };
  }

  // 3. A list named by the objective's own curriculumKey.
  if (ownKey && ownKey !== CEFR_KEY) {
    const r = routeOrWait(ownKey, subject, level);
    if (r.ok) return r;
  }

  // 4. Saudi: NAFS as before; the rest waits for a Saudi list.
  if (isSaudi(o, opts.country)) {
    const p = nafsPlacement(o, cur, { gradeBands: opts.gradeBands });
    if (p.ok) return { ok: true, framework: NAFS_KEY, subject: p.subject, level: String(p.nafsGrade), grade: p.grade, nafsGrade: p.nafsGrade, nafsSubject: p.subject };
    if (!subject) return { ok: false, waiting: 'no_subject', level };
    const nafsName = nafsSubjectOf(raw) ?? nafsSubjectOf(subject);
    if (nafsName) {
      // A NAFS subject without a NAFS grade: grades 1-9 are NAFS content (gradeBands links them); KG and 10-12 wait for a Saudi list.
      if (p.reason === 'no_grade') return level === 'kg' ? routeOrWait('sa-moe', subject, level) : { ok: false, waiting: 'no_grade', subject };
      const g = p.grade ?? 0;
      if (g >= 1 && g <= 9) return { ok: false, waiting: `no_list_yet:${NAFS_KEY}:${nafsName}:g${g}`, subject: nafsName, level: `g${g}` };
    }
    return routeOrWait('sa-moe', subject, level);
  }

  // 5. Any other curriculum.
  if (!subject) return { ok: false, waiting: 'no_subject', level };
  return routeOrWait(curriculumFamily(o, opts.country), subject, level);
}

/** The curriculum-level key the links of a picked objective are shared under. NAFS keys are exactly as before (curriculumKeyOf); other
 *  lists use the same ck: form for seeded curricula and tx:<list>:<level>:<subject>:<hash of the text in the list's language>. Keys
 *  are unique per list (the stored rows carry the list key too). */
export function unitKeyOf(o: ObjectiveLike, p: Picked): string {
  if (p.framework === NAFS_KEY) return curriculumKeyOf(o, { nafsGrade: p.nafsGrade!, subject: p.nafsSubject! });
  if (o.curriculumKey && o.code && o.level && o.subjectKey) return `ck:${o.curriculumKey}:${o.level}:${o.subjectKey}:${o.code}`.slice(0, 300);
  const lang = getFramework(p.framework)?.language ?? 'en';
  const h = createHash('sha256').update(normaliseText(objectiveText(o, lang))).digest('hex').slice(0, 24);
  return `tx:${p.framework}:${p.level || 'all'}:${p.subject}:${h}`.slice(0, 300);
}
