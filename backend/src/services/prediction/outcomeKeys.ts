// Prediction: joining ENARA objectives to the outcome map's links (docs/tutor/OUTCOME_MAP_PLAN.md, a separate PR). PURE.
// The outcome map stores one link per curriculum key (objective_outcome_links.key), formed in services/outcomeMap/scope.ts
// curriculumKeyOf:
//   seeded curricula:  ck:<curriculumKey>:<level>:<subjectKey>:<code>          (sliced to 300 characters)
//   a school's own:    tx:g<nafsGrade>:<nafsSubject>:<sha256(normalised text) first 24 hex>
// That module is not merged yet, so the two key forms are repeated here and must stay in step with it. The text key's grade and
// subject come from the objective's scope; rather than repeat the scope rules, every NAFS grade and subject is tried with the
// objective's text hash (the hash alone identifies the text). Once the outcome map is merged, import curriculumKeyOf instead.
import { createHash } from 'crypto';

export const OUTCOME_FRAMEWORK = 'nafs2026';
const NAFS_GRADES = [3, 6, 9];
const NAFS_SUBJECTS = ['reading', 'math', 'science'];

export interface ObjectiveKeyFields {
  id: string;
  curriculumKey?: string;
  level?: string;
  subjectKey?: string;
  code?: string;
  title?: string;
  description?: string;
  language?: 'en' | 'ar';
  translations?: { en?: { title?: string; description?: string }; ar?: { title?: string; description?: string } };
}

/** As scope.ts normaliseText: no diacritics or tatweel, one alef and ya form, single spaces, lower case. */
export function normaliseText(s: string): string {
  return String(s ?? '')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ').trim().toLowerCase();
}

/** As scope.ts objectiveText: Arabic when the objective has it, title then description. */
export function objectiveText(o: ObjectiveKeyFields): string {
  const ar = o.language === 'ar' ? { title: o.title, description: o.description } : o.translations?.ar;
  const en = o.language === 'ar' ? o.translations?.en : { title: o.title, description: o.description };
  const pick = ar?.title?.trim() ? ar : en;
  const t = (pick?.title ?? '').trim();
  const d = (pick?.description ?? '').trim();
  return (d && normaliseText(d) !== normaliseText(t) ? `${t}. ${d}` : t).slice(0, 1500);
}

/** The seeded-curriculum key, when the objective has all four fields. */
export function ckKeyOf(o: ObjectiveKeyFields): string | null {
  if (o.curriculumKey && o.code && o.level && o.subjectKey) return `ck:${o.curriculumKey}:${o.level}:${o.subjectKey}:${o.code}`.slice(0, 300);
  return null;
}

export const textHashOf = (o: ObjectiveKeyFields) => createHash('sha256').update(normaliseText(objectiveText(o))).digest('hex').slice(0, 24);

/** Every key the outcome map could have stored this objective's links under. */
export function candidateKeys(o: ObjectiveKeyFields): string[] {
  const ck = ckKeyOf(o);
  if (ck) return [ck];
  const h = textHashOf(o);
  return NAFS_GRADES.flatMap((g) => NAFS_SUBJECTS.map((s) => `tx:g${g}:${s}:${h}`));
}

export interface OutcomeLinkRow { key?: string; objectiveId?: string; outcomeCode?: string; weight?: number; status?: string }

/**
 * Outcome code -> its skills and their raw link weights (the objective's share; 1, or 0.5 when it has two outcomes). Only 'active'
 * links count; a link joins an objective by its key, or by the objective it was computed from.
 */
export function joinLinks(objectives: ObjectiveKeyFields[], links: OutcomeLinkRow[]): Map<string, { skillId: string; weight: number }[]> {
  const byKey = new Map<string, string[]>();
  for (const o of objectives) for (const k of candidateKeys(o)) byKey.set(k, [...(byKey.get(k) ?? []), o.id]);
  const ids = new Set(objectives.map((o) => o.id));
  const out = new Map<string, Map<string, number>>();
  for (const l of links) {
    if (l.status && l.status !== 'active') continue;
    if (!l.outcomeCode) continue;
    const skills = new Set<string>([...(l.key ? byKey.get(l.key) ?? [] : []), ...(l.objectiveId && ids.has(l.objectiveId) ? [l.objectiveId] : [])]);
    if (!skills.size) continue;
    const m = out.get(l.outcomeCode) ?? new Map<string, number>();
    const w = typeof l.weight === 'number' && l.weight > 0 ? l.weight : 1;
    for (const s of skills) m.set(s, Math.max(m.get(s) ?? 0, w));
    out.set(l.outcomeCode, m);
  }
  return new Map([...out.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([code, m]) => [code, [...m.entries()].map(([skillId, weight]) => ({ skillId, weight }))]));
}
